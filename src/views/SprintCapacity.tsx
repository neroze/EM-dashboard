// Sprint report: the "Leave, capacity & inflow" section — the inflow check
// (highlighted), total leave vs total capacity burn, and the same per person.
// Definitions (backend/domain/sprintReport.ts capacitySummary): capacity =
// (working days − BambooHR leave) × the focus factor (80%: the rest of a day is
// meetings, reviews, support); burned = original estimate done on the
// person's in-scope sprint tickets, in 6-hour days.
import { Fragment, useEffect, useRef, useState } from 'react';
import { CopyButton } from '../components/CopyButton.tsx';
import { copyList } from '../copy.ts';
import { sprintApi, type DueGroup, type DueSummary, type DueTicket, type SprintHistory, type SprintReport, type SprintTeam } from '../api.ts';
import { SprintBurnChart, type BurnRow } from '../components/SprintBurnChart.tsx';
import { SprintCalendar } from './SprintCalendar.tsx';
import { sprintName } from '../format.ts';
import { SPRINT_HOURS_PER_DAY } from '../../backend/domain/sprintReport.ts';
import { ShotButton } from '../components/ShotButton.tsx';

type Inflow = SprintReport['inflowChecks'][number];
type Cap = NonNullable<SprintReport['capacity']>;
type Person = Cap['people'][number];
type Item = Person['items'][number];
type Health = Cap['health'];
type Counts = Cap['byProject'][number];

const d1 = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const r1 = (n: number) => Math.round(n * 100) / 100;
const pc = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
/** overtime in a sprint, from HR's Overtime Record (hours; 1 d = 6 h) */
export type SprintOt = { hours: number; pending: number; entries: number };
const otD = (o: SprintOt) => Math.max(0, o.hours) / SPRINT_HOURS_PER_DAY;
const dayList = (ds: { day: string; out: number }[]) => ds.map((x) => `${x.day}${x.out < 1 ? ` (${x.out} d)` : ''}`).join(', ');

/** the inflow check, one tile per scope: SNYK + Zendesk + Other = sum of total */
export function InflowCheck({ checks }: { checks: Inflow[] }) {
  if (!checks.length) return null;
  const allOk = checks.every((c) => c.ok);
  return (
    <div className={'sr-inflow' + (allOk ? ' ok' : ' bad')} role="group" aria-label="Inflow check">
      <div className="sr-inflow-h">
        <b>Inflow check</b>
        <span className="small">{allOk ? '✓ SNYK + Zendesk + Other add up to the inflow in every scope' : 'The groups do not add up in every scope — see below'}</span>
      </div>
      <div className="sr-inflow-tiles">
        {checks.map((c) => {
          const sum = c.snyk + c.zendesk + c.other;
          const cls = c.ok ? 'ok' : c.overlap.length ? 'warn' : 'bad';
          return (
            <div key={c.scope} className={'sr-inflow-tile ' + cls}>
              <span className="sr-inflow-scope">{c.scope}</span>
              <span className="sr-inflow-eq">{c.snyk} + {c.zendesk} + {c.other} = {sum} <span className="muted">of</span> {c.total} <b>{c.ok ? '✓' : '✗'}</b></span>
              <span className="small muted">SNYK + Zendesk + Other</span>
              {c.overlap.length > 0 && <span className="small">{c.overlap.length} in both SNYK and Zendesk: {c.overlap.join(', ')}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** working days as one bar: leave | burned | capacity not burned | non-focus time; a tick where capacity has passed */
function Bar({ working, leave, present, available, done, elapsed }: { working: number; leave: number; present: number; available: number; done: number; elapsed?: number }) {
  if (working <= 0) return <span className="muted small">no working days</span>;
  const w = (x: number) => `${Math.max(0, Math.min(100, (x / working) * 100))}%`;
  const burned = Math.min(done, available);
  const over = done - available;
  const off = Math.max(0, present - available);
  const label = `${d1(leave)} d leave · ${d1(done)} d burned · ${d1(Math.max(0, available - done))} d capacity not burned · ${d1(off)} d non-focus time, of ${d1(working)} working days`;
  return (
    <span className="sr-cap-bar" role="img" aria-label={label} title={label}>
      <span className="sr-cap-track">
        <span className="s-leave" style={{ width: w(leave) }} />
        <span className="s-burn" style={{ width: w(burned) }} />
        {off > 0 && <span className="s-off" style={{ width: w(off) }} />}
        {elapsed !== undefined && elapsed > 0 && <span className="s-now" style={{ left: `calc(${w(leave)} + ${w(elapsed)})` }} />}
      </span>
      {over > 0.05 && <span className="sr-cap-over small">+{d1(over)} d</span>}
      <span className="sr-copyval">{d1(leave)} d leave · {d1(done)} d burned · {d1(Math.max(0, available - done))} d free</span>
    </span>
  );
}


// ---- due dates: open tickets with no due date / past it ----------------------------
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
function DueRows({ tickets, site, kind }: { tickets: DueTicket[]; site: string | null; kind: 'notSet' | 'overdue' }) {
  return (
    <>{tickets.map((t) => (
      <tr key={t.key}>
        <td><Key k={t.key} site={site} /> <span className="sr-tix-sum">{t.summary}</span></td>
        <td className="muted small">{t.type}</td>
        <td className={t.cat === 'inprogress' ? 'sr-ip' : 'muted'}>{t.status}</td>
        {kind === 'overdue' && <td className="num">{t.due}</td>}
        {kind === 'overdue' && <td className={'num' + (t.daysOver > 7 ? ' warn-text' : '')}>{plural(t.daysOver, 'day')} late</td>}
      </tr>
    ))}</>
  );
}
/** one widget: the count, then the tickets grouped by person (the person rows open their panel) */
function DueWidget({ kind, title, count, groups, site, onPerson, empty, flat }: {
  kind: 'notSet' | 'overdue'; title: string; count: number; groups: DueGroup[]; site: string | null; onPerson?: (name: string) => void; empty: string;
  /** one person's panel: no person rows, no people count */
  flat?: boolean;
}) {
  const cols = kind === 'overdue' ? 5 : 3;
  return (
    <section className={'sr-due ' + kind + (count ? ' has' : '')} data-copy>
      <header className="sr-sec-h">
        <h4 className="sr-h4">{title}</h4>
        <span className="sr-due-n">{count}</span>
        <span className="muted small">{count && flat ? `open ticket${count === 1 ? '' : 's'}` : count ? `open ticket${count === 1 ? '' : 's'} · ${(() => { const n = groups.filter((g) => g.name !== 'Unassigned').length; return n === 1 ? '1 person' : `${n} people`; })()}${groups.some((g) => g.name === 'Unassigned') ? ' + unassigned' : ''}` : ''}</span>
        <div className="spacer" /><CopyButton />
      </header>
      {count === 0 ? <p className="muted small">{empty}</p> : (
        <div className="rel-scroll">
          <table className="list sub sr-table sr-due-t">
            <thead><tr><th>Ticket</th><th>Type</th><th>Status</th>{kind === 'overdue' && <><th className="num">Due</th><th className="num">Crossed by</th></>}</tr></thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.name}>
                  {!flat && <tr className="sr-tix-proj">
                    <td colSpan={cols}>
                      {onPerson && g.name !== 'Unassigned' ? <button type="button" className="link sr-due-who" data-copy-keep onClick={() => onPerson(g.name)} title="Open their details">{g.name}</button> : <b>{g.name}</b>}
                      <span className="muted small"> · {g.tickets.length}</span>
                    </td>
                  </tr>}
                  <DueRows tickets={g.tickets} site={site} kind={kind} />
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
/** the sprint's two due-date widgets side by side */
export function DueWidgets({ due, site, onPerson, flat }: { due: DueSummary; site: string | null; onPerson?: (name: string) => void; flat?: boolean }) {
  return (
    <div className="sr-due-grid">
      <DueWidget kind="notSet" title="Due date not set" count={due.notSet.count} groups={due.notSet.groups} site={site} onPerson={onPerson} flat={flat} empty="Every open ticket has a due date." />
      <DueWidget kind="overdue" title="Due date crossed" count={due.overdue.count} groups={due.overdue.groups} site={site} onPerson={onPerson} flat={flat} empty="No open ticket is past its due date." />
    </div>
  );
}
/** one person's due dates, from their tickets (open only) */
function personDue(p: Person, today: string): DueSummary {
  const open = p.items.filter((i) => i.cat !== 'done');
  const t = (i: Item): DueTicket => ({ key: i.key, project: i.project, type: i.type, summary: i.summary, status: i.status, cat: i.cat, due: i.due, daysOver: i.due ? Math.max(0, Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(i.due + 'T00:00:00Z')) / 864e5)) : 0 });
  const notSet = open.filter((i) => !i.due).map(t), overdue = open.filter((i) => i.due && i.due < today).map(t).sort((a, b) => b.daysOver - a.daysOver);
  return { notSet: { count: notSet.length, groups: notSet.length ? [{ name: p.name, tickets: notSet }] : [] }, overdue: { count: overdue.length, groups: overdue.length ? [{ name: p.name, tickets: overdue }] : [] } };
}

/** the Tickets cell: one line per project code — "LP: 3" (the split in progress / open / done on hover) */
function TicketsCell({ rows, bold }: { rows: Counts[]; bold?: boolean }) {
  const B = bold ? 'b' : 'span';
  if (!rows.length) return <span className="muted">—</span>;
  return (
    <span className="sr-tk">
      {rows.map((x) => (
        <span key={x.project} className="sr-tk-row" title={`${x.project}: ${x.inprogress} in progress · ${x.todo} open · ${x.done} done`}>
          <span className="sr-tk-p">{x.project}:</span> <B>{x.total}</B>
        </span>
      ))}
    </span>
  );
}
/** per-project counts summed over people (the table's total row) */
const mergeCounts = (xs: Counts[]): Counts[] => {
  const m = new Map<string, Counts>();
  for (const x of xs) { const c = m.get(x.project) ?? { project: x.project, done: 0, inprogress: 0, todo: 0, total: 0 }; c.done += x.done; c.inprogress += x.inprogress; c.todo += x.todo; c.total += x.total; m.set(x.project, c); }
  return [...m.values()].sort((a, b) => (b.inprogress + b.todo) - (a.inprogress + a.todo) || a.project.localeCompare(b.project));
};

/** a sub-section with its own copy button: copies just this block (heading, tiles, table) */
export function Section({ title, note, children }: { title: string; note?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="sr-sec" data-copy>
      <div className="sr-sec-h"><h4 className="sr-h4">{title}</h4>{note && <span className="muted small">{note}</span>}<div className="spacer" /><CopyButton title="Copy this section — pastes as a table / bullets into Confluence, Docs or Slack" /></div>
      {children}
    </div>
  );
}

export function Key({ k, site }: { k: string; site: string | null }) {
  const u = `https://${site ?? 'logpoint.atlassian.net'}/browse/${encodeURIComponent(k)}`;
  return <a href={u} className="jira-link" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void tiny.app.shell.open(u).catch(() => {}); }}>{k}</a>;
}

const sumOf = (xs: Item[], k: 'done' | 'committed' | 'remaining' | 'logged') => xs.reduce((a, x) => a + x[k], 0);
/** project → issue type → tickets, biggest burn first at every level */
function groupTickets(items: Item[]): { project: string; items: Item[]; types: { type: string; items: Item[] }[] }[] {
  const byProject = new Map<string, Item[]>();
  for (const it of items) byProject.set(it.project, [...(byProject.get(it.project) ?? []), it]);
  return [...byProject.entries()].map(([project, list]) => {
    const byType = new Map<string, Item[]>();
    for (const it of list) byType.set(it.type, [...(byType.get(it.type) ?? []), it]);
    const types = [...byType.entries()].map(([type, xs]) => ({ type, items: xs })).sort((a, b) => sumOf(b.items, 'done') - sumOf(a.items, 'done') || a.type.localeCompare(b.type));
    return { project, items: list, types };
  }).sort((a, b) => sumOf(b.items, 'done') - sumOf(a.items, 'done') || a.project.localeCompare(b.project));
}

const NO_TEAM = 'Not on the sprint mapping page';
/** the individual report's tickets by team sprint ("SOC Workflow · LP Sprint 5"), biggest burn first, unmapped last */
function groupByTeamSprint(items: Item[]): { label: string; items: Item[] }[] {
  const by = new Map<string, Item[]>();
  for (const it of items) { const k = it.teamSprint || NO_TEAM; by.set(k, [...(by.get(k) ?? []), it]); }
  return [...by.entries()].map(([label, xs]) => ({ label, items: xs }))
    .sort((a, b) => +(a.label === NO_TEAM) - +(b.label === NO_TEAM) || sumOf(b.items, 'done') - sumOf(a.items, 'done') || a.label.localeCompare(b.label));
}

/** a person's tickets, grouped by project and issue type (the individual report: by team sprint first), with the capacity each one burned */
function PersonTickets({ p, site }: { p: Person; site: string | null }) {
  const share = (done: number) => (p.available > 0 ? pc(done / p.available) : '—');
  /** the individual report tags each ticket with its team sprint; the team board's tickets are all its own */
  const byTeam = p.items.some((it) => it.teamSprint !== undefined);
  const sections = byTeam ? groupByTeamSprint(p.items) : [{ label: '', items: p.items }];
  const totals = (xs: Item[]) => (
    <>
      <td className="num">{d1(sumOf(xs, 'done'))} d</td><td className="num">{share(sumOf(xs, 'done'))}</td>
      <td className="num">{d1(sumOf(xs, 'committed'))} d</td><td className="num">{d1(sumOf(xs, 'remaining'))} d</td><td className="num">{d1(sumOf(xs, 'logged'))} d</td>
    </>
  );
  const n = (k: number) => `${k} ticket${k === 1 ? '' : 's'}`;
  return (
    <table className={'list sub sr-tix' + (byTeam ? ' by-team' : '')}>
      <thead><tr>
        <th>{p.name}'s tickets</th><th>Status</th><th className="num">Burned</th><th className="num" title="The ticket's burn as a share of their sprint capacity">% of cap.</th>
        <th className="num">Committed</th><th className="num">Left</th><th className="num">Logged</th>
      </tr></thead>
      <tbody>
        {sections.map((sec) => (
          <Fragment key={sec.label}>
            {byTeam && (
              <tr className="sr-tix-team"><td colSpan={2}>{sec.label} <span className="muted small">· {n(sec.items.length)}</span></td>{totals(sec.items)}</tr>
            )}
            {groupTickets(sec.items).map((g) => (
              <Fragment key={g.project}>
                <tr className="sr-tix-proj"><td colSpan={2}>{g.project} <span className="muted small">· {n(g.items.length)}</span></td>{totals(g.items)}</tr>
                {g.types.map((t) => (
                  <Fragment key={t.type}>
                    <tr className="sr-tix-type"><td colSpan={2}>{t.type} <span className="muted small">· {t.items.length}</span></td>{totals(t.items)}</tr>
                    {t.items.map((it) => (
                      <tr key={it.key} className="sr-tix-row">
                        <td><Key k={it.key} site={site} /> <span className="sr-tix-sum">{it.summary}</span>{it.container ? <span className="muted small" title="An Epic's own and aggregate estimates would double-count its tickets and pull in work outside the sprint"> · epic — not counted, its tickets in the sprint carry the estimate</span> : !it.estimated && <span className="muted small"> · no estimate</span>}</td>
                        <td><span className={'rel-cat ' + it.cat}>{it.status}</span></td>
                        <td className="num"><b>{d1(it.done)} d</b>{it.committed > 0 && (
                          <span className="sr-tix-mini" title={`${d1(it.done)} of ${d1(it.committed)} d of its estimate burned`}><span style={{ width: `${Math.min(100, (it.done / it.committed) * 100)}%` }} /></span>
                        )}</td><td className="num">{pc(it.burnedPct)}</td>
                        <td className="num">{d1(it.committed)} d</td><td className="num">{d1(it.remaining)} d</td><td className="num">{d1(it.logged)} d</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </Fragment>
            ))}
          </Fragment>
        ))}
        {byTeam && (
          <tr className="sr-tix-total"><td colSpan={2}>Total{sections.length > 1 ? ` · all ${sections.length} team sprints` : ''} <span className="muted small">· {n(p.items.length)}</span></td>{totals(p.items)}</tr>
        )}
      </tbody>
    </table>
  );
}

/** health as a badge: green on track, amber at risk, red off track, grey not started / closed */
function HealthBadge({ h }: { h: Health }) {
  const cls = h.status === 'off-track' ? ' red' : h.status === 'at-risk' ? ' amber' : h.status === 'on-track' ? '' : ' grey';
  return <span className={'band sr-health' + cls} title={h.reason}>{h.label}</span>;
}

/** the health line: badge, why, and the days left */
function HealthStrip({ h, daysLeft, of, unit, what = 'days left', passed }: { h: Health; daysLeft: number; of: number; unit: string; what?: string; passed?: number }) {
  return (
    <div className={'sr-health-strip ' + h.status} data-copy-line>
      <span className="sr-health-l">{unit}</span>
      <HealthBadge h={h} />
      <span className="sr-health-why">{h.reason}</span>
      <div className="spacer" />
      {passed !== undefined && <span className="sr-days-left sr-days-passed" title="Working days from the start day to yesterday"><b>{d1(passed)}</b> passed ·</span>}
      <span className="sr-days-left"><b>{d1(daysLeft)}</b> {of > 0 ? <>of {d1(of)} </> : null}{what}</span>
    </div>
  );
}

/** tickets per project: in progress vs open (and done), with a stacked bar */
function ProjectStatus({ rows, title = 'Project' }: { rows: Counts[]; title?: string }) {
  if (!rows.length) return <p className="muted small">No tickets.</p>;
  const tot = rows.reduce((a, r) => ({ done: a.done + r.done, inprogress: a.inprogress + r.inprogress, todo: a.todo + r.todo, total: a.total + r.total }), { done: 0, inprogress: 0, todo: 0, total: 0 });
  const bar = (r: { done: number; inprogress: number; todo: number; total: number }) => {
    const w = (x: number) => `${r.total ? (x / r.total) * 100 : 0}%`;
    return <span className="rel-stack" role="img" aria-label={`${r.inprogress} in progress, ${r.todo} open, ${r.done} done`}><span className="s-prog" style={{ width: w(r.inprogress) }} /><span className="s-todo" style={{ width: w(r.todo) }} /><span className="s-done" style={{ width: w(r.done) }} /></span>;
  };
  return (
    <table className="list sr-table sr-proj">
      <thead><tr><th>{title}</th><th className="num">In progress</th><th className="num">Open</th><th className="num">Done</th><th className="num">Total</th><th /></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.project}><td><b>{r.project}</b></td><td className="num">{r.inprogress}</td><td className="num">{r.todo}</td><td className="num">{r.done}</td><td className="num">{r.total}</td><td className="sr-proj-bar">{bar(r)}</td></tr>
      ))}</tbody>
      {rows.length > 1 && <tfoot><tr><td><b>Total</b></td><td className="num"><b>{tot.inprogress}</b></td><td className="num"><b>{tot.todo}</b></td><td className="num"><b>{tot.done}</b></td><td className="num"><b>{tot.total}</b></td><td className="sr-proj-bar">{bar(tot)}</td></tr></tfoot>}
    </table>
  );
}

/** capacity: total, already burned, remaining (not burned), and the estimate still to do against the capacity left from today */
function CapacityTiles({ available, done, burnedPct, capacityLeft, remaining, availableLeft, leave, leaveNote, who, ot }: {
  available: number; done: number; burnedPct: number | null; capacityLeft: number; remaining: number; availableLeft: number;
  leave: string; leaveNote: string; who: string;
  /** their overtime this sprint (absent: not read — the tile is left out) */
  ot?: SprintOt | null;
}) {
  const withOt = ot ? available + otD(ot) : available;
  const over = remaining > availableLeft + 0.05;
  return (
    <div className="sr-cap-kpis">
      <div className="ov-kpi"><span className="ov-kpi-l">Total capacity <span className="muted">(focused)</span></span><span className="ov-kpi-v">{d1(available)} <small>d</small></span><span className="ov-kpi-s muted">{who}</span></div>
      <div className="ov-kpi"><span className="ov-kpi-l">Already burned</span><span className="ov-kpi-v">{d1(done)} <small>d · {pc(burnedPct)}</small></span><span className="ov-kpi-s muted">estimate done</span></div>
      <div className="ov-kpi"><span className="ov-kpi-l">Capacity remaining</span><span className={'ov-kpi-v' + (capacityLeft < 0 ? ' warn-text' : '')}>{d1(capacityLeft)} <small>d</small></span><span className="ov-kpi-s muted">total − burned · {d1(availableLeft)} d still ahead</span></div>
      <div className="ov-kpi"><span className="ov-kpi-l">Work remaining</span><span className={'ov-kpi-v' + (over ? ' warn-text' : '')}>{d1(remaining)} <small>d</small></span><span className="ov-kpi-s muted">{over ? `${d1(remaining - availableLeft)} d more than capacity ahead` : 'estimate left on open tickets'}</span></div>
      <div className="ov-kpi"><span className="ov-kpi-l">Leave</span><span className="ov-kpi-v">{leave}</span><span className="ov-kpi-s muted">{leaveNote}</span></div>
      {ot && <div className="ov-kpi" title="Overtime logged in HR's Overtime Record for dates in this sprint; 1 d = 6 h">
        <span className="ov-kpi-l">Overtime</span>
        <span className={'ov-kpi-v' + (ot.hours > 0 && done > available + 0.05 ? ' warn-text' : '')}>{d1(ot.hours)} <small>h · {d1(otD(ot))} d</small></span>
        <span className="ov-kpi-s muted">{ot.hours > 0 ? `capacity incl. OT ${d1(withOt)} d · burned ${pc(withOt > 0 ? done / withOt : null)} of it${ot.pending ? ` · ${d1(ot.pending)} h awaiting approval` : ''}` : 'none logged this sprint'}</span>
      </div>}
    </div>
  );
}

/** why this person's health is what it is, in plain words: the two checks the badge
 *  comes from (estimate left vs capacity ahead; work done vs capacity passed), then
 *  what lowers the numbers' reliability. Same thresholds as sprintHealth. */
function HealthNote({ p, focus, ot }: { p: Person; focus: string; ot?: SprintOt | null }) {
  const h = p.health;
  const workPct = p.committed > 0 ? p.done / p.committed : null;
  const timePct = p.available > 0 ? p.elapsed / p.available : null;
  const gap = p.remaining - p.availableLeft;
  const fits = gap <= 0.05;
  const behind = workPct !== null && timePct !== null ? Math.round((timePct - workPct) * 100) : null;
  const unest = p.items.filter((i) => !i.estimated && !i.container).length;
  const headline: Record<typeof h.status, string> = {
    'on-track': 'On track — the open work fits in the capacity ahead and progress keeps pace with the sprint.',
    'at-risk': 'At risk — the open work still fits in the capacity ahead, but progress is behind the pace of the sprint.',
    'off-track': `Off track — the open work needs ${d1(gap)} d more than the capacity left before the sprint ends.`,
    'not-started': 'Not started — the sprint has not begun yet; this is the plan going in.',
    'closed': 'Sprint over — what was completed against what was committed.',
  };
  const next: Partial<Record<typeof h.status, string>> = {
    'off-track': `To get back on track: move or split about ${d1(gap)} d of open tickets, or check whether their remaining estimates are still right.`,
    'at-risk': 'Worth a look: open tickets may be blocked or under-updated (remaining estimate not lowered as work progresses).',
  };
  const lines: string[] = [];
  if (h.status === 'closed') lines.push(`Completed ${d1(p.done)} d of ${d1(p.committed)} d committed (${pc(workPct)}) against ${d1(p.available)} d of capacity.`);
  else {
    lines.push(`Estimate left ${d1(p.remaining)} d vs capacity ahead ${d1(p.availableLeft)} d — ${fits ? `fits, with ${d1(-gap)} d to spare` : `short by ${d1(gap)} d`}.`);
    if (h.status !== 'not-started') lines.push(`Work done ${pc(workPct)} of ${d1(p.committed)} d committed vs capacity passed ${pc(timePct)} — ${behind === null ? 'no estimate committed yet' : behind > 10 ? `${behind} points behind pace (more than 10 counts as at risk)` : behind > 0 ? `${behind} points behind, within the 10-point margin` : 'on or ahead of pace'}.`);
  }
  lines.push(`Capacity remaining ${d1(p.capacityLeft)} d = ${d1(p.available)} d capacity − ${d1(p.done)} d burned${p.capacityLeft < 0 ? ' — more estimate completed than capacity (estimates may be high, or extra hours worked)' : ''}.`);
  if (ot && ot.hours > 0) {
    const od = otD(ot), beyond = p.done - p.available;
    lines.push(`Overtime this sprint: ${d1(ot.hours)} h (${d1(od)} d) over ${ot.entries} entr${ot.entries === 1 ? 'y' : 'ies'}, ${pc(p.available > 0 ? od / p.available : null)} on top of their ${d1(p.available)} d capacity`
      + (beyond > 0.05 ? ` — burned is ${d1(beyond)} d beyond regular capacity, ${od >= beyond ? 'which the overtime covers' : `${d1(beyond - od)} d more than even the overtime explains (estimates may be high)`}.`
        : p.remaining > p.availableLeft + 0.05 ? ' — the open work does not fit in regular capacity either, so more overtime would be needed to finish it; consider moving work instead.' : '.'));
  }
  if (p.matched && p.leave > 0) lines.push(`Leave this sprint: ${d1(p.leave)} d (${dayList(p.leaveDates)}), which takes ${d1(p.present > 0 ? (p.leave * p.available) / p.present : p.leave * 0.8)} d off their capacity at ${focus} focus.`);
  if (!p.matched) lines.push('Not linked to BambooHR: leave is unknown, so capacity assumes every weekday — link them on the People board.');
  if (unest) lines.push(`${unest} ticket${unest === 1 ? ' has' : 's have'} no estimate, so the estimate left may be understated.`);
  if (next[h.status]) lines.push(next[h.status]!);
  return (
    <div className={'sr-health-note ' + h.status} data-copy-list={copyList([{ text: headline[h.status], kids: lines.map((text) => ({ text })) }])}>
      <b>{headline[h.status]}</b>
      <ul>{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </div>
  );
}

/** one person's sprint in a panel on the right: health, days left, capacity, tickets. Esc or a click outside closes it */
export type Hist = { data: SprintHistory | null; error: string | null };
function PersonDrawer({ p, site, midSprint, focus, hist, today, span, onClose }: { p: Person; site: string | null; midSprint: boolean; focus: string; hist: Hist | null; today: string; span?: { start: string; end: string }; onClose: () => void }) {
  // the sprint's overtime per day, from the history read (its sprints end with this one)
  const at = span && hist?.data ? hist.data.sprints.findIndex((s) => s.start === span.start && s.end === span.end) : -1;
  const otNow = at >= 0 ? hist!.data!.overtime?.people[p.name]?.[at] ?? null : null;
  const otLines = otNow?.lines ?? null;
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="qp-drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="qp-drawer sr-drawer" role="dialog" aria-label={`${p.name}: sprint tickets`} data-copy>
        <div className="qp-drawer-head">
          <h3 className="sr-drawer-name">{p.name}</h3>
          <span className="muted small">{p.tickets} ticket{p.tickets === 1 ? '' : 's'} in scope{!p.matched ? ' · not linked to BambooHR, leave unknown' : ''}</span>
          <div className="spacer" /><CopyButton />
          <ShotButton within=".qp-drawer" what="this panel" compact />
          <button type="button" className="qp-drawer-x" onClick={onClose} aria-label="Close" title="Close (Esc)">×</button>
        </div>
        <PersonDetails p={p} site={site} midSprint={midSprint} focus={focus} hist={hist} today={today} ot={otNow} />
        {span && <SprintCalendar name={p.name} sprint={span} load={p} today={today} ot={otLines} site={site} />}
      </aside>
    </div>
  );
}

/** a person's sprint details: health, capacity, leave, due dates, burn by sprint, tickets.
 *  The side panel of the team board, and the person lookup's page. */
export function PersonDetails({ p, site, midSprint, focus, hist, today, histNote = "this quarter's sprints on the mapping page, up to this one", scopeWord = 'in scope', showBurn = true, ot }: {
  p: Person; site: string | null; midSprint: boolean; focus: string; hist: Hist | null; today: string; histNote?: string; scopeWord?: string;
  /** their overtime in this sprint (absent: not read) */
  ot?: SprintOt | null;
  /** the "Burn by sprint" section (the individual report shows it on its quarter tab instead) */
  showBurn?: boolean;
}) {
  const due = personDue(p, today);
  // their burn rows, with HR's overtime per sprint when the history read it (as on the individual report)
  const histOt = hist?.data?.overtime;
  const rows: BurnRow[] | null = hist?.data?.people[p.name]?.map((r, i) => (histOt ? { ...r, ot: histOt.people[p.name]?.[i] ?? null } : r)) ?? null;
  return (
    <>
        <HealthStrip h={p.health} daysLeft={p.availableLeft} of={p.available} unit="Health" what="focused days left (after leave)" />
        <HealthNote p={p} focus={focus} ot={ot} />
        <CapacityTiles available={p.available} done={p.done} burnedPct={p.burnedPct} capacityLeft={p.capacityLeft} remaining={p.remaining} availableLeft={p.availableLeft}
          leave={p.matched ? `${d1(p.leave)} d` : '—'} leaveNote={p.matched ? `${pc(p.leavePct)} of ${d1(p.working)} working days` : 'not linked to BambooHR'} who={`(${d1(p.working)} working days − leave) × ${focus}`} ot={ot} />
        <div className="sr-drawer-bar"><Bar working={p.working} leave={p.leave} present={p.present} available={p.available} done={p.done} elapsed={midSprint ? p.elapsed : undefined} /></div>
        {p.leaveDates.length > 0 && <p className="small"><b>Leave:</b> {dayList(p.leaveDates)}</p>}
        <DueWidgets due={due} site={site} flat />
        {showBurn && <Section title="Burn by sprint" note={histNote}>
          {!hist ? <p className="muted small">Reading their earlier sprints from Jira…</p>
            : hist.error ? <p className="warn-text small">Could not read the earlier sprints: {hist.error}</p>
            : !rows ? <p className="muted small">No tickets {scopeWord} assigned to {p.name} in these sprints.</p>
            : <>
                <SprintBurnChart rows={rows} />
                {histOt?.error && <p className="warn-text small">{histOt.error}</p>}
                <p className="small muted">Capacity = focused days after leave ({focus}). Committed = estimate of their tickets in the sprint. Burned: a past sprint counts a ticket when it was resolved within the sprint's dates (a carried-over ticket counts where it was finished); the current sprint counts as above (done: all, open: original − remaining). Tickets go by today's assignee; Epics are not counted.</p>
              </>}
        </Section>}
        <Section title="Tickets by project — in progress vs open"><ProjectStatus rows={p.byProject} /></Section>
        <Section title="Tickets by project and issue type — capacity burned per issue">
          {p.items.length ? <div className="rel-scroll"><PersonTickets p={p} site={site} /></div> : <p className="muted small">No tickets.</p>}
        </Section>
        <p className="small muted">Capacity = {d1(p.present)} days at work × {focus} focused time = {d1(p.available)} d. Days left = {p.name}'s focused days from today to the sprint end (after leave). Burned = original estimate done (done ticket: all of it; open: original − remaining), 6-hour days, sub-tasks included. % of capacity = the ticket's burn ÷ {d1(p.available)} d.</p>
    </>
  );
}

export function CapacitySection({ cap, midSprint, site = null, sprint, span, team, today, openName, onOpened }: {
  cap: Cap; midSprint: boolean; site?: string | null; sprint: string; team: SprintTeam; today: string;
  /** the sprint's dates, for the person panel's calendar */
  span?: { start: string; end: string };
  /** open this person's panel (from the due-date widgets); onOpened clears the request */
  openName?: string | null; onOpened?: () => void;
}) {
  const t = cap.total;
  const [openKey, setOpenKey] = useState<string | null>(null);
  // every person's sprint history + overtime, read with the report (one Jira search for all of them):
  // the table's Overtime column and the person panel's charts both use it
  const [hist, setHist] = useState<Hist | null>(null);
  const histFor = useRef('');
  useEffect(() => {
    if (histFor.current === sprint) return;
    histFor.current = sprint;
    setHist(null);
    sprintApi.history(sprint, team).then((data) => { if (histFor.current === sprint) setHist({ data, error: null }); },
      (e: any) => { if (histFor.current === sprint) { setHist({ data: null, error: String(e?.message ?? e) }); histFor.current = ''; } });
  }, [sprint, team]);
  const keyOf = (p: Person) => p.name + '|' + (p.items[0]?.key ?? '');
  // this sprint's overtime per person (null: not read yet / could not be read)
  const otAt = span && hist?.data ? hist.data.sprints.findIndex((s) => s.start === span.start && s.end === span.end) : -1;
  const otRead = otAt >= 0 && !!hist?.data?.overtime;
  const otOf = (p: Person) => (otRead ? hist!.data!.overtime!.people[p.name]?.[otAt] ?? null : null);
  const otTotal = otRead ? cap.people.reduce((a, p) => a + Math.max(0, otOf(p)?.hours ?? 0), 0) : 0;
  const otPending = otRead ? cap.people.reduce((a, p) => a + (otOf(p)?.pending ?? 0), 0) : 0;
  const otCell = (h: number, pending: number, available: number, done: number, bold = false) => {
    const d = h / SPRINT_HOURS_PER_DAY, v = <>{d1(h)} h <span className="muted small">· {d1(d)} d</span></>;
    return (
      <td className={'num' + (h > 0 && done > available + 0.05 ? ' warn-text' : '')}
        title={`${d1(h)} h overtime = ${d1(d)} d (6 h days), ${pc(available > 0 ? d / available : null)} on top of ${d1(available)} d capacity${pending ? ` · ${d1(pending)} h awaiting approval` : ''}${h > 0 && done > available + 0.05 ? ` · burned ${d1(done - available)} d beyond regular capacity` : ''}`}>
        {h > 0 ? (bold ? <b>{v}</b> : v) : <span className="muted">—</span>}
      </td>
    );
  };
  const otPlaceholder = <td className="num muted small" title={hist?.data?.overtime?.error ?? (hist?.error ? `Could not read: ${hist.error}` : hist ? 'Overtime was not read' : 'Reading overtime…')}>{hist && !hist.data?.overtime?.error && !hist.error ? '' : hist ? 'N/A' : '…'}</td>;
  const opened = openKey ? cap.people.find((p) => keyOf(p) === openKey) ?? null : null;
  useEffect(() => {
    if (!openName) return;
    const p = cap.people.find((x) => x.name === openName);
    if (p) setOpenKey(keyOf(p));
    onOpened?.();
  }, [openName]); // eslint-disable-line react-hooks/exhaustive-deps
  const workLeft = r1(t.remaining + cap.unassigned.committed - cap.unassigned.done);
  const focus = pc(cap.focus ?? 0.8);
  return (
    <>
      <Section title="Sprint health">
        <HealthStrip h={cap.health} daysLeft={cap.daysLeft} of={cap.sprintDays} unit="Sprint" what="working days left" passed={cap.sprintDays - cap.daysLeft} />
      </Section>

      <Section title="Tickets by project — in progress vs open"><ProjectStatus rows={cap.byProject} /></Section>

      <Section title="Total capacity — remaining vs already burned" note={`focused time: ${focus} of days at work`}>
      <CapacityTiles available={t.available} done={t.done} burnedPct={t.burnedPct} capacityLeft={t.capacityLeft} remaining={workLeft} availableLeft={t.availableLeft}
        leave={`${d1(t.leave)} d`} leaveNote={`${pc(t.leavePct)} of ${d1(t.working)} working days`} who={`${t.people} ${t.people === 1 ? 'person' : 'people'} · (working − leave) × ${focus}`} />
      <div className="sr-cap-total"><Bar working={t.working} leave={t.leave} present={t.present} available={t.available} done={t.done} elapsed={midSprint ? t.elapsed : undefined} /></div>
      <div className="row wrap small muted sr-cap-legend" data-nocopy>
        <span><i className="sw s-leave" /> Leave</span><span><i className="sw s-burn" /> Already burned</span><span><i className="sw s-free" /> Capacity remaining</span><span><i className="sw s-off" /> Non-focus time ({pc(1 - (cap.focus ?? 0.8))})</span>
        {midSprint && <span><i className="sw s-now" /> Time passed</span>}
      </div>
      </Section>

      <Section title="Total leave per individual vs capacity burn">
      {cap.people.length === 0 ? <p className="muted small">No assigned in-scope sprint tickets.</p> : (
        <div className="rel-scroll">
          <table className="list sr-table">
            <thead><tr>
              <th>Person</th><th>Health</th><th title="In-scope sprint tickets per project code (hover a line for in progress / open / done)">Tickets</th><th className="num">Leave</th><th className="num" title={`Focused days: (working days − leave) × ${focus}`}>Capacity</th><th className="num" title="Overtime logged in HR's Overtime Record for dates in this sprint (1 d = 6 h); red when burned is beyond regular capacity">Overtime</th>
              <th className="num" title="Total Jira estimate on their in-scope sprint tickets (6-hour days, sub-tasks included, Epics not counted) = burned + work left; % = share of their capacity">Estimate</th>
              <th className="num">Burned</th><th className="num" title="Capacity − burned: focused days not yet used up by completed estimate">Capacity remaining</th><th className="num" title="Estimate left on open tickets">Work left</th><th className="num" title="Their focused days from today (after leave)">Days left</th><th>Leave vs burn</th>
            </tr></thead>
            <tbody>
              {cap.people.map((p: Person) => {
                const k = keyOf(p);
                const isOpen = openKey === k;
                const others = p.otherTeams ?? [];
                // on two teams: the same capacity carries both teams' estimates
                const allEst = r1(p.committed + others.reduce((a, o) => a + o.committed, 0));
                const over = allEst > p.available + 0.05;
                return (
                <Fragment key={k}>
                <tr className={'sr-person' + (isOpen ? ' open' : '') + (others.length ? ' sr-multi' : '')} onClick={() => setOpenKey(k)} title="Show the tickets they worked on">
                  <td><span className="sr-person-name">{p.name}</span> <span className="caret" aria-hidden="true">›</span>{!p.matched && <span className="muted small" title="This Jira assignee is not linked to a BambooHR person: leave unknown, weekdays counted"> · leave unknown</span>}
                    {others.length > 0 && <span className={'sr-teams-tag' + (over ? ' warn' : '')} title={`Also has tickets in ${others.map((o) => o.team).join(', ')} over these dates: ${d1(allEst)} d of estimate across ${others.length + 1} teams on ${d1(p.available)} d of capacity`}>+{others.length} team{others.length === 1 ? '' : 's'}</span>}</td>
                  <td><HealthBadge h={p.health} /></td>
                  <td><TicketsCell rows={p.byProject} /></td>
                  <td className="num" title={p.leaveDates.length ? dayList(p.leaveDates) : undefined}>{p.matched ? `${d1(p.leave)} d` : '—'}</td>
                  <td className="num">{d1(p.available)} d</td>
                  {otRead ? (() => { const o = otOf(p); return otCell(Math.max(0, o?.hours ?? 0), o?.pending ?? 0, p.available, p.done); })() : otPlaceholder}
                  <td className={'num' + (p.committed > p.available + 0.05 ? ' warn-text' : '')} title={p.committed > p.available + 0.05 ? `${d1(p.committed - p.available)} d more estimate than capacity` : undefined}>
                    {d1(p.committed)} d <span className="muted small">· {pc(p.available > 0 ? p.committed / p.available : null)}</span></td>
                  <td className="num">{d1(p.done)} d <span className="muted small">· {pc(p.burnedPct)}</span></td>
                  <td className={'num' + (p.capacityLeft < 0 ? ' warn-text' : '')}>{d1(p.capacityLeft)} d</td>
                  <td className={'num' + (p.remaining > p.availableLeft + 0.05 ? ' warn-text' : '')}>{d1(p.remaining)} d</td>
                  <td className="num">{d1(p.availableLeft)} d</td>
                  <td className="sr-cap-cell"><Bar working={p.working} leave={p.leave} present={p.present} available={p.available} done={p.done} elapsed={midSprint ? p.elapsed : undefined} /></td>
                </tr>
                {others.map((o) => (
                  <tr key={o.sprint} className="sr-other-team" title={`${p.name}'s tickets in ${o.team}'s ${o.sprint} (${o.start} – ${o.end}); not counted in this team's totals`}>
                    <td><span className="sr-other-name"><span aria-hidden="true">↳ </span>{o.team}</span> <span className="muted small">{sprintName(o.sprint)}</span></td>
                    <td />
                    <td><TicketsCell rows={o.byProject} /></td>
                    <td className="num muted">—</td>
                    <td className="num muted small" title="One capacity, shared by both teams: shown on their row above">shared</td>
                    <td className="num muted small" title="Overtime is per person: shown on their row above">shared</td>
                    <td className="num">{d1(o.committed)} d <span className="muted small">· {pc(p.available > 0 ? o.committed / p.available : null)}</span></td>
                    <td className="num">{d1(o.done)} d</td>
                    <td />
                    <td className="num">{d1(o.remaining)} d</td>
                    <td />
                    <td className={'small' + (over ? ' warn-text' : ' muted')}>All teams: {d1(allEst)} d estimate · {pc(p.available > 0 ? allEst / p.available : null)} of capacity</td>
                  </tr>
                ))}
                </Fragment>
                );
              })}
            </tbody>
            <tfoot><tr>
              <td><b>Total</b></td><td><HealthBadge h={cap.health} /></td>
              <td><TicketsCell rows={mergeCounts(cap.people.flatMap((p) => p.byProject))} bold /></td>
              <td className="num"><b>{d1(t.leave)} d</b></td><td className="num"><b>{d1(t.available)} d</b></td>{otRead ? otCell(otTotal, otPending, t.available, t.done, true) : otPlaceholder}
              <td className={'num' + (t.committed > t.available + 0.05 ? ' warn-text' : '')}><b>{d1(t.committed)} d</b> <span className="muted small">· {pc(t.loadPct)}</span></td>
              <td className="num"><b>{d1(t.done)} d</b> <span className="muted small">· {pc(t.burnedPct)}</span></td>
              <td className="num"><b>{d1(t.capacityLeft)} d</b></td><td className="num"><b>{d1(t.remaining)} d</b></td><td className="num"><b>{d1(t.availableLeft)} d</b></td><td />
            </tr></tfoot>
          </table>
        </div>
      )}
      </Section>
      <p className="small muted">
        Health: off track when the estimate left is more than the capacity left from today; at risk when the share of work done is more than 10 points behind the share of capacity passed; otherwise on track.
        {' '}Capacity = (sprint working days − approved BambooHR leave, holidays by location) × {focus} focused time — a 10-day sprint is {d1(10 * (cap.focus ?? 0.8))} d per engineer with no leave; the focus factor is the Quarter Plan's setting. Burned = original estimate done on in-scope sprint tickets (6-hour days, sub-tasks included); remaining = capacity − burned.
        {' '}Estimate = the total Jira estimate on each person's in-scope sprint tickets (burned + work left; a ticket whose remaining estimate grew past its original counts the larger figure); red when it is more than their capacity.
        {cap.unassigned.tickets > 0 && ` ${cap.unassigned.tickets} unassigned ticket${cap.unassigned.tickets === 1 ? '' : 's'} (${d1(cap.unassigned.committed)} d) count toward sprint health and work remaining, not anyone's burn or the Estimate total.`}
        {cap.unestimated > 0 && ` ${cap.unestimated} ticket${cap.unestimated === 1 ? ' has' : 's have'} no estimate.`}
        {t.matched < t.people && ` ${t.people - t.matched} assignee${t.people - t.matched === 1 ? ' is' : 's are'} not linked to BambooHR (link them on the People board).`}
        {cap.people.some((p) => (p.otherTeams ?? []).length > 0) && ' Someone with tickets in another team’s sprint over the same dates gets a “+1 team” tag and a ↳ row per other team: its tickets, estimate, burned and work left (not in this team’s totals), with their estimate across all teams against their one capacity — red when it is more.'}
        {' '}Tickets column: tickets per project code (hover a line for in progress / open / done). Click a person for their details.
      </p>
      {opened && <PersonDrawer key={openKey} p={opened} site={site} midSprint={midSprint} focus={focus} hist={hist} today={today} span={span} onClose={() => setOpenKey(null)} />}
    </>
  );
}
