// A person's burn across sprints (sprint report → person panel), from SprintBurn rows:
//   bar  — per sprint, three bars in days: capacity, committed, burned
//   line — per sprint, burned and committed as a share of capacity (100% = their capacity)
// Rows that carry overtime (HR's Overtime Record, the individual quarter view) add a fourth
// measure, overtime in days (hours ÷ 6, the app's 1 d = 6 h), so it shares the days scale.
// Two charts, never one with two y-axes: days and % don't share a scale.
// Colour per measure is a fixed slot (--series-1..3), legend above, hover
// tooltip per sprint on both; the numbers copy as a table (data-copy-table).
// Drawn at the container's real pixel width.
import { useLayoutEffect, useRef, useState } from 'react';
import type { SprintBurn } from '../api.ts';
import { copyTable } from '../copy.ts';
import { SPRINT_HOURS_PER_DAY } from '../../backend/domain/sprintReport.ts';
import { smoothPath } from '../smoothPath.ts';

/** a sprint's burn, plus its overtime when the caller has read it (null/absent: not read) */
export type BurnRow = SprintBurn & { ot?: { hours: number; entries: number; pending: number } | null };
const otDays = (r: BurnRow) => Math.max(0, r.ot?.hours ?? 0) / SPRINT_HOURS_PER_DAY;
const otPct = (r: BurnRow) => (r.capacity > 0 ? otDays(r) / r.capacity : null);
const OT = { k: 'ot', label: 'Overtime', color: 'var(--series-4)' } as const;
type Measure = { k: 'capacity' | 'committed' | 'burned' | 'ot'; label: string; color: string };
const measuresOf = (rows: BurnRow[]): Measure[] => (rows.some((r) => r.ot) ? [...MEASURES, OT] : [...MEASURES]);
const valueOf = (r: BurnRow, k: Measure['k']) => (k === 'ot' ? otDays(r) : r[k]);

const d1 = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const pc = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
const MEASURES = [
  { k: 'capacity', label: 'Capacity', color: 'var(--series-1)' },
  { k: 'committed', label: 'Committed', color: 'var(--series-2)' },
  { k: 'burned', label: 'Burned', color: 'var(--series-3)' },
] as const;

/** 4–5 round ticks from 0 to at least max */
function ticks(max: number): number[] {
  const raw = Math.max(max, 1) / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.001 || out.length < 2; v += step) out.push(Math.round(v * 100) / 100);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}
/** a bar: square bottom on the baseline, 3px-rounded top */
const barPath = (x: number, y: number, w: number, h: number) => {
  if (h <= 0) return '';
  const r = Math.min(3, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
};

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.floor(el.clientWidth)));
    ro.observe(el);
    setW(Math.floor(el.clientWidth));
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function Tip({ r, x, w }: { r: BurnRow; x: number; w: number }) {
  const left = Math.min(Math.max(x - 90, 0), Math.max(0, w - 180));
  return (
    <div className="sbc-tip" style={{ left }} role="status">
      <b>{r.label}{r.current ? ' · now' : ''}</b> <span className="muted">{r.start} → {r.end}</span>
      <div><i style={{ background: 'var(--series-1)' }} />Capacity <b>{d1(r.capacity)} d</b></div>
      <div><i style={{ background: 'var(--series-2)' }} />Committed <b>{d1(r.committed)} d</b> <span className="muted">· {pc(r.committedPct)}</span></div>
      <div><i style={{ background: 'var(--series-3)' }} />Burned <b>{d1(r.burned)} d</b> <span className="muted">· {pc(r.burnedPct)}</span></div>
      {r.ot && <div><i style={{ background: OT.color }} />Overtime <b>{d1(r.ot.hours)} h</b> <span className="muted">· {d1(otDays(r))} d · {pc(otPct(r))}{r.ot.entries ? ` · ${r.ot.entries} entr${r.ot.entries === 1 ? 'y' : 'ies'}` : ''}{r.ot.pending ? ` · ${d1(r.ot.pending)} h awaiting approval` : ''}</span></div>}
      {!r.current && r.carried > 0 && <div className="muted">{d1(r.carried)} d not finished in the sprint</div>}
      <div className="muted">{r.tickets} ticket{r.tickets === 1 ? '' : 's'}</div>
    </div>
  );
}

const H = 170, PAD = { l: 34, r: 12, t: 10, b: 24 };

function BarChart({ rows, onPick }: { rows: BurnRow[]; onPick?: (i: number) => void }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const ms = measuresOf(rows), n = ms.length;
  const max = Math.max(...rows.flatMap((r) => ms.map((m) => valueOf(r, m.k))), 1);
  const ts = ticks(max), top = ts[ts.length - 1];
  const iw = Math.max(0, W - PAD.l - PAD.r), ih = H - PAD.t - PAD.b;
  const gw = rows.length ? iw / rows.length : 0;
  const bw = Math.max(3, Math.min(16, (gw * 0.7 - 2 * (n - 1)) / n));
  const y = (v: number) => PAD.t + ih - (v / top) * ih;
  return (
    <div className="sbc-chart" ref={ref} onMouseLeave={() => setHover(null)}>
      {W > 0 && (
        <svg width={W} height={H} role="img" aria-label={`Capacity, committed, burned${n > 3 ? ' and overtime' : ''} per sprint, in days`}>
          {ts.map((t) => <g key={t}><line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="sbc-grid" /><text x={PAD.l - 6} y={y(t) + 3} className="sbc-ax" textAnchor="end">{d1(t)}</text></g>)}
          {rows.map((r, i) => {
            const cx = PAD.l + gw * i + gw / 2, x0 = cx - (bw * n + 2 * (n - 1)) / 2;
            return (
              <g key={r.sprint}>
                {hover === i && <rect x={PAD.l + gw * i} y={PAD.t} width={gw} height={ih} className="sbc-hover" />}
                {ms.map((m, j) => { const v = valueOf(r, m.k); return <path key={m.k} d={barPath(x0 + j * (bw + 2), y(v), bw, PAD.t + ih - y(v))} fill={m.color} />; })}
                <text x={cx} y={H - 8} className={'sbc-ax' + (r.current ? ' now' : '')} textAnchor="middle">{r.label}{r.current ? ' · now' : ''}</text>
                <rect x={PAD.l + gw * i} y={0} width={gw} height={H} fill="transparent" onMouseEnter={() => setHover(i)}
                  style={onPick ? { cursor: 'pointer' } : undefined} onClick={onPick ? () => onPick(i) : undefined} />
              </g>
            );
          })}
          <line x1={PAD.l} x2={W - PAD.r} y1={y(0)} y2={y(0)} className="sbc-base" />
        </svg>
      )}
      {hover !== null && rows[hover] && <Tip r={rows[hover]} x={PAD.l + gw * hover + gw / 2} w={W} />}
    </div>
  );
}

function LineChart({ rows, onPick }: { rows: BurnRow[]; onPick?: (i: number) => void }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const withOt = rows.some((r) => r.ot);
  const vals = rows.flatMap((r) => [r.burnedPct ?? 0, r.committedPct ?? 0, withOt ? otPct(r) ?? 0 : 0]);
  const ts = ticks(Math.max(1, ...vals) * 100).map((t) => t / 100), top = ts[ts.length - 1];
  const iw = Math.max(0, W - PAD.l - PAD.r - 104), ih = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (rows.length > 1 ? (iw * i) / (rows.length - 1) : iw / 2);
  const y = (v: number) => PAD.t + ih - (v / top) * ih;
  const lines: { k: string; label: string; color: string; v: (r: BurnRow) => number | null; dash?: string }[] = [
    { k: 'committedPct', label: 'Committed', color: 'var(--series-2)', v: (r) => r.committedPct },
    { k: 'burnedPct', label: 'Burned', color: 'var(--series-3)', v: (r) => r.burnedPct },
    ...(withOt ? [{ k: 'otPct', label: 'Overtime', color: OT.color, v: otPct, dash: '5 4' }] : []),
  ];
  const step = rows.length > 1 ? iw / (rows.length - 1) : iw;
  return (
    <div className="sbc-chart" ref={ref} onMouseLeave={() => setHover(null)}>
      {W > 0 && (
        <svg width={W} height={H} role="img" aria-label={`Burned, committed${withOt ? ' and overtime' : ''} as a share of capacity, per sprint`}>
          {ts.map((t) => <g key={t}><line x1={PAD.l} x2={PAD.l + iw} y1={y(t)} y2={y(t)} className="sbc-grid" /><text x={PAD.l - 6} y={y(t) + 3} className="sbc-ax" textAnchor="end">{Math.round(t * 100)}%</text></g>)}
          <line x1={PAD.l} x2={PAD.l + iw} y1={y(1)} y2={y(1)} className="sbc-cap" />
          <text x={PAD.l + iw + 6} y={y(1) + 3} className="sbc-ax">= capacity</text>
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={PAD.t + ih} className="sbc-cross" />}
          {lines.map((l) => {
            const pts = rows.map((r, i) => [x(i), y(l.v(r) ?? 0)] as const);
            const last = pts[pts.length - 1];
            return (
              <g key={l.k}>
                <path d={smoothPath(pts.map(([px, py]) => [px, py]))} fill="none" stroke={l.color} strokeWidth={2} strokeLinejoin="round" strokeDasharray={l.dash} />
                {pts.map(([px, py], i) => <circle key={i} cx={px} cy={py} r={hover === i ? 5 : 4} fill={l.color} stroke="var(--panel)" strokeWidth={2} />)}
                {last && <text x={last[0] + 9} y={last[1] + 3} className="sbc-end">{l.label} {pc(l.v(rows[rows.length - 1]))}</text>}
              </g>
            );
          })}
          {rows.map((r, i) => (
            <g key={r.sprint}>
              <text x={x(i)} y={H - 8} className={'sbc-ax' + (r.current ? ' now' : '')} textAnchor="middle">{r.label}{r.current ? ' · now' : ''}</text>
              <rect x={x(i) - step / 2} y={0} width={step} height={H} fill="transparent" onMouseEnter={() => setHover(i)}
                style={onPick ? { cursor: 'pointer' } : undefined} onClick={onPick ? () => onPick(i) : undefined} />
            </g>
          ))}
          <line x1={PAD.l} x2={PAD.l + iw} y1={y(0)} y2={y(0)} className="sbc-base" />
        </svg>
      )}
      {hover !== null && rows[hover] && <Tip r={rows[hover]} x={x(hover)} w={W} />}
    </div>
  );
}

/** the person's sprints as a bar chart (days) and a line chart (% of capacity) */
/** `onPick`: clicking a sprint (its column) */
export function SprintBurnChart({ rows, onPick }: { rows: BurnRow[]; onPick?: (i: number) => void }) {
  const withOt = rows.some((r) => r.ot);
  const table = copyTable([
    ['Sprint', 'Dates', 'Capacity (d)', 'Committed (d)', 'Burned (d)', 'Burned % of capacity', 'Committed % of capacity', 'Not finished (d)', 'Tickets', ...(withOt ? ['Overtime (h)', 'Overtime (d)', 'Overtime % of capacity'] : [])],
    ...rows.map((r) => [r.label + (r.current ? ' (now)' : ''), `${r.start} → ${r.end}`, d1(r.capacity), d1(r.committed), d1(r.burned), pc(r.burnedPct), pc(r.committedPct), r.current ? '—' : d1(r.carried), r.tickets,
      ...(withOt ? [r.ot ? d1(r.ot.hours) : '—', r.ot ? d1(otDays(r)) : '—', r.ot ? pc(otPct(r)) : '—'] : [])]),
  ]);
  return (
    <div className="sbc" data-copy-table={table}>
      <div className="row wrap small sbc-legend" aria-hidden="true">
        {measuresOf(rows).map((m) => <span key={m.k}><i style={{ background: m.color }} />{m.label}{m.k === 'ot' ? ' (h ÷ 6)' : ''}</span>)}
      </div>
      <div className="sbc-h small muted">Days per sprint</div>
      <BarChart rows={rows} onPick={onPick} />
      <div className="sbc-h small muted">Share of capacity per sprint</div>
      <LineChart rows={rows} onPick={onPick} />
    </div>
  );
}
