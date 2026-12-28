// Sprint metrics report (SOC Workflow / WebApplication, and Data Platform) — the pure half.
// Sprint name, id and dates come from the "Sprint Mapping – Webx" Confluence
// page (the page overrides Jira's sprint metadata); every count is a Jira query
// run once per scope of the sprint's team — SOC Workflow: LP, LPSM, AAHC
// (TOTAL = LP + LPSM + AAHC); Data Platform: DP (LP, its own components);
// ABRD: LP and LPSM (Build & Deployment), SS; Fleet (Director_… sprints): COM;
// EDR (Agents_… sprints): EDR.
// backend/sprintReport.ts does the fetching; everything here is testable.

import { otSummary, type OtSource, type OtSummary, type PersonOvertime, type QuarterOvertime } from './overtime.ts';
import { addDays, isDate } from './dates.ts';
import { leaveDates, windowDays, type DayFn } from './projectHealth.ts';

export const SPRINT_JIRA_BASE = 'https://logpoint.atlassian.net';
export const SPRINT_JIRA_HOST = 'logpoint.atlassian.net';
export const SPRINT_MAPPING_PAGE = '5847810072';
export const SPRINT_MAPPING_URL = `${SPRINT_JIRA_BASE}/wiki/spaces/LP/pages/5847810072/Sprint+Mapping+-+Webx`;
export const SPRINT_NOT_FOUND = 'Sprint not found in Sprint Mapping page. Please choose a sprint name exactly from the list.';
export const SPRINT_PROMPT = 'Please enter the sprint name from the list above.';

/** the page holds one table per team; a sprint belongs to the team whose name pattern it matches */
export type TeamId = 'soc' | 'dp' | 'abrd' | 'fleet' | 'edr' | 'plug' | 'any';
/** a scope id is unique within its team only (LP and LPSM mean different filters for SOC Workflow and ABRD) */
export type ScopeId = 'LP' | 'LPSM' | 'AAHC' | 'DP' | 'SS' | 'COM' | 'EDR' | 'PLUG';
export interface Scope {
  id: ScopeId; project: string;
  /** used verbatim in every per-scope query: never change the project or component conditions */
  jql: string;
  /** components that put an issue of `project` in the scope (null: the whole project) */
  components: string[] | null;
}
export interface Team {
  id: TeamId; label: string;
  /** a sprint name on the page → [quarter, two-digit year, sprint number] */
  sprint: RegExp; parts: (m: RegExpExecArray) => [q: number, yy: string, n: number];
  /** the sprint name for sprint n of quarter q in year yy ("Sprint 6" → this) */
  name: (q: number, yy: string, n: number) => string;
  scopes: Scope[];
  /** a second sprint series the same team runs on another Jira board (EDR: LogAgent_… next to Agents_…).
   *  Its sprint n is merged into the team's sprint n (one sprint, two Jira ids); when the page doesn't list
   *  the series, its sprints are read from `board` in Jira. Same [q, yy, n] parts order as `sprint`. */
  also?: { sprint: RegExp; board: number };
  /** the team's own Jira board: when the mapping page lists none of its sprints, they are read from here */
  board?: number;
}

export const LP_COMPONENTS = ['Web Configuration', 'UX Analytics', 'Alert & Incidents', 'SOAR Integration', 'UEBA Integration'];
/** Data Platform's LP components (what its sprints on the page hold) */
export const DP_COMPONENTS = ['Data Analytics', 'Data Pipeline', 'Anomaly Detection'];
/** ABRD's component in LP and LPSM (what its sprints on the page hold); SS counts whole */
export const ABRD_COMPONENTS = ['Build & Deployment'];
export const TEAMS: Team[] = [
  {
    id: 'soc', label: 'SOC Workflow',
    sprint: /^SOCWorkflow_Q([1-4])_(\d{2})Sprint(\d+)$/, parts: (m) => [+m[1], m[2], +m[3]],
    name: (q, yy, n) => `SOCWorkflow_Q${q}_${yy}Sprint${n}`,
    scopes: [
      { id: 'LP', project: 'LP', components: LP_COMPONENTS, jql: 'project = LP AND component IN ("Web Configuration", "UX Analytics", "Alert & Incidents", "SOAR Integration", "UEBA Integration")' },
      { id: 'LPSM', project: 'LPSM', components: ['LPSM'], jql: 'project = LPSM AND component IN (LPSM)' },
      { id: 'AAHC', project: 'COS', components: null, jql: 'project in (COSMIC)' },
    ],
  },
  {
    id: 'dp', label: 'Data Platform',
    sprint: /^Data_Platform_20(\d{2})_Q([1-4])_Sprint(\d+)$/, parts: (m) => [+m[2], m[1], +m[3]],
    name: (q, yy, n) => `Data_Platform_20${yy}_Q${q}_Sprint${n}`,
    scopes: [
      { id: 'DP', project: 'LP', components: DP_COMPONENTS, jql: 'project = LP AND component IN ("Data Analytics", "Data Pipeline", "Anomaly Detection")' },
    ],
  },
  {
    id: 'abrd', label: 'ABRD',
    sprint: /^ABRD_Q([1-4])_(\d{2})Sprint(\d+)$/, parts: (m) => [+m[1], m[2], +m[3]],
    name: (q, yy, n) => `ABRD_Q${q}_${yy}Sprint${n}`,
    scopes: [
      { id: 'LP', project: 'LP', components: ABRD_COMPONENTS, jql: 'project = LP AND component IN ("Build & Deployment")' },
      { id: 'LPSM', project: 'LPSM', components: ABRD_COMPONENTS, jql: 'project = LPSM AND component IN ("Build & Deployment")' },
      { id: 'SS', project: 'SS', components: null, jql: 'project = SS' },
    ],
  },
  {
    // Fleet's sprints are named after Director, its product; its work is the whole COM project
    id: 'fleet', label: 'Fleet',
    sprint: /^Director_Q([1-4])_(\d{2})Sprint(\d+)$/, parts: (m) => [+m[1], m[2], +m[3]],
    name: (q, yy, n) => `Director_Q${q}_${yy}Sprint${n}`,
    scopes: [{ id: 'COM', project: 'COM', components: null, jql: 'project = COM' }],
  },
  {
    // EDR's sprints are named Agents_…; its work is the whole EDR project (every component)
    id: 'edr', label: 'EDR',
    sprint: /^Agents_Q([1-4])_(\d{2})Sprint(\d+)$/, parts: (m) => [+m[1], m[2], +m[3]],
    name: (q, yy, n) => `Agents_Q${q}_${yy}Sprint${n}`,
    scopes: [{ id: 'EDR', project: 'EDR', components: null, jql: 'project = EDR' }],
    // the LogAgent board (1490) plans EDR work too, for most of the team
    also: { sprint: /^LogAgent_Q([1-4])_(\d{2})_Sprint(\d+)$/, board: 1490 },
  },
  {
    // PLUG (Plugins): sprints are named DI_… on board 304 and are not on the mapping page (read from the
    // board while the page has no PLUG table); its work is the whole PLUG project (every component)
    id: 'plug', label: 'PLUG',
    sprint: /^DI_Q([1-4])_(\d{2})Sprint(\d+)$/, parts: (m) => [+m[1], m[2], +m[3]],
    name: (q, yy, n) => `DI_Q${q}_${yy}Sprint${n}`,
    scopes: [{ id: 'PLUG', project: 'PLUG', components: null, jql: 'project = PLUG' }],
    board: 304,
  },
];
/** the person lookup's pseudo team: any sprint, any project (each ticket's scope is its project) */
export const ANY_TEAM: Team = { id: 'any', label: 'Any team', sprint: /(?!)/, parts: () => [0, '', 0], name: () => '', scopes: [] };
export const team = (id: TeamId = 'soc') => TEAMS.find((t) => t.id === id) ?? ANY_TEAM;
export const teamOfName = (name: string) => TEAMS.find((t) => t.sprint.test(name) || t.also?.sprint.test(name)) ?? null;
/** the SOC Workflow scopes (kept for callers that predate Data Platform) */
export const SCOPES = team('soc').scopes;
/** per-scope values: only the sprint's team's scopes are present */
export type ByScope<T> = Record<string, T>;
export const SCOPE_IDS: ScopeId[] = SCOPES.map((s) => s.id);
export const scopeIdsOf = (t: TeamId = 'soc') => team(t).scopes.map((s) => s.id);

export const SNYK_LABEL = 'snyk_reported';
export const ZENDESK_FIELD = 'customfield_10108'; // Zendesk Ticket Count (cf[10108]); ticket ids are in cf[10107]
export const TOP_PRIORITIES = ['Major', 'Top'];

export interface SprintRow {
  name: string; id: string; start: string; end: string; team: TeamId;
  /** every Jira sprint this one covers, when more than `id` (a team's second series merged in) */
  ids?: string[];
  /** the merged-in sprints' names (shown beside the name) */
  alsoNames?: string[];
}
/** every Jira sprint id a row covers */
export const sprintIdsOf = (s: SprintRow) => s.ids ?? [s.id];
/** the JQL sprint clause for a row: `sprint = 1` or `sprint in (1, 2)` */
export const sprintClause = (s: SprintRow) => { const ids = sprintIdsOf(s); return ids.length > 1 ? `sprint in (${ids.join(', ')})` : `sprint = ${ids[0]}`; };

/** a team's sprints read from a Jira board → mapping rows (names that match the series and carry both
 *  dates; Jira's timestamps cut to the day). `series`: 'also' = the second series (default), 'main' = the
 *  team's own sprints (a team with no table on the page). */
export function boardSprintRows(t: TeamId, list: { id: string; name: string; start: string | null; end: string | null }[], series: 'also' | 'main' = 'also'): SprintRow[] {
  const re = series === 'main' ? team(t).sprint : team(t).also?.sprint;
  if (!re) return [];
  return list.filter((s) => re.test(s.name) && /^\d{1,9}$/.test(s.id) && isDate(s.start?.slice(0, 10) ?? '') && isDate(s.end?.slice(0, 10) ?? ''))
    .map((s) => ({ name: s.name, id: s.id, start: s.start!.slice(0, 10), end: s.end!.slice(0, 10), team: t }));
}

/** fold each team's second series into its main one: sprint n of both becomes one row (the main row's
 *  name and dates; the page wins), with both ids. A second-series sprint with no main row of the same
 *  number stands in for it, under the main name. Rows of other teams pass through untouched. */
export function mergeSeries(rows: SprintRow[]): SprintRow[] {
  const out: SprintRow[] = [];
  const extra: SprintRow[] = [];
  for (const r of rows) (team(r.team).also?.sprint.test(r.name) ? extra : out).push({ ...r });
  for (const x of extra) {
    const t = team(x.team);
    const [q, yy, n] = t.parts(t.also!.sprint.exec(x.name)!);
    const name = t.name(q, yy, n);
    const main = out.find((r) => r.name === name);
    if (main) {
      if (sprintIdsOf(main).includes(x.id)) continue;
      main.ids = [...sprintIdsOf(main), x.id];
      main.alsoNames = [...(main.alsoNames ?? []), x.name];
    } else out.push({ name, id: x.id, start: x.start, end: x.end, team: x.team, alsoNames: [x.name] });
  }
  return out;
}

// ---- the mapping page ------------------------------------------------------------

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] ?? m;
  });
}
const text = (html: string) => decode(html.replace(/<[^>]*>/g, ' ')).replace(/[​-‍⁠﻿]/g, '').replace(/\s+/g, ' ').trim();

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** a date cell: a date chip (<time datetime>), YYYY-MM-DD, "2 Oct 2026" or "Oct 2, 2026" → YYYY-MM-DD, '' when none */
export function cellDate(html: string): string {
  const chip = /<time[^>]*datetime="(\d{4}-\d{2}-\d{2})/i.exec(html);
  if (chip) return chip[1];
  const t = text(html);
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(t);
  if (iso && isDate(iso[1])) return iso[1];
  const p = (n: number) => String(n).padStart(2, '0');
  const dmy = /\b(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})\b/.exec(t);
  if (dmy && MONTHS.includes(dmy[2].toLowerCase())) return `${dmy[3]}-${p(MONTHS.indexOf(dmy[2].toLowerCase()) + 1)}-${p(+dmy[1])}`;
  const mdy = /\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(t);
  if (mdy && MONTHS.includes(mdy[1].toLowerCase())) return `${mdy[3]}-${p(MONTHS.indexOf(mdy[1].toLowerCase()) + 1)}-${p(+mdy[2])}`;
  return '';
}

/** the page HTML → every team's sprints (SOC Workflow, Data Platform), page order. Columns by header text
 *  (Sprint, ID, Start Date, End Date), never by position; struck-through text is dropped. */
export function parseSprintMapping(html: string): SprintRow[] {
  const out: SprintRow[] = [];
  const seen = new Set<string>();
  const clean = html.replace(/<(s|del|strike)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  for (const [, table] of clean.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(([, tr]) => [...tr.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(([, c]) => c));
    // the ID column is "ID" or "Sprint ID" (Fleet's table); the name column is the first "Sprint…" that isn't the ID
    const isId = (c: string) => /^(sprint\s*)?id$/i.test(text(c));
    const h = rows.findIndex((r) => r.some((c) => /^sprint\b/i.test(text(c)) && !isId(c)) && r.some(isId));
    if (h < 0) continue;
    const col = (re: RegExp) => rows[h].findIndex((c) => re.test(text(c)));
    const cName = rows[h].findIndex((c) => /^sprint\b/i.test(text(c)) && !isId(c)), cId = rows[h].findIndex(isId), cStart = col(/^start/i), cEnd = col(/^end/i);
    if (cStart < 0 || cEnd < 0) continue;
    for (const r of rows.slice(h + 1)) {
      const name = text(r[cName] ?? '');
      const id = text(r[cId] ?? '');
      const t = teamOfName(name);
      if (!t || !/^\d{1,9}$/.test(id) || seen.has(name)) continue;
      const start = cellDate(r[cStart] ?? ''), end = cellDate(r[cEnd] ?? '');
      if (!start || !end) continue;
      seen.add(name);
      out.push({ name, id, start, end, team: t.id });
    }
  }
  return out;
}

/** a quarter is Q1 (Jan–Mar) … Q4 (Oct–Dec) */
export const quarterOf = (date: string) => Math.floor((+date.slice(5, 7) - 1) / 3) + 1;
/** the quarter holding `date`: its first and last day */
export function quarterRange(date: string): { from: string; to: string } {
  const q = quarterOf(date), y = date.slice(0, 4);
  const from = `${y}-${String(q * 3 - 2).padStart(2, '0')}-01`;
  const to = addDays(q === 4 ? `${+y + 1}-01-01` : `${y}-${String(q * 3 + 1).padStart(2, '0')}-01`, -1);
  return { from, to };
}
/** only this quarter's sprints: named for the quarter holding `today` (Q4_26…), or running through today
 *  (a sprint that spills into the next quarter stays while it lasts) */
export function thisQuarter(rows: SprintRow[], today: string): SprintRow[] {
  const q = quarterOf(today), yy = today.slice(2, 4);
  return rows.filter((r) => {
    if (r.start <= today && today <= r.end) return true;
    const t = team(r.team), m = t.sprint.exec(r.name);
    if (!m) return false;
    const [rq, ryy] = t.parts(m);
    return rq === q && ryy === yy;
  });
}

/** what the user typed → a mapping row: the exact sprint name (case ignored),
 *  or "Sprint 6" = the chosen team's sprint 6 of the quarter that holds `today`. null = not on the page. */
export function resolveSprint(rows: SprintRow[], input: string, today: string, teamId: TeamId = 'soc'): SprintRow | null {
  const s = input.trim();
  if (!s) return null;
  const exact = rows.find((r) => r.name.toLowerCase() === s.toLowerCase());
  if (exact) return exact;
  const short = /^sprint\s*#?\s*(\d{1,3})$/i.exec(s);
  if (!short) return null;
  const want = team(teamId).name(quarterOf(today), today.slice(2, 4), +short[1]);
  return rows.find((r) => r.name === want) ?? null;
}

/** today falls inside the sprint (end day included) */
export const isMidSprint = (s: SprintRow, today: string) => today >= s.start && today <= s.end;

// ---- the queries -------------------------------------------------------------------

export type MetricId =
  | 'sprintTask' | 'sprintBug' | 'inflow' | 'inflowSnyk' | 'inflowZendesk' | 'inflowOther'
  | 'majorTop' | 'unresolvedBug' | 'taskDone' | 'bugDone' | 'snyk';

const SPRINT_TASK = (s: SprintRow) => `${sprintClause(s)} AND issuetype != Bug AND issuetype in standardIssueTypes()`;
const SPRINT_BUG = (s: SprintRow) => `${sprintClause(s)} AND issuetype = Bug AND issuetype in standardIssueTypes()`;
/** created < the day after the end, so bugs raised on the last day count */
const INFLOW = (s: SprintRow) => `issuetype = Bug AND issuetype in standardIssueTypes() AND created >= "${s.start}" AND created < "${addDays(s.end, 1)}"`;

/** each metric's base JQL, before the scope filter is ANDed on */
export function baseJql(m: MetricId, s: SprintRow): string {
  switch (m) {
    case 'sprintTask': return SPRINT_TASK(s);
    case 'sprintBug': return SPRINT_BUG(s);
    case 'inflow': return INFLOW(s);
    case 'inflowSnyk': return `${INFLOW(s)} AND labels = ${SNYK_LABEL}`;
    case 'inflowZendesk': return `${INFLOW(s)} AND cf[10108] > 0`;
    case 'inflowOther': return `${INFLOW(s)} AND (labels not in (${SNYK_LABEL}) OR labels is EMPTY) AND (cf[10108] is EMPTY OR cf[10108] = 0)`;
    case 'majorTop': return 'issuetype = Bug AND resolution = Unresolved AND priority IN (Major, Top)';
    case 'unresolvedBug': return 'issuetype = Bug AND resolution = Unresolved';
    case 'taskDone': return `${SPRINT_TASK(s)} AND statusCategory = Done`;
    case 'bugDone': return `${SPRINT_BUG(s)} AND statusCategory = Done`;
    case 'snyk': return `issuetype in standardIssueTypes() AND labels = ${SNYK_LABEL} AND resolution = Unresolved`;
  }
}

const scope = (id: ScopeId, t: TeamId) => team(t).scopes.find((s) => s.id === id)!;
/** the full per-scope query: the scope filter, verbatim, AND the metric */
export const scopedJql = (m: MetricId, id: ScopeId, s: SprintRow) => `${scope(id, s.team).jql} AND ${baseJql(m, s)}`;
/** the TOTAL's query: the metric over the three scopes together */
export function totalJql(m: MetricId, s: SprintRow): string {
  const sc = team(s.team).scopes;
  return sc.length === 1 ? scopedJql(m, sc[0].id, s) : `(${sc.map((x) => `(${x.jql})`).join(' OR ')}) AND ${baseJql(m, s)}`;
}

/** a Jira issue-search link for a query, fully URL-encoded ("Alert & Incidents" → %26, and ( ) ' ! * too) */
/** the sprint's in-scope issues (tasks and bugs) in one status category — what "Sprint issues by status"
 *  counts; `cat` 'all' = every status. `scope` null = all the team's scopes together (the total) */
export type StatusKey = Cat | 'all';
const STATUS_JQL: Record<StatusKey, string> = { done: 'statusCategory = Done', inprogress: 'statusCategory = "In Progress"', todo: 'statusCategory not in (Done, "In Progress")', all: '' };
export function statusJql(cat: StatusKey, scope: ScopeId | null, s: SprintRow): string {
  const base = `${sprintClause(s)} AND issuetype in standardIssueTypes()` + (STATUS_JQL[cat] ? ` AND ${STATUS_JQL[cat]}` : '');
  if (scope) return `${team(s.team).scopes.find((x) => x.id === scope)!.jql} AND ${base}`;
  const sc = team(s.team).scopes;
  return sc.length === 1 ? `${sc[0].jql} AND ${base}` : `(${sc.map((x) => `(${x.jql})`).join(' OR ')}) AND ${base}`;
}
/** every count of the status widget → its Jira search */
export function statusLinks(s: SprintRow): { byScope: ByScope<Record<StatusKey, string>>; total: Record<StatusKey, string> } {
  const keys: StatusKey[] = ['done', 'inprogress', 'todo', 'all'];
  const row = (sc: ScopeId | null) => Object.fromEntries(keys.map((k) => [k, jqlLink(statusJql(k, sc, s))])) as Record<StatusKey, string>;
  return { byScope: Object.fromEntries(scopeIdsOf(s.team).map((sc) => [sc, row(sc)])), total: row(null) };
}

export function jqlLink(jql: string): string {
  const enc = encodeURIComponent(jql).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `${SPRINT_JIRA_BASE}/issues/?jql=${enc}`;
}

// ---- issues as fetched -------------------------------------------------------------

export type Cat = 'done' | 'inprogress' | 'todo';
export interface SprintIssue {
  key: string; project: string; summary: string; type: string; isBug: boolean;
  status: string; cat: Cat; components: string[]; labels: string[];
  /** for the capacity section only — never sent to the page */
  assignee?: Assignee | null;
  /** time tracking in seconds: the ticket's own fields plus its sub-tasks in the sprint (rollUpEstimate) —
   *  never Jira's aggregate fields, which on an Epic sum every child (in the sprint or not, other
   *  sprints' closed work included) and on any ticket keep a closed sub-task's leftover remaining */
  origSec?: number | null; remSec?: number | null; spentSec?: number | null;
  /** an Epic (hierarchy level 1+): a container — its tickets in the sprint carry the estimate, it carries none */
  container?: boolean;
  /** Jira due date, YYYY-MM-DD (null: not set) */
  due?: string | null;
}
/** a sub-task in the sprint, for its parent's estimate */
export interface SubtaskEst { parent: string; cat: Cat; origSec: number | null; remSec: number | null; spentSec: number | null }

/** a ticket's estimate: its own fields plus its sub-tasks in the sprint. A done part (the ticket or
 *  a sub-task) adds its original estimate as burn and nothing to the remaining; an open part with no
 *  remaining set counts its original as remaining. An Epic carries no estimate. */
export function rollUpEstimate(i: SprintIssue, subs: SubtaskEst[]): SprintIssue {
  if (i.container) return { ...i, origSec: null, remSec: null, spentSec: null };
  const parts = [{ cat: i.cat, origSec: i.origSec ?? null, remSec: i.remSec ?? null, spentSec: i.spentSec ?? null }, ...subs.filter((s) => s.parent === i.key)];
  if (parts.length === 1 && i.cat !== 'done') return i;
  const any = parts.some((p) => p.origSec || p.remSec);
  const orig = parts.reduce((a, p) => a + (p.origSec ?? 0), 0);
  // a done ticket: everything is done, whatever its sub-tasks say
  const rem = i.cat === 'done' ? 0 : parts.reduce((a, p) => a + (p.cat === 'done' ? 0 : (p.remSec ?? p.origSec ?? 0)), 0);
  const spent = parts.reduce((a, p) => a + (p.spentSec ?? 0), 0);
  return { ...i, origSec: any ? orig : null, remSec: any ? rem : null, spentSec: spent || (i.spentSec ?? null) };
}
export interface Assignee { accountId: string; name: string | null; email: string | null }
export interface InflowBug { key: string; labels: string[]; zendesk: number | null }
export interface OpenBug { key: string; priority: string }
export interface SnykIssue { key: string; summary: string; type: string; priority: string; description: string }

/** which of the team's scopes an issue falls in — mirrors the scope filters (project, then its components) */
export function scopeOf(i: { project: string; components: string[] }, teamId: TeamId = 'soc'): ScopeId | null {
  if (teamId === 'any') return (i.project || null) as ScopeId | null;
  for (const sc of team(teamId).scopes) {
    if (sc.project !== i.project) continue;
    if (!sc.components || i.components.some((c) => sc.components!.includes(c))) return sc.id;
  }
  return null;
}
/** why a sprint issue is outside the team's scopes */
export function exclusionReason(i: { project: string; components: string[] }, teamId: TeamId = 'soc'): string {
  const comps = i.components.length ? i.components.join(', ') : 'no component';
  const t = team(teamId);
  const sc = t.scopes.find((x) => x.project === i.project);
  if (!sc) return `Another project (${i.project})`;
  if (teamId === 'soc' && i.project === 'LP') return `LP issue with a non-WebApplication component (${comps})`;
  if (teamId === 'soc' && i.project === 'LPSM') return `LPSM issue without the LPSM component (${comps})`;
  return `${i.project} issue outside ${t.label}'s components (${comps})`;
}

// ---- SNYK severity: JQL can't filter it; read the CVSS score from the description ----

export type Severity = 'Critical' | 'High';
export interface SnykClass { score: number | null; severity: Severity | null; source: 'cvss' | 'severity line' | 'none' }

/** "CVSS Score: 8.3" first; else a bare "CVSS v3.1: 7.5" / "CVSS 9.8" (never the vector "CVSS:3.1/AV:N…");
 *  else the "Snyk: High/Critical" severity line. 9.0+ Critical, 7.0–8.9 High, below 7.0 not counted. */
export function classifySnyk(description: string): SnykClass {
  const d = description ?? '';
  const num = (s: string | undefined) => { const n = s === undefined ? NaN : Number(s); return Number.isFinite(n) && n >= 0 && n <= 10 ? n : null; };
  const score = num(/CVSS[\s_-]*(?:v?\d(?:\.\d)?\s*)?(?:base\s*)?score\W{0,6}(\d{1,2}(?:\.\d{1,2})?)(?![\d/.])/i.exec(d)?.[1])
    ?? num(/CVSS(?:\s+v\d(?:\.\d)?)?[\s:=]{1,4}(\d{1,2}\.\d{1,2})(?![\d/])/i.exec(d)?.[1]);
  if (score !== null) return { score, severity: score >= 9 ? 'Critical' : score >= 7 ? 'High' : null, source: 'cvss' };
  const line = /Snyk\W{0,4}(?:severity\W{0,4})?(Critical|High)\b/i.exec(d) ?? /\bseverity\W{0,4}(Critical|High)\b/i.exec(d);
  if (line) return { score: null, severity: (line[1][0].toUpperCase() + line[1].slice(1).toLowerCase()) as Severity, source: 'severity line' };
  return { score: null, severity: null, source: 'none' };
}

/** Atlassian document format → plain text (descriptions come back as ADF from API v3) */
export function adfText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: string; text?: string; content?: unknown[]; attrs?: { url?: string } };
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return '\n';
  const inner = (n.content ?? []).map(adfText).join('');
  return ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'tableRow', 'rule'].includes(n.type ?? '') ? inner + '\n' : inner;
}

// ---- the report --------------------------------------------------------------------

export interface Cell { value: number | null; link: string | null; error?: string; incomplete?: boolean }
export interface MetricRow {
  id: string; label: string;
  /** a sub-row (inflow groups, not closed, severity split) */
  sub?: boolean;
  cells: ByScope<Cell>; total: Cell;
}
export interface InflowCheck { scope: ScopeId; total: number; snyk: number; zendesk: number; other: number; overlap: string[]; ok: boolean }
export interface SnykRow { key: string; scope: ScopeId; summary: string; priority: string; score: number | null; severity: Severity | null; source: SnykClass['source'] }
export interface DemoItem { key: string; scope: ScopeId; summary: string; type: string; status: string }
export interface Excluded { key: string; project: string; summary: string; reason: string }

// ---- leave vs capacity burn ---------------------------------------------------------
// Capacity = (working days − BambooHR leave, holidays by location) × the focus
// factor: a 10-day sprint is 10 days per engineer, of which 80% is focused time
// (8 d); the rest (meetings, reviews, support) is never counted as capacity.
// Like the Projects board otherwise: burned = original estimate done on the person's
// in-scope sprint tickets (done → all of it, open → original − remaining);
// estimates in days of ESTIMATE_HOURS_PER_DAY. Leave is days only, never its type.

export const SPRINT_HOURS_PER_DAY = 6;
/** share of a working day that is focused engineering time — capacity counts only this.
 *  The default; the live value is the Quarter Plan's focus setting (CapacityCtx.focus). */
export const SPRINT_FOCUS = 0.8;
/** one ticket in a person's capacity burn */
export interface TicketLoad {
  key: string; project: string; scope: ScopeId; type: string; summary: string; status: string; cat: Cat;
  /** days: estimate done (the burn), done + remaining, left, logged */
  done: number; committed: number; remaining: number; logged: number;
  /** done ÷ the person's capacity (null: no capacity) */
  burnedPct: number | null;
  estimated: boolean;
  /** an Epic: its tickets carry the estimate, so it counts 0 here */
  container: boolean;
  /** Jira due date (null: not set) */
  due: string | null;
  /** the individual report only: the team(s) whose sprint holds the ticket, from the mapping page ('' = none listed) */
  team?: string;
  /** the individual report only: that team sprint, "Team · Sprint name" ('' = not on the mapping page) */
  teamSprint?: string;
}
export interface PersonLoad {
  name: string;
  /** their in-scope sprint tickets, biggest burn first */
  items: TicketLoad[];
  /** linked to a BambooHR person: false = no leave known (weekdays only) */
  matched: boolean;
  tickets: number;
  working: number; leave: number; leaveDates: { day: string; out: number }[];
  /** days at work: working − leave */
  present: number;
  /** capacity: present × SPRINT_FOCUS (focused days) */
  available: number;
  /** focused days already passed (to the end of yesterday) */
  elapsed: number;
  committed: number; done: number; remaining: number; logged: number;
  /** done ÷ available (null: no available days) */
  burnedPct: number | null;
  /** leave ÷ working */
  leavePct: number | null;
  /** their focused days from today to the end (0 once the sprint is over) */
  availableLeft: number;
  /** capacity not yet burned: available − done (negative = burned more than their capacity) */
  capacityLeft: number;
  health: Health;
  /** their tickets by project: done / in progress / open */
  byProject: ProjectCounts[];
  /** their work in other teams' sprints over the same dates (someone on two teams); their capacity is shared with it */
  otherTeams: OtherTeamWork[];
}
export type HealthStatus = 'on-track' | 'at-risk' | 'off-track' | 'not-started' | 'closed';
export interface Health { status: HealthStatus; label: string; reason: string }
export interface ProjectCounts { project: string; done: number; inprogress: number; todo: number; total: number }
export interface CapacityTotals {
  people: number; matched: number; working: number; leave: number; present: number; available: number; elapsed: number;
  committed: number; done: number; remaining: number; logged: number;
  leavePct: number | null; burnedPct: number | null; elapsedPct: number | null; loadPct: number | null;
  availableLeft: number; capacityLeft: number;
}
export interface CapacitySummary {
  people: PersonLoad[]; total: CapacityTotals;
  /** the sprint as a whole: health, weekdays left (today included) of all, tickets by project (every in-scope ticket, assigned or not) */
  health: Health; daysLeft: number; sprintDays: number;
  /** the focus factor the capacities use (the Quarter Plan's setting, default SPRINT_FOCUS) */
  focus: number;
  byProject: ProjectCounts[];
  unassigned: { tickets: number; committed: number; done: number };
  /** in-scope tickets with no estimate (their burn can't count) */
  unestimated: number;
}
/** a person's tickets in another team's sprint that overlaps this one (in that team's scope) */
export interface OtherTeamWork {
  team: string; sprint: string; start: string; end: string;
  tickets: number; committed: number; done: number; remaining: number;
  byProject: ProjectCounts[];
}
/** a ticket from another team's sprint, with that sprint's mapping row */
export interface OtherTeamIssue { issue: SprintIssue; sprint: SprintRow }
export interface CapacityCtx {
  /** a Jira assignee → a BambooHR person (id null: not linked) and the display name to show */
  resolve: (a: Assignee) => { id: string | null; name: string };
  day: DayFn;
  /** focused share of a working day (default SPRINT_FOCUS) */
  focus?: number;
  /** the same people's tickets in other teams' overlapping sprints (counted in no total here: shown per person) */
  others?: OtherTeamIssue[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (a: number, b: number) => (b > 0.0001 ? r2(a / b) : null);
const days = (sec: number | null | undefined) => (typeof sec === 'number' && Number.isFinite(sec) && sec > 0 ? sec / 3600 / SPRINT_HOURS_PER_DAY : 0);

/** where today sits in the sprint, in weekdays (holidays not taken off) and calendar days */
export interface SprintDays {
  /** weekdays in the sprint */
  total: number;
  /** weekdays already over: from the start to yesterday (0 before the sprint, all once it ended) */
  passed: number;
  /** weekdays from today (included) to the end */
  left: number;
  /** calendar days since the start day (the start day is day 0; capped at the sprint's length) */
  calendarPassed: number;
  /** today's working day number ("day 4 of 10"); null outside the sprint or on a weekend */
  dayNo: number | null;
}
export function sprintDays(s: SprintRow, today: string): SprintDays {
  const total = weekdays(s.start, s.end);
  const before = today <= s.start, after = today > s.end;
  const passed = before ? 0 : after ? total : weekdays(s.start, addDays(today, -1));
  const left = after ? 0 : weekdays(today < s.start ? s.start : today, s.end);
  const span = Math.round((Date.parse(s.end + 'T00:00:00Z') - Date.parse(s.start + 'T00:00:00Z')) / 864e5) + 1;
  const cal = Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(s.start + 'T00:00:00Z')) / 864e5);
  const isWeekday = ![0, 6].includes(new Date(today + 'T00:00:00Z').getUTCDay());
  return { total, passed, left, calendarPassed: Math.max(0, Math.min(span, cal)), dayNo: !before && !after && isWeekday ? passed + 1 : today === s.start && isWeekday ? 1 : null };
}

/** weekdays in [from, to] (inclusive) */
function weekdays(from: string, to: string): number {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) { const w = new Date(d + 'T00:00:00Z').getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return n;
}

/** sprint health, the Projects board's pace rule plus a capacity check:
 *  not started / closed by date; off track = estimate left > capacity left (from today);
 *  at risk = share of work done more than 10 points behind share of capacity passed; else on track */
export function sprintHealth(x: { done: number; committed: number; remaining: number; available: number; elapsed: number; availableLeft: number }, sprint: SprintRow, today: string): Health {
  const p = (n: number) => `${Math.round(n * 100)}%`;
  const d = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  if (today < sprint.start) return { status: 'not-started', label: 'Not started', reason: `Starts ${sprint.start}` };
  if (today > sprint.end) {
    const share = x.committed > 0 ? x.done / x.committed : null;
    return { status: 'closed', label: 'Closed', reason: share === null ? 'Sprint over; no estimated work' : `Sprint over; ${p(share)} of the committed estimate done (${d(x.remaining)} d left undone)` };
  }
  if (x.remaining > x.availableLeft + 0.05) return { status: 'off-track', label: 'Off track', reason: `${d(x.remaining)} d of estimate left but only ${d(x.availableLeft)} d of capacity left` };
  const work = x.committed > 0 ? x.done / x.committed : null, time = x.available > 0 ? x.elapsed / x.available : null;
  if (work !== null && time !== null && time > 0 && work < time - 0.1) return { status: 'at-risk', label: 'At risk', reason: `${p(work)} of the work done with ${p(time)} of the capacity passed` };
  if (x.committed <= 0) return { status: 'on-track', label: 'On track', reason: 'No estimated work to burn' };
  return { status: 'on-track', label: 'On track', reason: `${p(work ?? 0)} of the work done with ${p(time ?? 0)} of the capacity passed; ${d(x.remaining)} d left fits ${d(x.availableLeft)} d of capacity` };
}

/** tickets by project: done / in progress / open (to do), most open work first */
export function projectCounts(items: { project: string; cat: Cat }[]): ProjectCounts[] {
  const m = new Map<string, ProjectCounts>();
  for (const i of items) {
    const c = m.get(i.project) ?? { project: i.project, done: 0, inprogress: 0, todo: 0, total: 0 };
    c[i.cat]++; c.total++;
    m.set(i.project, c);
  }
  return [...m.values()].sort((a, b) => (b.inprogress + b.todo) - (a.inprogress + a.todo) || a.project.localeCompare(b.project));
}

export function capacitySummary(issues: SprintIssue[], sprint: SprintRow, today: string, ctx: CapacityCtx): CapacitySummary {
  const F = ctx.focus ?? SPRINT_FOCUS;
  const yesterday = addDays(today, -1);
  const lastPassed = yesterday < sprint.end ? yesterday : sprint.end;
  const by = new Map<string, { name: string; matched: boolean; issues: SprintIssue[] }>();
  const unassigned = { tickets: 0, committed: 0, done: 0 };
  let unestimated = 0;
  const work = (i: SprintIssue) => {
    const orig = days(i.origSec), rem = i.remSec === null || i.remSec === undefined ? orig : days(i.remSec);
    const done = i.cat === 'done' ? orig : Math.max(0, orig - rem);
    const remaining = i.cat === 'done' ? 0 : rem;
    return { done, remaining, committed: done + remaining, logged: days(i.spentSec) };
  };
  const scoped = (i: SprintIssue) => scopeOf(i, sprint.team);
  for (const i of issues) {
    if (!scoped(i)) continue;
    if (!i.container && !i.origSec && !i.remSec) unestimated++;
    if (!i.assignee) { const w = work(i); unassigned.tickets++; unassigned.committed += w.committed; unassigned.done += w.done; continue; }
    const who = ctx.resolve(i.assignee);
    const id = who.id ?? 'jira:' + i.assignee.accountId;
    const e = by.get(id) ?? { name: who.name, matched: !!who.id, issues: [] };
    e.issues.push(i);
    by.set(id, e);
  }
  // their tickets in other teams' sprints, by the same person key; only what that team's report counts (its scope)
  const otherBy = new Map<string, OtherTeamIssue[]>();
  for (const o of ctx.others ?? []) {
    if (!o.issue.assignee || o.sprint.team === sprint.team || !scopeOf(o.issue, o.sprint.team)) continue;
    const who = ctx.resolve(o.issue.assignee);
    const id = who.id ?? 'jira:' + o.issue.assignee.accountId;
    if (!by.has(id)) continue;
    otherBy.set(id, [...(otherBy.get(id) ?? []), o]);
  }
  const otherTeamsOf = (id: string): OtherTeamWork[] => {
    const per = new Map<string, OtherTeamIssue[]>();
    for (const o of otherBy.get(id) ?? []) per.set(o.sprint.name, [...(per.get(o.sprint.name) ?? []), o]);
    return [...per.values()].map((os) => {
      const row = os[0].sprint;
      let committed = 0, done = 0, remaining = 0;
      for (const o of os) { const w = work(o.issue); committed += w.committed; done += w.done; remaining += w.remaining; }
      return { team: team(row.team).label, sprint: row.name, start: row.start, end: row.end, tickets: os.length,
        committed: r2(committed), done: r2(done), remaining: r2(remaining), byProject: projectCounts(os.map((o) => o.issue)) };
    }).sort((a, b) => b.committed - a.committed || a.team.localeCompare(b.team));
  };
  const people: PersonLoad[] = [...by.entries()].map(([id, e]) => {
    const wd0 = windowDays(id, sprint.start, sprint.end, ctx.day);
    const wd = { ...wd0, available: wd0.available * F };
    const elapsed = yesterday >= sprint.start ? windowDays(id, sprint.start, lastPassed, ctx.day).available * F : 0;
    let committed = 0, done = 0, remaining = 0, logged = 0;
    const items: TicketLoad[] = e.issues.map((i) => {
      const w = work(i);
      committed += w.committed; done += w.done; remaining += w.remaining; logged += w.logged;
      return {
        key: i.key, project: i.project, scope: scoped(i)!, type: i.type || 'Other', summary: i.summary, status: i.status, cat: i.cat,
        done: r2(w.done), committed: r2(w.committed), remaining: r2(w.remaining), logged: r2(w.logged),
        burnedPct: pct(w.done, wd.available), estimated: !!(i.origSec || i.remSec), container: !!i.container, due: i.due ?? null,
      };
    }).sort((a, b) => b.done - a.done || b.committed - a.committed || a.key.localeCompare(b.key));
    const from = today > sprint.start ? today : sprint.start;
    const availableLeft = today > sprint.end ? 0 : windowDays(id, from, sprint.end, ctx.day).available * F;
    const health = sprintHealth({ done, committed, remaining, available: wd.available, elapsed, availableLeft }, sprint, today);
    return {
      availableLeft: r2(availableLeft), capacityLeft: r2(wd.available - done), health, byProject: projectCounts(items), otherTeams: otherTeamsOf(id),
      name: e.name, items, matched: e.matched, tickets: e.issues.length,
      working: wd.working, leave: wd.unavailable, leaveDates: e.matched ? leaveDates(id, sprint.start, sprint.end, ctx.day) : [], present: r2(wd0.available), available: r2(wd.available), elapsed: r2(elapsed),
      committed: r2(committed), done: r2(done), remaining: r2(remaining), logged: r2(logged),
      burnedPct: pct(done, wd.available), leavePct: pct(wd.unavailable, wd.working),
    };
  }).sort((a, b) => b.leave - a.leave || a.name.localeCompare(b.name));
  const sum = (k: 'working' | 'leave' | 'present' | 'available' | 'elapsed' | 'committed' | 'done' | 'remaining' | 'logged' | 'availableLeft') => r2(people.reduce((a, p) => a + p[k], 0));
  const t = { working: sum('working'), leave: sum('leave'), present: sum('present'), available: sum('available'), elapsed: sum('elapsed'), committed: sum('committed'), done: sum('done'), remaining: sum('remaining'), logged: sum('logged'), availableLeft: sum('availableLeft') };
  // the sprint's health counts unassigned work too: someone has to do it
  const health = sprintHealth({ done: t.done + unassigned.done, committed: t.committed + unassigned.committed, remaining: t.remaining + (unassigned.committed - unassigned.done), available: t.available, elapsed: t.elapsed, availableLeft: t.availableLeft }, sprint, today);
  const from = today > sprint.start ? today : sprint.start;
  return {
    health, focus: F, sprintDays: weekdays(sprint.start, sprint.end), daysLeft: today > sprint.end ? 0 : weekdays(from, sprint.end),
    byProject: projectCounts(issues.filter(scoped)),
    people,
    total: { people: people.length, matched: people.filter((p) => p.matched).length, ...t,
      leavePct: pct(t.leave, t.working), burnedPct: pct(t.done, t.available), elapsedPct: pct(t.elapsed, t.available), loadPct: pct(t.committed, t.available),
      capacityLeft: r2(t.available - t.done) },
    unassigned: { tickets: unassigned.tickets, committed: r2(unassigned.committed), done: r2(unassigned.done) },
    unestimated,
  };
}

export interface SprintReport {
  sprint: SprintRow; asOf: string; midSprint: boolean;
  /** the team's scope columns, in order (TOTAL = their sum) */
  scopes: ScopeId[]; teamLabel: string;
  /** days passed / left in the sprint as of asOf */
  days: SprintDays;
  /** Jira's sprint goal text (shown for the human check; dates/ids always come from the page) */
  goal: string | null;
  metrics: MetricRow[];
  inflowChecks: InflowCheck[];
  snyk: SnykRow[];
  /** sprint issues by status category, per scope (filled on every run; shown mid-sprint) */
  statusByScope: ByScope<Record<Cat, number>> | null;
  /** each of those counts as a Jira search (per scope and the total; 'all' = every status) */
  statusLinks: { byScope: ByScope<Record<StatusKey, string>>; total: Record<StatusKey, string> };
  excluded: Excluded[];
  demo: { done: DemoItem[]; watch: DemoItem[]; suggested: 'Yes' | 'No' | null };
  /** for the change notes against this viewer's earlier run of the same sprint */
  keys: { majorTop: string[]; snyk: string[]; unresolvedBug: string[] } | null;
  /** leave vs capacity burn of the in-scope sprint tickets' assignees (null: sprint fetch failed or no BambooHR data) */
  capacity: CapacitySummary | null;
  /** open in-scope tickets with no due date / past their due date, by assignee (null: sprint fetch failed) */
  due: DueSummary | null;
  warnings: string[];
}

/** one scope's fetch, or why it failed */
export type Got<T> = { ok: true; items: T[]; incomplete: boolean } | { ok: false; error: string };

export interface ReportInput {
  sprint: SprintRow; today: string; goal: string | null;
  /** every sprint issue (all projects), fetched once */
  sprintIssues: Got<SprintIssue>;
  inflow: ByScope<Got<InflowBug>>;
  openBugs: ByScope<Got<OpenBug>>;
  snyk: ByScope<Got<SnykIssue>>;
  /** people + leave lookups for the capacity section (absent: no section) */
  capacity?: CapacityCtx;
  /** fetch problems to show with the report's other warnings */
  warnings?: string[];
}

const sum = (cells: Cell[]): Cell => {
  if (cells.some((c) => c.value === null)) return { value: null, link: null, error: 'a scope query failed' };
  return { value: cells.reduce((a, c) => a + (c.value ?? 0), 0), link: null, incomplete: cells.some((c) => c.incomplete) || undefined };
};

/** an issue looks internal (no demo value): tech debt, upgrades, CI, tests, spikes, security fixes */
const INTERNAL = /\b(refactor\w*|tech(nical)?[\s-]?debt|upgrade\w*|bump\w*|dependenc\w+|ci|cd|pipeline\w*|unit[\s-]?tests?|test(ing)?\s+(automation|cases?)|automation|spike|investigat\w*|poc|cve|snyk|vulnerabilit\w+|migrat\w+|clean[\s-]?up|lint\w*|docs?|documentation)\b/i;
export const userFacing = (i: SprintIssue) => !i.isBug && !i.labels.includes(SNYK_LABEL) && !INTERNAL.test(i.summary);

export function buildReport(inp: ReportInput): SprintReport {
  const s = inp.sprint;
  const SCOPE_IDS = scopeIdsOf(s.team);
  const scopeOf_ = (i: SprintIssue) => scopeOf(i, s.team);
  const warnings: string[] = [...(inp.warnings ?? [])];
  const row = (id: MetricId | string, label: string, value: (sc: ScopeId) => Cell, opts: { sub?: boolean; metric?: MetricId } = {}): MetricRow => {
    const cells = Object.fromEntries(SCOPE_IDS.map((sc) => [sc, value(sc)])) as ByScope<Cell>;
    const total = sum(SCOPE_IDS.map((sc) => cells[sc]));
    if (opts.metric) total.link = jqlLink(totalJql(opts.metric, s));
    return { id, label, sub: opts.sub, cells, total };
  };
  const link = (m: MetricId, sc: ScopeId) => jqlLink(scopedJql(m, sc, s));
  const fail = (m: MetricId | null, sc: ScopeId, error: string): Cell => ({ value: null, link: m ? link(m, sc) : null, error });

  // sprint issues, fetched once and counted per scope
  const sp = inp.sprintIssues;
  const inScope = (sc: ScopeId) => (sp.ok ? sp.items.filter((i) => scopeOf_(i) === sc) : []);
  const sprintCount = (m: MetricId, sc: ScopeId, pick: (i: SprintIssue) => boolean): Cell =>
    sp.ok ? { value: inScope(sc).filter(pick).length, link: link(m, sc), incomplete: sp.incomplete || undefined } : fail(m, sc, sp.error);
  const task = (i: SprintIssue) => !i.isBug, bug = (i: SprintIssue) => i.isBug, done = (i: SprintIssue) => i.cat === 'done';

  const countOf = <T>(g: Got<T>, m: MetricId, sc: ScopeId, pick: (x: T) => boolean = () => true): Cell =>
    g.ok ? { value: g.items.filter(pick).length, link: link(m, sc), incomplete: g.incomplete || undefined } : fail(m, sc, g.error);
  const hasSnyk = (b: InflowBug) => b.labels.includes(SNYK_LABEL);
  const hasZd = (b: InflowBug) => (b.zendesk ?? 0) > 0;

  const snykRows: SnykRow[] = [];
  for (const sc of SCOPE_IDS) {
    const g = inp.snyk[sc];
    if (!g.ok) continue;
    for (const i of g.items) { const c = classifySnyk(i.description); snykRows.push({ key: i.key, scope: sc, summary: i.summary, priority: i.priority, ...c }); }
  }
  const sev = (sc: ScopeId, want: Severity | null): Cell => {
    const g = inp.snyk[sc];
    if (!g.ok) return fail('snyk', sc, g.error);
    const v = snykRows.filter((r) => r.scope === sc && (want ? r.severity === want : r.severity !== null)).length;
    return { value: v, link: link('snyk', sc), incomplete: g.incomplete || undefined };
  };

  const notClosed = (all: Cell, doneC: Cell): Cell => (all.value === null || doneC.value === null ? { value: null, link: null, error: all.error ?? doneC.error } : { value: all.value - doneC.value, link: null });

  const taskRow = row('sprintTask', 'Sprint Total Task', (sc) => sprintCount('sprintTask', sc, task), { metric: 'sprintTask' });
  const bugRow = row('sprintBug', 'Sprint Total Bug', (sc) => sprintCount('sprintBug', sc, bug), { metric: 'sprintBug' });
  const taskDoneRow = row('taskDone', 'Total Task Completed', (sc) => sprintCount('taskDone', sc, (i) => task(i) && done(i)), { metric: 'taskDone' });
  const bugDoneRow = row('bugDone', 'Total Bug Completed', (sc) => sprintCount('bugDone', sc, (i) => bug(i) && done(i)), { metric: 'bugDone' });

  const metrics: MetricRow[] = [
    taskRow,
    bugRow,
    row('inflow', 'Bug Inflow', (sc) => countOf(inp.inflow[sc], 'inflow', sc), { metric: 'inflow' }),
    row('inflowSnyk', 'SNYK reported', (sc) => countOf(inp.inflow[sc], 'inflowSnyk', sc, hasSnyk), { sub: true, metric: 'inflowSnyk' }),
    row('inflowZendesk', 'Zendesk linked', (sc) => countOf(inp.inflow[sc], 'inflowZendesk', sc, hasZd), { sub: true, metric: 'inflowZendesk' }),
    row('inflowOther', 'Other', (sc) => countOf(inp.inflow[sc], 'inflowOther', sc, (b) => !hasSnyk(b) && !hasZd(b)), { sub: true, metric: 'inflowOther' }),
    row('majorTop', 'Total Major & Top (Unresolved)', (sc) => countOf(inp.openBugs[sc], 'majorTop', sc, (b) => TOP_PRIORITIES.includes(b.priority)), { metric: 'majorTop' }),
    row('unresolvedBug', 'Total Bug (Unresolved)', (sc) => countOf(inp.openBugs[sc], 'unresolvedBug', sc), { metric: 'unresolvedBug' }),
    taskDoneRow,
    row('notClosedTask', 'Not Closed Task', (sc) => notClosed(taskRow.cells[sc], taskDoneRow.cells[sc]), { sub: true }),
    bugDoneRow,
    row('notClosedBug', 'Not Closed Bug', (sc) => notClosed(bugRow.cells[sc], bugDoneRow.cells[sc]), { sub: true }),
    row('snyk', 'SNYK – Critical & High', (sc) => sev(sc, null), { metric: 'snyk' }),
    row('snykCritical', 'Critical (CVSS 9.0+)', (sc) => sev(sc, 'Critical'), { sub: true }),
    row('snykHigh', 'High (CVSS 7.0–8.9)', (sc) => sev(sc, 'High'), { sub: true }),
  ];

  const inflowChecks: InflowCheck[] = [];
  for (const sc of SCOPE_IDS) {
    const g = inp.inflow[sc];
    if (!g.ok) continue;
    const snyk = g.items.filter(hasSnyk).length, zendesk = g.items.filter(hasZd).length;
    const other = g.items.filter((b) => !hasSnyk(b) && !hasZd(b)).length;
    const overlap = g.items.filter((b) => hasSnyk(b) && hasZd(b)).map((b) => b.key);
    inflowChecks.push({ scope: sc, total: g.items.length, snyk, zendesk, other, overlap, ok: snyk + zendesk + other === g.items.length });
  }

  let statusByScope: SprintReport['statusByScope'] = null;
  const excluded: Excluded[] = [];
  const demo: SprintReport['demo'] = { done: [], watch: [], suggested: null };
  if (sp.ok) {
    statusByScope = Object.fromEntries(SCOPE_IDS.map((sc) => {
      const c: Record<Cat, number> = { done: 0, inprogress: 0, todo: 0 };
      for (const i of inScope(sc)) c[i.cat]++;
      return [sc, c];
    })) as ByScope<Record<Cat, number>>;
    for (const i of sp.items) if (!scopeOf_(i)) excluded.push({ key: i.key, project: i.project, summary: i.summary, reason: exclusionReason(i, s.team) });
    for (const i of sp.items) {
      const sc = scopeOf_(i);
      if (!sc || !userFacing(i)) continue;
      const d: DemoItem = { key: i.key, scope: sc, summary: i.summary, type: i.type, status: i.status };
      if (i.cat === 'done') demo.done.push(d); else if (i.cat === 'inprogress') demo.watch.push(d);
    }
    demo.suggested = demo.done.length ? 'Yes' : 'No';
    if (sp.incomplete) warnings.push('The sprint has more issues than one fetch returns; sprint counts may be short.');
  }
  for (const [what, g] of [['Bug Inflow', inp.inflow], ['Unresolved bugs', inp.openBugs], ['SNYK', inp.snyk]] as const) {
    for (const sc of SCOPE_IDS) { const x = g[sc]; if (x.ok && x.incomplete) warnings.push(`${what} for ${sc} hit the fetch cap; its count may be short.`); }
  }
  const unk = snykRows.filter((r) => r.source === 'none');
  if (unk.length) warnings.push(`${unk.length} open SNYK issue${unk.length === 1 ? ' has' : 's have'} no CVSS score or Snyk severity line: ${unk.map((r) => r.key).join(', ')} (not counted).`);

  const allOk = SCOPE_IDS.every((sc) => inp.openBugs[sc].ok && inp.snyk[sc].ok);
  const keys = allOk ? {
    majorTop: SCOPE_IDS.flatMap((sc) => { const g = inp.openBugs[sc]; return g.ok ? g.items.filter((b) => TOP_PRIORITIES.includes(b.priority)).map((b) => b.key) : []; }),
    snyk: snykRows.filter((r) => r.severity).map((r) => r.key),
    unresolvedBug: SCOPE_IDS.flatMap((sc) => { const g = inp.openBugs[sc]; return g.ok ? g.items.map((b) => b.key) : []; }),
  } : null;

  return {
    sprint: s, scopes: SCOPE_IDS, teamLabel: team(s.team).label, days: sprintDays(s, inp.today), asOf: inp.today, midSprint: isMidSprint(s, inp.today), goal: inp.goal,
    metrics, inflowChecks, snyk: snykRows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.key.localeCompare(b.key)),
    statusByScope, statusLinks: statusLinks(s), excluded, demo, keys, warnings,
    capacity: sp.ok && inp.capacity ? capacitySummary(sp.items, s, inp.today, inp.capacity) : null,
    due: sp.ok ? dueSummary(sp.items, s.team, inp.today, inp.capacity?.resolve) : null,
  };
}

// ---- a person's burn across the team's sprints (the side panel's charts) ----------
// Per sprint on the mapping page, up to the chosen one: their focused capacity, the
// estimate of their tickets in that sprint (committed), and what of it was burned
// there. A past sprint burns a ticket's estimate when the ticket was resolved inside
// the sprint's dates (a carried-over ticket burns in the sprint it is finished in);
// the current sprint counts like the table above (done: all, open: original − remaining).
// Tickets go by today's assignee (Jira keeps no per-sprint assignee).

/** a sprint ticket with the sprints it was in and when it was resolved */
export interface HistIssue extends SprintIssue { sprintIds: string[]; resolved: string | null }
export interface SprintBurn {
  sprint: string; label: string; start: string; end: string; current: boolean;
  capacity: number; committed: number; burned: number;
  /** estimate committed in the sprint but not finished there (past sprints) */
  carried: number;
  burnedPct: number | null; committedPct: number | null; tickets: number;
}
export interface SprintHistory {
  sprints: { name: string; label: string; start: string; end: string }[]; people: Record<string, SprintBurn[]>;
  /** HR's overtime per person, one summary per sprint in `sprints` order (absent: OT not read) */
  overtime?: HistoryOvertime;
}
export interface HistoryOvertime { people: Record<string, OtSummary[]>; links: OtSource['links']; error: string | null }

/** each history person's overtime per sprint, matched by their Jira account id (names never leave this) */
export function historyOvertime(h: SprintHistory, accountOf: Map<string, string>, src: OtSource): HistoryOvertime {
  const people: Record<string, OtSummary[]> = {};
  for (const name of Object.keys(h.people)) {
    const acc = accountOf.get(name);
    if (acc) people[name] = h.sprints.map((s) => otSummary(src.entries, acc, s.start, s.end));
  }
  return { people, links: src.links, error: src.error };
}

/** the sprints a history covers: the team's, started by today, up to the chosen one, last `max` */
export function historySprints(rows: SprintRow[], chosen: SprintRow, today: string, max = 7): SprintRow[] {
  return rows.filter((r) => r.team === chosen.team && r.start <= chosen.start && r.start <= today)
    .sort((a, b) => a.start.localeCompare(b.start)).slice(-max);
}
const shortLabel = (name: string, t: TeamId) => {
  const m = team(t).sprint.exec(name);
  if (m) return `S${team(t).parts(m)[2]}`;
  const n = /sprint[\s_#-]*(\d{1,3})\b/i.exec(name); // any board's "…Sprint6" / "…_Sprint 6"
  return n ? `S${+n[1]}` : name;
};

/** a sprint's short label, with its quarter when that is not today's ("Q3 S6"; "Q4 '25 S6" in another year) —
 *  the quarter comes from the name ("…_Q3_26_Sprint6") or else the sprint's start date */
export function sprintLabel(name: string, t: TeamId, start: string | null, today: string): string {
  const base = shortLabel(name, t);
  if (!/^S\d+$/.test(base)) return base;
  const m = /(?:^|[^a-z0-9])Q([1-4])(?:[\s_-]*'?(\d{4}|\d{2})(?!\d))?/i.exec(name);
  const q = m ? +m[1] : start && isDate(start) ? quarterOf(start) : null;
  if (!q) return base;
  const y = m?.[2] ? (m[2].length === 2 ? 2000 + +m[2] : +m[2]) : start && isDate(start) ? +start.slice(0, 4) : +today.slice(0, 4);
  if (q === quarterOf(today) && y === +today.slice(0, 4)) return base;
  return `Q${q}${y === +today.slice(0, 4) ? '' : ` '${String(y).slice(2)}`} ${base}`;
}

export function sprintHistory(issues: HistIssue[], sprints: SprintRow[], today: string, ctx: CapacityCtx): SprintHistory {
  const F = ctx.focus ?? SPRINT_FOCUS;
  const people: Record<string, SprintBurn[]> = {};
  const ids = new Map<string, string>(); // display name → person id (for leave)
  const nameOf = (i: HistIssue) => { const who = ctx.resolve(i.assignee!); const id = who.id ?? 'jira:' + i.assignee!.accountId; ids.set(who.name, id); return who.name; };
  const t = sprints[0]?.team ?? 'soc';
  const byName = new Map<string, HistIssue[]>();
  for (const i of issues) {
    if (!i.assignee || i.container || !scopeOf(i, t)) continue;
    const n = nameOf(i);
    byName.set(n, [...(byName.get(n) ?? []), i]);
  }
  for (const [name, mine] of byName) {
    const id = ids.get(name)!;
    people[name] = sprints.map((s) => {
      const current = today >= s.start && today <= s.end;
      const inS = mine.filter((i) => sprintIdsOf(s).some((id) => i.sprintIds.includes(id)));
      let committed = 0, burned = 0;
      for (const i of inS) {
        const orig = days(i.origSec), rem = i.remSec === null || i.remSec === undefined ? orig : days(i.remSec);
        committed += i.cat === 'done' ? orig : Math.max(orig, rem);
        if (current) burned += i.cat === 'done' ? orig : Math.max(0, orig - rem);
        else if (i.cat === 'done' && i.resolved && i.resolved >= s.start && i.resolved <= s.end) burned += orig;
      }
      const capacity = windowDays(id, s.start, s.end, ctx.day).available * F;
      return {
        sprint: s.name, label: sprintLabel(s.name, s.team, s.start, today), start: s.start, end: s.end, current,
        capacity: r2(capacity), committed: r2(committed), burned: r2(burned), carried: current ? 0 : r2(Math.max(0, committed - burned)),
        burnedPct: pct(burned, capacity), committedPct: pct(committed, capacity), tickets: inS.length,
      };
    });
  }
  return { sprints: sprints.map((s) => ({ name: s.name, label: sprintLabel(s.name, s.team, s.start, today), start: s.start, end: s.end })), people };
}

// ---- due dates: open in-scope tickets with no due date, or past it --------------
export interface DueTicket { key: string; project: string; type: string; summary: string; status: string; cat: Cat; due: string | null; daysOver: number }
export interface DueGroup { name: string; tickets: DueTicket[] }
export interface DueSummary {
  notSet: { count: number; groups: DueGroup[] };
  /** due before today; most overdue first */
  overdue: { count: number; groups: DueGroup[] };
}
const calDays = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
/** open = not done; a ticket due today is not crossed. Groups by assignee (display name only), "Unassigned" last */
export function dueSummary(issues: SprintIssue[], teamId: TeamId, today: string, resolve?: CapacityCtx['resolve']): DueSummary {
  const nameOf = (i: SprintIssue) => (!i.assignee ? 'Unassigned' : resolve ? resolve(i.assignee).name : i.assignee.name || 'Unnamed assignee');
  const open = issues.filter((i) => i.cat !== 'done' && scopeOf(i, teamId));
  const group = (xs: SprintIssue[], order: (a: DueTicket, b: DueTicket) => number) => {
    const m = new Map<string, DueTicket[]>();
    for (const i of xs) {
      const n = nameOf(i);
      m.set(n, [...(m.get(n) ?? []), { key: i.key, project: i.project, type: i.type || 'Other', summary: i.summary, status: i.status, cat: i.cat, due: i.due ?? null, daysOver: i.due ? Math.max(0, calDays(i.due, today)) : 0 }]);
    }
    return [...m.entries()].map(([name, tickets]) => ({ name, tickets: tickets.sort(order) }))
      .sort((a, b) => (a.name === 'Unassigned' ? 1 : 0) - (b.name === 'Unassigned' ? 1 : 0) || b.tickets.length - a.tickets.length || a.name.localeCompare(b.name));
  };
  const notSet = open.filter((i) => !i.due), overdue = open.filter((i) => i.due && i.due < today);
  return {
    notSet: { count: notSet.length, groups: group(notSet, (a, b) => a.key.localeCompare(b.key, undefined, { numeric: true })) },
    overdue: { count: overdue.length, groups: group(overdue, (a, b) => b.daysOver - a.daysOver || a.key.localeCompare(b.key, undefined, { numeric: true })) },
  };
}

// ---- one person, any team, any project: their sprints this quarter ----------------

/** a sprint as a ticket's Sprint field gives it */
export interface SprintRef { id: string; name: string; start: string | null; end: string | null; state: string }
export interface PersonIssue extends HistIssue {
  sprintRefs: SprintRef[];
  /** for the quarter view (optional: older callers leave them out) */
  priority?: string | null; zendesk?: number | null; parent?: { key: string; summary: string } | null;
}
export interface PersonSprintDetail {
  /** the display name (BambooHR's when linked, else Jira's) */
  name: string;
  /** their sprint running today (or the latest one started this quarter); null: none this quarter */
  sprint: SprintRow | null;
  /** the teams on the mapping page that sprint belongs to (labels) */
  teams: string[];
  /** their capacity burn in it (null: no tickets in it) */
  load: PersonLoad | null;
  focus: number;
  days: SprintDays | null;
  midSprint: boolean;
  /** burn by sprint, this quarter's sprints they had tickets in, up to the current one */
  history: SprintHistory;
  /** the quarter so far, sprint 1 to the current one (null: no sprint this quarter) */
  quarter: PersonQuarter | null;
  /** overtime logged in HR's Confluence records, in the current sprint (null: OT not read) */
  overtime: PersonOvertime | null;
  asOf: string;
  warnings: string[];
}

/** the person's sprints this quarter, as periods: sprints of different boards that start within two days
 *  of each other are one period (one sprint row, every id). Page rows give the name and dates when they
 *  hold the id; Jira's sprint dates otherwise. Only sprints started by today, oldest first. */
export function personPeriods(refs: SprintRef[], pageRows: SprintRow[], today: string): SprintRow[] {
  const q = quarterRange(today);
  const byId = new Map<string, SprintRow>();
  for (const r of pageRows) for (const id of sprintIdsOf(r)) byId.set(id, r);
  const seen = new Set<string>();
  const one: { id: string; name: string; start: string; end: string; page: SprintRow | null }[] = [];
  for (const s of refs) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    const page = byId.get(s.id) ?? null;
    const start = page?.start ?? s.start?.slice(0, 10) ?? '', end = page?.end ?? s.end?.slice(0, 10) ?? '';
    if (!isDate(start) || !isDate(end) || start > today) continue;
    if (end < q.from || start > q.to) continue; // not this quarter
    one.push({ id: s.id, name: s.name, start, end, page });
  }
  one.sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));
  const out: SprintRow[] = [];
  for (const s of one) {
    const last = out[out.length - 1];
    if (last && Math.abs(calDays(last.start, s.start)) <= 2) {
      last.ids = [...sprintIdsOf(last), s.id];
      if (s.end > last.end) last.end = s.end;
      last.alsoNames = [...(last.alsoNames ?? []), s.page?.name ?? s.name];
    } else out.push({ name: s.page?.name ?? s.name, id: s.id, start: s.start, end: s.end, team: 'any' });
  }
  return out;
}

export type TicketTeam = { team: string; teamSprint: string };
/** a ticket's team sprint in a sprint period: the mapping page's row(s) for the period's sprint ids the ticket is in */
export function ticketTeams(pageRows: SprintRow[]): (sprintIds: string[], period: SprintRow) => TicketTeam {
  const byId = new Map<string, SprintRow>();
  for (const r of pageRows) for (const id of sprintIdsOf(r)) byId.set(id, r);
  return (sprintIds, period) => {
    const here = new Set(sprintIdsOf(period));
    const rows = [...new Set(sprintIds.filter((id) => here.has(id)).map((id) => byId.get(id)).filter((x): x is SprintRow => !!x))];
    return {
      team: [...new Set(rows.map((r) => team(r.team).label))].join(', '),
      teamSprint: rows.map((r) => `${team(r.team).label} · ${r.name}`).join(' + '),
    };
  };
}

/** one person's sprint details: `issues` are theirs (any project), each with its Sprint field */
/** `ot`: the person's overtime records (their Atlassian account id + what was read); absent = not read */
export interface PersonOt { person: string; source: OtSource }
export function personSprint(issues: PersonIssue[], pageRows: SprintRow[], today: string, ctx: CapacityCtx, fallbackName: string, leave: { rows: LeaveDay[]; matched: boolean } = { rows: [], matched: false }, ot?: PersonOt): PersonSprintDetail {
  const F = ctx.focus ?? SPRINT_FOCUS;
  const periods = personPeriods(issues.flatMap((i) => i.sprintRefs), pageRows, today);
  const current = periods.find((p) => p.start <= today && today <= p.end) ?? periods[periods.length - 1] ?? null;
  const name = issues.find((i) => i.assignee) ? ctx.resolve(issues.find((i) => i.assignee)!.assignee!).name : fallbackName;
  const warnings: string[] = [];
  if (!current) return { name, sprint: null, teams: [], load: null, focus: F, days: null, midSprint: false, history: { sprints: [], people: {} }, quarter: null, overtime: null, asOf: today, warnings };
  const ids = new Set(sprintIdsOf(current));
  const inCurrent = issues.filter((i) => i.sprintIds.some((id) => ids.has(id)));
  const cap = capacitySummary(inCurrent, current, today, ctx);
  const teams = [...new Set(pageRows.filter((r) => sprintIdsOf(r).some((id) => ids.has(id))).map((r) => team(r.team).label))];
  const teamOf = ticketTeams(pageRows);
  const sprintIdsByKey = new Map(inCurrent.map((i) => [i.key, i.sprintIds]));
  for (const p of cap.people) for (const it of p.items) Object.assign(it, teamOf(sprintIdsByKey.get(it.key) ?? [], current));
  const upTo = periods.filter((p) => p.start <= current.start).slice(-7);
  const history = sprintHistory(issues, upTo, today, ctx);
  if (cap.people.length > 1) warnings.push('More than one assignee matched; showing the first.');
  const shown = cap.people[0]?.name ?? name;
  const quarter = personQuarter(issues, periods.filter((p) => p.start <= current.start), current, today, ctx, shown, leave, teamOf, ot);
  const overtime = ot ? { sprint: otSummary(ot.source.entries, ot.person, current.start, current.end), links: ot.source.links, error: ot.source.error } : null;
  return {
    name: shown, sprint: current, teams, load: cap.people[0] ?? null, focus: F,
    days: sprintDays(current, today), midSprint: isMidSprint(current, today), history, quarter, overtime, asOf: today, warnings,
  };
}

// ---- one person's quarter: sprint 1 to the current sprint ------------------------

/** a leave day as the cache has it (WFH, weekends and holidays already left out); never its type */
export interface LeaveDay { day: string; out: number; status: 'approved' | 'requested' }
export interface PersonLeave {
  /** linked to a BambooHR person: false = leave unknown */
  matched: boolean;
  /** approved working days off this quarter: taken (up to today), still planned, both */
  quarter: { taken: number; planned: number; total: number };
  /** the current sprint: approved and awaiting approval */
  sprint: { approved: number; requested: number };
  /** requests not approved yet ("draft"), this quarter */
  pending: { days: number; dates: { day: string; out: number }[] };
  /** approved days from tomorrow to the quarter's end */
  upcoming: { day: string; out: number }[];
}
export interface QuarterSprint extends SprintBurn {
  /** capacity not burned: capacity − burned, never below 0 (current sprint: so far) */
  notBurned: number;
  /** leave days in the sprint (approved) */
  leave: number;
  /** the sprint's working days off, approved and awaiting approval, by date (never the leave type) */
  leaveDays: LeaveDay[];
  /** days awaiting approval in the sprint (not in capacity) */
  leaveRequested: number;
  /** the Jira sprint ids (several when boards share a sprint), for a JQL link */
  ids: string[];
  /** their tickets in the sprint: what `tickets`, `committed` and `burned` count */
  items: SprintTicket[];
  /** of those, moved in from an earlier sprint / moved on to a later one */
  movedIn: number; movedOut: number;
  /** overtime dated inside the sprint (null: OT not read) */
  ot: OtSummary | null;
}
export interface SprintTicket {
  key: string; project: string; summary: string; type: string; status: string; cat: Cat; priority: string | null;
  /** days: original estimate (null = none), remaining, what it adds to the sprint's committed and burned */
  estimate: number | null; remaining: number | null; committed: number; burned: number;
  /** a finished sprint: not done inside it (carried on, or still open) */
  carried: boolean;
  resolved: string | null;
  /** every sprint the ticket has been in (Jira's Sprint field keeps them all), oldest first; `here` = this one */
  path: { label: string; name: string; start: string | null; here: boolean }[];
  /** the sprint before / after this one in its path (null: none) — it was moved in from / out to it */
  movedFrom: string | null; movedTo: string | null;
  /** the team(s) whose sprint holds the ticket here, from the mapping page ('' = none listed) */
  team: string;
  /** that team sprint, "Team · Sprint name" ('' = not on the mapping page) */
  teamSprint: string;
}
export interface QuarterTicket {
  key: string; project: string; summary: string; type: string; status: string; cat: Cat;
  priority: string | null; zendesk: number; resolved: string | null; sprint: string | null; epic: string | null;
}
export type ImpactKind = 'customer' | 'business' | 'engineering' | 'security';
export interface QuarterProject {
  project: string; tickets: number; done: number; open: number; effort: number;
  epics: { key: string | null; summary: string; tickets: number; done: number; effort: number }[];
}
export interface PersonQuarter {
  from: string; to: string;
  sprints: QuarterSprint[];
  totals: { capacity: number; committed: number; burned: number; notBurned: number; carried: number; burnedPct: number | null; leave: number };
  work: { tickets: number; done: number; inprogress: number; todo: number; bugsFixed: number; unestimated: number;
    byType: { type: string; done: number; inprogress: number; todo: number }[] };
  projects: QuarterProject[];
  impact: Record<ImpactKind, QuarterTicket[]>;
  leave: PersonLeave;
  /** overtime over the quarter's sprints (null: OT not read) */
  overtime: QuarterOvertime | null;
  /** factual planning / tracking signals to talk through (never a rating) */
  prompts: string[];
}

const HIGH_PRIORITY = /^(top|highest|critical|blocker|major|high|p0|p1)$/i;
const SECURITY = /\b(cve|snyk|vulnerab\w*|security)\b/i;
/** which highlight lists a ticket belongs in (a ticket can be in more than one) */
export function impactOf(i: Pick<PersonIssue, 'isBug' | 'labels' | 'summary' | 'priority' | 'zendesk'>): ImpactKind[] {
  const out: ImpactKind[] = [];
  const high = !!i.priority && HIGH_PRIORITY.test(i.priority);
  const security = i.labels.includes(SNYK_LABEL) || SECURITY.test(i.summary);
  if ((i.zendesk ?? 0) > 0 || (i.isBug && high)) out.push('customer');
  if (!i.isBug && high && !security) out.push('business');
  if (!security && INTERNAL.test(i.summary)) out.push('engineering');
  if (security) out.push('security');
  return out;
}

export function personLeave(rows: LeaveDay[], quarter: { from: string; to: string }, sprint: { start: string; end: string } | null, today: string, matched: boolean): PersonLeave {
  const inQ = rows.filter((r) => r.day >= quarter.from && r.day <= quarter.to);
  const ok = inQ.filter((r) => r.status === 'approved'), req = inQ.filter((r) => r.status === 'requested');
  const sum = (xs: LeaveDay[]) => r2(xs.reduce((a, r) => a + r.out, 0));
  const taken = sum(ok.filter((r) => r.day <= today)), planned = sum(ok.filter((r) => r.day > today));
  const inS = (r: LeaveDay) => !!sprint && r.day >= sprint.start && r.day <= sprint.end;
  const dates = (xs: LeaveDay[]) => xs.map((r) => ({ day: r.day, out: r.out })).sort((a, b) => a.day.localeCompare(b.day));
  return {
    matched, quarter: { taken, planned, total: r2(taken + planned) },
    sprint: { approved: sum(ok.filter(inS)), requested: sum(req.filter(inS)) },
    pending: { days: sum(req), dates: dates(req) },
    upcoming: dates(ok.filter((r) => r.day > today)),
  };
}

export function personQuarter(issues: PersonIssue[], periods: SprintRow[], current: SprintRow, today: string, ctx: CapacityCtx, name: string, leave: { rows: LeaveDay[]; matched: boolean },
  teamOf: (sprintIds: string[], period: SprintRow) => TicketTeam = () => ({ team: '', teamSprint: '' }), ot?: PersonOt): PersonQuarter {
  const q = quarterRange(today);
  const hist = sprintHistory(issues, periods, today, ctx);
  const burns = hist.people[name] ?? Object.values(hist.people)[0] ?? [];
  const lv = personLeave(leave.rows, q, current, today, leave.matched);
  const leaveIn = (s: { start: string; end: string }) => r2(leave.rows.filter((r) => r.status === 'approved' && r.day >= s.start && r.day <= s.end).reduce((a, r) => a + r.out, 0));
  // the tickets each sprint counts: the same set and rules as sprintHistory
  const t0 = periods[0]?.team ?? 'soc';
  const counted = issues.filter((i) => !i.container && scopeOf(i, t0));
  /** a ticket's sprints, oldest first: a quarter period's label when the sprint is one of its boards' (merged boards = one step) */
  const pathOf = (i: PersonIssue, row: SprintRow): SprintTicket['path'] => {
    const here = new Set(sprintIdsOf(row));
    const steps = (i.sprintRefs.length ? i.sprintRefs : i.sprintIds.map((id) => ({ id, name: id, start: null, end: null, state: '' })))
      .map((r) => {
        const p = periods.find((x) => sprintIdsOf(x).includes(r.id));
        return { label: p ? sprintLabel(p.name, p.team, p.start, today) : sprintLabel(r.name, t0, r.start?.slice(0, 10) ?? null, today), name: p?.name ?? r.name, start: p?.start ?? r.start?.slice(0, 10) ?? null, here: here.has(r.id), key: p ? 'p:' + p.name : 'r:' + r.id };
      })
      .sort((a, b) => (a.start ?? '9999').localeCompare(b.start ?? '9999'));
    const out: (SprintTicket['path'][number] & { key: string })[] = [];
    for (const x of steps) { const last = out[out.length - 1]; if (last && last.key === x.key) last.here ||= x.here; else out.push({ ...x }); }
    return out.map(({ key: _k, ...x }) => x);
  };
  const itemsIn = (row: SprintRow | undefined, current: boolean): SprintTicket[] => {
    if (!row) return [];
    const ids = sprintIdsOf(row);
    return counted.filter((i) => ids.some((id) => i.sprintIds.includes(id))).map((i): SprintTicket => {
      const orig = days(i.origSec), rem = i.remSec === null || i.remSec === undefined ? orig : days(i.remSec);
      const doneHere = i.cat === 'done' && !!i.resolved && i.resolved >= row.start && i.resolved <= row.end;
      const path = pathOf(i, row);
      const at = path.findIndex((x) => x.here);
      return {
        key: i.key, project: i.project, summary: i.summary, type: i.type || 'Other', status: i.status, cat: i.cat, priority: i.priority ?? null,
        estimate: i.origSec === null || i.origSec === undefined ? null : r2(orig), remaining: i.remSec === null || i.remSec === undefined ? null : r2(days(i.remSec)),
        committed: r2(i.cat === 'done' ? orig : Math.max(orig, rem)),
        burned: r2(current ? (i.cat === 'done' ? orig : Math.max(0, orig - rem)) : doneHere ? orig : 0),
        carried: !current && !doneHere, resolved: i.resolved,
        path, movedFrom: at > 0 ? path[at - 1].label : null, movedTo: at >= 0 && at < path.length - 1 ? path[at + 1].label : null,
        ...teamOf(i.sprintIds, row),
      };
    }).sort((a, b) => b.burned - a.burned || (a.cat === 'done' ? 0 : 1) - (b.cat === 'done' ? 0 : 1) || a.key.localeCompare(b.key, undefined, { numeric: true }));
  };
  const sprints: QuarterSprint[] = burns.map((b) => {
    const row = periods.find((p) => p.name === b.sprint);
    const items = itemsIn(row, b.current);
    const lds = leave.rows.filter((r) => r.day >= b.start && r.day <= b.end).map((r) => ({ day: r.day, out: r.out, status: r.status })).sort((a, z) => a.day.localeCompare(z.day));
    return { ...b, notBurned: r2(Math.max(0, b.capacity - b.burned)), leave: leaveIn(b), leaveDays: lds,
      leaveRequested: r2(lds.filter((r) => r.status === 'requested').reduce((a, r) => a + r.out, 0)), ids: row ? sprintIdsOf(row) : [], items,
      movedIn: items.filter((t) => t.movedFrom).length, movedOut: items.filter((t) => t.movedTo).length,
      ot: ot ? otSummary(ot.source.entries, ot.person, b.start, b.end) : null };
  });
  const add = (f: (s: QuarterSprint) => number) => r2(sprints.reduce((a, s) => a + f(s), 0));
  const totals = {
    capacity: add((s) => s.capacity), committed: add((s) => s.committed), burned: add((s) => s.burned),
    notBurned: add((s) => s.notBurned), carried: add((s) => s.carried), burnedPct: null as number | null, leave: add((s) => s.leave),
  };
  totals.burnedPct = pct(totals.burned, totals.capacity);

  // this quarter's tickets: in one of its sprints, or resolved in it; containers (epics) are not work items
  const sprintIds = new Set(periods.flatMap(sprintIdsOf));
  const mine = issues.filter((i) => !i.container && (i.sprintIds.some((id) => sprintIds.has(id)) || (i.resolved && i.resolved >= q.from && i.resolved <= q.to)));
  const labelOf = (i: PersonIssue) => {
    const p = [...periods].reverse().find((s) => sprintIdsOf(s).some((id) => i.sprintIds.includes(id)));
    return p ? (sprints.find((s) => s.sprint === p.name)?.label ?? p.name) : null;
  };
  const effort = (i: PersonIssue) => { const o = days(i.origSec); return i.cat === 'done' ? o : Math.max(0, o - (i.remSec === null || i.remSec === undefined ? o : days(i.remSec))); };
  const ticket = (i: PersonIssue): QuarterTicket => ({
    key: i.key, project: i.project, summary: i.summary, type: i.type || 'Other', status: i.status, cat: i.cat,
    priority: i.priority ?? null, zendesk: i.zendesk ?? 0, resolved: i.resolved, sprint: labelOf(i), epic: i.parent?.key ?? null,
  });
  const order = (a: QuarterTicket, b: QuarterTicket) => (a.cat === 'done' ? 0 : 1) - (b.cat === 'done' ? 0 : 1) || a.key.localeCompare(b.key, undefined, { numeric: true });

  const types = new Map<string, { type: string; done: number; inprogress: number; todo: number }>();
  for (const i of mine) { const t = types.get(i.type || 'Other') ?? { type: i.type || 'Other', done: 0, inprogress: 0, todo: 0 }; t[i.cat]++; types.set(t.type, t); }
  const count = (c: Cat) => mine.filter((i) => i.cat === c).length;
  const work = {
    tickets: mine.length, done: count('done'), inprogress: count('inprogress'), todo: count('todo'),
    bugsFixed: mine.filter((i) => i.isBug && i.cat === 'done').length,
    unestimated: mine.filter((i) => i.origSec === null || i.origSec === undefined).length,
    byType: [...types.values()].sort((a, b) => b.done + b.inprogress + b.todo - (a.done + a.inprogress + a.todo) || a.type.localeCompare(b.type)),
  };

  const projects = new Map<string, QuarterProject>();
  for (const i of mine) {
    const p = projects.get(i.project) ?? { project: i.project, tickets: 0, done: 0, open: 0, effort: 0, epics: [] };
    p.tickets++; if (i.cat === 'done') p.done++; else p.open++; p.effort += effort(i);
    const ek = i.parent?.key ?? null;
    let e = p.epics.find((x) => x.key === ek);
    if (!e) { e = { key: ek, summary: i.parent?.summary ?? 'No epic', tickets: 0, done: 0, effort: 0 }; p.epics.push(e); }
    e.tickets++; if (i.cat === 'done') e.done++; e.effort += effort(i);
    projects.set(i.project, p);
  }
  const projectList = [...projects.values()].map((p) => ({ ...p, effort: r2(p.effort), epics: p.epics.map((e) => ({ ...e, effort: r2(e.effort) }))
    .sort((a, b) => (a.key ? 0 : 1) - (b.key ? 0 : 1) || b.effort - a.effort || b.tickets - a.tickets) }))
    .sort((a, b) => b.effort - a.effort || b.tickets - a.tickets || a.project.localeCompare(b.project));

  const impact: Record<ImpactKind, QuarterTicket[]> = { customer: [], business: [], engineering: [], security: [] };
  for (const i of mine) for (const k of impactOf(i)) impact[k].push(ticket(i));
  for (const k of Object.keys(impact) as ImpactKind[]) impact[k].sort(order);

  // planning / tracking signals: facts to talk through, not a judgement of the person
  const prompts: string[] = [];
  const past = sprints.filter((s) => !s.current);
  const carriedIn = past.filter((s) => s.carried > 0.05);
  if (past.length >= 2 && carriedIn.length >= Math.ceil(past.length / 2))
    prompts.push(`Work carried over in ${carriedIn.length} of ${past.length} finished sprints (${r2(carriedIn.reduce((a, s) => a + s.carried, 0))} d): check commitment size against capacity at planning.`);
  const idle = past.filter((s) => s.capacity > 0 && s.notBurned / s.capacity >= 0.4);
  if (idle.length) prompts.push(`${idle.map((s) => s.label).join(', ')}: 40% or more of capacity not burned. Unplanned work, support, meetings or work outside Jira often explain this; worth confirming it is tracked.`);
  if (work.unestimated) prompts.push(`${work.unestimated} of ${work.tickets} tickets have no estimate, so their effort doesn't show in the burn.`);
  const over = past.filter((s) => s.capacity > 0 && s.committed > s.capacity * 1.2);
  if (over.length) prompts.push(`${over.map((s) => s.label).join(', ')}: committed more than 120% of capacity.`);
  if (lv.pending.days) prompts.push(`${lv.pending.days} d of leave awaiting approval this quarter${lv.sprint.requested ? ` (${lv.sprint.requested} d in the current sprint)` : ''}.`);
  if (!leave.matched) prompts.push('Not linked to a BambooHR person: leave is unknown, so capacity assumes every weekday is worked.');

  // overtime: the sprints' rows add up to `total`; OT dated in the quarter outside every sprint is shown apart
  let overtime: QuarterOvertime | null = null;
  if (ot) {
    const inSprint = (d: string) => sprints.some((s) => d >= s.start && d <= s.end);
    const own = ot.source.entries.filter((e) => e.person === ot.person);
    const span = { from: sprints[0]?.start ?? q.from, to: sprints[sprints.length - 1]?.end ?? q.to };
    overtime = {
      total: otSummary(own.filter((e) => inSprint(e.date)), ot.person, span.from, span.to),
      outside: otSummary(own.filter((e) => !inSprint(e.date)), ot.person, q.from, q.to),
      links: ot.source.links, error: ot.source.error,
    };
    const heavy = sprints.filter((s) => s.ot && s.ot.hours >= 20);
    if (heavy.length) prompts.push(`${heavy.map((s) => `${s.label} (${s.ot!.hours} h)`).join(', ')}: 20 h or more of overtime. Worth checking whether the sprint's commitment or unplanned work drove it.`);
  }

  return { from: q.from, to: q.to, sprints, totals, work, projects: projectList, impact, leave: lv, overtime, prompts };
}
