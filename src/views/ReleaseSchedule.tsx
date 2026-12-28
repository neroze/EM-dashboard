// The Release board's landing view, before any release epic is picked: every
// Guardsix release scheduled this month and next, grouped by product, read
// live from the "Guardsix Release Schedule" Confluence page on every open,
// Refresh and Sync. Read-only; nothing is stored. All page values are
// rendered as text (React), never as HTML.
import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, type RelBugCount, type RelBugLine, type RelBugs, type RelTeamBurn, type RelTeamBurnRelease, type RelCustomerBug, type RelBurn, type RelBurnRow } from '../api.ts';
import { copyList, type Item } from '../copy.ts';
import { fmtAgo, fmtRange, sprintName } from '../format.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { Select } from '../components/Select.tsx';
import { MultiSelect } from '../components/MultiSelect.tsx';
import { BugTrend, type ChartKind } from '../components/BugTrend.tsx';
import { bugLines, bugTrend, statusTrend, filterBugs, filterOptions, groupBugs, keysJql, MAX_SERIES, trendIds, NO_COMPONENT, NO_SPRINT, validFilter, type BugFilter, type BugGroupBy, type FilterOption } from '../bugGroups.ts';
import { Sortable, type SortItem } from '../components/Sortable.tsx';
import { nextSort, sortRows, type SortState, type SortValue } from '../tableSort.ts';
import { assigneesFor, type AssigneeRow } from '../burnGroups.ts';
import { autoLayout, LAYOUT_RESET_EVENT } from '../state/layout.ts';
import { byProduct, currentSprint, projectOf, releaseJiraLink, isPlugin, isShipped, pluginName, monthTotals, monthWindow, parseSchedule, releasesBetween, statusByProduct, statusTone, upcoming, type ScheduleRow, type UpcomingRow, type Which } from '../releaseSchedule.ts';
import type { SprintInfo } from '../types.ts';
import { useUi, type RelTab } from '../state/filters.ts';

/** month choices: two-month pairs, all three, or one month */
type View = 'both' | 'recent' | 'all' | Which;
const VIEW_MONTHS: Record<View, Which[]> = { both: ['this', 'next'], recent: ['last', 'this'], all: ['last', 'this', 'next'], last: ['last'], this: ['this'], next: ['next'] };
const VIEW_KEY = 'leave-radar.schedule.months';
const MONTH_TITLE: Record<Which, string> = { last: 'Last month', this: 'This month', next: 'Next month' };
interface Loaded { rows: ScheduleRow[]; url: string; title: string; fetchedAt: string; site: string; products: { name: string; project: string }[] }
/** how a row opens in Jira: the site and product lines (one per board, set by the schedule) */
type Linker = (r: ScheduleRow) => React.ReactNode;
const NO_LINK: Linker = (r) => r.version;

/** a release's version, linked to Jira: its own issue on the page, else a search for its release epic */
function jiraLinker(site: string, products: Loaded['products']): Linker {
  return (r) => {
    const l = releaseJiraLink(r, site, products);
    const open = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); void tiny.app.shell.open(l.url).catch(() => {}); };
    return (
      <a href={l.url} className="jira-link rs-jira" onClick={open}
        title={l.key ? `Open ${l.key} in Jira` : `Search Jira for the ${r.version} release epic:\n${l.jql}`}>
        {r.version}{l.key ? <span className="muted small"> · {l.key}</span> : null} <span aria-hidden="true" className="rs-jira-ico">↗</span>
      </a>
    );
  };
}

const monFmt = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
/** "2026-12" → "December 2026" */
const monthName = (ym: string) => monFmt.format(new Date(`${ym}-01T00:00:00Z`));
/** "2026-12-07" → "Mon Dec 7" (UTC, so no viewer sees the day before) */
const dayName = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? dayFmt.format(new Date(`${d}T00:00:00Z`)).replace(',', '') : d);
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const PRODUCT_KEY = 'leave-radar.schedule.product';
const SCHEDULE_LAYOUT_ID = 'release.schedule';
/** the dashboard's parts, picked in the sidebar (Readiness › Releases, Capacity, Bugs); each has its own widget grid (and saved layout) */
type RsTab = RelTab;
const RS_TABS: { id: RsTab; label: string; tip: string }[] = [
  { id: 'releases', label: 'Releases', tip: 'The release schedule: months, this sprint, plugins and every product' },
  { id: 'capacity', label: 'Capacity', tip: 'Release capacity burned this quarter: in total, per product and per team' },
  { id: 'bugs', label: 'Bugs', tip: 'This quarter’s bugs: customer-reported, Snyk and internal' },
];
const tabLayoutId = (t: RsTab) => `${SCHEDULE_LAYOUT_ID}.${t}`;
/** this board's widget order and sizes back to default, on every tab (other boards keep theirs) */
function resetScheduleLayout() {
  try {
    for (const id of [SCHEDULE_LAYOUT_ID, ...RS_TABS.map((t) => tabLayoutId(t.id))])
      for (const sfx of ['', ':sizes', ':cols', ':rows']) localStorage.removeItem('layout:' + id + sfx);
  } catch { /* storage unavailable */ }
  window.dispatchEvent(new Event(LAYOUT_RESET_EVENT));
}
const PLUGINS = '__plugins'; // the product picker's "All plugins"
const away = (d: number) => (d === 0 ? 'today' : d === 1 ? 'tomorrow' : d === -1 ? 'yesterday' : d > 0 ? `in ${d} days` : `${-d} days ago`);

/** a widget's details in a panel from the right, 60% of the window (Esc, ×, or a click outside closes it) */
function SidePanel({ title, titleNode, range, className, onClose, children, renaming = false }: { title: React.ReactNode; titleNode?: React.ReactNode; range?: React.ReactNode; className?: string; onClose: () => void; children: React.ReactNode; renaming?: boolean }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    if (!renaming) close.current?.focus(); // opened to rename: the title input has focus
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('keydown', esc); back?.focus?.(); };
  }, []);
  return createPortal(
    <div className="rs-side-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="rs-side" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Widget details'}>
        <div className={'rs-w rs-side-body' + (className ? ' ' + className : '')} data-copy>
          <div className="w-head rs-side-head">
            {titleNode ?? <span className="w-title">{title}</span>}
            {range && <span className="w-range">{range}</span>}
            <span className="rs-head-tools"><CopyButton /><button ref={close} type="button" className="rs-side-x" onClick={onClose} title="Close (Esc)" aria-label="Close">×</button></span>
          </div>
          {children}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

/** custom widget titles, per grid key, per viewer (empty = the built-in title) */
const TITLES_KEY = 'leave-radar.release.titles';
function useCustomTitle(id: string | null): [string | null, (t: string | null) => void] {
  const read = () => { try { return id ? (JSON.parse(localStorage.getItem(TITLES_KEY) ?? '{}') as Record<string, string>)[id] ?? null : null; } catch { return null; } };
  const [t, setT] = useState<string | null>(read);
  useEffect(() => setT(read()), [id]);
  const save = (v: string | null) => {
    const clean = v?.trim().slice(0, 80) || null;
    setT(clean);
    if (!id) return;
    try { const all = JSON.parse(localStorage.getItem(TITLES_KEY) ?? '{}'); if (clean) all[id] = clean; else delete all[id]; localStorage.setItem(TITLES_KEY, JSON.stringify(all)); } catch { /* not remembered */ }
  };
  return [t, save];
}

/** a widget title you can rename: click it, Enter or a click away saves, Esc cancels, empty = the built-in title */
function EditableTitle({ value, builtIn, onSave, editNow = false }: { value: string; builtIn: string; onSave: (t: string | null) => void; editNow?: boolean }) {
  const [editing, setEditing] = useState(editNow);
  const [draft, setDraft] = useState(value);
  const done = useRef(false);
  const start = () => { setDraft(value); done.current = false; setEditing(true); };
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true; setEditing(false);
    if (save) onSave(draft.trim() && draft.trim() !== builtIn ? draft : null);
  };
  if (editing) {
    return (
      <input className="w-title rs-title-input" value={draft} autoFocus maxLength={80} aria-label="Widget title" placeholder={builtIn} data-nocopy
        onChange={(e) => setDraft(e.target.value)} onFocus={(e) => e.target.select()}
        onKeyDown={(e) => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') { e.stopPropagation(); finish(false); } }}
        onBlur={() => finish(true)} onMouseDown={(e) => e.stopPropagation()} />
    );
  }
  return (
    <span className="rs-title">
      <span className="w-title" role="button" tabIndex={0} onClick={start} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); start(); } }}
        title={value === builtIn ? 'Click to rename' : `Renamed from “${builtIn}” — click to rename`}>{value}</span>
    </span>
  );
}

/** the grid key of the widget being rendered: W keeps its open/closed state under it */
const WidgetKey = createContext<string | null>(null);
const OPEN_KEY = 'leave-radar.release.open';
function useOpen(id: string | null): [boolean, (v: boolean) => void] {
  const read = () => { try { return !!id && (JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]') as string[]).includes(id); } catch { return false; } };
  const [open, setState] = useState(read);
  useEffect(() => setState(read()), [id]);
  const set = (v: boolean) => {
    setState(v);
    if (!id) return;
    try { const ids = new Set<string>(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')); if (v) ids.add(id); else ids.delete(id); localStorage.setItem(OPEN_KEY, JSON.stringify([...ids])); } catch { /* not remembered */ }
  };
  return [open, set];
}

/** a sortable column: `value` is what it sorts by (null = no value, always last) */
type SortCol<T> = { key: string; label: React.ReactNode; num?: boolean; /** numeric, but the cell is left-aligned (a bar) */ left?: boolean; title?: string; value: (x: T) => SortValue };
const SORT_KEY = 'leave-radar.release.sort';
/** a widget table's column sort, remembered per widget (its grid key) and table; null = the table's own order */
function useTableSort(table: string): [SortState | null, (key: string, num: boolean) => void] {
  const id = `${useContext(WidgetKey) ?? 'widget'}:${table}`;
  const read = (): SortState | null => { try { const v = JSON.parse(localStorage.getItem(SORT_KEY) ?? '{}')[id]; return v?.key && (v.dir === 'asc' || v.dir === 'desc') ? v : null; } catch { return null; } };
  const [sort, setSort] = useState(read);
  useEffect(() => setSort(read()), [id]);
  const toggle = (key: string, num: boolean) => setSort((cur) => {
    const next = nextSort(cur, key, num);
    try { const all = JSON.parse(localStorage.getItem(SORT_KEY) ?? '{}'); if (next) all[id] = next; else delete all[id]; localStorage.setItem(SORT_KEY, JSON.stringify(all)); } catch { /* not remembered */ }
    return next;
  });
  return [sort, toggle];
}
/** rows in the chosen column's order (unchanged when no column, or an unknown one, is chosen) */
function applySort<T>(rows: readonly T[], cols: SortCol<T>[], sort: SortState | null): T[] {
  const col = sort && cols.find((c) => c.key === sort.key);
  return col ? sortRows(rows, col.value, sort.dir) : [...rows];
}
/** the header row: each label a button that sorts by its column */
function SortHead<T>({ cols, sort, onSort }: { cols: (SortCol<T> | false)[]; sort: SortState | null; onSort: (key: string, num: boolean) => void }) {
  return (
    <thead><tr>{cols.filter((c): c is SortCol<T> => !!c).map((c) => {
      const on = sort?.key === c.key;
      return (
        <th key={c.key} className={c.num && !c.left ? 'num' : undefined} title={c.title} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
          <button type="button" className={'rs-colsort' + (on ? ' on' : '')} onClick={() => onSort(c.key, !!c.num)}
            title={(c.title ? c.title + '\n' : '') + (on ? (sort.dir === (c.num ? 'desc' : 'asc') ? 'Click to reverse' : 'Click for the original order') : 'Sort by this column')}>
            {c.label}<span className="rs-colsort-ind" aria-hidden="true">{on ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
          </button>
        </th>
      );
    })}</tr></thead>
  );
}
/** shared columns for the release-schedule tables */
const REL_COLS = {
  date: { key: 'date', label: 'Date', value: (r: ScheduleRow) => r.release_date || null },
  sprint: { key: 'sprint', label: 'Sprint', value: (r: ScheduleRow) => (r.sprint === 'No sprint set' ? null : r.sprint) },
  product: { key: 'product', label: 'Product', value: (r: ScheduleRow) => r.product },
  deployment: { key: 'deployment', label: 'Cloud / On-prem', value: (r: ScheduleRow) => r.deployment || null },
  version: { key: 'version', label: 'Version', value: (r: ScheduleRow) => r.version || null },
  status: { key: 'status', label: 'Status', value: (r: ScheduleRow) => r.status || null },
} satisfies Record<string, SortCol<ScheduleRow>>;

/** a widget in the other dashboards' style: title + range + Copy, a big count, then the list.
 *  On the grid (a WidgetKey) it has a Count | Details switch: Count (the default) is just its headline — `hero`,
 *  else the count, big, over `brief`; Details is everything. A click on the headline opens Details too.
 *  The choice is remembered per widget, per viewer. The headline (or ⤢) opens the details in a side panel.
 *  Its title can be renamed in the side panel (click the title on the grid or in the panel); that is remembered too. */
function W({ title, range, count, unit, extra, children, className, brief, hero }: {
  title: React.ReactNode; range?: React.ReactNode; count?: number; unit?: string; extra?: React.ReactNode; children?: React.ReactNode; className?: string;
  /** the short line under the big number when closed */ brief?: React.ReactNode;
  /** a custom closed headline (replaces the big count + brief) */ hero?: React.ReactNode;
}) {
  const id = useContext(WidgetKey);
  const [open, setOpen] = useOpen(id);
  // a grid widget's title can be renamed (string titles only); the side panel shows the same name
  const [custom, setCustom] = useCustomTitle(id);
  const renamable = !!id && typeof title === 'string';
  const shown = renamable && custom ? custom : title;
  // renamed in the side panel only; the grid shows the name
  // a grid title is a shortcut to rename it: the side panel opens with the title being edited
  const titleEl = renamable
    ? <span className="w-title rs-title-link" role="button" tabIndex={0} onClick={() => setPanel('rename')}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPanel('rename'); } }}
        title={custom ? `Renamed from “${title as string}” — click to rename` : 'Click to rename'}>{shown}</span>
    : <span className="w-title">{title}</span>;
  const [panel, setPanel] = useState<false | 'view' | 'rename'>(false);
  const unitText = unit ?? (count === 1 ? 'release' : 'releases');
  const foldable = !!id && (count !== undefined || !!hero);
  // the view switch every grid widget carries: its count (headline) or its details
  const views = foldable && (
    <span className="rs-seg rs-viewseg" role="group" aria-label="Widget view" data-nocopy>
      <button type="button" aria-pressed={!open} className={!open ? 'on' : ''} onClick={() => setOpen(false)} title="Just the headline count">Count</button>
      <button type="button" aria-pressed={open} className={open ? 'on' : ''} onClick={() => setOpen(true)} title="The full details">Details</button>
    </span>
  );
  const toPanel = foldable && (
    <button type="button" className="rs-side-open" data-nocopy onClick={() => setPanel('view')} title="Open the details in a side panel" aria-label="Open the details in a side panel">⤢</button>
  );
  const details = (<>
    {count !== undefined && <div className="w-count">{count}<small> {unitText}</small></div>}
    {extra}
    {children && <div className="w-list">{children}</div>}
  </>);
  const side = panel && <SidePanel title={shown} renaming={panel === 'rename'} titleNode={renamable ? <EditableTitle value={String(shown)} builtIn={title as string} onSave={setCustom} editNow={panel === 'rename'} /> : undefined} range={range} className={className} onClose={() => setPanel(false)}>{details}</SidePanel>;
  if (foldable && !open) {
    return (
      <div className={'widget rs-w rs-closed' + (className ? ' ' + className : '')} data-copy>
        <div className="w-head">
          {titleEl}
          {range && <span className="w-range">{range}</span>}
          <span className="rs-head-tools">{views}{toPanel}<CopyButton /></span>
        </div>
        {/* a click on the headline opens the details in the side panel; links inside it still work (they stop the click) */}
        <div className="rs-hero" onClick={() => setPanel('view')} title="Show the details in a side panel">
          {hero ?? <>
            <div className="rs-hero-n" data-copy-line>{count}<small> {unitText}</small></div>
            {brief}
          </>}
        </div>
        {side}
      </div>
    );
  }
  return (
    <div className={'widget rs-w' + (className ? ' ' + className : '')} data-copy>
      <div className="w-head">
        {titleEl}
        {range && <span className="w-range">{range}</span>}
        {foldable ? <span className="rs-head-tools">{views}{toPanel}<CopyButton /></span> : <CopyButton />}
      </div>
      {details}
      {side}
    </div>
  );
}

const statusPill = (status: string) => <span className={'rs-pill ' + statusTone(status)}>{status.toUpperCase()}</span>;
const dateRange = (rows: { release_date: string }[]) => rows.length ? dayName(rows[0].release_date) + (rows.length > 1 && rows[rows.length - 1].release_date !== rows[0].release_date ? ` – ${dayName(rows[rows.length - 1].release_date)}` : '') : '';

/** every plugin's releases in one widget (the page lists each plugin as its own "Plugins / …" product) */
function PluginsWidget({ rows, period, link = NO_LINK }: { rows: UpcomingRow[]; period: string; link?: Linker }) {
  const names = new Set(rows.map((r) => pluginName(r.product).toLowerCase()));
  const shipped = rows.filter((r) => isShipped(r.status)).length;
  const [sort, onSort] = useTableSort('plugins');
  const cols: SortCol<UpcomingRow>[] = [REL_COLS.date, { key: 'plugin', label: 'Plugin', value: (r) => pluginName(r.product) }, REL_COLS.sprint, REL_COLS.deployment, REL_COLS.version, REL_COLS.status];
  const sorted = applySort([...rows].sort((a, b) => a.release_date.localeCompare(b.release_date) || pluginName(a.product).localeCompare(pluginName(b.product))), cols, sort);
  return (
    <W title="Plugins" range={period} count={rows.length} className="rs-plugins"
      brief={<div className="muted small" data-copy-line>{plural(names.size, 'plugin')} · {shipped} released · {rows.length - shipped} still to ship</div>}
      extra={<div className="muted small">{plural(names.size, 'plugin')} · {shipped} released · {rows.length - shipped} still to ship</div>}>
      <div className="rs-scroll">
        <table className="list sub rs-table">
          <SortHead cols={cols} sort={sort} onSort={onSort} />
          <tbody>
            {sorted.map((r) => (
              <tr key={r.row} className={isShipped(r.status) ? 'muted' : ''} data-copy-line>
                <td className="nowrap">{dayName(r.release_date)}</td>
                <td title={r.product}><b>{pluginName(r.product)}</b></td>
                <td className={r.sprint === 'No sprint set' ? 'muted' : ''}>{r.sprint}</td>
                <td>{r.deployment || <span className="muted">—</span>}</td>
                <td>{link(r)}</td>
                <td>{statusPill(r.status)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </W>
  );
}

/** one product's releases in view */
function ProductWidget({ product, rows, link = NO_LINK }: { product: string; rows: UpcomingRow[]; link?: Linker }) {
  const shipped = rows.filter((r) => isShipped(r.status)).length;
  const [sort, onSort] = useTableSort('releases');
  const cols: SortCol<UpcomingRow>[] = [REL_COLS.date, REL_COLS.sprint, REL_COLS.deployment, REL_COLS.version, REL_COLS.status];
  const sorted = applySort(rows, cols, sort);
  return (
    <W title={product} range={dateRange(rows)} count={rows.length}
      brief={<div className="muted small" data-copy-line>{shipped} released · {rows.length - shipped} still to ship</div>}
      extra={<div className="muted small">{shipped} released · {rows.length - shipped} still to ship</div>}>
      <div className="rs-scroll">
        <table className="list sub rs-table">
          <SortHead cols={cols} sort={sort} onSort={onSort} />
          <tbody>
            {sorted.map((r) => (
              <tr key={r.row} data-copy-line>
                <td className="nowrap">{dayName(r.release_date)}</td>
                <td className={r.sprint === 'No sprint set' ? 'muted' : ''}>{r.sprint}</td>
                <td>{r.deployment || <span className="muted">—</span>}</td>
                <td>{link(r)}</td>
                <td>{statusPill(r.status)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </W>
  );
}

const n1 = (x: number) => (Math.round(x * 10) / 10).toLocaleString('en', { maximumFractionDigits: 1 });
/** "2026-10-01" → "Q4 2026" */
const quarterName = (from: string) => `Q${Math.floor((Number(from.slice(5, 7)) - 1) / 3) + 1} ${from.slice(0, 4)}`;

const BURN_TIP = 'Per task: time logged, or the estimate used when larger (done = whole estimate, open = estimate − remaining)';
const burnBar = (p: number | null) => p === null ? <span className="muted small">no estimate</span> : (
  <span className="rs-burnbar" title={`${p}% of the estimate burned`}><span className={p > 100 ? 'over' : ''} style={{ width: `${Math.min(100, p)}%` }} /><b>{p}%</b></span>
);
/** a capacity widget's closed headline: its name and days burned, big, over one line and the burn bar */
function BurnHero({ name, burned, est, rem, pct, releases }: { name: string; burned: number; est: number; rem: number; pct: number | null; releases: number }) {
  return (<>
    <div className="rs-hero-name" title={name} data-copy-line>{name}</div>
    <div className="rs-hero-n" data-copy-line>{n1(burned)}<small> {burned === 1 ? 'day' : 'days'} burned</small></div>
    <div className="muted small" data-copy-line>{releases} {releases === 1 ? 'release' : 'releases'} · {n1(est)} d estimate · {n1(rem)} d left</div>
    {burnBar(pct)}
  </>);
}
const burnSkel = <><span className="rs-skel" style={{ width: '70%' }} /><span className="rs-skel" style={{ width: '90%' }} /><span className="rs-skel" style={{ width: '60%' }} /></>;
/** sums of some burn rows, in days (rounded once, after adding) */
function burnSums(rows: RelBurnRow[]) {
  const sum = (f: (r: RelBurnRow) => number) => Math.round(rows.reduce((a, r) => a + f(r), 0) * 10) / 10;
  const burned = sum((r) => r.burnedD), est = sum((r) => r.estimateD), estH = sum((r) => r.estimateH), burnedH = sum((r) => r.burnedH);
  // the % from hours, like each row's, so a total never disagrees with its only row
  return { burned, burnedH, logged: sum((r) => r.loggedD), est, rem: sum((r) => r.remainingD), pct: estH > 0 ? Math.round((burnedH / estH) * 100) : null };
}

const BUG_TIP = 'Customer-reported: at least one linked Zendesk ticket (Zendesk Ticket Count > 0). Snyk: labelled snyk_reported, counted on its own. Internal: everything else.';
/** a Jira issue search for `jql` on the connected site (null when no site) */
const jiraSearch = (site: string | null, jql: string) => site ? `https://${site.replace(/^https?:\/\//, '').replace(/\/.*$/, '')}/issues/?jql=${encodeURIComponent(jql + ' ORDER BY created DESC')}` : null;
/** open a url in the system browser (the webview would otherwise navigate itself) */
const openOut = (url: string) => (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); void tiny.app.shell.open(url).catch(() => {}); };
type BugLink = (n: number, jql: string | null, what: string, strong?: boolean) => React.ReactNode;
/** each count opens exactly those bugs in Jira; a zero stays a muted dash */
const bugLinker = (site: string | null, filters: RelBugs['filters']) => {
  const link: BugLink = (n, jql, what, strong = false) => {
    if (!n) return <span className="muted">–</span>;
    const url = jql ? jiraSearch(site, jql) : null, body = strong ? <b>{n}</b> : n;
    return url ? <a className="jira-link rs-count-link" href={url} onClick={openOut(url)} title={`Open these ${n} ${what} in Jira`}>{body}</a> : body;
  };
  const and = (base: string | null, clause: string) => (base ? `${base} AND ${clause}` : null);
  const cells = (c: RelBugCount, jql: string | null) => (<>
    <td className="num warn-text">{link(c.customer, and(jql, filters.customer), 'customer-reported bugs', true)}</td>
    <td className="num">{link(c.snyk, and(jql, filters.snyk), 'Snyk-reported bugs')}</td>
    <td className="num">{link(c.internal, and(jql, filters.internal), 'internal bugs')}</td>
    <td className="num">{link(c.total, jql, 'bugs', true)}</td>
    <td className="num" title={`${c.open} still open, ${c.customerOpen} of them customer-reported`}>{link(c.open, and(jql, filters.open), 'open bugs')}</td>
  </>);
  return { link, cells, and };
};

/** bugs created this quarter, customer-reported vs internal, per product line and its components */
function BugsWidget({ bugs, err, site, project }: { bugs: RelBugs | null; err: string; site: string | null; project: string | null }) {
  const [prefs, setPrefs] = useBugPrefs('leave-radar.bugs.filter');
  const [sort, onSort] = useTableSort('bugs');
  const title = `Bugs${bugs ? ` · ${quarterName(bugs.quarter.from)}` : ''}`;
  if (err) return <W title={title} className="rs-bugs"><div className="w-empty">Couldn’t load bugs from Jira. <span className="muted small">{err}</span></div></W>;
  if (!bugs) return <W title={title} className="rs-bugs">{burnSkel}</W>;
  // unfiltered: Jira's own per-line counts and searches; filtered: recounted from the bug rows, each count linked to its exact bugs
  const v = bugView(bugs.rows, prefs, project);
  const unsorted: (Omit<RelBugLine, 'jql' | 'components'> & { jql: string | null; components: (RelBugCount & { name: string; jql: string | null })[] })[] = v.filtered
    ? bugLines(v.shown, bugs.lines.filter((l) => !project || l.project === project), v.f.components).filter((l) => l.total > 0 || l.error)
    : bugs.lines.filter((l) => !project || l.project === project);
  // a column sorts the product lines, and each line's components the same way under it
  const num = (k: keyof RelBugCount, label: string, title?: string): SortCol<RelBugCount & { error?: string | null }> => ({ key: k, label, num: true, title, value: (x) => (x.error ? null : x[k]) });
  const cols: SortCol<RelBugCount & { error?: string | null; product?: string; name?: string }>[] = [
    { key: 'name', label: 'Product / component', value: (x) => x.product ?? x.name ?? null },
    num('customer', 'Customer', BUG_TIP), num('snyk', 'Snyk', BUG_TIP), num('internal', 'Internal', BUG_TIP), num('total', 'Total'), num('open', 'Open'),
  ];
  const lines = applySort(unsorted, cols, sort).map((l) => ({ ...l, components: applySort(l.components, cols, sort) }));
  const t = lines.reduce((a, l) => ({ total: a.total + l.total, customer: a.customer + l.customer, snyk: a.snyk + l.snyk, internal: a.internal + l.internal, open: a.open + l.open, customerOpen: a.customerOpen + l.customerOpen }), { total: 0, customer: 0, snyk: 0, internal: 0, open: 0, customerOpen: 0 });
  const { link, cells, and } = bugLinker(site, bugs.filters);
  // the lines that loaded, OR-ed: what the header counts open (a line Jira refused would break the search)
  const ok = lines.filter((l) => !l.error);
  const allJql = v.filtered ? keysJql(v.shown) : ok.length === 1 ? ok[0].jql : `(${ok.map((l) => `(${l.jql})`).join(' OR ')})`;
  return (
    <W title={title} range={`${project ? lines[0]?.product ?? project : 'All products'} · created ${fmtRange(bugs.quarter.from, bugs.quarter.to)}`} count={t.total} unit={t.total === 1 ? 'bug' : 'bugs'} className="rs-bugs"
      brief={<div className="muted small" data-copy-line title={BUG_TIP}><b className="warn-text">{link(t.customer, and(allJql, bugs.filters.customer), 'customer-reported bugs')} customer-reported</b> · {link(t.snyk, and(allJql, bugs.filters.snyk), 'Snyk-reported bugs')} Snyk · {link(t.internal, and(allJql, bugs.filters.internal), 'internal bugs')} internal · {link(t.open, and(allJql, bugs.filters.open), 'open bugs')} still open ({link(t.customerOpen, and(allJql, `${bugs.filters.customer} AND ${bugs.filters.open}`), 'open customer-reported bugs')} customer){v.filtered ? ` · filtered from ${v.all.length}` : ''}</div>}
      extra={<><div className="muted small" data-copy-line title={BUG_TIP}><b className="warn-text">{link(t.customer, and(allJql, bugs.filters.customer), 'customer-reported bugs')} customer-reported</b> · {link(t.snyk, and(allJql, bugs.filters.snyk), 'Snyk-reported bugs')} Snyk · {link(t.internal, and(allJql, bugs.filters.internal), 'internal bugs')} internal · {link(t.open, and(allJql, bugs.filters.open), 'open bugs')} still open ({link(t.customerOpen, and(allJql, `${bugs.filters.customer} AND ${bugs.filters.open}`), 'open customer-reported bugs')} customer){v.filtered ? ` · filtered from ${v.all.length}` : ''}</div>
        <div className="row wrap rs-cb-controls" data-nocopy><BugFilterBar v={v} onChange={setPrefs} /></div>
      </>}>
      {v.filtered && !v.shown.length ? <div className="w-empty">No bug matches these filters.</div> : (
      <div className="rs-scroll">
        <table className="list sub rs-table rs-bugtbl">
          <SortHead cols={cols} sort={sort} onSort={onSort} />
          <tbody>
            {lines.map((l) => {
              const url = l.jql ? jiraSearch(site, l.jql) : null;
              return (
                <Fragment key={l.project}>
                  <tr className="rs-bug-line" data-copy-line>
                    <td>
                      <b>{url ? <a href={url} className="jira-link" onClick={openOut(url)} title={`Open ${l.project} bugs created this quarter in Jira`}>{l.product}</a> : l.product}</b> <span className="muted small">{l.project}</span>
                      {l.incomplete && <span className="muted small"> · first {l.total} only</span>}
                    </td>
                    {l.error ? <td colSpan={5} className="muted small">{l.error}</td> : cells(l, l.jql)}
                  </tr>
                  {!l.error && l.components.map((c) => (
                    <tr key={c.name} className="rs-bug-comp" data-copy-line>
                      <td>{(() => { const u = c.jql ? jiraSearch(site, c.jql) : null; return u ? <a href={u} className="jira-link" onClick={openOut(u)} title={`Open ${l.project} bugs in ${c.name} created this quarter in Jira:\n${c.jql}`}>{c.name}</a> : c.name; })()}</td>
                      {cells(c, c.jql)}
                    </tr>
                  ))}
                  {!l.error && !l.total && <tr className="rs-bug-comp muted"><td colSpan={6}>No bug created this quarter.</td></tr>}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      )}
      {lines.some((l) => l.components.some((c) => c.name !== 'No component')) && <div className="muted small rs-bug-note" data-nocopy>A bug in two components counts under both.</div>}
    </W>
  );
}

const CB_KEY = 'leave-radar.custbugs';
type CbView = ChartKind | 'counts';
const CB_VIEWS: { v: CbView; label: string; tip: string }[] = [
  { v: 'line', label: 'Line', tip: 'Bugs reported per week, one line per group' },
  { v: 'bar', label: 'Bar', tip: 'Bugs reported per week, stacked by group' },
  { v: 'pie', label: 'Pie', tip: 'Each group’s share of the bugs' },
  { v: 'counts', label: 'Table', tip: 'Counts per group in a table; a group opens to its bugs' },
];
type CbPrefs = BugFilter & { view: CbView };
const CB_DEFAULT: CbPrefs = { sprint: '', product: '', components: [], view: 'line' };

/** a bug widget's own filters (and view), remembered per viewer under `key`; `legacy` says whether the older single-widget save applies */
function useBugPrefs(key: string, legacy?: (saved: any) => boolean): [CbPrefs, (p: Partial<CbPrefs>) => void] {
  const [prefs, setPrefsState] = useState<CbPrefs>(() => {
    try {
      let raw = localStorage.getItem(key);
      if (!raw && legacy) { const old = localStorage.getItem(CB_KEY); if (old && legacy(JSON.parse(old))) raw = old; }
      const saved = JSON.parse(raw ?? '{}');
      // older saves held one component as `component`
      const components = Array.isArray(saved.components) ? saved.components.map(String) : saved.component ? [String(saved.component)] : [];
      return { sprint: saved.sprint ?? '', product: saved.product ?? '', components, view: CB_VIEWS.some((x) => x.v === saved.view) ? saved.view : 'line' /* older 'trend' = line */ };
    } catch { return CB_DEFAULT; }
  });
  const setPrefs = (p: Partial<CbPrefs>) => setPrefsState((old) => { const n = { ...old, ...p }; try { localStorage.setItem(key, JSON.stringify(n)); } catch { /* not remembered */ } return n; });
  return [prefs, setPrefs];
}

/** the bugs a widget shows: the dashboard's product picker first, then the widget's filters (dropped when stale) */
function bugView(rows: RelCustomerBug[], prefs: BugFilter, project: string | null) {
  const all = project ? rows.filter((b) => b.project === project) : rows;
  // product comes from the dashboard's picker only (a widget filter would repeat it)
  const f = validFilter({ ...prefs, product: '' }, filterOptions(all));
  // each filter offers what the other two leave
  const opts = {
    sprint: filterOptions(filterBugs(all, { ...f, sprint: '' })).sprint,
    product: filterOptions(filterBugs(all, { ...f, product: '' })).product,
    component: filterOptions(filterBugs(all, { ...f, components: [] })).component,
  };
  return { all, f, opts, shown: filterBugs(all, f), filtered: !!(f.sprint || f.product || f.components.length) };
}

/** components · sprint (product is the dashboard's picker), the same row in every bug widget */
function BugFilterBar({ v, onChange }: { v: ReturnType<typeof bugView>; onChange: (p: Partial<BugFilter>) => void }) {
  const pick = (key: 'sprint' | 'product', label: string, list: FilterOption[]) => (
    <Select<string> value={v.f[key]} onChange={(x) => onChange({ [key]: x })} title={`Only one ${label.toLowerCase()}`} minWidth={150} className={v.f[key] ? 'active' : undefined}
      // the trigger reads like the Components one beside it: "Sprint All" / "Sprint Q4 Sprint 5"
      display={<><span className="ms-label">{label}</span> <span className="ms-val">{v.f[key] ? list.find((o) => o.value === v.f[key])?.label ?? v.f[key] : 'All'}</span></>}
      options={[{ value: '', label: <b>All {label.toLowerCase()}s</b> }, ...list.map((o) => ({ value: o.value, label: <span>{o.label} <span className="muted small">{o.note}</span></span> }))]} />
  );
  return (
    <>
      <MultiSelect label="Components" search width={240} value={v.f.components} onChange={(components) => onChange({ components })}
        options={v.opts.component.map((o) => ({ value: o.value, label: o.label, hint: o.note }))} />
      {pick('sprint', 'Sprint', v.opts.sprint)}
      {v.filtered && <button type="button" className="link small rs-filter-clear" onClick={() => onChange({ sprint: '', product: '', components: [] })} title="Show every bug again">× Clear filters</button>}
    </>
  );
}
const GROUP_LABEL: Record<BugGroupBy, string> = { sprint: 'Sprint', product: 'Product', component: 'Component' };
const CAT_LABEL: Record<RelCustomerBug['cat'], string> = { todo: 'To do', scheduled: 'Scheduled', inprogress: 'In progress', done: 'Done' };

/** customer-reported bugs (a Zendesk ticket linked) this quarter: group by sprint, product or component, narrow by any of them;
 *  a group opens to its bugs, every count opens exactly those bugs in Jira */
/** customer-reported bugs (a Zendesk ticket linked) this quarter, grouped one way (`by`): line, bar, pie or counts,
 *  filtered by product, components and sprint; a group opens to its bugs, every count opens exactly those bugs in Jira */
function CustomerBugsWidget({ bugs, err, site, project, sprints, by }: { bugs: RelBugs | null; err: string; site: string | null; project: string | null; sprints: SprintInfo[]; by: BugGroupBy }) {
  const [prefs, setPrefsRaw] = useBugPrefs(`${CB_KEY}.${by}`, (old) => (old.by ?? 'sprint') === by);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [sort, onSort] = useTableSort('groups');
  const setPrefs = (p: Partial<CbPrefs>) => { setPrefsRaw(p); if (!('view' in p)) setOpenGroup(null); };
  const title = `Customer-reported bugs by ${GROUP_LABEL[by].toLowerCase()}${bugs ? ` · ${quarterName(bugs.quarter.from)}` : ''}`;
  if (err) return <W title={title} className="rs-custbugs"><div className="w-empty">Couldn’t load bugs from Jira. <span className="muted small">{err}</span></div></W>;
  if (!bugs) return <W title={title} className="rs-custbugs">{burnSkel}</W>;

  const v = bugView(bugs.rows.filter((b) => (b.kind ?? 'customer') === 'customer'), prefs, project);
  const { all, f, shown, filtered } = v;
  type Group = ReturnType<typeof groupBugs>[number];
  const openN = (g: Group) => g.bugs.filter((b) => b.cat !== 'done').length;
  const groupCols: SortCol<Group>[] = [
    { key: 'name', label: GROUP_LABEL[by], value: (g) => g.label },
    { key: 'open', label: 'Open', num: true, value: openN },
    { key: 'done', label: 'Done', num: true, value: (g) => g.bugs.length - openN(g) },
    { key: 'total', label: 'Total', num: true, value: (g) => g.bugs.length },
    { key: 'tickets', label: 'Tickets', num: true, title: 'Zendesk tickets linked to these bugs', value: (g) => g.tickets },
  ];
  const groups = applySort(groupBugs(shown, by, f.components), groupCols, sort);
  // the trend runs to this week (or the quarter's end once it is over); line colours are fixed on the unfiltered bugs
  const today = new Date().toISOString().slice(0, 10);
  const until = today < bugs.quarter.to ? today : bugs.quarter.to;
  // the team sprint calendar, one entry per date range (several boards can share a sprint's dates)
  const chartSprints = [...new Map(sprints.filter((s) => s.startDate && s.endDate)
    .map((s) => ({ name: sprintName(s.name), start: s.startDate.slice(0, 10), end: s.endDate.slice(0, 10) }))
    .map((s) => [s.start + s.end, s])).values()];
  // by sprint, bars and the pie need parts of a whole: still open + done (the line keeps reported vs still open)
  const trend = by === 'sprint' && (prefs.view === 'bar' || prefs.view === 'pie')
    ? statusTrend(shown, bugs.quarter.from, until)
    : bugTrend(shown, by, trendIds(all, by, f.components), bugs.quarter.from, until);
  const open = shown.filter((b) => b.cat !== 'done').length, tickets = shown.reduce((a, b) => a + b.zendesk, 0);
  const count = (list: RelCustomerBug[], what: string, strong = false) => {
    if (!list.length) return <span className="muted">–</span>;
    const jql = keysJql(list), url = jql ? jiraSearch(site, jql) : null, body = strong ? <b>{list.length}</b> : list.length;
    return url ? <a className="jira-link rs-count-link" href={url} onClick={openOut(url)} title={`Open these ${list.length} ${what} in Jira`}>{body}</a> : body;
  };
  return (
    <W title={title} range={`${project ? all[0]?.product ?? project : 'All products'} · created ${fmtRange(bugs.quarter.from, bugs.quarter.to)}`} count={shown.length} unit={shown.length === 1 ? 'bug' : 'bugs'} className="rs-custbugs"
      brief={<div className="muted small" data-copy-line title="Customer-reported: at least one linked Zendesk ticket (Zendesk Ticket Count > 0), Snyk-filed bugs excluded.">
          {open ? count(shown.filter((b) => b.cat !== 'done'), 'open customer-reported bugs') : 0} still open · {shown.length - open} done · {tickets} Zendesk {tickets === 1 ? 'ticket' : 'tickets'}{filtered ? ` · filtered from ${all.length}` : ''}
        </div>}
      extra={<>
        <div className="muted small" data-copy-line title="Customer-reported: at least one linked Zendesk ticket (Zendesk Ticket Count > 0), Snyk-filed bugs excluded.">
          {open ? count(shown.filter((b) => b.cat !== 'done'), 'open customer-reported bugs') : 0} still open · {shown.length - open} done · {tickets} Zendesk {tickets === 1 ? 'ticket' : 'tickets'}{filtered ? ` · filtered from ${all.length}` : ''}
        </div>
        <div className="row wrap rs-cb-controls" data-nocopy>
          <span className="rs-seg" role="group" aria-label="View">
            {CB_VIEWS.map(({ v, label, tip }) => (
              <button key={v} type="button" aria-pressed={prefs.view === v} className={prefs.view === v ? 'on' : ''} onClick={() => setPrefs({ view: v })} title={tip}>{label}</button>
            ))}
          </span>
          <BugFilterBar v={v} onChange={setPrefs} />
        </div>
      </>}>
      {!all.length ? <div className="w-empty">No customer-reported bug this quarter.</div>
        : !shown.length ? <div className="w-empty">No customer-reported bug matches these filters.</div>
        : prefs.view !== 'counts' ? <BugTrend trend={trend} kind={prefs.view} today={today} sprints={chartSprints} label={`Customer-reported bugs ${prefs.view === 'pie' ? 'share' : 'per week'} by ${GROUP_LABEL[by].toLowerCase()}`} /> : (
        <div className="rs-scroll">
          <table className="list sub rs-table rs-cbtbl">
            <SortHead cols={groupCols} sort={sort} onSort={onSort} />
            <tbody>
              {groups.map((g) => {
                const isOpen = openGroup === g.id;
                return (
                  <Fragment key={g.id}>
                    <tr className={'rs-cb-group' + (isOpen ? ' open' : '')} data-copy-line>
                      <td>
                        <button type="button" className="rs-cb-toggle" aria-expanded={isOpen} onClick={() => setOpenGroup(isOpen ? null : g.id)} title={isOpen ? 'Hide its bugs' : 'Show its bugs'}>
                          <span aria-hidden="true" className="rs-cb-caret">{isOpen ? '▾' : '▸'}</span> <b>{g.label}</b>
                        </button>
                        {g.note && <span className="muted small"> {g.note}</span>}
                      </td>
                      <td className="num warn-text">{count(g.bugs.filter((b) => b.cat !== 'done'), 'open customer-reported bugs', true)}</td>
                      <td className="num">{count(g.bugs.filter((b) => b.cat === 'done'), 'done customer-reported bugs')}</td>
                      <td className="num">{count(g.bugs, 'customer-reported bugs', true)}</td>
                      <td className="num">{g.tickets || <span className="muted">–</span>}</td>
                    </tr>
                    {isOpen && g.bugs.map((b) => {
                      const url = site ? `https://${site.replace(/^https?:\/\//, '').replace(/\/.*$/, '')}/browse/${b.key}` : null;
                      return (
                        <tr key={g.id + b.key} className={'rs-cb-bug' + (b.cat === 'done' ? ' muted' : '')} data-copy-line>
                          <td colSpan={4}>
                            {url ? <a href={url} className="jira-link" onClick={openOut(url)} title={`Open ${b.key} in Jira`}>{b.key}</a> : b.key}
                            <span className="muted small"> · {[by !== 'product' && b.product, by !== 'component' && (b.components.join(', ') || NO_COMPONENT), by !== 'sprint' && (b.sprint?.name ?? NO_SPRINT), CAT_LABEL[b.cat]].filter(Boolean).join(' · ')}</span>
                          </td>
                          <td className="num">{b.zendesk}</td>
                        </tr>
                      );
                    })}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {prefs.view !== 'counts' && shown.length > 0 && (
        <div className="muted small rs-bug-note" data-nocopy>
          {prefs.view === 'pie' ? 'Share of the bugs reported this quarter' : 'Bugs by the week they were reported (created in Jira)'}
          {by === 'sprint'
            ? (prefs.view === 'line' ? '; “Still open” = of those, not done yet.' : ', split into still open and done.')
            : `; up to ${MAX_SERIES} ${GROUP_LABEL[by].toLowerCase()}s get their own colour, the rest are “Other”.`}
          {by === 'component' ? ' A bug in two components counts in both.' : ''}
        </div>
      )}
      {prefs.view === 'counts' && by === 'component' && shown.some((b) => b.components.length > 1) && <div className="muted small rs-bug-note" data-nocopy>A bug in two components counts under both.</div>}
      {prefs.view === 'counts' && by === 'sprint' && <div className="muted small rs-bug-note" data-nocopy>A bug carried over sits under its latest sprint.</div>}
    </W>
  );
}

/** how a capacity widget groups its burn: its own way (releases, products or teams) or by assignee; remembered per widget */
type BurnBy = 'main' | 'assignee';
const BURN_BY_KEY = 'leave-radar.release.burnby';
function useBurnBy(): [BurnBy, (b: BurnBy) => void] {
  const id = useContext(WidgetKey) ?? 'widget';
  const read = (): BurnBy => { try { return JSON.parse(localStorage.getItem(BURN_BY_KEY) ?? '{}')[id] === 'assignee' ? 'assignee' : 'main'; } catch { return 'main'; } };
  const [by, setBy] = useState(read);
  useEffect(() => setBy(read()), [id]);
  const set = (b: BurnBy) => { setBy(b); try { const all = JSON.parse(localStorage.getItem(BURN_BY_KEY) ?? '{}'); if (b === 'main') delete all[id]; else all[id] = b; localStorage.setItem(BURN_BY_KEY, JSON.stringify(all)); } catch { /* not remembered */ } };
  return [by, set];
}
/** the "Group by" switch every capacity widget carries, in the same place as the bug widgets' view switch */
function BurnBySeg({ by, onChange, main }: { by: BurnBy; onChange: (b: BurnBy) => void; main: string }) {
  return (
    <div className="row wrap rs-cb-controls" data-nocopy>
      <span className="rs-seg" role="group" aria-label="Group by">
        {([['main', main], ['assignee', 'Assignee']] as const).map(([v, label]) => (
          <button key={v} type="button" aria-pressed={by === v} className={by === v ? 'on' : ''} onClick={() => onChange(v)} title={`Group the burn by ${label.toLowerCase()}`}>{label}</button>
        ))}
      </span>
    </div>
  );
}
const ASSIGNEE_TIP = 'Each release task counts for its assignee. Burned = time logged, or the estimate used when larger.';
/** capacity burned per assignee (already narrowed to the widget's releases), sortable, with a total */
/** `pct`: the widget's own % burned, so the total row never disagrees with its headline (that one is worked out in hours) */
function AssigneeTable({ rows, showTeam = true, pct }: { rows: AssigneeRow[]; showTeam?: boolean; pct?: number | null }) {
  const [sort, onSort] = useTableSort('assignees');
  if (!rows.length) return <div className="w-empty">No release task this quarter.</div>;
  const cols: SortCol<AssigneeRow>[] = [
    { key: 'name', label: 'Assignee', value: (a) => (a.name === 'No assignee' ? null : a.name) },
    ...(showTeam ? [{ key: 'team', label: 'Team', value: (a: AssigneeRow) => (TEAM_BUCKETS.includes(a.team) ? null : a.team) }] : []),
    { key: 'releases', label: 'Releases', num: true, value: (a) => a.releases },
    { key: 'tasks', label: 'Tasks', num: true, title: 'Done / all tasks; sorts by all tasks', value: (a) => a.tasks },
    { key: 'burned', label: 'Burned', num: true, title: ASSIGNEE_TIP, value: (a) => a.burnedD },
    { key: 'estimate', label: 'Estimate', num: true, value: (a) => a.estimateD },
    { key: 'remaining', label: 'Remaining', num: true, value: (a) => a.remainingD },
    { key: 'pct', label: '% of estimate', num: true, left: true, value: (a) => a.burnPct },
  ];
  const sum = (f: (a: AssigneeRow) => number) => Math.round(rows.reduce((n, a) => n + f(a), 0) * 10) / 10;
  const burned = sum((a) => a.burnedD), est = sum((a) => a.estimateD);
  return (
    <div className="rs-scroll">
      <table className="list sub rs-table">
        <SortHead cols={cols} sort={sort} onSort={onSort} />
        <tbody>
          {applySort(rows, cols, sort).map((a) => {
            const none = a.name === 'No assignee';
            return (
              <tr key={a.name} className={none ? 'muted' : ''} data-copy-line>
                <td>{none ? <i>{a.name}</i> : <b>{a.name}</b>}</td>
                {showTeam && <td className={TEAM_BUCKETS.includes(a.team) ? 'muted' : ''}>{none ? '' : a.team}</td>}
                <td className="num">{a.releases}</td>
                <td className="num">{a.done}/{a.tasks}</td>
                <td className="num"><b>{n1(a.burnedD)} d</b></td>
                <td className="num">{n1(a.estimateD)} d</td>
                <td className="num">{n1(a.remainingD)} d</td>
                <td>{burnBar(a.burnPct)}</td>
              </tr>
            );
          })}
        </tbody>
        {rows.length > 1 && <tfoot><tr className="rs-burn-total" data-copy-line>
          <td><b>Total</b></td>{showTeam && <td className="muted small">{rows.filter((a) => a.name !== 'No assignee').length} people</td>}
          <td className="num" />
          <td className="num">{sum((a) => a.done)}/{sum((a) => a.tasks)}</td><td className="num"><b>{n1(burned)} d</b></td>
          <td className="num">{n1(est)} d</td><td className="num">{n1(sum((a) => a.remainingD))} d</td><td>{burnBar(pct !== undefined ? pct : est > 0 ? Math.round((burned / est) * 100) : null)}</td>
        </tr></tfoot>}
      </table>
    </div>
  );
}

/** the quarter's capacity burned on releases, every product line: the total and each line's share */
function BurnTotalWidget({ burn, err, lines: allLines, project = null }: { burn: RelBurn | null; err: string; lines: { name: string; project: string }[]; project?: string | null }) {
  const lines = project ? allLines.filter((l) => l.project === project) : allLines;
  const [sort, onSort] = useTableSort('products');
  const [by, setBy] = useBurnBy();
  const title = `Release capacity${burn ? ` · ${quarterName(burn.quarter.from)}` : ''}`;
  if (err) return <W title={title} className="rs-burn"><div className="w-empty">Couldn’t load release capacity from Jira. <span className="muted small">{err}</span></div></W>;
  if (!burn) return <W title={title} className="rs-burn">{burnSkel}</W>;
  const rows = project ? burn.rows.filter((r) => r.project === project) : burn.rows;
  const t = burnSums(rows);
  type Line = { name: string; project: string; n: number; d: number };
  const perLine: Line[] = lines.map((l) => { const mine = rows.filter((r) => r.project === l.project); return { ...l, n: mine.length, d: burnSums(mine).burned }; });
  const cols: SortCol<Line>[] = [
    { key: 'name', label: 'Product', value: (l) => l.name },
    { key: 'releases', label: 'Releases', num: true, value: (l) => l.n },
    { key: 'burned', label: 'Burned', num: true, title: BURN_TIP, value: (l) => l.d },
    { key: 'share', label: 'Share', num: true, left: true, value: (l) => l.d },
  ];
  return (
    <W title={title} range={`${project ? lines[0]?.name ?? project : 'All products'} · ${fmtRange(burn.quarter.from, burn.quarter.to)}`} count={t.burned} unit="days burned" className="rs-burn"
      hero={<BurnHero name={project ? lines[0]?.name ?? project : 'All products'} burned={t.burned} est={t.est} rem={t.rem} pct={t.pct} releases={rows.length} />}
      extra={<>
        <div className="muted small rs-burn-sub" data-copy-line title={BURN_TIP}>{rows.length} {rows.length === 1 ? 'release' : 'releases'} · estimate {n1(t.est)} d{t.pct !== null ? ` (${t.pct}% burned)` : ''} · {n1(t.rem)} d remaining · {n1(t.logged)} d time logged{burn.incomplete ? ' · over 3000 tasks: totals are partial' : ''}</div>
        <BurnBySeg by={by} onChange={setBy} main="Product" />
      </>}>
      {by === 'assignee' ? <AssigneeTable pct={t.pct} rows={assigneesFor(burn.assignees ?? [], (r) => !project || r.project === project)} /> : (
      <table className="list sub rs-table">
        <SortHead cols={cols} sort={sort} onSort={onSort} />
        <tbody>
          {applySort(perLine, cols, sort).map(({ d, n, ...l }) => {
            const share = t.burned > 0 ? Math.round((d / t.burned) * 100) : 0;
            return (
              <tr key={l.project} className={n ? '' : 'muted'} data-copy-line>
                <td><b>{l.name}</b> <span className="muted small">{l.project}</span></td>
                <td className="num">{n}</td>
                <td className="num"><b>{n1(d)} d</b></td>
                <td><span className="rs-burnbar" title={`${share}% of the quarter's release capacity`}><span style={{ width: `${share}%` }} /><b>{share}%</b></span></td>
              </tr>
            );
          })}
        </tbody>
        {lines.length > 1 && <tfoot><tr className="rs-burn-total" data-copy-line>
          <td><b>Total</b></td><td className="num">{rows.length}</td><td className="num"><b>{n1(t.burned)} d</b></td>
          <td className="muted small">{n1(t.est)} d estimate{t.pct !== null ? ` · ${t.pct}% burned` : ''}</td>
        </tr></tfoot>}
      </table>
      )}
    </W>
  );
}

/** one product line's release epics this quarter: its capacity burned in total, then per release */
/** the buckets that are not a team (kept in the summary, never given their own widget) */
const TEAM_BUCKETS = ['No assignee', 'Outside your teams'];
const TEAM_TIP = 'Each release task counts for its assignee’s team: the assignee matched to a person (manual link, work email, then name, as on the People board) and that person’s squad. “Outside your teams” = assigned to someone not in the selected teams.';
/** a team's releases, kept to one product line when the picker names one; sums in days */
function teamReleases(t: RelTeamBurn, project: string | null) {
  const rel = project ? t.releases.filter((r) => r.project === project) : t.releases;
  const sum = (f: (r: RelTeamBurnRelease) => number) => Math.round(rel.reduce((a, r) => a + f(r), 0) * 10) / 10;
  const burned = sum((r) => r.burnedD), est = sum((r) => r.estimateD);
  return { rel, burned, est, rem: sum((r) => r.remainingD), tasks: sum((r) => r.tasks), done: sum((r) => r.done), pct: est > 0 ? Math.round((burned / est) * 100) : null };
}

/** the quarter's release capacity per team: each team's share of what was burned */
/** one release's total capacity burn: burned against its estimate, what's left before its due date, and who burned it */
const RELEASE_PICK_KEY = 'leave-radar.release.burnpick';
const calDays = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 864e5);
/** weekdays from `from` to `to`, both included (0 when `to` is before `from`) */
const weekdaysBetween = (from: string, to: string) => {
  let n = 0;
  for (let t = Date.parse(from + 'T00:00:00Z'), end = Date.parse(to + 'T00:00:00Z'); t <= end; t += 864e5) { const w = new Date(t).getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return n;
};
function ReleaseBurnWidget({ burn, err, site, project, today }: { burn: RelBurn | null; err: string; site: string | null; project: string | null; today: string }) {
  const [picked, setPicked] = useState<string>(() => { try { return localStorage.getItem(RELEASE_PICK_KEY) ?? ''; } catch { return ''; } });
  const pick = (k: string) => { setPicked(k); try { localStorage.setItem(RELEASE_PICK_KEY, k); } catch { /* not remembered */ } };
  const title = 'Release burn-out';
  if (err) return <W title={title} className="rs-burn"><div className="w-empty">Couldn’t load release capacity from Jira. <span className="muted small">{err}</span></div></W>;
  if (!burn) return <W title={title} className="rs-burn">{burnSkel}</W>;
  const rows = project ? burn.rows.filter((r) => r.project === project) : burn.rows;
  if (!rows.length) return <W title={title} className="rs-burn"><div className="w-empty">No release epic this quarter{project ? ` in ${project}` : ''}.</div></W>;
  // the picked release; else the next open one by due date; else the first open; else the first
  const open = rows.filter((r) => r.cat !== 'done');
  const next = [...open].filter((r) => r.dueDate && r.dueDate >= today).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))[0];
  const r = rows.find((x) => x.key === picked) ?? next ?? open[0] ?? rows[0];
  const url = site ? `https://${site}/browse/${r.key}` : '';
  const openUrl = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); if (url) void tiny.app.shell.open(url).catch(() => {}); };
  const due = r.dueDate;
  const daysTo = due ? calDays(today, due) : null;
  const workDaysLeft = due && r.cat !== 'done' ? weekdaysBetween(today, due) : null;
  const dueText = due ? `due ${dayName(due)} (${away(daysTo!)})` : 'no due date';
  const late = r.cat !== 'done' && daysTo !== null && daysTo < 0;
  // who burned it: per team and per person, from the same Jira tasks
  const byTeam = (burn.teams ?? []).flatMap((t) => t.releases.filter((x) => x.key === r.key).map((x) => ({ name: t.team, ...x }))).sort((a, b) => b.burnedD - a.burnedD);
  const byPerson = (burn.assignees ?? []).flatMap((a) => a.releases.filter((x) => x.key === r.key).map((x) => ({ name: a.name, team: a.team, ...x }))).sort((a, b) => b.burnedD - a.burnedD);
  const people = byPerson.filter((p) => p.name !== 'No assignee').length;
  const products = [...new Set(rows.map((x) => x.product))];
  const picker = (
    <div className="row wrap rs-cb-controls" data-nocopy>
      <span className="small muted">Release</span>
      <Select<string> value={r.key} onChange={pick} title="Which release to show" minWidth={260}
        options={rows.map((x) => ({ value: x.key, label: <span>{x.key} <span className="muted small">{x.summary}</span>{x.cat === 'done' ? <span className="muted small"> · done</span> : null}</span>, group: products.length > 1 ? x.product : undefined }))} />
    </div>
  );
  const share = (d: number) => (r.burnedD > 0 ? `${Math.round((d / r.burnedD) * 100)}%` : '—');
  const tile = (label: string, value: React.ReactNode, note?: React.ReactNode, warn = false) => (
    <div className={'rs-rb-tile' + (warn ? ' warn' : '')} data-copy-line><span className="muted small">{label}</span><b>{value}</b>{note && <span className="muted small">{note}</span>}</div>
  );
  const table = (head: string, list: { name: string; key: string; tasks: number; done: number; burnedD: number; estimateD: number; remainingD: number; burnPct: number | null; team?: string }[]) => !list.length ? null : (
    <table className="list sub rs-table rs-rb-table">
      <thead><tr><th>{head}</th><th className="num">Tasks</th><th className="num" title={BURN_TIP}>Burned</th><th className="num">Share</th><th className="num">Estimate</th><th className="num">Remaining</th><th>% of estimate</th></tr></thead>
      <tbody>{list.map((x) => (
        <tr key={x.name} data-copy-line>
          <td>{x.name}{x.team ? <span className="muted small"> · {x.team}</span> : null}</td>
          <td className="num">{x.done}/{x.tasks}</td><td className="num"><b>{n1(x.burnedD)} d</b></td><td className="num muted">{share(x.burnedD)}</td>
          <td className="num">{n1(x.estimateD)} d</td><td className="num">{n1(x.remainingD)} d</td><td>{burnBar(x.burnPct)}</td>
        </tr>
      ))}</tbody>
    </table>
  );
  return (
    <W title={title} range={`${r.product} · ${quarterName(burn.quarter.from)}`} className="rs-burn rs-relburn"
      hero={<>
        <div className="rs-hero-name" title={`${r.key} ${r.summary}`} data-copy-line>{url ? <a href={url} className="jira-link" onClick={openUrl}>{r.key}</a> : r.key} {r.summary}</div>
        <div className="rs-hero-n" data-copy-line>{n1(r.burnedD)}<small> of {n1(r.estimateD)} d burned</small></div>
        <div className={'small' + (late ? ' warn-text' : ' muted')} data-copy-line>{n1(r.remainingD)} d left · {r.done}/{r.tasks} tasks done · {dueText}</div>
        {burnBar(r.burnPct)}
      </>}
      extra={picker}>
      <div className="rs-rb-head" data-copy-line>
        {url ? <a href={url} className="jira-link" onClick={openUrl} title={`Open ${r.key} in Jira`}>{r.key}</a> : r.key} <b>{r.summary}</b> {statusPill(r.status)}
      </div>
      <div className="rs-rb-tiles">
        {tile('Burned', `${n1(r.burnedD)} d`, r.burnPct !== null ? `${r.burnPct}% of the estimate` : 'no estimate', (r.burnPct ?? 0) > 100)}
        {tile('Estimate', `${n1(r.estimateD)} d`, `${n1(r.estimateH)} h`)}
        {tile('Remaining', `${n1(r.remainingD)} d`, workDaysLeft !== null ? `${workDaysLeft} working day${workDaysLeft === 1 ? '' : 's'} to the due date` : undefined, late || (workDaysLeft !== null && people > 0 && r.remainingD > workDaysLeft * people))}
        {tile('Time logged', `${n1(r.loggedD)} d`, `${n1(r.loggedH)} h in Jira`)}
        {tile('Tasks', `${r.done}/${r.tasks}`, `${r.tasks - r.done} still open`)}
        {tile('Due', due ? dayName(due) : '—', due ? away(daysTo!) : 'set a due date on the epic', late)}
      </div>
      {burnBar(r.burnPct)}
      {late && <p className="small warn-text">Past its due date with {n1(r.remainingD)} d of estimate still open.</p>}
      {!late && workDaysLeft !== null && people > 0 && r.remainingD > workDaysLeft * people && (
        <p className="small warn-text">{n1(r.remainingD)} d left is more than its {people} assignee{people === 1 ? '' : 's'} can do in {workDaysLeft} working day{workDaysLeft === 1 ? '' : 's'} (full days, leave not taken off).</p>
      )}
      {table('Team', byTeam)}
      {table('Person', byPerson)}
      <p className="muted small">Burned: {BURN_TIP.charAt(0).toLowerCase() + BURN_TIP.slice(1)}. The release epic’s tasks and sub-tasks, from Jira.</p>
    </W>
  );
}

function TeamBurnTotalWidget({ burn, err, project }: { burn: RelBurn | null; err: string; project: string | null }) {
  const [sort, onSort] = useTableSort('teams');
  const [by, setBy] = useBurnBy();
  const title = `Release capacity by team${burn ? ` · ${quarterName(burn.quarter.from)}` : ''}`;
  if (err) return <W title={title} className="rs-burn"><div className="w-empty">Couldn’t load release capacity from Jira. <span className="muted small">{err}</span></div></W>;
  if (!burn) return <W title={title} className="rs-burn">{burnSkel}</W>;
  const teams = (burn.teams ?? []).map((t) => ({ t, s: teamReleases(t, project) })).filter((x) => x.s.rel.length);
  const total = Math.round(teams.reduce((a, x) => a + x.s.burned, 0) * 10) / 10;
  type Row = (typeof teams)[number];
  const cols: SortCol<Row>[] = [
    { key: 'name', label: 'Team', value: (x) => x.t.team },
    { key: 'releases', label: 'Releases', num: true, value: (x) => x.s.rel.length },
    { key: 'burned', label: 'Burned', num: true, title: BURN_TIP, value: (x) => x.s.burned },
    { key: 'share', label: 'Share', num: true, left: true, value: (x) => x.s.burned },
  ];
  // the buckets that are not a team stay last, whatever the sort
  const sortedTeams = applySort(teams, cols, sort).sort((a, b) => Number(TEAM_BUCKETS.includes(a.t.team)) - Number(TEAM_BUCKETS.includes(b.t.team)));
  return (
    <W title={title} range={project ?? 'All products'} count={total} unit="days burned" className="rs-burn"
      hero={<BurnHero name="All teams" burned={total} est={Math.round(teams.reduce((a, x) => a + x.s.est, 0) * 10) / 10} rem={Math.round(teams.reduce((a, x) => a + x.s.rem, 0) * 10) / 10}
          pct={(() => { const e = teams.reduce((a, x) => a + x.s.est, 0); return e > 0 ? Math.round((total / e) * 100) : null; })()} releases={new Set(teams.flatMap((x) => x.s.rel.map((r) => r.key))).size} />}
      extra={<>
        <div className="muted small rs-burn-sub" data-copy-line title={TEAM_TIP}>{(() => { const n = teams.filter((x) => !TEAM_BUCKETS.includes(x.t.team)).length; return `${n} ${n === 1 ? 'team' : 'teams'}`; })()} · by each task’s assignee</div>
        <BurnBySeg by={by} onChange={setBy} main="Team" />
      </>}>
      {by === 'assignee' ? <AssigneeTable rows={assigneesFor(burn.assignees ?? [], (r) => !project || r.project === project)} />
        : !teams.length ? <div className="w-empty">No release task this quarter.</div> : (
        <table className="list sub rs-table">
          <SortHead cols={cols} sort={sort} onSort={onSort} />
          <tbody>
            {sortedTeams.map(({ t, s }) => {
              const share = total > 0 ? Math.round((s.burned / total) * 100) : 0, bucket = TEAM_BUCKETS.includes(t.team);
              return (
                <tr key={t.team} className={bucket ? 'muted' : ''} data-copy-line>
                  <td>{bucket ? <i>{t.team}</i> : <b>{t.team}</b>}</td>
                  <td className="num">{s.rel.length}</td>
                  <td className="num"><b>{n1(s.burned)} d</b></td>
                  <td><span className="rs-burnbar" title={`${share}% of the quarter's release capacity`}><span style={{ width: `${share}%` }} /><b>{share}%</b></span></td>
                </tr>
              );
            })}
          </tbody>
          {teams.length > 1 && <tfoot><tr className="rs-burn-total" data-copy-line>
            <td><b>Total</b></td><td className="num" title="Releases any team worked on">{new Set(teams.flatMap((x) => x.s.rel.map((r) => r.key))).size}</td>
            <td className="num"><b>{n1(total)} d</b></td><td className="muted small">all teams</td>
          </tr></tfoot>}
        </table>
      )}
    </W>
  );
}

/** one team's release capacity: the releases its people worked on this quarter */
function TeamBurnWidget({ burn, err, site, team, project }: { burn: RelBurn | null; err: string; site: string | null; team: string; project: string | null }) {
  const title = `${team} release capacity`;
  const [sort, onSort] = useTableSort('releases');
  const [by, setBy] = useBurnBy();
  const t = burn?.teams?.find((x) => x.team === team);
  if (err) return <W title={title} className="rs-burn"><div className="w-empty">Couldn’t load from Jira. <span className="muted small">{err}</span></div></W>;
  if (!burn || !t) return <W title={title} className="rs-burn">{burnSkel}</W>;
  const s = teamReleases(t, project);
  const cols: SortCol<RelTeamBurnRelease>[] = [
    { key: 'release', label: 'Release', value: (r) => r.key },
    { key: 'product', label: 'Product', value: (r) => r.product },
    { key: 'tasks', label: 'Tasks', num: true, title: 'Done / all tasks; sorts by all tasks', value: (r) => r.tasks },
    { key: 'burned', label: 'Burned', num: true, title: BURN_TIP, value: (r) => r.burnedD },
    { key: 'estimate', label: 'Estimate', num: true, value: (r) => r.estimateD },
    { key: 'remaining', label: 'Remaining', num: true, value: (r) => r.remainingD },
    { key: 'pct', label: '% of estimate', num: true, left: true, value: (r) => r.burnPct },
  ];
  return (
    <W title={title} range={`${project ? project + ' · ' : ''}${quarterName(burn.quarter.from)}`} count={s.burned} unit="days burned" className="rs-burn"
      hero={<BurnHero name={team} burned={s.burned} est={s.est} rem={s.rem} pct={s.pct} releases={s.rel.length} />}
      extra={<>
        <div className="muted small rs-burn-sub" data-copy-line title={TEAM_TIP}>{s.rel.length} {s.rel.length === 1 ? 'release' : 'releases'} · {s.done}/{s.tasks} tasks done · estimate {n1(s.est)} d{s.pct !== null ? ` (${s.pct}% burned)` : ''} · {n1(s.rem)} d remaining</div>
        <BurnBySeg by={by} onChange={setBy} main="Release" />
      </>}>
      {by === 'assignee' ? <AssigneeTable showTeam={false} pct={s.pct} rows={assigneesFor(burn.assignees ?? [], (r) => !project || r.project === project, team)} />
        : !s.rel.length ? <div className="w-empty">No release task for {team}{project ? ` in ${project}` : ''} this quarter.</div> : (
        <div className="rs-scroll">
          <table className="list sub rs-table">
            <SortHead cols={cols} sort={sort} onSort={onSort} />
            <tbody>
              {applySort(s.rel, cols, sort).map((r) => {
                const url = site ? `https://${site}/browse/${r.key}` : '';
                return (
                  <tr key={r.key} data-copy-line>
                    <td>{url ? <a href={url} className="jira-link" onClick={openOut(url)} title={`Open ${r.key} in Jira`}>{r.key}</a> : r.key} {r.summary}</td>
                    <td>{r.product}</td>
                    <td className="num">{r.done}/{r.tasks}</td>
                    <td className="num"><b>{n1(r.burnedD)} d</b></td>
                    <td className="num">{n1(r.estimateD)} d</td>
                    <td className="num">{n1(r.remainingD)} d</td>
                    <td>{burnBar(r.burnPct)}</td>
                  </tr>
                );
              })}
            </tbody>
            {s.rel.length > 1 && <tfoot><tr className="rs-burn-total" data-copy-line>
              <td><b>Total</b></td><td /><td className="num">{s.done}/{s.tasks}</td><td className="num"><b>{n1(s.burned)} d</b></td>
              <td className="num">{n1(s.est)} d</td><td className="num">{n1(s.rem)} d</td><td>{burnBar(s.pct)}</td>
            </tr></tfoot>}
          </table>
        </div>
      )}
    </W>
  );
}

function BurnWidget({ burn, err, site, line }: { burn: RelBurn | null; err: string; site: string | null; line: { name: string; project: string } }) {
  const title = `${line.name} release capacity`;
  const [sort, onSort] = useTableSort('releases');
  const [by, setBy] = useBurnBy();
  if (err) return <W title={title} range={line.project} className="rs-burn"><div className="w-empty">Couldn’t load from Jira. <span className="muted small">{err}</span></div></W>;
  if (!burn) return <W title={title} range={line.project} className="rs-burn">{burnSkel}</W>;
  const rows = burn.rows.filter((r) => r.project === line.project);
  const t = burnSums(rows);
  const open = (url: string) => (e: React.MouseEvent) => { e.preventDefault(); void tiny.app.shell.open(url).catch(() => {}); };
  const cols: SortCol<RelBurnRow>[] = [
    { key: 'release', label: 'Release', value: (r) => r.key },
    { key: 'status', label: 'Status', value: (r) => r.status || null },
    { key: 'tasks', label: 'Tasks', num: true, title: 'Done / all tasks; sorts by all tasks', value: (r) => r.tasks },
    { key: 'burned', label: 'Burned', num: true, title: BURN_TIP, value: (r) => r.burnedD },
    { key: 'estimate', label: 'Estimate', num: true, value: (r) => r.estimateD },
    { key: 'remaining', label: 'Remaining', num: true, value: (r) => r.remainingD },
    { key: 'logged', label: 'Logged', num: true, value: (r) => r.loggedD },
    { key: 'pct', label: '% of estimate', num: true, left: true, value: (r) => r.burnPct },
  ];
  return (
    <W title={title} range={`${line.project} · ${quarterName(burn.quarter.from)}`} count={t.burned} unit="days burned" className="rs-burn"
      hero={<BurnHero name={line.name} burned={t.burned} est={t.est} rem={t.rem} pct={t.pct} releases={rows.length} />}
      extra={<>
        <div className="muted small rs-burn-sub" data-copy-line title={BURN_TIP}>{rows.length} {rows.length === 1 ? 'release' : 'releases'} · estimate {n1(t.est)} d{t.pct !== null ? ` (${t.pct}% burned)` : ''} · {n1(t.rem)} d remaining · {n1(t.logged)} d time logged</div>
        <BurnBySeg by={by} onChange={setBy} main="Release" />
      </>}>
      {by === 'assignee' ? <AssigneeTable pct={t.pct} rows={assigneesFor(burn.assignees ?? [], (r) => r.project === line.project)} />
        : !rows.length ? <div className="w-empty">No release epic in {line.project} this quarter.</div> : (
        <div className="rs-scroll">
          <table className="list sub rs-table">
            <SortHead cols={cols} sort={sort} onSort={onSort} />
            <tbody>
              {applySort(rows, cols, sort).map((r) => {
                const url = site ? `https://${site}/browse/${r.key}` : '';
                return (
                  <tr key={r.key} className={r.cat === 'done' ? 'muted' : ''} data-copy-line>
                    <td>{url ? <a href={url} className="jira-link" onClick={open(url)} title={`Open ${r.key} in Jira`}>{r.key}</a> : r.key} {r.summary}</td>
                    <td>{statusPill(r.status)}</td>
                    <td className="num">{r.done}/{r.tasks}</td>
                    <td className="num" title={`${n1(r.burnedH)} h`}><b>{n1(r.burnedD)} d</b></td>
                    <td className="num" title={`${n1(r.estimateH)} h`}>{n1(r.estimateD)} d</td>
                    <td className="num" title={`${n1(r.remainingH)} h`}>{n1(r.remainingD)} d</td>
                    <td className={'num' + (r.loggedH ? '' : ' muted')} title={`${n1(r.loggedH)} h logged in Jira`}>{n1(r.loggedD)} d</td>
                    <td>{burnBar(r.burnPct)}</td>
                  </tr>
                );
              })}
            </tbody>
            {rows.length > 1 && <tfoot><tr className="rs-burn-total" data-copy-line>
              <td><b>Total</b></td><td /><td className="num">{rows.reduce((a, r) => a + r.done, 0)}/{rows.reduce((a, r) => a + r.tasks, 0)}</td>
              <td className="num"><b>{n1(t.burned)} d</b></td><td className="num">{n1(t.est)} d</td><td className="num">{n1(t.rem)} d</td><td className="num">{n1(t.logged)} d</td><td>{burnBar(t.pct)}</td>
            </tr></tfoot>}
          </table>
        </div>
      )}
    </W>
  );
}

/** a month's releases counted by status, one row per product (plugins together) */
function MonthStatus({ rows }: { rows: UpcomingRow[] }) {
  const [sort, onSort] = useTableSort('status');
  if (!rows.length) return <div className="w-empty">No release scheduled.</div>;
  const { statuses, rows: prods, totals } = statusByProduct(rows);
  type Prod = (typeof prods)[number];
  const cols: SortCol<Prod>[] = [
    { key: 'product', label: 'Product', value: (p) => p.product },
    ...statuses.map((s): SortCol<Prod> => ({ key: 's:' + s, label: statusPill(s), num: true, title: `Releases ${s.toLowerCase()}`, value: (p) => p.counts[s] ?? 0 })),
    { key: 'total', label: 'Total', num: true, value: (p) => p.total },
  ];
  return (
    <div className="rs-scroll">
      <table className="list sub rs-table rs-status">
        <SortHead cols={cols} sort={sort} onSort={onSort} />
        <tbody>
          {applySort(prods, cols, sort).map((p) => (
            <tr key={p.product} data-copy-line>
              <td><b>{p.product}</b></td>
              {statuses.map((s) => <td key={s} className={'num' + (p.counts[s] ? '' : ' muted')}>{p.counts[s] ?? '–'}</td>)}
              <td className="num"><b>{p.total}</b></td>
            </tr>
          ))}
          {prods.length > 1 && (
            <tr className="rs-status-total" data-copy-line>
              <td>All products</td>
              {statuses.map((s) => <td key={s} className="num">{totals[s]}</td>)}
              <td className="num"><b>{rows.length}</b></td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** every product's releases dated inside the current sprint (the team's sprint calendar) */
function SprintWidget({ rows, sprints, today, product, link = NO_LINK }: { rows: ScheduleRow[] | null; sprints: SprintInfo[] | null; today: string; product: string; link?: Linker }) {
  const s = sprints ? currentSprint(sprints, today) : null;
  const [sort, onSort] = useTableSort('releases');
  const title = `${s && s.startDate > today ? 'Next sprint' : 'This sprint'}${s ? ` · ${sprintName(s.name)}` : ''}`;
  if (!sprints || !rows) return <W title={title}><span className="rs-skel" style={{ width: '80%' }} /><span className="rs-skel" style={{ width: '65%' }} /></W>;
  if (!s) return <W title={title}><div className="w-empty">No sprint in the calendar covers today — add sprints in sprints.json.</div></W>;
  const list = releasesBetween(rows, s.startDate, s.endDate, today);
  const shipped = list.filter((r) => isShipped(r.status)).length;
  const coming = list.filter((r) => !isShipped(r.status) && r.daysAway >= 0);
  const late = list.length - shipped - coming.length;
  return (
    <W title={title} range={fmtRange(s.startDate, s.endDate)} count={list.length} className="rs-sprint"
      brief={<div className="muted small" data-copy-line>{shipped} released · {coming.length} coming{late > 0 ? <> · <span className="warn-text">{late} past date, not released</span></> : null}</div>}
      extra={<div className="muted small">{shipped} released · {coming.length} coming{late > 0 ? <> · <span className="warn-text">{late} past date, not released</span></> : null}</div>}>
      {!list.length ? <div className="w-empty">{product ? `No ${product} release` : 'No release'} on the Confluence page is dated inside this sprint.</div> : (
        <div className="rs-scroll">
          <table className="list sub rs-table">
            <SortHead cols={[REL_COLS.date, !product && REL_COLS.product, REL_COLS.deployment, REL_COLS.version, REL_COLS.status]} sort={sort} onSort={onSort} />
            <tbody>
              {applySort(list, [REL_COLS.date, REL_COLS.product, REL_COLS.deployment, REL_COLS.version, REL_COLS.status], sort).map((r) => {
                const overdue = !isShipped(r.status) && r.daysAway < 0;
                return (
                  <tr key={r.row} className={isShipped(r.status) ? 'muted' : ''} data-copy-line>
                    <td className="nowrap">{dayName(r.release_date)} <span className={'small ' + (overdue ? 'warn-text' : 'muted')}>· {away(r.daysAway)}</span></td>
                    {!product && <td><b>{r.product}</b></td>}
                    <td>{r.deployment || <span className="muted">—</span>}</td>
                    <td>{link(r)}</td>
                    <td>{statusPill(r.status)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </W>
  );
}

export function ReleaseSchedule({ version = 0 }: { version?: number }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [err, setErr] = useState('');
  const [noJira, setNoJira] = useState(false);
  const [loading, setLoading] = useState(false);
  // the months in view, remembered per viewer (this + next by default)
  const [view, setViewState] = useState<View>(() => { try { const v = localStorage.getItem(VIEW_KEY); return v && v in VIEW_MONTHS ? v as View : 'both'; } catch { return 'both'; } });
  const setView = (v: View) => { setViewState(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* not remembered */ } };
  // one product ('' = all), remembered per viewer
  const tab = useUi().relTab;
  const [prod, setProdState] = useState<string>(() => { try { return localStorage.getItem(PRODUCT_KEY) ?? ''; } catch { return ''; } });
  const setProd = (v: string) => { setProdState(v); try { localStorage.setItem(PRODUCT_KEY, v); } catch { /* not remembered */ } };
  const seq = useRef(0);
  const [cal, setCal] = useState<{ sprints: SprintInfo[]; today: string } | null>(null);
  useEffect(() => { api.getLookups().then((l) => setCal({ sprints: l.sprints, today: l.today })).catch(() => setCal({ sprints: [], today: new Date().toLocaleDateString('en-CA') })); }, [version]);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    try {
      const r = await api.getReleaseSchedule();
      if (n !== seq.current) return;
      if (!r.jiraSite || !r.page) { setNoJira(true); setData(null); setErr(''); return; }
      setNoJira(false);
      setData({ rows: parseSchedule(r.page.html), url: r.page.url, title: r.page.title, fetchedAt: r.fetchedAt, site: r.jiraSite, products: r.products ?? [] });
      setErr('');
    } catch (e: any) { if (n === seq.current) setErr(String(e?.message ?? e)); }
    finally { if (n === seq.current) setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load, version]);

  // capacity burned on this quarter's release epics (Jira): its own fetch, so the schedule never waits on it
  const [burn, setBurn] = useState<RelBurn | null>(null);
  const [burnErr, setBurnErr] = useState('');
  const [burnSite, setBurnSite] = useState<string | null>(null);
  const burnSeq = useRef(0);
  const loadBurn = useCallback(async () => {
    const n = ++burnSeq.current;
    setBurnErr('');
    try { const r = await api.getReleaseBurn(); if (n === burnSeq.current) { setBurn(r.burn); setBurnSite(r.jiraSite); } }
    catch (e: any) { if (n === burnSeq.current) setBurnErr(String(e?.message ?? e).replace(/^Error:\s*/, '')); }
  }, []);
  useEffect(() => { void loadBurn(); }, [loadBurn, version]);

  // this quarter's bugs per product line (Jira): also its own fetch
  const [bugs, setBugs] = useState<RelBugs | null>(null);
  const [bugsErr, setBugsErr] = useState('');
  const [bugSite, setBugSite] = useState<string | null>(null);
  const bugSeq = useRef(0);
  const loadBugs = useCallback(async () => {
    const n = ++bugSeq.current;
    setBugsErr('');
    try { const r = await api.getReleaseBugs(); if (n === bugSeq.current) { setBugs(r.bugs); setBugSite(r.jiraSite); } }
    catch (e: any) { if (n === bugSeq.current) setBugsErr(String(e?.message ?? e).replace(/^Error:\s*/, '')); }
  }, []);
  useEffect(() => { void loadBugs(); }, [loadBugs, version]);

  const link = data ? jiraLinker(data.site, data.products) : NO_LINK;
  const win = monthWindow();
  const months = VIEW_MONTHS[view];
  const today = cal?.today ?? new Date().toLocaleDateString('en-CA');
  // products to pick from: those with a release from this month's (or the sprint's) start on
  const sp = cal ? currentSprint(cal.sprints, today) : null;
  const first = `${win[months[0]]}-01`, sprintFrom = sp && sp.startDate < `${win.this}-01` ? sp.startDate : `${win.this}-01`;
  const since = first < sprintFrom ? first : sprintFrom;
  const products = data ? [...new Set(data.rows.filter((r) => r.release_date >= since).map((r) => r.product))].sort((a, b) => a.localeCompare(b)) : [];
  if (prod && prod !== PLUGINS && data && !products.includes(prod)) products.unshift(prod); // keep a remembered pick listed even with nothing coming
  const rows = data ? (prod === PLUGINS ? data.rows.filter((r) => isPlugin(r.product)) : prod ? data.rows.filter((r) => r.product === prod) : data.rows) : null;
  const prodLabel = prod === PLUGINS ? 'All plugins' : prod;
  // the burn follows the product picker when the product is a release line (Logpoint, Fleet, LPSM, AC)
  const burnProject = prod && prod !== PLUGINS && data ? projectOf(prod, data.products) : null;
  const inView = rows ? upcoming(rows, win, months) : [];
  const totals = monthTotals(inView, win, months);
  // every plugin release goes to the one Plugins widget; the product cards hold the rest
  const pluginRows = inView.filter((r) => isPlugin(r.product));
  const groups = byProduct(inView.filter((r) => !isPlugin(r.product)));

  // one clause per month in view: last month looks back, this month is mixed, next month looks ahead
  const clause = (t: typeof totals[number]) => t.which === 'last'
    ? `${plural(t.releases, 'release')} ${t.releases === 1 ? 'was' : 'were'} scheduled in ${monthName(t.month)}, ${t.shipped} marked released`
    : t.which === 'this'
      ? `${plural(t.releases, 'release')} ${t.releases === 1 ? 'is' : 'are'} scheduled in ${monthName(t.month)}, ${t.shipped} of them already released`
      : `${t.releases} ${t.releases === 1 ? 'is' : 'are'} planned for ${monthName(t.month)}`;
  const clauses = totals.map(clause);
  const summary = data && `${prodLabel ? `${prodLabel}: ` : ''}${clauses.length > 1 ? clauses.slice(0, -1).join('; ') + ', and ' + clauses[clauses.length - 1] : clauses[0]}.`;
  const bullets: Item[] = data ? [
    { text: summary! },
    ...(() => {
      const t = cal?.today ?? '', sp = cal ? currentSprint(cal.sprints, t) : null;
      if (!sp) return [];
      const l = releasesBetween(rows!, sp.startDate, sp.endDate, t);
      return [{ text: `${sprintName(sp.name)} (${fmtRange(sp.startDate, sp.endDate)}): ${plural(l.length, 'release')}`, kids: l.map((r) => ({ text: `${dayName(r.release_date)} · ${r.product} · ${r.version} · ${r.deployment || '—'} · ${r.status.toUpperCase()}` })) }];
    })(),
    ...(pluginRows.length ? [{ text: `Plugins (${plural(pluginRows.length, 'release')})`, kids: pluginRows.map((r) => ({ text: `${dayName(r.release_date)} · ${pluginName(r.product)} · ${r.version} · ${r.deployment || '—'} · ${r.status.toUpperCase()}` })) }] : []),
    ...groups.map((g) => ({ text: g.product, kids: g.rows.map((r) => ({ text: `${dayName(r.release_date)} · ${r.version} · ${r.deployment || '—'} · ${r.sprint} · ${r.status.toUpperCase()}` })) })),
  ] : [];

  const period = months.length > 1 ? `${monthName(win[months[0]])} – ${monthName(win[months[months.length - 1]])}` : monthName(win[months[0]]);
  // every widget can be dragged (grip on hover) and resized; order and sizes are remembered per viewer
  const lines = data?.products ?? burn?.products.map((p) => ({ name: p.product, project: p.project })) ?? [];
  const items: (SortItem & { tab: RsTab })[] = [
    ...(data ? totals : []).map((t) => ({ tab: 'releases' as RsTab, key: 'month-' + t.which, span: 2, node: (
      <W title={MONTH_TITLE[t.which]} range={monthName(t.month)} count={t.releases} className="rs-month"
        brief={<div className="muted small" data-copy-line>{t.shipped} released · {t.to_ship} {t.which === 'last' ? 'not marked released' : 'still to ship'}</div>}
        extra={<div className="muted small" data-copy-line>{t.shipped} released · {t.to_ship} {t.which === 'last' ? 'not marked released' : 'still to ship'}</div>}>
        <MonthStatus rows={inView.filter((r) => r.which === t.which)} />
      </W>
    ) })),
    // bugs: all of them, then the customer-reported ones three ways
    { tab: 'bugs', key: 'bugs', span: 4, node: <BugsWidget bugs={bugs} err={bugsErr} site={bugSite} project={burnProject} /> },
    ...(['product', 'component', 'sprint'] as BugGroupBy[]).map((by) => ({
      tab: 'bugs' as RsTab, key: 'custbugs:' + by, span: 4, node: <CustomerBugsWidget bugs={bugs} err={bugsErr} site={bugSite} project={burnProject} sprints={cal?.sprints ?? []} by={by} />,
    })),
    // release capacity: the quarter's total, then one widget per product line (only the picked line's when the picker names one)
    { tab: 'capacity', key: 'burn', span: 2, node: <BurnTotalWidget burn={burn} err={burnErr} lines={lines} project={burnProject} /> },
    { tab: 'capacity', key: 'burn:release', span: 2, node: <ReleaseBurnWidget burn={burn} err={burnErr} site={burnSite} project={burnProject} today={today} /> },
    ...lines.filter((l) => !burnProject || l.project === burnProject).map((l) => ({
      tab: 'capacity' as RsTab, key: 'burn:' + l.project.toLowerCase(), span: 4, node: <BurnWidget burn={burn} err={burnErr} site={burnSite} line={l} />,
    })),
    // release capacity per team (by assignee): the split, then one widget per team (buckets like "No assignee" stay in the split)
    { tab: 'capacity', key: 'burn:teams', span: 2, node: <TeamBurnTotalWidget burn={burn} err={burnErr} project={burnProject} /> },
    ...(burn?.teams ?? []).filter((t) => !TEAM_BUCKETS.includes(t.team)).map((t) => ({
      tab: 'capacity' as RsTab, key: 'burn:team:' + t.team.toLowerCase().replace(/[^a-z0-9]+/g, '-'), span: 4,
      node: <TeamBurnWidget burn={burn} err={burnErr} site={burnSite} team={t.team} project={burnProject} />,
    })),
    ...(data ? [{ tab: 'releases' as RsTab, key: 'sprint', span: 4, node: <SprintWidget rows={rows} sprints={cal?.sprints ?? null} today={today} product={prod === PLUGINS ? '' : prod} link={link} /> }] : []),
    ...(pluginRows.length ? [{ tab: 'releases' as RsTab, key: 'plugins', span: 4, node: <PluginsWidget rows={pluginRows} period={period} link={link} /> }] : []),
    ...groups.map((g) => ({ tab: 'releases' as RsTab, key: 'product:' + g.product.toLowerCase(), span: 2, node: <ProductWidget product={g.product} rows={g.rows} link={link} /> })),
  ];
  const tabItems = items.filter((it) => it.tab === tab);
  const quarter = burn?.quarter ?? bugs?.quarter ?? null;




  // one control row, like the other boards: filters left; layout, freshness, Copy and Refresh right
  const bar = (
    <div className="row wrap rel-bar rs-head" data-nocopy>
      <span className="small muted">Product</span>
      <Select<string> className="rs-product" value={prod} onChange={setProd} title="Show one product's releases" minWidth={220}
        options={[{ value: '', label: <b>All products</b> }, ...(products.some(isPlugin) || prod === PLUGINS ? [{ value: PLUGINS, label: <b>All plugins</b> }] : []), ...products.map((p) => ({ value: p, label: p, group: 'Products' }))]} />
      {tab !== 'releases' ? <>
        <span className="small muted">Period</span>
        <span className="rs-period" title="Capacity and bugs always cover the current quarter">{quarter ? <><b>{quarterName(quarter.from)}</b> <span className="muted small">{fmtRange(quarter.from, quarter.to)}</span></> : 'This quarter'}</span>
      </> : <>
      <span className="small muted">Months</span>
      <Select<View> value={view} onChange={setView} title="Which months the schedule shows"
        options={[
          { value: 'both', label: <span>This &amp; next month <span className="muted small">{monthName(win.this)} – {monthName(win.next)}</span></span> },
          { value: 'recent', label: <span>Last &amp; this month <span className="muted small">{monthName(win.last)} – {monthName(win.this)}</span></span> },
          { value: 'all', label: <span>Last, this &amp; next month <span className="muted small">{monthName(win.last)} – {monthName(win.next)}</span></span> },
          ...(['last', 'this', 'next'] as Which[]).map((w) => ({ value: w as View, label: <span>{MONTH_TITLE[w]} only <span className="muted small">{monthName(win[w])}</span></span>, group: 'One month' })),
        ]} />
      </>}
      <div className="spacer" />
      {tabItems.length > 0 && <>
        <button type="button" className="auto-layout" onClick={autoLayout} title="Arrange this tab’s widgets to fill the window">Auto layout</button>
        <button type="button" className="link small" onClick={resetScheduleLayout} title="Put the widgets back in their default order and sizes (every tab)">Reset layout</button>
      </>}
      {tab === 'releases' && data && <CopyButton className="rs-bar-copy" title="Copy the release schedule as a bullet list" />}
      <button type="button" className="rs-bar-refresh" onClick={() => { void load(); void loadBurn(); void loadBugs(); }} disabled={loading} title="Read the schedule, capacity and bugs again from Confluence and Jira">{loading ? 'Refreshing…' : '⟳ Refresh'}</button>
    </div>
  );

  if (noJira) return <section className="rs">{bar}<div className="empty">Connect Jira in Settings: the release schedule is read from Confluence with the same Atlassian account.</div></section>;

  return (
    <section className={'rs' + (loading && data ? ' rs-refreshing' : '')} data-copy data-copy-list={copyList(bullets)}>
      {bar}
      {tab === 'releases' ? <>
        {err && <div className="banner">The release schedule couldn’t be loaded from Confluence. <span className="muted small">{err}</span> Capacity and Bugs come from Jira and still work.</div>}
        {!(err && !data) && <p className="rs-summary"><b className="rs-title">Release schedule</b> · {summary ?? <span className="rs-skel" style={{ width: '60%' }} />}
          {/* where and when it was read: metadata, so it sits with the summary rather than among the controls */}
          {data && <span className="muted small rs-fresh" title={data.fetchedAt} data-nocopy> · fetched {fmtAgo(data.fetchedAt)} from <a href={data.url} className="jira-link" onClick={(e) => { e.preventDefault(); void tiny.app.shell.open(data.url).catch(() => {}); }}>Confluence</a></span>}
        </p>}
      </> : (
        <p className="rs-summary" data-nocopy><b className="rs-title">{tab === 'capacity' ? 'Release capacity' : 'Bugs'}</b> · <span className="muted">{RS_TABS.find((t) => t.id === tab)!.tip}{prodLabel ? ` · ${prodLabel}` : ''} · live from Jira</span></p>
      )}

      <div className="rs-panel">
        {tab === 'releases' && !data
          ? (err ? null : <div className="rs-products">{[0, 1, 2].map((i) => <div key={i} className="rs-card"><span className="rs-skel" style={{ width: '40%' }} /><span className="rs-skel" style={{ width: '90%' }} /><span className="rs-skel" style={{ width: '75%' }} /></div>)}</div>)
          : <Sortable key={tab} grid units maxCols={4} minCol={280} id={tabLayoutId(tab)} className="rs-sort" label="widget"
              items={tabItems.map(({ tab: _t, ...it }) => ({ ...it, node: <WidgetKey.Provider value={it.key}>{it.node}</WidgetKey.Provider> }))} />}
      </div>
      {data && tab === 'releases' && !groups.length && !pluginRows.length && <div className="empty">{prodLabel ? `${prodLabel} has no release scheduled in this period on the Confluence page.` : 'No releases are scheduled in this period on the Confluence page.'}</div>}

      {tab === 'releases' ? <>
        <p className="muted small">One widget per product, by name as written on Confluence; every “Plugins / …” product is gathered in the Plugins widget. A version opens its release in Jira: the issue linked in that row on the page, else a Jira search for an Epic named with that version in the product’s project (Logpoint LP, Fleet COM, LPSM LPSM, AC COS, EDR EDR — which the page calls LPA, Logpoint Agent or AgentX; plugins and other products across projects by name). A rescheduled release shows its newest date (struck-through dates and versions are ignored). “No sprint set” = the Sprint cell is empty on the page.</p>
        <p className="muted small">Live from Confluence{data?.title ? ` (“${data.title}”)` : ''} on every open, Refresh and Sync; read-only, nothing stored. Dates must be Confluence date chips; a date typed as text, “TBD” or an empty date never appears.</p>
      </> : (
        <p className="muted small">{tab === 'capacity' ? `Burned: ${BURN_TIP.charAt(0).toLowerCase() + BURN_TIP.slice(1)}. ` : ''}Live from Jira on every open, Refresh and Sync; the Product picker narrows it to one product line.</p>
      )}
      <p className="muted small">Releases, Capacity and Bugs (in the sidebar under Readiness) each keep their own layout: drag a widget by its grip to move it, or its edges to resize it.</p>
    </section>
  );
}
