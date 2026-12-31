// Quarter plan: who works on what, as a hypergraph. Each project is a hyperedge
// joining all its members; it's drawn as its incidence graph: people on the
// left (grouped by team, in the team colour), projects on the right (a badge
// with how many people work on it, in its coverage colour, and a bar of its
// capacity against its estimate), one link per membership. A link's thickness
// is the share of that person's time on the project. Hover or focus any node to
// see its hyperedge — the person's projects, or the project's people; click to open it.
import { useMemo, useState } from 'react';
import type { PersonFit, ProjectFit, Risk } from '../api.ts';
import { useTeamColor, useTeamOrder } from '../teamColors.ts';

const ROW = 40;          // px per row (two lines of text)
const PAD = 18;          // top / bottom padding
const W = 980;           // viewBox width; the SVG scales to its box
const PX = 236;          // people node x
const QX = 590;          // project badge centre x
const BADGE = 13;        // project badge half-size
const TX = QX + BADGE + 10; // project text x
const BAR = 96;          // coverage bar width
const RISK_C: Record<Risk, string> = { green: 'var(--band-green)', amber: 'var(--band-amber)', red: 'var(--band-red)' };
const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const peopleWord = (k: number) => `${k} ${k === 1 ? 'person' : 'people'}`;

/** a project's status, read from the capacity side like the Project fit table */
function statusOf(p: ProjectFit): { colour: string; word: string; line: string; cover: number | null } {
  const cover = p.estimate > 0 ? p.capacity / p.estimate : null;
  const short = Math.max(0, Math.round((p.estimate - p.capacity) * 10) / 10);
  const covered = `${n(Math.round(p.capacity * 10) / 10)} of ${n(p.estimate)} d covered`;
  if (p.estimateSource === null) return { colour: 'var(--muted)', word: 'no estimate', line: `${n(Math.round(p.capacity * 10) / 10)} d capacity · no estimate yet`, cover: null };
  if (p.load === null) return { colour: RISK_C.red, word: p.members.length ? 'no capacity' : 'unstaffed', line: `${n(p.estimate)} d estimated · ${p.members.length ? 'no capacity' : 'no one assigned'}`, cover: 0 };
  if (p.risk === 'red') return { colour: RISK_C.red, word: `under capacity · ${n(short)} d short`, line: `${covered} · ${n(short)} d short`, cover };
  const spare = n(Math.round((p.capacity - p.estimate) * 10) / 10);
  return p.risk === 'amber'
    ? { colour: RISK_C.amber, word: 'nearly covered', line: `${covered} · ${spare} d to spare`, cover }
    : { colour: RISK_C.green, word: 'covered', line: `${covered} · ${spare} d to spare`, cover };
}
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + '…' : s);

type Hover = { kind: 'person' | 'project'; id: string } | null;

export function ProjectGraph({ people, projects, onPerson, onProject, colourOf }: {
  people: PersonFit[]; projects: ProjectFit[];
  /** the project's own colour (the same as in the tables), shown as a swatch before its name */
  colourOf?: (id: string) => string;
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
  const cap = g.qs.reduce((a, p) => a + p.capacity, 0), est = g.qs.reduce((a, p) => a + p.estimate, 0);
  const short = g.qs.filter((p) => p.estimateSource !== null && (p.load === null || p.risk === 'red')).length;
  const key = (e: React.KeyboardEvent, f: () => void) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); f(); } };

  return (
    <div className="qp-graph">
      <div className="qp-graph-kpis">
        <div><b>{g.ps.length}</b><span>{g.ps.length === 1 ? 'person' : 'people'} on projects</span></div>
        <div><b>{g.qs.length}</b><span>project{g.qs.length === 1 ? '' : 's'} · {shared} shared</span></div>
        <div><b>{n(Math.round(cap * 10) / 10)} <small>of</small> {n(Math.round(est * 10) / 10)} d</b><span>capacity planned of the estimate{est > 0 ? ` · ${Math.round((cap / est) * 100)}% covered` : ''}</span></div>
        <div className={short ? 'warn' : ''}><b>{short}</b><span>project{short === 1 ? '' : 's'} short of capacity</span></div>
        <div><b>{multi}</b><span>{multi === 1 ? 'person' : 'people'} on more than one project</span></div>
      </div>
      <div className="qp-graph-legend small">
        <span><i className="qp-gl-dot" /> person (team colour) · projects · allocation</span>
        <span><i className="qp-gl-proj">3</i> project: number of people · colour = coverage</span>
        <span><i className="qp-gl-bar"><i /></i> capacity vs estimate</span>
        <span><i className="qp-gl-line thin" /><i className="qp-gl-line thick" /> line thickness = share of their time</span>
        <span className="muted">hover to trace, click to open</span>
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
            <path key={l.key} d={`M${PX + 7},${l.y1} C${mid},${l.y1} ${mid},${l.y2} ${QX - BADGE - 2},${l.y2}`}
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
              <title>{`${x.name} · ${x.team || 'Other'}\n${x.byProject.map((b) => `${b.name}: ${b.pct}% · ${n(b.days)} d`).join('\n')}\n${x.allocPct}% allocated · ${n(x.allocated)} of ${n(x.actual)} d available${x.overAllocated ? ' — over-allocated' : ''}`}</title>
              <rect x={100} y={y - ROW / 2} width={PX - 92} height={ROW} fill="transparent" />
              <text x={PX - 12} y={y - 2} textAnchor="end" className="qp-g-name">{clip(x.name, 18)}</text>
              <text x={PX - 12} y={y + 12} textAnchor="end" className={x.overAllocated ? 'qp-g-over' : 'qp-g-sub'}>
                {x.projects} project{x.projects === 1 ? '' : 's'} · {x.allocPct}% allocated{x.overAllocated ? ' ⚠' : ''}</text>
              <circle cx={PX} cy={y} r={6.5} fill={color(x.team)} stroke={x.overAllocated ? 'var(--warn)' : 'var(--panel)'} strokeWidth={x.overAllocated ? 2.5 : 2} />
            </g>
          );
        })}
        {/* projects: the hyperedges */}
        {g.qs.map((p) => {
          const y = g.qy.get(p.id)!;
          const on = nodeLit('project', p.id);
          const st = statusOf(p);
          const fill = st.cover === null ? 0 : Math.min(1, st.cover);
          return (
            <g key={p.id} className={'qp-g-node' + (on ? '' : ' dim')} tabIndex={0} role="button"
              aria-label={`${p.name}: ${peopleWord(p.members.length)}, ${st.line}`}
              onMouseEnter={() => setHover({ kind: 'project', id: p.id })} onFocus={() => setHover({ kind: 'project', id: p.id })} onBlur={() => setHover(null)}
              onClick={() => onProject(p.id)} onKeyDown={(e) => key(e, () => onProject(p.id))}>
              <title>{`${p.name} · ${st.word}\n${peopleWord(p.members.length)}${p.members.length ? ':' : ''}\n${p.members.map((m) => `  ${m.name}: ${m.pct}% · ${n(m.capacity)} d`).join('\n')}${p.members.length ? '\n' : ''}Capacity ${n(p.capacity)} d · estimate ${p.estimateSource === null ? '—' : `${n(p.estimate)} d`}${st.cover !== null && p.estimate > 0 ? ` · ${Math.round(st.cover * 100)}% covered` : ''}`}</title>
              <rect x={QX - BADGE - 4} y={y - ROW / 2} width={W - QX + BADGE + 4} height={ROW} fill="transparent" />
              <rect x={QX - BADGE} y={y - BADGE} width={BADGE * 2} height={BADGE * 2} rx={6} fill={st.colour} stroke="var(--panel)" strokeWidth={2} />
              <text x={QX} y={y + 4.5} textAnchor="middle" className="qp-g-count">{p.members.length}</text>
              {colourOf && <rect x={TX} y={y - 12} width={9} height={9} rx={2.5} fill={colourOf(p.id)} />}
              <text x={colourOf ? TX + 14 : TX} y={y - 3} className="qp-g-name">{clip(p.name, 38)}</text>
              <rect x={TX} y={y + 5} width={BAR} height={6} rx={3} className="qp-g-bar-bg" />
              {fill > 0 && <rect x={TX} y={y + 5} width={Math.max(3, BAR * fill)} height={6} rx={3} fill={st.colour} />}
              <text x={TX + BAR + 8} y={y + 12} className={st.colour === RISK_C.red ? 'qp-g-over' : 'qp-g-sub'}>{st.line}</text>
            </g>
          );
        })}
      </svg>
      {/* the same links as a table, for screen readers and copying. The wrapper
          hides it: a <table> ignores sr-only's 1px box and would render full
          height, stretching the window (a second vertical scrollbar). */}
      <div className="sr-only"><table>
        <caption>People and their projects</caption>
        <thead><tr><th>Person</th><th>Team</th><th>Project</th><th>Share of time</th><th>Capacity (days)</th></tr></thead>
        <tbody>{g.links.map((l) => { const x = byPerson.get(l.personId)!; return <tr key={l.key}><td>{x.name}</td><td>{x.team}</td><td>{l.project.name}</td><td>{l.pct}%</td><td>{n(l.days)}</td></tr>; })}</tbody>
      </table></div>
    </div>
  );
}
