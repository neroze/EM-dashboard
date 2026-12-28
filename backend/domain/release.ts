// Release readiness: one "Release Activity" epic in a product line's Jira
// project (RELEASE_PRODUCTS), and every
// issue whose parent is that epic. Pure — the Jira client feeds it mapped
// tasks, the board renders what it returns. Definitions follow the
// "Release Readiness Dashboard: Requirements Baseline" (v1, 2026-11-17),
// including its decisions: estimates also in 6-hour working days, with the
// duration following the most-loaded assignee (3); a hand-picked planning
// date wins over the inferred one (4); fix-version tickets outside the epic
// are counted separately (5).

/** Confluence: "Guardsix Release Schedule", the release board's landing view (read live) */
export const RELEASE_SCHEDULE_PAGE = '4799267521';

export interface ReleaseProduct {
  id: string; name: string; project: string;
  /** other names the Confluence schedule uses for this line's products (matched as whole words; the longest match wins) */
  aliases: readonly string[];
  /** other Jira projects whose work ships inside this line's releases but that keep no fix versions of their own
   *  (their tickets are shown by status on the board and join its security / customer-bug checks) */
  companions?: readonly { project: string; name: string }[];
}
/** the product lines with a release board, each one Jira project; the first is the default */
export const RELEASE_PRODUCTS: readonly ReleaseProduct[] = [
  // SIEM. Incident Management (IM) is a sub-project of LP: released with it (its pak goes in the SIEM build), no fix versions of its own
  { id: 'logpoint', name: 'Logpoint', project: 'LP', aliases: [], companions: [{ project: 'IM', name: 'Incident Management' }] },
  { id: 'fleet', name: 'Fleet', project: 'COM', aliases: [] },
  { id: 'lpsm', name: 'LPSM', project: 'LPSM', aliases: [] },
  { id: 'ac', name: 'AC', project: 'COS', aliases: [] },
  // EndPoint Detection and Response: the agents. Release epics read "Release Activity of LPA Centralized v6.4.0";
  // the schedule writes "LPA (Centralized)", "Logpoint Agent (Standalone)", "AgentX" (once "AgenX")
  { id: 'edr', name: 'EDR', project: 'EDR', aliases: ['Logpoint Agent', 'LPA', 'AgentX', 'AgenX'] },
];
/** "LP-12345 (or COM-, LPSM-, …)": for messages about a bad epic key */
export const EPIC_KEY_HINT = `A release epic key looks like ${RELEASE_PRODUCTS[0].project}-12345 (or ${RELEASE_PRODUCTS.slice(1).map((p) => p.project + '-').join(', ')}).`;
export const releaseProduct = (id: unknown): ReleaseProduct => RELEASE_PRODUCTS.find((p) => p.id === id) ?? RELEASE_PRODUCTS[0];
/** an epic key in one of the products' projects (also guards every JQL the key is spliced into) */
export const RELEASE_EPIC_KEY = new RegExp(`^(${RELEASE_PRODUCTS.map((p) => p.project).join('|')})-\\d{1,7}$`);
export const RELEASE_TASK_LIMIT = 100;

/** first and last day of the calendar quarter holding `today` (YYYY-MM-DD) */
export function quarterOf(today: string): { from: string; to: string } {
  const y = Number(today.slice(0, 4)), q = Math.floor((Number(today.slice(5, 7)) - 1) / 3);
  const last = new Date(Date.UTC(y, q * 3 + 3, 0)).getUTCDate();
  const mm = (m: number) => String(m).padStart(2, '0');
  return { from: `${y}-${mm(q * 3 + 1)}-01`, to: `${y}-${mm(q * 3 + 3)}-${mm(last)}` };
}

/** the release epics of THIS quarter in one product line's project. An Epic named for a release
 *  ("Release …", "… Activity / Activities") that is due this quarter, was created this quarter, or
 *  is still in progress (started earlier, not done yet). `project` must be a RELEASE_PRODUCTS key.
 *  Quarter bounds are literal dates: Jira Cloud has no startOfQuarter() / endOfQuarter(). */
export function releaseEpicJql(project: string, today: string): string {
  if (!RELEASE_PRODUCTS.some((p) => p.project === project)) throw new Error(`${project} is not a release product's project.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('today must be YYYY-MM-DD.');
  const { from, to } = quarterOf(today);
  return `project = ${project} AND issuetype = Epic AND (summary ~ "Release*" OR summary ~ "Activit*")`
    + ` AND ((duedate >= "${from}" AND duedate <= "${to}") OR created >= "${from}" OR statusCategory = "In Progress")`
    + ` ORDER BY created DESC`;
}
export const RELEASE_EPIC_LIMIT = 30;
export const HOURS_PER_DAY = 6;

/** 'scheduled' is its own state: a Jira status named Scheduled, whatever its category
 *  (it is planned work that has not started, so it stays open but never counts as in progress) */
export type Cat = 'todo' | 'scheduled' | 'inprogress' | 'done';
export const SCHEDULED_STATUS = /^\s*scheduled\s*$/i;

export interface FixVersion { id: string; name: string; releaseDate: string | null; released: boolean }
export interface ReleaseTask {
  key: string; summary: string; status: string; cat: Cat; type: string;
  assigneeId: string | null; assigneeName: string | null;
  created: string | null; dueDate: string | null; resolved: string | null;
  origSec: number | null; remSec: number | null; spentSec: number | null;
  fixVersions: FixVersion[];
  /** Jira's "Security" field is Yes */
  security?: boolean;
  /** linked Zendesk tickets (a customer reported it) */
  zendesk?: number;
  /** Jira's "Severity" field, e.g. "Sev-1-High" */
  severity?: string | null;
}
export interface ReleaseEpic { key: string; summary: string; status: string; cat: Cat; created: string | null; dueDate: string | null }
export interface OutsideTicket { key: string; summary: string; status: string; cat: Cat; type: string; assigneeName: string | null; security?: boolean; zendesk?: number; severity?: string | null }

/** "Security" (multi-select, option "Yes") and "Severity" (single select) on this site */
export const SECURITY_FIELD = 'customfield_10070';
export const SEVERITY_FIELD = 'customfield_10053';

/** one ticket in a release check list */
export interface CheckTicket {
  key: string; summary: string; type: string; status: string; cat: Cat; assigneeName: string | null; severity: string | null; zendesk: number; inEpic: boolean;
  /** set when the ticket comes from a companion project (e.g. "IM"), not the epic or the fix version */
  companion?: string;
}
export interface ReleaseChecks {
  /** the epic's tasks with no fix version (they are not counted toward the release date) */
  noFixVersion: CheckTicket[];
  /** Security = Yes in the release (the epic's tasks + its fix version's tickets); open ones first */
  security: CheckTicket[];
  securityOpen: number;
  /** bugs in the release with a linked Zendesk ticket; open ones first */
  customerBugs: CheckTicket[];
  customerOpen: number;
}
const CAT_RANK: Record<Cat, number> = { inprogress: 0, todo: 1, scheduled: 2, done: 3 };
const SEV_RANK = (s: string | null) => { const m = /sev-?(\d)/i.exec(s ?? ''); return m ? +m[1] : 9; };
/** the release's check lists, from the epic's tasks, the tickets in its fix version (outside the epic)
 *  and the open / recently done tickets of its companion projects (never in "missing fix version": they have none) */
export function releaseChecks(tasks: ReleaseTask[], outside: OutsideTicket[], companions: CompanionTicket[] = []): ReleaseChecks {
  const all: (CheckTicket & { security: boolean })[] = [
    ...tasks.map((t) => ({ key: t.key, summary: t.summary, type: t.type, status: t.status, cat: t.cat, assigneeName: t.assigneeName, severity: t.severity ?? null, zendesk: t.zendesk ?? 0, inEpic: true, security: !!t.security })),
    ...outside.map((t) => ({ key: t.key, summary: t.summary, type: t.type, status: t.status, cat: t.cat, assigneeName: t.assigneeName, severity: t.severity ?? null, zendesk: t.zendesk ?? 0, inEpic: false, security: !!t.security })),
    ...companions.map((t) => ({ key: t.key, summary: t.summary, type: t.type, status: t.status, cat: t.cat, assigneeName: t.assigneeName, severity: t.severity ?? null, zendesk: t.zendesk ?? 0, inEpic: false, companion: t.project, security: !!t.security })),
  ];
  const seen = new Set<string>();
  const uniq = all.filter((t) => !seen.has(t.key) && seen.add(t.key));
  const strip = ({ security: _s, ...t }: CheckTicket & { security: boolean }): CheckTicket => t;
  const order = (a: CheckTicket, b: CheckTicket) => Number(a.cat === 'done') - Number(b.cat === 'done') || SEV_RANK(a.severity) - SEV_RANK(b.severity)
    || CAT_RANK[a.cat] - CAT_RANK[b.cat] || a.key.localeCompare(b.key, undefined, { numeric: true });
  const security = uniq.filter((t) => t.security).map(strip).sort(order);
  const customerBugs = uniq.filter((t) => /bug/i.test(t.type) && t.zendesk > 0).map(strip).sort(order);
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  return {
    noFixVersion: uniq.filter((t) => t.inEpic && !byKey.get(t.key)!.fixVersions.length).map(strip).sort(order),
    security, securityOpen: security.filter((t) => t.cat !== 'done').length,
    customerBugs, customerOpen: customerBugs.filter((t) => t.cat !== 'done').length,
  };
}

/** how far back "recently created" customer bugs go */
export const RECENT_BUG_DAYS = 14;
/** a release project and its companions' keys, e.g. LP → ["LP", "IM"] */
export function lineProjects(project: string): string[] {
  const p = RELEASE_PRODUCTS.find((x) => x.project === project);
  if (!p) throw new Error(`${project} is not a release product's project.`);
  return [p.project, ...(p.companions ?? []).map((c) => c.project)];
}
/** customer-reported bugs (not Snyk, a linked Zendesk ticket) created in the last `days` days in one release project and its companions */
export function recentCustomerBugJql(project: string, days = RECENT_BUG_DAYS): string {
  const projects = lineProjects(project);
  const n = Math.max(1, Math.min(90, Math.floor(days)));
  const where = projects.length > 1 ? `project in (${projects.join(', ')})` : `project = ${project}`;
  return `${where} AND issuetype = Bug AND ${BUG_JQL.customer} AND created >= -${n}d ORDER BY created DESC`;
}
export interface RecentBug extends CheckTicket { created: string | null; fixVersions: string[]; security: boolean }
export interface RecentBugs {
  days: number; project: string; jql: string;
  /** newest first; inRelease = its fix versions include the release's version; null for a companion project's bug (no fix versions there) */
  bugs: (RecentBug & { inRelease: boolean | null })[];
  open: number; notInRelease: number; incomplete: boolean; error: string | null;
}
/** the recent customer bugs, each marked in / not in the release's fix version */
export function recentBugs(bugs: RecentBug[], version: string | null, o: { days: number; project: string; jql: string; incomplete?: boolean; error?: string | null }): RecentBugs {
  const rows = bugs.map((b) => { const prefix = b.key.split('-')[0]; const companion = b.companion ?? (prefix !== o.project ? prefix : undefined);
    return { ...b, ...(companion ? { companion } : {}), inRelease: companion ? null : !!version && b.fixVersions.includes(version) }; })
    .sort((a, b) => (b.created ?? '').localeCompare(a.created ?? '') || b.key.localeCompare(a.key, undefined, { numeric: true }));
  const open = rows.filter((b) => b.cat !== 'done');
  return { days: o.days, project: o.project, jql: o.jql, bugs: rows, open: open.length, notInRelease: open.filter((b) => b.inRelease === false).length, incomplete: !!o.incomplete, error: o.error ?? null };
}

/** a ticket of a companion project (IM for SIEM): no fix versions, so it is read by status */
export interface CompanionTicket extends OutsideTicket { project: string; sprint: string | null; resolved: string | null }
export const COMPANION_LIMIT = 300;
/** a companion project's open tickets (any age) and those done since `since` (YYYY-MM-DD), subtasks left out */
export function companionJql(project: string, since: string): string {
  if (!RELEASE_PRODUCTS.some((p) => p.companions?.some((c) => c.project === project))) throw new Error(`${project} is not a release line's companion project.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error('since must be YYYY-MM-DD.');
  return `project = ${project} AND issuetype not in subTaskIssueTypes() AND (statusCategory != Done OR resolved >= "${since}") ORDER BY key DESC`;
}
export interface CompanionView {
  project: string; name: string; jql: string; since: string;
  /** open first (in progress, to do, scheduled), then done; within each, newest key first */
  tickets: CompanionTicket[];
  /** tickets per Jira status, in workflow order (in progress → to do → scheduled → done), then by count */
  byStatus: { status: string; cat: Cat; n: number }[];
  open: number; inProgress: number; done: number; security: number; securityOpen: number; bugsOpen: number;
  incomplete: boolean; error: string | null;
}
const COMPANION_RANK: Record<Cat, number> = { inprogress: 0, todo: 1, scheduled: 2, done: 3 };
export function companionView(c: { project: string; name: string }, tickets: CompanionTicket[], o: { jql: string; since: string; incomplete?: boolean; error?: string | null }): CompanionView {
  const rows = [...tickets].sort((a, b) => COMPANION_RANK[a.cat] - COMPANION_RANK[b.cat] || b.key.localeCompare(a.key, undefined, { numeric: true }));
  const st = new Map<string, { status: string; cat: Cat; n: number }>();
  for (const t of rows) { const k = t.status || CAT_LABEL[t.cat]; const e = st.get(k) ?? { status: k, cat: t.cat, n: 0 }; e.n++; st.set(k, e); }
  const open = rows.filter((t) => t.cat !== 'done');
  return {
    project: c.project, name: c.name, jql: o.jql, since: o.since, tickets: rows,
    byStatus: [...st.values()].sort((a, b) => COMPANION_RANK[a.cat] - COMPANION_RANK[b.cat] || b.n - a.n || a.status.localeCompare(b.status)),
    open: open.length, inProgress: open.filter((t) => t.cat === 'inprogress').length, done: rows.length - open.length,
    security: rows.filter((t) => t.security).length, securityOpen: open.filter((t) => t.security).length,
    bugsOpen: open.filter((t) => /bug/i.test(t.type)).length,
    incomplete: !!o.incomplete, error: o.error ?? null,
  };
}
const CAT_LABEL: Record<Cat, string> = { todo: 'To Do', scheduled: 'Scheduled', inprogress: 'In Progress', done: 'Done' };

export const ARTIFACTS = ['Azure', 'AMI', 'SaaS', 'OVA', 'Plugins', 'ISO', 'Patch'] as const;
export const OTHER = 'Other release tasks';
export type Artifact = (typeof ARTIFACTS)[number] | typeof OTHER;

/** the first rule whose words appear in the summary wins (case does not matter) */
const RULES: [Artifact, RegExp][] = [
  ['Azure', /azure|\bvhd\b/i],
  ['AMI', /\bami\b/i],
  ['SaaS', /saas/i],
  ['OVA', /\bova\b/i],
  ['Plugins', /plugin/i],
  ['ISO', /\biso\b/i],
  ['Patch', /patch/i],
];
export function artifactOf(summary: string): Artifact {
  for (const [a, re] of RULES) if (re.test(summary)) return a;
  return OTHER;
}

/** a task with no [Build-N] tag counts as this build (it ran on the first build) */
export const DEFAULT_BUILD = 1;

/** "[Build-3]" → [3]; "[Build-3, 4, 5]" → [3, 4, 5]; none → [] */
export function buildsOf(summary: string): number[] {
  const out = new Set<number>();
  for (const m of summary.matchAll(/\[\s*build\s*-\s*([\d,\s]+)\]/gi)) {
    for (const x of m[1].split(',')) { const v = Number(x.trim()); if (x.trim() && Number.isInteger(v) && v >= 0) out.add(v); }
  }
  return [...out].sort((a, b) => a - b);
}

/** Jira status category key (+ status name) → the dashboard's state */
export function catOf(key: unknown, status?: unknown): Cat {
  if (key !== 'done' && typeof status === 'string' && SCHEDULED_STATUS.test(status)) return 'scheduled';
  return key === 'done' ? 'done' : key === 'indeterminate' ? 'inprogress' : 'todo';
}

const h1 = (sec: number) => Math.round((sec / 3600) * 10) / 10;
const d1 = (hours: number) => Math.round((hours / HOURS_PER_DAY) * 10) / 10;
const day = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

/** the day the most tasks were created; the earliest such day on a tie */
export function inferPlanningDay(tasks: ReleaseTask[]): string | null {
  const n = new Map<string, number>();
  for (const t of tasks) { const d = day(t.created); if (d) n.set(d, (n.get(d) ?? 0) + 1); }
  let best: string | null = null, max = 0;
  for (const [d, c] of [...n].sort((a, b) => a[0].localeCompare(b[0]))) if (c > max) { best = d; max = c; }
  return best;
}

export interface Counts { total: number; done: number; inprogress: number; scheduled: number; todo: number }
const count = (ts: { cat: Cat }[]): Counts => ({
  total: ts.length,
  done: ts.filter((t) => t.cat === 'done').length,
  inprogress: ts.filter((t) => t.cat === 'inprogress').length,
  scheduled: ts.filter((t) => t.cat === 'scheduled').length,
  todo: ts.filter((t) => t.cat === 'todo').length,
});

export type BuildState = 'complete' | 'inprogress' | 'notstarted' | 'none';
export interface ArtifactRow { artifact: Artifact; counts: Counts; state: BuildState; latestBuild: number | null; keys: string[] }
export interface BuildRow { build: number; tasks: number; done: number; artifacts: Artifact[]; keys: string[] }
export interface AssigneeRow extends Counts { name: string; accountId: string | null; estimateH: number; remainingH: number; estimateD: number; remainingD: number; loggedH: number; loggedD: number;
  /** capacity burned (burnedSec): logged, or the estimate used up when more */ burnedH: number; burnedD: number }
export type Gap = 'noFixVersion' | 'otherFixVersion' | 'noBuildTag' | 'noDueDate' | 'noEstimate' | 'noAssignee';

export interface ReleaseView {
  epic: ReleaseEpic; today: string; incomplete: boolean;
  counts: Counts; pctDone: number | null;
  hours: { estimate: number; remaining: number; logged: number; withoutEstimate: number };
  /** capacity burned on the release (burnedSec summed over its tasks); pct = burned ÷ estimate */
  burn: { hours: number; days: number; pct: number | null; people: number };
  /** decision 3: 1 d = 6 h; duration = the most-loaded assignee's load */
  days: { estimate: number; remaining: number; duration: number; remainingDuration: number; durationBy: string | null; remainingBy: string | null };
  planning: { day: string | null; inferred: string | null; manual: string | null };
  scopeAdded: { tasks: number; hours: number; days: number; rows: { key: string; summary: string; created: string; estimateH: number | null; cat: Cat }[] };
  builds: { triggered: number | null; rows: BuildRow[]; untagged: string[] };
  overdue: { key: string; summary: string; dueDate: string; daysLate: number; assigneeName: string | null; cat: Cat }[];
  release: { date: string | null; version: FixVersion | null; daysTo: number | null };
  artifacts: ArtifactRow[];
  assignees: AssigneeRow[];
  gaps: Record<Gap, string[]>;
  /** builds: the summary's [Build-N] tags, else [DEFAULT_BUILD] with buildDefault set */
  tasks: (ReleaseTask & { artifact: Artifact; builds: number[]; buildDefault: boolean; burnedH: number })[];
}

export function releaseView(epic: ReleaseEpic, raw: ReleaseTask[], today: string, opts: { incomplete?: boolean; planningDate?: string | null } = {}): ReleaseView {
  const tasks = raw.map((t) => {
    const tagged = buildsOf(t.summary);
    return { ...t, artifact: artifactOf(t.summary), builds: tagged.length ? tagged : [DEFAULT_BUILD], buildDefault: !tagged.length, burnedH: h1(burnedSec(t)) };
  });
  const counts = count(tasks);
  const open = tasks.filter((t) => t.cat !== 'done');
  const sum = (ts: typeof tasks, f: (t: ReleaseTask) => number | null) => ts.reduce((a, t) => a + (f(t) ?? 0), 0);
  const estSec = sum(tasks, (t) => t.origSec), remSec = sum(open, (t) => t.remSec), spentSec = sum(tasks, (t) => t.spentSec);
  const burnSec = tasks.reduce((a, t) => a + burnedSec(t), 0);

  // planning day: hand-picked (decision 4), else inferred
  const inferred = inferPlanningDay(tasks);
  const manual = opts.planningDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.planningDate) ? opts.planningDate : null;
  const planDay = manual ?? inferred;
  const added = planDay ? tasks.filter((t) => { const d = day(t.created); return !!d && d > planDay; }) : [];

  // builds
  const byBuild = new Map<number, typeof tasks>();
  for (const t of tasks) for (const b of t.builds) byBuild.set(b, [...(byBuild.get(b) ?? []), t]);
  const buildRows: BuildRow[] = [...byBuild].sort((a, b) => a[0] - b[0]).map(([build, ts]) => ({
    build, tasks: ts.length, done: ts.filter((t) => t.cat === 'done').length,
    artifacts: [...new Set(ts.map((t) => t.artifact))], keys: ts.map((t) => t.key),
  }));
  const allBuilds = tasks.flatMap((t) => t.builds);

  // release date: the latest release date among the tasks' FIRST fix versions
  let version: FixVersion | null = null;
  for (const t of tasks) { const v = t.fixVersions[0]; if (v?.releaseDate && (!version || v.releaseDate > version.releaseDate!)) version = v; }
  // a task with no dated first fix version still names the release when its version matches by name
  const relName = version?.name ?? null;

  // artifacts, in rule order, then Other
  const artifacts: ArtifactRow[] = [...ARTIFACTS, OTHER].map((a) => {
    const ts = tasks.filter((t) => t.artifact === a);
    const c = count(ts);
    const bs = ts.flatMap((t) => t.builds);
    const state: BuildState = !c.total ? 'none' : c.done === c.total ? 'complete' : c.todo + c.scheduled === c.total ? 'notstarted' : 'inprogress';
    return { artifact: a as Artifact, counts: c, state, latestBuild: bs.length ? Math.max(...bs) : null, keys: ts.map((t) => t.key) };
  });

  // assignees: decision 3's duration = the most-loaded person, not the sum
  const people = new Map<string, AssigneeRow>();
  for (const t of tasks) {
    const id = t.assigneeId ?? '';
    const r = people.get(id) ?? { name: t.assigneeName ?? (id ? id : 'Unassigned'), accountId: t.assigneeId, total: 0, done: 0, inprogress: 0, scheduled: 0, todo: 0, estimateH: 0, remainingH: 0, estimateD: 0, remainingD: 0, loggedH: 0, loggedD: 0, burnedH: 0, burnedD: 0 };
    r.total++; r[t.cat]++;
    r.estimateH += (t.origSec ?? 0) / 3600;
    r.loggedH += (t.spentSec ?? 0) / 3600;
    r.burnedH += burnedSec(t) / 3600;
    if (t.cat !== 'done') r.remainingH += (t.remSec ?? 0) / 3600;
    people.set(id, r);
  }
  const assignees = [...people.values()].map((r) => ({ ...r, estimateH: Math.round(r.estimateH * 10) / 10, remainingH: Math.round(r.remainingH * 10) / 10, estimateD: d1(r.estimateH), remainingD: d1(r.remainingH), loggedH: Math.round(r.loggedH * 10) / 10, loggedD: d1(r.loggedH), burnedH: Math.round(r.burnedH * 10) / 10, burnedD: d1(r.burnedH) }))
    .sort((a, b) => (a.accountId ? 0 : 1) - (b.accountId ? 0 : 1) || b.total - a.total || a.name.localeCompare(b.name));
  const top = (f: (r: AssigneeRow) => number) => assignees.reduce<AssigneeRow | null>((m, r) => (f(r) > (m ? f(m) : 0) ? r : m), null);
  const durTop = top((r) => r.estimateH), remTop = top((r) => r.remainingH);

  const gaps: Record<Gap, string[]> = {
    noFixVersion: tasks.filter((t) => !t.fixVersions.length).map((t) => t.key),
    otherFixVersion: relName ? tasks.filter((t) => t.fixVersions.length && t.fixVersions[0].name !== relName).map((t) => t.key) : [],
    noBuildTag: tasks.filter((t) => t.buildDefault).map((t) => t.key),
    noDueDate: tasks.filter((t) => !t.dueDate).map((t) => t.key),
    noEstimate: tasks.filter((t) => t.origSec === null).map((t) => t.key),
    noAssignee: tasks.filter((t) => !t.assigneeId).map((t) => t.key),
  };

  return {
    epic, today, incomplete: !!opts.incomplete,
    counts, pctDone: counts.total ? Math.round((counts.done / counts.total) * 100) : null,
    hours: { estimate: h1(estSec), remaining: h1(remSec), logged: h1(spentSec), withoutEstimate: gaps.noEstimate.length },
    burn: { hours: h1(burnSec), days: d1(burnSec / 3600), pct: estSec > 0 ? Math.round((burnSec / estSec) * 100) : null, people: assignees.filter((a) => a.accountId && a.burnedH > 0).length },
    days: {
      estimate: d1(estSec / 3600), remaining: d1(remSec / 3600),
      duration: durTop?.estimateD ?? 0, remainingDuration: remTop?.remainingD ?? 0,
      durationBy: durTop?.name ?? null, remainingBy: remTop?.name ?? null,
    },
    planning: { day: planDay, inferred, manual },
    scopeAdded: {
      tasks: added.length, hours: h1(sum(added, (t) => t.origSec)), days: d1(sum(added, (t) => t.origSec) / 3600),
      rows: added.map((t) => ({ key: t.key, summary: t.summary, created: day(t.created)!, estimateH: t.origSec === null ? null : h1(t.origSec), cat: t.cat })),
    },
    builds: { triggered: allBuilds.length ? Math.max(...allBuilds) : null, rows: buildRows, untagged: gaps.noBuildTag },
    overdue: open.filter((t) => t.dueDate && t.dueDate < today)
      .map((t) => ({ key: t.key, summary: t.summary, dueDate: t.dueDate!, daysLate: daysBetween(t.dueDate!, today), assigneeName: t.assigneeName, cat: t.cat }))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
    release: { date: version?.releaseDate ?? null, version, daysTo: version?.releaseDate ? daysBetween(today, version.releaseDate) : null },
    artifacts, assignees, gaps, tasks,
  };
}

/** one child task's share of a release's capacity (the quarter burn reads only these fields) */
export interface BurnTask {
  parent: string; cat: Cat; origSec: number | null; remSec: number | null; spentSec: number | null;
  /** the Jira assignee (matched to a person, then their team, by the caller) */
  assignee?: { accountId: string; name: string | null; email: string | null } | null;
  /** the assignee's team (squad), or NO_ASSIGNEE / OTHER_TEAMS */
  team?: string | null;
  /** the assignee's display name (the matched person's name, else Jira's); null = unassigned. Never an email or account id. */
  person?: string | null;
}
export const NO_ASSIGNEE = 'No assignee';
/** assigned to someone who is not a person in the selected teams */
export const OTHER_TEAMS = 'Outside your teams';
export interface TeamBurnRelease { key: string; summary: string; product: string; project: string; tasks: number; done: number; burnedD: number; estimateD: number; remainingD: number; burnPct: number | null }
export interface TeamBurn { team: string; tasks: number; done: number; burnedH: number; burnedD: number; estimateD: number; remainingD: number; loggedD: number; burnPct: number | null; releases: TeamBurnRelease[] }
/** one assignee's share of the quarter's release capacity, per release (so a widget can keep to one product line or team) */
export interface AssigneeBurn { name: string; team: string; tasks: number; done: number; burnedD: number; estimateD: number; remainingD: number; loggedD: number; burnPct: number | null; releases: (TeamBurnRelease & { loggedD: number })[] }
export interface BurnRow {
  key: string; summary: string; status: string; cat: Cat; product: string; project: string; created: string | null; dueDate: string | null;
  tasks: number; done: number; estimateH: number; loggedH: number; remainingH: number; burnedH: number;
  estimateD: number; loggedD: number; remainingD: number; burnedD: number;
  /** burned ÷ estimate, % (null without an estimate) */ burnPct: number | null;
}
export interface QuarterBurn {
  quarter: { from: string; to: string };
  rows: BurnRow[];
  total: Omit<BurnRow, 'key' | 'summary' | 'status' | 'cat' | 'product' | 'project' | 'created' | 'dueDate'> & { releases: number };
  products: { product: string; project: string; releases: number; burnedH: number; burnedD: number }[];
  /** per team (by each task's assignee), most burned first; NO_ASSIGNEE and OTHER_TEAMS last */
  teams: TeamBurn[];
  /** per assignee, most burned first; NO_ASSIGNEE last */
  assignees: AssigneeBurn[];
  incomplete: boolean;
}

/** capacity one task has burned: the larger of the time logged on it and the estimate it has used up
 *  (done = its whole estimate, open = estimate − remaining). Teams that close tasks without logging work
 *  still burn their estimate; a task logged past its estimate burns what was logged. */
export function burnedSec(t: Pick<BurnTask, 'cat' | 'origSec' | 'remSec' | 'spentSec'>): number {
  const est = t.origSec ?? 0, spent = t.spentSec ?? 0;
  const used = t.cat === 'done' ? est : Math.max(0, est - (t.remSec ?? est));
  return Math.max(spent, used);
}

/** capacity burned on each of the quarter's release epics, from their children, like the release view:
 *  estimate = original estimates, remaining = open tasks' remaining, logged = time spent, burned = burnedSec; days at 6 h */
export function quarterBurn(epics: (ReleaseEpic & { product: string; project: string })[], tasks: BurnTask[], quarter: { from: string; to: string }, incomplete = false): QuarterBurn {
  const by = new Map<string, BurnTask[]>();
  for (const t of tasks) by.set(t.parent, [...(by.get(t.parent) ?? []), t]);
  const h = (sec: number) => Math.round((sec / 3600) * 10) / 10;
  const measure = (ts: BurnTask[]) => {
    const est = ts.reduce((a, t) => a + (t.origSec ?? 0), 0), spent = ts.reduce((a, t) => a + (t.spentSec ?? 0), 0);
    const rem = ts.filter((t) => t.cat !== 'done').reduce((a, t) => a + (t.remSec ?? 0), 0);
    const burned = ts.reduce((a, t) => a + burnedSec(t), 0);
    return {
      tasks: ts.length, done: ts.filter((t) => t.cat === 'done').length,
      estimateH: h(est), loggedH: h(spent), remainingH: h(rem), burnedH: h(burned),
      estimateD: d1(est / 3600), loggedD: d1(spent / 3600), remainingD: d1(rem / 3600), burnedD: d1(burned / 3600),
      burnPct: est > 0 ? Math.round((burned / est) * 100) : null,
    };
  };
  const seen = new Set<string>();
  const rows: BurnRow[] = epics.filter((e) => !seen.has(e.key) && seen.add(e.key)).map((e) => ({
    key: e.key, summary: e.summary, status: e.status, cat: e.cat, product: e.product, project: e.project, created: e.created, dueDate: e.dueDate,
    ...measure(by.get(e.key) ?? []),
  })).sort((a, b) => b.burnedH - a.burnedH || a.key.localeCompare(b.key));
  const all = rows.flatMap((r) => by.get(r.key) ?? []);
  const products = [...new Map(rows.map((r) => [r.project, r.product])).entries()].map(([project, product]) => {
    const mine = rows.filter((r) => r.project === project);
    const burned = mine.flatMap((r) => by.get(r.key) ?? []).reduce((a, t) => a + burnedSec(t), 0);
    return { product, project, releases: mine.length, burnedH: h(burned), burnedD: d1(burned / 3600) };
  }).sort((a, b) => b.burnedH - a.burnedH);
  const last = (t: string) => (t === NO_ASSIGNEE || t === OTHER_TEAMS ? 1 : 0);
  const byTeam = new Map<string, BurnTask[]>();
  for (const t of all) { const k = t.team || NO_ASSIGNEE; byTeam.set(k, [...(byTeam.get(k) ?? []), t]); }
  const teams: TeamBurn[] = [...byTeam.entries()].map(([team, ts]) => {
    const m = measure(ts);
    const releases = rows.map((r) => ({ r, mine: ts.filter((t) => t.parent === r.key) })).filter((x) => x.mine.length)
      .map(({ r, mine }) => { const x = measure(mine); return { key: r.key, summary: r.summary, product: r.product, project: r.project, tasks: x.tasks, done: x.done, burnedD: x.burnedD, estimateD: x.estimateD, remainingD: x.remainingD, burnPct: x.burnPct }; })
      .sort((a, b) => b.burnedD - a.burnedD || a.key.localeCompare(b.key));
    return { team, tasks: m.tasks, done: m.done, burnedH: m.burnedH, burnedD: m.burnedD, estimateD: m.estimateD, remainingD: m.remainingD, loggedD: m.loggedD, burnPct: m.burnPct, releases };
  }).sort((a, b) => last(a.team) - last(b.team) || b.burnedH - a.burnedH || a.team.localeCompare(b.team));
  // per assignee, the same measures, each split by release
  const byPerson = new Map<string, BurnTask[]>();
  for (const t of all) { const k = t.person || NO_ASSIGNEE; byPerson.set(k, [...(byPerson.get(k) ?? []), t]); }
  const assignees: AssigneeBurn[] = [...byPerson.entries()].map(([name, ts]) => {
    const m = measure(ts);
    // a person's team: the one most of their tasks counted for
    const tc = new Map<string, number>(); for (const t of ts) { const k = t.team || NO_ASSIGNEE; tc.set(k, (tc.get(k) ?? 0) + 1); }
    const team = [...tc.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? NO_ASSIGNEE;
    const releases = rows.map((r) => ({ r, mine: ts.filter((t) => t.parent === r.key) })).filter((x) => x.mine.length)
      .map(({ r, mine }) => { const x = measure(mine); return { key: r.key, summary: r.summary, product: r.product, project: r.project, tasks: x.tasks, done: x.done, burnedD: x.burnedD, estimateD: x.estimateD, remainingD: x.remainingD, loggedD: x.loggedD, burnPct: x.burnPct }; })
      .sort((a, b) => b.burnedD - a.burnedD || a.key.localeCompare(b.key));
    return { name, team, tasks: m.tasks, done: m.done, burnedD: m.burnedD, estimateD: m.estimateD, remainingD: m.remainingD, loggedD: m.loggedD, burnPct: m.burnPct, releases };
  }).sort((a, b) => Number(a.name === NO_ASSIGNEE) - Number(b.name === NO_ASSIGNEE) || b.burnedD - a.burnedD || a.name.localeCompare(b.name));
  return { quarter, rows, total: { releases: rows.length, ...measure(all) }, products, teams, assignees, incomplete };
}

/** decision 5: fix-version tickets outside the epic, by state */
export function outsideCounts(ts: OutsideTicket[]): Counts { return count(ts); }

// ── quarter bugs: customer-reported, Snyk and internal, per product line and component ──

/** "Zendesk Ticket Count" on this site: how many support tickets are linked to the issue */
export const ZENDESK_COUNT_FIELD = 'customfield_10108';
/** Jira Software's Sprint field (every sprint the issue has been in) */
export const SPRINT_FIELD = 'customfield_10020';
/** the label the Snyk integration puts on the bugs it files */
export const SNYK_LABEL = 'snyk_reported';
export const NO_COMPONENT = 'No component';
export const BUG_LIMIT = 2000;

export type BugKind = 'customer' | 'snyk' | 'internal';
export interface BugSprint { id: string; name: string; start: string | null; state: string }
export interface QuarterBug {
  key: string; cat: Cat; components: { id: string | null; name: string }[]; labels: string[]; zendesk: number;
  /** YYYY-MM-DD */
  created?: string | null;
  /** the latest sprint it was in (a bug carried over sits in several); null when never sprinted */
  sprint?: BugSprint | null;
}
/** one bug of the quarter, for the widgets that filter and group them client-side (by sprint, product, component) */
export interface BugRow { key: string; product: string; project: string; kind: BugKind; cat: Cat; components: string[]; sprint: BugSprint | null; zendesk: number; created: string | null }

/** Snyk-filed bugs are their own group; otherwise a linked Zendesk ticket makes it customer-reported; the rest are internal.
 *  (Snyk is checked first so the groups never overlap; on Q4 2026 no Snyk bug had a Zendesk ticket anyway.) */
export function bugKind(b: Pick<QuarterBug, 'labels' | 'zendesk'>): BugKind {
  if (b.labels.includes(SNYK_LABEL)) return 'snyk';
  return b.zendesk > 0 ? 'customer' : 'internal';
}

/** bugs created in the quarter that `today` falls in */
export function quarterBugJql(project: string, today: string): string {
  if (!RELEASE_PRODUCTS.some((p) => p.project === project)) throw new Error(`${project} is not a release product's project.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('today must be YYYY-MM-DD.');
  const { from, to } = quarterOf(today);
  return `project = ${project} AND issuetype = Bug AND created >= "${from}" AND created <= "${to} 23:59" ORDER BY key ASC`;
}

/** the same split as bugKind and the open count, as JQL clauses, so every count opens its bugs in Jira
 *  (verified on Q4 2026, LP/COM/COS: customer 53 + Snyk 79 + internal 69 = all 201 bugs) */
const NOT_SNYK = `(labels is EMPTY OR labels != ${SNYK_LABEL})`;
const ZD = `cf[${ZENDESK_COUNT_FIELD.replace('customfield_', '')}]`;
export const BUG_JQL = {
  customer: `${NOT_SNYK} AND ${ZD} > 0`,
  snyk: `labels = ${SNYK_LABEL}`,
  internal: `${NOT_SNYK} AND (${ZD} is EMPTY OR ${ZD} = 0)`,
  open: 'statusCategory != Done',
} as const;
const componentJql = (id: string | null) => (id && /^\d{1,12}$/.test(id) ? `component = ${id}` : 'component is EMPTY');

export interface BugCount { total: number; customer: number; snyk: number; internal: number; open: number; customerOpen: number }
export interface BugLine extends BugCount {
  product: string; project: string;
  /** this line's bugs for the quarter, without ORDER BY: add a BUG_JQL clause for a count's link */
  jql: string;
  /** a bug in two components counts under both, so these can add up to more than the line's total */
  components: (BugCount & { name: string; jql: string })[];
  error: string | null; incomplete: boolean;
}
export interface QuarterBugs { quarter: { from: string; to: string }; lines: BugLine[]; total: BugCount; filters: typeof BUG_JQL; rows: BugRow[] }

const zero = (): BugCount => ({ total: 0, customer: 0, snyk: 0, internal: 0, open: 0, customerOpen: 0 });
function add(c: BugCount, kind: BugKind, open: boolean) {
  c.total++; c[kind]++;
  if (open) { c.open++; if (kind === 'customer') c.customerOpen++; }
}

/** one line per product (in RELEASE_PRODUCTS order); components by most bugs, "No component" last */
export function quarterBugs(lines: { product: string; project: string; bugs: QuarterBug[]; error?: string | null; incomplete?: boolean }[], quarter: { from: string; to: string }): QuarterBugs {
  const total = zero(), rows: BugRow[] = [];
  const out = lines.map((l) => {
    const line = zero(), comps = new Map<string, BugCount & { id: string | null }>();
    for (const b of l.bugs) {
      const kind = bugKind(b), open = b.cat !== 'done';
      add(line, kind, open); add(total, kind, open);
      rows.push({ key: b.key, product: l.product, project: l.project, kind, cat: b.cat, components: [...new Set(b.components.map((c) => c.name))], sprint: b.sprint ?? null, zendesk: b.zendesk, created: b.created ?? null });
      const mine = b.components.length ? b.components : [{ id: null, name: NO_COMPONENT }];
      for (const c of new Map(mine.map((c) => [c.name, c])).values()) {
        if (!comps.has(c.name)) comps.set(c.name, { ...zero(), id: c.id });
        add(comps.get(c.name)!, kind, open);
      }
    }
    const base = quarterBugJql(l.project, quarter.from).replace(/ ORDER BY .*$/, '');
    const components = [...comps.entries()].map(([name, { id, ...c }]) => ({ name, ...c, jql: `${base} AND ${componentJql(id)}` }))
      .sort((a, b) => (a.name === NO_COMPONENT ? 1 : 0) - (b.name === NO_COMPONENT ? 1 : 0) || b.total - a.total || a.name.localeCompare(b.name));
    return { product: l.product, project: l.project, jql: base, ...line, components, error: l.error ?? null, incomplete: !!l.incomplete };
  });
  return { quarter, lines: out, total, filters: BUG_JQL, rows };
}
