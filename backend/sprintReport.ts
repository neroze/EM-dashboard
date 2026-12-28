// Sprint metrics report (SOC Workflow, Data Platform) — the fetching half (domain/sprintReport.ts
// holds the rules). Live on every call, nothing cached: the Sprint Mapping page is
// re-read each run (it is the source of truth), then one Jira query per scope per
// metric, sprint issues fetched once and counted per scope.
import { createJira, JiraError } from './jira/client.ts';
import { today } from './domain/dates.ts';
import { overtimeFor } from './overtime.ts';
import type { OtSource } from './domain/overtime.ts';
import type { DayFn } from './domain/projectHealth.ts';
import {
  adfText, boardSprintRows, buildReport, historySprints, mergeSeries, sprintClause, sprintIdsOf, TEAMS, thisQuarter, personSprint, quarterRange, parseSprintMapping, resolveSprint, rollUpEstimate, sprintHistory, historyOvertime, scopedJql, scopeIdsOf, SPRINT_JIRA_HOST, SPRINT_MAPPING_PAGE, SPRINT_NOT_FOUND, ZENDESK_FIELD,
  scopeOf, type CapacityCtx, type Cat, type OtherTeamIssue, type Got, type InflowBug, type OpenBug, type ByScope, type ScopeId, type SnykIssue, type TeamId, type SprintIssue, type SprintReport, type SprintRow, type SubtaskEst, type HistIssue, type SprintHistory, type PersonIssue, type PersonSprintDetail, type SprintRef, type LeaveDay,
} from './domain/sprintReport.ts';

type Jira = ReturnType<typeof createJira>;
const CAP = 5000;

const fail = (e: unknown): string => (e instanceof JiraError ? e.message : e instanceof Error ? e.message : String(e));
const cat = (k: unknown): Cat => (k === 'done' ? 'done' : k === 'indeterminate' ? 'inprogress' : 'todo');
const names = (xs: unknown): string[] => (Array.isArray(xs) ? xs.map((x) => String((x as { name?: unknown })?.name ?? '')).filter(Boolean) : []);
const strs = (xs: unknown): string[] => (Array.isArray(xs) ? xs.map(String) : []);

/** the report reads logpoint.atlassian.net: refuse a different site rather than count the wrong Jira */
export function checkSite(site: string): string | null {
  return site.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '') === SPRINT_JIRA_HOST ? null
    : `The sprint report reads ${SPRINT_JIRA_HOST}; Settings connects Jira at ${site}.`;
}

export async function sprintMapping(jira: Jira): Promise<{ sprints: SprintRow[]; pageUrl: string; version: number | null }> {
  const page = await jira.confluencePage(SPRINT_MAPPING_PAGE);
  const rows = parseSprintMapping(page.html);
  // a team's second series (EDR's LogAgent board): from the page when it lists it, else from the board in Jira
  const fromBoards = await Promise.all(TEAMS.filter((t) => t.also && !rows.some((r) => t.also!.sprint.test(r.name)))
    .map((t) => jira.boardSprints(t.also!.board).then((l) => boardSprintRows(t.id, l), () => [] as SprintRow[])));
  // a team with no table on the page (PLUG): its own board's sprints
  const ownBoards = await Promise.all(TEAMS.filter((t) => t.board && !rows.some((r) => r.team === t.id))
    .map((t) => jira.boardSprints(t.board!).then((l) => boardSprintRows(t.id, l, 'main'), () => [] as SprintRow[])));
  // this quarter's sprints only (and any still running today)
  return { sprints: thisQuarter(mergeSeries([...rows, ...fromBoards.flat(), ...ownBoards.flat()]), today()), pageUrl: page.url, version: page.version };
}

async function got<T>(jira: Jira, jql: string, fields: string[], map: (r: any) => T | null): Promise<Got<T>> {
  try {
    const { issues, more } = await jira.searchPage(jql, fields, CAP);
    return { ok: true, items: issues.map(map).filter((x): x is T => x !== null), incomplete: more };
  } catch (e) { return { ok: false, error: fail(e) }; }
}

const perScope = async <T>(ids: ScopeId[], f: (sc: ScopeId) => Promise<Got<T>>): Promise<ByScope<Got<T>>> =>
  Object.fromEntries(await Promise.all(ids.map(async (sc) => [sc, await f(sc)] as const)));

const sec = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

const ISSUE_FIELDS = ['summary', 'project', 'issuetype', 'status', 'components', 'labels', 'assignee', 'timeoriginalestimate', 'timeestimate', 'timespent', 'duedate'];
/** a Jira search row → a sprint ticket (own time fields; sub-tasks roll in later) */
function issueOf(r: any): SprintIssue | null {
  const f = r?.fields ?? {};
  if (typeof r?.key !== 'string') return null;
  const type = String(f.issuetype?.name ?? '');
  return {
    key: r.key, project: String(f.project?.key ?? r.key.split('-')[0]), summary: String(f.summary ?? '').slice(0, 300), type,
    isBug: type.toLowerCase() === 'bug', status: String(f.status?.name ?? ''), cat: cat(f.status?.statusCategory?.key),
    components: names(f.components), labels: strs(f.labels),
    assignee: f.assignee?.accountId ? { accountId: String(f.assignee.accountId), name: f.assignee.displayName ? String(f.assignee.displayName) : null, email: f.assignee.emailAddress ? String(f.assignee.emailAddress) : null } : null,
    origSec: sec(f.timeoriginalestimate), remSec: sec(f.timeestimate), spentSec: sec(f.timespent),
    container: (Number(f.issuetype?.hierarchyLevel) || 0) >= 1 || type.toLowerCase() === 'epic',
    due: typeof f.duedate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(f.duedate) ? f.duedate.slice(0, 10) : null,
  };
}

const SUBTASK_FIELDS = ['parent', 'status', 'timeoriginalestimate', 'timeestimate', 'timespent'];
function subtaskOf(r: any): SubtaskEst | null {
  const f = r?.fields ?? {};
  return typeof f.parent?.key === 'string' ? { parent: f.parent.key, cat: cat(f.status?.statusCategory?.key), origSec: sec(f.timeoriginalestimate), remSec: sec(f.timeestimate), spentSec: sec(f.timespent) } : null;
}

/** people + leave for the capacity section: who a Jira assignee is, and a leave lookup over the sprint's dates */
export interface CapacitySource { resolve: CapacityCtx['resolve']; dayFor: (from: string, to: string) => DayFn; focus?: number;
  /** a person's working days off (approved + awaiting approval; no WFH, weekends or holidays), never the leave type */
  leaveDays?: (id: string, from: string, to: string) => LeaveDay[] }

export async function sprintReport(jira: Jira, input: string, people?: CapacitySource, team: TeamId = 'soc'): Promise<SprintReport> {
  const { sprints } = await sprintMapping(jira);
  const day = today();
  const sprint = resolveSprint(sprints, input, day, team);
  if (!sprint) throw new Error(SPRINT_NOT_FOUND);
  const ids = scopeIdsOf(sprint.team);

  // own time fields only (see SprintIssue): sub-tasks in the sprint are fetched apart and rolled into their parent
  const subtasks = got<SubtaskEst>(jira, `${sprintClause(sprint)} AND issuetype in subTaskIssueTypes()`, SUBTASK_FIELDS, subtaskOf);
  const fetched = got<SprintIssue>(jira, `${sprintClause(sprint)} AND issuetype in standardIssueTypes() ORDER BY key ASC`,
    ISSUE_FIELDS, issueOf);
  const sprintIssues = (async (): Promise<Got<SprintIssue>> => {
    const [g, subs] = await Promise.all([fetched, subtasks]);
    if (!g.ok) return g;
    return { ...g, items: g.items.map((i) => rollUpEstimate(i, subs.ok ? subs.items : [])), incomplete: g.incomplete || (subs.ok && subs.incomplete) };
  })();
  const inflow = perScope(ids, (sc) => got<InflowBug>(jira, scopedJql('inflow', sc, sprint), ['labels', ZENDESK_FIELD], (r) => {
    if (typeof r?.key !== 'string') return null;
    const z = Number(r.fields?.[ZENDESK_FIELD]);
    return { key: r.key, labels: strs(r.fields?.labels), zendesk: Number.isFinite(z) ? z : null };
  }));
  const openBugs = perScope(ids, (sc) => got<OpenBug>(jira, scopedJql('unresolvedBug', sc, sprint), ['priority'], (r) =>
    typeof r?.key === 'string' ? { key: r.key, priority: String(r.fields?.priority?.name ?? 'None') } : null));
  const snyk = perScope(ids, (sc) => got<SnykIssue>(jira, scopedJql('snyk', sc, sprint), ['summary', 'issuetype', 'priority', 'description'], (r) =>
    typeof r?.key === 'string' ? {
      key: r.key, summary: String(r.fields?.summary ?? '').slice(0, 300), type: String(r.fields?.issuetype?.name ?? ''),
      priority: String(r.fields?.priority?.name ?? 'None'), description: adfText(r.fields?.description),
    } : null));
  // one goal per Jira sprint (two when a second series is merged in)
  const goal = Promise.all(sprintIdsOf(sprint).map((id) => jira.sprintGoal(id).catch(() => null)))
    .then((gs) => ({ goal: gs.map((g) => g?.goal).filter(Boolean).join(' · ') || null }));

  const subsGot = await subtasks;
  // people on two teams: the same assignees' tickets in other teams' sprints over these dates
  const other = people ? await otherTeamIssues(jira, await sprintIssues, sprint, sprints) : { items: [], error: null };
  return buildReport({
    warnings: [
      ...(subsGot.ok ? [] : [`Sub-tasks could not be read (${subsGot.error}); estimates use each ticket's own fields only.`]),
      ...(other.error ? [`Work in other teams' sprints could not be read (${other.error}); people on two teams show this team's work only.`] : []),
    ],
    sprint, today: day, goal: (await goal)?.goal ?? null,
    sprintIssues: await sprintIssues, inflow: await inflow, openBugs: await openBugs, snyk: await snyk,
    capacity: people ? { resolve: people.resolve, day: people.dayFor(sprint.start, sprint.end), focus: people.focus, others: other.items } : undefined,
  });
}

/** the team's assignees' tickets in the other teams' sprints that overlap this one (sub-tasks rolled in) */
async function otherTeamIssues(jira: Jira, mine: Got<SprintIssue>, sprint: SprintRow, all: SprintRow[]): Promise<{ items: OtherTeamIssue[]; error: string | null }> {
  if (!mine.ok) return { items: [], error: null };
  const ids = [...new Set(mine.items.filter((i) => i.assignee && scopeOf(i, sprint.team)).map((i) => i.assignee!.accountId))]
    .filter((a) => /^[A-Za-z0-9:_-]{6,128}$/.test(a));
  const rows = all.filter((r) => r.team !== sprint.team && r.start <= sprint.end && r.end >= sprint.start);
  if (!ids.length || !rows.length) return { items: [], error: null };
  const sprintIds = [...new Set(rows.flatMap(sprintIdsOf))];
  const g = await got<SprintIssue & { sprintIds: string[] }>(jira,
    `assignee in (${ids.map((a) => `"${a}"`).join(', ')}) AND sprint in (${sprintIds.join(', ')}) AND issuetype in standardIssueTypes() ORDER BY key ASC`,
    [...ISSUE_FIELDS, SPRINT_FIELD], (r) => {
      const i = issueOf(r);
      const sp = r?.fields?.[SPRINT_FIELD];
      return i ? { ...i, sprintIds: Array.isArray(sp) ? sp.map((x: any) => String(x?.id ?? '')).filter(Boolean) : [] } : null;
    });
  if (!g.ok) return { items: [], error: g.error };
  const keys = g.items.map((i) => i.key);
  const subs: SubtaskEst[] = [];
  for (let at = 0; at < keys.length && at < 600; at += 150) {
    const s = await got<SubtaskEst>(jira, `issuetype in subTaskIssueTypes() AND parent in (${keys.slice(at, at + 150).join(', ')})`, SUBTASK_FIELDS, subtaskOf);
    if (s.ok) subs.push(...s.items);
  }
  const items: OtherTeamIssue[] = [];
  for (const i of g.items) {
    const row = rows.find((r) => sprintIdsOf(r).some((id) => i.sprintIds.includes(id)));
    if (row) items.push({ issue: rollUpEstimate(i, subs), sprint: row });
  }
  return { items, error: g.incomplete ? `only the first ${CAP} tickets were read` : null };
}

const SPRINT_FIELD = 'customfield_10020'; // Sprint (logpoint.atlassian.net)

/** each person's burn across the team's sprints up to the chosen one (the side panel's charts) */
export async function sprintHistoryReport(jira: Jira, input: string, people: CapacitySource, team: TeamId = 'soc', site?: string): Promise<SprintHistory> {
  const { sprints } = await sprintMapping(jira);
  const day = today();
  const chosen = resolveSprint(sprints, input, day, team);
  if (!chosen) throw new Error(SPRINT_NOT_FOUND);
  const list = historySprints(sprints, chosen, day);
  if (!list.length) return { sprints: [], people: {} };
  const ids = list.flatMap(sprintIdsOf).join(', ');
  // overtime from HR's Confluence records over the same sprints, read alongside Jira
  const otRead: Promise<OtSource> | null = site ? overtimeFor(jira, site, list[0].start, list[list.length - 1].end)
    .catch((e): OtSource => ({ entries: [], links: [], error: `Overtime could not be read — ${fail(e)}` })) : null;
  const [g, subs] = await Promise.all([
    got<HistIssue>(jira, `sprint in (${ids}) AND issuetype in standardIssueTypes() ORDER BY key ASC`, [...ISSUE_FIELDS, 'resolutiondate', SPRINT_FIELD], (r) => {
      const i = issueOf(r);
      if (!i) return null;
      const sp = r?.fields?.[SPRINT_FIELD];
      const rd = r?.fields?.resolutiondate;
      return { ...i, sprintIds: Array.isArray(sp) ? sp.map((x: any) => String(x?.id ?? '')).filter(Boolean) : [], resolved: typeof rd === 'string' ? rd.slice(0, 10) : null };
    }),
    got<SubtaskEst>(jira, `sprint in (${ids}) AND issuetype in subTaskIssueTypes()`, SUBTASK_FIELDS, subtaskOf),
  ]);
  if (!g.ok) throw new Error(g.error);
  const items = g.items.map((i) => ({ ...(rollUpEstimate(i, subs.ok ? subs.items : []) as HistIssue), sprintIds: i.sprintIds, resolved: i.resolved }));
  const h = sprintHistory(items, list, day, { resolve: people.resolve, day: people.dayFor(list[0].start, list[list.length - 1].end), focus: people.focus });
  if (!otRead) return h;
  const src = await otRead;
  const accountOf = new Map<string, string>();
  for (const i of items) if (i.assignee) accountOf.set(people.resolve(i.assignee).name, i.assignee.accountId);
  return { ...h, overtime: historyOvertime(h, accountOf, src) };
}

/** one person's sprint details, any team and any project: their tickets in sprints this quarter */
export async function personSprintReport(jira: Jira, accountId: string, fallbackName: string, people: CapacitySource, site?: string): Promise<PersonSprintDetail> {
  if (!/^[A-Za-z0-9:_-]{6,128}$/.test(accountId)) throw new Error('Pick a person from the list.');
  const day = today();
  const q = quarterRange(day);
  // overtime from HR's Confluence records (the quarter, plus a sprint's worth before it: sprint 1 may start earlier)
  const ot: Promise<OtSource> | null = site ? overtimeFor(jira, site, addDaysIso(q.from, -21), q.to)
    .catch((e): OtSource => ({ entries: [], links: [], error: `Overtime could not be read — ${fail(e)}` })) : null;
  const [{ sprints: pageRows }, g] = await Promise.all([
    sprintMapping(jira).catch(() => ({ sprints: [] as SprintRow[] })),
    got<PersonIssue>(jira, `assignee = "${accountId}" AND sprint is not EMPTY AND (sprint in openSprints() OR updated >= "${q.from}") AND issuetype in standardIssueTypes() ORDER BY key ASC`,
      [...ISSUE_FIELDS, 'resolutiondate', SPRINT_FIELD, 'priority', 'parent', ZENDESK_FIELD], (r) => {
        const i = issueOf(r);
        if (!i) return null;
        const sp: any[] = Array.isArray(r?.fields?.[SPRINT_FIELD]) ? r.fields[SPRINT_FIELD] : [];
        const refs: SprintRef[] = sp.filter((x) => x?.id !== undefined && typeof x?.name === 'string').map((x) => ({
          id: String(x.id), name: String(x.name), start: typeof x.startDate === 'string' ? x.startDate : null, end: typeof x.endDate === 'string' ? x.endDate : null, state: String(x.state ?? ''),
        }));
        const rd = r?.fields?.resolutiondate;
        const f = r?.fields ?? {};
        const zd = Number(f[ZENDESK_FIELD]);
        return {
          ...i, sprintIds: refs.map((x) => x.id), sprintRefs: refs, resolved: typeof rd === 'string' ? rd.slice(0, 10) : null,
          priority: f.priority?.name ? String(f.priority.name) : null, zendesk: Number.isFinite(zd) && zd > 0 ? zd : 0,
          parent: typeof f.parent?.key === 'string' ? { key: f.parent.key, summary: String(f.parent.fields?.summary ?? f.parent.key).slice(0, 200) } : null,
        };
      }),
  ]);
  if (!g.ok) throw new Error(g.error);
  // sub-tasks of their tickets, for the estimates (same rule as the team report)
  const keys = g.items.map((i) => i.key);
  const subs: SubtaskEst[] = [];
  for (let at = 0; at < keys.length && at < 600; at += 150) {
    const s = await got<SubtaskEst>(jira, `issuetype in subTaskIssueTypes() AND parent in (${keys.slice(at, at + 150).join(', ')})`, SUBTASK_FIELDS, subtaskOf);
    if (s.ok) subs.push(...s.items);
  }
  const items = g.items.map((i) => ({ ...(rollUpEstimate(i, subs) as PersonIssue), sprintIds: i.sprintIds, sprintRefs: i.sprintRefs, resolved: i.resolved, priority: i.priority, zendesk: i.zendesk, parent: i.parent }));
  // their leave this quarter (BambooHR id, when the Jira user is linked to one)
  const who = items.find((i) => i.assignee)?.assignee;
  const id = who ? people.resolve(who).id : null;
  const leave = { rows: id && people.leaveDays ? people.leaveDays(id, q.from, q.to) : [], matched: !!id };
  const out = personSprint(items, pageRows, day, { resolve: people.resolve, day: people.dayFor(q.from, addDaysIso(day, 60)), focus: people.focus }, fallbackName, leave,
    ot ? { person: accountId, source: await ot } : undefined);
  if (g.incomplete) out.warnings.push(`Only the first ${CAP} of their tickets were read.`);
  return out;
}
const addDaysIso = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
