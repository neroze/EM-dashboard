// The Release board's landing view, before any release epic is picked: every
// Guardsix release scheduled this month and next, grouped by product, read
// live from the "Guardsix Release Schedule" Confluence page on every open,
// Refresh and Sync. Read-only; nothing is stored. All page values are
// rendered as text (React), never as HTML.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { copyList, type Item } from '../copy.ts';
import { fmtAgo, fmtRange, sprintName } from '../format.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { Select } from '../components/Select.tsx';
import { Sortable, type SortItem } from '../components/Sortable.tsx';
import { autoLayout, LAYOUT_RESET_EVENT } from '../state/layout.ts';
import { byProduct, currentSprint, isPlugin, isShipped, pluginName, monthTotals, monthWindow, parseSchedule, releasesBetween, statusTone, upcoming, type ScheduleRow, type UpcomingRow, type Which } from '../releaseSchedule.ts';
import type { SprintInfo } from '../types.ts';

type View = 'both' | Which;
interface Loaded { rows: ScheduleRow[]; url: string; title: string; fetchedAt: string }

const monFmt = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
/** "2026-12" → "December 2026" */
const monthName = (ym: string) => monFmt.format(new Date(`${ym}-01T00:00:00Z`));
/** "2026-12-07" → "Mon Dec 7" (UTC, so no viewer sees the day before) */
const dayName = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? dayFmt.format(new Date(`${d}T00:00:00Z`)).replace(',', '') : d);
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const PRODUCT_KEY = 'leave-radar.schedule.product';
const SCHEDULE_LAYOUT_ID = 'release.schedule';
/** this board's widget order and sizes back to default (other boards keep theirs) */
function resetScheduleLayout() {
  try { for (const sfx of ['', ':sizes', ':cols', ':rows']) localStorage.removeItem('layout:' + SCHEDULE_LAYOUT_ID + sfx); } catch { /* storage unavailable */ }
  window.dispatchEvent(new Event(LAYOUT_RESET_EVENT));
}
const PLUGINS = '__plugins'; // the product picker's "All plugins"
const away = (d: number) => (d === 0 ? 'today' : d === 1 ? 'tomorrow' : d === -1 ? 'yesterday' : d > 0 ? `in ${d} days` : `${-d} days ago`);

/** a widget in the other dashboards' style: title + range + Copy, a big count, then the list */
function W({ title, range, count, unit, extra, children, className }: {
  title: React.ReactNode; range?: React.ReactNode; count?: number; unit?: string; extra?: React.ReactNode; children?: React.ReactNode; className?: string;
}) {
  return (
    <div className={'widget rs-w' + (className ? ' ' + className : '')} data-copy>
      <div className="w-head">
        <span className="w-title">{title}</span>
        {range && <span className="w-range">{range}</span>}
        <CopyButton />
      </div>
      {count !== undefined && <div className="w-count">{count}<small> {unit ?? (count === 1 ? 'release' : 'releases')}</small></div>}
      {extra}
      {children && <div className="w-list">{children}</div>}
    </div>
  );
}

const statusPill = (status: string) => <span className={'rs-pill ' + statusTone(status)}>{status.toUpperCase()}</span>;
const dateRange = (rows: { release_date: string }[]) => rows.length ? dayName(rows[0].release_date) + (rows.length > 1 && rows[rows.length - 1].release_date !== rows[0].release_date ? ` – ${dayName(rows[rows.length - 1].release_date)}` : '') : '';

/** every plugin's releases in one widget (the page lists each plugin as its own "Plugins / …" product) */
function PluginsWidget({ rows, period }: { rows: UpcomingRow[]; period: string }) {
  const names = new Set(rows.map((r) => pluginName(r.product).toLowerCase()));
  const shipped = rows.filter((r) => isShipped(r.status)).length;
  const sorted = [...rows].sort((a, b) => a.release_date.localeCompare(b.release_date) || pluginName(a.product).localeCompare(pluginName(b.product)));
  return (
    <W title="Plugins" range={period} count={rows.length} className="rs-plugins"
      extra={<div className="muted small">{plural(names.size, 'plugin')} · {shipped} released · {rows.length - shipped} still to ship</div>}>
      <div className="rs-scroll">
        <table className="list sub rs-table">
          <thead><tr><th>Date</th><th>Plugin</th><th>Sprint</th><th>Cloud / On-prem</th><th>Version</th><th>Status</th></tr></thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.row} className={isShipped(r.status) ? 'muted' : ''} data-copy-line>
                <td className="nowrap">{dayName(r.release_date)}</td>
                <td title={r.product}><b>{pluginName(r.product)}</b></td>
                <td className={r.sprint === 'No sprint set' ? 'muted' : ''}>{r.sprint}</td>
                <td>{r.deployment || <span className="muted">—</span>}</td>
                <td>{r.version}</td>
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
function ProductWidget({ product, rows }: { product: string; rows: UpcomingRow[] }) {
  const shipped = rows.filter((r) => isShipped(r.status)).length;
  return (
    <W title={product} range={dateRange(rows)} count={rows.length}
      extra={<div className="muted small">{shipped} released · {rows.length - shipped} still to ship</div>}>
      <div className="rs-scroll">
        <table className="list sub rs-table">
          <thead><tr><th>Date</th><th>Sprint</th><th>Cloud / On-prem</th><th>Version</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.row} data-copy-line>
                <td className="nowrap">{dayName(r.release_date)}</td>
                <td className={r.sprint === 'No sprint set' ? 'muted' : ''}>{r.sprint}</td>
                <td>{r.deployment || <span className="muted">—</span>}</td>
                <td>{r.version}</td>
                <td>{statusPill(r.status)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </W>
  );
}

/** every product's releases dated inside the current sprint (the team's sprint calendar) */
function SprintWidget({ rows, sprints, today, product }: { rows: ScheduleRow[] | null; sprints: SprintInfo[] | null; today: string; product: string }) {
  const s = sprints ? currentSprint(sprints, today) : null;
  const title = `${s && s.startDate > today ? 'Next sprint' : 'This sprint'}${s ? ` · ${sprintName(s.name)}` : ''}`;
  if (!sprints || !rows) return <W title={title}><span className="rs-skel" style={{ width: '80%' }} /><span className="rs-skel" style={{ width: '65%' }} /></W>;
  if (!s) return <W title={title}><div className="w-empty">No sprint in the calendar covers today — add sprints in sprints.json.</div></W>;
  const list = releasesBetween(rows, s.startDate, s.endDate, today);
  const shipped = list.filter((r) => isShipped(r.status)).length;
  const coming = list.filter((r) => !isShipped(r.status) && r.daysAway >= 0);
  const late = list.length - shipped - coming.length;
  return (
    <W title={title} range={fmtRange(s.startDate, s.endDate)} count={list.length} className="rs-sprint"
      extra={<div className="muted small">{shipped} released · {coming.length} coming{late > 0 ? <> · <span className="warn-text">{late} past date, not released</span></> : null}</div>}>
      {!list.length ? <div className="w-empty">{product ? `No ${product} release` : 'No release'} on the Confluence page is dated inside this sprint.</div> : (
        <div className="rs-scroll">
          <table className="list sub rs-table">
            <thead><tr><th>Date</th>{!product && <th>Product</th>}<th>Cloud / On-prem</th><th>Version</th><th>Status</th></tr></thead>
            <tbody>
              {list.map((r) => {
                const overdue = !isShipped(r.status) && r.daysAway < 0;
                return (
                  <tr key={r.row} className={isShipped(r.status) ? 'muted' : ''} data-copy-line>
                    <td className="nowrap">{dayName(r.release_date)} <span className={'small ' + (overdue ? 'warn-text' : 'muted')}>· {away(r.daysAway)}</span></td>
                    {!product && <td><b>{r.product}</b></td>}
                    <td>{r.deployment || <span className="muted">—</span>}</td>
                    <td>{r.version}</td>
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
  const [view, setView] = useState<View>('both');
  // one product ('' = all), remembered per viewer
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
      setData({ rows: parseSchedule(r.page.html), url: r.page.url, title: r.page.title, fetchedAt: r.fetchedAt });
      setErr('');
    } catch (e: any) { if (n === seq.current) setErr(String(e?.message ?? e)); }
    finally { if (n === seq.current) setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load, version]);

  const win = monthWindow();
  const today = cal?.today ?? new Date().toLocaleDateString('en-CA');
  // products to pick from: those with a release from this month's (or the sprint's) start on
  const sp = cal ? currentSprint(cal.sprints, today) : null;
  const since = sp && sp.startDate < `${win.this}-01` ? sp.startDate : `${win.this}-01`;
  const products = data ? [...new Set(data.rows.filter((r) => r.release_date >= since).map((r) => r.product))].sort((a, b) => a.localeCompare(b)) : [];
  if (prod && prod !== PLUGINS && data && !products.includes(prod)) products.unshift(prod); // keep a remembered pick listed even with nothing coming
  const rows = data ? (prod === PLUGINS ? data.rows.filter((r) => isPlugin(r.product)) : prod ? data.rows.filter((r) => r.product === prod) : data.rows) : null;
  const prodLabel = prod === PLUGINS ? 'All plugins' : prod;
  const up = rows ? upcoming(rows, win) : [];
  const totals = monthTotals(up, win);
  const [tThis, tNext] = totals;
  const inView = view === 'both' ? up : up.filter((r) => r.which === view);
  // every plugin release goes to the one Plugins widget; the product cards hold the rest
  const pluginRows = inView.filter((r) => isPlugin(r.product));
  const groups = byProduct(inView.filter((r) => !isPlugin(r.product)));

  // one control row, like the other boards: filters left; layout, freshness, Copy and Refresh right
  const bar = (
    <div className="row wrap rel-bar rs-head" data-nocopy>
      <span className="small muted">Schedule for</span>
      <Select<string> className="rs-product" value={prod} onChange={setProd} title="Show one product's releases" minWidth={220}
        options={[{ value: '', label: <b>All products</b> }, ...(products.some(isPlugin) || prod === PLUGINS ? [{ value: PLUGINS, label: <b>All plugins</b> }] : []), ...products.map((p) => ({ value: p, label: p, group: 'Products' }))]} />
      <span className="small muted">in</span>
      <Select<View> value={view} onChange={setView} title="Which months the plugin and product widgets show"
        options={[{ value: 'both', label: 'Both months' }, { value: 'this', label: `This month only · ${monthName(win.this)}` }, { value: 'next', label: `Next month only · ${monthName(win.next)}` }]} />
      <div className="spacer" />
      {data && <>
        <button type="button" className="auto-layout" onClick={autoLayout} title="Arrange the widgets to fill this window">Auto layout</button>
        <button type="button" className="link small" onClick={resetScheduleLayout} title="Put the widgets back in their default order and sizes">Reset layout</button>
        <span className="muted small" title={data.fetchedAt}>Fetched {fmtAgo(data.fetchedAt)} from <a href={data.url} className="jira-link" onClick={(e) => { e.preventDefault(); void tiny.app.shell.open(data.url).catch(() => {}); }}>Confluence</a></span>
        <CopyButton title="Copy the release schedule as a bullet list" />
      </>}
      <button type="button" onClick={() => void load()} disabled={loading}>{loading ? 'Refreshing…' : '⟳ Refresh now'}</button>
    </div>
  );

  if (noJira) return <section className="rs">{bar}<div className="empty">Connect Jira in Settings: the release schedule is read from Confluence with the same Atlassian account.</div></section>;

  const summary = data && `${prodLabel ? `${prodLabel}: ` : ''}${plural(tThis.releases, 'release')} ${tThis.releases === 1 ? 'is' : 'are'} scheduled in ${monthName(tThis.month)}, ${tThis.shipped} of them already released, and ${tNext.releases} ${tNext.releases === 1 ? 'is' : 'are'} planned for ${monthName(tNext.month)}.`;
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

  const period = view === 'both' ? `${monthName(win.this)} – ${monthName(win.next)}` : monthName(win[view]);
  // every widget can be dragged (grip on hover) and resized; order and sizes are remembered per viewer
  const items: SortItem[] = data ? [
    ...totals.map((t) => ({ key: 'month-' + t.which, span: 2, node: (
      <W title={t.which === 'this' ? 'This month' : 'Next month'} range={monthName(t.month)} count={t.releases}
        extra={<div className="muted small" data-copy-line>{t.shipped} released · {t.to_ship} still to ship</div>} />
    ) })),
    { key: 'sprint', span: 4, node: <SprintWidget rows={rows} sprints={cal?.sprints ?? null} today={today} product={prod === PLUGINS ? '' : prod} /> },
    ...(pluginRows.length ? [{ key: 'plugins', span: 4, node: <PluginsWidget rows={pluginRows} period={period} /> }] : []),
    ...groups.map((g) => ({ key: 'product:' + g.product.toLowerCase(), span: 2, node: <ProductWidget product={g.product} rows={g.rows} /> })),
  ] : [];

  return (
    <section className={'rs' + (loading && data ? ' rs-refreshing' : '')} data-copy data-copy-list={copyList(bullets)}>
      {bar}
      {err && <div className="banner">The release schedule couldn’t be loaded from Confluence. <span className="muted small">{err}</span></div>}
      <p className="rs-summary"><b className="rs-title">Release schedule</b> · {summary ?? (err ? '' : <span className="rs-skel" style={{ width: '60%' }} />)}</p>


      {!data ? (err ? null : <div className="rs-products">{[0, 1, 2].map((i) => <div key={i} className="rs-card"><span className="rs-skel" style={{ width: '40%' }} /><span className="rs-skel" style={{ width: '90%' }} /><span className="rs-skel" style={{ width: '75%' }} /></div>)}</div>)
        : <Sortable grid units maxCols={4} minCol={280} id={SCHEDULE_LAYOUT_ID} className="rs-sort" label="widget" items={items} />}
      {data && !groups.length && !pluginRows.length && <div className="empty">{prodLabel ? `${prodLabel} has no release scheduled in this period on the Confluence page.` : 'No releases are scheduled in this period on the Confluence page.'}</div>}

      <p className="muted small">Drag a widget by its grip to move it, or its edges to resize it. One widget per product, by name as written on Confluence; every “Plugins / …” product is gathered in the Plugins widget. A rescheduled release shows its newest date (struck-through dates and versions are ignored). “No sprint set” = the Sprint cell is empty on the page.</p>
      <p className="muted small">Live from Confluence{data?.title ? ` (“${data.title}”)` : ''} on every open, Refresh and Sync; read-only, nothing stored. Dates must be Confluence date chips; a date typed as text, “TBD” or an empty date never appears.</p>
    </section>
  );
}
