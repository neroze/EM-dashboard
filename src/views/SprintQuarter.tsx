// Sprints → Report by individual → Quarter: one person's quarter, sprint 1 to the current
// sprint — capacity burned and not burned per sprint, projects and epics worked on, work by
// type, impact highlights, leave (taken, planned, awaiting approval). Facts and planning
// signals only: no score or rating of the person. Rules: backend/domain/sprintReport.ts personQuarter.
import { Fragment, useEffect, useState } from 'react';
import type { PersonSprintDetail } from '../api.ts';
import { SprintBurnChart } from '../components/SprintBurnChart.tsx';
import { Key, Section } from './SprintCapacity.tsx';
import { QuarterOvertimeSection } from './Overtime.tsx';
import { ShotButton } from '../components/ShotButton.tsx';

type Q = NonNullable<PersonSprintDetail['quarter']>;
type Kind = keyof Q['impact'];
const d1 = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const pc = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
const fmt = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayList = (xs: { day: string; out: number }[]) => xs.map((x) => fmt(x.day) + (x.out < 1 ? ' (½)' : '')).join(', ');

const IMPACT: { k: Kind; title: string; note: string }[] = [
  { k: 'customer', title: 'Customer impact', note: 'linked Zendesk tickets, or high-priority bugs' },
  { k: 'business', title: 'Business impact', note: 'high-priority stories and tasks' },
  { k: 'engineering', title: 'Engineering workflow', note: 'automation, CI, tests, refactoring, tech debt, upgrades, docs' },
  { k: 'security', title: 'Security', note: 'Snyk, CVE and vulnerability work' },
];

function Kpi({ l, v, s, warn }: { l: string; v: React.ReactNode; s?: React.ReactNode; warn?: boolean }) {
  return <div className="ov-kpi"><span className="ov-kpi-l">{l}</span><span className={'ov-kpi-v' + (warn ? ' warn-text' : '')}>{v}</span>{s && <span className="ov-kpi-s muted">{s}</span>}</div>;
}

/** per sprint: burned + not burned = capacity; committed as a tick */
function SprintBars({ q, onPick }: { q: Q; onPick: (i: number) => void }) {
  const max = Math.max(0.01, ...q.sprints.map((s) => Math.max(s.capacity, s.committed, s.burned)));
  return (
    <div className="sq-bars" role="img" aria-label="Capacity burned and not burned per sprint">
      <div className="row wrap small muted sq-legend">
        <span><span className="sq-sw sq-burn" /> burned</span><span><span className="sq-sw sq-left" /> capacity not burned</span>
        <span><span className="sq-sw sq-over" /> burned beyond capacity</span><span><span className="sq-sw sq-tick" /> committed</span>
      </div>
      {q.sprints.map((s, i) => {
        const inCap = Math.min(s.burned, s.capacity), over = Math.max(0, s.burned - s.capacity);
        return (
          <div key={s.sprint} className={'sq-bar sq-pick' + (s.current ? ' cur' : '')} role="button" tabIndex={0} onClick={() => onPick(i)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(i); } }}
            title={`${s.sprint} (${fmt(s.start)} → ${fmt(s.end)})${s.current ? ' · in progress' : ''}\nCapacity ${d1(s.capacity)} d · committed ${d1(s.committed)} d · burned ${d1(s.burned)} d · not burned ${d1(s.notBurned)} d${s.carried ? ` · carried over ${d1(s.carried)} d` : ''}${s.leave ? ` · leave ${d1(s.leave)} d` : ''}`}>
            <span className="sq-bar-l"><b>{s.label}</b>{s.current && <span className="muted small"> now</span>}</span>
            <span className="sq-track">
              <span className="sq-burn" style={{ width: `${(inCap / max) * 100}%` }} />
              <span className="sq-left" style={{ width: `${(s.notBurned / max) * 100}%` }} />
              {over > 0 && <span className="sq-over" style={{ width: `${(over / max) * 100}%` }} />}
              {s.committed > 0 && <span className="sq-tick" style={{ left: `${Math.min(100, (s.committed / max) * 100)}%` }} />}
            </span>
            <span className="sq-bar-n">{d1(s.burned)} <span className="muted">of {d1(s.capacity)} d</span></span>
          </div>
        );
      })}
    </div>
  );
}

function Tickets({ rows, site }: { rows: Q['impact'][Kind]; site: string | null }) {
  return (
    <table className="ov-mini rel-tbl sq-tix">
      <thead><tr><th>Ticket</th><th>Summary</th><th>Type</th><th>Priority</th><th>Status</th><th>Sprint</th></tr></thead>
      <tbody>{rows.map((t) => (
        <tr key={t.key}>
          <td className="nowrap"><Key k={t.key} site={site} />{t.zendesk > 0 && <span className="sq-zd" title={`${t.zendesk} linked Zendesk ticket${t.zendesk === 1 ? '' : 's'}`}>ZD {t.zendesk}</span>}</td>
          <td className="sq-sum" title={t.summary}>{t.summary}</td><td className="small">{t.type}</td><td className="small">{t.priority ?? '—'}</td>
          <td className="small"><span className={'sq-cat c-' + t.cat}>{t.status}</span></td><td className="small muted">{t.sprint ?? '—'}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

/** the quarter's facts in one place, for the manager's own review (the app never rates the person) */
function ReviewEvidence({ q, name }: { q: Q; name: string }) {
  const t = q.totals, w = q.work, lv = q.leave;
  const past = q.sprints.filter((s) => !s.current);
  const carried = past.filter((s) => s.carried > 0.05);
  const topProjects = q.projects.slice(0, 3).map((p) => `${p.project} ${d1(p.effort)} d (${p.done}/${p.tickets} done)`);
  const doneOf = (k: Kind) => q.impact[k].filter((x) => x.cat === 'done');
  const groups: { h: string; items: string[] }[] = [
    { h: 'Delivered', items: [
      `${w.done} of ${w.tickets} tickets done (${w.inprogress} in progress, ${w.todo} open), ${w.bugsFixed} bug${w.bugsFixed === 1 ? '' : 's'} fixed`,
      ...(topProjects.length ? [`Main projects by effort: ${topProjects.join(' · ')}`] : []),
    ] },
    { h: 'Impact (done)', items: IMPACT.map((x) => {
      const d = doneOf(x.k);
      return `${x.title}: ${d.length}${d.length ? ` (${d.slice(0, 3).map((i) => i.key).join(', ')}${d.length > 3 ? ', …' : ''})` : ''}`;
    }) },
    { h: 'Planning and estimation', items: [
      `Burned ${d1(t.burned)} d of ${d1(t.capacity)} d capacity (${pc(t.burnedPct)}); ${d1(t.notBurned)} d not burned`,
      `Committed ${d1(t.committed)} d over ${q.sprints.length} sprint${q.sprints.length === 1 ? '' : 's'}; carried over in ${carried.length} of ${past.length} finished sprint${past.length === 1 ? '' : 's'} (${d1(t.carried)} d)`,
      `${w.unestimated} of ${w.tickets} tickets without an estimate`,
    ] },
    { h: 'Availability', items: [lv.matched
      ? `Leave ${d1(lv.quarter.taken)} d taken, ${d1(lv.quarter.planned)} d planned${lv.pending.days ? `, ${d1(lv.pending.days)} d awaiting approval` : ''}`
      : 'Not linked to BambooHR: leave unknown',
      ...(q.overtime ? [q.overtime.error && !q.overtime.total.entries ? 'Overtime: could not be read'
        : `Overtime ${d1(q.overtime.total.hours)} h over ${q.overtime.total.entries} entr${q.overtime.total.entries === 1 ? 'y' : 'ies'}${q.overtime.total.byType.length ? ` (${q.overtime.total.byType.map((x) => `${x.type} ${d1(x.hours)} h`).join(', ')})` : ''}${q.overtime.total.pending ? `, ${d1(q.overtime.total.pending)} h awaiting approval` : ''}`] : [])] },
  ];
  return (
    <Section title="Quarter summary for your review" note="facts only — your assessment and development areas are yours to write">
      <div className="sq-evidence">
        {groups.map((g) => (
          <div key={g.h}><h5>{g.h}</h5><ul>{g.items.map((x) => <li key={x}>{x}</li>)}</ul></div>
        ))}
      </div>
      <p className="small muted">Gathered from Jira and BambooHR for {name}'s quarter, to support your own judgement: estimates and ticket counts don't capture everything (reviews, mentoring, support, incidents, work outside Jira). Copy this into your review tool and add your assessment and areas to develop there; the app doesn't rate people or store review notes.</p>
    </Section>
  );
}

type QSprint = Q['sprints'][number];

/** one sprint's tickets for this person: what its committed / burned count, with the per-ticket burn */
type QTicket = QSprint['items'][number];
/** where a ticket has been: S1 → S2 → S3, this sprint bold; "moved in / moved to" tags */
function SprintPath({ t }: { t: QTicket }) {
  if (t.path.length < 2) return <span className="muted" title="Only ever in this sprint">—</span>;
  const tip = t.path.map((x) => `${x.label}: ${x.name}${x.start ? ` (from ${x.start})` : ''}${x.here ? ' ← this sprint' : ''}`).join('\n');
  return (
    <span className="sq-path" title={tip}>
      {t.path.map((x, n) => <span key={n}>{n > 0 && <span className="muted"> → </span>}{x.here ? <b>{x.label}</b> : <span className="muted">{x.label}</span>}</span>)}
      {t.movedTo && <span className="sq-moved out">moved to {t.movedTo}</span>}
      {t.movedFrom && <span className="sq-moved in">from {t.movedFrom}</span>}
    </span>
  );
}

/** the sprint's days off by date: taken, still planned, awaiting approval (never the leave type) */
function SprintLeave({ s, matched }: { s: QSprint; matched: boolean }) {
  const [today] = useState(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  if (!matched) return <p className="muted small sq-sleave">Leave: not linked to BambooHR, so leave in this sprint is unknown.</p>;
  const ok = s.leaveDays.filter((d) => d.status === 'approved');
  const groups = [
    { l: 'Taken', xs: ok.filter((d) => d.day <= today), cls: '' },
    { l: 'Planned', xs: ok.filter((d) => d.day > today), cls: '' },
    { l: 'Awaiting approval', xs: s.leaveDays.filter((d) => d.status === 'requested'), cls: ' warn-text' },
  ].filter((g) => g.xs.length);
  const sum = (xs: { out: number }[]) => d1(Math.round(xs.reduce((a, d) => a + d.out, 0) * 100) / 100);
  return (
    <div className="sq-sleave">
      <h4>Leave in this sprint <span className="muted small">{s.leaveDays.length ? `${d1(s.leave)} d approved${s.leaveRequested ? ` · ${d1(s.leaveRequested)} d awaiting approval` : ''}` : 'none'}</span></h4>
      {groups.length > 0 && (
        <ul className="sq-sleave-l">
          {groups.map((g) => (
            <li key={g.l}><span className={'small' + g.cls}><b>{g.l}</b> {sum(g.xs)} d</span> <span className="small">{dayList(g.xs)}</span></li>
          ))}
        </ul>
      )}
      <p className="muted small">Capacity already leaves out approved days off; days awaiting approval are not taken off yet.</p>
    </div>
  );
}

/** a sprint's tickets by team sprint ("SOC Workflow · LP Sprint 5"), the order they came in; unmapped last */
function teamGroups(items: QTicket[]): { label: string; items: QTicket[] }[] {
  const by = new Map<string, QTicket[]>();
  for (const t of items) { const k = t.teamSprint || 'Not on the sprint mapping page'; by.set(k, [...(by.get(k) ?? []), t]); }
  return [...by.entries()].map(([label, xs]) => ({ label, items: xs })).sort((a, b) => +!a.items[0].teamSprint - +!b.items[0].teamSprint);
}

function SprintTicketsDrawer({ s, name, site, accountId, matched, onClose }: { s: QSprint; name: string; site: string | null; accountId: string | null; matched: boolean; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const jql = accountId && s.ids.length ? `assignee = "${accountId}" AND ${s.ids.length > 1 ? `sprint in (${s.ids.join(', ')})` : `sprint = ${s.ids[0]}`} ORDER BY status, key` : null;
  const open = () => { if (site && jql) void tiny.app.shell.open(`https://${site}/issues/?jql=${encodeURIComponent(jql)}`).catch(() => {}); };
  const done = s.items.filter((t) => t.cat === 'done').length;
  const carried = s.items.filter((t) => t.carried);
  return (
    <div className="qp-drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="qp-drawer sq-drawer" role="dialog" aria-label={`${name}'s tickets in ${s.label}`} data-copy>
        <div className="qp-drawer-head">
          <div className="pd-title">
            <h2>{s.label} · {name}</h2>
            <div className="muted small" title={s.sprint}>{s.sprint} · {fmt(s.start)} → {fmt(s.end)}{s.current ? ' · in progress' : ''}</div>
          </div>
          <div className="spacer" />
          {jql && site && <button type="button" onClick={open} title={jql}>Open in Jira ↗</button>}
          <ShotButton within=".qp-drawer" what="this panel" compact />
          <button type="button" className="qp-drawer-x" onClick={onClose} aria-label="Close" title="Close (Esc)">×</button>
        </div>
        <div className="qp-drawer-stats">
          <div><span className="muted small">Tickets</span><b>{s.items.length}</b><span className="muted small">{done} done</span></div>
          <div><span className="muted small">Capacity</span><b>{d1(s.capacity)} d</b><span className="muted small">{s.leave ? `after ${d1(s.leave)} d leave` : 'focused days'}</span></div>
          <div><span className="muted small">Committed</span><b>{d1(s.committed)} d</b><span className="muted small">{pc(s.committedPct)} of capacity</span></div>
          <div><span className="muted small">Burned</span><b>{d1(s.burned)} d</b><span className="muted small">{d1(s.notBurned)} d not burned</span></div>
          <div><span className="muted small">Moved</span><b>{s.movedIn} in · {s.movedOut} out</b><span className="muted small">from / to other sprints</span></div>
          {s.ot && <div><span className="muted small">Overtime</span><b>{d1(s.ot.hours)} h</b><span className="muted small">{s.ot.entries ? `${s.ot.entries} entr${s.ot.entries === 1 ? 'y' : 'ies'}${s.ot.pending ? `, ${d1(s.ot.pending)} h awaiting` : ''}` : 'none logged'}</span></div>}
          {!s.current && <div><span className="muted small">Carried</span><b>{d1(s.carried)} d</b><span className="muted small">{carried.length} ticket{carried.length === 1 ? '' : 's'} not done here</span></div>}
        </div>
        <SprintLeave s={s} matched={matched} />
        {s.items.length ? (
          <div className="rel-scroll"><table className="ov-mini rel-tbl sq-tix">
            <thead><tr><th>Ticket</th><th>Summary</th><th>Type</th><th>Status</th><th>Sprints</th><th className="num">Estimate</th><th className="num">Remaining</th><th className="num">Committed</th><th className="num">Burned</th></tr></thead>
            <tbody>
              {teamGroups(s.items).map((g) => (
                <Fragment key={g.label}>
                <tr className="sq-team-row"><td colSpan={7}><b>{g.label}</b> <span className="muted small">· {g.items.length} ticket{g.items.length === 1 ? '' : 's'}</span></td>
                  <td className="num">{d1(g.items.reduce((a, t) => a + t.committed, 0))} d</td><td className="num"><b>{d1(g.items.reduce((a, t) => a + t.burned, 0))} d</b></td></tr>
                {g.items.map((t) => (
                <tr key={t.key}>
                  <td className="nowrap"><Key k={t.key} site={site} /></td>
                  <td className="sq-sum" title={t.summary}>{t.summary}</td>
                  <td className="small">{t.type}</td>
                  <td className="small nowrap"><span className={'sq-cat c-' + t.cat}>{t.status}</span>{t.carried && !t.movedTo && <span className="muted" title={t.cat === 'done' ? `Finished after this sprint (${t.resolved?.slice(0, 10) ?? ''})` : 'Not finished in this sprint'}> · carried</span>}</td>
                  <td className="small nowrap"><SprintPath t={t} /></td>
                  <td className="num">{t.estimate === null ? <span className="muted">none</span> : `${d1(t.estimate)} d`}</td>
                  <td className="num">{t.cat === 'done' ? <span className="muted">—</span> : t.remaining === null ? <span className="muted">—</span> : `${d1(t.remaining)} d`}</td>
                  <td className="num">{d1(t.committed)} d</td>
                  <td className="num"><b>{d1(t.burned)} d</b></td>
                </tr>
                ))}
                </Fragment>
              ))}
              <tr className="rel-total"><td colSpan={7}><b>Sprint</b></td><td className="num">{d1(s.committed)} d</td><td className="num"><b>{d1(s.burned)} d</b></td></tr>
            </tbody>
          </table></div>
        ) : <p className="muted small">No tickets assigned in this sprint.</p>}
        <p className="muted small">{s.current
          ? 'In progress: a done ticket burns its whole estimate, an open one original − remaining.'
          : 'Finished sprint: a ticket burns its original estimate only when it was resolved inside the sprint’s dates; anything else is carried.'} Epics are left out. 1 d = 6 h.</p>
      </aside>
    </div>
  );
}

export function PersonQuarter({ q, name, site, accountId = null }: { q: Q; name: string; site: string | null; accountId?: string | null }) {
  const [picked, setPicked] = useState<number | null>(null);
  const [kind, setKind] = useState<Kind>(() => IMPACT.find((x) => q.impact[x.k].length)?.k ?? 'customer');
  const first = q.sprints[0], last = q.sprints[q.sprints.length - 1];
  const t = q.totals, lv = q.leave;
  return (
    <div className="sq">
      <p className="small muted">{first ? <>{first.label} → {last.label} · {fmt(first.start)} → {fmt(last.end)}</> : 'No sprints yet this quarter'} · quarter {fmt(q.from)} → {fmt(q.to)}</p>
      <div className="ov-kpis sq-kpis">
        <Kpi l="Capacity burned" v={<>{d1(t.burned)}<small> d</small></>} s={`${pc(t.burnedPct)} of ${d1(t.capacity)} d capacity`} />
        <Kpi l="Not burned" v={<>{d1(t.notBurned)}<small> d</small></>} s="capacity left unused, per sprint" />
        <Kpi l="Carried over" v={<>{d1(t.carried)}<small> d</small></>} s="committed, not finished in its sprint" />
        <Kpi l="Tickets done" v={q.work.done} s={`of ${q.work.tickets} · ${q.work.bugsFixed} bug${q.work.bugsFixed === 1 ? '' : 's'} fixed`} />
        <Kpi l="Leave" v={lv.matched ? <>{d1(lv.quarter.total)}<small> d</small></> : '—'}
          s={lv.matched ? `${d1(lv.quarter.taken)} taken · ${d1(lv.quarter.planned)} planned${lv.pending.days ? ` · ${d1(lv.pending.days)} awaiting approval` : ''}` : 'not linked to BambooHR'} warn={lv.pending.days > 0} />
        {q.overtime && <Kpi l="Overtime" v={q.overtime.error && !q.overtime.total.entries ? '—' : <>{d1(q.overtime.total.hours)}<small> h</small></>}
          s={q.overtime.error && !q.overtime.total.entries ? 'could not be read' : `${q.overtime.total.entries} entr${q.overtime.total.entries === 1 ? 'y' : 'ies'}${q.overtime.total.pending ? ` · ${d1(q.overtime.total.pending)} h awaiting approval` : ''}`} warn={q.overtime.total.pending > 0} />}
      </div>

      {q.prompts.length > 0 && (
        <Section title="Worth discussing" note="planning and tracking signals, not a rating">
          <ul className="sq-prompts">{q.prompts.map((p) => <li key={p}>{p}</li>)}</ul>
        </Section>
      )}

      <Section title="Burn by sprint" note="this quarter's sprints they had tickets in, up to the current one · click a sprint for its tickets">
        {q.sprints.length ? <>
          <SprintBurnChart rows={q.sprints} onPick={setPicked} />
          <p className="small muted">Capacity = focused days after leave. Committed = estimate of their tickets in the sprint. Burned: a past sprint counts a ticket when it was resolved within the sprint's dates (a carried-over ticket counts where it was finished); the current sprint counts done tickets in full and open ones as original − remaining. Epics are not counted.{q.overtime ? ' Overtime = hours logged in HR’s Overtime Record with an OT date in the sprint, as days (÷ 6) so it reads against capacity; it is on top of capacity, not part of burned.' : ''}</p>
        </> : <p className="muted small">No sprints this quarter.</p>}
      </Section>

      <Section title="Capacity by sprint" note="capacity = focused days after leave · 1 d = 6 h · click a sprint for its tickets">
        {q.sprints.length ? <>
          <SprintBars q={q} onPick={setPicked} />
          <div className="rel-scroll"><table className="ov-mini rel-tbl sq-sprints">
            <thead><tr><th>Sprint</th><th>Dates</th><th className="num">Leave</th><th className="num">Capacity</th><th className="num">Committed</th><th className="num">Burned</th><th className="num">Not burned</th><th className="num">Carried</th><th className="num">Burned %</th><th className="num">Tickets</th><th className="num" title="Tickets moved in from an earlier sprint / moved on to a later one">Moved in · out</th>{q.overtime && <th className="num" title="Overtime dated in the sprint (HR's Overtime Record)">Overtime</th>}</tr></thead>
            <tbody>
              {q.sprints.map((s, i) => (
                <tr key={s.sprint} className={'sq-pick' + (s.current ? ' sq-cur' : '')} tabIndex={0} onClick={() => setPicked(i)} title={`Show ${name}'s tickets in ${s.label}`}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPicked(i); } }}>
                  <td title={s.sprint}><b>{s.label}</b>{s.current && <span className="muted small"> · in progress</span>}</td>
                  <td className="small muted nowrap">{fmt(s.start)} → {fmt(s.end)}</td>
                  <td className="num nowrap" title={s.leaveDays.length ? s.leaveDays.map((d) => fmt(d.day) + (d.out < 1 ? ' (½)' : '') + (d.status === 'requested' ? ' · awaiting approval' : '')).join('\n') : undefined}>
                    {s.leave ? `${d1(s.leave)} d` : s.leaveRequested ? '' : <span className="muted">—</span>}
                    {s.leaveRequested > 0 && <span className="small warn-text" title="Awaiting approval"> {s.leave ? '+' : ''}{d1(s.leaveRequested)} d?</span>}
                  </td>
                  <td className="num">{d1(s.capacity)} d</td><td className="num">{d1(s.committed)} d</td><td className="num"><b>{d1(s.burned)} d</b></td>
                  <td className={'num' + (!s.current && s.capacity > 0 && s.notBurned / s.capacity >= 0.4 ? ' warn-text' : '')}>{d1(s.notBurned)} d</td>
                  <td className="num">{s.current ? <span className="muted">—</span> : `${d1(s.carried)} d`}</td>
                  <td className="num">{pc(s.burnedPct)}</td><td className="num">{s.tickets}</td>
                  <td className="num nowrap">{s.movedIn || s.movedOut ? <>{s.movedIn} · <span className={s.movedOut && !s.current ? 'warn-text' : ''}>{s.movedOut}</span></> : <span className="muted">—</span>}</td>
                  {q.overtime && <td className="num nowrap">{s.ot?.entries ? `${d1(s.ot.hours)} h` : <span className="muted">—</span>}</td>}
                </tr>
              ))}
              <tr className="rel-total"><td><b>Quarter</b></td><td /><td className="num">{d1(t.leave)} d</td><td className="num"><b>{d1(t.capacity)} d</b></td><td className="num">{d1(t.committed)} d</td>
                <td className="num"><b>{d1(t.burned)} d</b></td><td className="num"><b>{d1(t.notBurned)} d</b></td><td className="num">{d1(t.carried)} d</td><td className="num">{pc(t.burnedPct)}</td><td className="num">{q.work.tickets}</td><td />{q.overtime && <td className="num"><b>{d1(q.overtime.total.hours)} h</b></td>}</tr>
            </tbody>
          </table></div>
          <p className="small muted">Burned: a finished sprint counts a ticket's original estimate when it was resolved inside the sprint's dates; the current sprint counts done tickets in full and open ones as original − remaining. Not burned = capacity − burned (the current sprint: so far). Carried = committed but not finished in that sprint. Moved: tickets that came in from an earlier sprint · went on to a later one (Jira's Sprint field keeps every sprint a ticket was in).</p>
        </> : <p className="muted small">No sprints this quarter.</p>}
      </Section>

      <div className="sq-two">
        <Section title="Projects worked on" note="effort = estimate burned, days">
          {q.projects.length ? <div className="rel-scroll"><table className="ov-mini rel-tbl sq-proj">
            <thead><tr><th>Project / epic</th><th className="num">Done</th><th className="num">Tickets</th><th className="num">Effort</th></tr></thead>
            <tbody>{q.projects.flatMap((p) => [
              <tr key={p.project} className="sq-proj-h"><td><b>{p.project}</b></td><td className="num">{p.done}</td><td className="num">{p.tickets}</td><td className="num"><b>{d1(p.effort)} d</b></td></tr>,
              ...p.epics.map((e) => (
                <tr key={p.project + (e.key ?? '-')}><td className="sq-epic">{e.key ? <><Key k={e.key} site={site} /> <span title={e.summary}>{e.summary}</span></> : <span className="muted">No epic</span>}</td>
                  <td className="num">{e.done}</td><td className="num">{e.tickets}</td><td className="num">{d1(e.effort)} d</td></tr>
              )),
            ])}</tbody>
          </table></div> : <p className="muted small">No tickets this quarter.</p>}
        </Section>
        <Section title="Work by type" note={`${q.work.unestimated} without an estimate`}>
          <div className="rel-scroll"><table className="ov-mini rel-tbl">
            <thead><tr><th>Type</th><th className="num">Done</th><th className="num">In progress</th><th className="num">Open</th></tr></thead>
            <tbody>
              {q.work.byType.map((x) => <tr key={x.type}><td>{x.type}</td><td className="num">{x.done}</td><td className="num">{x.inprogress}</td><td className="num">{x.todo}</td></tr>)}
              <tr className="rel-total"><td><b>Total</b></td><td className="num"><b>{q.work.done}</b></td><td className="num">{q.work.inprogress}</td><td className="num">{q.work.todo}</td></tr>
            </tbody>
          </table></div>
        </Section>
      </div>

      <Section title="Impact highlights" note="done first · a ticket can appear under more than one">
        <div className="seg sq-kinds" role="tablist">
          {IMPACT.map((x) => (
            <button key={x.k} type="button" role="tab" aria-selected={kind === x.k} className={'chip' + (kind === x.k ? ' on' : '')} onClick={() => setKind(x.k)}>
              {x.title} <span className="muted">{q.impact[x.k].length}</span>
            </button>
          ))}
        </div>
        <p className="small muted">{IMPACT.find((x) => x.k === kind)!.note}</p>
        {q.impact[kind].length ? <div className="rel-scroll"><Tickets rows={q.impact[kind]} site={site} /></div> : <p className="muted small">None this quarter.</p>}
      </Section>

      {q.overtime && <QuarterOvertimeSection ot={q.overtime} sprints={q.sprints} name={name} site={site} />}

      <Section title="Leave" note="working days off · BambooHR · type not shown">
        {!lv.matched ? <p className="muted small">{name} isn't linked to a BambooHR person, so leave is unknown.</p> : (
          <table className="ov-mini rel-tbl sq-leave"><tbody>
            <tr><td>This quarter, approved</td><td className="num"><b>{d1(lv.quarter.total)} d</b></td><td className="small muted">{d1(lv.quarter.taken)} d taken · {d1(lv.quarter.planned)} d still planned</td></tr>
            <tr><td>Current sprint</td><td className="num"><b>{d1(lv.sprint.approved)} d</b></td><td className="small muted">{lv.sprint.requested ? `+ ${d1(lv.sprint.requested)} d awaiting approval` : 'approved'}</td></tr>
            <tr><td>Awaiting approval (draft)</td><td className={'num' + (lv.pending.days ? ' warn-text' : '')}><b>{d1(lv.pending.days)} d</b></td><td className="small">{lv.pending.dates.length ? dayList(lv.pending.dates) : <span className="muted">none</span>}</td></tr>
            <tr><td>Coming up</td><td className="num">{d1(lv.quarter.planned)} d</td><td className="small">{lv.upcoming.length ? dayList(lv.upcoming) : <span className="muted">none</span>}</td></tr>
          </tbody></table>
        )}
      </Section>

      <ReviewEvidence q={q} name={name} />
      {picked !== null && q.sprints[picked] && <SprintTicketsDrawer s={q.sprints[picked]} name={name} site={site} accountId={accountId} matched={q.leave.matched} onClose={() => setPicked(null)} />}
    </div>
  );
}
