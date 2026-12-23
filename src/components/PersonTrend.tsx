// One person's sprints as a trend: per sprint their capacity (available days
// after their own leave and holidays), the days planned on them in Jira, and
// how much of that was burned (done). One axis (days); the bar is planned,
// its solid part burned, the dark tick their capacity — a bar over the tick
// is over-planned. Hover a sprint for its figures.
import { useState } from 'react';
import type { AllocCell } from '../api.ts';
import { fmtRange, sprintName } from '../format.ts';

interface S { name: string; startDate: string; endDate: string; state: 'past' | 'active' | 'future' }
const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');

export function PersonTrend({ name, sprints, cells, past = 8, ahead = 2 }: {
  name: string; sprints: S[]; cells: AllocCell[]; past?: number; ahead?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  // the last `past` finished sprints, the active one, the next `ahead`
  const act = sprints.findIndex((s) => s.state === 'active');
  const pivot = act >= 0 ? act : sprints.findIndex((s) => s.state === 'future');
  const at = pivot < 0 ? sprints.length : pivot;
  const idx = sprints.map((_, i) => i).filter((i) => i >= at - past && i < at + (act >= 0 ? 1 : 0) + ahead);
  if (!idx.length) return <div className="muted small">No sprints to show.</div>;
  const pts = idx.map((i) => ({ s: sprints[i], c: cells[i] }));

  const W = Math.max(360, pts.length * 64), H = 190, L = 34, R = 8, T = 12, B = 34;
  const max = Math.max(1, ...pts.map((p) => Math.max(p.c.available, p.c.jira)));
  const step = max > 20 ? 10 : max > 8 ? 4 : 2;
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const slot = (W - L - R) / pts.length, bw = Math.min(26, slot * 0.46);
  const cx = (k: number) => L + slot * k + slot / 2;
  const ticks = Array.from({ length: top / step + 1 }, (_, k) => k * step);
  const burnedPast = pts.filter((p) => p.s.state === 'past' && p.c.available > 0);
  const avgBurn = burnedPast.length ? burnedPast.reduce((a, p) => a + p.c.done / p.c.available, 0) / burnedPast.length : null;
  const h = hover !== null ? pts[hover] : null;

  return (
    <div className="trend">
      <div className="trend-head small">
        <b>Trend</b> <span className="muted">· {name} · {sprintName(pts[0].s.name)} → {sprintName(pts[pts.length - 1].s.name)}</span>
        {avgBurn !== null && <span className="muted"> · burned {Math.round(avgBurn * 100)}% of capacity on average over {burnedPast.length} finished {burnedPast.length === 1 ? 'sprint' : 'sprints'}</span>}
        <span className="trend-legend">
          <span><i className="lg planned" /> Planned in Jira</span>
          <span><i className="lg burned" /> Burned (done)</span>
          <span><i className="lg cap" /> Capacity</span>
        </span>
      </div>
      <div className="trend-plot">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W }} role="img"
          aria-label={`${name}: capacity, planned and burned days per sprint`} onMouseLeave={() => setHover(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="trend-grid" />
              <text x={L - 6} y={y(v) + 3} textAnchor="end" className="trend-axis">{v}</text>
            </g>
          ))}
          <text x={4} y={T - 2} className="trend-axis">d</text>
          {pts.map((p, k) => {
            const x = cx(k), c = p.c;
            return (
              <g key={p.s.name} className={'trend-col' + (p.s.state === 'active' ? ' active' : p.s.state === 'future' ? ' future' : '')}>
                {p.s.state === 'active' && <rect x={x - slot / 2 + 2} y={T - 6} width={slot - 4} height={H - T - B + 6} rx={6} className="trend-now" />}
                {c.jira > 0 && <rect x={x - bw / 2} y={y(c.jira)} width={bw} height={Math.max(0, y(0) - y(c.jira))} rx={4} className="trend-planned" />}
                {c.done > 0 && <rect x={x - bw / 2} y={y(c.done)} width={bw} height={Math.max(0, y(0) - y(c.done))} rx={4} className="trend-burned" />}
                <line x1={x - bw / 2 - 5} x2={x + bw / 2 + 5} y1={y(c.available)} y2={y(c.available)} className="trend-cap" />
                <text x={x} y={H - B + 14} textAnchor="middle" className="trend-axis">{sprintName(p.s.name).replace(/^Q\d /, '')}</text>
                <text x={x} y={H - B + 26} textAnchor="middle" className="trend-axis muted">{p.s.state === 'active' ? 'now' : p.s.state === 'future' ? 'next' : sprintName(p.s.name).slice(0, 2)}</text>
                {/* hit target: the whole column */}
                <rect x={x - slot / 2} y={0} width={slot} height={H} fill="transparent" onMouseEnter={() => setHover(k)} onFocus={() => setHover(k)} tabIndex={0}
                  aria-label={`${sprintName(p.s.name)}: capacity ${n(c.available)} d, planned ${n(c.jira)} d, burned ${n(c.done)} d`} />
              </g>
            );
          })}
        </svg>
        {h && (
          <div className="trend-tip small" style={{ left: `${((cx(hover!) / W) * 100).toFixed(1)}%` }}>
            <b>{sprintName(h.s.name)}</b> <span className="muted">{fmtRange(h.s.startDate, h.s.endDate)}</span>
            <div>Capacity <b>{n(h.c.available)} d</b> <span className="muted">of {h.c.working} working{h.c.leave > 0 ? ` · −${n(h.c.leave)} leave` : ''}</span></div>
            <div>Planned <b>{n(h.c.jira)} d</b> <span className="muted">· {pct(h.c.jira, h.c.available)} of capacity · {h.c.tickets} {h.c.tickets === 1 ? 'ticket' : 'tickets'}</span></div>
            <div>Burned <b>{n(h.c.done)} d</b> <span className="muted">· {pct(h.c.done, h.c.available)} of capacity{h.c.jira > 0 ? ` · ${pct(h.c.done, h.c.jira)} of planned` : ''}</span></div>
            {h.c.remaining > 0 && <div className="muted">{n(h.c.remaining)} d still open{h.s.state === 'past' ? ' (left in this sprint)' : ''}</div>}
          </div>
        )}
      </div>
      {/* wrapped: a <table> ignores sr-only's 1px box (see ProjectGraph) */}
      <div className="sr-only"><table>
        <caption>{name}: per sprint, days</caption>
        <thead><tr><th>Sprint</th><th>Capacity</th><th>Planned</th><th>Burned</th></tr></thead>
        <tbody>{pts.map((p) => <tr key={p.s.name}><td>{sprintName(p.s.name)}</td><td>{n(p.c.available)}</td><td>{n(p.c.jira)}</td><td>{n(p.c.done)}</td></tr>)}</tbody>
      </table></div>
      <p className="muted small trend-note">A ticket counts in the sprint it finished in (or its latest sprint); work carried over shows in the sprint it moved to. Past sprints include work outside tracked projects from the last 180 days.</p>
    </div>
  );
}
