// Thin typed wrapper over tiny.api.call. Every read goes to the backend's
// SQLite cache; only setup / syncNow / sendDigest touch the network.
import type {
  CalendarData, CapacityPeriod, Dashboard, LongLeaveCoverage, LongLeaveYear, YearSummary, Filters, LeaveRecord, Lookups, OverlapDay, SavedView, Sort, Status, Summary, UiFilters,
} from './types.ts';
import type { HeatCell, HeatQuery, HeatRow, HeatView, IssueRow, ProjectStatus as BugProjectStatus, Registry } from '../backend/domain/bugHeatmap.ts';
import type { CopyTable, Layout, Level, Ratings, RosterPerson, TalentEmployee, WeightTable, Weights } from '../backend/domain/talent.ts';

const call = <T>(method: string, params?: unknown): Promise<T> => tiny.api.call(method, params);

/** UI filter state -> the backend's Filters */
export function toFilters(f: UiFilters): Filters {
  const d = f.duration;
  return {
    from: f.from, to: f.to, statuses: f.statuses, types: f.types, people: f.people, teams: f.teams,
    locations: f.locations,
    minDays: d === 'full' ? 1 : d === 'week' ? 5 : null,
    maxDays: d === 'half' ? 0.5 : null,
    requestedFrom: f.requestedFrom || null, requestedTo: f.requestedTo || null,
    overlapOnly: f.overlapOnly, overlapMinPeople: f.overlapOnly ? f.overlapMinPeople : null,
    sprint: f.preset.startsWith('sprint:') ? f.preset.slice(7) : null,
  };
}

export type { HeatCell, HeatQuery, HeatRow, HeatView, IssueRow, Registry, BugProjectStatus };
import type { ProjectOt, ProjectOtData, ProjectOtQuery } from '../backend/domain/overtime.ts';
export type { ProjectOt, ProjectOtData, ProjectOtQuery };
export interface BugHeatmapData { jiraSite: string | null; syncing: boolean; projects: BugProjectStatus[]; registry: Registry; view: HeatView }
export interface BugReconcile { project: string; year: number; jql: string; jira: number; local: number; incomplete: boolean; missing: string[]; extra: string[]; missingCount: number; extraCount: number }

export const api = {
  getBugHeatmap: (q: HeatQuery) => call<BugHeatmapData>('getBugHeatmap', q),
  getBugRegistry: () => call<{ text: string; registry: Registry }>('getBugRegistry'),
  saveBugRegistry: (text: string) => call<{ registry: Registry }>('saveBugRegistry', { text }),
  discoverBugProjects: () => call<{ at: string; projects: { key: string; name: string }[]; error: string | null; statuses: BugProjectStatus[] }>('discoverBugProjects'),
  syncBugHeatmap: (projects?: string[], full = false) => call<{ ok: boolean }>('syncBugHeatmap', { projects, full }),
  reconcileBugHeatmap: (project: string, year: number) => call<BugReconcile>('reconcileBugHeatmap', { project, year }),
  exportBugHeatmap: (query: HeatQuery, format: 'csv' | 'xlsx', path: string) => call<{ path: string; rows: number }>('exportBugHeatmap', { query, format, path }),
  setup: (companyDomain: string, apiKey: string, teamName?: string, color?: string) => call<{ ok: boolean; myEmployeeId: string }>('setup', { companyDomain, apiKey, teamName, color }),
  setupDemo: (teamName?: string, color?: string) => call<Status>('setupDemo', { teamName, color }),
  setTeamColor: (id: string, color: string) => call<Status>('setTeamColor', { id, color }),
  switchTeam: (id: string) => call<Status>('switchTeam', { id }),
  addTeam: (t: { name: string; companyDomain?: string; apiKey?: string; demo?: boolean; color?: string }) => call<Status>('addTeam', t),
  renameTeam: (name: string, id?: string) => call<Status>('renameTeam', { name, id }),
  selectTeams: (ids: string[]) => call<Status>('selectTeams', { ids }),
  removeTeam: (id?: string) => call<Status>('removeTeam', { id }),
  getStatus: () => call<Status>('getStatus'),
  syncNow: () => call<Status>('syncNow'),
  getSyncLog: () => call<{ at: string; ok: number; records: number; error: string | null; durationMs: number }[]>('getSyncLog'),
  getLeave: (f: UiFilters, sort?: Sort) => call<LeaveRecord[]>('getLeave', { filters: toFilters(f), sort }),
  getDrafts: (f: UiFilters, sort?: Sort) => call<LeaveRecord[]>('getDrafts', { filters: toFilters(f), sort }),
  getCalendar: (f: UiFilters) => call<CalendarData>('getCalendar', { filters: toFilters(f) }),
  getCapacity: (f: UiFilters, sprintId?: string | null, byMonth = false) => call<CapacityPeriod[]>('getCapacity', { filters: toFilters(f), sprintId, byMonth }),
  getOverlaps: (f: UiFilters, threshold?: number) => call<OverlapDay[]>('getOverlaps', { filters: toFilters(f), threshold }),
  getDashboard: (f: UiFilters, mine = false) => call<Dashboard>('getDashboard', { filters: toFilters(f), mine }),
  getYearSummary: (f: UiFilters, year: number, mine = false) => call<YearSummary>('getYearSummary', { filters: toFilters(f), year, mine }),
  getLongLeave: (f: UiFilters, year: number) => call<LongLeaveYear>('getLongLeave', { filters: toFilters(f), year }),
  getLongLeaveCoverage: (f: UiFilters) => call<LongLeaveCoverage>('getLongLeaveCoverage', { filters: toFilters(f) }),
  approveRequest: (id: string) => call<{ ok: boolean }>('approveRequest', { id }),
  checkLongLeavePolicy: (id: string) => call<PolicyCheck | null>('checkLongLeavePolicy', { id }),
  getQuarterCapacity: (f: UiFilters, year: number, q: number) => call<QuarterCapacity>('getQuarterCapacity', { filters: toFilters(f), year, q }),
  getSummary: (f: UiFilters) => call<Summary>('getSummary', { filters: toFilters(f) }),
  getLookups: () => call<Lookups>('getLookups'),
  listViews: () => call<SavedView[]>('listViews'),
  saveView: (name: string, filters: UiFilters) => call<SavedView[]>('saveView', { name, filters }),
  deleteView: (name: string) => call<SavedView[]>('deleteView', { name }),
  exportCsv: (f: UiFilters, sort: Sort, path: string) => call<{ path: string; rows: number }>('exportCsv', { filters: toFilters(f), sort, path }),
  exportXlsx: (f: UiFilters, sort: Sort, path: string) => call<{ path: string; rows: number }>('exportXlsx', { filters: toFilters(f), sort, path }),
  getSettings: () => call<Settings>('getSettings'),
  saveSettings: (patch: Partial<Settings> & { slackWebhook?: string }) => call<Settings>('saveSettings', patch),
  getDigest: () => call<{ title: string; text: string }>('getDigest'),
  sendDigest: () => call<{ ok: boolean }>('sendDigest'),
  resourcesOpen: () => call<boolean>('resourcesOpen'),
  resourcesClose: () => call<boolean>('resourcesClose'),
  getResourceUsage: () => call<ResourceUsage>('getResourceUsage'),
  signOut: () => call<{ ok: boolean }>('signOut'),
  getProjects: () => call<ProjectsData>('getProjects'),
  getProjectOvertime: (projects: ProjectOtQuery[]) => call<ProjectOtData & { jiraSite: string | null }>('getProjectOvertime', { projects }),
  getAllocation: () => call<AllocationData>('getAllocation'),
  saveProject: (p: ProjectInput) => call<{ id: string; warning: string | null }>('saveProject', p),
  deleteProject: (id: string) => call<{ ok: boolean }>('deleteProject', { id }),
  refreshProjects: (id?: string) => call<{ refreshed: number; errors: string[] }>('refreshProjects', { id }),
  getForecastReport: (id: string, compareWith: string | null) => call<ForecastReport>('getForecastReport', { id, compareWith }),
  /** committed at the sprint start vs added mid-sprint (from where) vs removed — reads Jira's sprint history */
  getSprintScope: (id: string, sprint: string | null) => call<SprintScopeData>('getSprintScope', { id, sprint }),
  importRun: (id: string, text: string) => call<{ date: string; tickets: number }>('importRun', { id, text }),
  deleteRun: (id: string, date: string) => call<{ ok: boolean }>('deleteRun', { id, date }),
  linkPerson: (accountId: string, employeeId: string) => call<{ ok: boolean }>('linkPerson', { accountId, employeeId }),
  /** a team member's Jira account by hand (id, profile link or JQL); re-pulls the team's sprint tickets */
  linkJiraAccount: (employeeId: string, account: string) => call<{ ok: boolean; accountId: string; tickets: number; warning: string | null }>('linkJiraAccount', { employeeId, account }),
  reportUiError: (view: string, message: string, stack: string) => call<{ ok: boolean }>('reportUiError', { view, message, stack }),
  getReleaseSchedule: () => call<{ jiraSite: string | null; products: RelProduct[]; page: { id: string; title: string; html: string; version: number | null; url: string } | null; fetchedAt: string }>('getReleaseSchedule'),
  getReleaseEpics: (product: string) => call<{ products: RelProduct[]; product: string; jiraSite: string | null; epics: RelEpic[] }>('getReleaseEpics', { product }),
  getRelease: (epic: string) => call<ReleaseData>('getRelease', { epic }),
  getReleaseBugs: () => call<{ jiraSite: string | null; fetchedAt: string; bugs: RelBugs | null }>('getReleaseBugs', {}),
  getReleaseBurn: () => call<{ jiraSite: string | null; fetchedAt: string; burn: RelBurn | null }>('getReleaseBurn', {}),
  setReleasePlanningDate: (epic: string, date: string | null) => call<{ ok: boolean }>('setReleasePlanningDate', { epic, date }),
  getJiraStatus: () => call<JiraStatus>('getJiraStatus'),
  setJira: (site: string, email: string, token: string) => call<JiraStatus>('setJira', { site, email, token }),
  clearJira: () => call<JiraStatus>('clearJira'),
  // talent grid
  getTalent: () => call<TalentState>('getTalent'),
  saveTalentEmployee: (e: TalentInput) => call<TalentEmployee>('saveTalentEmployee', e),
  deleteTalentEmployee: (id: string) => call<{ ok: boolean }>('deleteTalentEmployee', { id }),
  moveTalentEmployee: (id: string, rev: number, layout: Layout, box: string) =>
    call<{ employee: TalentEmployee; previous: Ratings; from: string; to: string }>('moveTalentEmployee', { id, rev, layout, box }),
  undoTalentMove: (id: string, rev: number, previous: Ratings, layout: Layout) => call<TalentEmployee>('undoTalentMove', { id, rev, previous, layout }),
  setTalentWeights: (level: Level, weights: Weights) => call<{ changed: number }>('setTalentWeights', { level, weights }),
  setTalentLayout: (layout: Layout) => call<{ layout: Layout }>('setTalentLayout', { layout }),
  exportTalentCsv: (path: string) => call<{ path: string }>('exportTalentCsv', { path }),
  exportTalentBackup: (path: string) => call<{ path: string }>('exportTalentBackup', { path }),
  importTalentBackup: (path: string, mode: 'merge' | 'replace') => call<{ imported: number; skipped: number }>('importTalentBackup', { path, mode }),
};

// ---- talent grid (types from backend/domain/talent.ts) ----
export interface TalentState { employees: TalentEmployee[]; weights: WeightTable; layout: Layout; copy: CopyTable; roster: RosterPerson[] }
export interface TalentInput { id?: string; bambooId?: string; rev?: number; name: string; role: string; level: Level; ratings: Partial<Ratings>; notes: string }

export interface CapTotals {
  working: number; plannedOut: number; draftOut: number; wfh: number; available: number; ifDrafts: number; headcount: number;
  /** long-leave policy: days held back for open slots (approved-only view / if every draft is approved) */
  reserve?: number; reserveIfDrafts?: number;
}
export interface TeamPolicy { slots: number; used: number; pending: number; open: number; over: boolean; overIfDrafts: boolean }
export interface LongLeavePolicy { enabled: boolean; peoplePerSlot: number; slotDays: number; teamSlots: Record<string, number> }
export interface PolicyCheck { team: string; quarter: string; slots: number; used: number; after: number; over: boolean; runDays: number; runStart: string; runEnd: string }
export interface QuarterCapacity {
  year: number; q: number; from: string; to: string; today: string;
  /** null = policy off; applied false = a people / location filter is on, so nothing is held back */
  policy: { slotDays: number; peoplePerSlot: number; applied: boolean } | null;
  total: CapTotals;
  months: (CapTotals & { month: string; from: string; to: string })[];
  teams: (CapTotals & { team: string; policy: TeamPolicy | null; months: (CapTotals & { month: string; from: string; to: string })[] })[];
}

export interface Settings {
  defaultThreshold: number;
  thresholds: Record<string, number>;
  linkTemplate: string;
  hoursPerDay: number;
  squads: string[];
  squadMap: Record<string, string>;
  people: { id: string; name: string; team: string | null; autoTeam: string | null }[];
  digest: { enabled: boolean; weekday: number; hour: number; lastSent: string | null };
  longLeavePolicy: LongLeavePolicy;
  teamHeadcount: Record<string, number>;
  hasSlackWebhook: boolean;
}

export type BandName = 'green' | 'amber' | 'red';
export type Finish = string | null | 'never';
export interface WorkTotals { original: number; current: number; done: number; remaining: number; tickets: number; open: number; unestimated: number }
export interface PTicket {
  key: string; summary: string; status: string; done: boolean; epicKey: string;
  assigneeId: string | null; assigneeName: string | null;
  originalDays: number | null; remainingDays: number | null;
  sprint: { name: string; state: 'active' | 'future' | 'closed'; startDate: string | null; endDate: string | null } | null;
  rank: number; finish: Finish;
  /** every sprint the ticket has been in (absent on older snapshots) */
  sprints?: { name: string; state: 'active' | 'future' | 'closed'; startDate: string | null; endDate: string | null }[];
  /** Jira issue type (Story, Task, Bug, Sub-task…); absent until the next refresh */
  type?: string; subtask?: boolean;
}
export interface PPerson {
  id: string; name: string; accountId: string | null; matched: 'manual' | 'email' | 'name' | 'none';
  working: number; leave: number; available: number; burned: number;
  workingAhead: number; leaveAhead: number; availableAhead: number; leaveDatesAhead: LeaveDate[];
  remaining: number; done: number; openTickets: number; active: boolean;
  utilisation: number | null; band: BandName; finish: Finish; lateDays: number | null;
}
export interface PEpic {
  key: string; summary: string; status: string; done: boolean; dueDate: string;
  estimateDays?: number | null; // set on the epic itself in Jira
  quarters?: string[];          // quarter labels, e.g. ["Q3-2026", "Q4-2026"]
  /** closed epic: its tickets left open in Jira, closed out with it (not remaining, not delivered) */
  closedOut?: { tickets: number; days: number; keys: string[]; subtasks: number; parents: string[] } | null;
  totals: WorkTotals; finish: Finish; lateDays: number | null; health: BandName;
}
export interface LeaveDate { day: string; out: number }
/** the measurement baseline: the project issue's original estimate (else its epics' own estimates) vs the tickets' estimate now */
export interface Baseline {
  days: number | null; source: 'project' | 'epics' | null; epicSum: number | null;
  tickets: number; growth: number | null; growthPct: number | null;
  fetched: boolean; // false: the Jira snapshot predates reading estimates — refresh
}
export interface PSprint {
  name: string; startDate: string; endDate: string; state: 'past' | 'active' | 'future';
  working: number; leave: number; available: number;
  elapsed: number; elapsedPct: number; burnedPct: number; pace: 'ahead' | 'on-pace' | 'behind' | null;
  committed: number; done: number; remaining: number; tickets: number; open: number;
  forecast: number; forecastOthers: number; assignedPeople: number;
  /** what the people with work in it can schedule (≤ 8 d each, after leave): the whole sprint, and from today */
  scheduleFull: number; scheduleLeft: number;
  byStatus: { status: string; done: boolean; tickets: number; estimate: number; donePart: number; remaining: number }[];
  utilisation: number | null; band: BandName; forecastUtilisation: number | null; afterDeadline: boolean; beforeStart: boolean;
  people: { id: string; working: number; leave: number; available: number; elapsed: number; committed: number; remaining: number; done: number; burnedPct: number; forecast: number; assigned: boolean; leaveDates: LeaveDate[]; utilisation: number | null; band: BandName }[];
}
export interface ReportEpicRow { key: string; label: string; est: number; done: number; review: number; rem: number; unest: number }
export interface ForecastReport {
  epics: ReportEpicRow[]; total: ReportEpicRow;
  sprints: { name: string; label: string; days: number; capacity: number; loaded: number; needed: number; utilisation: number | null }[];
  notInSprint: number; engineers: number; totalCapacity: number; totalRemaining: number; totalUtilisation: number | null;
  changes: null | { rows: { label: string; count: number; keys: string; effect: number; standard: boolean }[]; prevTotal: number; prevDate: string };
  warnings: string[]; snapshot: unknown; markdown: string; compareWith: string | null;
  loadByPerson: Record<string, { sprints: number[]; none: number }>;
  engineerRows: { id: string; name: string; leaveKnown: boolean; sprints: { working: number; leave: number; available: number; actual: number; leaveDates: LeaveDate[] }[] }[];
  /** actual available capacity per sprint (Σ engineers' available, each capped at schedulableCap a sprint) */
  actualBySprint: number[]; schedulableCap: number;
  /** rows of the epics left out of the project (unticked) — shown, never totalled */
  excludedRows?: ReportEpicRow[];
}
export interface ProjectHealth {
  id: string; key: string; name: string; startDate: string; deadline: string;
  /** the name typed in Edit ('' = shown name is the idea's Jira title) — what a save must send back */
  ownName: string;
  /** what the project pulls (set in Edit), and how the last pull read it */
  track: ProjectTrack; tracked: 'idea' | 'epic' | null; issueType: string | null;
  ideaStatus: string | null; fetchedAt: string | null; error: string | null; today: string;
  runs: { date: string; rt: number | null; tickets: number }[];
  linkedEpics: LinkedEpic[];
  report: ForecastReport | null;
  health: null | {
    totals: WorkTotals; scopeGrowth: number;
    baseline: Baseline;
    /** tickets' estimate by the epics' quarter labels; empty when no epic has one */
    quarters: { quarter: string | null; epics: string[]; tickets: number; estimate: number; done: number; remaining: number }[];
    working: number; leave: number; available: number; burned: number; availableAhead: number; leaveAhead: number;
    capacityUsedPct: number; workDonePct: number; carriedIn: number; windowDonePct: number; firstWorkDate: string | null;
    workDone: number; workTaken: number; deliveredToday: number; team: number; progressFrom: string; delivered: number; estimate: number;
    utilisation: number | null; band: BandName;
    pace: { rate: number; capacityNeeded: number } | null;
    finish: Finish; lateDays: number | null; pooledFinish: Finish; status: BandName;
    people: PPerson[];
    unassigned: { remaining: number; tickets: number };
    epics: PEpic[];
    tickets: PTicket[];
    sprints: {
      sprints: PSprint[];
      backlog: { remaining: number; tickets: number };
      unmapped: { remaining: number; tickets: number; names: string[] };
    };
  };
}
export interface AllocItem { epicKey: string; jira: number; done: number; remaining: number; tickets: number; open: number }
export interface AllocCell {
  working: number; leave: number; available: number; leaveDates: LeaveDate[];
  jira: number; done: number; remaining: number; tickets: number; open: number;
  load: number | null; band: BandName; availableAhead: number | null; loadAhead: number | null;
  items: AllocItem[];
}
/** a sprint ticket outside the tracked projects; sprint = calendar sprint name */
export interface SprintWorkTicket { key: string; summary: string; status: string; done: boolean; type: string | null; epicKey: string; personId: string | null; sprint: string | null; days: number; remaining: number }
export interface AllocationData {
  jiraSite: string | null; today: string;
  projects: { id: string; name: string; deadline: string }[];
  missing: string[];
  sprints: { name: string; startDate: string; endDate: string; state: 'past' | 'active' | 'future' }[];
  people: {
    id: string; name: string; team: string; leaveKnown: boolean; cells: AllocCell[];
    backlog: { remaining: number; tickets: number; items: AllocItem[] };
    epics: string[]; projects: string[];
  }[];
  epics: { key: string; summary: string; status: string; done: boolean; projects: { id: string; name: string }[] }[];
  unassigned: { jira: number; remaining: number; tickets: number }[];
  /** the team's open/upcoming sprint tickets outside every tracked project (null: never pulled) */
  sprintWork?: { fetchedAt: string; error: string | null; unmatched: number; missing: string[]; tickets: SprintWorkTicket[] } | null;
  unassignedBacklog: { remaining: number; tickets: number };
}
export interface ProjectsData { jiraSite: string | null; projects: ProjectHealth[]; people: { id: string; name: string }[] }
export interface LinkedEpic { key: string; summary: string; status: string; excluded: boolean; done?: boolean; estimateDays?: number | null; quarters?: string[] }
export type ProjectTrack = 'auto' | 'idea' | 'epic';
export interface ProjectInput {
  id?: string; key: string; name: string; startDate: string; deadline: string;
  track?: ProjectTrack;
  excludedEpics?: string[];
  /** editor only: the idea's linked epics to choose from */
  linkedEpics?: LinkedEpic[];
  /** editor only: how the last pull read the key */
  tracked?: 'idea' | 'epic' | null; issueType?: string | null;
}

// ---- release readiness (mirrors backend/domain/release.ts) ----
export type RelCat = 'todo' | 'scheduled' | 'inprogress' | 'done';
export interface RelBugCount { total: number; customer: number; snyk: number; internal: number; open: number; customerOpen: number }
export interface RelBugLine extends RelBugCount { product: string; project: string; jql: string; components: (RelBugCount & { name: string; jql: string })[]; error: string | null; incomplete: boolean }
export interface RelBugSprint { id: string; name: string; start: string | null; state: string }
export interface RelCustomerBug { key: string; product: string; project: string; kind?: 'customer' | 'snyk' | 'internal'; cat: 'todo' | 'scheduled' | 'inprogress' | 'done'; components: string[]; sprint: RelBugSprint | null; zendesk: number; created: string | null }
export interface RelBugs { quarter: { from: string; to: string }; lines: RelBugLine[]; total: RelBugCount; filters: { customer: string; snyk: string; internal: string; open: string }; rows: RelCustomerBug[] }
export interface RelBurnMeasure { tasks: number; done: number; estimateH: number; loggedH: number; remainingH: number; burnedH: number; estimateD: number; loggedD: number; remainingD: number; burnedD: number; burnPct: number | null }
export interface RelBurnRow extends RelBurnMeasure { key: string; summary: string; status: string; cat: RelCat; product: string; project: string; created: string | null; dueDate: string | null }
export interface RelBurn {
  quarter: { from: string; to: string };
  rows: RelBurnRow[];
  total: RelBurnMeasure & { releases: number };
  products: { product: string; project: string; releases: number; burnedH: number; burnedD: number }[];
  /** per team, by each task's assignee; 'No assignee' / 'Outside your teams' are buckets, not teams */
  teams?: RelTeamBurn[];
  /** per assignee (display name only), most burned first; "No assignee" last */
  assignees?: RelAssigneeBurn[];
  incomplete: boolean;
}
export interface RelTeamBurnRelease { key: string; summary: string; product: string; project: string; tasks: number; done: number; burnedD: number; estimateD: number; remainingD: number; burnPct: number | null }
export interface RelAssigneeBurn { name: string; team: string; tasks: number; done: number; burnedD: number; estimateD: number; remainingD: number; loggedD: number; burnPct: number | null; releases: (RelTeamBurnRelease & { loggedD: number })[] }
export interface RelTeamBurn { team: string; tasks: number; done: number; burnedH: number; burnedD: number; estimateD: number; remainingD: number; loggedD: number; burnPct: number | null; releases: RelTeamBurnRelease[] }
export interface RelCounts { total: number; done: number; inprogress: number; scheduled: number; todo: number }
/** a product line with a release board: its Jira project holds the release epics */
export interface RelProduct { id: string; name: string; project: string; aliases?: readonly string[]; companions?: readonly { project: string; name: string }[] }
export interface RelEpic { key: string; summary: string; status: string; cat: RelCat; created: string | null; dueDate: string | null }
export interface RelFixVersion { id: string; name: string; releaseDate: string | null; released: boolean }
export interface RelTask {
  key: string; summary: string; status: string; cat: RelCat; type: string;
  assigneeId: string | null; assigneeName: string | null;
  created: string | null; dueDate: string | null; resolved: string | null;
  origSec: number | null; remSec: number | null; spentSec: number | null;
  fixVersions: RelFixVersion[]; artifact: string; builds: number[]; buildDefault: boolean;
  /** capacity burned: logged, or the estimate used up when more (h) */ burnedH: number;
}
export type RelGap = 'noFixVersion' | 'otherFixVersion' | 'noBuildTag' | 'noDueDate' | 'noEstimate' | 'noAssignee';
export interface ReleaseData {
  jiraSite: string; fetchedAt: string; epic: RelEpic; today: string; incomplete: boolean;
  counts: RelCounts; pctDone: number | null;
  hours: { estimate: number; remaining: number; logged: number; withoutEstimate: number };
  burn: { hours: number; days: number; pct: number | null; people: number };
  days: { estimate: number; remaining: number; duration: number; remainingDuration: number; durationBy: string | null; remainingBy: string | null };
  planning: { day: string | null; inferred: string | null; manual: string | null };
  scopeAdded: { tasks: number; hours: number; days: number; rows: { key: string; summary: string; created: string; estimateH: number | null; cat: RelCat }[] };
  builds: { triggered: number | null; rows: { build: number; tasks: number; done: number; artifacts: string[]; keys: string[] }[]; untagged: string[] };
  overdue: { key: string; summary: string; dueDate: string; daysLate: number; assigneeName: string | null; cat: RelCat }[];
  release: { date: string | null; version: RelFixVersion | null; daysTo: number | null };
  artifacts: { artifact: string; counts: RelCounts; state: 'complete' | 'inprogress' | 'notstarted' | 'none'; latestBuild: number | null; keys: string[] }[];
  assignees: (RelCounts & { name: string; accountId: string | null; estimateH: number; remainingH: number; estimateD: number; remainingD: number; loggedH: number; loggedD: number; burnedH: number; burnedD: number })[];
  gaps: Record<RelGap, string[]>;
  tasks: RelTask[];
  outside: { version: string | null; incomplete: boolean; counts: RelCounts; tickets: { key: string; summary: string; status: string; cat: RelCat; type: string; assigneeName: string | null }[] };
  /** release check lists: missing fix version, Security = Yes, customer-reported bugs */
  checks?: import('../backend/domain/release.ts').ReleaseChecks;
  /** customer-reported bugs created recently in the epic's project */
  recentBugs?: import('../backend/domain/release.ts').RecentBugs;
  /** companion projects shipped in this release with no fix versions of their own (IM for SIEM), by status */
  companions?: import('../backend/domain/release.ts').CompanionView[];
}

export interface JiraStatus { configured: boolean; site: string | null; email: string | null }

export interface ResourceUsage {
  processes: { name: string; pid: number; role: string; rssMb: number; cpuPct: number; uptimeS: number }[];
  totals: { rssMb: number; cpuPct: number; count: number } | null;
  attribution: string | null;
  history: { at: number; rssMb: number; cpuPct: number }[];
  dbSizeMb: number;
  records: number;
  leaveDays: number;
  people: number;
  lastSync: { at: string; durationMs: number; records: number } | null;
}

export type { SprintScope, ScopeRow, ScopeGroup, ScopeSource } from '../backend/domain/sprintScope.ts';
import type { SprintScope as _SprintScope } from '../backend/domain/sprintScope.ts';
export type SprintScopeData = _SprintScope & { sprints: string[]; today: string };

// ---- quarter plan --------------------------------------------------------------
export type {
  EstimateChange, FitEpic, FitMember, FitSprint, Flag as PlanFlag, PersonFit, PersonSprint, PlanSettings, PlanSprint, ProjectFit, QuarterView, Risk,
} from '../backend/domain/quarterPlan.ts';
import type { PlanSettings as _PlanSettings, QuarterView as _QuarterView } from '../backend/domain/quarterPlan.ts';
export type QuarterPlanData = _QuarterView & {
  jiraSite: string | null;
  quarters: { id: string; projects: number; planned: boolean }[];
  refreshing: boolean;
  /** the quarter running today, and the one being planned (the default) */
  current: string; next: string;
  roster: { id: string; name: string; team: string }[];
};
export const planApi = {
  get: (quarter?: string) => call<QuarterPlanData>('getQuarterPlan', { quarter }),
  saveSettings: (s: Partial<_PlanSettings>) => call<_PlanSettings>('saveQuarterSettings', s),
  saveProject: (p: { id?: string; quarter?: string; name: string }) => call<{ id: string }>('saveQuarterProject', p),
  deleteProject: (id: string) => call<{ ok: boolean }>('deleteQuarterProject', { id }),
  linkEpic: (projectId: string, key: string) => call<{ ok: boolean; warning: string | null }>('linkQuarterEpic', { projectId, key }),
  unlinkEpic: (projectId: string, key: string) => call<{ ok: boolean }>('unlinkQuarterEpic', { projectId, key }),
  setManual: (key: string, days: number | null) => call<{ ok: boolean }>('setManualEstimate', { key, days }),
  setProjectEstimate: (projectId: string, days: number | null) => call<{ ok: boolean }>('setProjectEstimate', { projectId, days }),
  setMember: (projectId: string, personId: string, pct: number | null) => call<{ ok: boolean }>('setQuarterMember', { projectId, personId, pct }),
  refresh: (quarter?: string) => call<{ errors: string[] }>('refreshQuarterPlan', { quarter }),
  markSeen: (id: string) => call<{ ok: boolean }>('markEstimateChangeSeen', { id }),
};

// ---- WebApplication sprint report ----------------------------------------------
export type {
  Cell as SrCell, DueGroup, DueSummary, DueTicket, MetricRow as SrMetric, ScopeId as SrScope, SprintBurn, SprintHistory, SprintReport, SprintRow,
} from '../backend/domain/sprintReport.ts';
import type { PersonSprintDetail as _PersonSprint, SprintHistory as _SprintHistory, SprintReport as _SprintReport, SprintRow as _SprintRow } from '../backend/domain/sprintReport.ts';
export type { PersonSprintDetail } from '../backend/domain/sprintReport.ts';
export type SprintTeam = 'soc' | 'dp' | 'abrd' | 'fleet' | 'edr' | 'plug';
export interface SprintMappingData { jiraSite: string | null; sprints: _SprintRow[]; pageUrl: string; prompt: string; today: string; error: string | null }
export const sprintApi = {
  mapping: () => call<SprintMappingData>('getSprintMapping'),
  history: (sprint: string, team: SprintTeam = 'soc') => call<_SprintHistory>('getSprintHistory', { sprint, team }),
  report: (sprint: string, team: SprintTeam = 'soc') => call<{ jiraSite: string; fetchedAt: string; report: _SprintReport }>('getSprintReport', { sprint, team }),
  /** the person lookup: Jira users by name, then one person's sprint details (any team, any project) */
  findPeople: (query: string) => call<{ accountId: string; name: string }[]>('findSprintPeople', { query }),
  person: (accountId: string, name: string) => call<{ jiraSite: string; person: _PersonSprint }>('getPersonSprint', { accountId, name }),
};
