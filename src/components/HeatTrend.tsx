// The bug board's heatmap as a column chart (Releases → Bugs, under the
// portfolio grid): one column per heatmap column (Q1–Q4, a quarter's months,
// or Jan–Dec), same numbers as the grid's totals row.
//   rows = projects → grouped: one bar per project side by side in each column,
//                     all from zero on one scale (easier to compare than stacked)
//   rows = versions / components → one bar of the distinct total (summing those
//                     rows would count a bug in two versions twice)
// Colour per project is a fixed slot (--series-1..5, then "other") from its
// place in the registry, so filtering never repaints one. One axis (bugs),
// legend for 2+ series, hover tooltip per column, click selects the column
// like the grid's column total. The table view is the heatmap above it.
// Radar: the same columns as spokes round the circle (Jan at 12 o'clock,
// clockwise), one outlined polygon per series on one radial scale (never
// stacked: each project's own counts); hover / click a spoke's wedge.
// Line: the same columns left to right, one 2px line per series (not stacked,
// so the scale is the largest single value), crosshair + dots on hover.
// Pie: each project's share (a donut). Always by project, whatever the grid's
// rows: projects are the only rows that don't overlap (a bug in two versions
// would be two slices), so with version / component rows the board passes a
// project-rows view of the same selection. A selected column = that period's
// shares; clicking a slice selects the project.
// Status: the period's bugs by status category, per month (stacked: open,
// in progress, done are parts of one month's bugs, so the stack is the month's
// total) and per project (a table under it). Open on the baseline, so the
// months' open counts compare directly. Every count opens those bugs in Jira.
import { useLayoutEffect, useRef, useState } from 'react';
import type { HeatRow, HeatView } from '../api.ts';
import type { StatusCounts, StatusView } from '../../backend/domain/bugHeatmap.ts';
import { smoothPath } from '../smoothPath.ts';

const color = (slot: number) => (slot < 5 ? `var(--series-${slot + 1})` : 'var(--series-other)');

/** a bar: square bottom on the baseline, 3px-rounded top */
const barPath = (x: number, y: number, w: number, h: number) => {
  if (h <= 0) return '';
  const r = Math.min(3, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
};

export type TrendKind = 'bars' | 'line' | 'radar' | 'pie' | 'status';
const KINDS: { id: TrendKind; label: string }[] = [{ id: 'pie', label: 'Pie' }, { id: 'bars', label: 'Bars' }, { id: 'line', label: 'Line' }, { id: 'radar', label: 'Radar' }, { id: 'status', label: 'Status' }];
const KIND_KEY = 'leave-radar.bugTrendKind';
/** the bars unless another chart was picked here before */
const loadKind = (): TrendKind => { try { const k = localStorage.getItem(KIND_KEY); return k === 'pie' || k === 'line' || k === 'radar' || k === 'status' ? k : 'bars'; } catch { return 'bars'; } };

interface Series { id: string; label: string; slot: number; values: number[]; total: number }

const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '–');
/** a donut slice from angle a0 to a1 (radians, 0 = 12 o'clock, clockwise) */
function arc(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) a1 = a0 + Math.PI * 2 - 1e-4;
  const p = (r: number, a: number) => `${cx + r * Math.sin(a)},${cy - r * Math.cos(a)}`;
  const big = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(r1, a0)} A${r1},${r1} 0 ${big} 1 ${p(r1, a1)} L${p(r0, a1)} A${r0},${r0} 0 ${big} 0 ${p(r0, a0)} Z`;
}

/** each project's share of the bugs (of one column's when `col` is set) */
function Pie({ view, col, slotOf, label, selProject, onPickProject }: {
  view: HeatView | null; col: number | null; slotOf: (project: string) => number; label: string;
  selProject?: string; onPickProject?: (project: string) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (!view) return <div className="w-empty">Loading…</div>;
  const colLabel = col !== null && col >= 0 ? view.columns[col]?.label : null;
  const slices0 = view.rows.filter((r) => r.total.value !== null)
    .map((r) => ({ id: r.project, label: r.label, slot: slotOf(r.project), n: (colLabel ? r.cells[col!]?.value : r.total.value) ?? 0 }))
    .filter((x) => x.n > 0);
  const total = slices0.reduce((a, x) => a + x.n, 0);
  if (!total) return <div className="w-empty">No bugs{colLabel ? ` in ${colLabel}` : ''}.</div>;
  const H = 220, cx = 120, cy = H / 2, r1 = 92, r0 = 56;
  const turn = (upTo: number) => (slices0.slice(0, upTo).reduce((t, x) => t + x.n, 0) / total) * Math.PI * 2;
  const slices = slices0.map((x, i) => ({ ...x, a0: turn(i), a1: turn(i + 1) }));
  const hs = hover !== null ? slices[hover] : null;
  const pick = (id: string) => onPickProject?.(id);
  return (
    <div className="bt-pie hm-pie">
      <svg viewBox={`0 0 240 ${H}`} width={240} height={H} role="img" onMouseLeave={() => setHover(null)}
        aria-label={`${label}${colLabel ? ` in ${colLabel}` : ''}: ${slices.map((x) => `${x.label} ${x.n} (${pct(x.n, total)})`).join(', ')}`}>
        {slices.map((x, i) => {
          const out = hover === i || selProject === x.id;
          return <path key={x.id} d={arc(cx, cy, r0, out ? r1 + 5 : r1, x.a0, x.a1)} fill={color(x.slot)} className="bt-slice"
            style={onPickProject ? { cursor: 'pointer' } : undefined} onMouseEnter={() => setHover(i)} onClick={() => pick(x.id)} />;
        })}
        <text x={cx} y={cy - 2} textAnchor="middle" className="bt-pie-n">{hs ? hs.n : total}</text>
        <text x={cx} y={cy + 15} textAnchor="middle" className="bt-axis">{hs ? `${hs.label.length > 16 ? hs.label.slice(0, 15) + '…' : hs.label} · ${pct(hs.n, total)}` : `bugs${colLabel ? ` · ${colLabel}` : ''}`}</text>
      </svg>
      <div className="bt-pie-legend">
        {slices.map((x, i) => (
          <div key={x.id} className={'bt-pie-row' + (hover === i || selProject === x.id ? ' on' : '')} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
            onClick={() => pick(x.id)} style={onPickProject ? { cursor: 'pointer' } : undefined}
            title={onPickProject ? (selProject === x.id ? 'Click to clear the project' : 'Click to select the project') : undefined}>
            <span className="bt-swatch" style={{ background: color(x.slot) }} aria-hidden="true" />
            <span className="bt-pie-name">{x.label}</span><b>{x.n}</b><span className="muted">{pct(x.n, total)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** status categories, bottom of the stack first; colours as the summary tiles and task lists use them */
const CATS = [
  { k: 'todo', label: 'Open', color: 'var(--warn)' },
  { k: 'inprogress', label: 'In progress', color: 'var(--accent)' },
  { k: 'done', label: 'Done', color: 'var(--band-green)' },
] as const;

/** a count that opens its bugs in Jira (plain text without a link or with nothing to show) */
function JqlCount({ n, jql, openJql, title, className }: { n: number; jql: string | null; openJql?: (jql: string) => void; title: string; className?: string }) {
  if (!n || !jql || !openJql) return <span className={className}>{n}</span>;
  return <button type="button" className={'link hm-st-n' + (className ? ' ' + className : '')} title={`${title} — open in Jira`} onClick={(e) => { e.stopPropagation(); openJql(jql); }}>{n}<span className="hm-st-go" aria-hidden="true">↗</span></button>;
}

/** the period's bugs by status: stacked per month, then a per-project table */
function StatusChart({ st, W, selColId, onPickCol, selProject, onPickProject, openJql }: {
  st: StatusView; W: number; selColId?: string; onPickCol?: (id: string) => void;
  selProject?: string; onPickProject?: (project: string) => void; openJql?: (jql: string) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const ms = st.months;
  const H = 190, L = 32, R = 10, T = 12, B = 24;
  const max = Math.max(1, ...ms.map((m) => m.total));
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((s) => max / s <= 5) ?? Math.ceil(max / 5);
  const top = Math.ceil(max / step) * step;
  const slot = ms.length ? Math.max(0, W - L - R) / ms.length : 0;
  const x = (i: number) => L + slot * (i + 0.5);
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  const barW = Math.max(6, Math.min(40, slot * 0.62));
  const selIdx = selColId ? ms.findIndex((m) => m.id === selColId) : -1;
  const tipAt = hover === null || !W ? 0 : (x(hover) / W) * 100;
  const pctOpen = (c: StatusCounts) => (c.total ? `${Math.round((c.todo / c.total) * 100)}%` : '–');
  return (
    <>
      <div className="bt-legend">
        {CATS.map((c) => <span key={c.k} className="bt-key"><span className="bt-swatch" style={{ background: c.color }} aria-hidden="true" />{c.label} <span className="muted">{st.all[c.k]}</span></span>)}
      </div>
      {W > 0 && (
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" onMouseLeave={() => setHover(null)}
          aria-label={`Bugs by status per month: ${ms.map((m) => `${m.label} ${m.todo} open, ${m.inprogress} in progress, ${m.done} done`).join('; ')}`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className={t === 0 ? 'bt-base' : 'bt-grid'} />
              <text x={L - 6} y={y(t) + 3.5} textAnchor="end" className="bt-axis">{t}</text>
            </g>
          ))}
          {selIdx >= 0 && <rect x={x(selIdx) - slot / 2} y={T} width={slot} height={H - T - B} className="hm-trend-sel" />}
          {hover !== null && hover !== selIdx && <rect x={x(hover) - slot / 2} y={T} width={slot} height={H - T - B} className="bt-band" />}
          {ms.map((m, i) => {
            // stack bottom-up (open first); a 2px surface gap between segments, the top one rounded
            const parts = CATS.map((c) => ({ c, v: m[c.k] })).filter((p) => p.v > 0);
            let base = 0;
            return (
              <g key={m.id}>
                {parts.map((p, k) => {
                  const y0 = y(base), y1 = y(base + p.v); base += p.v;
                  const gap = k < parts.length - 1 ? 2 : 0, h = Math.max(0, y0 - y1 - gap), last = k === parts.length - 1;
                  const r = last ? Math.min(3, barW / 2, h) : 0, bx = x(i) - barW / 2, by = y1 + gap;
                  return h > 0 ? <path key={p.c.k} fill={p.c.color}
                    d={`M${bx},${by + h} V${by + r} Q${bx},${by} ${bx + r},${by} H${bx + barW - r} Q${bx + barW},${by} ${bx + barW},${by + r} V${by + h} Z`} /> : null;
                })}
                <text x={x(i)} y={H - 8} textAnchor="middle" className={'bt-axis' + (i === selIdx ? ' hm-trend-on' : '')}>{m.label}</text>
              </g>
            );
          })}
          {ms.map((m, i) => (
            <rect key={m.id} x={x(i) - slot / 2} y={0} width={slot} height={H} fill="transparent"
              style={onPickCol && m.total > 0 ? { cursor: 'pointer' } : undefined}
              onMouseEnter={() => setHover(i)} onClick={onPickCol && m.total > 0 ? () => onPickCol(m.id) : undefined} />
          ))}
        </svg>
      )}
      {hover !== null && ms[hover] && (
        <div className={'bt-tip' + (tipAt > 60 ? ' left' : '')} style={{ left: `${tipAt}%` }} role="status">
          <div className="bt-tip-h">{ms[hover].label}{onPickCol && ms[hover].total > 0 ? (hover === selIdx ? ' · click to clear' : ' · click to select') : ''}</div>
          {[...CATS].reverse().map((c) => (
            <div key={c.k} className="bt-tip-row"><span className="bt-swatch" style={{ background: c.color }} aria-hidden="true" />{c.label}<b>{ms[hover][c.k]}</b></div>
          ))}
          <div className="bt-tip-row bt-tip-sum">Total<b>{ms[hover].total}</b></div>
          {ms[hover].total > 0 && <div className="bt-tip-row muted">{pctOpen(ms[hover])} still open</div>}
        </div>
      )}
      {st.projects.length > 0 && (
        <table className="hm-st-table" data-copy-table>
          {openJql && <caption className="hm-st-cap muted small">Click a number to open those bugs in Jira{onPickProject ? ' · click a row to select the project' : ''}</caption>}
          <thead><tr><th>Project</th><th className="num">Total</th>{CATS.map((c) => <th key={c.k} className="num">{c.label}</th>)}<th className="num" title="Open (To Do) as a share of the project's bugs">% open</th><th className="hm-st-bar-h" aria-label="Split" /></tr></thead>
          <tbody>
            {st.projects.map((p) => (
              <tr key={p.project} className={(onPickProject ? 'hm-st-click' : '') + (selProject === p.project ? ' on' : '')}
                onClick={onPickProject ? () => onPickProject(p.project) : undefined}
                title={onPickProject ? (selProject === p.project ? 'Click to clear the project' : 'Click to select the project') : undefined}>
                <td>{p.name}</td>
                <td className="num"><JqlCount n={p.total} jql={p.jql.total} openJql={openJql} title={`${p.name}: all ${p.total}`} /></td>
                {CATS.map((c) => <td key={c.k} className="num"><JqlCount n={p[c.k]} jql={p.jql[c.k]} openJql={openJql} title={`${p.name}: ${p[c.k]} ${c.label.toLowerCase()}`} className={c.k === 'todo' && p.todo ? 'warn-text' : undefined} /></td>)}
                <td className="num muted">{pctOpen(p)}</td>
                <td className="hm-st-bar">{p.total > 0 && <span className="hm-st-track">{CATS.map((c) => (p[c.k] ? <i key={c.k} style={{ width: `${(p[c.k] / p.total) * 100}%`, background: c.color }} /> : null))}</span>}</td>
              </tr>
            ))}
          </tbody>
          {st.projects.length > 1 && (
            <tfoot><tr>
              <td>Total</td>
              <td className="num"><JqlCount n={st.all.total} jql={st.all.jql.total} openJql={openJql} title={`All ${st.all.total}`} /></td>
              {CATS.map((c) => <td key={c.k} className="num"><JqlCount n={st.all[c.k]} jql={st.all.jql[c.k]} openJql={openJql} title={`${st.all[c.k]} ${c.label.toLowerCase()}`} /></td>)}
              <td className="num muted">{pctOpen(st.all)}</td><td />
            </tr></tfoot>
          )}
        </table>
      )}
    </>
  );
}

export function HeatTrend({ view, projectView, slotOf, label, selCol = null, onPick, selProject, onPickProject, selColId, onPickCol, openJql, dim = false }: {
  /** the status view: select a month by its id (it may sit inside a quarter column) */
  selColId?: string;
  onPickCol?: (id: string) => void;
  openJql?: (jql: string) => void;
  view: HeatView;
  /** the same selection with project rows, for the pie (null while it loads) */
  projectView: HeatView | null;
  selProject?: string;
  onPickProject?: (project: string) => void;
  /** a project's fixed colour slot (its place among the registry's enabled projects) */
  slotOf: (project: string) => number;
  label: string;
  selCol?: number | null;
  onPick?: (col: number) => void;
  dim?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [kind, setKindState] = useState<TrendKind>(loadKind);
  const setKind = (k: TrendKind) => { setKindState(k); setHover(null); try { localStorage.setItem(KIND_KEY, k); } catch { /* storage unavailable */ } };
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setW(Math.floor(el.clientWidth));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cols = view.columns;
  const byProject = view.rowDim === 'project';
  const series: Series[] = byProject
    ? view.rows.filter((r: HeatRow) => r.total.value !== null).map((r) => ({
        id: r.id, label: r.label, slot: slotOf(r.project), values: r.cells.map((c) => c.value ?? 0), total: r.total.value ?? 0 }))
    : [{ id: 'total', label: 'Bugs', slot: 0, values: view.totals.cells.map((c) => c.value ?? 0), total: view.totals.total.value ?? 0 }];
  const sums = cols.map((_, i) => series.reduce((a, s) => a + s.values[i], 0));
  const drawn = cols.length > 0 && series.length > 0;

  const H = 190, L = 32, R = 10, T = 12, B = 24;
  // neither bars (grouped) nor lines stack: the scale is the largest single value
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((s) => max / s <= 5) ?? Math.ceil(max / 5);
  const top = Math.ceil(max / step) * step;
  const slot = cols.length ? Math.max(0, W - L - R) / cols.length : 0;
  const x = (i: number) => L + slot * (i + 0.5);
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  // grouped bars: the column's group takes ~72% of its slot, a 2px surface gap between bars
  const nb = Math.max(1, series.length);
  const barW = Math.max(2, Math.min(nb === 1 ? 40 : 18, (slot * 0.72 - 2 * (nb - 1)) / nb));
  const groupW = barW * nb + 2 * (nb - 1);
  const tipLeft = hover === null || !W ? 0 : (x(hover) / W) * 100;
  const aria = `${label}: ${cols.map((c, i) => `${c.label} ${sums[i]}`).join(', ')}`;

  // ── radar ──
  const RH = 280, cx = W / 2, cy = RH / 2, rad = Math.max(40, Math.min(W / 2 - 44, RH / 2 - 26));
  const n = cols.length;
  const ang = (i: number) => -Math.PI / 2 + (2 * Math.PI * i) / n;
  const rmax = Math.max(1, ...series.flatMap((s) => s.values));
  const rstep = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((s) => rmax / s <= 4) ?? Math.ceil(rmax / 4);
  const rtop = Math.ceil(rmax / rstep) * rstep;
  const rings = Array.from({ length: rtop / rstep }, (_, i) => (i + 1) * rstep);
  const pt = (i: number, v: number) => { const r = (rad * v) / rtop; return [cx + r * Math.cos(ang(i)), cy + r * Math.sin(ang(i))] as const; };
  const ring = (v: number) => cols.map((_, i) => pt(i, v).join(',')).join(' ');
  /** a spoke's hit area: the wedge halfway to each neighbour */
  const wedge = (i: number) => {
    const r = rad + 22, a0 = ang(i) - Math.PI / n, a1 = ang(i) + Math.PI / n;
    return `M${cx},${cy} L${cx + r * Math.cos(a0)},${cy + r * Math.sin(a0)} A${r},${r} 0 0 1 ${cx + r * Math.cos(a1)},${cy + r * Math.sin(a1)} Z`;
  };
  const radar = (
    <svg viewBox={`0 0 ${W} ${RH}`} width={W} height={RH} role="img" aria-label={aria}>
      {selCol !== null && selCol >= 0 && <path d={wedge(selCol)} className="hm-trend-sel" />}
      {hover !== null && hover !== selCol && <path d={wedge(hover)} className="bt-band" />}
      {rings.map((v) => <polygon key={v} points={ring(v)} fill="none" className={v === rtop ? 'bt-base' : 'bt-grid'} />)}
      {cols.map((c, i) => { const [ex, ey] = pt(i, rtop); return <line key={c.id} x1={cx} y1={cy} x2={ex} y2={ey} className="bt-grid" />; })}
      {rings.map((v) => <text key={v} x={cx + 3} y={cy - (rad * v) / rtop + 10} className="bt-axis">{v}</text>)}
      {series.map((s) => (
        <polygon key={s.id} points={s.values.map((v, i) => pt(i, v).join(',')).join(' ')}
          fill={color(s.slot)} fillOpacity={series.length > 1 ? 0.08 : 0.16} stroke={color(s.slot)} strokeWidth={2} strokeLinejoin="round" />
      ))}
      {hover !== null && series.map((s) => { const [px, py] = pt(hover, s.values[hover]); return <circle key={s.id} cx={px} cy={py} r={4} fill={color(s.slot)} className="bt-dot" />; })}
      {cols.map((c, i) => {
        const a = ang(i), lx = cx + (rad + 14) * Math.cos(a), ly = cy + (rad + 14) * Math.sin(a);
        const anchor = Math.abs(Math.cos(a)) < 0.2 ? 'middle' : Math.cos(a) > 0 ? 'start' : 'end';
        return <text key={c.id} x={lx} y={ly + 3.5} textAnchor={anchor} className={'bt-axis' + (i === selCol ? ' hm-trend-on' : '')}>{c.label}</text>;
      })}
      {cols.map((c, i) => (
        <path key={c.id} d={wedge(i)} fill="transparent" style={onPick && sums[i] > 0 ? { cursor: 'pointer' } : undefined}
          onMouseEnter={() => setHover(i)} onClick={onPick && sums[i] > 0 ? () => onPick(i) : undefined} />
      ))}
    </svg>
  );
  // the tooltip sits beside the hovered spoke's label (radar) or bar (bars), flipping left past 60%
  const tipAt = hover === null || !W ? 0 : kind === 'radar' ? ((cx + (rad + 14) * Math.cos(ang(hover))) / W) * 100 : tipLeft;

  return (
    <div className={'bt hm-trend' + (dim ? ' hm-dim' : '')}>
      <div className="hm-trend-head">
        {series.length > 1 && kind !== 'pie' && kind !== 'status' ? (
          <div className="bt-legend">
            {series.map((s) => (
              <span key={s.id} className="bt-key"><span className="bt-swatch" style={{ background: color(s.slot) }} aria-hidden="true" />{s.label} <span className="muted">{s.total}</span></span>
            ))}
          </div>
        ) : <span />}
        <div className="seg" role="group" aria-label="Chart type">
          {KINDS.map((k) => (
            <button key={k.id} type="button" className={'chip' + (kind === k.id ? ' on' : '')} onClick={() => setKind(k.id)}>{k.label}</button>
          ))}
        </div>
      </div>
      <div className="bt-plot" ref={box} onMouseLeave={() => setHover(null)}>
        {W > 0 && drawn && kind === 'radar' && radar}
        {kind === 'status' && (view.status
          ? <StatusChart st={view.status} W={W} selColId={selColId} onPickCol={onPickCol} selProject={selProject} onPickProject={onPickProject} openJql={openJql} />
          : <div className="w-empty">Loading…</div>)}
        {kind === 'pie' && <Pie view={projectView} col={selCol} slotOf={slotOf} label={label} selProject={selProject} onPickProject={onPickProject} />}
        {W > 0 && drawn && (kind === 'bars' || kind === 'line') && (
          <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={aria}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className={t === 0 ? 'bt-base' : 'bt-grid'} />
                <text x={L - 6} y={y(t) + 3.5} textAnchor="end" className="bt-axis">{t}</text>
              </g>
            ))}
            {selCol !== null && selCol >= 0 && <rect x={x(selCol) - slot / 2} y={T} width={slot} height={H - T - B} className="hm-trend-sel" />}
            {hover !== null && hover !== selCol && <rect x={x(hover) - slot / 2} y={T} width={slot} height={H - T - B} className="bt-band" />}
            {kind === 'line' && hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="bt-cross" />}
            {kind === 'line' && series.map((s) => (
              <path key={s.id} d={smoothPath(s.values.map((v, i) => [x(i), y(v)]))} fill="none"
                stroke={color(s.slot)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {kind === 'line' && hover !== null && series.map((s) => <circle key={s.id} cx={x(hover)} cy={y(s.values[hover])} r={4} fill={color(s.slot)} className="bt-dot" />)}
            {cols.map((c, i) => {
              // bars: side by side in legend order (a zero keeps its place, so a project is always in the same spot)
              const x0 = x(i) - groupW / 2;
              return (
                <g key={c.id}>
                  {kind === 'bars' && series.map((s, k) => (
                    <path key={s.id} d={barPath(x0 + k * (barW + 2), y(s.values[i]), barW, y(0) - y(s.values[i]))} fill={color(s.slot)} />
                  ))}
                  <text x={x(i)} y={H - 8} textAnchor="middle" className={'bt-axis' + (i === selCol ? ' hm-trend-on' : '')}>{c.label}</text>
                </g>
              );
            })}
            {cols.map((c, i) => (
              <rect key={c.id} x={x(i) - slot / 2} y={0} width={slot} height={H} fill="transparent"
                style={onPick && sums[i] > 0 ? { cursor: 'pointer' } : undefined}
                onMouseEnter={() => setHover(i)} onClick={onPick && sums[i] > 0 ? () => onPick(i) : undefined} />
            ))}
          </svg>
        )}
        {kind !== 'pie' && kind !== 'status' && hover !== null && cols[hover] && (
          <div className={'bt-tip' + (tipAt > 60 ? ' left' : '')} style={{ left: `${tipAt}%` }} role="status">
            <div className="bt-tip-h">{cols[hover].label}{onPick && sums[hover] > 0 ? (hover === selCol ? ' · click to clear' : ' · click to select') : ''}</div>
            {series.map((s) => (
              <div key={s.id} className="bt-tip-row"><span className="bt-swatch" style={{ background: color(s.slot) }} aria-hidden="true" />{s.label}<b>{s.values[hover]}</b></div>
            ))}
            {series.length > 1 && <div className="bt-tip-row bt-tip-sum">Total<b>{sums[hover]}</b></div>}
          </div>
        )}
      </div>
    </div>
  );
}
