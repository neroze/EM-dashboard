// Sync: on launch and every 15 minutes while the app is open; never two at
// once. A failed sync keeps the previous data and records lastError.
//
//  1. key from Keychain (missing -> the UI shows setup)
//  2. employees -> reports-to tree -> in_scope for my ACTIVE subtree (daily)
//  3. leave types                                                  (daily)
//     holidays from Who's Out                                       (daily)
//  4. requests for today−3 months … today+12 months, scoped to my subtree
//  5. upsert in one transaction; drop requests BambooHR no longer returns
//  6. expand into leave_day rows, skipping weekends + location holidays
//  7. sync_log row
import { createClient, type BambooClient } from '../bamboo/client.ts';
import { createDemoClient, demoRootFor } from '../bamboo/demo.ts';
import { expandDays, mapEmployees, mapHolidays, mapRequest, mapTypes, requestDates } from '../bamboo/mappers.ts';
import { loadLocalHolidays, loadSprints, loadSquads } from '../config.ts';
import * as repo from '../db/repo.ts';
import { addMonths, minDate, today } from '../domain/dates.ts';
import type { Holiday, LeaveDayRow, LeaveRequestRow } from '../domain/types.ts';
import { getCredentials } from '../secrets.ts';
import { markScope } from './orgTree.ts';
import { shouldRestart } from './stall.ts';
import * as T from '../teams.ts';

export const SYNC_EVERY_MS = 15 * 60_000;
const DAILY_MS = 24 * 3600_000;
// status + terminationDate: the custom report also returns people who have
// left (onlyCurrent is about field history, not employment), so we filter.
const REPORT_FIELDS = ['id', 'displayName', 'firstName', 'lastName', 'location', 'supervisorEId', 'supervisorId', 'status', 'terminationDate', 'workEmail'];

let running: Promise<void> | null = null;
let runGen = 0;      // bumped per sync: an abandoned (stalled) sync can no longer write
let runStarted = 0;
let timer: any = null;
let lastError: string | null = null;
let lastErrorAt: string | null = null;
let lastRunAt: string | null = null;

export const syncState = () => ({ syncing: running !== null, lastError, lastErrorAt, lastRunAt });

/** per-team setting (the "default" team keeps the original key names) */
export const teamSetting = <V>(team: string, key: string, fallback: V): V => repo.getSetting<V>(T.teamKey(team, key), fallback);
export const setTeamSetting = (team: string, key: string, value: unknown) => repo.setSetting(T.teamKey(team, key), value);

/** BambooHR client for one team (its own key), or the demo client */
export async function clientFor(app: TinyApp, team = T.primaryTeam().id): Promise<{ client: BambooClient; demo: boolean; demoRoot?: string } | null> {
  if (teamSetting(team, 'demo', false)) {
    const demoTeams = T.teams().filter((t) => teamSetting(t.id, 'demo', false)).map((t) => t.id);
    const root = demoRootFor(demoTeams.indexOf(team), demoTeams.length);
    return { client: createDemoClient(root), demo: true, demoRoot: root };
  }
  const creds = await getCredentials(app, team);
  return creds ? { client: createClient(creds.companyDomain, creds.apiKey), demo: false } : null;
}

export function resetSyncState() { lastError = null; lastErrorAt = null; lastRunAt = null; }

/** runs a sync, or joins the one already running — unless that one has
 *  stalled (or `restart`, e.g. back from sleep: its connections are dead):
 *  then it is abandoned and a fresh sync starts */
export function syncNow(app: TinyApp, opts: { full?: boolean; restart?: boolean } = {}): Promise<void> {
  if (running && !shouldRestart(runStarted, Date.now(), opts.restart)) return running;
  const gen = ++runGen;
  runStarted = Date.now();
  const alive = () => gen === runGen;
  const p: Promise<void> = doSync(app, !!opts.full, alive).finally(() => {
    if (!alive()) return; // abandoned: the newer sync owns the state
    running = null;
    app.push('status-changed');
  });
  running = p;
  app.push('status-changed');
  return p;
}

class Superseded extends Error { constructor() { super('superseded by a newer sync'); } }

/** sync every selected team in turn, each with its own key */
async function doSync(app: TinyApp, full: boolean, alive: () => boolean) {
  lastRunAt = new Date().toISOString();
  const errors: string[] = [];
  let any = false;
  // EVERY team, not only the ones selected in the header: switching team must
  // show current data, not whatever was synced when it was last selected
  const selected = new Set(T.selectedIds());
  const all = T.teams();
  for (const team of all) {
    if (!alive()) return;
    const c = await clientFor(app, team.id);
    if (!c) {
      // a team never connected is only an error when you're looking at it
      if (selected.has(team.id)) errors.push(`${team.name}: no BambooHR API key — add it in Settings → Integrations`);
      continue;
    }
    any = true;
    const err = await syncTeam(team, c.client, c.demo, full, alive, c.demoRoot);
    if (err) errors.push(all.length > 1 ? `${team.name}: ${err}` : err);
  }
  if (!alive()) return;
  repo.applyScope(T.selectedIds());
  lastError = !any ? 'Not set up' : errors.length ? errors.join(' · ') : null;
  lastErrorAt = lastError ? new Date().toISOString() : null;
}

async function syncTeam(team: T.Team, client: BambooClient, demo: boolean, full: boolean, alive: () => boolean, demoRoot?: string): Promise<string | null> {
  /** before every write: an abandoned sync must not overwrite the newer one's data */
  const live = () => { if (!alive()) throw new Superseded(); };
  const t0 = Date.now();
  const at = new Date().toISOString();
  try {
    const now = Date.now();
    const t = today();
    // from 1 January (the dashboard's year summary) or 3 months back, whichever is earlier
    const from = minDate(addMonths(t, -3), t.slice(0, 4) + '-01-01'), to = addMonths(t, 12);

    // 2. employees + org tree (daily, or when forced/empty)
    const empAge = now - teamSetting(team.id, 'employeesSyncedAt', 0);
    // a demo team's reporting line can change (another demo team added/removed)
    const rootChanged = demo && teamSetting(team.id, 'demoRoot', '') !== demoRoot;
    if (full || rootChanged || empAge > DAILY_MS || repo.teamMembers(team.id).length === 0) {
      const me = await client.get('employees/0', { fields: 'id' });
      const myId = String(me?.id ?? '');
      if (!myId) throw new Error('BambooHR did not return your employee id');
      let raw: any;
      try {
        raw = await client.post('reports/custom', { title: 'Capacity Radar', fields: REPORT_FIELDS }, { format: 'JSON', onlyCurrent: 'true' });
      } catch {
        raw = await client.get('employees/directory'); // no manager ids here: scoping may come up empty (verify)
      }
      const squads = await loadSquads();
      const map = T.withoutTeamNames(squads.map); // extra-squad overrides only; otherwise the team's name
      const emps = markScope(mapEmployees(raw, t), myId).map((e) => ({ ...e, team: map[e.id] ?? null }));
      live();
      repo.replaceTeamEmployees(team.id, emps);
      setTeamSetting(team.id, 'myEmployeeId', myId);
      setTeamSetting(team.id, 'employeesSyncedAt', now);
      if (demo) setTeamSetting(team.id, 'demoRoot', demoRoot);
    }

    // 3. types + holidays (daily)
    const metaAge = now - repo.getSetting('metaSyncedAt', 0);
    if (full || metaAge > DAILY_MS) {
      const types = mapTypes(await client.get('meta/time_off/types'));
      const whosOut = await client.get('time_off/whos_out', { start: from, end: to });
      const local = await loadLocalHolidays();
      live();
      repo.replaceTypes(types);
      repo.replaceHolidays([...mapHolidays(whosOut), ...local.filter((h) => h.day >= from && h.day <= to)], from, to);
      repo.setSetting('metaSyncedAt', now);
    }
    const sprints = await loadSprints();
    live();
    repo.replaceSprints(sprints);

    // 4–6. requests in the window, scoped, expanded to days
    const raw = await client.get('time_off/requests', {
      start: from, end: to, status: 'approved,requested,denied,canceled,superceded',
    });
    const scoped = new Map(repo.teamMembers(team.id).map((e) => [e.id, e.location]));
    // the key owner's own leave too (My Leaves); they stay out of the team views
    repo.setKeyOwner(team.id, teamSetting<string | null>(team.id, 'myEmployeeId', null));
    const owner = repo.keyOwner(team.id);
    if (owner && !scoped.has(owner.id)) scoped.set(owner.id, owner.location);
    const hol = holidayIndex(repo.holidays(from, to));
    const hoursPerDay = repo.getSetting('hoursPerDay', 8);
    const rows: LeaveRequestRow[] = [];
    const days: LeaveDayRow[] = [];
    for (const r of Array.isArray(raw) ? raw : []) {
      const row = mapRequest(r, at);
      if (!row || !scoped.has(row.employeeId)) continue; // out of my reporting line: dropped
      rows.push(row);
      const loc = scoped.get(row.employeeId)!;
      days.push(...expandDays(row, requestDates(r), (d) => hol(d, loc), hoursPerDay));
    }
    live();
    repo.replaceRequests(rows, days, from, to, from, team.id);
    repo.logSync(at, true, rows.length, null, Date.now() - t0);
    return null;
  } catch (e: any) {
    if (e instanceof Superseded) return null; // the newer sync reports for itself
    const msg = String(e?.message ?? e);
    try { repo.logSync(at, false, 0, `${team.name}: ${msg}`, Date.now() - t0); } catch { /* db gone */ }
    return msg;
  }
}

export function holidayIndex(list: Holiday[]): (day: string, location: string) => boolean {
  const set = new Set(list.map((h) => `${h.day}|${h.location}`));
  return (day, loc) => set.has(`${day}|*`) || set.has(`${day}|${loc}`);
}

export function startLoop(app: TinyApp, opts: { immediate?: boolean } = {}) {
  stopLoop();
  if (opts.immediate !== false) void syncNow(app);
  timer = setInterval(() => void syncNow(app), SYNC_EVERY_MS);
}
export function stopLoop() {
  if (timer) clearInterval(timer);
  timer = null;
}
/** wait out an in-flight sync (sign-out must not race it) */
export async function settle() { try { await running; } catch { /* logged already */ } }
