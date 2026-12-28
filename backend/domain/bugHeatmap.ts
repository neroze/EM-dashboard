// Bug heatmap (Releases → Bugs). Pure: the project registry (what counts as a
// customer-reported, internal or security bug, how versions group, per project),
// the JQL behind every number, and the aggregation over normalized issues.
//
// The board never asks Jira per click: backend/bugHeatmap.ts syncs each
// enabled project's matching issues into SQLite (bq_* tables), keeps them in
// memory, and every heatmap level is computed here from those rows. Every
// count is DISTINCT issues and carries the JQL that returns exactly those
// issues in Jira, so any number can be checked against Jira.
//
// Nothing project-specific is hard-coded below: adding a project, changing its
// customer criteria or its version convention is an edit to the registry
// (<data>/bug-heatmap.json, editable on the board).

// ── registry ────────────────────────────────────────────────────────────────

export type Operator = '>' | '>=' | '<' | '<=' | '=' | '!=' | 'in' | 'not in' | 'is empty' | 'is not empty';
export const OPERATORS: readonly Operator[] = ['>', '>=', '<', '<=', '=', '!=', 'in', 'not in', 'is empty', 'is not empty'];
/** one condition a bug of a type meets; several are ANDed. `orEmpty`: an issue with no value matches too
 *  ("Zendesk Ticket Count <= 0" alone would skip every bug where the count was never filled in) */
export interface Criterion { field: string; operator: Operator; value?: string | number | (string | number)[]; orEmpty?: boolean }

/** the bug types the board counts. Customer, internal and security leave out the excluded labels (Snyk files
 *  bugs with no Zendesk ticket); snyk is the other half of security: the same security criteria, and one of
 *  the excluded labels (snyk_reported). Security + snyk = every Security = Yes bug, never one twice. A bug can
 *  be of two types (a customer-reported security bug); counts are distinct bugs, so it counts once. */
export type BugKind = 'customer' | 'internal' | 'security' | 'snyk';
export const BUG_KINDS: readonly BugKind[] = ['customer', 'internal', 'security', 'snyk'];
export const KIND_LABEL: Record<BugKind, string> = { customer: 'Customer reported', internal: 'Internal', security: 'Security', snyk: 'Security (Snyk)' };
/** the registry criteria each type is built from (snyk shares security's) */
const KIND_FIELD: Record<BugKind, 'customerReported' | 'internal' | 'security'> = { customer: 'customerReported', internal: 'internal', security: 'security', snyk: 'security' };
/** the excluded labels: left out of these types, required by snyk */
const LABEL_EXCLUDED: Record<BugKind, boolean> = { customer: true, internal: true, security: true, snyk: false };

/** exact = the Jira version name; major_minor = "7.11" of "7.11.2.0"; major = "7";
 *  regex = the pattern's first capture group (or whole match). A name the strategy cannot read stays as it is. */
export type VersionStrategy = 'exact' | 'major_minor' | 'major' | 'regex';
export const VERSION_STRATEGIES: readonly VersionStrategy[] = ['exact', 'major_minor', 'major', 'regex'];
export type DateField = 'created' | 'resolved' | 'updated';

export interface ProjectConfig {
  key: string;
  /** what the board calls it (default: the key) */
  name: string;
  enabled: boolean;
  issueTypes: string[];
  customerReported: Criterion[];
  /** an internal bug: no Zendesk ticket */
  internal: Criterion[];
  /** a security bug: Security = Yes */
  security: Criterion[];
  versionGrouping: { strategy: VersionStrategy; pattern?: string };
  /** Jira components, optionally renamed / merged (map: Jira name → board name) */
  componentGrouping: { strategy: 'jira_components'; map: Record<string, string> };
  /** customer / internal bugs with any of these labels are not counted; versions / components matching these patterns get no row */
  exclude: { labels: string[]; versions: string[]; components: string[] };
  /** optional custom field holding severity (filterable when set) */
  severityField: string | null;
  dateField: DateField;
}

export interface RegistryDefaults {
  issueTypes: string[];
  customerReported: Criterion[];
  internal: Criterion[];
  security: Criterion[];
  versionGrouping: VersionStrategy;
  dateField: DateField;
  /** only calendar quarters for now (Q1 = Jan–Mar) */
  quarterType: 'calendar';
  excludeLabels: string[];
  /** how many calendar years (this one included) the sync keeps */
  historyYears: number;
  /** scheduled incremental refresh while the app is open; 0 = manual only */
  refreshMinutes: number;
}

export interface Registry { projects: ProjectConfig[]; defaults: RegistryDefaults }

/** as stored: project entries may leave out anything the defaults cover */
export type RawProject = Partial<Omit<ProjectConfig, 'versionGrouping' | 'componentGrouping' | 'exclude' | 'customerReported' | 'internal' | 'security'>> & {
  key: string;
  customerReported?: Criterion | Criterion[];
  internal?: Criterion | Criterion[];
  security?: Criterion | Criterion[];
  versionGrouping?: VersionStrategy | { strategy: VersionStrategy; pattern?: string };
  componentGrouping?: { strategy?: 'jira_components'; map?: Record<string, string> };
  exclude?: Partial<ProjectConfig['exclude']>;
};

export const ZENDESK_CRITERION: Criterion = { field: 'Zendesk Ticket Count', operator: '>', value: 0 };
export const INTERNAL_CRITERION: Criterion = { field: 'Zendesk Ticket Count', operator: '<=', value: 0, orEmpty: true };
/** "Security" is a Yes/No custom field (checked 2026-12-25: LP has 565 bugs with Security = Yes) */
export const SECURITY_CRITERION: Criterion = { field: 'Security', operator: '=', value: 'Yes' };

/** what a fresh install starts with (keys checked against Jira on 2026-12-09:
 *  there is no SOAR project — LP-SOAR is LPS) */
export const DEFAULT_REGISTRY = {
  projects: [
    // "Severity" is a global Jira field (checked 2026-12-14); projects that don't fill it just sync no severity
    { key: 'LP', name: 'Logpoint', enabled: true, versionGrouping: { strategy: 'major_minor' }, severityField: 'Severity' },
    { key: 'LPSM', name: 'LPSM', enabled: true, severityField: 'Severity' },
    { key: 'COS', name: 'COS', enabled: true, severityField: 'Severity' },
    { key: 'COM', name: 'COM', enabled: true, severityField: 'Severity' },
    { key: 'EDR', name: 'EDR', enabled: true, severityField: 'Severity' },
    { key: 'LPS', name: 'SOAR', enabled: true, severityField: 'Severity' },
  ] as RawProject[],
  defaults: {
    issueTypes: ['Bug'],
    customerReported: [ZENDESK_CRITERION],
    internal: [INTERNAL_CRITERION],
    security: [SECURITY_CRITERION],
    versionGrouping: 'exact',
    dateField: 'created',
    quarterType: 'calendar',
    // Snyk files bugs too, and links no Zendesk ticket; kept out of customer and internal (not security)
    excludeLabels: ['snyk_reported'],
    historyYears: 3,
    refreshMinutes: 60,
  } as RegistryDefaults,
};

export const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,19}$/;
const strs = (v: unknown, max = 50): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, max);

function cleanCriteria(v: unknown, path: string, errors: string[]): Criterion[] | null {
  if (v === undefined) return null;
  const list = Array.isArray(v) ? v : [v];
  const out: Criterion[] = [];
  for (const c of list) {
    const field = String(c?.field ?? '').trim();
    const operator = String(c?.operator ?? '').trim().toLowerCase() as Operator;
    if (!field) { errors.push(`${path}: a criterion needs a field`); continue; }
    if (!OPERATORS.includes(operator)) { errors.push(`${path}: operator "${c?.operator}" is not one of ${OPERATORS.join(', ')}`); continue; }
    const needsValue = operator !== 'is empty' && operator !== 'is not empty';
    const value = c?.value;
    if (needsValue && (value === undefined || value === null || value === '')) { errors.push(`${path}: "${field} ${operator}" needs a value`); continue; }
    if ((operator === 'in' || operator === 'not in') && !Array.isArray(value)) { errors.push(`${path}: "${operator}" takes a list of values`); continue; }
    const orEmpty = c?.orEmpty === true && needsValue ? { orEmpty: true } : {};
    out.push(needsValue ? { field, operator, value: Array.isArray(value) ? value.map((x) => (typeof x === 'number' ? x : String(x))) : typeof value === 'number' ? value : String(value), ...orEmpty } : { field, operator });
  }
  return out;
}

function cleanStrategy(v: unknown, path: string, errors: string[]): { strategy: VersionStrategy; pattern?: string } | null {
  if (v === undefined) return null;
  const strategy = (typeof v === 'string' ? v : (v as any)?.strategy) as VersionStrategy;
  if (!VERSION_STRATEGIES.includes(strategy)) { errors.push(`${path}: version strategy "${strategy}" is not one of ${VERSION_STRATEGIES.join(', ')}`); return null; }
  if (strategy !== 'regex') return { strategy };
  const pattern = String((v as any)?.pattern ?? '');
  try { new RegExp(pattern); } catch { errors.push(`${path}: the regex pattern does not compile`); return null; }
  if (!pattern) { errors.push(`${path}: the regex strategy needs a pattern`); return null; }
  return { strategy, pattern };
}

const badRegex = (list: string[], path: string, errors: string[]) => list.filter((p) => {
  try { new RegExp(p, 'i'); return true; } catch { errors.push(`${path}: "${p}" is not a valid pattern`); return false; }
});

/** the registry as stored (user JSON) → a complete, checked registry; problems come back as messages, never thrown */
export function cleanRegistry(raw: unknown): { registry: Registry; errors: string[] } {
  const errors: string[] = [];
  const r: any = raw && typeof raw === 'object' ? raw : {};
  const d: any = r.defaults && typeof r.defaults === 'object' ? r.defaults : {};
  const D = DEFAULT_REGISTRY.defaults;
  const dateOk = (x: unknown): x is DateField => x === 'created' || x === 'resolved' || x === 'updated';
  if (d.dateField !== undefined && !dateOk(d.dateField)) errors.push(`defaults.dateField must be created, resolved or updated`);
  if (d.quarterType !== undefined && d.quarterType !== 'calendar') errors.push('defaults.quarterType: only "calendar" quarters are supported');
  const defaults: RegistryDefaults = {
    issueTypes: strs(d.issueTypes).length ? strs(d.issueTypes) : D.issueTypes,
    customerReported: cleanCriteria(d.customerReported, 'defaults.customerReported', errors) ?? D.customerReported,
    internal: cleanCriteria(d.internal, 'defaults.internal', errors) ?? D.internal,
    security: cleanCriteria(d.security, 'defaults.security', errors) ?? D.security,
    versionGrouping: cleanStrategy(d.versionGrouping, 'defaults.versionGrouping', errors)?.strategy ?? D.versionGrouping,
    dateField: dateOk(d.dateField) ? d.dateField : D.dateField,
    quarterType: 'calendar',
    excludeLabels: d.excludeLabels !== undefined ? strs(d.excludeLabels) : D.excludeLabels,
    historyYears: Number.isInteger(d.historyYears) && d.historyYears >= 1 && d.historyYears <= 10 ? d.historyYears : D.historyYears,
    refreshMinutes: Number.isInteger(d.refreshMinutes) && d.refreshMinutes >= 0 && d.refreshMinutes <= 24 * 60 ? d.refreshMinutes : D.refreshMinutes,
  };
  const projects: ProjectConfig[] = [];
  const seen = new Set<string>();
  for (const [i, p] of (Array.isArray(r.projects) ? r.projects : []).entries()) {
    const key = String(p?.key ?? '').trim().toUpperCase();
    const at = `projects[${i}]${key ? ` (${key})` : ''}`;
    if (!PROJECT_KEY.test(key)) { errors.push(`${at}: "${p?.key ?? ''}" is not a Jira project key`); continue; }
    if (seen.has(key)) { errors.push(`${at}: ${key} is listed twice`); continue; }
    seen.add(key);
    if (p.dateField !== undefined && !dateOk(p.dateField)) errors.push(`${at}: dateField must be created, resolved or updated`);
    const ex = p.exclude && typeof p.exclude === 'object' ? p.exclude : {};
    const map: Record<string, string> = {};
    for (const [from, to] of Object.entries(p.componentGrouping?.map && typeof p.componentGrouping.map === 'object' ? p.componentGrouping.map : {})) {
      if (String(from).trim() && String(to ?? '').trim()) map[String(from).trim()] = String(to).trim();
    }
    projects.push({
      key,
      name: String(p.name ?? '').trim().slice(0, 60) || key,
      enabled: p.enabled !== false,
      issueTypes: strs(p.issueTypes).length ? strs(p.issueTypes) : defaults.issueTypes,
      customerReported: cleanCriteria(p.customerReported, `${at}.customerReported`, errors) ?? defaults.customerReported,
      internal: cleanCriteria(p.internal, `${at}.internal`, errors) ?? defaults.internal,
      security: cleanCriteria(p.security, `${at}.security`, errors) ?? defaults.security,
      versionGrouping: cleanStrategy(p.versionGrouping, `${at}.versionGrouping`, errors) ?? { strategy: defaults.versionGrouping },
      componentGrouping: { strategy: 'jira_components', map },
      exclude: {
        labels: ex.labels !== undefined ? strs(ex.labels) : defaults.excludeLabels,
        versions: badRegex(strs(ex.versions), `${at}.exclude.versions`, errors),
        components: badRegex(strs(ex.components), `${at}.exclude.components`, errors),
      },
      severityField: typeof p.severityField === 'string' && p.severityField.trim() ? p.severityField.trim() : null,
      dateField: dateOk(p.dateField) ? p.dateField : defaults.dateField,
    });
  }
  return { registry: { projects, defaults }, errors };
}

/** how the sync reads and stores a project; bump it whenever that changes, so every project is re-read in full.
 *  2: one search per bug type, rows carry their types (rows from an older sync have none and count as customer).
 *  3: security split in two: security (not snyk_reported) and snyk (snyk_reported). */
export const SYNC_FORMAT = 3;

/** a stable fingerprint of what a project's synced rows depend on: when it changes the project is re-synced in full */
export function syncHash(p: ProjectConfig, historyYears: number): string {
  return JSON.stringify([SYNC_FORMAT, p.issueTypes, p.customerReported, p.internal, p.security, p.exclude.labels, p.severityField, p.dateField, historyYears]);
}

// ── versions & components ──────────────────────────────────────────────────

export const NO_VERSION = 'No affected version';
export const NO_COMPONENT = 'No component';
export const NO_SEVERITY = 'No severity';
/** most severe first, whatever a project calls its levels (Critical / S1 / Blocker …); 50 = unknown, 99 = none */
export function severityRank(s: string): number {
  if (s === NO_SEVERITY) return 99;
  const t = s.toLowerCase();
  if (/block|critical|urgent|highest|\bs(ev(erity)?)?\s*-?\s*[01]\b|\bp[01]\b/.test(t)) return 0;
  if (/major|high|\bs(ev(erity)?)?\s*-?\s*2\b|\bp2\b/.test(t)) return 1;
  if (/moderate|medium|normal|\bs(ev(erity)?)?\s*-?\s*3\b|\bp3\b/.test(t)) return 2;
  if (/minor|low\b|\bs(ev(erity)?)?\s*-?\s*4\b|\bp4\b/.test(t)) return 3;
  if (/trivial|lowest|cosmetic|\bs(ev(erity)?)?\s*-?\s*5\b|\bp5\b/.test(t)) return 4;
  return 50;
}

/** the row a Jira version name lands in under a strategy */
export function versionGroup(name: string, g: ProjectConfig['versionGrouping']): string {
  if (g.strategy === 'exact') return name;
  if (g.strategy === 'regex') {
    try { const m = name.match(new RegExp(g.pattern ?? '')); return m ? (m[1] ?? m[0]) || name : name; } catch { return name; }
  }
  const m = name.match(/(\d+)(?:\.(\d+))?/);
  if (!m) return name;
  return g.strategy === 'major' ? m[1] : m[2] !== undefined ? `${m[1]}.${m[2]}` : m[1];
}

/** newest version first: numeric parts compared as numbers ("7.11" above "7.9"); NO_VERSION last */
export function compareVersions(a: string, b: string): number {
  if (a === b) return 0;
  if (a === NO_VERSION) return 1;
  if (b === NO_VERSION) return -1;
  const pa = a.match(/\d+|\D+/g) ?? [], pb = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i], y = pb[i];
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny && Number(x) !== Number(y)) return Number(y) - Number(x);
    if (nx !== ny) return nx ? -1 : 1;
    if (!nx && x !== y) return x.localeCompare(y);
  }
  return 0;
}

const matchesAny = (name: string, patterns: string[]) => patterns.some((p) => { try { return new RegExp(p, 'i').test(name); } catch { return false; } });

// ── issues ──────────────────────────────────────────────────────────────────

export type BugCat = 'todo' | 'inprogress' | 'done';
/** one synced bug (versions / components are Jira's names, scoped by its project) */
export interface BugIssue {
  /** the types it matched when synced; absent = customer (rows synced before types existed) */
  kinds?: BugKind[];
  key: string; project: string; summary: string;
  status: string; cat: BugCat; priority: string | null; severity: string | null;
  /** YYYY-MM-DD of the project's dateField: what places it in a quarter */
  date: string; created: string | null; resolved: string | null;
  versions: string[]; components: string[];
}

// ── JQL ─────────────────────────────────────────────────────────────────────

/** a Jira field as /rest/api/3/field lists it */
export interface JiraField { id: string; name: string; custom: boolean; clauseNames?: string[] }

export const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const lit = (v: string | number) => (typeof v === 'number' ? String(v) : /^-?\d+(\.\d+)?$/.test(v) ? v : q(v));

/** a field named in the registry (its name, or its id) → its JQL reference and its id; null = Jira has no such field.
 *  The name wins: "Security" is the custom Yes/No field, while the id "security" is Jira's built-in Security Level. */
export function resolveField(name: string, fields: JiraField[]): { ref: string; id: string } | null {
  const n = name.trim().toLowerCase();
  const f = fields.find((x) => x.name.trim().toLowerCase() === n) ?? fields.find((x) => x.id.toLowerCase() === n);
  if (!f) return null;
  const num = f.id.match(/^customfield_(\d+)$/)?.[1];
  return { id: f.id, ref: num ? `cf[${num}]` : f.clauseNames?.[0] ?? f.id };
}

export const DATE_JQL: Record<DateField, string> = { created: 'created', resolved: 'resolved', updated: 'updated' };
export const DATE_RAW: Record<DateField, string> = { created: 'created', resolved: 'resolutiondate', updated: 'updated' };

/** one bug type's conditions as JQL (ANDed; '' = none); throws when a criterion's field is unknown */
export function kindJql(p: ProjectConfig, kind: BugKind, fields: JiraField[]): string {
  const parts: string[] = [];
  for (const c of p[KIND_FIELD[kind]]) {
    const f = resolveField(c.field, fields);
    if (!f) throw new Error(`${p.key}: Jira has no field "${c.field}" (${KIND_LABEL[kind].toLowerCase()} criterion)`);
    let x: string;
    if (c.operator === 'is empty' || c.operator === 'is not empty') x = `${f.ref} ${c.operator.toUpperCase()}`;
    else if (c.operator === 'in' || c.operator === 'not in') x = `${f.ref} ${c.operator.toUpperCase()} (${(c.value as (string | number)[]).map(lit).join(', ')})`;
    else x = `${f.ref} ${c.operator} ${lit(c.value as string | number)}`;
    parts.push(c.orEmpty ? `(${f.ref} IS EMPTY OR ${x})` : x);
  }
  // "labels not in (x)" alone would also drop every unlabelled issue
  if (LABEL_EXCLUDED[kind] && p.exclude.labels.length) parts.push(`(labels is EMPTY OR labels not in (${p.exclude.labels.map(q).join(', ')}))`);
  // snyk: one of the excluded labels; with none configured no bug is one (valid JQL that matches nothing)
  if (kind === 'snyk') parts.push(p.exclude.labels.length ? `labels in (${p.exclude.labels.map(q).join(', ')})` : 'labels is EMPTY AND labels is not EMPTY');
  return parts.join(' AND ');
}

/** the JQL that selects a project's bugs of the given types (no date range); throws when a criterion's field is unknown */
export function projectJql(p: ProjectConfig, fields: JiraField[], kinds: readonly BugKind[] = ['customer']): string {
  const parts = [`project = ${p.key}`, `issuetype in (${p.issueTypes.map(q).join(', ')})`];
  const conds = [...new Set(kinds)].map((k) => kindJql(p, k, fields));
  if (conds.length === 1) { if (conds[0]) parts.push(conds[0]); }
  else if (conds.length > 1 && conds.every(Boolean)) parts.push(`(${conds.map((c) => `(${c})`).join(' OR ')})`);
  return parts.join(' AND ');
}
/** a bug's types: what it matched when synced */
export const kindsOf = (i: { kinds?: BugKind[] }): BugKind[] => i.kinds ?? ['customer'];

export const rangeJql = (p: ProjectConfig, from: string, toExcl: string) => `${DATE_JQL[p.dateField]} >= "${from}" AND ${DATE_JQL[p.dateField]} < "${toExcl}"`;

/** one JQL over several projects: projects that share every condition but the key go in one `project in (…)`;
 *  projects whose criteria differ get their own bracketed condition, ORed */
export function combineJql(parts: { project: string; rest: string }[]): string {
  const by = new Map<string, string[]>();
  for (const p of parts) by.set(p.rest, [...(by.get(p.rest) ?? []), p.project]);
  const groups = [...by].map(([rest, ps]) => `${ps.length === 1 ? `project = ${ps[0]}` : `project in (${ps.join(', ')})`}${rest ? ` AND ${rest}` : ''}`);
  return groups.length === 1 ? groups[0] : groups.map((g) => `(${g})`).join(' OR ');
}

/** one registry project's sync health, as the board shows it */
export interface ProjectStatus {
  key: string; name: string; enabled: boolean;
  state: 'never' | 'ok' | 'error' | 'syncing';
  lastOkAt: string | null; lastTryAt: string | null; lastFullAt: string | null; error: string | null;
  issues: number | null; fetched: number | null; durationMs: number | null; incomplete: boolean;
  /** null = not checked yet; false = Jira has no such project visible to this account */
  inJira: boolean | null; jiraName: string | null;
  /** the registry entry cannot be turned into JQL (unknown field, …) */
  configError: string | null;
}

// ── aggregation ─────────────────────────────────────────────────────────────

export type Dim = 'project' | 'version' | 'component';
export type Level = 'portfolio' | 'project' | 'component' | 'issues';
export type Granularity = 'exact' | 'family';

export interface HeatQuery {
  projects: string[];
  year: number;
  /** 0 = the whole year (columns Q1–Q4); 1–4 = that quarter (columns its months);
   *  ALL_MONTHS (5) = the whole year by month (columns Jan–Dec) */
  quarter: number;
  /** the portfolio's rows */
  groupBy: Dim;
  granularity: Granularity;
  /** the bug types counted (a bug of any of them); default customer */
  kinds?: BugKind[];
  /** versions: a bug affecting several versions counts once, under the oldest one (where it was introduced) */
  earliest?: boolean;
  priority?: string[]; status?: string[]; severity?: string[];
  level: Level;
  /** what the drill-down has narrowed to; col = a column id ("Q3" or "2026-08") */
  scope?: { project?: string; version?: string; component?: string; col?: string; open?: boolean };
}

export interface HeatCell { value: number | null; jql: string | null }
export interface HeatRow { id: string; label: string; project: string; projectName: string; cells: HeatCell[]; total: HeatCell; note?: string | null;
  /** components view: the row's bugs counted per severity, most severe first; absent when none has one */
  severities?: SevCount[] }
export interface SevCount { severity: string; n: number; open: number; rank: number; jql: string | null;
  /** the same bugs per quarter (per month when a quarter or the year by month is picked) */
  cols: { id: string; label: string; n: number; jql: string | null }[] }
export interface IssueRow { key: string; project: string; summary: string; status: string; cat: BugCat; priority: string | null; severity: string | null; date: string; versions: string[]; components: string[]; kinds: BugKind[] }
/** some bugs split by status category (open = To Do), each part with the JQL for exactly those bugs */
export interface StatusCounts {
  total: number; todo: number; inprogress: number; done: number;
  jql: { total: string | null; todo: string | null; inprogress: string | null; done: string | null };
}
/** the period's bugs by status: per month (the year's twelve, or a quarter's three) and per project */
export interface StatusView {
  months: ({ id: string; label: string } & StatusCounts)[];
  /** every selected project that has synced (an unsynced one has no counts, not zeros) */
  projects: ({ project: string; name: string } & StatusCounts)[];
  all: StatusCounts;
}
export const STATUS_JQL: Record<BugCat, string> = { todo: 'statusCategory = "To Do"', inprogress: 'statusCategory = "In Progress"', done: 'statusCategory = Done' };

export interface HeatView {
  level: Level; title: string;
  rowDim: Dim | null;
  columns: { id: string; label: string; from?: string; to?: string }[];
  rows: HeatRow[];
  totals: HeatRow;
  /** the largest cell, for the colour scale */
  max: number;
  issues: IssueRow[];
  /** the whole view's issues in Jira */
  jql: string | null;
  facets: { priority: { value: string; n: number }[]; status: { value: string; n: number }[]; severity: { value: string; n: number }[] };
  years: number[];
  /** the selection at a glance (distinct bugs; the open/all toggle left out): how many, how many still open,
   *  and how many of each type — every type, picked or not, so the board can show what the others hold */
  summary: { total: number; open: number; inprogress: number; done: number; kinds: Record<BugKind, number>;
    /** each count's bugs in Jira (the open/all toggle left out, like the counts) */
    jql?: { total: string | null; open: string | null; inprogress: string | null; done: string | null } };
  /** the portfolio level only: the same bugs by status, per month and per project */
  status?: StatusView;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const quarterOfDate = (d: string) => Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** the `quarter` value that means the whole year with a column per month */
export const ALL_MONTHS = 5;

/** the period columns: Q1–Q4 of the year, the three months of one quarter, or all twelve months (ALL_MONTHS); `to` is exclusive */
export function periodColumns(year: number, quarter: number): { id: string; label: string; from: string; to: string }[] {
  const end = (y: number, m: number) => (m > 12 ? `${y + 1}-01-01` : `${y}-${pad(m)}-01`);
  if (quarter === ALL_MONTHS) return MONTHS.map((label, i) => ({ id: `${year}-${pad(i + 1)}`, label, from: `${year}-${pad(i + 1)}-01`, to: end(year, i + 2) }));
  if (!quarter) return [1, 2, 3, 4].map((n) => ({ id: `Q${n}`, label: `Q${n}`, from: `${year}-${pad(n * 3 - 2)}-01`, to: end(year, n * 3 + 1) }));
  return [0, 1, 2].map((i) => { const m = quarter * 3 - 2 + i; return { id: `${year}-${pad(m)}`, label: MONTHS[m - 1], from: `${year}-${pad(m)}-01`, to: end(year, m + 1) }; });
}
/** the date range of a column id ("Q3", "2026-08") in a year */
export function colRange(year: number, col: string): { from: string; to: string } | null {
  const qm = col.match(/^Q([1-4])$/);
  if (qm) return periodColumns(year, 0)[Number(qm[1]) - 1];
  const mm = col.match(/^(\d{4})-(\d{2})$/);
  if (mm && Number(mm[1]) === year && Number(mm[2]) >= 1 && Number(mm[2]) <= 12) return periodColumns(year, quarterOfDate(`${col}-01`)).find((c) => c.id === col) ?? null;
  return null;
}

/** what the board's JQL needs from Jira's field list: each project's base JQL (null + error when it cannot be built) */
export interface JqlContext { base: Map<string, string>; severityRef: Map<string, string | null> }

export function jqlContext(projects: ProjectConfig[], fields: JiraField[], kinds: readonly BugKind[] = ['customer']): { ctx: JqlContext; errors: Map<string, string> } {
  const base = new Map<string, string>(), severityRef = new Map<string, string | null>(), errors = new Map<string, string>();
  for (const p of projects) {
    try { base.set(p.key, projectJql(p, fields, kinds)); } catch (e) { errors.set(p.key, e instanceof Error ? e.message : String(e)); }
    severityRef.set(p.key, p.severityField ? resolveField(p.severityField, fields)?.ref ?? null : null);
  }
  return { ctx: { base, severityRef }, errors };
}

interface Group { id: string; label: string; project: string; jira: Set<string> }

/** the rows an issue falls in along a dimension (distinct; an issue in two versions of one family is one row) */
/** the row a version name lands in at a granularity */
const versionKey = (v: string, p: ProjectConfig, gran: Granularity) => (gran === 'family' ? versionGroup(v, p.versionGrouping) : v);

/** the oldest of an issue's (non-excluded) affected-version rows; null when it has none */
export function earliestVersion(versions: string[], p: ProjectConfig, gran: Granularity): string | null {
  const keys = versions.filter((v) => !matchesAny(v, p.exclude.versions)).map((v) => versionKey(v, p, gran));
  return keys.length ? keys.sort(compareVersions)[keys.length - 1] : null;
}

function groupsOf(i: BugIssue, dim: Dim, p: ProjectConfig, gran: Granularity, earliest = false): { id: string; label: string; jira: string | null }[] {
  if (dim === 'project') return [{ id: p.key, label: p.name, jira: null }];
  const out = new Map<string, { id: string; label: string; jira: string[] }>();
  const add = (label: string, jira: string | null) => {
    const id = `${p.key}\u0000${label}`;
    const g = out.get(id) ?? { id, label, jira: [] };
    if (jira) g.jira.push(jira);
    out.set(id, g);
  };
  if (dim === 'version') {
    const vs = i.versions.filter((v) => !matchesAny(v, p.exclude.versions));
    if (!vs.length && !i.versions.length) add(NO_VERSION, null);
    const first = earliest ? earliestVersion(vs, p, gran) : null;
    for (const v of vs) if (!first || versionKey(v, p, gran) === first) add(versionKey(v, p, gran), v);
  } else {
    const cs = i.components.filter((c) => !matchesAny(c, p.exclude.components));
    if (!cs.length && !i.components.length) add(NO_COMPONENT, null);
    for (const c of cs) add(p.componentGrouping.map[c] ?? c, c);
  }
  return [...out.values()].flatMap((g): { id: string; label: string; jira: string | null }[] => (g.jira.length ? g.jira.map((j) => ({ id: g.id, label: g.label, jira: j })) : [{ id: g.id, label: g.label, jira: null }]));
}

/** `older`: with earliest, the project's versions below this row (a bug also in one of them belongs to that row) */
function dimJql(dim: Dim, g: Group, older: string[] = []): string {
  if (dim === 'project') return '';
  const field = dim === 'version' ? 'affectedVersion' : 'component';
  if (!g.jira.size) return `${field} is EMPTY`;
  const inc = `${field} in (${[...g.jira].sort().map(q).join(', ')})`;
  return older.length ? `${inc} AND ${field} not in (${older.map(q).join(', ')})` : inc;
}

const label = (id: string) => id.split('\u0000')[1] ?? id;

/**
 * One level of the heatmap. `issues` = every synced bug; `loaded` = projects whose data has been synced
 * at least once (others show "–", never 0); `years` lists what the sync window covers.
 */
export function heatmap(issues: BugIssue[], projects: ProjectConfig[], query: HeatQuery, ctx: JqlContext, loaded: Set<string>, years: number[]): HeatView {
  const cfg = new Map(projects.map((p) => [p.key, p]));
  const want = new Set(query.projects);
  const sel = projects.filter((p) => p.enabled && want.has(p.key));
  const scope = query.scope ?? {};
  const scoped = scope.project ? sel.filter((p) => p.key === scope.project) : sel;
  const scopedKeys = new Set(scoped.map((p) => p.key));
  const yearFrom = `${query.year}-01-01`, yearTo = `${query.year + 1}-01-01`;
  // the columns (0, a quarter or ALL_MONTHS); the period is the year unless one quarter is picked
  const qtr = query.quarter >= 1 && query.quarter <= ALL_MONTHS ? query.quarter : 0;
  const colRangeScope = scope.col ? colRange(query.year, scope.col) : null;
  const period = colRangeScope ?? (qtr && qtr !== ALL_MONTHS ? { from: periodColumns(query.year, qtr)[0].from, to: periodColumns(query.year, qtr)[2].to } : { from: yearFrom, to: yearTo });

  // the year's issues of the chosen types in the selected projects: what the facets count
  const kinds = new Set(query.kinds?.length ? query.kinds : ['customer']);
  const inPeriod = issues.filter((i) => scopedKeys.has(i.project) && i.date >= period.from && i.date < period.to);
  const inYear = inPeriod.filter((i) => kindsOf(i).some((k) => kinds.has(k)));
  const facet = (f: (i: BugIssue) => string | null) => {
    const n = new Map<string, number>();
    for (const i of inYear) { const v = f(i); if (v) n.set(v, (n.get(v) ?? 0) + 1); }
    return [...n].map(([value, c]) => ({ value, n: c })).sort((a, b) => b.n - a.n || a.value.localeCompare(b.value));
  };
  const facets = { priority: facet((i) => i.priority), status: facet((i) => i.status), severity: facet((i) => i.severity) };
  const pri = new Set(query.priority ?? []), st = new Set(query.status ?? []), sev = new Set(query.severity ?? []);
  const passes = (i: BugIssue) => (!pri.size || pri.has(i.priority ?? '')) && (!st.size || st.has(i.status)) && (!sev.size || sev.has(i.severity ?? ''));
  const filtered = inYear.filter((i) => passes(i) && (!scope.open || i.cat !== 'done'));

  // the filters as JQL (per project: severity is each project's own field)
  const filterJql = (p: string, withOpen = true) => {
    const parts: string[] = [];
    if (pri.size) parts.push(`priority in (${[...pri].map(q).join(', ')})`);
    if (st.size) parts.push(`status in (${[...st].map(q).join(', ')})`);
    const sr = ctx.severityRef.get(p);
    if (sev.size && sr) parts.push(`${sr} in (${[...sev].map(q).join(', ')})`);
    if (scope.open && withOpen) parts.push('statusCategory != Done');
    return parts;
  };
  // scope narrowing (version / component chosen higher up), applied to issues and JQL alike
  const earliest = !!query.earliest;
  // earliest: every Jira version name each project's bugs carry, so a row's JQL can exclude the older ones
  const namesOf = new Map<string, Set<string>>();
  if (earliest) for (const i of issues) { const s = namesOf.get(i.project) ?? new Set(); i.versions.forEach((v) => s.add(v)); namesOf.set(i.project, s); }
  const olderThan = (project: string, row: string): string[] => {
    const p = cfg.get(project);
    if (!earliest || !p || row === NO_VERSION) return [];
    return [...(namesOf.get(project) ?? [])].filter((v) => !matchesAny(v, p.exclude.versions) && compareVersions(versionKey(v, p, query.granularity), row) > 0).sort();
  };
  const scopeGroups = (i: BugIssue, dim: 'version' | 'component', want: string) => groupsOf(i, dim, cfg.get(i.project)!, query.granularity, earliest).filter((g) => label(g.id) === want);
  const scoped1 = (i: BugIssue) => (!scope.version || scopeGroups(i, 'version', scope.version).length > 0) && (!scope.component || scopeGroups(i, 'component', scope.component).length > 0);
  const inScope = filtered.filter(scoped1);
  // the summary: the same selection, before the open toggle; type counts before the type filter
  const sumBase = inPeriod.filter((i) => passes(i) && scoped1(i));
  const picked = sumBase.filter((i) => kindsOf(i).some((k) => kinds.has(k)));
  const summary: HeatView['summary'] = {
    total: picked.length, open: picked.filter((i) => i.cat !== 'done').length,
    inprogress: picked.filter((i) => i.cat === 'inprogress').length, done: picked.filter((i) => i.cat === 'done').length,
    kinds: Object.fromEntries(BUG_KINDS.map((k) => [k, sumBase.filter((i) => kindsOf(i).includes(k)).length])) as Record<BugKind, number>,
  };
  const scopeJira = (dim: 'version' | 'component', want: string, project: string) => {
    const s = new Set<string>();
    for (const i of inScope) if (i.project === project) for (const g of scopeGroups(i, dim, want)) if (g.jira) s.add(g.jira);
    return dimJql(dim, { id: '', label: want, project, jira: s }, dim === 'version' ? olderThan(project, want) : []);
  };
  const scopeJql = (p: string) => [
    ...(scope.version ? [scopeJira('version', scope.version, p)] : []),
    ...(scope.component ? [scopeJira('component', scope.component, p)] : []),
  ];
  /** JQL for some projects' issues in a date range, plus extra per-project clauses */
  const jqlFor = (keys: string[], from: string, to: string, extra: (p: string) => string[] = () => [], withOpen = true): string | null => {
    const parts = keys.filter((k) => ctx.base.has(k)).map((k) => {
      const p = cfg.get(k)!;
      // projectJql always starts "project = K AND …": the rest is what combineJql may share between projects
      const rest = [ctx.base.get(k)!.slice(`project = ${k} AND `.length), rangeJql(p, from, to), ...scopeJql(k), ...filterJql(k, withOpen), ...extra(k)].join(' AND ');
      return { project: k, rest };
    });
    if (!parts.length) return null;
    return combineJql(parts) + ' ORDER BY created DESC';
  };

  const viewJql = jqlFor(scoped.map((p) => p.key), period.from, period.to);
  {
    const keys = scoped.map((p) => p.key), sj = (c: string | null) => jqlFor(keys, period.from, period.to, () => (c ? [c] : []), false);
    summary.jql = { total: sj(null), open: sj('statusCategory != Done'), inprogress: sj(STATUS_JQL.inprogress), done: sj(STATUS_JQL.done) };
  }
  const base = { years, facets, summary };
  const scopeTitle = [scope.project ? (cfg.get(scope.project)?.name ?? scope.project) : null, scope.version, scope.component, scope.col, scope.open ? 'open' : null].filter(Boolean).join(' · ');

  if (query.level === 'issues') {
    const rows = inScope.map((i): IssueRow => ({ key: i.key, project: i.project, summary: i.summary, status: i.status, cat: i.cat, priority: i.priority, severity: i.severity, date: i.date, versions: i.versions, components: i.components, kinds: kindsOf(i) }))
      .sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key, undefined, { numeric: true }));
    const empty: HeatRow = { id: 'total', label: 'Total', project: '', projectName: '', cells: [], total: { value: rows.length, jql: viewJql } };
    return { ...base, level: 'issues', title: scopeTitle || 'Issues', rowDim: null, columns: [], rows: [], totals: empty, max: 0, issues: rows, jql: viewJql };
  }

  // by status: per month of the period and per project (the grid's filters and scope apply)
  let status: StatusView | undefined;
  if (query.level === 'portfolio') {
    const counts = (list: BugIssue[], keys: string[], from: string, to: string): StatusCounts => ({
      total: list.length,
      todo: list.filter((i) => i.cat === 'todo').length, inprogress: list.filter((i) => i.cat === 'inprogress').length, done: list.filter((i) => i.cat === 'done').length,
      jql: {
        total: jqlFor(keys, from, to),
        todo: jqlFor(keys, from, to, () => [STATUS_JQL.todo]), inprogress: jqlFor(keys, from, to, () => [STATUS_JQL.inprogress]), done: jqlFor(keys, from, to, () => [STATUS_JQL.done]),
      },
    });
    const allKeys = scoped.map((p) => p.key);
    const months = periodColumns(query.year, qtr && qtr !== ALL_MONTHS ? qtr : ALL_MONTHS)
      .filter((c) => !colRangeScope || (c.from >= colRangeScope.from && c.to <= colRangeScope.to));
    status = {
      months: months.map((c) => ({ id: c.id, label: c.label, ...counts(inScope.filter((i) => i.date >= c.from && i.date < c.to), allKeys, c.from, c.to) })),
      projects: scoped.filter((p) => loaded.has(p.key)).map((p) => ({ project: p.key, name: p.name, ...counts(inScope.filter((i) => i.project === p.key), [p.key], period.from, period.to) })),
      all: counts(inScope, allKeys, period.from, period.to),
    };
  }

  // rows × columns
  const rowDim: Dim = query.level === 'portfolio' ? query.groupBy : query.level === 'project' ? 'version' : 'component';
  const cols = query.level === 'component'
    ? [{ id: 'all', label: 'Bugs', from: period.from, to: period.to }, { id: 'open', label: 'Open', from: period.from, to: period.to }]
    : periodColumns(query.year, qtr).filter((c) => !colRangeScope || (c.from >= colRangeScope.from && c.to <= colRangeScope.to) || (colRangeScope.from >= c.from && colRangeScope.to <= c.to));
  const colOf = (i: BugIssue) => cols.findIndex((c) => i.date >= c.from && i.date < c.to);

  type SevBucket = { all: Set<string>; open: Set<string>; cols: Set<string>[] };
  const groups = new Map<string, Group & { cells: Set<string>[]; all: Set<string>; sev: Map<string, SevBucket> }>();
  // the components view's severity breakdown is split by these (the heatmap's own columns)
  const pcols = periodColumns(query.year, qtr).filter((c) => !colRangeScope || (c.from >= colRangeScope.from && c.to <= colRangeScope.to) || (colRangeScope.from >= c.from && colRangeScope.to <= c.to));
  const colTotals = cols.map(() => new Set<string>());
  const grand = new Set<string>();
  for (const i of inScope) {
    const p = cfg.get(i.project)!;
    const ci = query.level === 'component' ? -1 : colOf(i);
    if (query.level !== 'component' && ci < 0) continue;
    for (const g of groupsOf(i, rowDim, p, query.granularity, earliest)) {
      let r = groups.get(g.id);
      if (!r) { r = { id: g.id, label: g.label, project: p.key, jira: new Set(), cells: cols.map(() => new Set()), all: new Set(), sev: new Map() }; groups.set(g.id, r); }
      if (g.jira) r.jira.add(g.jira);
      r.all.add(i.key);
      if (query.level === 'component') {
        r.cells[0].add(i.key); if (i.cat !== 'done') r.cells[1].add(i.key);
        const sv = i.severity || NO_SEVERITY;
        let b = r.sev.get(sv);
        if (!b) { b = { all: new Set(), open: new Set(), cols: pcols.map(() => new Set()) }; r.sev.set(sv, b); }
        b.all.add(i.key); if (i.cat !== 'done') b.open.add(i.key);
        const pi = pcols.findIndex((c) => i.date >= c.from && i.date < c.to);
        if (pi >= 0) b.cols[pi].add(i.key);
      }
      else r.cells[ci].add(i.key);
    }
    grand.add(i.key);
    if (query.level === 'component') { colTotals[0].add(i.key); if (i.cat !== 'done') colTotals[1].add(i.key); }
    else colTotals[ci].add(i.key);
  }

  const cellJql = (keys: string[], c: (typeof cols)[number], extra: (p: string) => string[]) =>
    jqlFor(keys, c.from, c.to, c.id === 'open' && !scope.open ? (p) => [...extra(p), 'statusCategory != Done'] : extra);
  /** a component's bugs per severity (only when some bug in it has one) */
  const severities = (g: { project: string; sev: Map<string, SevBucket> }, extra: (p: string) => string[]): SevCount[] | undefined => {
    if (![...g.sev.keys()].some((k) => k !== NO_SEVERITY)) return undefined;
    const sr = ctx.severityRef.get(g.project);
    return [...g.sev].map(([sv, b]) => {
      const ex = (p: string) => [...extra(p), ...(p === g.project && sr ? [sv === NO_SEVERITY ? `${sr} is EMPTY` : `${sr} = ${q(sv)}`] : [])];
      return {
        severity: sv, n: b.all.size, open: b.open.size, rank: severityRank(sv),
        jql: sr ? jqlFor([g.project], period.from, period.to, ex) : null,
        cols: pcols.map((c, ci) => ({ id: c.id, label: c.label, n: b.cols[ci].size, jql: sr ? jqlFor([g.project], c.from, c.to, ex) : null })),
      };
    }).sort((a, b) => a.rank - b.rank || b.n - a.n || a.severity.localeCompare(b.severity));
  };
  const rows: HeatRow[] = [];
  if (rowDim === 'project') {
    // every selected project gets a row: unloaded ones show "–", not 0
    for (const p of scoped) {
      const r = groups.get(p.key);
      const ok = loaded.has(p.key);
      rows.push({
        id: p.key, label: p.name, project: p.key, projectName: p.name,
        cells: cols.map((c, ci) => ({ value: ok ? (r?.cells[ci].size ?? 0) : null, jql: cellJql([p.key], c, () => []) })),
        total: { value: ok ? (r?.all.size ?? 0) : null, jql: jqlFor([p.key], period.from, period.to) },
      });
    }
  } else {
    const order = new Map(scoped.map((p, n) => [p.key, n]));
    const sorted = [...groups.values()].sort((a, b) => (order.get(a.project)! - order.get(b.project)!)
      || (rowDim === 'version' ? compareVersions(a.label, b.label) : (a.label === NO_COMPONENT ? 1 : 0) - (b.label === NO_COMPONENT ? 1 : 0) || b.all.size - a.all.size || a.label.localeCompare(b.label)));
    for (const g of sorted) {
      const extra = (p: string) => (p === g.project ? [dimJql(rowDim, g, rowDim === 'version' ? olderThan(g.project, g.label) : [])] : []);
      rows.push({
        id: g.id, label: g.label, project: g.project, projectName: cfg.get(g.project)?.name ?? g.project,
        cells: cols.map((c, ci) => ({ value: g.cells[ci].size, jql: cellJql([g.project], c, extra) })),
        total: { value: g.all.size, jql: jqlFor([g.project], period.from, period.to, extra) },
        note: g.label === NO_VERSION || g.label === NO_COMPONENT ? 'none set in Jira' : null,
        severities: query.level === 'component' ? severities(g, extra) : undefined,
      });
    }
  }
  const anyLoaded = scoped.some((p) => loaded.has(p.key));
  const keys = scoped.map((p) => p.key);
  const totals: HeatRow = {
    id: 'total', label: 'Total (distinct)', project: '', projectName: '',
    cells: cols.map((c, ci) => ({ value: anyLoaded ? colTotals[ci].size : null, jql: cellJql(keys, c, () => []) })),
    total: { value: anyLoaded ? grand.size : null, jql: viewJql },
  };
  const max = Math.max(0, ...rows.flatMap((r) => r.cells.map((c) => c.value ?? 0)));
  const title = query.level === 'portfolio' ? `By ${rowDim}` : query.level === 'project' ? `${scopeTitle} · ${earliest ? 'earliest affected version' : 'affected versions'}` : `${scopeTitle || 'All projects'} · components`;
  return { ...base, status, level: query.level, title, rowDim, columns: cols.map(({ id, label, from, to }) => ({ id, label, from, to })), rows, totals, max, issues: [], jql: viewJql };
}

/** the view as a table for CSV / Excel */
export function heatTable(v: HeatView): { headers: string[]; rows: (string | number)[][] } {
  if (v.level === 'issues') {
    return {
      headers: ['Key', 'Project', 'Type', 'Summary', 'Status', 'Priority', 'Severity', 'Date', 'Affected versions', 'Components'],
      rows: v.issues.map((i) => [i.key, i.project, i.kinds.map((k) => KIND_LABEL[k]).join(', '), i.summary, i.status, i.priority ?? '', i.severity ?? '', i.date, i.versions.join(', '), i.components.join(', ')]),
    };
  }
  const head = v.rowDim === 'project' ? ['Project'] : ['Project', v.rowDim === 'version' ? 'Affected version' : 'Component'];
  const val = (c: HeatCell) => (c.value === null ? '' : c.value);
  const lead = (r: HeatRow) => (v.rowDim === 'project' ? [r.label] : [r.projectName, r.label]);
  return {
    headers: [...head, ...v.columns.map((c) => c.label), 'Total'],
    rows: [...v.rows.map((r) => [...lead(r), ...r.cells.map(val), val(r.total)]),
      [...(v.rowDim === 'project' ? ['Total (distinct)'] : ['Total (distinct)', '']), ...v.totals.cells.map(val), val(v.totals.total)]],
  };
}

/** a query from the page, made safe (unknown values fall back to the portfolio of this year) */
export function cleanQuery(raw: unknown, thisYear: number): HeatQuery {
  const r: any = raw && typeof raw === 'object' ? raw : {};
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 200) : []);
  const s: any = r.scope && typeof r.scope === 'object' ? r.scope : {};
  const opt = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 200) : undefined);
  return {
    projects: list(r.projects),
    year: Number.isInteger(r.year) && r.year >= 2000 && r.year <= 2100 ? r.year : thisYear,
    quarter: Number.isInteger(r.quarter) && r.quarter >= 0 && r.quarter <= ALL_MONTHS ? r.quarter : 0,
    groupBy: r.groupBy === 'version' || r.groupBy === 'component' ? r.groupBy : 'project',
    granularity: r.granularity === 'exact' ? 'exact' : 'family',
    kinds: (() => { const k = list(r.kinds).filter((x): x is BugKind => (BUG_KINDS as readonly string[]).includes(x)); return k.length ? [...new Set(k)] : ['customer']; })(),
    earliest: r.earliest === true || undefined,
    priority: list(r.priority), status: list(r.status), severity: list(r.severity),
    level: r.level === 'project' || r.level === 'component' || r.level === 'issues' ? r.level : 'portfolio',
    scope: { project: opt(s.project), version: opt(s.version), component: opt(s.component), col: opt(s.col), open: s.open === true || undefined },
  };
}
