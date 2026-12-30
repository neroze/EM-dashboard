// Overview: the Projects board, reduced to what decides the next action.
// Four headline tiles, one row per project (status · progress · scope vs
// baseline · this sprint · remaining), and on click a compact detail: what
// needs attention, the epics, the sprints ahead against actual capacity.
// Everything else stays on the full Projects board, one click away.
// Same data and arithmetic as the Projects board; leave in days only.
import { Fragment, useEffect, useState } from 'react';
import { newProject, PROJECT_OPEN_KEY, saveProjectInput } from '../state/projectUi.ts';
import { api, type BandName, type ProjectHealth, type ProjectInput, type ProjectsData } from '../api.ts';
import { capacityText, liveSprint, mergeBurn, sprintCheck, sprintPace, type BurnSprint } from '../burn.ts';
import { copyList, type Item } from '../copy.ts';
import { fmtRange, fmtShort, sprintName } from '../format.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { JiraLink, SprintNow } from '../components/SprintNow.tsx';
import { ProjectEditor } from '../components/ProjectEditor.tsx';
import { ProjectOvertime } from '../components/ProjectOvertime.tsx';

const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
const STATUS = { green: 'On track', amber: 'At risk', red: 'Off track' } as const;
const ICON = { green: '●', amber: '▲', red: '■' } as const;
const RANK = { red: 0, amber: 1, green: 2 } as const;
const OPEN_KEY = PROJECT_OPEN_KEY; // the Projects board's expanded card
type Health = NonNullable<ProjectHealth['health']>;
type Filter = 'all' | BandName;

const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
const uBand = (u: number | null): BandName => (u === null || u > 1 ? 'red' : u > 0.8 ? 'amber' : 'green');
const daysTo = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);

function Chip({ b, text }: { b: BandName; text?: string }) {
  return <span className={'band ' + b}><span aria-hidden="true">{ICON[b]}</span> {text ?? STATUS[b]}</span>;
}

/** what needs a decision, most serious first (at most `max`) */
function attention(p: ProjectHealth, max = 4): { b: BandName; text: string }[] {
  const h = p.health!, out: { b: BandName; text: string }[] = [];
  if (h.finish === 'never') out.push({ b: 'red', text: 'Some work has nobody available to do it' });
  else if (h.lateDays) out.push({ b: 'red', text: `Forecast ${fmtShort(h.finish!)}, ${h.lateDays} working days after the ${fmtShort(p.deadline)} deadline` });
  const r = p.report;
  const cur = h.sprints.sprints.find((s) => s.state === 'active' && s.tickets > 0);
  // the sprint in progress: its plan vs its capacity, then what's open vs the days left (carry-over)
  if (cur) { const c = sprintCheck(cur, p.today, sprintName); if (c.band !== 'green') out.push({ b: c.band, text: c.text }); }
  // sprints not started yet: the forecast's share of the work vs a whole sprint of capacity
  if (r && r.actualBySprint?.length === r.sprints.length) {
    const over = r.sprints.map((s, i) => ({ s, cap: r.actualBySprint[i] }))
      .find(({ s, cap }) => s.name !== cur?.name && h.sprints.sprints.find((x) => x.name === s.name)?.state === 'future' && s.needed > cap + 0.05);
    if (over) out.push({ b: 'red', text: `${sprintName(over.s.name)} (not started) needs ${n(over.s.needed)} d of the remaining work; the team can schedule ${n(over.cap)} d in it` });
  }
  if (sprintPace(cur) === 'behind') out.push({ b: 'amber', text: `${sprintName(cur!.name)} is behind: ${n(cur!.done)} of ${n(cur!.committed)} d done with ${pct(cur!.elapsedPct)} of its time passed` });
  const b = h.baseline;
  if (b.days !== null && b.growthPct !== null && b.growthPct > 0.1) out.push({ b: 'amber', text: `Estimate ${n(b.tickets)} d is ${Math.round(b.growthPct * 100)}% over the ${n(b.days)} d baseline` });
  if (h.unassigned.tickets > 0) out.push({ b: 'amber', text: `${h.unassigned.tickets} open ${h.unassigned.tickets === 1 ? 'ticket' : 'tickets'} unassigned (${n(h.unassigned.remaining)} d)` });
  if (h.totals.unestimated > 0) out.push({ b: 'amber', text: `${h.totals.unestimated} open ${h.totals.unestimated === 1 ? 'ticket has' : 'tickets have'} no estimate` });
  const unknown = h.people.filter((x) => x.active && x.matched === 'none').length;
  if (unknown > 0) out.push({ b: 'amber', text: `${unknown} ${unknown === 1 ? 'person is' : 'people are'} not linked to BambooHR, so their leave is unknown` });
  const closed = h.epics.reduce((a, e) => a + (e.closedOut?.tickets ?? 0), 0);
  if (closed > 0) out.push({ b: 'green', text: `${closed} ${closed === 1 ? 'ticket' : 'tickets'} left open under closed work in Jira (not counted)` });
  return out.slice(0, max);
}

/** progress bar: done of the tickets' estimate, tick = baseline */
function Progress({ h }: { h: Health }) {
  const scale = Math.max(h.totals.current, h.baseline.days ?? 0, 0.01);
  return (
    <div className="ov-prog" title={`${n(h.totals.done)} of ${n(h.totals.current)} d done${h.baseline.days !== null ? ` · baseline ${n(h.baseline.days)} d (tick)` : ''}`}>
      <div className="ov-prog-text"><b>{pct(ratio(h.totals.done, h.totals.current))}</b><span className="muted"> {n(h.totals.done)}/{n(h.totals.current)} d</span></div>
      <div className="burn-track ov-track" role="img" aria-label={`${pct(ratio(h.totals.done, h.totals.current))} done`}>
        <div className="mini-fill" style={{ width: `${Math.min(100, (h.totals.done / scale) * 100)}%` }} />
        {h.baseline.days !== null && <div className="burn-tick" style={{ left: `${Math.min(100, (h.baseline.days / scale) * 100)}%` }} />}
      </div>
    </div>
  );
}

function Scope({ h }: { h: Health }) {
  const b = h.baseline;
  if (b.days === null) return <span className="muted small" title="No original estimate on the project or its epics in Jira">no baseline</span>;
  const g = b.growthPct ?? 0;
  return (
    <span className={'small ' + (g > 0.1 ? 'warn-text' : 'muted')} title={`Baseline ${n(b.days)} d (${b.source === 'project' ? 'project estimate' : 'epics’ own estimates'}) · estimate now ${n(b.tickets)} d`}>
      {Math.abs(g) < 0.005 ? 'on baseline' : `${g > 0 ? '+' : '−'}${Math.round(Math.abs(g) * 100)}%`}
      <span className="muted"> of {n(b.days)} d</span>
    </span>
  );
}

function ThisSprint({ h }: { h: Health }) {
  const cur = h.sprints.sprints.find((s) => s.state === 'active' && s.tickets > 0);
  if (!cur) return <span className="muted small">nothing this sprint</span>;
  const pace = sprintPace(cur);
  return (
    <span className="small" title={`${cur.name}: ${n(cur.done)} of ${n(cur.committed)} d done · ${pct(cur.elapsedPct)} of its time passed`}>
      {n(cur.done)}/{n(cur.committed)} d
      {pace && <span className={pace === 'behind' ? 'warn-text' : 'ok-text'}> · {pace}</span>}
      <div className="muted small">{sprintName(cur.name)} · {pct(cur.elapsedPct)} of time</div>
    </span>
  );
}


function Detail({ p, onOpen, jiraUrl }: { p: ProjectHealth; onOpen: () => void; jiraUrl: (k: string) => string }) {
  const h = p.health!;
  const [showClosed, setShowClosed] = useState(false);
  const items = attention(p);
  const live = h.epics.filter((e) => !e.done), closed = h.epics.filter((e) => e.done);
  const r = p.report;
  const actual = r && r.actualBySprint?.length === r.sprints.length ? r.actualBySprint : null;
  return (
    <div className="ov-detail">
      <section>
        <h4>Needs attention</h4>
        {items.length ? <ul className="ov-attn">{items.map((x, i) => <li key={i}><span className={'ov-dot ' + x.b} aria-hidden="true" />{x.text}</li>)}</ul>
          : <p className="muted small">Nothing stands out: on time, within capacity.</p>}
      </section>
      <section>
        <h4>Epics <span className="muted small">{live.length} open · {closed.length} closed</span></h4>
        <table className="ov-mini">
          <tbody>
            {[...live, ...(showClosed ? closed : [])].map((e) => {
              const done = ratio(e.totals.done, e.totals.current);
              return (
                <tr key={e.key} className={e.done ? 'muted' : ''}>
                  <td className="ov-epic" title={`${e.key} · ${e.summary}`}><JiraLink k={e.key} url={jiraUrl} /> {e.summary}{(e.quarters ?? []).map((q) => <span key={q} className="qtag">{q}</span>)}</td>
                  <td className="ov-bar-cell"><div className="mini-track"><div className="mini-fill" style={{ width: `${(done ?? 0) * 100}%` }} /></div></td>
                  <td className="num">{pct(done)}</td>
                  <td className="num muted">{e.done ? 'closed' : `${n(e.totals.remaining)} d left`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {closed.length > 0 && <button type="button" className="link small" onClick={() => setShowClosed(!showClosed)}>{showClosed ? 'Hide closed epics' : `Show ${closed.length} closed`}</button>}
      </section>
      <section>
        <h4>Sprints ahead <span className="muted small">work needed vs what the team can schedule</span></h4>
        {!r || !r.sprints.length ? <p className="muted small">No calendar sprints from today to the deadline.</p> : (
          <table className="ov-mini">
            <tbody>
              {r.sprints.map((s, i) => {
                const live = h.sprints.sprints.find((x) => x.name === s.name && x.state === 'active' && x.tickets > 0);
                if (live) {
                  // in progress: the plan vs the sprint's capacity, then open work vs the room left
                  const c = sprintCheck(live, p.today, sprintName);
                  return (
                    <tr key={s.name} title={c.text}>
                      <td title={s.name}>{sprintName(s.name)} <span className="muted small">· {c.daysLeft} {c.daysLeft === 1 ? 'day' : 'days'} left</span></td>
                      <td className="num">
                        <div>{n(c.planned)}<span className="muted"> / {n(c.capacity)} d planned</span></div>
                        <div className="muted small">{n(c.open)} open · room {n(c.room)} d</div>
                      </td>
                      <td className="num"><Chip b={c.band} text={c.overPlanned > 0.05 ? `+${n(c.overPlanned)} d over` : c.carryOver > 0.05 ? `~${n(c.carryOver)} d carry` : 'fits'} /></td>
                    </tr>
                  );
                }
                const cap = actual ? actual[i] : s.capacity;
                const u = s.needed <= 0 ? 0 : cap > 0 ? s.needed / cap : null;
                return (
                  <tr key={s.name}>
                    <td title={s.name}>{sprintName(s.name)}</td>
                    <td className="num">{n(s.needed)}<span className="muted"> / {n(cap)} d</span></td>
                    <td className="num"><Chip b={uBand(u)} text={u === null ? 'no capacity' : pct(u)} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="muted small">{actual ? `Capacity = each person’s available days after leave, at most ${r!.schedulableCap} d a sprint. The sprint in progress shows its plan against the whole sprint’s capacity, then the open work against the room left in it; later sprints show the forecast’s share of the remaining work.` : 'Capacity = available days after leave.'}</p>
      </section>
      {(() => { const live = liveSprint(p); return live ? <SprintNow p={p} s={live} jiraUrl={jiraUrl} /> : null; })()}
      <div className="ov-detail-foot"><button type="button" className="link small" onClick={onOpen}>Open on the Projects board →</button></div>
    </div>
  );
}

export function OverviewView({ version, onOpenProject }: { version: number; onOpenProject: (id: string) => void }) {
  const [data, setData] = useState<ProjectsData | null>(null);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<ProjectInput | null>(null);
  const [note, setNote] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    api.getProjects().then((d) => { if (live) { setData(d); setErr(''); } }).catch((e) => live && setErr(String(e?.message ?? e)));
    return () => { live = false; };
  }, [version, reload]);

  // the same dialog as the Projects board; saving pulls the project from Jira, then it opens here
  const editor = edit && <ProjectEditor value={edit} onCancel={() => setEdit(null)} onSave={async (v) => {
    const r = await saveProjectInput(v);
    setEdit(null); setNote(r.warning ?? ''); setFilter('all'); setOpen(r.id);
    setReload((x) => x + 1);
  }} />;
  const addButton = <button type="button" className="primary" onClick={() => { setNote(''); setEdit(newProject()); }}>Add project</button>;

  if (!data) return <div className="empty">{err || 'Loading…'}</div>;
  const all = data.projects.filter((p) => p.health);
  const jiraUrl = (k: string) => (data.jiraSite ? `https://${data.jiraSite}/browse/${encodeURIComponent(k)}` : '');
  const missing = data.projects.length - all.length;
  if (!all.length) return (
    <div className="cap-wrap ov-board">
      <div className="empty">
        <p>{data.projects.length ? 'No project has Jira data yet — refresh them on the Projects board.' : 'No projects yet.'}</p>
        <p className="muted small">A project is a Jira idea (its linked epics) or an epic, with a start date and a deadline.</p>
        {data.jiraSite ? addButton : <span className="muted small">Connect Jira in Settings first</span>}
      </div>
      {note && <div className="banner">{note}</div>}
      {editor}
    </div>
  );

  const sorted = [...all].sort((a, b) => RANK[a.health!.status] - RANK[b.health!.status] || a.deadline.localeCompare(b.deadline));
  const shown = filter === 'all' ? sorted : sorted.filter((p) => p.health!.status === filter);
  const count = (b: BandName) => all.filter((p) => p.health!.status === b).length;
  const remaining = all.reduce((a, p) => a + p.health!.totals.remaining, 0);
  const done = all.reduce((a, p) => a + p.health!.totals.done, 0), est = all.reduce((a, p) => a + p.health!.totals.current, 0);
  const today = all[0].today;
  const next = [...all].filter((p) => p.deadline >= today).sort((a, b) => a.deadline.localeCompare(b.deadline))[0];

  const bullets: Item[] = [
    { text: `${all.length} projects: ${count('red')} off track, ${count('amber')} at risk, ${count('green')} on track` },
    { text: `Delivered ${n(done)} of ${n(est)} d (${pct(ratio(done, est))}) · ${n(remaining)} d remaining` },
    ...shown.map((p) => {
      const h = p.health!;
      return {
        text: `${p.name} (${p.key}) — ${STATUS[h.status]} · ${pct(ratio(h.totals.done, h.totals.current))} done (${n(h.totals.done)}/${n(h.totals.current)} d) · ${n(h.totals.remaining)} d left · deadline ${fmtShort(p.deadline)}${h.finish && h.finish !== 'never' ? `, forecast ${fmtShort(h.finish)}` : ''}`,
        kids: attention(p).map((x) => ({ text: x.text })),
      };
    }),
    ...burnBullets(shown),
  ];

  return (
    <div className="cap-wrap ov-board" data-copy data-copy-list={copyList(bullets)}>
      <div className="ov-kpis">
        <div className="ov-kpi">
          <span className="ov-kpi-l">Projects</span><span className="ov-kpi-v">{all.length}</span>
          <span className="ov-kpi-s">{count('red') > 0 && <Chip b="red" text={`${count('red')} off`} />} {count('amber') > 0 && <Chip b="amber" text={`${count('amber')} at risk`} />} {count('green') > 0 && <Chip b="green" text={`${count('green')} on track`} />}</span>
        </div>
        <div className="ov-kpi">
          <span className="ov-kpi-l">Delivered</span><span className="ov-kpi-v">{pct(ratio(done, est))}</span>
          <span className="ov-kpi-s muted">{n(done)} of {n(est)} estimate days</span>
        </div>
        <div className="ov-kpi">
          <span className="ov-kpi-l">Remaining</span><span className="ov-kpi-v">{n(remaining)}<small> d</small></span>
          <span className="ov-kpi-s muted">open estimate across all projects</span>
        </div>
        <div className="ov-kpi">
          <span className="ov-kpi-l">Next deadline</span>
          {next ? <><span className="ov-kpi-v">{fmtShort(next.deadline)}</span>
            <span className="ov-kpi-s muted">{next.name} · in {daysTo(today, next.deadline)} days</span></> : <span className="ov-kpi-v muted">—</span>}
        </div>
      </div>

      <div className="row wrap ov-bar" data-nocopy>
        <div className="seg" role="group" aria-label="Filter by status">
          {(['all', 'red', 'amber', 'green'] as Filter[]).map((f) => (
            <button key={f} type="button" className={'chip' + (filter === f ? ' on' : '')} onClick={() => setFilter(f)}>
              {f === 'all' ? `All ${all.length}` : `${STATUS[f]} ${count(f)}`}
            </button>
          ))}
        </div>
        <div className="spacer" />
        {missing > 0 && <span className="muted small">{missing} without Jira data</span>}
        <CopyButton title="Copy the overview as a bullet list" />
        {data.jiraSite && addButton}
      </div>
      {note && <div className="banner" data-nocopy>{note}</div>}

      <table className="ov-table">
        <thead>
          <tr><th>Project</th><th>Status</th><th>Progress</th><th title="Tickets’ estimate now vs the baseline (the project’s high-level original estimate)">Scope</th><th>This sprint</th><th className="num">Remaining</th></tr>
        </thead>
        <tbody>
          {shown.map((p) => {
            const h = p.health!;
            const isOpen = open === p.id;
            return (
              <Fragment key={p.id}>
                <tr className={'ov-row status-' + h.status + (isOpen ? ' open' : '')} onClick={() => setOpen(isOpen ? null : p.id)} aria-expanded={isOpen}>
                  <td><span className="caret" aria-hidden="true">{isOpen ? '▾' : '▸'}</span> <b>{p.name}</b>
                    <div className="muted small"><JiraLink k={p.key} url={jiraUrl} /> · due {fmtShort(p.deadline)}</div></td>
                  <td><Chip b={h.status} />
                    <div className="small">{h.finish === null ? <span className="muted">all done</span> : h.finish === 'never' ? <span className="warn-text">can’t finish</span>
                      : h.lateDays ? <span className="warn-text">{h.lateDays}d late · {fmtShort(h.finish)}</span> : <span className="muted">on time · {fmtShort(h.finish)}</span>}</div></td>
                  <td><Progress h={h} /></td>
                  <td><Scope h={h} /></td>
                  <td><ThisSprint h={h} /></td>
                  <td className="num"><b>{n(h.totals.remaining)}</b><span className="muted"> d</span></td>
                </tr>
                {isOpen && <tr className="ov-detail-row"><td colSpan={6}><Detail p={p} jiraUrl={jiraUrl} onOpen={() => { rememberOpenProject(p.id); onOpenProject(p.id); }} /></td></tr>}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      <SprintBurn projects={shown} filtered={filter !== 'all'} />
      <ProjectOvertime projects={shown} filtered={filter !== 'all'} />
      {editor}
      <p className="muted small">Progress = estimate done of the tickets’ estimate now; the tick on the bar is the baseline. Click a project for what needs attention, its epics and the sprints ahead.</p>
    </div>
  );
}

/** capacity burn, sprint by sprint, across the projects shown: team time
 *  available vs estimate done (burned) and in Jira (load). Same numbers as the
 *  Projects board's side bar (mergeBurn: each person counted once a sprint);
 *  a sprint row opens to its per-project split. */
const PACE = { behind: 'behind', 'on-pace': 'on pace', ahead: 'ahead' } as const;
function burnBullets(projects: ProjectHealth[]): Item[] {
  const { sprints, total } = mergeBurn(projects.map((p) => ({ id: p.id, name: p.name, sprints: p.health!.sprints.sprints })));
  if (!sprints.length) return [];
  return [{
    text: `Capacity burn by sprint: ${capacityText(total.done, total.available)} over ${total.sprints} ${total.sprints === 1 ? 'sprint' : 'sprints'} · ${n(total.committed)} d in Jira (load ${pct(total.load)}) · ${n(total.remaining)} d left`,
    kids: sprints.map((s) => ({ text: `${sprintName(s.name)}${s.state === 'active' ? ' (active)' : s.state === 'past' ? ' (done)' : ''}, ${fmtRange(s.startDate, s.endDate)}: ${n(s.available)} d capacity · ${n(s.done)} d burned (${pct(s.burnedPct)}) · ${n(s.committed)} d in Jira (load ${pct(s.load)}) · ${n(s.remaining)} d left · ${s.people} people${s.pace ? ` · ${PACE[s.pace]}` : ''}` })),
  }];
}

function SprintBurn({ projects, filtered }: { projects: ProjectHealth[]; filtered: boolean }) {
  const { sprints, total } = mergeBurn(projects.map((p) => ({ id: p.id, name: p.name, sprints: p.health!.sprints.sprints })));
  const [open, setOpen] = useState<Record<string, boolean>>({}); // sprint → per-project split shown
  if (!sprints.length) return null;
  const isOpen = (s: BurnSprint) => open[s.name] ?? false;
  const loadCell = (x: number | null) => <span className={'band ' + uBand(x)}><span aria-hidden="true">{ICON[uBand(x)]}</span> {x === null ? 'no capacity' : pct(x)}</span>;
  const burnCell = (burned: number | null, elapsed: number | null, showTick: boolean) => (
    <div className="ov-prog" title={`${pct(burned)} of capacity burned${showTick ? ` · ${pct(elapsed)} of the time passed (tick)` : ''}`}>
      <div className="ov-prog-text"><b>{pct(burned)}</b></div>
      <div className="burn-track ov-track" role="img" aria-label={`${pct(burned)} burned`}>
        <div className="mini-fill" style={{ width: `${Math.min(100, (burned ?? 0) * 100)}%` }} />
        {showTick && elapsed !== null && <div className="burn-tick" style={{ left: `${Math.min(100, elapsed * 100)}%` }} />}
      </div>
    </div>
  );
  return (
    <section className="ov-burn">
      <h3 className="sec">Capacity burn by sprint <span className="muted small">{filtered ? `the ${projects.length} projects shown` : `all ${projects.length} projects`} · capacity = team time available (after leave) of the people with tickets in the sprint, each counted once</span></h3>
      <table className="ov-table ov-burn-table">
        <thead>
          <tr><th>Sprint</th><th className="num">People</th><th className="num" title="Available person-days after leave">Capacity</th><th className="num" title="Estimate done in the sprint">Burned</th><th>Burn</th>
            <th className="num" title="The sprint's tickets' estimate in Jira">In Jira</th><th title="In Jira ÷ capacity">Load</th><th className="num">Left</th><th>Pace</th></tr>
        </thead>
        <tbody>
          {sprints.map((s) => (
            <Fragment key={s.name}>
              <tr className={'ov-row ov-burn-row ' + s.state + (isOpen(s) ? ' open' : '')} onClick={() => setOpen((o) => ({ ...o, [s.name]: !isOpen(s) }))} aria-expanded={isOpen(s)}>
                <td><span className="caret" aria-hidden="true">{isOpen(s) ? '▾' : '▸'}</span> <b>{sprintName(s.name)}</b>
                  {s.state !== 'future' && <span className="tag">{s.state === 'active' ? 'active' : 'done'}</span>}
                  <div className="muted small">{fmtRange(s.startDate, s.endDate)} · {s.parts.length} {s.parts.length === 1 ? 'project' : 'projects'}</div></td>
                <td className="num">{s.people}</td>
                <td className="num">{n(s.available)}<span className="muted"> d</span>{s.leave > 0 && <div className="muted small">{n(s.leave)} d leave</div>}</td>
                <td className="num">{n(s.done)}<span className="muted"> d</span></td>
                <td>{burnCell(s.burnedPct, s.elapsedPct, s.state === 'active')}</td>
                <td className="num">{n(s.committed)}<span className="muted"> d</span></td>
                <td>{loadCell(s.load)}</td>
                <td className="num"><b>{n(s.remaining)}</b><span className="muted"> d</span></td>
                <td>{s.pace ? <span className={s.pace === 'behind' ? 'warn-text' : 'muted'}>{PACE[s.pace]}</span> : <span className="muted">—</span>}</td>
              </tr>
              {isOpen(s) && s.parts.map((x) => (
                <tr key={x.id} className="ov-burn-part">
                  <td><span className="muted">└</span> {x.name}<div className="muted small">{x.people} {x.people === 1 ? 'person' : 'people'} · {x.open}/{x.tickets} open</div></td>
                  <td className="num">{x.people}</td>
                  <td className="num">{n(x.available)}<span className="muted"> d</span></td>
                  <td className="num">{n(x.done)}<span className="muted"> d</span></td>
                  <td>{burnCell(ratio(x.done, x.available), null, false)}</td>
                  <td className="num">{n(x.committed)}<span className="muted"> d</span></td>
                  <td>{loadCell(ratio(x.committed, x.available))}</td>
                  <td className="num">{n(x.remaining)}<span className="muted"> d</span></td>
                  <td />
                </tr>
              ))}
            </Fragment>
          ))}
          <tr className="ov-burn-total">
            <td><b>Total</b><div className="muted small">{total.sprints} {total.sprints === 1 ? 'sprint' : 'sprints'}</div></td>
            <td />
            <td className="num"><b>{n(total.available)}</b><span className="muted"> d</span></td>
            <td className="num"><b>{n(total.done)}</b><span className="muted"> d</span></td>
            <td>{burnCell(total.burnedPct, total.elapsedPct, true)}</td>
            <td className="num"><b>{n(total.committed)}</b><span className="muted"> d</span></td>
            <td>{loadCell(total.load)}</td>
            <td className="num"><b>{n(total.remaining)}</b><span className="muted"> d</span></td>
            <td />
          </tr>
        </tbody>
      </table>
      <p className="muted small">Burned = estimate done in the sprint ÷ its capacity; the tick is how much of the team time has passed. Load = the sprint’s work in Jira ÷ its capacity (over 100% = more planned than the team can do). A project’s row counts its own people, so the projects’ rows can add up to more than the sprint total. Click a sprint for its split by project.</p>
    </section>
  );
}

/** for the Projects board: open this project's card when switching there */
function rememberOpenProject(id: string) {
  try {
    localStorage.setItem(OPEN_KEY, JSON.stringify(id)); // the board opens one card at a time
  } catch { /* not remembered */ }
}
