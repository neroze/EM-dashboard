// Bug heatmap (customer-reported, internal, security): the registry file, the
// Jira → SQLite sync and the reads the board makes. The pure parts live in
// domain/bugHeatmap.ts. Each bug type is its own Jira search; a bug found by
// several (a customer-reported security bug) is stored once, with every type.
//
// Sync: each enabled project on its own (one failing project never blocks the
// others, and keeps its last good data, shown with its age). A run is full
// (the project's rows replaced) when it has never synced, its criteria changed,
// or the last full run is a day old; otherwise incremental (issues updated
// since the last good run, upserted). Full runs are what drop issues that stop
// matching. Scheduled every `refreshMinutes` while the app is open, and on demand.
import { dataPath } from './config.ts';
import * as repo from './db/repo.ts';
import {
  BUG_KINDS, cleanQuery, cleanRegistry, DATE_JQL, DEFAULT_REGISTRY, heatmap, heatTable, jqlContext, projectJql, rangeJql, resolveField, syncHash,
  type BugIssue, type BugKind, type HeatView, type ProjectStatus, type JiraField, type ProjectConfig, type Registry,
} from './domain/bugHeatmap.ts';
import { toTableCsv, toTableXlsx } from './domain/export.ts';
import { bugFields, mapBug } from './jira/bugMappers.ts';
import { createJira, JiraError } from './jira/client.ts';
import { getJira } from './secrets.ts';

const FILE = 'bug-heatmap.json';
const FULL_EVERY_MS = 24 * 3600_000;
/** per project, per run: a project past this is flagged incomplete rather than read forever */
export const PROJECT_CAP = 20_000;

let rawText: string | null = null;      // the file as the manager wrote it (null = defaults)
let registry: Registry = cleanRegistry(DEFAULT_REGISTRY).registry;
let issues: BugIssue[] | null = null;   // in-memory copy of bq_issue + links; null = reload from SQLite
let running: Promise<void> | null = null;
const syncing = new Set<string>();
let lastScheduled = 0;
let discovered: { at: string; projects: { key: string; name: string }[]; error: string | null } | null = null;

export const getRegistry = () => registry;

export async function loadRegistry(): Promise<void> {
  try {
    rawText = new TextDecoder().decode(await tjs.readFile(dataPath(FILE)));
    const { registry: r, errors } = cleanRegistry(JSON.parse(rawText));
    registry = r;
    if (errors.length) console.error('bug-heatmap.json:', errors.join('; '));
  } catch { rawText = null; registry = cleanRegistry(DEFAULT_REGISTRY).registry; }
}

/** the editor's text: the file, or the defaults written out */
export const registryText = () => rawText ?? JSON.stringify(DEFAULT_REGISTRY, null, 2) + '\n';

/** check and store a new registry; a bad one is refused with every problem listed */
export async function saveRegistry(text: string): Promise<{ registry: Registry }> {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch (e) { throw new Error(`Not valid JSON: ${e instanceof Error ? e.message : e}`); }
  const { registry: r, errors } = cleanRegistry(parsed);
  if (errors.length) throw new Error(errors.join('\n'));
  if (!r.projects.length) throw new Error('List at least one project.');
  await tjs.writeFile(dataPath(FILE), new TextEncoder().encode(JSON.stringify(parsed, null, 2) + '\n'));
  const gone = registry.projects.filter((p) => !r.projects.some((x) => x.key === p.key));
  rawText = JSON.stringify(parsed, null, 2) + '\n';
  registry = r;
  for (const p of gone) repo.bqForget(p.key);
  if (gone.length) issues = null;
  return { registry: r };
}

// ---- fields (cached in SQLite so JQL links still work while Jira is down) ----

const FIELDS_KEY = 'bqFields';
let fieldsAt = 0;
const cachedFields = (): JiraField[] => repo.getSetting<JiraField[]>(FIELDS_KEY, []);
async function freshFields(jira: ReturnType<typeof createJira>): Promise<JiraField[]> {
  if (Date.now() - fieldsAt < 3600_000 && cachedFields().length) return cachedFields();
  const f = await jira.listFields();
  repo.setSetting(FIELDS_KEY, f);
  fieldsAt = Date.now();
  return f;
}

// ---- sync ----------------------------------------------------------------------

const firstYear = () => new Date().getFullYear() - registry.defaults.historyYears + 1;

async function syncProject(jira: ReturnType<typeof createJira>, fields: JiraField[], p: ProjectConfig, forceFull: boolean): Promise<void> {
  const t0 = Date.now();
  const now = new Date().toISOString();
  const prior = repo.bqSyncs().find((s) => s.project === p.key) ?? null;
  const hash = syncHash(p, registry.defaults.historyYears);
  // untyped rows: an older sync wrote them (even under today's hash, e.g. mid-upgrade): only a full run types them
  const full = forceFull || !prior?.lastOkAt || prior.configHash !== hash || !prior.lastFullAt || Date.now() - Date.parse(prior.lastFullAt) > FULL_EVERY_MS
    || repo.bqUntyped(p.key) > 0;
  syncing.add(p.key);
  try {
    const bases = BUG_KINDS.map((k) => [k, projectJql(p, fields, [k])] as const);
    const severity = p.severityField ? resolveField(p.severityField, fields) : null;
    if (p.severityField && !severity) throw new Error(`${p.key}: Jira has no field "${p.severityField}" (severityField)`);
    const from = `${firstYear()}-01-01`;
    // incremental: relative minutes, so the Jira user's time zone cannot shift the window (15 min overlap)
    const since = !full && prior?.lastOkAt ? ` AND updated >= -${Math.ceil((Date.now() - Date.parse(prior.lastOkAt)) / 60_000) + 15}m` : '';
    // one search per type; a bug in several keeps one row with every type it matched (an incremental run
    // sees all of a changed bug's types, so a type it no longer has is dropped then too)
    const byKey = new Map<string, repo.BqIssueRow>();
    let more = false;
    for (const [kind, base] of bases) {
      const jql = `${base} AND ${DATE_JQL[p.dateField]} >= "${from}"${since} ORDER BY key ASC`;
      const got = await jira.searchPage(jql, bugFields(p.dateField, severity?.id ?? null), PROJECT_CAP);
      more ||= got.more;
      for (const r of got.issues) {
        const row = byKey.get(String(r?.key)) ?? mapBug(r, p.key, p.dateField, severity?.id ?? null);
        if (!row) continue;
        if (!row.kinds.includes(kind)) row.kinds.push(kind);
        byKey.set(row.key, row);
      }
    }
    const rows = [...byKey.values()];
    repo.bqWrite(p.key, rows, full);
    issues = null;
    repo.bqSetSync({
      project: p.key, configHash: hash, lastFullAt: full ? now : prior?.lastFullAt ?? null, lastOkAt: now, lastTryAt: now, ok: true, error: null,
      issues: repo.bqCount(p.key), fetched: rows.length, durationMs: Date.now() - t0, incomplete: full ? more : (prior?.incomplete ?? false) || more,
    });
  } catch (e) {
    const msg = e instanceof JiraError ? e.message : e instanceof Error ? e.message : String(e);
    // the last good data stays; only the error and the attempt are recorded
    repo.bqSetSync({
      project: p.key, configHash: prior?.configHash ?? null, lastFullAt: prior?.lastFullAt ?? null, lastOkAt: prior?.lastOkAt ?? null, lastTryAt: now,
      ok: false, error: msg, issues: prior?.issues ?? null, fetched: 0, durationMs: Date.now() - t0, incomplete: prior?.incomplete ?? false,
    });
  } finally { syncing.delete(p.key); }
}

/** sync some (default: every enabled) project; joins a run already going */
export function syncBugs(app: TinyApp, opts: { projects?: string[]; full?: boolean } = {}): Promise<void> {
  if (running) return running;
  running = (async () => {
    const j = await getJira(app);
    if (!j) throw new Error('Connect Jira in Settings to sync bugs.');
    const jira = createJira(j.site, j.email, j.token, 60_000);
    let fields: JiraField[];
    try { fields = await freshFields(jira); }
    catch (e) {
      fields = cachedFields();
      if (!fields.length) throw new Error(e instanceof JiraError ? e.message : 'Could not reach Jira.');
    }
    const want = opts.projects?.length ? new Set(opts.projects) : null;
    const todo = registry.projects.filter((p) => p.enabled && (!want || want.has(p.key)));
    // two at a time: independent, and gentle on Jira's rate limit
    const queue = [...todo];
    await Promise.all([0, 1].map(async () => { for (let p = queue.shift(); p; p = queue.shift()) await syncProject(jira, fields, p, !!opts.full); }));
    lastScheduled = Date.now();
    app.push('bugs-changed');
  })().finally(() => { running = null; app.push('bugs-changed'); });
  app.push('bugs-changed');
  return running;
}

/** called every minute: an incremental run once refreshMinutes have passed */
export async function scheduledTick(app: TinyApp) {
  const m = registry.defaults.refreshMinutes;
  if (!m || running || Date.now() - lastScheduled < m * 60_000) return;
  if (!(await getJira(app))) return;
  lastScheduled = Date.now();
  await syncBugs(app).catch(() => { /* recorded per project */ });
}

// ---- discovery & validation ------------------------------------------------------

export async function discover(app: TinyApp): Promise<NonNullable<typeof discovered>> {
  const j = await getJira(app);
  if (!j) return { at: new Date().toISOString(), projects: [], error: 'Connect Jira in Settings.' };
  try { discovered = { at: new Date().toISOString(), projects: await createJira(j.site, j.email, j.token).listProjects(), error: null }; }
  catch (e) { discovered = { at: new Date().toISOString(), projects: discovered?.projects ?? [], error: e instanceof JiraError ? e.message : 'Could not reach Jira.' }; }
  return discovered;
}

// ---- reads -----------------------------------------------------------------------

function allIssues(): BugIssue[] {
  if (!issues) issues = repo.bqIssues().map((r) => ({ key: r.key, project: r.project, summary: r.summary, status: r.status, cat: r.cat, priority: r.priority, severity: r.severity, date: r.date, created: r.created, resolved: r.resolved, versions: r.versions.map((v) => v.name), components: r.components,
    kinds: r.kinds.length ? r.kinds as BugKind[] : undefined }));
  return issues;
}


export function statuses(): ProjectStatus[] {
  const syncs = new Map(repo.bqSyncs().map((s) => [s.project, s]));
  const { errors } = jqlContext(registry.projects, cachedFields(), BUG_KINDS);
  const known = discovered && !discovered.error ? new Map(discovered.projects.map((p) => [p.key, p.name])) : null;
  return registry.projects.map((p) => {
    const s = syncs.get(p.key);
    return {
      key: p.key, name: p.name, enabled: p.enabled,
      state: syncing.has(p.key) ? 'syncing' : !s ? 'never' : s.ok ? 'ok' : 'error',
      lastOkAt: s?.lastOkAt ?? null, lastTryAt: s?.lastTryAt ?? null, lastFullAt: s?.lastFullAt ?? null, error: s?.ok === false ? s.error : null,
      issues: s?.issues ?? null, fetched: s?.fetched ?? null, durationMs: s?.durationMs ?? null, incomplete: !!s?.incomplete,
      inJira: known ? known.has(p.key) : null, jiraName: known?.get(p.key) ?? null,
      configError: cachedFields().length ? errors.get(p.key) ?? null : null,
    };
  });
}

export function view(raw: unknown): HeatView {
  const query = cleanQuery(raw, new Date().getFullYear());
  // '*' = every enabled project (so projects added to the registry join the selection)
  if (query.projects.includes('*')) query.projects = registry.projects.filter((p) => p.enabled).map((p) => p.key);
  const { ctx } = jqlContext(registry.projects, cachedFields(), query.kinds);
  const loaded = new Set(repo.bqSyncs().filter((s) => s.lastOkAt).map((s) => s.project));
  const all = allIssues();
  const years = new Set<number>();
  for (let y = firstYear(); y <= new Date().getFullYear(); y++) years.add(y);
  for (const i of all) years.add(Number(i.date.slice(0, 4)));
  return heatmap(all, registry.projects, query, ctx, loaded, [...years].sort((a, b) => b - a));
}

export const isSyncing = () => running !== null;

/** the local count vs Jira's for one project and year (every bug type), with the keys that differ (sampled) */
export async function reconcile(app: TinyApp, project: string, year: number) {
  const p = registry.projects.find((x) => x.key === project);
  if (!p) throw new Error(`${project} is not in the registry.`);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error('Pick a year.');
  const range = { from: `${year}-01-01`, to: `${year + 1}-01-01` };
  const j = await getJira(app);
  if (!j) throw new Error('Connect Jira in Settings.');
  const jira = createJira(j.site, j.email, j.token, 60_000);
  const fields = await freshFields(jira);
  const jql = `${projectJql(p, fields, BUG_KINDS)} AND ${rangeJql(p, range.from, range.to)}`;
  const { issues: raw, more } = await jira.searchPage(jql + ' ORDER BY key ASC', ['key'], PROJECT_CAP);
  const remote = new Set(raw.map((r) => String(r.key)));
  const local = new Set(allIssues().filter((i) => i.project === project && i.date >= range.from && i.date < range.to).map((i) => i.key));
  const missing = [...remote].filter((k) => !local.has(k)), extra = [...local].filter((k) => !remote.has(k));
  return { project, year, jql, jira: remote.size, local: local.size, incomplete: more, missing: missing.slice(0, 50), extra: extra.slice(0, 50), missingCount: missing.length, extraCount: extra.length };
}

export async function exportView(query: unknown, format: 'csv' | 'xlsx', path: string) {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Choose where to save the file.');
  const t = heatTable(view(query));
  const bytes = format === 'xlsx' ? toTableXlsx(t.headers, t.rows, 'Bugs') : new TextEncoder().encode(toTableCsv(t.headers, t.rows));
  await tjs.writeFile(path, bytes);
  return { path, rows: t.rows.length };
}
