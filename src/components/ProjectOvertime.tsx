// Overtime on the Overview and Projects boards: two widgets under the projects.
//   Overtime by project — HR's Overtime Record entries whose task mentions the project
//     (one of its Jira keys: the idea, its epics, their tickets; or its name), from the
//     project's start to today. By person (each split by sprint) and every entry with its sprint;
//     plus each person's overtime across the projects shown.
//   Total capacity burn — the estimate burned in Jira (the same "burned" as Capacity burn
//     by sprint: each sprint's done, over the sprints the project has tickets in) plus the
//     overtime, against the capacity used so far (team time elapsed, after leave).
// 1 day = 6 hours, as everywhere in the app. Rules: backend/domain/overtime.ts.
import { Fragment, useState, type ReactNode } from 'react';
import type { ProjectHealth, ProjectOt } from '../api.ts';
import { jiraBurn, queryOf, useProjectOvertime, type OvertimeState } from '../state/projectOvertime.ts';
import { fmtShort, sprintName } from '../format.ts';

const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const hrs = (x: number) => `${n(x)} h`;
const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
const open = (u: string) => { void tiny.app.shell.open(u).catch(() => {}); };

/** a sprint's colour slot from its number ("Q4 Sprint 3" → 3), so a sprint looks the same in every table;
 *  null (outside every sprint) stays neutral */
const sprintSlot = (sprint: string | null): number | null => {
  if (!sprint) return null;
  const m = /sprint\s*(\d+)/i.exec(sprint);
  const k = m ? Number(m[1]) : [...sprint].reduce((a, c) => a + c.charCodeAt(0), 0);
  return ((k - 1) % 6 + 6) % 6 + 1;
};
/** a sprint as a coloured tag, optionally with an amount after its name */
function SprintTag({ sprint, children }: { sprint: string | null; children?: ReactNode }) {
  const slot = sprintSlot(sprint);
  return (
    <span className={'pot-chip spr-tag' + (slot ? ` spr-${slot}` : ' spr-none')} title={sprint ?? 'Dated outside every sprint'}>
      {sprint ? sprintName(sprint) : 'outside sprints'}{children ? <> {children}</> : null}
    </span>
  );
}

const sprintText = (sp: { sprint: string | null; hours: number }[]) => sp.map((x) => `${x.sprint ? sprintName(x.sprint) : 'outside sprints'} ${hrs(x.hours)}`).join(' · ');

/** one project's overtime per person, each split by sprint */
function OtPeople({ ot }: { ot: ProjectOt }) {
  return (
    <table className="ov-mini pot-lines pot-people">
      <thead><tr><th>Person</th><th className="num">Overtime</th><th className="num">Days</th><th className="num">Entries</th><th>By sprint</th><th>Approval</th></tr></thead>
      <tbody>
        {ot.byPerson.map((x) => (
          <tr key={x.person}>
            <td className="nowrap"><b>{x.name ?? <span className="muted">unknown</span>}</b></td>
            <td className="num"><b>{hrs(x.hours)}</b></td>
            <td className="num">{n(x.days)}<span className="muted"> d</span></td>
            <td className="num">{x.entries}</td>
            <td className="small">{x.sprints.map((sp) => <SprintTag key={sp.sprint ?? '-'} sprint={sp.sprint}><b>{hrs(sp.hours)}</b></SprintTag>)}</td>
            <td className="small nowrap">{x.pending ? <span className="warn-text">{hrs(x.pending)} awaiting</span> : <span className="muted">all approved</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** each person across the projects shown: an entry naming two projects counts once in their total */
function PeopleAcross({ rows }: { rows: { name: string; ot: ProjectOt | null }[] }) {
  const by = new Map<string, { name: string | null; seen: Set<string>; hours: number; pending: number; projects: Map<string, number>; sprints: Map<string | null, { hours: number; first: string }> }>();
  for (const r of rows) for (const l of r.ot?.lines ?? []) {
    const x = by.get(l.person) ?? { name: l.name, seen: new Set(), hours: 0, pending: 0, projects: new Map(), sprints: new Map() };
    x.projects.set(r.name, (x.projects.get(r.name) ?? 0) + l.hours);
    const id = `${l.date}|${l.hours}|${l.task}|${l.type}`;
    if (!x.seen.has(id)) {
      x.seen.add(id); x.hours += l.hours; if (!l.approved) x.pending += l.hours;
      const sp = x.sprints.get(l.sprint) ?? { hours: 0, first: l.date };
      sp.hours += l.hours; if (l.date < sp.first) sp.first = l.date;
      x.sprints.set(l.sprint, sp);
    }
    by.set(l.person, x);
  }
  const people = [...by.entries()].map(([person, x]) => ({ person, ...x })).sort((a, b) => b.hours - a.hours || (a.name ?? '~').localeCompare(b.name ?? '~'));
  if (!people.length) return null;
  return (
    <>
      <h4 className="pot-sub">Overtime by person <span className="muted small">across the projects above · an entry naming two projects counts once in the person’s total</span></h4>
      <table className="ov-table pot-table">
        <thead><tr><th>Person</th><th className="num">Overtime</th><th className="num">Days</th><th>Projects</th><th>By sprint</th><th>Approval</th></tr></thead>
        <tbody>
          {people.map((x) => (
            <tr key={x.person}>
              <td className="nowrap"><b>{x.name ?? <span className="muted">unknown</span>}</b></td>
              <td className="num"><b>{hrs(Math.round(x.hours * 100) / 100)}</b></td>
              <td className="num">{n(Math.round((x.hours / 6) * 100) / 100)}<span className="muted"> d</span></td>
              <td className="small">{[...x.projects].sort((a, b) => b[1] - a[1]).map(([name, h]) => <span key={name} className="pot-chip">{name} <b>{hrs(h)}</b></span>)}</td>
              <td className="small" title={sprintText([...x.sprints].map(([sprint, v]) => ({ sprint, hours: v.hours })))}>
                {[...x.sprints].sort((a, b) => (a[0] === null ? 1 : b[0] === null ? -1 : a[1].first.localeCompare(b[1].first))).map(([sp, v]) => <SprintTag key={sp ?? '-'} sprint={sp}><b>{hrs(Math.round(v.hours * 100) / 100)}</b></SprintTag>)}
              </td>
              <td className="small nowrap">{x.pending ? <span className="warn-text">{hrs(x.pending)} awaiting</span> : <span className="muted">all approved</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function OtLines({ ot, site }: { ot: ProjectOt; site: string | null }) {
  return (
    <table className="ov-mini pot-lines">
      <thead><tr><th>Date</th><th>Sprint</th><th>Person</th><th>Task</th><th>Type</th><th className="num">Hours</th><th>Approval</th><th title="Why this entry counts for the project">Matched by</th></tr></thead>
      <tbody>
        {ot.lines.map((l, i) => (
          <tr key={i}>
            <td className="nowrap small">{fmtShort(l.date)}</td>
            <td className="nowrap small">{l.sprint ? <SprintTag sprint={l.sprint} /> : <span className="muted">—</span>}</td>
            <td className="nowrap small">{l.name ?? <span className="muted">unknown</span>}</td>
            <td className="pot-task" title={l.task}>
              {l.keys.map((k) => (site
                ? <a key={k} href={`https://${site}/browse/${k}`} className="jira-link pot-key" onClick={(e) => { e.preventDefault(); e.stopPropagation(); open(`https://${site}/browse/${k}`); }}>{k}</a>
                : <span key={k} className="pot-key">{k}</span>))}
              {!(l.keys.length === 1 && l.task === l.keys[0]) && <span>{l.task}</span>}
            </td>
            <td className="small">{l.type}</td>
            <td className="num"><b>{hrs(l.hours)}</b></td>
            <td className="small nowrap">{l.approved ? 'approved' : <span className="warn-text">awaiting</span>}</td>
            <td className="small muted">{l.match === 'key' ? 'Jira key' : 'project name'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** one project's overtime, for its details panel: totals with Jira burned + overtime, by person (by sprint), every entry */
export function ProjectOvertimeDetail({ p, state }: { p: ProjectHealth; state: OvertimeState }) {
  const { data, err } = state;
  const ot = data?.projects.find((x) => x.id === p.id) ?? null;
  const j = jiraBurn(p);
  const from = queryOf(p).from;
  const total = j.done + (ot?.days ?? 0);
  return (
    <section className="pot-detail" id={overtimeAnchor(p.id)} data-copy>
      <h4 className="grid-title">Overtime <span className="muted small">HR’s Overtime Record entries whose task names this project (a Jira key of its idea, epics or tickets, or its name) · since {fmtShort(from)} · 1 d = 6 h</span></h4>
      {(err || data?.error) && <p className="warn-text small">{err || data?.error}</p>}
      {!data && !err ? <div className="muted small">Reading the Overtime Record…</div> : !ot || !ot.entries ? (
        <p className="muted small">No overtime mentions this project since {fmtShort(from)}.</p>
      ) : (
        <>
          <div className="pot-kpis">
            <div className="pot-kpi"><b>{hrs(ot.hours)}</b><span>{n(ot.days)} d overtime</span></div>
            <div className="pot-kpi"><b>{ot.entries}</b><span>entries · {ot.people} {ot.people === 1 ? 'person' : 'people'}</span></div>
            <div className={'pot-kpi' + (ot.pending ? ' warn' : '')}><b>{ot.pending ? hrs(ot.pending) : 'all'}</b><span>{ot.pending ? 'awaiting approval' : 'approved'}</span></div>
            <div className="pot-kpi pot-kpi-wide" title="Estimate burned in Jira in the project's sprints so far + overtime, against the capacity used (team time elapsed, after leave)">
              <b>{n(total)} d</b><span>burned incl. overtime · {n(j.done)} d Jira + {n(ot.days)} d OT{j.elapsed > 0 ? ` · ${pct(ratio(total, j.elapsed))} of ${n(j.elapsed)} d capacity used` : ''}</span>
              <Bar jira={j.done} ot={ot.days} of={j.elapsed} />
            </div>
          </div>
          <h4 className="pot-sub">By person</h4>
          <OtPeople ot={ot} />
          <h4 className="pot-sub">Entries</h4>
          <OtLines ot={ot} site={data?.jiraSite ?? null} />
        </>
      )}
      {data && data.links.length > 0 && (
        <p className="muted small" data-nocopy>Source: {data.links.map((l, i) => <span key={l.url}>{i > 0 && ' · '}<a href={l.url} className="jira-link" onClick={(e) => { e.preventDefault(); open(l.url); }}>{l.title}</a></span>)}</p>
      )}
    </section>
  );
}

/** the project details panel's top tile: overtime, and the total burned with it; a click scrolls to the Overtime section */
export function OvertimeTile({ p, state }: { p: ProjectHealth; state: OvertimeState }) {
  const { data, err } = state;
  const ot = data?.projects.find((x) => x.id === p.id) ?? null;
  const j = jiraBurn(p);
  const total = j.done + (ot?.days ?? 0);
  const go = () => document.getElementById(overtimeAnchor(p.id))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return (
    <button type="button" className="cap-tile pot-tile" onClick={go} title="Go to the Overtime section below">
      <span className="cap-l">Overtime burned <span className="pot-go">↓</span></span>
      {!data && !err ? <span className="muted small">Reading the Overtime Record…</span>
        : err || (!ot && data?.error) ? <span className="warn-text small">Overtime could not be read · see below</span>
        : !ot || !ot.entries ? <><span className="cap-v">0<small> days</small></span><span className="muted small">no overtime mentions this project</span></>
        : <>
          <span className="cap-v">{n(ot.days)}<small> days · {hrs(ot.hours)}</small></span>
          <span className="muted small">{ot.entries} entries · {ot.people} {ot.people === 1 ? 'person' : 'people'}{ot.pending ? <span className="warn-text"> · {hrs(ot.pending)} awaiting</span> : ''}</span>
          <span className="small"><b>{n(total)} d</b> <span className="muted">burned incl. Jira ({n(j.done)} d){j.elapsed > 0 ? ` · ${pct(ratio(total, j.elapsed))} of capacity used` : ''}</span></span>
        </>}
    </button>
  );
}

/** the top tile beside Delivered: delivered estimate + overtime days, with the parts; a click scrolls to the Overtime section */
export function DeliveredOvertimeTile({ p, state }: { p: ProjectHealth; state: OvertimeState }) {
  const h = p.health!;
  const { data, err } = state;
  const ot = data?.projects.find((x) => x.id === p.id) ?? null;
  const otDays = ot?.days ?? 0;
  const sum = h.delivered + otDays;
  const go = () => document.getElementById(overtimeAnchor(p.id))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return (
    <button type="button" className="cap-tile pot-tile" onClick={go}
      title="Estimate of finished tickets (Delivered) plus the overtime days logged against the project (6 h = 1 d) — go to the Overtime section">
      <span className="cap-l">Delivered + overtime <span className="pot-go">↓</span></span>
      {!data && !err ? <span className="muted small">Reading the Overtime Record…</span> : <>
        <span className="cap-v">{n(sum)}<small> days</small></span>
        <span className="small"><span className="pot-sw pot-jira" />{n(h.delivered)} d delivered <span className="muted">+</span> <span className="pot-sw pot-ot" />{n(otDays)} d overtime{ot?.hours ? <span className="muted"> ({hrs(ot.hours)})</span> : ''}</span>
        <Bar jira={h.delivered} ot={otDays} of={0} />
        {(err || (!ot && data?.error)) && <span className="warn-text small">overtime could not be read · see below</span>}
      </>}
    </button>
  );
}

const overtimeAnchor = (id: string) => `pot-${id.replace(/[^\w-]/g, '_')}`;

/** Jira burned + overtime, scaled to the larger of the two and the capacity used (the tick) */
function Bar({ jira, ot, of }: { jira: number; ot: number; of: number }) {
  const scale = Math.max(of, jira + ot, 1e-9);
  return (
    <div className="pot-bar" role="img" aria-label={`${n(jira)} d Jira + ${n(ot)} d overtime of ${n(of)} d capacity used`}>
      <i className="pot-jira" style={{ width: `${(jira / scale) * 100}%` }} />
      {ot > 0 && <i className="pot-ot" style={{ width: `${(ot / scale) * 100}%` }} />}
      {of > 0 && of < scale && <span className="burn-tick" style={{ left: `${(of / scale) * 100}%` }} />}
    </div>
  );
}

/** the two widgets, for the projects shown */
export function ProjectOvertime({ projects, filtered = false }: { projects: ProjectHealth[]; filtered?: boolean }) {
  const shown = projects.filter((p) => p.health);
  const { data, err } = useProjectOvertime(shown);
  const [openId, setOpenId] = useState<string | null>(null);
  if (!shown.length) return null;
  const site = data?.jiraSite ?? null;
  const otOf = new Map((data?.projects ?? []).map((o) => [o.id, o]));
  const scope = filtered ? `the ${shown.length} projects shown` : `all ${shown.length} projects`;
  const loading = !data && !err;

  const rows = shown.map((p) => {
    const ot = otOf.get(p.id) ?? null;
    const j = jiraBurn(p);
    const otDays = ot?.days ?? 0;
    return { p, ot, jira: j.done, elapsed: j.elapsed, otDays, total: j.done + otDays };
  });
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((a, r) => a + f(r), 0);
  const t = { hours: sum((r) => r.ot?.hours ?? 0), days: sum((r) => r.otDays), entries: sum((r) => r.ot?.entries ?? 0), pending: sum((r) => r.ot?.pending ?? 0),
    jira: sum((r) => r.jira), elapsed: sum((r) => r.elapsed), total: sum((r) => r.total) };
  const anyOt = rows.some((r) => (r.ot?.entries ?? 0) > 0);

  return (
    <>
      <section className="ov-burn pot" data-copy>
        <h3 className="sec">Overtime by project <span className="muted small">{scope} · HR’s Overtime Record entries whose task names the project (a Jira key of its idea, epics or tickets, or its name) · from its start to today · 1 d = 6 h</span></h3>
        {(err || data?.error) && <p className="warn-text small">{err || data?.error}</p>}
        {loading ? <div className="muted small">Reading the Overtime Record…</div> : data && (
          <table className="ov-table pot-table">
            <thead><tr><th>Project</th><th className="num">Overtime</th><th className="num">Days</th><th className="num">Entries</th><th className="num" title="How many different people logged it">People</th><th>Approval</th></tr></thead>
            <tbody>
              {rows.map(({ p, ot }) => {
                const has = !!ot && ot.entries > 0, isOpen = openId === p.id && has;
                return (
                  <Fragment key={p.id}>
                    <tr className={'ov-row' + (isOpen ? ' open' : '') + (has ? '' : ' pot-none')} onClick={has ? () => setOpenId(isOpen ? null : p.id) : undefined} aria-expanded={has ? isOpen : undefined}>
                      <td>{has && <span className="caret" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>} <b>{p.name}</b><div className="muted small">since {fmtShort(queryOf(p).from)}</div></td>
                      <td className="num">{has ? <b>{hrs(ot!.hours)}</b> : <span className="muted">none</span>}</td>
                      <td className="num">{has ? <>{n(ot!.days)}<span className="muted"> d</span></> : ''}</td>
                      <td className="num">{has ? ot!.entries : ''}</td>
                      <td className="num">{has ? ot!.people : ''}</td>
                      <td className="small">{!has ? '' : ot!.pending ? <span className="warn-text">{hrs(ot!.pending)} awaiting</span> : <span className="muted">all approved</span>}</td>
                    </tr>
                    {isOpen && <tr className="ov-detail-row"><td colSpan={6}>
                      <h4 className="pot-sub">By person</h4><OtPeople ot={ot!} />
                      <h4 className="pot-sub">Entries</h4><OtLines ot={ot!} site={site} />
                    </td></tr>}
                  </Fragment>
                );
              })}
              <tr className="ov-burn-total">
                <td><b>Total</b></td>
                <td className="num"><b>{hrs(t.hours)}</b></td>
                <td className="num"><b>{n(t.days)}</b><span className="muted"> d</span></td>
                <td className="num"><b>{t.entries}</b></td>
                <td />
                <td className="small">{t.pending ? <span className="warn-text">{hrs(t.pending)} awaiting</span> : anyOt ? <span className="muted">all approved</span> : ''}</td>
              </tr>
            </tbody>
          </table>
        )}
        {data && <PeopleAcross rows={rows.map((r) => ({ name: r.p.name, ot: r.ot }))} />}
        {data && data.links.length > 0 && (
          <p className="muted small" data-nocopy>Source: {data.links.map((l, i) => <span key={l.url}>{i > 0 && ' · '}<a href={l.url} className="jira-link" onClick={(e) => { e.preventDefault(); open(l.url); }}>{l.title}</a></span>)}</p>
        )}
        <p className="muted small">Click a project for its overtime by person (split by sprint) and every entry with its sprint and why it counts. An entry naming two projects counts in each project. The sprint is the one the overtime date falls in.</p>
      </section>

      <section className="ov-burn pot" data-copy>
        <h3 className="sec">Total capacity burn <span className="muted small">{scope} · estimate burned in Jira + overtime, against the capacity used so far</span></h3>
        <table className="ov-table pot-table">
          <thead><tr>
            <th>Project</th>
            <th className="num" title="Team time elapsed in the project's sprints so far, after leave">Capacity used</th>
            <th className="num" title="Estimate done in the project's sprints so far (as in Capacity burn by sprint)">Jira burned</th>
            <th className="num" title="Overtime days (6 h = 1 d) since the project's start">Overtime</th>
            <th className="num">Total burned</th>
            <th title="Total burned ÷ capacity used; the overtime part in its own colour, the tick at 100%">Burn incl. overtime</th>
            <th className="num" title="Overtime's share of the total burned">OT share</th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.p.id}>
                <td><b>{r.p.name}</b></td>
                <td className="num">{n(r.elapsed)}<span className="muted"> d</span></td>
                <td className="num">{n(r.jira)}<span className="muted"> d</span></td>
                <td className="num">{loading ? <span className="muted">…</span> : r.otDays ? <>{n(r.otDays)}<span className="muted"> d</span><div className="muted small">{hrs(r.ot!.hours)}</div></> : <span className="muted">0</span>}</td>
                <td className="num"><b>{n(r.total)}</b><span className="muted"> d</span></td>
                <td><div className="ov-prog"><div className="ov-prog-text"><b>{pct(ratio(r.total, r.elapsed))}</b>{r.otDays > 0 && <span className="muted small"> · {pct(ratio(r.jira, r.elapsed))} without OT</span>}</div><Bar jira={r.jira} ot={r.otDays} of={r.elapsed} /></div></td>
                <td className="num">{r.total > 0 ? pct(ratio(r.otDays, r.total)) : '—'}</td>
              </tr>
            ))}
            <tr className="ov-burn-total">
              <td><b>Total</b></td>
              <td className="num"><b>{n(t.elapsed)}</b><span className="muted"> d</span></td>
              <td className="num"><b>{n(t.jira)}</b><span className="muted"> d</span></td>
              <td className="num"><b>{n(t.days)}</b><span className="muted"> d</span></td>
              <td className="num"><b>{n(t.total)}</b><span className="muted"> d</span></td>
              <td><div className="ov-prog"><div className="ov-prog-text"><b>{pct(ratio(t.total, t.elapsed))}</b></div><Bar jira={t.jira} ot={t.days} of={t.elapsed} /></div></td>
              <td className="num">{t.total > 0 ? pct(ratio(t.days, t.total)) : '—'}</td>
            </tr>
          </tbody>
        </table>
        <p className="muted small"><span className="pot-sw pot-jira" /> Jira burned = estimate done in the project’s sprints so far · <span className="pot-sw pot-ot" /> overtime from HR’s records · the tick is the capacity used. Over 100% means more was burned than the team’s normal time allowed. A person on two projects counts in each project’s capacity, so the rows can add up to more than the total team time.</p>
      </section>
    </>
  );
}
