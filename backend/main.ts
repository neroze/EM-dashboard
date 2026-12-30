// Capacity Radar backend — owns BambooHR access, the SQLite cache and the
// Keychain. The UI calls these through tiny.api.call(name, args); everything
// except setup / syncNow / sendDigest reads the local cache only.
import { BambooError, cleanDomain, createClient } from './bamboo/client.ts';
import { dataPath, initConfig, loadSquads, saveSquads } from './config.ts';
import * as repo from './db/repo.ts';
import { today } from './domain/dates.ts';
import { toCsv, toXlsx } from './domain/export.ts';
import { latestSnapshot, resourceHistory, startSampling, stopSampling } from './domain/resources.ts';
import { sortRecords, type Sort } from './domain/sort.ts';
import type { Filters } from './domain/types.ts';
import * as Q from './queries.ts';
import { clearAll, getCredentials, getJira, getSlackWebhook, setCredentials, setJira, setSlackWebhook } from './secrets.ts';
import * as T from './teams.ts';
import * as P from './projects.ts';
import * as R from './releases.ts';
import * as BH from './bugHeatmap.ts';
import * as SR from './sprintReport.ts';
import { projectsOvertime } from './overtime.ts';
import type { ProjectOtQuery } from './domain/overtime.ts';
import { SPRINT_MAPPING_URL, SPRINT_PROMPT } from './domain/sprintReport.ts';
import type { HeatQuery } from './domain/bugHeatmap.ts';
import * as TG from './talent.ts';
import * as QP from './quarterPlans.ts';
import { applyJiraEstimates, projectSourceChanges, isQuarter, quarterOf, quarterSprints, quarterView, shiftQuarter, sprintQuarterOf, type PlanEpic, type Risk } from './domain/quarterPlan.ts';
import { isWfhType } from './domain/dashboard.ts';
import { companionJql, companionView, EPIC_KEY_HINT, NO_ASSIGNEE, OTHER_TEAMS, outsideCounts, releaseChecks, recentBugs, recentCustomerBugJql, RECENT_BUG_DAYS, quarterBugs, quarterBurn, quarterOf as releaseQuarter, releaseProduct, releaseView, RELEASE_EPIC_KEY, RELEASE_PRODUCTS, RELEASE_SCHEDULE_PAGE } from './domain/release.ts';
import { parseSnapshot } from './domain/forecastReport.ts';
import { cleanPolicy } from './domain/policy.ts';
import { createJira, JiraError } from './jira/client.ts';
import { cleanSite, parseAccountId, sameName } from './jira/mappers.ts';
import * as SW from './sprintWork.ts';
import { matchPerson } from './domain/projectHealth.ts';
import { shouldRestart } from './sync/stall.ts';
import { clientFor, setTeamSetting, teamSetting, resetSyncState, settle, startLoop, stopLoop, syncNow, syncState } from './sync/scheduler.ts';

const DB_FILE = 'leave-radar.sqlite'; // every team's data, one cache
const dbFile = () => DB_FILE;
let ready: Promise<void> | null = null;

const whenReady = () => ready ?? Promise.reject(new Error('backend not initialised'));

type DigestSetting = { enabled: boolean; weekday: number; hour: number; lastSent: string | null };
const DIGEST_DEFAULT: DigestSetting = { enabled: false, weekday: 1, hour: 9, lastSent: null };

/** assignee → BambooHR person (manual link, email, name — like the People board) and leave, for the
 *  sprint report's capacity; only a display name goes to the page */
const teamParam = (t: unknown) => (t === 'dp' || t === 'abrd' || t === 'fleet' || t === 'edr' || t === 'plug' ? t : 'soc');
function sprintPeople(): SR.CapacitySource {
  const people = repo.peopleWithEmail(), links = P.links();
  const nameOf = new Map(people.map((p) => [p.id, p.displayName]));
  return {
    resolve: (a) => { const id = matchPerson(a, people, links).id; return { id, name: (id && nameOf.get(id)) || a.name || 'Unnamed assignee' }; },
    dayFor: (from, to) => Q.dayFn(from, to),
    // working days off for one person (approved + awaiting approval); the leave type never leaves here
    leaveDays: (id, from, to) => {
      const isDay = Q.dayFn(from, to);
      const by = new Map<string, { day: string; out: number; status: 'approved' | 'requested' }>();
      for (const d of repo.days(from, to, ['approved', 'requested'])) {
        if (d.employeeId !== id || isWfhType(d.typeName) || !isDay(id, d.day).working) continue;
        const status = d.bambooStatus === 'approved' ? 'approved' : 'requested';
        const k = d.day + '|' + status;
        const r = by.get(k) ?? { day: d.day, out: 0, status };
        r.out = Math.min(1, r.out + d.fraction);
        by.set(k, r);
      }
      return [...by.values()];
    },
    focus: QP.settings().focus, // the Quarter Plan's focus factor (80% by default): capacity = focused days only
  };
}

async function teamConfigured(app: TinyApp, team: string) {
  return teamSetting(team, 'demo', false) || !!(await getCredentials(app, team));
}
/** at least one selected team has a key (or is demo) */
async function isConfigured(app: TinyApp) {
  for (const t of T.selectedIds()) if (await teamConfigured(app, t)) return true;
  return false;
}

async function status(app: TinyApp) {
  const last = repo.lastSync();
  const good = repo.lastGoodSync();
  const s = syncState();
  const c = repo.counts();
  return {
    configured: await isConfigured(app),
    demo: T.selectedIds().some((t) => teamSetting(t, 'demo', false)),
    companyDomain: teamSetting<string>(T.primaryTeam().id, 'companyDomain', ''),
    // one Sync covers both sources: busy while either runs
    syncing: s.syncing || jiraRun !== null,
    bambooSyncing: s.syncing,
    lastSyncAt: good?.at ?? null,
    jira: await jiraStatus(app),
    lastAttemptAt: last?.at ?? null,
    lastDurationMs: good?.duration_ms ?? null,
    lastRecords: good?.records ?? null,
    // the whole last run (every team), not just the last team's log row — with
    // several teams a failure was hidden when a later team synced fine
    lastError: s.lastRunAt ? (s.lastError === 'Not set up' ? null : s.lastError) : (last && !last.ok ? last.error : null),
    recordCount: c.requests,
    peopleCount: c.people,
    myEmployeeId: teamSetting<string | null>(T.primaryTeam().id, 'myEmployeeId', null),
    team: T.primaryTeam(),
    teams: T.teams(),
    selected: T.selectedIds(),
  };
}

async function writeExport(path: string, filters: Partial<Filters>, sort: Sort | undefined, format: 'csv' | 'xlsx') {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Choose where to save the file.');
  const rows = sortRecords(Q.leave(filters), sort);
  const bytes = format === 'xlsx' ? toXlsx(rows) : new TextEncoder().encode(toCsv(rows));
  await tjs.writeFile(path, bytes);
  return { path, rows: rows.length };
}

async function deleteCacheFiles(file = dbFile()) {
  for (const suffix of ['', '-wal', '-shm']) {
    try { await tjs.remove(dataPath(file + suffix)); } catch { /* not there */ }
  }
}

/** the selection changed: rescope every view, then sync what's selected */
/** team names + order into the cache (people default to their team's name) */
const syncTeamInfo = () => repo.setTeamInfo([...T.selectedTeams(), ...T.teams().filter((t) => !T.selectedIds().includes(t.id))]);

async function reselect(app: TinyApp, ids: string[]) {
  stopLoop();
  await settle();
  await T.setSelected(ids);
  syncTeamInfo();
  repo.applyScope(T.selectedIds());
  resetSyncState();
  if (await isConfigured(app)) startLoop(app);
  for (const ev of ['status-changed', 'data-changed', 'views-changed']) app.push(ev);
}

/** a team now has a real key: per-team settings + the BambooHR link domain */
function markTeamReal(team: string, domain: string, myEmployeeId: string) {
  if (teamSetting(team, 'demo', false)) { repo.removeTeamData(team); setTeamSetting(team, 'employeesSyncedAt', 0); }
  setTeamSetting(team, 'demo', false);
  setTeamSetting(team, 'companyDomain', domain);
  setTeamSetting(team, 'myEmployeeId', myEmployeeId);
  repo.setSetting('linkDomain', domain);
}

function markTeamDemo(team: string) {
  repo.removeTeamData(team);
  setTeamSetting(team, 'demo', true);
  setTeamSetting(team, 'companyDomain', 'demo');
  setTeamSetting(team, 'employeesSyncedAt', 0);
  setTeamSetting(team, 'demoRoot', ''); // re-picked at the next sync
}

/** forget one team: Keychain entries, membership, per-team settings */
async function dropTeam(app: TinyApp, id: string) {
  await clearAll(app, id);
  repo.removeTeamData(id);
  for (const k of ['demo', 'companyDomain', 'myEmployeeId', 'employeesSyncedAt']) repo.deleteSetting(T.teamKey(id, k));
  await T.removeTeam(id);
}

/** test-call BambooHR with a key; returns the key owner's employee id */
async function checkKey(companyDomain: string, apiKey: string) {
  const domain = cleanDomain(companyDomain);
  const key = String(apiKey || '').trim();
  if (key.length < 10) throw new Error('That does not look like a BambooHR API key.');
  let me: any;
  try {
    me = await createClient(domain, key).get('employees/0', { fields: 'id,displayName' });
  } catch (e) {
    throw new Error(e instanceof BambooError ? e.message : 'Could not reach BambooHR.');
  }
  const myEmployeeId = String(me?.id ?? '');
  if (!myEmployeeId) throw new Error('BambooHR accepted the key but returned no employee for it.');
  return { domain, key, myEmployeeId };
}

async function postSlack(app: TinyApp, text: string) {
  const hook = await getSlackWebhook(app);
  if (!hook) throw new Error('Add a Slack incoming-webhook URL in Settings first.');
  const res = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  if (!res.ok) throw new Error(`Slack returned ${res.status}`);
}

/** squads the user added by hand: drop team names (case-insensitive) and the
 *  old bundled defaults nobody is assigned to */
function manualSquads(list: string[], map: Record<string, string>): string[] {
  const teamNames = new Set(T.teams().map((t) => t.name.trim().toLowerCase()));
  const used = new Set(Object.values(map));
  return [...new Set([...list, ...used])].filter((q) => q && !teamNames.has(q.trim().toLowerCase()));
}

/** the employees whose API keys the selected teams use — "me" */
/** My Leaves is ONE person: the app user. Other teams may run on a colleague's
 *  key (e.g. the Data Platform lead's), so their key owners are not "me". The
 *  user is the owner of the first configured team's key (the original install),
 *  whatever teams are selected. */
function keyOwnerIds(): string[] {
  for (const t of T.teams()) {
    const id = teamSetting<string | null>(t.id, 'myEmployeeId', null);
    if (id) return [id];
  }
  return [];
}

/** who made a Talent Grid change: the signed-in key owner's BambooHR name, else "You" */
function talentActor(): string {
  const me = teamSetting<string | null>(T.primaryTeam().id, 'myEmployeeId', null);
  return (me && repo.allEmployees().find((e) => e.id === me)?.displayName) || 'You';
}

/** the people an EM rates: everyone in the selected teams' BambooHR reporting
 *  lines, minus the key owners themselves */
function talentRoster(): { bambooId: string; name: string; team: string }[] {
  const me = new Set(T.selectedIds().map((t) => teamSetting<string | null>(t, 'myEmployeeId', null)).filter(Boolean));
  return repo.people().filter((p) => !me.has(p.id)).map((p) => ({ bambooId: p.id, name: p.displayName, team: p.team }));
}

async function settings(app: TinyApp) {
  const squads = await loadSquads();
  return {
    defaultThreshold: repo.getSetting('defaultThreshold', Q.DEFAULT_THRESHOLD),
    thresholds: repo.getSetting<Record<string, number>>('thresholds', {}),
    linkTemplate: repo.getSetting('linkTemplate', Q.DEFAULT_LINK),
    hoursPerDay: repo.getSetting('hoursPerDay', 8),
    // extra squads only — team names are listed as teams, never repeated here
    squads: manualSquads(squads.squads, T.withoutTeamNames(squads.map)),
    squadMap: T.withoutTeamNames(squads.map),
    people: (() => {
      const auto = repo.autoTeams();
      return repo.allEmployees().filter((e) => e.inScope)
        .map((e) => ({ id: e.id, name: e.displayName, team: e.team, autoTeam: auto[e.id] ?? null }))
        .sort((a, b) => (a.autoTeam ?? '').localeCompare(b.autoTeam ?? '') || a.name.localeCompare(b.name));
    })(),
    digest: repo.getSetting<DigestSetting>('digest', DIGEST_DEFAULT),
    longLeavePolicy: Q.longLeavePolicy(),
    // head count per team, so Settings can show each team's slots
    teamHeadcount: repo.people().reduce<Record<string, number>>((m, p) => { m[p.team] = (m[p.team] ?? 0) + 1; return m; }, {}),
    hasSlackWebhook: !!(await getSlackWebhook(app)),
  };
}

/** a Jira call's failure as the board shows it: Jira's own message, a network failure as "Could not reach Jira",
 *  and anything else (a bug on our side) with its real message, never disguised as a network problem */
function jiraFailure(e: unknown): string {
  if (e instanceof JiraError) return e.message;
  const m = e instanceof Error ? e.message : String(e);
  console.error('jira call failed:', e);
  return e instanceof TypeError && /fetch|network/i.test(m) ? 'Could not reach Jira.' : `Could not load from Jira: ${m}`;
}

export const api: Record<string, TinyApiHandler> = {
  // ---- setup / status / sync ----------------------------------------------
  setup: async ({ companyDomain, apiKey, teamName, color }: { companyDomain: string; apiKey: string; teamName?: string; color?: string }, app) => {
    await whenReady();
    const { domain, key, myEmployeeId } = await checkKey(companyDomain, apiKey);
    const team = T.primaryTeam().id;
    if (color) await T.setTeamColor(team, color);
    if (teamName?.trim()) { await T.renameTeam(team, teamName); syncTeamInfo(); }
    stopLoop();
    await settle();
    await setCredentials(app, domain, key, team);
    markTeamReal(team, domain, myEmployeeId);
    resetSyncState();
    startLoop(app);
    return { ok: true, myEmployeeId };
  },

  setupDemo: async ({ teamName, color }: { teamName?: string; color?: string } = {}, app) => {
    await whenReady();
    const team = T.primaryTeam().id;
    if (color) await T.setTeamColor(team, color);
    if (teamName?.trim()) { await T.renameTeam(team, teamName); syncTeamInfo(); }
    stopLoop();
    await settle();
    markTeamDemo(team);
    resetSyncState();
    await syncNow(app, { full: true });
    startLoop(app, { immediate: false });
    return status(app);
  },

  getStatus: async (_: unknown, app) => { await whenReady(); return status(app); },

  /** THE refresh: BambooHR leave and every Jira project, side by side */
  syncNow: async (_: unknown, app) => {
    await whenReady();
    await Promise.all([syncNow(app, { full: true }), (async () => { if (await getJira(app)) await Promise.all([pullAllProjects(app), QP.planProjects().length ? refreshPlan(app, null) : null]); })()]);
    return status(app);
  },

  getSyncLog: async () => { await whenReady(); return repo.syncLog(20); },

  // ---- reads (SQLite only) ----------------------------------------------------
  getLeave: async ({ filters, sort }: { filters: Partial<Filters>; sort?: Sort }) => {
    await whenReady();
    return sortRecords(Q.leave(filters), sort);
  },
  getDrafts: async ({ filters, sort }: { filters: Partial<Filters>; sort?: Sort }) => {
    await whenReady();
    return sortRecords(Q.drafts(filters), sort);
  },
  getCalendar: async ({ filters }: { filters: Partial<Filters> }) => { await whenReady(); return Q.calendar(filters); },
  getCapacity: async ({ filters, sprintId, byMonth }: { filters: Partial<Filters>; sprintId?: string | null; byMonth?: boolean }) => {
    await whenReady();
    return Q.capacity(filters, sprintId, byMonth === true);
  },
  getOverlaps: async ({ filters, threshold }: { filters: Partial<Filters>; threshold?: number }) => {
    await whenReady();
    return Q.overlaps(filters, threshold);
  },
  /** mine: only the API key owner's own leave (My Leaves) */
  getDashboard: async ({ filters, mine }: { filters: Partial<Filters>; mine?: boolean }) => { await whenReady(); return Q.dashboard(mine ? {} : filters, mine ? keyOwnerIds() : undefined); },
  getYearSummary: async ({ filters, year, mine }: { filters: Partial<Filters>; year: number; mine?: boolean }) => {
    await whenReady(); return Q.year(mine ? {} : filters, Number(year), mine ? keyOwnerIds() : undefined);
  },
  getLongLeave: async ({ filters, year }: { filters: Partial<Filters>; year: number }) => { await whenReady(); return Q.longLeave(filters, Number(year)); },
  getLongLeaveCoverage: async ({ filters }: { filters: Partial<Filters> }) => { await whenReady(); return Q.longLeaveCoverage(filters); },
  // ---- writes to BambooHR (the only ones) -----------------------------------
  /** approve one draft (requested) leave request. Only for people in my
   *  reporting line, only from "requested"; BambooHR itself decides whether
   *  this account may approve it. */
  approveRequest: async ({ id }: { id: string }, app) => {
    await whenReady();
    const req = repo.requestById(String(id ?? ''));
    if (!req || !req.inScope) throw new Error('That request is not in your team’s leave.');
    if (req.bambooStatus !== 'requested') throw new Error('Only draft (requested) leave can be approved — this one is already ' + req.bambooStatus + '.');
    // approve with the key of a selected team this person belongs to
    const teamIds = repo.teamsOf(req.employeeId, T.selectedIds());
    let c = null;
    for (const t of teamIds) if ((c = await clientFor(app, t))) break;
    if (!c) throw new Error('Not signed in to BambooHR for this person’s team.');
    try {
      await c.client.put(`time_off/requests/${encodeURIComponent(req.id)}/status`, { status: 'approved' });
    } catch (e) {
      const st = e instanceof BambooError ? e.status : 0;
      throw new Error(
        st === 403 ? 'BambooHR refused: your account can’t approve this request (only its approver can).'
          : st === 404 ? 'BambooHR no longer has this request — it may have been cancelled. Refresh to update.'
          : st === 400 || st === 409 ? 'BambooHR wouldn’t change it — it may already be approved or cancelled. Refresh to update.'
          : e instanceof Error ? e.message : 'Could not reach BambooHR.');
    }
    repo.setRequestStatus(req.id, 'approved');
    app.push('data-changed');
    return { ok: true };
  },

  /** approving this draft would break its team's long-leave policy? (null = no long leave / fine to ask plainly) */
  checkLongLeavePolicy: async ({ id }: { id: string }) => { await whenReady(); return Q.policyCheck(String(id ?? '')); },

  getQuarterCapacity: async ({ filters, year, q }: { filters: Partial<Filters>; year: number; q: number }) => {
    await whenReady(); return Q.quarterCapacity(filters, Number(year), Number(q));
  },
  getSummary: async ({ filters }: { filters: Partial<Filters> }) => { await whenReady(); return Q.summary(filters); },
  getLookups: async () => { await whenReady(); return { ...Q.lookups(), today: today() }; },

  // ---- project health (projects live in <data>/projects.json; Jira is read-only) --
  getProjects: async (_: unknown, app) => {
    await whenReady();
    const jira = await getJira(app);
    if (jira) void refreshStale(app);
    const links = P.links();
    return { jiraSite: jira?.site ?? null, projects: P.projects().map((p) => Q.projectHealth(p, links)), people: Q.linkablePeople() };
  },
  /** people board: each person's capacity across every project's epics, per sprint */
  getAllocation: async (_: unknown, app) => {
    await whenReady();
    const jira = await getJira(app);
    if (jira) void refreshStale(app);
    return { jiraSite: jira?.site ?? null, ...Q.peopleAllocation(P.projects(), P.links(), SW.sprintWork()) };
  },
  /** saves, then pulls the idea's epics + tickets */
  saveProject: async (input: unknown, app) => {
    await whenReady();
    const p = await P.saveProject(input);
    const warning = p.jira ? null : await pullProject(app, p.id);
    app.push('data-changed');
    return { id: p.id, warning };
  },
  deleteProject: async ({ id }: { id: string }, app) => {
    await whenReady();
    const pid = String(id ?? '');
    const ok = await P.deleteProject(pid);
    tried.delete(pid);
    app.push('data-changed');
    return { ok };
  },
  /** id = one project; none = all */
  refreshProjects: async ({ id }: { id?: string } = {}, app) => {
    await whenReady();
    if (!id) { const errors = await pullAllProjects(app); return { refreshed: P.projects().length - errors.length, errors }; }
    const w = await pullProject(app, String(id));
    app.push('data-changed');
    return { refreshed: w ? 0 : 1, errors: w ? [w] : [] };
  },
  /** sprint scope: committed at the start vs added mid-sprint (and from where) vs removed */
  getSprintScope: async ({ id, sprint }: { id: string; sprint?: string | null }, app) => {
    await whenReady();
    const p = P.projectById(String(id ?? ''));
    if (!p) throw new Error('No such project.');
    const j = await getJira(app);
    if (!j) throw new Error('Connect Jira in Settings first.');
    const jc = createJira(j.site, j.email, j.token);
    try { return await Q.sprintScopeFor(p, sprint ? String(sprint) : null, (keys) => jc.sprintHistory(keys)); }
    catch (e) { throw new Error(e instanceof JiraError ? e.message : String((e as Error)?.message ?? e)); }
  },
  /** the forecast report against a chosen earlier run */
  getForecastReport: async ({ id, compareWith }: { id: string; compareWith?: string | null }) => {
    await whenReady();
    const p = P.projectById(String(id ?? ''));
    if (!p) throw new Error('No such project.');
    return Q.forecastReport(p, P.links(), compareWith ? String(compareWith) : null);
  },
  /** paste a "Snapshot for next run" from the Confluence forecast page as a baseline */
  importRun: async ({ id, text }: { id: string; text: string }, app) => {
    await whenReady();
    const run = parseSnapshot(String(text ?? ''));
    await P.saveRun(String(id ?? ''), run);
    app.push('data-changed');
    return { date: run.date, tickets: Object.keys(run.t).length };
  },
  deleteRun: async ({ id, date }: { id: string; date: string }, app) => {
    await whenReady();
    await P.deleteRun(String(id ?? ''), String(date ?? ''));
    app.push('data-changed');
    return { ok: true };
  },
  /** link a Jira assignee to a BambooHR person so their leave counts */
  linkPerson: async ({ accountId, employeeId }: { accountId: string; employeeId: string }, app) => {
    await whenReady();
    const emp = String(employeeId ?? '');
    if (emp && !Q.linkablePeople().some((p) => p.id === emp)) throw new Error('That person is not in your team.');
    await P.setLink(String(accountId ?? ''), emp);
    app.push('data-changed');
    return { ok: true };
  },
  /** link a team member to a Jira account by hand — an account id, a profile
   *  link (…/people/<id>), or JQL with "assignee = <id>" — then re-pull the team's sprint tickets */
  linkJiraAccount: async ({ employeeId, account }: { employeeId: string; account: string }, app) => {
    await whenReady();
    const emp = String(employeeId ?? '');
    if (!Q.linkablePeople().some((p) => p.id === emp)) throw new Error('That person is not in your team.');
    const id = parseAccountId(String(account ?? ''));
    if (!id) throw new Error('Paste a Jira account id (e.g. 5efe9be2…), their Jira profile link, or JQL with “assignee = <id>”.');
    // one account per person: drop links they had to other accounts
    for (const [acc, e] of Object.entries(P.links())) if (e === emp && acc !== id) await P.setLink(acc, '');
    await P.setLink(id, emp);
    const w = await pullSprintWork(app);
    app.push('data-changed');
    const n = SW.sprintWork()?.tickets.filter((t) => t.assigneeId === id).length ?? 0;
    return { ok: true, accountId: id, tickets: n, warning: w };
  },
  /** a board crashed while rendering: keep the last few in <data>/ui-errors.log (newest last) for diagnosis */
  reportUiError: async ({ view, message, stack }: { view?: string; message?: string; stack?: string }) => {
    const path = dataPath('ui-errors.log');
    let old = '';
    try { old = new TextDecoder().decode(await tjs.readFile(path)); } catch { /* first one */ }
    const entry = `${new Date().toISOString()} [${String(view ?? '?').slice(0, 40)}] ${String(message ?? '').slice(0, 500)}\n${String(stack ?? '').slice(0, 4000)}\n\n`;
    await tjs.writeFile(path, new TextEncoder().encode((old + entry).slice(-50_000)));
    return { ok: true };
  },
  /** the Guardsix Release Schedule Confluence page, live (nothing cached); the page parses it */
  getReleaseSchedule: async (_: unknown, app) => {
    const j = await getJira(app);
    if (!j) return { jiraSite: null, products: RELEASE_PRODUCTS, page: null, fetchedAt: new Date().toISOString() };
    try { return { jiraSite: j.site, products: RELEASE_PRODUCTS, page: await createJira(j.site, j.email, j.token, 60_000).confluencePage(RELEASE_SCHEDULE_PAGE), fetchedAt: new Date().toISOString() }; }
    catch (e) { throw new Error(e instanceof JiraError ? e.message : 'Could not reach Confluence.'); }
  },
  // ---- sprint report, SOC Workflow + Data Platform + ABRD + Fleet + EDR (live: the mapping page + Jira, nothing cached) ----
  /** every team's sprints on the Sprint Mapping – Webx page (tagged soc / dp / abrd / fleet / edr; PLUG's from its Jira board), to pick from */
  getSprintMapping: async (_: unknown, app) => {
    const base = { pageUrl: SPRINT_MAPPING_URL, prompt: SPRINT_PROMPT, today: today() };
    const j = await getJira(app);
    if (!j) return { ...base, jiraSite: null, sprints: [], error: 'Connect Jira in Settings to build the sprint report.' };
    const bad = SR.checkSite(j.site);
    if (bad) return { ...base, jiraSite: j.site, sprints: [], error: bad };
    try {
      const m = await SR.sprintMapping(createJira(j.site, j.email, j.token, 60_000));
      return { ...base, jiraSite: j.site, sprints: m.sprints, pageUrl: m.pageUrl, error: m.sprints.length ? null : 'No SOC Workflow, Data Platform, ABRD, Fleet, EDR or PLUG sprints found on the Sprint Mapping page or the PLUG board.' };
    } catch (e) { return { ...base, jiraSite: j.site, sprints: [], error: jiraFailure(e) }; }
  },
  /** the report for one sprint: its exact name from the page, or "Sprint 6" (this quarter, of `team`: soc | dp | abrd | fleet | edr | plug) */
  getSprintReport: async ({ sprint, team }: { sprint: string; team?: string }, app) => {
    const j = await getJira(app);
    if (!j) throw new Error('Connect Jira in Settings to build the sprint report.');
    const bad = SR.checkSite(j.site);
    if (bad) throw new Error(bad);
    const name = String(sprint ?? '').slice(0, 80);
    await whenReady();
    const source = sprintPeople();
    try { return { jiraSite: j.site, fetchedAt: new Date().toISOString(), report: await SR.sprintReport(createJira(j.site, j.email, j.token, 60_000), name, source, teamParam(team)) }; }
    catch (e) { throw new Error(e instanceof Error && !(e instanceof JiraError) && !(e instanceof TypeError) ? e.message : jiraFailure(e)); }
  },
  /** people for the sprint board's person lookup: Jira users matching `query` (names + account ids only) */
  findSprintPeople: async ({ query }: { query: string }, app) => {
    const j = await getJira(app);
    if (!j) throw new Error('Connect Jira in Settings to look people up.');
    try { return await createJira(j.site, j.email, j.token).searchUsers(String(query ?? '')); }
    catch (e) { throw new Error(jiraFailure(e)); }
  },
  /** one person's sprint details, any team and any project (this quarter's sprints) */
  /** overtime per project (Overview / Projects boards): HR's records whose task mentions the project, by person
   *  and sprint. The page sends each project's keys, name, window and sprint calendar. */
  getProjectOvertime: async ({ projects }: { projects?: ProjectOtQuery[] } = {}, app) => {
    const j = await getJira(app);
    if (!j) return { jiraSite: null, projects: [], links: [], error: 'Connect Jira in Settings to read overtime.' };
    const bad = SR.checkSite(j.site);
    if (bad) return { jiraSite: j.site, projects: [], links: [], error: bad };
    const str = (x: unknown, max: number) => String(x ?? '').slice(0, max);
    const qs: ProjectOtQuery[] = (Array.isArray(projects) ? projects : []).slice(0, 100).map((q) => ({
      id: str(q?.id, 80), name: str(q?.name, 120), from: str(q?.from, 10), to: str(q?.to, 10),
      keys: (Array.isArray(q?.keys) ? q.keys : []).slice(0, 5000).map((k) => str(k, 20)).filter((k) => /^[A-Z][A-Z0-9]{1,9}-\d{1,7}$/i.test(k)),
      sprints: (Array.isArray(q?.sprints) ? q.sprints : []).slice(0, 200).map((s) => ({ name: str(s?.name, 120), startDate: str(s?.startDate, 10), endDate: str(s?.endDate, 10) }))
        .filter((s) => s.name && /^\d{4}-\d{2}-\d{2}$/.test(s.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(s.endDate)),
      ticketSprints: Object.fromEntries(Object.entries(q?.ticketSprints && typeof q.ticketSprints === 'object' ? q.ticketSprints : {}).slice(0, 5000)
        .filter(([k, v]) => /^[A-Z][A-Z0-9]{1,9}-\d{1,7}$/i.test(k) && Array.isArray(v))
        .map(([k, v]) => [k, (v as any[]).slice(0, 30).map((s) => {
          const day = (x: unknown) => { const d = str(x, 10); return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null; };
          return { name: str(s?.name, 120), startDate: day(s?.startDate), endDate: day(s?.endDate) };
        }).filter((s) => s.name)])),
    }));
    try { return { jiraSite: j.site, ...(await projectsOvertime(createJira(j.site, j.email, j.token, 60_000), j.site, qs)) }; }
    catch (e) { return { jiraSite: j.site, projects: [], links: [], error: `Overtime could not be read — ${jiraFailure(e)}` }; }
  },
  getPersonSprint: async ({ accountId, name }: { accountId: string; name?: string }, app) => {
    const j = await getJira(app);
    if (!j) throw new Error('Connect Jira in Settings to look people up.');
    const bad = SR.checkSite(j.site);
    if (bad) throw new Error(bad);
    await whenReady();
    try { return { jiraSite: j.site, person: await SR.personSprintReport(createJira(j.site, j.email, j.token, 60_000), String(accountId ?? ''), String(name ?? '').slice(0, 80), sprintPeople(), j.site) }; }
    catch (e) { throw new Error(e instanceof Error && !(e instanceof JiraError) && !(e instanceof TypeError) ? e.message : jiraFailure(e)); }
  },
  /** each person's burn across the team's sprints up to `sprint` (the person panel's charts; names only) */
  getSprintHistory: async ({ sprint, team }: { sprint: string; team?: string }, app) => {
    const j = await getJira(app);
    if (!j) throw new Error('Connect Jira in Settings to build the sprint report.');
    const bad = SR.checkSite(j.site);
    if (bad) throw new Error(bad);
    await whenReady();
    try { return await SR.sprintHistoryReport(createJira(j.site, j.email, j.token, 60_000), String(sprint ?? '').slice(0, 80), sprintPeople(), teamParam(team), j.site); }
    catch (e) { throw new Error(e instanceof Error && !(e instanceof JiraError) && !(e instanceof TypeError) ? e.message : jiraFailure(e)); }
  },
  // ---- release readiness (live from Jira on every call; nothing cached) ---------
  getReleaseEpics: async ({ product }: { product?: string } = {}, app) => {
    const p = releaseProduct(product);
    const base = { products: RELEASE_PRODUCTS, product: p.id };
    const j = await getJira(app);
    if (!j) return { ...base, jiraSite: null, epics: [] };
    try { return { ...base, jiraSite: j.site, epics: await createJira(j.site, j.email, j.token).releaseEpics(p.project) }; }
    catch (e) { throw new Error(jiraFailure(e)); }
  },
  /** capacity burned on this quarter's release epics, every product line (or one); live, nothing cached */
  getReleaseBurn: async ({ product }: { product?: string } = {}, app) => {
    const j = await getJira(app);
    const quarter = releaseQuarter(today());
    if (!j) return { jiraSite: null, fetchedAt: new Date().toISOString(), burn: null };
    const jira = createJira(j.site, j.email, j.token, 60_000);
    const lines = product ? [releaseProduct(product)] : [...RELEASE_PRODUCTS];
    try {
      const epics = (await Promise.all(lines.map(async (p) => (await jira.releaseEpics(p.project)).map((e) => ({ ...e, product: p.name, project: p.project }))))).flat();
      const { tasks, incomplete } = await jira.releaseBurnTasks(epics.map((e) => e.key));
      // each task's team: its assignee matched to a person (manual link, email, name — like the People board), then their squad
      const people = repo.peopleWithEmail(), links = P.links();
      const teamOf = new Map(repo.people().map((p) => [p.id, p.team]));
      const nameOf = new Map(people.map((p) => [p.id, p.displayName]));
      const withTeams = tasks.map((t) => {
        if (!t.assignee) return { ...t, assignee: null, team: NO_ASSIGNEE, person: null };
        const id = matchPerson(t.assignee, people, links).id;
        // only a display name goes on (for the by-assignee view): never the email or account id
        const person = (id && nameOf.get(id)) || t.assignee.name || 'Unnamed assignee';
        return { ...t, assignee: null, team: (id && teamOf.get(id)) || OTHER_TEAMS, person };
      });
      return { jiraSite: j.site, fetchedAt: new Date().toISOString(), burn: quarterBurn(epics, withTeams, quarter, incomplete) };
    } catch (e) { throw new Error(jiraFailure(e)); }
  },
  getReleaseBugs: async ({ product }: { product?: string } = {}, app) => {
    const j = await getJira(app);
    const quarter = releaseQuarter(today());
    if (!j) return { jiraSite: null, fetchedAt: new Date().toISOString(), bugs: null };
    const jira = createJira(j.site, j.email, j.token, 60_000);
    const lines = product ? [releaseProduct(product)] : [...RELEASE_PRODUCTS];
    // one query per line, so a project this account cannot see fails alone
    const per = await Promise.all(lines.map(async (p) => {
      try { return { product: p.name, project: p.project, ...(await jira.quarterBugs(p.project)) }; }
      catch (e) { return { product: p.name, project: p.project, bugs: [], error: jiraFailure(e) }; }
    }));
    if (per.every((l) => 'error' in l && l.error)) throw new Error((per[0] as { error: string }).error);
    return { jiraSite: j.site, fetchedAt: new Date().toISOString(), bugs: quarterBugs(per, quarter) };
  },
  getRelease: async ({ epic }: { epic: string }, app) => {
    await whenReady();
    const key = String(epic ?? '').trim().toUpperCase();
    if (!RELEASE_EPIC_KEY.test(key)) throw new Error(EPIC_KEY_HINT);
    const j = await getJira(app);
    if (!j) throw new Error('Connect Jira in Settings to see release readiness.');
    const jira = createJira(j.site, j.email, j.token);
    try {
      const { epic: e, tasks, incomplete } = await jira.releaseTasks(key);
      const view = releaseView(e, tasks, today(), { incomplete, planningDate: R.planningDate(key) });
      const v = view.release.version;
      const project = key.split('-')[0];
      // recent customer bugs: read alongside, and a failure here never sinks the board
      const recentRead = jira.recentCustomerBugs(project, RECENT_BUG_DAYS)
        .then((r) => recentBugs(r.bugs, v?.name ?? null, { days: RECENT_BUG_DAYS, project, jql: r.jql, incomplete: r.incomplete }))
        .catch((e) => recentBugs([], v?.name ?? null, { days: RECENT_BUG_DAYS, project, jql: recentCustomerBugJql(project).replace(/ ORDER BY .*$/, ''), error: jiraFailure(e) }));
      // companion projects (IM for SIEM): no fix versions, so their open tickets + those done this quarter, by status
      const since = releaseQuarter(today()).from;
      const companionRead = Promise.all((RELEASE_PRODUCTS.find((p) => p.project === project)?.companions ?? []).map((c) =>
        jira.companionTickets(c.project, since)
          .then((r) => companionView(c, r.tickets, { jql: r.jql, since, incomplete: r.incomplete }))
          .catch((e) => companionView(c, [], { jql: companionJql(c.project, since).replace(/ ORDER BY .*$/, ''), since, error: jiraFailure(e) }))));
      const outside = v ? await jira.outsideEpic(v.id, key) : { tickets: [], incomplete: false };
      const [recent, companions] = await Promise.all([recentRead, companionRead]);
      return { jiraSite: j.site, fetchedAt: new Date().toISOString(), ...view, outside: { version: v?.name ?? null, ...outside, counts: outsideCounts(outside.tickets) },
        checks: releaseChecks(tasks, outside.tickets, companions.flatMap((c) => c.tickets)), recentBugs: recent, companions };
    } catch (e) { throw new Error(jiraFailure(e)); }
  },
  // ---- customer-reported bug heatmap (synced to SQLite; reads never call Jira) ----
  /** one level of the heatmap, plus every project's sync state */
  getBugHeatmap: async (query: HeatQuery, app) => {
    await whenReady();
    const j = await getJira(app);
    return { jiraSite: j?.site ?? null, syncing: BH.isSyncing(), projects: BH.statuses(), registry: BH.getRegistry(), view: BH.view(query) };
  },
  getBugRegistry: async () => { await whenReady(); return { text: BH.registryText(), registry: BH.getRegistry() }; },
  saveBugRegistry: async ({ text }: { text: string }, app) => {
    await whenReady();
    const r = await BH.saveRegistry(String(text ?? ''));
    void BH.syncBugs(app).catch(() => { /* recorded per project */ }); // new / changed projects fill in
    return r;
  },
  /** Jira projects this account can see; also checks the registry's keys */
  discoverBugProjects: async (_: unknown, app) => { await whenReady(); const d = await BH.discover(app); return { ...d, projects: d.projects, statuses: BH.statuses() }; },
  /** start a sync (all enabled projects, or some); returns at once, the board hears "bugs-changed" */
  syncBugHeatmap: async ({ projects, full }: { projects?: string[]; full?: boolean } = {}, app) => {
    await whenReady();
    if (!(await getJira(app))) throw new Error('Connect Jira in Settings to sync customer bugs.');
    void BH.syncBugs(app, { projects: Array.isArray(projects) ? projects.map(String) : undefined, full: !!full }).catch(() => {});
    return { ok: true };
  },
  reconcileBugHeatmap: async ({ project, year }: { project: string; year: number }, app) => {
    await whenReady();
    try { return await BH.reconcile(app, String(project), Number(year)); } catch (e) { throw new Error(jiraFailure(e)); }
  },
  exportBugHeatmap: async ({ query, format, path }: { query: HeatQuery; format: 'csv' | 'xlsx'; path: string }) => {
    await whenReady();
    return BH.exportView(query, format === 'xlsx' ? 'xlsx' : 'csv', path);
  },
  setReleasePlanningDate: async ({ epic, date }: { epic: string; date: string | null }) => {
    await whenReady();
    await R.setPlanningDate(String(epic ?? '').trim().toUpperCase(), date ? String(date) : null);
    return { ok: true };
  },
  // ---- quarter plan (<data>/quarter-plans.json; Jira epic estimates, BambooHR leave) --
  getQuarterPlan: async ({ quarter }: { quarter?: string } = {}, app) => {
    await whenReady();
    const j = await getJira(app);
    // planning is for the NEXT quarter: that's the default
    const current = currentPlanQuarter();
    const q = isQuarter(quarter) ? quarter : shiftQuarter(current, 1);
    if (j) void refreshPlanStale(app, q);
    return {
      jiraSite: j?.site ?? null, quarters: planQuarters(q), refreshing: planRun !== null, current, next: shiftQuarter(current, 1),
      roster: repo.people().map((p) => ({ id: p.id, name: p.displayName, team: p.team })),
      ...planView(q),
    };
  },
  saveQuarterSettings: async (s: unknown, app) => { await whenReady(); const r = await QP.saveSettings(s); app.push('data-changed'); return r; },
  saveQuarterProject: async (input: unknown, app) => { await whenReady(); const p = await QP.saveProject(input); app.push('data-changed'); return { id: p.id }; },
  deleteQuarterProject: async ({ id }: { id: string }, app) => { await whenReady(); const ok = await QP.deleteProject(String(id ?? '')); app.push('data-changed'); return { ok }; },
  /** blocked when the epic is on another plan project (any quarter); fetched from Jira when connected */
  linkQuarterEpic: async ({ projectId, key }: { projectId: string; key: string }, app) => {
    await whenReady();
    const k = QP.checkLink(String(projectId ?? ''), key);
    const j = await getJira(app);
    let epic: PlanEpic = { key: k, summary: '', status: '', done: false, jiraDays: null, manualDays: null, fetchedAt: null, error: j ? null : 'Jira not connected' };
    if (j) {
      try {
        const e = await createJira(j.site, j.email, j.token).epic(k);
        epic = { key: k, summary: e.summary, status: e.status, done: e.done, jiraDays: e.estimateDays && e.estimateDays > 0 ? e.estimateDays : null, manualDays: null, fetchedAt: new Date().toISOString(), error: null };
      } catch (x) { throw new Error(x instanceof JiraError ? x.message : 'Could not reach Jira.'); }
    }
    await logged(String(projectId), () => QP.linkEpic(String(projectId), k, epic));
    app.push('data-changed');
    return { ok: true, warning: j ? null : 'Jira is not connected: the epic is linked without its Jira estimate. Enter a manual estimate, or connect Jira in Settings.' };
  },
  unlinkQuarterEpic: async ({ projectId, key }: { projectId: string; key: string }, app) => {
    await whenReady();
    const pid = String(projectId ?? '');
    await logged(pid, () => QP.unlinkEpic(pid, String(key ?? '').toUpperCase()));
    app.push('data-changed');
    return { ok: true };
  },
  setManualEstimate: async ({ key, days }: { key: string; days: number | null }, app) => {
    await whenReady();
    const k = String(key ?? '').toUpperCase();
    await logged(QP.projectOfEpic(k)?.id ?? '', () => QP.setManual(k, days));
    app.push('data-changed');
    return { ok: true };
  },
  /** the project's own high-level estimate: used until one of its epics has an estimate */
  setProjectEstimate: async ({ projectId, days }: { projectId: string; days: number | null }, app) => {
    await whenReady();
    await QP.setProjectEstimate(String(projectId ?? ''), days);
    app.push('data-changed');
    return { ok: true };
  },
  setQuarterMember: async ({ projectId, personId, pct }: { projectId: string; personId: string; pct: number | null }, app) => {
    await whenReady();
    const id = String(personId ?? '');
    const who = repo.people().find((p) => p.id === id);
    if (!who && pct) throw new Error('That person is not in the selected teams.');
    await QP.setMember(String(projectId ?? ''), id, who?.displayName ?? '', pct);
    app.push('data-changed');
    return { ok: true };
  },
  refreshQuarterPlan: async ({ quarter }: { quarter?: string } = {}, app) => {
    await whenReady();
    const errors = await refreshPlan(app, isQuarter(quarter) ? quarter : null);
    return { errors };
  },
  markEstimateChangeSeen: async ({ id }: { id: string }, app) => { await whenReady(); await QP.markSeen(String(id ?? '')); app.push('data-changed'); return { ok: true }; },
  // ---- talent grid (the EM's own data, <data>/talent.json) ----------------------
  getTalent: async () => { await whenReady(); return TG.talentState(talentRoster()); },
  saveTalentEmployee: async (input: unknown) => { await whenReady(); return TG.saveEmployee(input, talentActor(), talentRoster()); },
  deleteTalentEmployee: async ({ id }: { id: string }) => { await whenReady(); await TG.deleteEmployee(id); return { ok: true }; },
  moveTalentEmployee: async ({ id, rev, layout, box }: { id: string; rev: number; layout: number; box: string }) => {
    await whenReady();
    return TG.moveEmployee(id, rev, layout, box, talentActor());
  },
  undoTalentMove: async ({ id, rev, previous, layout }: { id: string; rev: number; previous: unknown; layout: number }) => {
    await whenReady();
    return TG.undoMove(id, rev, previous, layout, talentActor());
  },
  setTalentWeights: async ({ level, weights }: { level: string; weights: unknown }) => { await whenReady(); return TG.setWeights(level, weights, talentActor()); },
  setTalentLayout: async ({ layout }: { layout: number }) => { await whenReady(); return { layout: await TG.setLayout(layout) }; },
  exportTalentCsv: async ({ path }: { path: string }) => {
    await whenReady();
    if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Choose where to save the file.');
    await tjs.writeFile(path, new TextEncoder().encode(TG.csv(talentRoster())));
    return { path };
  },
  exportTalentBackup: async ({ path }: { path: string }) => {
    await whenReady();
    if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Choose where to save the file.');
    await tjs.writeFile(path, new TextEncoder().encode(TG.backup()));
    return { path };
  },
  importTalentBackup: async ({ path, mode }: { path: string; mode: string }) => {
    await whenReady();
    if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Choose a backup file.');
    let text: string;
    try { text = new TextDecoder().decode(await tjs.readFile(path)); } catch { throw new Error('Could not read that file.'); }
    return TG.importBackup(text, mode === 'replace' ? 'replace' : 'merge', talentActor());
  },
  getJiraStatus: async (_: unknown, app) => { const j = await getJira(app); return { configured: !!j, site: j?.site ?? null, email: j?.email ?? null }; },
  /** checks the token against /myself before keeping it */
  setJira: async ({ site, email, token }: { site: string; email: string; token: string }, app) => {
    const s = cleanSite(site);
    const em = String(email ?? '').trim();
    const tk = String(token ?? '').trim();
    if (!/^[^@\s]+@[^@\s]+$/.test(em)) throw new Error('Enter the email of your Atlassian account.');
    if (tk.length < 10) throw new Error('That does not look like a Jira API token.');
    try { await createJira(s, em, tk).myself(); }
    catch (e) { throw new Error(jiraFailure(e)); }
    await setJira(app, { site: s, email: em, token: tk });
    return { configured: true, site: s, email: em };
  },
  clearJira: async (_: unknown, app) => { await setJira(app, null); return { configured: false, site: null, email: null }; },

  // ---- saved views --------------------------------------------------------------
  listViews: async () => { await whenReady(); return repo.listViews(); },
  saveView: async ({ name, filters }: { name: string; filters: unknown }, app) => {
    await whenReady();
    const n = String(name || '').trim().slice(0, 80);
    if (!n) throw new Error('Give the view a name.');
    repo.saveView(n, filters ?? {});
    app.push('views-changed');
    return repo.listViews();
  },
  deleteView: async ({ name }: { name: string }, app) => {
    await whenReady();
    repo.deleteView(String(name));
    app.push('views-changed');
    return repo.listViews();
  },

  // ---- export (the page picks the path with the native save dialog) -----------
  exportCsv: async ({ filters, sort, path }: { filters: Partial<Filters>; sort?: Sort; path: string }) => {
    await whenReady();
    return writeExport(path, filters, sort, 'csv');
  },
  exportXlsx: async ({ filters, sort, path }: { filters: Partial<Filters>; sort?: Sort; path: string }) => {
    await whenReady();
    return writeExport(path, filters, sort, 'xlsx');
  },

  // ---- settings ---------------------------------------------------------------
  getSettings: async (_: unknown, app) => { await whenReady(); return settings(app); },
  saveSettings: async (s: any, app) => {
    await whenReady();
    const frac = (v: unknown) => { const n = Number(v); return n > 0 && n <= 1 ? n : null; };
    if (s.defaultThreshold !== undefined && frac(s.defaultThreshold)) repo.setSetting('defaultThreshold', frac(s.defaultThreshold));
    if (s.thresholds && typeof s.thresholds === 'object') {
      const t: Record<string, number> = {};
      for (const [k, v] of Object.entries(s.thresholds)) if (frac(v)) t[k] = frac(v)!;
      repo.setSetting('thresholds', t);
    }
    if (typeof s.linkTemplate === 'string' && /^https:\/\//.test(s.linkTemplate)) repo.setSetting('linkTemplate', s.linkTemplate);
    if (s.hoursPerDay !== undefined && Number(s.hoursPerDay) > 0 && Number(s.hoursPerDay) <= 24) repo.setSetting('hoursPerDay', Number(s.hoursPerDay));
    if (s.digest && typeof s.digest === 'object') {
      const cur = repo.getSetting<DigestSetting>('digest', DIGEST_DEFAULT);
      repo.setSetting('digest', {
        ...cur, enabled: !!s.digest.enabled,
        weekday: Math.max(0, Math.min(6, Number(s.digest.weekday ?? cur.weekday) | 0)),
        hour: Math.max(0, Math.min(23, Number(s.digest.hour ?? cur.hour) | 0)),
      });
    }
    if (s.longLeavePolicy && typeof s.longLeavePolicy === 'object') repo.setSetting('longLeavePolicy', cleanPolicy(s.longLeavePolicy));
    if (s.slackWebhook !== undefined) {
      const url = String(s.slackWebhook || '').trim();
      if (url && !/^https:\/\/hooks\.slack\.com\//.test(url)) throw new Error('Slack webhook URLs start with https://hooks.slack.com/');
      await setSlackWebhook(app, url || null);
    }
    if (s.squadMap && typeof s.squadMap === 'object') {
      const map: Record<string, string> = {};
      for (const [id, team] of Object.entries(s.squadMap)) if (typeof team === 'string' && team) map[id] = team;
      const clean = T.withoutTeamNames(map);
      const squads = manualSquads(Array.isArray(s.squads) ? s.squads.map(String).filter(Boolean) : [], clean);
      await saveSquads(clean, squads);
      repo.applySquads(clean);
    }
    app.push('data-changed');
    return settings(app);
  },

  // ---- weekly digest -------------------------------------------------------------
  getDigest: async () => { await whenReady(); return Q.digest(); },
  sendDigest: async (_: unknown, app) => {
    await whenReady();
    await postSlack(app, Q.digest().text);
    repo.setSetting('digest', { ...repo.getSetting<DigestSetting>('digest', DIGEST_DEFAULT), lastSent: today() });
    return { ok: true };
  },

  // ---- resource panel (sampling runs only while it is open) ----------------------
  resourcesOpen: async (_: unknown, app) => {
    startSampling((s) => app.push('resources', s));
    return true;
  },
  resourcesClose: async () => { stopSampling(); return true; },
  getResourceUsage: async () => {
    await whenReady();
    let dbSizeMb = 0;
    for (const suffix of ['', '-wal']) {
      try { dbSizeMb += Number((await tjs.stat(dataPath(dbFile() + suffix))).size) / 1048576; } catch { /* none */ }
    }
    const good = repo.lastGoodSync();
    const s = latestSnapshot();
    const c = repo.counts();
    return {
      processes: s?.processes ?? [],
      totals: s?.totals ?? null,
      attribution: s?.attribution ?? null,
      history: resourceHistory(),
      dbSizeMb: Math.round(dbSizeMb * 100) / 100,
      records: c.requests,
      leaveDays: c.days,
      people: c.people,
      lastSync: good ? { at: good.at, durationMs: good.duration_ms, records: good.records } : null,
    };
  },

  // ---- teams: one API key per team; view one team or several at once --------
  /** view just this team */
  switchTeam: async ({ id }: { id: string }, app) => {
    await whenReady();
    await reselect(app, [String(id)]);
    return status(app);
  },

  /** view several teams at once (their union) */
  selectTeams: async ({ ids }: { ids: string[] }, app) => {
    await whenReady();
    await reselect(app, Array.isArray(ids) ? ids.map(String) : []);
    return status(app);
  },

  /** new team: check its key first, store it under the new team, then view it */
  addTeam: async ({ name, companyDomain, apiKey, demo, color }: { name: string; companyDomain?: string; apiKey?: string; demo?: boolean; color?: string }, app) => {
    await whenReady();
    const checked = demo ? null : await checkKey(companyDomain ?? '', apiKey ?? '');
    const team = await T.addTeam(name, color);
    try {
      if (checked) {
        await setCredentials(app, checked.domain, checked.key, team.id);
        markTeamReal(team.id, checked.domain, checked.myEmployeeId);
      } else markTeamDemo(team.id);
      await reselect(app, [team.id]);
    } catch (e) {
      await dropTeam(app, team.id).catch(() => {});
      throw e;
    }
    return status(app);
  },

  setTeamColor: async ({ id, color }: { id?: string; color: string }, app) => {
    await whenReady();
    await T.setTeamColor(id ? String(id) : T.primaryTeam().id, String(color ?? ''));
    app.push('status-changed');
    return status(app);
  },

  renameTeam: async ({ id, name }: { id?: string; name: string }, app) => {
    await whenReady();
    await T.renameTeam(id ? String(id) : T.primaryTeam().id, name);
    { const sq = await loadSquads(); const clean = T.withoutTeamNames(sq.map); await saveSquads(clean, manualSquads(sq.squads, clean)); repo.applySquads(clean); }
    syncTeamInfo();
    app.push('status-changed');
    app.push('data-changed'); // people's default squad is the team name
    return status(app);
  },

  /** delete a team (default: the first selected): its key and its people */
  removeTeam: async ({ id }: { id?: string } = {}, app) => {
    await whenReady();
    stopLoop();
    await settle();
    await dropTeam(app, id ? String(id) : T.primaryTeam().id);
    syncTeamInfo();
    repo.applyScope(T.selectedIds());
    resetSyncState();
    if (await isConfigured(app)) startLoop(app);
    for (const ev of ['status-changed', 'data-changed', 'views-changed']) app.push(ev);
    return status(app);
  },

  // ---- sign out = remove the (first selected) team ------------------------------
  signOut: async (_: unknown, app, meta) => api.removeTeam({}, app, meta),
};

// ---- Jira project pulls: one run at a time, shared by Sync and the background ----
let jiraRun: Promise<string[]> | null = null;
let jiraRunAll = false; // the running pull covers every project (not only stale ones)
let jiraGen = 0, jiraStarted = 0; // a stalled pull (Mac slept mid-pull) is abandoned, like a stalled sync
const tried = new Map<string, number>(); // project id → last attempt (a failure must not retry on every reload)

/** pull every project (Sync), or only those over an hour old (background);
 *  joins a run already going — a full request after a stale-only run re-runs in full */
function pullAllProjects(app: TinyApp, onlyStale = false, restart = false): Promise<string[]> {
  if (jiraRun && shouldRestart(jiraStarted, Date.now(), restart)) jiraRun = null; // stalled: start over
  if (jiraRun && (onlyStale || jiraRunAll)) return jiraRun;
  if (jiraRun) return jiraRun.then(() => pullAllProjects(app, onlyStale));
  const cutoff = Date.now() - 60 * 60_000;
  const list = P.projects().filter((p) => !onlyStale || ((tried.get(p.id) ?? 0) < cutoff && (!p.jira || Date.parse(p.jira.fetchedAt) < cutoff)));
  const sw = SW.sprintWork();
  const swStale = !onlyStale || ((tried.get(SW.SPRINT_WORK_ID) ?? 0) < cutoff && (!sw || !sw.missing || Date.parse(sw.fetchedAt) < cutoff));
  if (!list.length && !swStale) return Promise.resolve([]);
  jiraRunAll = !onlyStale;
  const gen = ++jiraGen;
  jiraStarted = Date.now();
  const alive = () => gen === jiraGen;
  jiraRun = (async () => {
    const errors: string[] = [];
    for (const p of list) { if (!alive()) return errors; const w = await pullProject(app, p.id); if (w) errors.push(w); }
    if (swStale && alive()) { const w = await pullSprintWork(app); if (w) errors.push(w); }
    if (alive()) app.push('data-changed');
    return errors;
  })().finally(() => { if (!alive()) return; jiraRun = null; jiraRunAll = false; app.push('status-changed'); });
  app.push('status-changed');
  return jiraRun;
}
const refreshStale = (app: TinyApp) => void pullAllProjects(app, true);

/** the team's tickets in open + upcoming sprints, any project; returns an error message or null */
async function pullSprintWork(app: TinyApp): Promise<string | null> {
  const j = await getJira(app);
  if (!j) return null;
  tried.set(SW.SPRINT_WORK_ID, Date.now());
  const jira = createJira(j.site, j.email, j.token);
  try {
    // each team member's Jira account: known from the projects' assignees, else looked up by work email (cached; a miss retried weekly)
    const people = repo.peopleWithEmail();
    const links = P.links();
    const known = new Map<string, string>(); // employee → account
    for (const p of P.projects()) for (const a of p.jira?.assignees ?? []) {
      const m = matchPerson(a, people, links);
      if (m.id && !known.has(m.id)) known.set(m.id, a.accountId);
    }
    for (const [acc, emp] of Object.entries(links)) known.set(emp, acc); // a hand-made link wins
    const cache = SW.accounts();
    const week = Date.now() - 7 * 864e5;
    for (const p of people) {
      if (known.has(p.id)) continue;
      const ck = (p.email || 'id:' + p.id).toLowerCase();
      const c = cache[ck];
      // a miss is retried weekly — and at once if it predates the name fallback (v2)
      if (c && (c.id || (c.v === 2 && Date.parse(c.at) > week))) { if (c.id) known.set(p.id, c.id); continue; }
      const id = await jira.findAccount(p.email, p.displayName).catch(() => null);
      cache[ck] = { id, at: new Date().toISOString(), v: 2 };
      if (id) known.set(p.id, id);
    }
    SW.setAccounts(cache);
    let w = await jira.sprintWork([...known.values()]);
    // still unmatched: look at who actually holds tickets in the team's Jira projects' sprints, and match them by name
    const left = people.filter((p) => !known.has(p.id));
    if (left.length) {
      const projs = [...new Set([...w.tickets, ...P.projects().flatMap((p) => p.jira?.tickets ?? [])].map((t) => t.key.split('-')[0]))];
      const others = await jira.sprintAssignees(projs, [...known.values()]).catch(() => []);
      const found: string[] = [];
      for (const p of left) {
        const hits = others.filter((a) => (a.email && p.email && a.email.toLowerCase() === p.email.toLowerCase()) || (a.name && sameName(p.displayName, a.name)));
        if (hits.length !== 1) continue;
        known.set(p.id, hits[0].accountId); found.push(hits[0].accountId);
        cache[(p.email || 'id:' + p.id).toLowerCase()] = { id: hits[0].accountId, at: new Date().toISOString(), v: 2 };
      }
      if (found.length) {
        SW.setAccounts(cache);
        const more = await jira.sprintWork(found);
        const have = new Set(w.tickets.map((t) => t.key)), haveEpic = new Set(w.epics.map((e) => e.key));
        w = { tickets: [...w.tickets, ...more.tickets.filter((t) => !have.has(t.key))], epics: [...w.epics, ...more.epics.filter((e) => !haveEpic.has(e.key))], assignees: [...w.assignees, ...more.assignees] };
      }
    }
    const accountToPerson = Object.fromEntries([...known].map(([emp, acc]) => [acc, emp]));
    SW.setSprintWork({ fetchedAt: new Date().toISOString(), ...w, people: accountToPerson, unmatched: people.length - known.size, missing: people.filter((p) => !known.has(p.id)).map((p) => p.id), error: null });
    return null;
  } catch (x) {
    const msg = x instanceof JiraError ? x.message : 'Could not reach Jira.';
    const old = SW.sprintWork();
    if (old) SW.setSprintWork({ ...old, error: msg });
    return `Team sprint tickets: ${msg}`;
  }
}

/** Jira's half of the status: when the oldest project was pulled, which failed */
async function jiraStatus(app: TinyApp) {
  const ps = P.projects();
  const at = ps.map((p) => p.jira?.fetchedAt ?? null);
  return {
    configured: !!(await getJira(app)),
    syncing: jiraRun !== null,
    projects: ps.length,
    /** the oldest project's pull (null while one has never been pulled) */
    lastSyncAt: !ps.length || at.includes(null) ? null : at.reduce((a, b) => (b! < a! ? b : a)),
    errors: [...ps.filter((p) => p.error && !(p.jira && p.error.startsWith('No epics'))).map((p) => `${p.key}: ${p.error}`),
      ...(SW.sprintWork()?.error ? [`Team sprint tickets: ${SW.sprintWork()!.error}`] : [])],
  };
}

/** fetch one project's epics + tickets into the store; returns an error message or null */
async function pullProject(app: TinyApp, id: string): Promise<string | null> {
  const p = P.projectById(id);
  if (!p) return null;
  const j = await getJira(app);
  if (!j) return 'Connect Jira in Settings to pull the project’s epics and tickets.';
  tried.set(id, Date.now());
  let snap: Awaited<ReturnType<ReturnType<typeof createJira>['project']>>;
  try {
    snap = await createJira(j.site, j.email, j.token).project(p.key, p.track ?? 'auto');
  } catch (x) {
    let msg = x instanceof JiraError ? x.message : 'Could not reach Jira.';
    // a 404 alone can't say why: ask Jira whether it's the token, the project access or the issue
    if (x instanceof JiraError && x.status === 404) {
      try { msg = `Jira 404 — ${await createJira(j.site, j.email, j.token).explain404(p.key)}`; } catch { /* keep the plain 404 */ }
    }
    // removed or re-keyed while Jira answered: this error is about a project that is gone
    return (await P.setSnapshot(id, null, msg, p.key)) ? `${p.key}: ${msg}` : null;
  }
  if (!(await P.setSnapshot(id, snap, snap.epics.length ? null : `No epics are linked to ${p.key}.`, p.key))) return null;
  // today's run for the report's "what changed since the last run"
  const fresh = P.projectById(id);
  const run = fresh && Q.reportSnapshot(fresh);
  if (run) await P.saveRun(id, run);
  return null;
}

// ---- quarter plan ----------------------------------------------------------------
const planCalendar = () => Q.uniqueSprints().map((s) => ({ name: s.name, startDate: s.startDate, endDate: s.endDate }));
/** the quarter whose sprint is running today (a Q4 sprint ending in January is still Q4) */
function currentPlanQuarter(): string {
  const t = today();
  const s = planCalendar().find((x) => x.startDate <= t && x.endDate >= t);
  return (s && sprintQuarterOf(s.name)) || quarterOf(t);
}
/** the picker: last quarter through three ahead, every sprint-calendar quarter, and any with plans */
function planQuarters(selected: string): { id: string; projects: number; planned: boolean }[] {
  const now = currentPlanQuarter();
  const ids = new Set([selected, ...[-1, 0, 1, 2, 3].map((n) => shiftQuarter(now, n)), ...QP.planProjects().map((p) => p.quarter),
    ...planCalendar().flatMap((s) => { const q = sprintQuarterOf(s.name); return q ? [q] : []; })]);
  const cal = planCalendar();
  return [...ids].sort().map((id) => ({ id, projects: QP.planProjects().filter((p) => p.quarter === id).length, planned: quarterSprints(id, cal).some((s) => s.planned) }));
}
/** the computed quarter; `epics` overrides the stored estimates (to compare before / after) */
function planView(q: string, epics = QP.planEpics()) {
  const cal = planCalendar();
  const sprints = quarterSprints(q, cal);
  const from = sprints[0]?.startDate ?? `${q.slice(0, 4)}-01-01`, to = sprints[sprints.length - 1]?.endDate ?? from;
  // approved + pending, never work from home; only days and "pending" leave here — never a type
  const leave = repo.days(from, to, ['approved', 'requested']).filter((d) => !isWfhType(d.typeName))
    .map((d) => ({ personId: d.employeeId, day: d.day, fraction: d.fraction, pending: d.bambooStatus.toLowerCase() === 'requested' }));
  return quarterView({
    quarter: q, settings: QP.settings(), calendar: cal, projects: QP.planProjects(), epics,
    people: repo.people().map((p) => ({ id: p.id, name: p.displayName, team: p.team })), leave, changes: QP.changeLog(),
  });
}

/** run a change to one project; log it if it switched the project between its
 *  high-level estimate and its epics' estimates */
async function logged<T>(projectId: string, f: () => Promise<T>): Promise<T> {
  const q = QP.planProjects().find((p) => p.id === projectId)?.quarter;
  const before = q ? planView(q).projects.filter((p) => p.id === projectId) : [];
  const r = await f();
  if (q) await QP.addChanges(projectSourceChanges(before, planView(q).projects, q, new Date().toISOString()));
  return r;
}

let planRun: Promise<string[]> | null = null;
const planTried = new Map<string, number>(); // quarter → last background refresh
/** pull the Jira estimate of every linked epic (of one quarter, or all); logs what changed */
function refreshPlan(app: TinyApp, quarter: string | null): Promise<string[]> {
  if (planRun) return planRun.then(() => refreshPlan(app, quarter));
  planRun = (async () => {
    const j = await getJira(app);
    if (!j) return ['Connect Jira in Settings to read epic estimates.'];
    const jira = createJira(j.site, j.email, j.token);
    const keys = QP.planProjects().filter((p) => !quarter || p.quarter === quarter).flatMap((p) => p.epics);
    const fresh: Record<string, { summary: string; status: string; done: boolean; jiraDays: number | null }> = {};
    const errors: Record<string, string> = {};
    for (let i = 0; i < keys.length; i += 4) {
      await Promise.all(keys.slice(i, i + 4).map(async (k) => {
        try { const e = await jira.epic(k); fresh[k] = { summary: e.summary, status: e.status, done: e.done, jiraDays: e.estimateDays ?? null }; }
        catch (x) { errors[k] = x instanceof JiraError ? x.message : 'Could not reach Jira.'; }
      }));
    }
    const risks = (epics: Record<string, PlanEpic>) => {
      const m = new Map<string, Risk>();
      for (const q of new Set(QP.planProjects().map((p) => p.quarter))) for (const p of planView(q, epics).projects) m.set(p.id, p.risk);
      return m;
    };
    const at = new Date().toISOString();
    const quarters = [...new Set(QP.planProjects().filter((p) => !quarter || p.quarter === quarter).map((p) => p.quarter))];
    const before = new Map(quarters.map((q) => [q, planView(q).projects]));
    const r = applyJiraEstimates(QP.planEpics(), fresh, QP.projectOfEpic, risks, at);
    await QP.applyRefresh(r.epics, r.changes, errors);
    for (const q of quarters) await QP.addChanges(projectSourceChanges(before.get(q)!, planView(q).projects, q, at));
    app.push('data-changed');
    return Object.entries(errors).map(([k, m]) => `${k}: ${m}`);
  })().finally(() => { planRun = null; });
  return planRun;
}
/** on open: refresh the quarter's estimates when over an hour old */
function refreshPlanStale(app: TinyApp, q: string) {
  const cutoff = Date.now() - 60 * 60_000;
  if (planRun || (planTried.get(q) ?? 0) > cutoff) return;
  const epics = QP.planEpics();
  const keys = QP.planProjects().filter((p) => p.quarter === q).flatMap((p) => p.epics);
  if (!keys.some((k) => !epics[k]?.fetchedAt || Date.parse(epics[k].fetchedAt!) < cutoff)) return;
  planTried.set(q, Date.now());
  void refreshPlan(app, q).catch(() => {});
}

async function maybeSendDigest(app: TinyApp) {
  const d = repo.getSetting<DigestSetting>('digest', DIGEST_DEFAULT);
  if (!d.enabled || !(await getSlackWebhook(app))) return;
  const now = new Date();
  if (now.getDay() !== d.weekday || now.getHours() < d.hour || d.lastSent === today()) return;
  try {
    await postSlack(app, Q.digest().text);
    repo.setSetting('digest', { ...d, lastSent: today() });
  } catch { /* try again on the next check */ }
}

/** pre-multi-team installs kept one cache file per extra team: carry its
 *  per-team settings over, then delete it (the next sync refills the data) */
async function migrateLegacyTeamFiles() {
  for (const t of T.teams()) {
    const file = T.legacyDbFileFor(t.id);
    if (!file) continue;
    try { await tjs.stat(dataPath(file)); } catch { continue; }
    const old = repo.readLegacySettings(dataPath(file), ['demo', 'companyDomain', 'myEmployeeId']);
    for (const [k, v] of Object.entries(old)) setTeamSetting(t.id, k, v);
    if (old.companyDomain && old.companyDomain !== 'demo') repo.setSetting('linkDomain', old.companyDomain);
    await deleteCacheFiles(file);
  }
}

export function init(app: TinyApp) {
  ready = (async () => {
    await initConfig(app);
    await T.loadTeams();
    repo.open(dataPath(dbFile()));
    await migrateLegacyTeamFiles();
    syncTeamInfo();
    // only extra-squad overrides stay on people: drop entries naming a team
    // (older builds mapped people to "SOC Workflow" / "Data Platform" / …,
    // which mislabelled them as a team they aren't a member of)
    const sq = await loadSquads();
    const clean = T.withoutTeamNames(sq.map);
    if (Object.keys(clean).length !== Object.keys(sq.map).length) await saveSquads(clean, manualSquads(sq.squads, clean));
    repo.applySquads(clean);
    repo.applyScope(T.selectedIds());
    await P.loadProjects();
    await R.loadReleases();
    await BH.loadRegistry();
    await TG.loadTalent();
    await QP.loadPlans();
  })();
  ready.then(async () => {
    if (await isConfigured(app)) startLoop(app); // launch sync; offline = cached data stays
    // customer bugs: incremental refresh every registry.defaults.refreshMinutes (first one at launch)
    setInterval(() => void BH.scheduledTick(app), 60_000);
    void BH.scheduledTick(app);
    setInterval(() => void maybeSendDigest(app), 30 * 60_000);
    void maybeSendDigest(app);
  }).catch(() => { /* surfaced through getStatus */ });
}

export function onSystem(kind: string, _value: unknown, app: TinyApp) {
  // back from sleep: the cache is stale, and anything in flight when the Mac
  // slept sits on dead connections — start both over instead of joining them
  if (kind === 'wake') void ready?.then(async () => {
    if (await isConfigured(app)) void syncNow(app, { restart: true });
    if (await getJira(app)) void pullAllProjects(app, true, true);
  });
}

