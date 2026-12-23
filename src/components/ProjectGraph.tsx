// Quarter plan: who works on what, as a hypergraph. Each project is a hyperedge
// joining all its members; it's drawn as its incidence graph: people on the
// left (grouped by team, in the team colour), projects on the right (in their
// risk colour), one link per membership. A link's thickness is the share of
// that person's time on the project. Hover or focus any node to see its
// hyperedge — the person's projects, or the project's people; click to open it.
import { useMemo, useState } from 'react';
import type { PersonFit, ProjectFit, Risk } from '../api.ts';
import { useTeamColor, useTeamOrder } from '../teamColors.ts';

const ROW = 28;          // px per row
const PAD = 18;          // top / bottom padding
const W = 960;           // viewBox width; the SVG scales to its box
const PX = 250;          // people node x
const QX = 700;          // project node x
const RISK_C: Record<Risk, string> = { green: 'var(--band-green)', amber: 'var(--band-amber)', red: 'var(--band-red)' };
const RISK_WORD: Record<Risk, string> = { green: 'on track', amber: 'at risk', red: 'over capacity' };
const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + '…' : s);

type Hover = { kind: 'person' | 'project'; id: string } | null;

export function ProjectGraph({ people, projects, onPerson, onProject }: {
  people: PersonFit[]; projects: ProjectFit[];
  onPerson: (id: string) => void; onProject: (id: string) => void;
}) {
  const teamColor = useTeamColor();
  const teamOrder = useTeamOrder();
  const [hover, setHover] = useState<Hover>(null);

  const g = useMemo(() => {
    const onProj = new Set(projects.flatMap((p) => p.members.map((m) => m.personId)));
    // people on at least one shown project, by team then name
    const ps = people.filter((x) => onProj.has(x.id)).sort((a, b) =>
      teamOrder(a.team || '') - teamOrder(b.team || '') || (a.team || '').localeCompare(b.team || '') || a.name.localeCompare(b.name));
    const rows = Math.max(ps.length, projects.length, 1);
    const h = rows * ROW + PAD * 2;
    // spread each column over the full height so the shorter one is centred
    const yOf = (i: number, count: number) => PAD + ((i + 0.5) * (rows * ROW)) / Math.max(count, 1);
    const py = new Map(ps.map((x, i) => [x.id, yOf(i, ps.length)]));
    // projects ordered by the mean height of their members: fewer crossings
    const bary = (p: ProjectFit) => {
      const ys = p.members.map((m) => py.get(m.personId)).filter((y): y is number => y !== undefined);
      return ys.length ? ys.reduce((a, y) => a + y, 0) / ys.length : Infinity;
    };
    const qs = [...projects].sort((a, b) => bary(a) - bary(b) || a.name.localeCompare(b.name));
    const qy = new Map(qs.map((p, i) => [p.id, yOf(i, qs.length)]));
    const links = qs.flatMap((p) => p.members.filter((m) => py.has(m.personId)).map((m) => ({
      key: `${p.id}:${m.personId}`, project: p, personId: m.personId, pct: m.pct, days: m.capacity,
      y1: py.get(m.personId)!, y2: qy.get(p.id)!,
    })));
    // team bands behind the people column
    const bands: { team: string; y: number; h: number }[] = [];
    for (const x of ps) {
      const t = x.team || 'Other', y = py.get(x.id)!;
      const last = bands[bands.length - 1];
      if (last && last.team === t) last.h = y - last.y; else bands.push({ team: t, y, h: 0 });
    }
    return { ps, qs, py, qy, links, h, bands };
  }, [people, projects, teamOrder]);

  if (!g.ps.length || !g.qs.length) {
    return <div className="muted small qp-graph-empty">Assign members to projects to see who links to what.</div>;
  }

  const byPerson = new Map(g.ps.map((x) => [x.id, x]));
  const lit = (l: { project: ProjectFit; personId: string }) =>
    !hover || (hover.kind === 'person' ? l.personId === hover.id : l.project.id === hover.id);
  const nodeLit = (kind: 'person' | 'project', id: string) => {
    if (!hover) return true;
    if (hover.kind === kind) return hover.id === id;
    return g.links.some((l) => lit(l) && (kind === 'person' ? l.personId === id : l.project.id === id));
  };
  const color = (team: string) => teamColor(team || 'Other') ?? 'var(--muted)';
  const shared = g.qs.filter((p) => p.members.length > 1).length;
  const multi = g.ps.filter((x) => x.projects > 1).length;
  const key = (e: React.KeyboardEvent, f: () => void) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); f(); } };

  return (
    <div className="qp-graph">
      <div className="qp-graph-legend small">
        <span><i className="qp-gl-dot" /> person (team colour)</span>
        <span><i className="qp-gl-proj" /> project (colour = risk)</span>
        <span><i className="qp-gl-line thin" /><i className="qp-gl-line thick" /> line thickness = share of their time</span>
        <span className="muted">{shared} shared project{shared === 1 ? '' : 's'} · {multi} {multi === 1 ? 'person' : 'people'} on more than one · hover to trace, click to open</span>
      </div>
      <svg viewBox={`0 0 ${W} ${g.h}`} width="100%" role="img"
        aria-label={`${g.ps.length} people linked to ${g.qs.length} projects`} onMouseLeave={() => setHover(null)}>
        {/* team bands */}
        {g.bands.map((b) => (
          <g key={b.team}>
            <rect x={6} y={b.y - ROW / 2 + 3} width={6} height={b.h + ROW - 6} rx={3} fill={color(b.team)} />
            <text x={18} y={b.y + 4} className="qp-g-team">{clip(b.team, 16)}</text>
          </g>
        ))}
        {/* links: one per person ↔ project membership */}
        {g.links.map((l) => {
          const on = lit(l);
          const x = byPerson.get(l.personId)!;
          const mid = (PX + QX) / 2;
          return (
            <path key={l.key} d={`M${PX + 7},${l.y1} C${mid},${l.y1} ${mid},${l.y2} ${QX - 9},${l.y2}`}
              fill="none" stroke={color(x.team)} strokeLinecap="round"
              strokeWidth={1.2 + (Math.min(100, l.pct) / 100) * 7}
              strokeOpacity={hover ? (on ? 0.85 : 0.06) : 0.35}>
              <title>{`${x.name} → ${l.project.name}: ${l.pct}% of their time · ${n(l.days)} d`}</title>
            </path>
          );
        })}
        {/* people */}
        {g.ps.map((x) => {
          const y = g.py.get(x.id)!;
          const on = nodeLit('person', x.id);
          return (
            <g key={x.id} className={'qp-g-node' + (on ? '' : ' dim')} tabIndex={0} role="button"
              aria-label={`${x.name}: ${x.projects} project${x.projects === 1 ? '' : 's'}, ${x.allocPct}% allocated`}
              onMouseEnter={() => setHover({ kind: 'person', id: x.id })} onFocus={() => setHover({ kind: 'person', id: x.id })} onBlur={() => setHover(null)}
              onClick={() => onPerson(x.id)} onKeyDown={(e) => key(e, () => onPerson(x.id))}>
              <title>{`${x.name} · ${x.team || 'Other'}\n${x.byProject.map((b) => `${b.name}: ${b.pct}% · ${n(b.days)} d`).join('\n')}\n${x.allocPct}% allocated of ${n(x.actual)} d available`}</title>
              <rect x={100} y={y - ROW / 2} width={PX - 92} height={ROW} fill="transparent" />
              <text x={PX - 12} y={y + 4} textAnchor="end" className="qp-g-name">{clip(x.name, 18)}
                <tspan className={x.overAllocated ? 'qp-g-over' : 'qp-g-sub'}> {x.allocPct}%{x.overAllocated ? ' ⚠' : ''}</tspan></text>
              <circle cx={PX} cy={y} r={6.5} fill={color(x.team)} stroke={x.overAllocated ? 'var(--warn)' : 'var(--panel)'} strokeWidth={x.overAllocated ? 2.5 : 2} />
            </g>
          );
        })}
        {/* projects: the hyperedges */}
        {g.qs.map((p) => {
          const y = g.qy.get(p.id)!;
          const on = nodeLit('project', p.id);
          return (
            <g key={p.id} className={'qp-g-node' + (on ? '' : ' dim')} tabIndex={0} role="button"
              aria-label={`${p.name}: ${p.members.length} member${p.members.length === 1 ? '' : 's'}, ${RISK_WORD[p.risk]}`}
              onMouseEnter={() => setHover({ kind: 'project', id: p.id })} onFocus={() => setHover({ kind: 'project', id: p.id })} onBlur={() => setHover(null)}
              onClick={() => onProject(p.id)} onKeyDown={(e) => key(e, () => onProject(p.id))}>
              <title>{`${p.name} · ${RISK_WORD[p.risk]}\n${p.members.map((m) => `${m.name}: ${m.pct}% · ${n(m.capacity)} d`).join('\n')}\nCapacity ${n(p.capacity)} d · estimate ${n(p.estimate)} d`}</title>
              <rect x={QX - 4} y={y - ROW / 2} width={W - QX} height={ROW} fill="transparent" />
              <rect x={QX - 9} y={y - 7} width={14} height={14} rx={4} fill={RISK_C[p.risk]} stroke="var(--panel)" strokeWidth={2} />
              <text x={QX + 12} y={y + 4} className="qp-g-name">{clip(p.name, 34)}
                <tspan className="qp-g-sub"> {p.members.length} · {n(p.capacity)}/{n(p.estimate)} d</tspan></text>
            </g>
          );
        })}
      </svg>
      {/* the same links as a table, for screen readers and copying. The wrapper
          hides it: a <table> ignores sr-only's 1px box and would render full
          height, stretching the window (a second vertical scrollbar). */}
      <div className="sr-only"><table>
        <caption>People and their projects</caption>
        <thead><tr><th>Person</th><th>Team</th><th>Project</th><th>Share of time</th><th>Days</th></tr></thead>
        <tbody>{g.links.map((l) => { const x = byPerson.get(l.personId)!; return <tr key={l.key}><td>{x.name}</td><td>{x.team}</td><td>{l.project.name}</td><td>{l.pct}%</td><td>{n(l.days)}</td></tr>; })}</tbody>
      </table></div>
    </div>
  );
}
