// Releases → Customer bugs: customer-reported bugs across product lines, on
// ONE page that never navigates away. The portfolio heatmap (projects ×
// quarters) stays pinned on the left; clicking a cell, row or column total
// SELECTS it, and the panes beside it follow — the project's affected versions,
// the components, then the bugs — each narrowed by everything selected above
// it (cross-filtered: the versions follow a picked component, the components
// follow a picked version). The selection reads as removable chips; Esc steps
// back one. Which projects, what counts as customer-reported and how versions
// group come from the project registry (Configure…, <data>/bug-heatmap.json).
// Counts come from the synced copy (backend/bugHeatmap.ts): nothing here waits
// on Jira except Sync and Reconcile.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api, type BugHeatmapData, type BugProjectStatus, type BugReconcile, type HeatQuery, type HeatRow, type HeatView, type IssueRow } from '../api.ts';
import { fmtAgo, fmtShort } from '../format.ts';
import { Heatmap } from '../components/Heatmap.tsx';
import { MultiSelect } from '../components/MultiSelect.tsx';
import { Select } from '../components/Select.tsx';

interface Prefs {
  projects: string[] | null; // null = every enabled project (new ones join automatically)
  year: number; quarter: number; groupBy: HeatQuery['groupBy']; granularity: HeatQuery['granularity'];
  priority: string[]; status: string[]; severity: string[];
  /** the version card's tab: every affected version, or the earliest one only */
  verTab: 'all' | 'earliest';
}
/** what is picked on the page: every pane below narrows to it */
interface Sel { project?: string; version?: string; component?: string; col?: string;
  /** the version was picked in the earliest-affected-version pane: each bug belongs to its oldest version only */
  earliest?: boolean }

const PREFS_KEY = 'leave-radar.bugs.prefs';
const THIS_YEAR = new Date().getFullYear();
const DEFAULT_PREFS: Prefs = { projects: null, year: THIS_YEAR, quarter: 0, groupBy: 'project', granularity: 'family', priority: [], status: [], severity: [], verTab: 'all' };
function readPrefs(): Prefs {
  try { const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null'); return p && typeof p === 'object' ? { ...DEFAULT_PREFS, ...p } : DEFAULT_PREFS; }
  catch { return DEFAULT_PREFS; }
}
function keepPrefs(p: Prefs) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* storage unavailable */ } }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const colLabel = (col: string) => (/^\d{4}-\d{2}$/.test(col) ? MONTHS[Number(col.slice(5)) - 1] : col);
/** heatmap row ids for versions / components are "<project>\0<label>" */
const rowId = (project: string, label: string) => `${project}\u0000${label}`;
const ISSUE_PAGE = 100;

function openUrl(u: string) { void tiny.app.shell.open(u).catch(() => {}); }

function StateDot({ s }: { s: BugProjectStatus | undefined }) {
  const st = s?.state ?? 'never';
  const t = st === 'ok' ? `Synced ${fmtAgo(s!.lastOkAt)}` : st === 'syncing' ? 'Syncing…' : st === 'error' ? `Sync failed: ${s!.error}` : 'Not synced yet';
  return <span className={'bq-dot ' + st} title={t} aria-label={t} />;
}

/** one pane's data: refetched when its query changes or the data does; the previous
 *  result stays up (faded) until the new one lands, so nothing on the page jumps */
function usePane(q: HeatQuery | null, version: number, tick: number) {
  const key = q ? JSON.stringify(q) : '';
  const [got, setGot] = useState<{ key: string; data: BugHeatmapData | null; err: string }>({ key: '', data: null, err: '' });
  const seq = useRef(0);
  useEffect(() => {
    if (!q) return;
    const n = ++seq.current;
    api.getBugHeatmap(q)
      .then((data) => { if (n === seq.current) setGot({ key, data, err: '' }); })
      .catch((e: any) => { if (n === seq.current) setGot((g) => ({ key, data: g.data, err: String(e?.message ?? e) })); });
  }, [key, version, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data: q ? got.data : null, loading: !!q && got.key !== key, err: q ? got.err : '' };
}

/** `version` bumps after the app-wide Sync */
export function BugHeatmapBoard({ version = 0 }: { version?: number }) {
  const [prefs, setPrefsState] = useState<Prefs>(readPrefs);
  const setPrefs = (patch: Partial<Prefs>) => setPrefsState((p) => { const n = { ...p, ...patch }; keepPrefs(n); return n; });
  const [sel, setSel] = useState<Sel>({});
  const [openOnly, setOpenOnly] = useState(false);
  const [issueQ, setIssueQ] = useState('');
  const [issueMax, setIssueMax] = useState(ISSUE_PAGE);
  const [busy, setBusy] = useState(false);
  const [actionErr, setActionErr] = useState('');
  const [showStatus, setShowStatus] = useState(false);
  const [editing, setEditing] = useState(false);
  const [recon, setRecon] = useState<Record<string, BugReconcile | string | 'running'>>({});
  const [tick, setTick] = useState(0); // a sync finished somewhere: every pane re-reads
  useEffect(() => tiny.api.on('bugs-changed', () => setTick((t) => t + 1)), []);

  const base = useMemo(() => ({
    projects: prefs.projects ?? ['*'], year: prefs.year, quarter: prefs.quarter, groupBy: prefs.groupBy, granularity: prefs.granularity,
    priority: prefs.priority, status: prefs.status, severity: prefs.severity,
  }), [prefs]);

  // the four panes, each a query over the same synced data
  const port = usePane({ ...base, level: 'portfolio', scope: {} }, version, tick);
  const vers = usePane(sel.project ? { ...base, level: 'project', scope: { project: sel.project, component: sel.component } } : null, version, tick);
  const first = usePane(sel.project ? { ...base, level: 'project', earliest: true, scope: { project: sel.project, component: sel.component } } : null, version, tick);
  const byFirst = !!(sel.version && sel.earliest) || undefined;
  const comps = usePane({ ...base, level: 'component', earliest: byFirst, scope: { project: sel.project, version: sel.version, col: sel.col } }, version, tick);
  const bugs = usePane({ ...base, level: 'issues', earliest: byFirst, scope: { project: sel.project, version: sel.version, component: sel.component, col: sel.col, open: openOnly || undefined } }, version, tick);

  const data = port.data;
  const pv = data?.view;
  const enabled = useMemo(() => (data?.registry.projects ?? []).filter((p) => p.enabled), [data]);
  const selected = prefs.projects === null ? enabled.map((p) => p.key) : prefs.projects.filter((k) => enabled.some((p) => p.key === k));
  const site = data?.jiraSite ?? null;
  const nameOf = (k: string) => data?.registry.projects.find((p) => p.key === k)?.name ?? k;
  const statusOf = new Map((data?.projects ?? []).map((p) => [p.key, p]));
  const syncing = !!data?.syncing || busy;
  const openJql = (jql: string) => { if (site) openUrl(`https://${site}/issues/?jql=${encodeURIComponent(jql)}`); };

  // selection changes never move the page; they only narrow the panes
  const pick = (next: Sel) => { setSel(next); setIssueMax(ISSUE_PAGE); };
  const same = (a: Sel, b: Sel) => a.project === b.project && a.version === b.version && a.component === b.component && a.col === b.col && !!a.earliest === !!b.earliest;
  /** pick `next`; picking exactly what is already picked clears `part` (what the click was about) instead */
  const toggle = (next: Sel, part: keyof Sel | 'all') => {
    if (!same(next, sel)) return pick(next);
    pick(part === 'all' ? {} : part === 'project' ? { col: next.col } : part === 'version' ? { ...next, version: undefined, earliest: undefined } : { ...next, [part]: undefined });
  };
  /** a different project drops what was picked inside the old one */
  const withProject = (project: string | undefined, rest: Sel = {}): Sel => (project === sel.project ? { ...sel, ...rest, project } : { project, ...rest });
  const colAt = (v: HeatView | undefined, ci: number | null) => (v && ci !== null ? v.columns[ci]?.id : undefined);

  // Esc: drop the last thing picked
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || editing || showStatus || (e.target as HTMLElement)?.closest?.('input, textarea, [role="listbox"]')) return;
      setSel((s) => (s.component ? { ...s, component: undefined } : s.version ? { ...s, version: undefined, earliest: undefined } : s.col ? { ...s, col: undefined } : {}));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, showStatus]);

  // portfolio clicks: select, by what its rows are
  const onPortCell = (r: HeatRow, ci: number) => {
    const col = colAt(pv, ci);
    if (pv!.rowDim === 'project') toggle(withProject(r.project, { col }), 'all');
    else if (pv!.rowDim === 'version') toggle(withProject(r.project, { version: r.label, col, earliest: undefined }), 'col');
    else toggle(withProject(r.project, { component: r.label, col }), 'col');
  };
  const onPortRow = (r: HeatRow) => {
    if (pv!.rowDim === 'project') toggle({ project: r.project }, 'all');
    else if (pv!.rowDim === 'version') toggle(withProject(r.project, { version: r.label, col: undefined, earliest: undefined }), 'version');
    else toggle(withProject(r.project, { component: r.label, col: undefined }), 'component');
  };
  const onPortTotal = (ci: number | null) => { const col = colAt(pv, ci); pick(!sel.project && sel.col === col ? {} : { col }); };
  const portSelRow = !sel.project ? null : pv?.rowDim === 'project' ? sel.project
    : pv?.rowDim === 'version' ? (sel.version && !sel.earliest ? rowId(sel.project, sel.version) : null) : (sel.component ? rowId(sel.project, sel.component) : null);
  const colIndex = (v: HeatView | undefined) => (v && sel.col ? v.columns.findIndex((c) => c.id === sel.col) : -1);
  const portCol = colIndex(pv);

  // versions pane
  const vv = vers.data?.view;
  const vCol = colIndex(vv);
  const onVerCell = (r: HeatRow, ci: number) => toggle({ ...sel, version: r.label, col: colAt(vv, ci), earliest: undefined }, 'version');
  const onVerRow = (r: HeatRow) => toggle({ ...sel, version: r.label, col: undefined, earliest: undefined }, 'version');
  // earliest-affected-version tab
  const verTab = prefs.verTab === 'earliest' ? 'earliest' : 'all';
  /** a version picked in the other tab is counted differently, so switching drops it */
  const pickVerTab = (t: 'all' | 'earliest') => {
    if (t === verTab) return;
    setPrefs({ verTab: t });
    if (sel.version && !!sel.earliest !== (t === 'earliest')) pick({ ...sel, version: undefined, earliest: undefined });
  };
  const fv = first.data?.view;
  const fCol = colIndex(fv);
  const onFirstCell = (r: HeatRow, ci: number) => toggle({ ...sel, version: r.label, col: colAt(fv, ci), earliest: true }, 'version');
  const onFirstRow = (r: HeatRow) => toggle({ ...sel, version: r.label, col: undefined, earliest: true }, 'version');

  // actions
  const sync = async (full = false, projects?: string[]) => {
    setBusy(true); setActionErr('');
    try { await api.syncBugHeatmap(projects, full); } catch (e: any) { setActionErr(String(e?.message ?? e)); }
    finally { setBusy(false); }
  };
  const reconcile = async (key: string) => {
    setRecon((r) => ({ ...r, [key]: 'running' }));
    try { const r = await api.reconcileBugHeatmap(key, prefs.year); setRecon((x) => ({ ...x, [key]: r })); }
    catch (e: any) { setRecon((x) => ({ ...x, [key]: String(e?.message ?? e) })); }
  };
  const exportAs = async (what: 'heatmap' | 'bugs', kind: 'csv' | 'xlsx') => {
    const q: HeatQuery = what === 'heatmap' ? { ...base, level: 'portfolio', scope: {} } : { ...base, level: 'issues', earliest: byFirst, scope: { project: sel.project, version: sel.version, component: sel.component, col: sel.col, open: openOnly || undefined } };
    const path = await tiny.dialog.saveFile({ types: [kind], name: `customer-${what === 'heatmap' ? 'bug-heatmap' : 'bugs'}-${prefs.year}${prefs.quarter ? '-Q' + prefs.quarter : ''}` });
    if (!path) return;
    try { await api.exportBugHeatmap(q, kind, path); } catch (e: any) { setActionErr(String(e?.message ?? e)); }
  };
  const toggleProject = (k: string) => {
    const cur = new Set(selected);
    if (cur.has(k)) { cur.delete(k); if (sel.project === k) pick({}); } else cur.add(k);
    const list = enabled.map((p) => p.key).filter((x) => cur.has(x));
    setPrefs({ projects: list.length === enabled.length ? null : list });
  };

  const filters = pv ? [
    { key: 'priority' as const, label: 'Priority', opts: pv.facets.priority },
    { key: 'status' as const, label: 'Status', opts: pv.facets.status },
    ...(pv.facets.severity.length || prefs.severity.length ? [{ key: 'severity' as const, label: 'Severity', opts: pv.facets.severity }] : []),
  ] : [];
  const filtering = prefs.priority.length + prefs.status.length + prefs.severity.length > 0;
  const years = pv?.years ?? [THIS_YEAR];
  const attention = (data?.projects ?? []).filter((p) => p.enabled && selected.includes(p.key) && (p.state === 'error' || p.configError || p.inJira === false));
  const unloaded = selected.filter((k) => !statusOf.get(k)?.lastOkAt);
  const asOf = (data?.projects ?? []).filter((p) => p.enabled && selected.includes(p.key)).map((p) => p.lastOkAt).filter((x): x is string => !!x).sort()[0] ?? null;

  const issues: IssueRow[] = useMemo(() => {
    const all = bugs.data?.view.issues ?? [];
    const t = issueQ.trim().toLowerCase();
    return t ? all.filter((i) => `${i.key} ${i.summary} ${i.status} ${i.priority ?? ''} ${i.versions.join(' ')} ${i.components.join(' ')}`.toLowerCase().includes(t)) : all;
  }, [bugs.data, issueQ]);
  const hasSeverity = !!bugs.data?.view.facets.severity.length;

  // the selection as chips (each removable) — what every pane on the right is narrowed to
  const chips: { label: string; title: string; clear: () => void }[] = [
    ...(sel.project ? [{ label: nameOf(sel.project), title: 'Project', clear: () => pick({ col: sel.col }) }] : []),
    ...(sel.col ? [{ label: colLabel(sel.col), title: prefs.quarter ? 'Month' : 'Quarter', clear: () => pick({ ...sel, col: undefined }) }] : []),
    ...(sel.version ? [{ label: sel.version, title: sel.earliest ? (prefs.granularity === 'family' ? 'Earliest version family' : 'Earliest affected version') : prefs.granularity === 'family' ? 'Version family' : 'Affected version', clear: () => pick({ ...sel, version: undefined, earliest: undefined }) }] : []),
    ...(sel.component ? [{ label: sel.component, title: 'Component', clear: () => pick({ ...sel, component: undefined }) }] : []),
  ];
  const period = `${prefs.year}${prefs.quarter ? ` · Q${prefs.quarter}` : ''}`;

  return (
    <div className="cap-wrap rel-board bq-board">
      {/* ── controls: one compact block that never changes height ── */}
      <div className="bq-controls" data-nocopy>
        <div className="row wrap bq-projects">
          <span className="small muted">Projects</span>
          {enabled.map((p) => (
            <label key={p.key} className={'bq-proj' + (selected.includes(p.key) ? ' on' : '')} title={`${p.name} (${p.key})`}>
              <input type="checkbox" checked={selected.includes(p.key)} onChange={() => toggleProject(p.key)} />
              <StateDot s={statusOf.get(p.key)} /> {p.name}
            </label>
          ))}
          {enabled.length > 0 && <span className="bq-allnone">
            <button type="button" className="link small" onClick={() => setPrefs({ projects: null })} disabled={selected.length === enabled.length}>All</button>
            <button type="button" className="link small" onClick={() => { setPrefs({ projects: [] }); pick({}); }} disabled={!selected.length}>None</button>
          </span>}
          <div className="spacer" />
          <span className="small muted" title="The oldest successful sync among the selected projects">{syncing ? 'Syncing…' : asOf ? `Data as of ${fmtAgo(asOf)}` : 'Not synced yet'}</span>
          {attention.length > 0 && <button type="button" className="link small warn-text" onClick={() => setShowStatus(true)}>{attention.map((p) => p.name).join(', ')} need{attention.length === 1 ? 's' : ''} attention</button>}
          <button type="button" className="link small" onClick={() => setShowStatus(true)}>Sync status</button>
          <button type="button" onClick={() => void sync(false)} disabled={syncing || !site} title="Fetch what changed in Jira since the last sync (every project on its own)">{syncing ? 'Syncing…' : 'Refresh'}</button>
        </div>
        <div className="row wrap">
          <Select<number> value={prefs.year} onChange={(year) => { setPrefs({ year }); pick({ ...sel, col: undefined }); }}
            options={years.map((y) => ({ value: y, label: String(y) }))} title="Reporting year" />
          <Select<number> value={prefs.quarter} onChange={(quarter) => { setPrefs({ quarter }); pick({ ...sel, col: undefined }); }} title="One quarter shows its months as columns"
            options={[{ value: 0, label: 'All quarters' }, ...[1, 2, 3, 4].map((n) => ({ value: n, label: `Q${n} (by month)` }))]} />
          <span className="bq-sep" />
          <span className="small muted">Rows</span>
          <div className="seg" role="group" aria-label="Heatmap rows">
            {(['project', 'version', 'component'] as const).map((g) => (
              <button key={g} type="button" className={'chip' + (prefs.groupBy === g ? ' on' : '')} onClick={() => setPrefs({ groupBy: g })}>{g === 'project' ? 'Projects' : g === 'version' ? 'Versions' : 'Components'}</button>
            ))}
          </div>
          <div className="seg" role="group" aria-label="Version granularity">
            <button type="button" className={'chip' + (prefs.granularity === 'family' ? ' on' : '')} onClick={() => { setPrefs({ granularity: 'family' }); pick({ ...sel, version: undefined }); }} title="Each project's own grouping rule (e.g. LP: 7.11.0, 7.11.2.0 → 7.11)">Version family</button>
            <button type="button" className={'chip' + (prefs.granularity === 'exact' ? ' on' : '')} onClick={() => { setPrefs({ granularity: 'exact' }); pick({ ...sel, version: undefined }); }} title="Every Jira version on its own">Exact version</button>
          </div>
          <span className="bq-sep" />
          {filters.map((f) => (
            <MultiSelect key={f.key} label={f.label} width={200} search={f.opts.length > 8} value={prefs[f.key]} onChange={(x) => setPrefs({ [f.key]: x })}
              options={[...f.opts.map((o) => ({ value: o.value, label: o.value, hint: String(o.n) })), ...prefs[f.key].filter((x) => !f.opts.some((o) => o.value === x)).map((x) => ({ value: x, label: x, hint: '0' }))]} />
          ))}
          {filtering && <button type="button" className="link small" onClick={() => setPrefs({ priority: [], status: [], severity: [] })}>Clear filters</button>}
          <div className="spacer" />
          <Select<string> value="" onChange={(v) => { const [w, k] = v.split(':') as ['heatmap' | 'bugs', 'csv' | 'xlsx']; void exportAs(w, k); }} display={<span>Export</span>} title="Download as CSV or Excel"
            options={[{ value: 'heatmap:csv', label: 'Heatmap · CSV' }, { value: 'heatmap:xlsx', label: 'Heatmap · Excel' }, { value: 'bugs:csv', label: 'Bugs in selection · CSV' }, { value: 'bugs:xlsx', label: 'Bugs in selection · Excel' }]} />
          <button type="button" className="link small" onClick={() => setEditing(true)} title="Projects, customer-reported criteria, version grouping">Configure…</button>
        </div>
      </div>

      {(actionErr || port.err) && <div className="banner bq-err">{actionErr || port.err}</div>}
      {data && !site && <div className="banner bq-err">Connect Jira in Settings to sync. Previously synced data is still shown.</div>}

      {!data ? <div className="empty">{port.err || 'Loading…'}</div>
        : !selected.length ? <div className="empty">Pick at least one project above.</div>
        : (
        <div className="bq-split">
          {/* ── left: the portfolio, always on screen ── */}
          <section className="rel-card bq-port" data-copy>
            <header className="rel-card-h">
              <h3>Customer-reported bugs</h3><span className="muted small">{period}{filtering ? ' · filtered' : ''}</span><div className="spacer" />
              {pv?.jql && site && <button type="button" className="link small" onClick={() => openJql(pv.jql!)} title={pv.jql}>Jira ↗</button>}
            </header>
            <Heatmap columns={pv!.columns} rows={pv!.rows} totals={pv!.totals} max={pv!.max} dim={port.loading}
              rowHead={pv!.rowDim === 'project' ? 'Project' : pv!.rowDim === 'version' ? (prefs.granularity === 'family' ? 'Version family' : 'Version') : 'Component'}
              showProject={pv!.rowDim !== 'project' && selected.length > 1}
              selRow={portSelRow} selCol={portCol >= 0 ? portCol : null} selTotal={!sel.project && portCol >= 0}
              onCell={onPortCell} onRow={onPortRow} onTotal={onPortTotal} openJql={openJql}
              rowBadge={(r) => { const s = statusOf.get(r.project); return pv!.rowDim === 'project' && s && (s.state === 'error' || s.configError || s.inJira === false)
                ? <button type="button" className="bq-badge" title={s.inJira === false ? `${s.key} not found in Jira` : s.configError ?? `Sync failed: ${s.error}`} onClick={(e) => { e.stopPropagation(); setShowStatus(true); }}>!</button> : null; }}
              empty={unloaded.length === selected.length ? 'Nothing synced yet — press Refresh.' : 'No customer-reported bugs.'} />
            <p className="muted small bq-hint">
              {unloaded.length > 0 ? <>{unloaded.map(nameOf).join(', ')} not synced yet: “–” is data not loaded, not zero. </> : null}
              Click a cell, row or total to focus the panes on the right. Distinct bugs: one bug in two rows counts once in totals.
            </p>
          </section>

          {/* ── right: everything narrowed to the selection ── */}
          <div className="bq-detail">
            <div className="row wrap bq-focus" data-nocopy>
              <span className="small muted">Showing</span>
              {chips.length ? chips.map((c) => (
                <span key={c.title} className="bq-chip" title={c.title}>
                  <span className="muted small">{c.title}</span> {c.label}
                  <button type="button" onClick={c.clear} aria-label={`Clear ${c.title.toLowerCase()}`} title={`Clear ${c.title.toLowerCase()}`}>×</button>
                </span>
              )) : <span className="small">all selected projects · {period}</span>}
              {chips.length > 0 && <button type="button" className="link small" onClick={() => pick({})} title="Clear the selection (Esc steps back one)">Clear</button>}
            </div>

            {sel.project && (
              <section className="rel-card" data-copy>
                <header className="rel-card-h">
                  <h3>{nameOf(sel.project)} · {verTab === 'earliest' ? 'earliest affected version' : 'affected versions'}</h3>
                  <span className="muted small">{sel.component ? `with component ${sel.component} · ` : ''}click a version to see its components and bugs</span>
                </header>
                <div className="rs-tabs bq-vtabs" role="tablist" aria-label="How versions are counted" data-nocopy>
                  <button type="button" role="tab" aria-selected={verTab === 'all'} className={'rs-tab' + (verTab === 'all' ? ' on' : '')} onClick={() => pickVerTab('all')}
                    title="A bug that affects several versions is counted in each of them">Affected versions</button>
                  <button type="button" role="tab" aria-selected={verTab === 'earliest'} className={'rs-tab' + (verTab === 'earliest' ? ' on' : '')} onClick={() => pickVerTab('earliest')}
                    title="Each bug counted once, under the oldest version it affects">Earliest affected version</button>
                </div>
                {verTab === 'all' ? (
                  <div role="tabpanel" aria-label="Affected versions">
                    {!vv ? <p className="muted small">Loading…</p> : (
                      <Heatmap compact columns={vv.columns} rows={vv.rows} totals={vv.totals} max={vv.max} dim={vers.loading}
                        rowHead={prefs.granularity === 'family' ? 'Version family' : 'Version'} showProject={false}
                        selRow={sel.version && !sel.earliest ? rowId(sel.project, sel.version) : null} selCol={vCol >= 0 && !sel.earliest ? vCol : null}
                        onCell={onVerCell} onRow={onVerRow} openJql={openJql} empty="No customer bugs for this project here." />
                    )}
                    <p className="muted small bq-hint">A bug that affects several versions is counted in each of them, so rows can add up to more than the total.</p>
                  </div>
                ) : (
                  <div role="tabpanel" aria-label="Earliest affected version">
                    {!fv ? <p className="muted small">Loading…</p> : (
                      <Heatmap compact columns={fv.columns} rows={fv.rows} totals={fv.totals} max={fv.max} dim={first.loading}
                        rowHead={prefs.granularity === 'family' ? 'Earliest family' : 'Earliest version'} showProject={false}
                        selRow={sel.version && sel.earliest ? rowId(sel.project, sel.version) : null} selCol={fCol >= 0 && sel.earliest ? fCol : null}
                        onCell={onFirstCell} onRow={onFirstRow} openJql={openJql} empty="No customer bugs for this project here." />
                    )}
                    <p className="muted small bq-hint">Each bug counts once, under the oldest version it affects: a bug on 7.9.x, 7.10.x and 7.11.x sits under 7.9 only. Rows add up to the total. Jira links leave out bugs that also hit an older version.</p>
                  </div>
                )}
              </section>
            )}

            <section className="rel-card" data-copy>
              <header className="rel-card-h">
                <h3>Components</h3>
                <span className="muted small">{sel.component ? 'click it again to clear' : 'click one to see its bugs'}</span>
              </header>
              <ComponentBars view={comps.data?.view ?? null} dim={comps.loading} selected={sel.component && sel.project ? rowId(sel.project, sel.component) : null}
                multi={!sel.project && selected.length > 1} openJql={openJql}
                onPick={(r) => pick(sel.component === r.label && sel.project === r.project ? { ...sel, component: undefined } : withProject(r.project, { component: r.label, col: sel.col, version: r.project === sel.project ? sel.version : undefined }))} />
            </section>

            <section className="rel-card" data-copy>
              <header className="rel-card-h">
                <h3>{bugs.data ? `${issues.length}${issueQ ? ` of ${bugs.data.view.issues.length}` : ''} bug${issues.length === 1 ? '' : 's'}` : 'Bugs'}</h3>
                <div className="seg" role="group" aria-label="Which bugs">
                  <button type="button" className={'chip' + (!openOnly ? ' on' : '')} onClick={() => setOpenOnly(false)}>All</button>
                  <button type="button" className={'chip' + (openOnly ? ' on' : '')} onClick={() => setOpenOnly(true)}>Open</button>
                </div>
                <div className="spacer" />
                <input className="narrow-input" placeholder="Search bugs" value={issueQ} onChange={(e) => { setIssueQ(e.target.value); setIssueMax(ISSUE_PAGE); }} aria-label="Search these bugs" />
                {bugs.data?.view.jql && site && <button type="button" className="link small" onClick={() => openJql(bugs.data!.view.jql!)} title={bugs.data.view.jql}>Jira ↗</button>}
                {bugs.data?.view.jql && <button type="button" className="link small" onClick={() => void navigator.clipboard?.writeText(bugs.data!.view.jql!).catch(() => {})} title="Copy the JQL for exactly these bugs">Copy JQL</button>}
              </header>
              <div className={'rel-scroll bq-bugs' + (bugs.loading ? ' hm-dim' : '')}>
                <table className="ov-mini rel-tbl bq-issues">
                  <thead><tr><th>Key</th><th>Summary</th><th>Status</th><th>Priority</th>{hasSeverity && <th>Severity</th>}<th>Date</th>{!sel.version && <th>Versions</th>}{!sel.component && <th>Components</th>}</tr></thead>
                  <tbody>
                    {issues.slice(0, issueMax).map((i) => (
                      <tr key={i.key} className="bq-issue" tabIndex={0} title={`Open ${i.key} in Jira`}
                        onClick={() => site && openUrl(`https://${site}/browse/${encodeURIComponent(i.key)}`)}
                        onKeyDown={(e) => { if (e.key === 'Enter' && site) openUrl(`https://${site}/browse/${encodeURIComponent(i.key)}`); }}>
                        <td className="mono small nowrap"><span className="jira-link">{i.key}</span></td>
                        <td className="rel-sum" title={i.summary}>{i.summary}</td>
                        <td className="small nowrap"><span className={'bq-cat ' + i.cat}>{i.status}</span></td>
                        <td className="small">{i.priority ?? <span className="muted">—</span>}</td>
                        {hasSeverity && <td className="small">{i.severity ?? <span className="muted">—</span>}</td>}
                        <td className="small nowrap">{fmtShort(i.date)}</td>
                        {!sel.version && <td className="small bq-list" title={i.versions.join(', ')}>{i.versions.join(', ') || <span className="muted">—</span>}</td>}
                        {!sel.component && <td className="small bq-list" title={i.components.join(', ')}>{i.components.join(', ') || <span className="muted">—</span>}</td>}
                      </tr>
                    ))}
                    {bugs.data && !issues.length && <tr><td colSpan={8} className="muted small">{issueQ ? 'No bug matches the search.' : 'No bugs in this selection.'}</td></tr>}
                  </tbody>
                </table>
                {issues.length > issueMax && <button type="button" className="link small bq-more" onClick={() => setIssueMax((m) => m + ISSUE_PAGE * 4)}>Show {Math.min(ISSUE_PAGE * 4, issues.length - issueMax)} more of {issues.length - issueMax}</button>}
              </div>
            </section>
          </div>
        </div>
      )}

      <p className="muted small">
        Customer-reported = each project's criteria in Configure… (default: Bug with Zendesk Ticket Count &gt; 0, Snyk-filed bugs left out), placed by {data?.registry.defaults.dateField ?? 'created'} date.
        Synced from Jira {data?.registry.defaults.refreshMinutes ? `every ${data.registry.defaults.refreshMinutes} min` : 'on demand'}; ↗ opens exactly those bugs in Jira. Esc steps the selection back.
      </p>

      {showStatus && data && <SyncSheet projects={data.projects} year={prefs.year} recon={recon} onReconcile={reconcile} onSync={(k, full) => void sync(full, k ? [k] : undefined)}
        syncing={syncing} openJql={openJql} site={site} onClose={() => setShowStatus(false)} />}
      {editing && <RegistryEditor onClose={() => setEditing(false)} onSaved={() => { setEditing(false); pick({}); setTick((t) => t + 1); }} />}
    </div>
  );
}

/** components as ranked bars (bugs, with the open share darker); one click selects */
function ComponentBars({ view, dim, selected, multi, onPick, openJql }: {
  view: HeatView | null; dim: boolean; selected: string | null; multi: boolean;
  onPick: (r: HeatRow) => void; openJql: (jql: string) => void;
}) {
  const [all, setAll] = useState(false);
  if (!view) return <p className="muted small">Loading…</p>;
  if (!view.rows.length) return <p className="muted small">No bugs in this selection.</p>;
  const max = Math.max(1, ...view.rows.map((r) => r.cells[0].value ?? 0));
  const LIMIT = 12;
  // one picked: show just it (the bugs below are what matters now); otherwise the top 12
  const picked = selected ? view.rows.filter((r) => r.id === selected) : [];
  const shown = all ? view.rows : picked.length ? picked : view.rows.slice(0, LIMIT);
  return (
    <div className={'bq-bars' + (dim ? ' hm-dim' : '')}>
      {shown.map((r) => {
        const n = r.cells[0].value ?? 0, open = r.cells[1].value ?? 0;
        return (
          <div key={r.id} className={'bq-bar' + (r.id === selected ? ' on' : '') + (selected && r.id !== selected ? ' off' : '')} role="button" tabIndex={0} aria-pressed={r.id === selected}
            onClick={() => onPick(r)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(r); } }}
            title={`${r.projectName} · ${r.label}: ${n} bugs, ${open} open`}>
            <span className="bq-bar-l">{r.label}{multi && <span className="muted small"> · {r.projectName}</span>}</span>
            <span className="bq-bar-t"><span className="bq-bar-f" style={{ width: `${(n / max) * 100}%` }}><span className="bq-bar-o" style={{ width: n ? `${(open / n) * 100}%` : 0 }} /></span></span>
            <span className="bq-bar-n"><b>{n}</b> <span className="muted small">{open} open</span></span>
            <span className="bq-bar-j">{r.cells[0].jql && <button type="button" className="link small" tabIndex={-1} title="Open these bugs in Jira" onClick={(e) => { e.stopPropagation(); openJql(r.cells[0].jql!); }}>↗</button>}</span>
            {r.severities && <SeverityGrid r={r} openJql={openJql} />}
          </div>
        );
      })}
      {(picked.length ? view.rows.length > 1 : view.rows.length > LIMIT) && (
        <button type="button" className="link small bq-bars-more" onClick={() => setAll(!all)}>
          {all ? (picked.length ? 'Show only the picked one' : 'Show top 12') : picked.length ? `Show all ${view.rows.length} components` : `Show all ${view.rows.length}`}
        </button>
      )}
    </div>
  );
}

/** one component's bugs: severity (rows, most severe first) × quarter or month (columns); each count opens those bugs in Jira */
function SeverityGrid({ r, openJql }: { r: HeatRow; openJql: (jql: string) => void }) {
  const sev = r.severities!;
  const max = Math.max(1, ...sev.flatMap((s) => s.cols.map((c) => c.n)));
  const cell = (n: number, jql: string | null, title: string, shade: boolean) => (
    <td>
      {n ? (
        <button type="button" className="bq-sg-n" disabled={!jql} tabIndex={-1} title={title + (jql ? ' — open in Jira' : '')}
          style={shade ? { background: `color-mix(in srgb, var(--heat) ${Math.round(8 + (n / max) * 42)}%, transparent)` } : undefined}
          onClick={(e) => { e.stopPropagation(); if (jql) openJql(jql); }}>{n}</button>
      ) : <span className="muted">·</span>}
    </td>
  );
  return (
    <table className="bq-sg" onClick={(e) => e.stopPropagation()}>
      <thead><tr><th />{sev[0].cols.map((c) => <th key={c.id}>{c.label}</th>)}<th>Total</th></tr></thead>
      <tbody>
        {sev.map((s) => (
          <tr key={s.severity}>
            <th scope="row"><span className={'bq-sev-d bq-sev-' + (s.rank > 4 ? (s.rank === 99 ? 'none' : 'x') : s.rank)} aria-hidden="true" />{s.severity}</th>
            {s.cols.map((c) => <Fragment key={c.id}>{cell(c.n, c.jql, `${r.label} · ${s.severity} · ${c.label}: ${c.n} bug${c.n === 1 ? '' : 's'}`, true)}</Fragment>)}
            {cell(s.n, s.jql, `${r.label} · ${s.severity}: ${s.n} bug${s.n === 1 ? '' : 's'}, ${s.open} open`, false)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SyncSheet({ projects, year, recon, onReconcile, onSync, syncing, openJql, site, onClose }: {
  projects: BugProjectStatus[]; year: number; recon: Record<string, BugReconcile | string | 'running'>;
  onReconcile: (k: string) => void; onSync: (k: string | null, full: boolean) => void; syncing: boolean; openJql: (j: string) => void; site: string | null; onClose: () => void;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet wide" role="dialog" aria-modal="true" aria-labelledby="bq-sync-title">
        <div className="row bq-sheet-h"><h2 id="bq-sync-title">Sync status</h2><div className="spacer" />
          <button type="button" className="link small" onClick={() => onSync(null, true)} disabled={syncing || !site} title="Re-read every project's bugs from scratch (drops bugs that no longer match)">Full resync</button>
          <button type="button" onClick={onClose}>Done</button>
        </div>
        <p className="muted small">Each project syncs on its own; a failure keeps that project's last good data. Reconcile counts the year's bugs in Jira and compares.</p>
        <div className="rel-scroll"><table className="ov-mini rel-tbl">
          <thead><tr><th>Project</th><th>State</th><th className="num">Bugs</th><th>Data as of</th><th>Last full</th><th className="num">Took</th><th>In Jira</th><th>Reconcile {year}</th><th /></tr></thead>
          <tbody>
            {projects.map((p) => {
              const r = recon[p.key];
              return (
                <tr key={p.key} className={p.enabled ? undefined : 'muted'}>
                  <td className="nowrap">{p.name} <span className="muted small">{p.key}</span></td>
                  <td className="small"><StateDot s={p} /> {!p.enabled ? 'disabled' : p.state === 'error' ? <span className="warn-text">failed</span> : p.state === 'never' ? 'not synced' : p.state}
                    {p.incomplete && <span className="warn-text" title="Hit the per-project cap: counts are partial"> · partial</span>}
                    {p.state === 'error' && p.error && <div className="warn-text small">{p.error}</div>}</td>
                  <td className="num small">{p.issues ?? '—'}</td>
                  <td className="small" title={p.lastOkAt ?? ''}>{p.lastOkAt ? fmtAgo(p.lastOkAt) : '—'}</td>
                  <td className="small" title={p.lastFullAt ?? ''}>{p.lastFullAt ? fmtAgo(p.lastFullAt) : '—'}</td>
                  <td className="num small">{p.durationMs !== null ? `${(p.durationMs / 1000).toFixed(1)} s` : '—'}</td>
                  <td className="small">{p.inJira === null ? <span className="muted">not checked</span> : p.inJira ? (p.jiraName ?? 'yes') : <span className="warn-text">not found</span>}{p.configError && <div className="warn-text">{p.configError}</div>}</td>
                  <td className="small">
                    {r === 'running' ? 'checking…'
                      : typeof r === 'string' ? <span className="warn-text">{r}</span>
                      : r ? <span className={r.jira === r.local ? 'ok-text' : 'warn-text'} title={[r.missing.length ? `Missing here: ${r.missing.join(', ')}` : '', r.extra.length ? `Not in Jira: ${r.extra.join(', ')}` : ''].filter(Boolean).join('\n')}>
                          {r.jira === r.local ? `✓ ${r.local} = Jira` : `${r.local} here vs ${r.jira} in Jira`}{r.missingCount + r.extraCount > 0 && ` (${r.missingCount} missing, ${r.extraCount} extra)`}
                        </span>
                      : null}
                    {r && typeof r === 'object' && <button type="button" className="link small" onClick={() => openJql(r.jql)}>↗</button>}
                  </td>
                  <td className="small nowrap">
                    {p.enabled && <button type="button" className="link small" onClick={() => onReconcile(p.key)} disabled={!site || r === 'running'}>Reconcile</button>}
                    {p.enabled && <button type="button" className="link small" onClick={() => onSync(p.key, false)} disabled={syncing || !site}>Sync</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </div>
    </div>
  );
}

/** the project registry as JSON, plus Jira's projects to add from (and to check keys against) */
function RegistryEditor({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [jira, setJira] = useState<{ projects: { key: string; name: string }[]; error: string | null } | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    void api.getBugRegistry().then((r) => setText(r.text)).catch((e) => setErr(String(e?.message ?? e)));
    void api.discoverBugProjects().then(setJira).catch((e) => setJira({ projects: [], error: String(e?.message ?? e) }));
  }, []);
  const parsed = useMemo(() => { try { return text ? JSON.parse(text) : null; } catch { return null; } }, [text]);
  const listed = new Set<string>((parsed?.projects ?? []).map((p: any) => String(p?.key ?? '').toUpperCase()));
  const add = (p: { key: string; name: string }) => {
    if (!parsed) { setErr('Fix the JSON first.'); return; }
    const next = { ...parsed, projects: [...(Array.isArray(parsed.projects) ? parsed.projects : []), { key: p.key, name: p.name, enabled: true }] };
    setText(JSON.stringify(next, null, 2) + '\n');
  };
  const save = async () => {
    if (text === null) return;
    setSaving(true); setErr('');
    try { await api.saveBugRegistry(text); onSaved(); } catch (e: any) { setErr(String(e?.message ?? e)); } finally { setSaving(false); }
  };
  const unknown = jira && !jira.error ? [...listed].filter((k) => k && !jira.projects.some((p) => p.key === k)) : [];
  const shown = (jira?.projects ?? []).filter((p) => !q || `${p.key} ${p.name}`.toLowerCase().includes(q.toLowerCase())).slice(0, 60);
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet wide bq-editor" role="dialog" aria-modal="true" aria-labelledby="bq-ed-title">
        <h2 id="bq-ed-title">Customer-bug projects</h2>
        <p className="muted small">
          One entry per Jira project; anything left out falls back to <code>defaults</code>. Per project: <code>name</code>, <code>enabled</code>, <code>issueTypes</code>,
          {' '}<code>customerReported</code> (field + operator + value; a list is ANDed; operators &gt; &gt;= &lt; &lt;= = != in, not in, is empty, is not empty),
          {' '}<code>versionGrouping</code> (exact, major_minor, major, or regex with a <code>pattern</code>), <code>componentGrouping.map</code> (rename / merge components),
          {' '}<code>exclude</code> (labels, version and component patterns), <code>severityField</code>, <code>dateField</code> (created, resolved, updated).
          Defaults also set <code>historyYears</code> and <code>refreshMinutes</code>. Field names are looked up in Jira, so custom field ids never need typing.
        </p>
        <div className="bq-ed-grid">
          <textarea className="bq-json" value={text ?? 'Loading…'} onChange={(e) => setText(e.target.value)} spellCheck={false} disabled={text === null} aria-label="Project registry (JSON)" />
          <div className="bq-jira">
            <div className="row"><b className="small">Jira projects</b><div className="spacer" /><input className="narrow-input" placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter Jira projects" /></div>
            {!jira ? <p className="muted small">Asking Jira…</p> : jira.error ? <p className="warn-text small">{jira.error}</p> : <>
              <p className="muted small">{jira.projects.length} visible to this account.</p>
              {unknown.length > 0 && <p className="warn-text small">Not found in Jira: {unknown.join(', ')}</p>}
              <ul className="bq-jira-list">
                {shown.map((p) => (
                  <li key={p.key}><span className="mono small">{p.key}</span> <span className="small">{p.name}</span>
                    {listed.has(p.key) ? <span className="muted small"> · listed</span> : <button type="button" className="link small" onClick={() => add(p)}>Add</button>}</li>
                ))}
              </ul>
            </>}
          </div>
        </div>
        {!parsed && text !== null && <p className="warn-text small">Not valid JSON yet.</p>}
        {err && <pre className="banner bq-ed-err">{err}</pre>}
        <div className="row">
          <div className="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="button" className="primary" onClick={() => void save()} disabled={saving || !parsed}>{saving ? 'Saving…' : 'Save & sync'}</button>
        </div>
      </div>
    </div>
  );
}
