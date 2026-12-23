// Customer-reported bugs as a chart, from a BugTrend (bugGroups.ts):
//   line — bugs reported per week, one smooth line per group
//   bar  — the same weeks as stacked bars, one segment per group
//   pie  — each group's share of all of them (a donut)
// One axis (bugs). Colour per group comes from a fixed slot (--series-1..5,
// "Other" neutral) so a filter or a chart switch never repaints a group.
// Legend always for 2+ groups; direct end labels on up to 4 lines; hover
// tooltips on every mark. The table view is the widget's Counts view.
// Drawn at the container's real pixel width (never stretched).
import { useLayoutEffect, useRef, useState } from 'react';
import type { BugTrend as Trend, TrendSeries } from '../bugGroups.ts';
import { smoothPath } from '../smoothPath.ts';

export type ChartKind = 'line' | 'bar' | 'pie';
/** a sprint on the team calendar, dates YYYY-MM-DD (end inclusive) */
export interface ChartSprint { name: string; start: string; end: string }
const days = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
const weekEnd = (d: string) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 6); return x.toISOString().slice(0, 10); };
const color = (slot: number | null) => (slot === null ? 'var(--series-other)' : `var(--series-${slot + 1})`);
const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '–');

/** a bar segment: square bottom, 3px-rounded top when it is the top of its stack */
const barPath = (x: number, y: number, w: number, h: number, round: boolean) => {
  if (h <= 0) return '';
  const r = round ? Math.min(3, w / 2, h) : 0;
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
};

/** a donut slice from angle a0 to a1 (radians, 0 = 12 o'clock, clockwise) */
function arc(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const full = a1 - a0 >= Math.PI * 2 - 1e-6;
  if (full) a1 = a0 + Math.PI * 2 - 1e-4;
  const p = (r: number, a: number) => `${cx + r * Math.sin(a)},${cy - r * Math.cos(a)}`;
  const big = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(r1, a0)} A${r1},${r1} 0 ${big} 1 ${p(r1, a1)} L${p(r0, a1)} A${r0},${r0} 0 ${big} 0 ${p(r0, a0)} Z`;
}

function Legend({ series, total, showPct }: { series: TrendSeries[]; total: number; showPct?: boolean }) {
  if (series.length < 2) return null;
  return (
    <div className="bt-legend" data-copy-line>
      {series.map((s) => (
        <span key={s.id} className="bt-key"><span className="bt-swatch" style={{ background: color(s.slot) }} aria-hidden="true" />{s.label} <span className="muted">{s.total}{showPct ? ` · ${pct(s.total, total)}` : ''}</span></span>
      ))}
    </div>
  );
}

export function BugTrend({ trend, label, kind = 'line', sprints = [], today = '' }: { trend: Trend; label: string; kind?: ChartKind; sprints?: ChartSprint[]; today?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  // draw at the real width: a viewBox stretched to 100% would scale text and lines up with the widget
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  const drawn = trend.weeks.length > 0 && trend.series.length > 0;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => { const w = Math.round(el.getBoundingClientRect().width); if (w > 0) setW(Math.max(280, w)); };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawn, kind]);
  useLayoutEffect(() => setHover(null), [kind]);
  const { weeks, series } = trend;
  if (!drawn) return <div className="w-empty">No customer-reported bug in these weeks.</div>;
  const total = series.reduce((a, s) => a + s.total, 0);
  const aria = `${label}: ${series.map((s) => `${s.label} ${s.total}`).join(', ')}`;

  if (kind === 'pie') {
    const H = 220, cx = Math.min(W / 2, 130), cy = H / 2, r1 = 96, r0 = 58;
    let a = 0;
    const slices = series.map((s, i) => { const a0 = a; a += (s.total / total) * Math.PI * 2; return { s, i, a0, a1: a }; });
    const hs = hover !== null ? slices[hover] : null;
    return (
      <div className="bt">
        <div className="bt-plot bt-pie" ref={box}>
          <svg viewBox={`0 0 ${Math.min(W, 260)} ${H}`} width={Math.min(W, 260)} height={H} role="img" aria-label={aria} onMouseLeave={() => setHover(null)}>
            {slices.map(({ s, i, a0, a1 }) => (
              <path key={s.id} d={arc(cx, cy, r0, hover === i ? r1 + 4 : r1, a0, a1)} fill={color(s.slot)} className="bt-slice"
                onMouseEnter={() => setHover(i)} />
            ))}
            <text x={cx} y={cy - 2} textAnchor="middle" className="bt-pie-n">{hs ? hs.s.total : total}</text>
            <text x={cx} y={cy + 15} textAnchor="middle" className="bt-axis">{hs ? `${hs.s.label.length > 16 ? hs.s.label.slice(0, 15) + '…' : hs.s.label} · ${pct(hs.s.total, total)}` : total === 1 ? 'bug' : 'bugs'}</text>
          </svg>
          <div className="bt-pie-legend" data-copy-line>
            {series.map((s, i) => (
              <div key={s.id} className={'bt-pie-row' + (hover === i ? ' on' : '')} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                <span className="bt-swatch" style={{ background: color(s.slot) }} aria-hidden="true" />
                <span className="bt-pie-name">{s.label}</span><b>{s.total}</b><span className="muted">{pct(s.total, total)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const direct = kind === 'line' && series.length <= 4;
  const H = 236, L = 30, R = direct ? 118 : 14, T = 28, B = 26;
  const sums = weeks.map((_, i) => series.reduce((a, s) => a + s.values[i], 0));
  const max = Math.max(1, ...(kind === 'bar' ? sums : series.flatMap((s) => s.values)));
  const step = max > 20 ? 10 : max > 10 ? 5 : max > 4 ? 2 : 1;
  const top = Math.ceil(max / step) * step;
  // bars sit in the middle of each week's slot; lines run edge to edge
  const slot = (W - L - R) / (kind === 'bar' ? weeks.length : Math.max(1, weeks.length - 1));
  const x = (i: number) => (kind === 'bar' ? L + slot * (i + 0.5) : L + (weeks.length === 1 ? (W - L - R) / 2 : i * slot));
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  const every = Math.max(1, Math.ceil(weeks.length / Math.max(2, Math.floor((W - L - R) / 70))));
  const barW = Math.max(6, Math.min(36, slot * 0.62));

  // end labels: at each line's last value, nudged apart so they never overlap
  const ends = direct ? series.map((s) => ({ s, y: y(s.values[s.values.length - 1]) })).sort((a, b) => a.y - b.y) : [];
  for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
  if (ends.length) ends[ends.length - 1].y = Math.min(ends[ends.length - 1].y, H - B);
  for (let i = ends.length - 2; i >= 0; i--) ends[i].y = Math.min(ends[i].y, ends[i + 1].y - 13);

  // sprints: a date's x on the same scale as the weeks (a bar spans its Monday to the next; a line point sits on its Monday)
  const x0 = kind === 'bar' ? L : x(0), perDay = slot / 7, xMax = W - R;
  const xd = (d: string) => Math.min(xMax, Math.max(L, x0 + days(weeks[0], d) * perDay));
  const lastDay = weekEnd(weeks[weeks.length - 1]);
  const bands = sprints
    .filter((s) => s.end >= weeks[0] && s.start <= lastDay)
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((s, i) => { const xa = xd(s.start), xb = xd(s.end) + perDay; return { s, i, xa, xb: Math.min(xMax, xb), now: !!today && s.start <= today && today <= s.end }; })
    .filter((b) => b.xb - b.xa > 2);
  const sprintOf = (i: number) => { const mid = weeks[i]; return sprints.find((s) => s.start <= weekEnd(mid) && s.end >= mid)?.name; };

  const tipLeft = hover === null ? 0 : (x(hover) / W) * 100;
  return (
    <div className="bt">
      <Legend series={series} total={total} />
      <div className="bt-plot" ref={box}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={aria} onMouseLeave={() => setHover(null)}>
          {bands.map((b) => (
            <g key={b.s.name + b.s.start}>
              {b.i % 2 === 1 && <rect x={b.xa} y={T - 16} width={b.xb - b.xa} height={H - B - T + 16} className="bt-sprint" />}
              <line x1={b.xa} x2={b.xa} y1={T - 16} y2={H - B} className="bt-sprint-edge" />
              <text x={(b.xa + b.xb) / 2} y={T - 5} textAnchor="middle" className={'bt-sprint-name' + (b.now ? ' now' : '')}>
                {(() => { const room = Math.floor((b.xb - b.xa - 6) / 6); const n = b.s.name.replace(/^Q\d\s+/, ''); return room >= n.length ? (b.now ? n + ' · now' : n) : room >= 3 ? n.replace(/^Sprint\s*/i, 'S').slice(0, room) : ''; })()}
                <title>{`${b.s.name}: ${short(b.s.start)} – ${short(b.s.end)}`}</title>
              </text>
            </g>
          ))}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className={t === 0 ? 'bt-base' : 'bt-grid'} />
              <text x={L - 6} y={y(t) + 3.5} textAnchor="end" className="bt-axis">{t}</text>
            </g>
          ))}
          {weeks.map((w, i) => (i % every === 0 || (i === weeks.length - 1 && i % every >= every / 2)) ? (
            <text key={w} x={x(i)} y={H - 8} textAnchor="middle" className="bt-axis">{short(w)}</text>
          ) : null)}
          {kind === 'line' && hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="bt-cross" />}
          {kind === 'bar' && hover !== null && <rect x={x(hover) - slot / 2} y={T} width={slot} height={H - T - B} className="bt-band" />}

          {kind === 'line' && series.map((s) => (
            <path key={s.id} fill="none" stroke={color(s.slot)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"
              d={smoothPath(s.values.map((v, i) => [x(i), y(v)]))} />
          ))}
          {kind === 'line' && weeks.length === 1 && series.map((s) => <circle key={s.id} cx={x(0)} cy={y(s.values[0])} r={4} fill={color(s.slot)} className="bt-dot" />)}
          {kind === 'line' && hover !== null && series.map((s) => <circle key={s.id} cx={x(hover)} cy={y(s.values[hover])} r={4} fill={color(s.slot)} className="bt-dot" />)}

          {kind === 'bar' && weeks.map((w, i) => {
            // stack bottom-up in legend order; a 2px surface gap between segments
            let base = 0;
            const parts = series.map((s) => ({ s, v: s.values[i] })).filter((p) => p.v > 0);
            return (
              <g key={w}>
                {parts.map((p, k) => {
                  const y0 = y(base), y1 = y(base + p.v); base += p.v;
                  const gap = k < parts.length - 1 ? 2 : 0;
                  return <path key={p.s.id} d={barPath(x(i) - barW / 2, y1 + gap, barW, Math.max(0, y0 - y1 - gap), k === parts.length - 1)} fill={color(p.s.slot)} />;
                })}
              </g>
            );
          })}

          {ends.map(({ s, y: ly }) => (
            <g key={s.id}>
              <line x1={x(weeks.length - 1) + 4} x2={x(weeks.length - 1) + 10} y1={ly - 3.5} y2={ly - 3.5} stroke={color(s.slot)} strokeWidth={2} />
              <text x={x(weeks.length - 1) + 14} y={ly} className="bt-label">{s.label.length > 16 ? s.label.slice(0, 15) + '…' : s.label}</text>
            </g>
          ))}
          {weeks.map((w, i) => (
            <rect key={w} x={x(i) - slot / 2} y={T} width={slot} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} />
          ))}
        </svg>
        {hover !== null && (
          <div className={'bt-tip' + (tipLeft > 60 ? ' left' : '')} style={{ left: `${tipLeft}%` }} role="status">
            <div className="bt-tip-h">Week of {short(weeks[hover])} – {short(weekEnd(weeks[hover]))}{sprintOf(hover) ? ` · ${sprintOf(hover)}` : ''}</div>
            {series.map((s) => (
              <div key={s.id} className="bt-tip-row"><span className="bt-swatch" style={{ background: color(s.slot) }} aria-hidden="true" />{s.label}<b>{s.values[hover]}</b></div>
            ))}
            {kind === 'bar' && series.length > 1 && <div className="bt-tip-row bt-tip-sum">Total<b>{sums[hover]}</b></div>}
          </div>
        )}
      </div>
    </div>
  );
}
