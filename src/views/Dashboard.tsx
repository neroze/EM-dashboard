// Quick dashboard: the same five widgets for leave and for work-from-home —
// today, next week, this month, same-day clashes this month, and people
// ranked by days this month. Lists are grouped by leave type; each type keeps
// one colour everywhere (fixed categorical order from the full type list, so
// a filter never repaints the survivors). Fixed windows; only squad / person
// / location filters apply.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { openInBamboo } from '../bamboo-link.ts';
import { approveLeave } from '../approve.ts';
import { dayRunPairs, fmtDay, fmtDayRuns, fmtDays, fmtMonth, fmtRange, fmtShort, fmtSpan, sprintName, STATUS_LABEL } from '../format.ts';

const shortDays = (n: number) => fmtDays(n).replace(' days', 'd').replace(' day', 'd');
import { Sortable } from '../components/Sortable.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { copyTable } from '../copy.ts';
import { autoLayout, resetLayouts } from '../state/layout.ts';
import { YearSection } from './YearSummary.tsx';
import { upcomingClashes } from '../../backend/domain/dashboard.ts';
import type { UiFilters, AppStatus, DailyPoint, Dashboard, DashItem, DashPeriod, DashSection, Ranked, SameDay, SprintLeave, WfhConflict } from '../types.ts';
import { PersonTeam } from '../components/TeamColor.tsx';
import { ListModeSwitch, PeopleFlow, TeamFlow, type FlowBlock, type FlowPerson } from '../components/PeopleFlow.tsx';
import { useListMode } from '../state/listMode.ts';

const monthLong = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const wdShort = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
const fmtWeekdayShort = (d: string) => wdShort.format(new Date(d + 'T00:00:00Z'));
const SLOTS = 8; // categorical slots in index.css (--c1..--c8); past that, "other" grey
const TypeColors = createContext<(type: string) => string>(() => 'var(--c-other)');
/** open the WFH-clash popover at the click: the clashes it explains, and a heading */
type OpenClash = (list: WfhConflict[], e: React.MouseEvent, heading?: string) => void;
const ClashOpen = createContext<OpenClash>(() => {});
const useColor = () => useContext(TypeColors);
/** false on My Leaves: nobody approves their own request */
const CanApprove = createContext(true);
const n2 = (n: number) => +n.toFixed(2);

export function DashboardView({ data, typeOrder, filters, version }: {
  data: Dashboard | null;
  filters: UiFilters;
  version: number;
  typeOrder: string[];
}) {
  return (
    <DashFrame data={data} typeOrder={typeOrder}>
      {(data, color) => (
        <Sortable id="dash.sections" label="section" className="dash-sections" items={[
          { key: 'leave', node: <Section title="Leave" kind="leave" s={data.leave} d={data} /> },
          { key: 'sprint', node: <SprintSection sprints={data.sprints} /> },
          { key: 'wfh', node: <Section title="Work from home" kind="wfh" s={data.wfh} d={data} note={wfhNote(data)} /> },
          { key: 'year', node: <YearSection filters={filters} version={version} color={color} /> },
        ]} />
      )}
    </DashFrame>
  );
}

export const wfhNote = (d: Dashboard) =>
  d.wfhTypes.length ? d.wfhTypes.join(', ') : 'No work-from-home type found — book WFH in BambooHR as a time-off type named like “Work From Home” or “WFH”.';

/** what every dashboard-style board shares: one colour per leave type, the
 *  WFH-clash popover + alert, and the Auto layout / Reset layout bar */
export function DashFrame({ data, typeOrder, children, approve = true }: {
  data: Dashboard | null;
  typeOrder: string[];
  /** show ✓ Approve on drafts (off for your own leave) */
  approve?: boolean;
  children: (data: Dashboard, color: (type: string) => string) => React.ReactNode;
}) {
  const [clashPop, setClashPop] = useState<{ list: WfhConflict[]; heading?: string; x: number; y: number } | null>(null);
  const color = useMemo(() => {
    const order = [...new Set([...typeOrder, ...(data?.types ?? [])])];
    const idx = new Map(order.map((t, i) => [t, i]));
    return (t: string) => { const i = idx.get(t) ?? SLOTS; return i < SLOTS ? `var(--c${i + 1})` : 'var(--c-other)'; };
  }, [typeOrder, data?.types]);

  if (!data) return <div className="empty">Loading…</div>;
  const openClash: OpenClash = (list, e, heading) => setClashPop({ list, heading, x: e.clientX, y: e.clientY });
  return (
    <CanApprove.Provider value={approve}>
    <ClashOpen.Provider value={openClash}>
    {clashPop && <ClashPopover {...clashPop} today={data.today} onClose={() => setClashPop(null)} />}
    <TypeColors.Provider value={color}>
      <div className="dash-wrap">
        <div className="dash-bar">
          <button type="button" className="auto-layout" onClick={autoLayout}
            title="Arrange every widget for this window: time order (today → week → month → …), charts wide, rows filled edge to edge">
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="1.5" y="1.5" width="6" height="5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" /><rect x="9" y="1.5" width="5.5" height="8" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" /><rect x="1.5" y="8.5" width="6" height="6" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" /><rect x="9" y="11.5" width="5.5" height="3" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
            Auto layout
          </button>
          <button type="button" className="link small" onClick={resetLayouts} title="Put every section and widget back in its default order">Reset layout</button>
        </div>
        {upcomingClashes(data.wfhConflicts, data.today).length > 0 && <WfhConflictAlert list={upcomingClashes(data.wfhConflicts, data.today)} today={data.today} />}
        {children(data, color)}
      </div>
    </TypeColors.Provider>
    </ClashOpen.Provider>
    </CanApprove.Provider>
  );
}

function Section({ title, kind, s, d, note }: { title: string; kind: 'leave' | 'wfh'; s: DashSection; d: Dashboard; note?: string }) {
  const month = fmtMonth(d.month.from);
  const k = kind === 'leave' ? 'Leave' : 'WFH';
  const clash = clashLookup(d, kind);
  return (
    <section className={'dash-sec ' + kind}>
      <div className="dash-sec-head">
        <span className="dash-chip">{kind === 'leave' ? '☀︎' : '⌂'}</span>
        <h2>{title} <span className="h2-sep">·</span> <span className="month-cur h2-month">{monthLong.format(new Date(d.month.from + 'T00:00:00Z'))}</span></h2>
        {note && <span className="muted small">{note}</span>}
      </div>
      <Sortable grid units maxCols={4} minCol={280} id={'dash.' + kind} className="dash-grid" items={[
        { key: 'today', node: <PeriodWidget title={`${k} today`} range={fmtDay(d.today)} p={s.today} statuses={['planned', 'draft', 'denied']} clash={clash} /> },
        { key: 'week', node: <WeekWidget title={`${k} this week`} p={s.week} today={d.today} clash={clash} /> },
        { key: 'nextWeek', node: <PeriodWidget title={`${k} next week`} range={fmtRange(d.nextWeek.from, d.nextWeek.to)} p={s.nextWeek} statuses={['planned', 'draft']} clash={clash} /> },
        { key: 'month', node: <PeriodWidget title={`${k} this month`} range={month} p={s.month} statuses={['planned', 'draft']} clash={clash} /> },
        { key: 'sameDay', node: <SameDayWidget title={`${k} on the same day`} range={month} days={s.sameDay} daily={s.daily} today={d.today} /> },
        { key: 'ranking', node: <RankWidget title={`${k} by person`} range={month} rows={s.ranking} /> },
      ]} />
    </section>
  );
}

function Widget({ title, range, count, unit, children, extra, className, badge, tools }: {
  title: string; range: string; count: number; unit: string; children: React.ReactNode; extra?: React.ReactNode;
  className?: string; badge?: React.ReactNode;
  /** controls above the list, e.g. the Compact / List switch */
  tools?: React.ReactNode;
}) {
  return (
    <div className={'widget' + (className ? ' ' + className : '')} data-copy>
      <div className="w-head">
        <span className="w-title">{title}{badge}</span>
        <span className="w-range">{range}</span>
        <CopyButton />
      </div>
      <div className="w-count">{count}<small> {unit}</small></div>
      {extra}
      {tools && <div className="w-tools">{tools}</div>}
      <div className="w-list">{children}</div>
    </div>
  );
}

// ---- charts ------------------------------------------------------------------

/** one whole split by type: a thin segmented bar + a legend that carries the numbers */
function TypeSplit({ parts, unit }: { parts: [string, number][]; unit: (n: number) => string }) {
  const color = useColor();
  const total = parts.reduce((a, [, v]) => a + v, 0);
  if (!total) return null;
  return (
    <div className="split">
      <div className="split-bar" role="img" aria-label={parts.map(([t, v]) => `${t} ${unit(v)}`).join(', ')}>
        {parts.map(([t, v]) => (
          <span key={t} className="split-seg" style={{ flexGrow: v, background: color(t) }} title={`${t}: ${unit(v)} (${Math.round((v / total) * 100)}%)`} />
        ))}
      </div>
      <div className="legend-row">
        {parts.map(([t, v]) => (
          <span key={t} className="lg"><i style={{ background: color(t) }} />{t} <b>{n2(v)}</b></span>
        ))}
      </div>
    </div>
  );
}

/** working days of the month, people away per day; clash days (2+) in the accent */
function DailyColumns({ daily, today }: { daily: DailyPoint[]; today: string }) {
  const max = Math.max(2, ...daily.map((d) => d.people));
  return (
    <div className="cols-wrap" data-copy-table={copyTable([['Day', 'People away'], ...daily.map((d) => [d.day, d.people])])}>
      <div className="cols" role="img" aria-label="People away per working day">
        <span className="cols-ref" style={{ bottom: `${(2 / max) * 100}%` }} title="2 people" />
        {daily.map((d) => (
          <span key={d.day} className={'col-hit' + (d.day === today ? ' today' : '')}
            title={`${fmtDay(d.day)} · ${d.people} ${d.people === 1 ? 'person' : 'people'} away` +
              (d.people ? '\n' + Object.entries(d.byType).map(([t, v]) => `${t}: ${fmtDays(v)}`).join('\n') : '')}>
            <span className={'col' + (d.people >= 2 ? ' clash' : '')} style={{ height: d.people ? `${(d.people / max) * 100}%` : 0 }} />
          </span>
        ))}
      </div>
      <div className="cols-axis small muted">
        <span>{daily[0] ? fmtShort(daily[0].day) : ''}</span>
        <span>max {max}</span>
        <span>{daily.length ? fmtShort(daily[daily.length - 1].day) : ''}</span>
      </div>
    </div>
  );
}

// ---- widgets -----------------------------------------------------------------

function groupByType(items: DashItem[]) {
  const g = new Map<string, DashItem[]>();
  for (const i of items) { const l = g.get(i.typeName); if (l) l.push(i); else g.set(i.typeName, [i]); }
  return [...g].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

export function PeriodWidget({ title, range, p, statuses, clash }: { title: string; range: string; p: DashPeriod; statuses: AppStatus[]; clash: ClashFn }) {
  const color = useColor();
  const canApprove = useContext(CanApprove);
  const openClash = useContext(ClashOpen);
  const [only, setOnly] = useState<AppStatus | null>(null);
  const [mode, setMode] = useListMode('period:' + title);
  const items = only ? p.items.filter((i) => i.status === only) : p.items;
  const groups = groupByType(items); // type split bar
  return (
    <Widget title={title} range={range} count={p.items.length} unit={p.items.length === 1 ? 'request' : 'requests'}
      badge={<ClashBadge clashes={p.items.map((i) => clash(i, p.from, p.to))} title={title} />}
      tools={items.length ? <ListModeSwitch mode={mode} onChange={setMode} /> : undefined}
      extra={(
        <>
          <div className="w-pills">
            {statuses.map((st) => (
              <button type="button" key={st} className={'pill ' + st + (only === st ? ' on' : '')}
                title={`Show ${STATUS_LABEL[st]} only`} onClick={() => setOnly(only === st ? null : st)}>
                <span className={'dot ' + st} />{st === 'planned' ? 'Approved' : st === 'denied' ? 'Declined' : STATUS_LABEL[st]} <b>{p.counts[st]}</b>
              </button>
            ))}
            <span className="muted small">{p.people} {p.people === 1 ? 'person' : 'people'}</span>
          </div>
          <TypeSplit parts={groups.map(([t, l]) => [t, l.length])} unit={(n) => `${n} request${n === 1 ? '' : 's'}`} />
        </>
      )}>
      <TeamFlow counts rows={mode === 'rows'} people={items.map((i) => ({
        key: i.id, name: i.person, team: i.team, status: i.status, suffix: `${shortDays(i.days)} · ${fmtSpan(i.startDate, i.endDate)}`, value: shortDays(i.days),
        ...clashProps(clash(i, p.from, p.to), openClash),
        title: `${i.person} · ${i.team}\n${i.typeName} · ${fmtRange(i.startDate, i.endDate)} · ${fmtDays(i.days)}\n${STATUS_LABEL[i.status]}`,
        detail: <><span className="sd-type"><i className="type-sq" style={{ '--tc': color(i.typeName) } as React.CSSProperties} />{i.typeName}</span>
          <span className="sd-when">{fmtShort(i.startDate)}{i.endDate !== i.startDate ? `–${fmtShort(i.endDate)}` : ''}</span></>,
        actions: <>
          {i.status === 'draft' && canApprove && <button type="button" className="approve icon" title="Approve in BambooHR" aria-label={`Approve ${i.person}’s leave`} onClick={() => approveLeave(i)}>✓</button>}
          {i.url && <button type="button" className="link small" title="Open in BambooHR" onClick={() => openInBamboo(i.url!)}>↗</button>}
        </>,
      }))} />
      {!items.length && <div className="w-empty">Nobody.</div>}
    </Widget>
  );
}

function SameDayWidget({ title, range, days, daily, today }: { title: string; range: string; days: SameDay[]; daily: DailyPoint[]; today: string }) {
  const people = new Set(days.flatMap((d) => d.people.map((p) => p.employeeId))).size;
  const [mode, setMode] = useListMode('sameday:' + title);
  // upcoming days first (today onwards), then the rest of the month
  const sorted = [...days.filter((d) => d.day >= today), ...days.filter((d) => d.day < today)];
  const blocks: FlowBlock[] = sorted.map((d) => ({
    key: d.day, label: fmtShort(d.day), sub: `${fmtWeekdayShort(d.day)} · ${d.people.length}`,
    current: d.day === today, past: d.day < today,
    people: d.people.map((p) => ({
      key: p.employeeId, name: p.person, team: p.team, status: p.status, suffix: p.fraction < 1 ? '½' : undefined,
      title: `${p.person} · ${p.team} · ${STATUS_LABEL[p.status]}${p.fraction < 1 ? ' · half day' : ''}`,
    })),
  }));
  return (
    <Widget title={title} range={range} count={days.length} unit={days.length === 1 ? 'day' : 'days'}
      tools={days.length ? <ListModeSwitch mode={mode} onChange={setMode} /> : undefined}
      extra={(
        <>
          <div className="w-pills"><span className="muted small">days with 2+ people away · {people} {people === 1 ? 'person' : 'people'} involved</span></div>
          <DailyColumns daily={daily} today={today} />
        </>
      )}>
      <PeopleFlow blocks={blocks} rows={mode === 'rows'} empty={<div className="w-empty">No days with two or more people away.</div>} />

    </Widget>
  );
}

const PIE_SLICES = 7; // top people get a slot each; the rest fold into "Others"

/** share of the month's days by person: a pie, slices separated by a surface gap */
function Pie({ slices, size = 132 }: { slices: { key: string; label: string; value: number; color: string; team?: string }[]; size?: number }) {
  const total = slices.reduce((a, x) => a + x.value, 0);
  if (!total) return null;
  const r = size / 2, c = r;
  const arcs = slices.reduce<{ a0: number; a1: number }[]>((acc, x) => {
    const a0 = acc.length ? acc[acc.length - 1].a1 : -Math.PI / 2;
    return [...acc, { a0, a1: a0 + (x.value / total) * Math.PI * 2 }];
  }, []);
  return (
    <svg className="pie" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img"
      aria-label={slices.map((x) => `${x.label} ${x.value}`).join(', ')}>
      {slices.length === 1
        ? <circle cx={c} cy={c} r={r - 1} fill={slices[0].color}><title>{slices[0].label}: {fmtDays(slices[0].value)} (100%)</title></circle>
        : slices.map((x, i) => {
          const { a0, a1 } = arcs[i];
          const large = a1 - a0 > Math.PI ? 1 : 0;
          const d = `M${c},${c} L${c + r * Math.cos(a0)},${c + r * Math.sin(a0)} A${r},${r} 0 ${large} 1 ${c + r * Math.cos(a1)},${c + r * Math.sin(a1)} Z`;
          return (
            <path key={x.key} d={d} fill={x.color} className="pie-slice">
              <title>{x.label}{x.team ? ` · ${x.team}` : ''}: {fmtDays(x.value)} ({Math.round((x.value / total) * 100)}%)</title>
            </path>
          );
        })}
    </svg>
  );
}

function RankWidget({ title, range, rows }: { title: string; range: string; rows: Ranked[] }) {
  const total = rows.reduce((a, r) => a + r.days, 0);
  const top = rows.slice(0, PIE_SLICES);
  const rest = rows.slice(PIE_SLICES);
  const restDays = rest.reduce((a, r) => a + r.days, 0);
  const swatch = (i: number) => (i < PIE_SLICES ? `var(--c${i + 1})` : 'var(--c-other)');
  const color = useColor();
  const [mode, setMode] = useListMode('rank:' + title, 'rows');
  const maxDays = rows[0]?.days ?? 0;
  const rankOf = new Map(rows.map((r, i) => [r.employeeId, i]));
  const slices = [
    ...top.map((r, i) => ({ key: r.employeeId, label: r.person, team: r.team, value: r.days, color: swatch(i) })),
    ...(restDays ? [{ key: 'other', label: `Others (${rest.length})`, team: '', value: n2(restDays), color: 'var(--c-other)' }] : []),
  ];
  return (
    <Widget title={title} range={range} count={rows.length} unit={rows.length === 1 ? 'person' : 'people'}
      tools={rows.length ? <ListModeSwitch mode={mode} onChange={setMode} rowsLabel="Ranked" /> : undefined}
      extra={rows.length ? (
        <div className="pie-row">
          <Pie slices={slices} />
          <div className="pie-key">
            {slices.map((x) => (
              <span key={x.key} className="lg"><i style={{ background: x.color }} />{x.team ? <PersonTeam person={x.label} team={x.team} inline /> : <span className="pie-key-n">{x.label}</span>}
                <b>{Math.round((x.value / total) * 100)}%</b></span>
            ))}
            <span className="muted small">{fmtDays(n2(total))} in total</span>
          </div>
        </div>
      ) : undefined}>
      <TeamFlow counts rows={mode === 'rows'} people={rows.map((r) => {
        const i = rankOf.get(r.employeeId)!;
        return {
          meter: maxDays ? r.days / maxDays : 0, meterColor: swatch(i),
          value: <>{n2(r.days)} d<span className="muted"> · {r.requests} req</span></>,
          key: r.employeeId, name: r.person, team: r.team, status: r.draft && r.draft >= r.days ? 'draft' : r.draft ? 'mixed' : 'planned',
          suffix: `${n2(r.days)}d` + (r.dates?.length ? ` · ${fmtDayRuns(r.dates)}` : ''),
          lead: <><span className="sd-lead">{i + 1}</span><i className="sw-sq" style={{ background: swatch(i) }} /></>,
          detail: <>{Object.keys(r.byType).map((t) => <span key={t} className="sd-type"><i className="type-sq" style={{ '--tc': color(t) } as React.CSSProperties} />{t}</span>)}
            {r.dates?.length ? <span className="sd-when">{fmtDayRuns(r.dates)}</span> : null}
            {mode !== 'rows' && <span>{r.requests} {r.requests === 1 ? 'request' : 'requests'}</span>}</>,
          title: `${r.person} · ${r.team}\n` + (r.dates?.length ? fmtDayRuns(r.dates) + '\n' : '') + Object.entries(r.byType).map(([t, v]) => `${t}: ${fmtDays(v)}`).join('\n') + (r.draft ? `\n(${fmtDays(r.draft)} still draft)` : ''),
        };
      })} meta={(_t, list) => <span className="muted small">· {fmtDays(n2(list.reduce((a, p) => a + (rows.find((r) => r.employeeId === p.key)?.days ?? 0), 0)))}</span>} />
      {!rows.length && <div className="w-empty">Nobody this month.</div>}
    </Widget>
  );
}

// ---- sprints -------------------------------------------------------------------

const ROLE_LABEL: Record<SprintLeave['role'], string> = { previous: 'Previous', current: 'Current', next: 'Next', upcoming: 'Upcoming' };
const RoleBadge = ({ role }: { role: SprintLeave['role'] }) => <span className={'role-badge ' + role}>{ROLE_LABEL[role]}</span>;

function SprintSection({ sprints }: { sprints: SprintLeave[] }) {
  return (
    <section className="dash-sec sprint">
      <div className="dash-sec-head">
        <span className="dash-chip">⟲</span>
        <h2>Leave by sprint</h2>
        <span className="muted small">Approved + draft leave (work from home excluded), counted in working days inside each sprint</span>
      </div>
      {!sprints.length
        ? <div className="widget"><div className="w-empty">No sprints configured — add them to sprints.json (Sprint Mapping) to see leave per sprint.</div></div>
        : (
          <Sortable grid units maxCols={4} minCol={280} id="dash.sprint" className="dash-grid" items={[
            { key: 'overview', node: <SprintOverview sprints={sprints} /> },
            // keyed by role, so the order survives the sprint rolling over
            ...sprints.map((sp) => ({ key: sp.role, node: <SprintWidget sp={sp} /> })),
          ]} />
        )}
    </section>
  );
}

/** one row per sprint: total days, bar split by type on a shared scale */
function SprintOverview({ sprints }: { sprints: SprintLeave[] }) {
  const color = useColor();
  const [mode, setMode] = useListMode('sprint-overview');
  const max = Math.max(...sprints.map((s) => s.days), 0);
  const types = [...new Set(sprints.flatMap((s) => Object.keys(s.byType)))].sort();
  const total = sprints.reduce((a, s) => a + s.days, 0);
  return (
    <Widget title="Leave per sprint" range={`${sprints.length} sprints`} count={n2(total)} unit="days"
      tools={sprints.some((s) => s.people.length) ? <ListModeSwitch mode={mode} onChange={setMode} /> : undefined}
      className="sprint-overview"
      extra={types.length > 1 ? (
        <div className="legend-row">{types.map((t) => <span key={t} className="lg"><i style={{ background: color(t) }} />{t}</span>)}</div>
      ) : undefined}>
      {sprints.map((sp) => (
        <div key={sp.name} className={'sp-row ' + sp.role}>
          <div className="sp-row-h">
            <span className="w-name" title={sp.name}><b>{sprintName(sp.name)}</b> <RoleBadge role={sp.role} /></span>
            <span className="nowrap small"><b>{n2(sp.days)}</b> d · {sp.people.length} {sp.people.length === 1 ? 'person' : 'people'}</span>
          </div>
          <div className="sp-bar" title={Object.entries(sp.byType).map(([t, v]) => `${t}: ${fmtDays(v)}`).join('\n') || 'No leave'}>
            {Object.entries(sp.byType).sort((a, b) => b[1] - a[1]).map(([t, v]) => (
              <span key={t} style={{ width: `${max ? (v / max) * 100 : 0}%`, background: color(t) }} />
            ))}
          </div>
          <div className="muted small">{fmtRange(sp.startDate, sp.endDate)}{sp.draft ? ` · ${n2(sp.draft)} d draft` : ''}</div>
          {sp.people.length > 0 ? (
            <SprintPeople people={sp.people} rows={mode === 'rows'} />
          ) : <div className="muted small">Nobody on leave.</div>}
        </div>
      ))}
    </Widget>
  );
}

/** a sprint's people, a line per team: team pill, then their chips */
function SprintPeople({ people, rows }: { people: SprintLeave['people']; rows?: boolean }) {
  const color = useColor();
  return <TeamFlow rows={rows} people={people.map((p) => sprintPerson(p, color))} />;
}

/** one sprint person for the team list: dot = approved / draft, type + dates below */
function sprintPerson(p: SprintLeave['people'][number], color: (t: string) => string): FlowPerson {
  return {
    key: p.employeeId, name: p.person, team: p.team, status: p.draft && !p.planned ? 'draft' : p.draft ? 'mixed' : 'planned',
    suffix: `${n2(p.days)}d · ${fmtDayRuns(p.dates ?? [p.first, p.last])}`, value: `${n2(p.days)}d`,
    detail: <>{p.types.map((t) => <span key={t} className="sd-type"><i className="type-sq" style={{ '--tc': color(t) } as React.CSSProperties} />{t}</span>)}
      <span className="sd-when">{fmtDayRuns(p.dates ?? [p.first, p.last])}</span></>,
    title: `${p.person} · ${p.team}\n${p.types.join(', ')}\n${fmtDayRuns(p.dates ?? [p.first, p.last])} · ${fmtDays(p.days)}` + (p.draft ? `\n${fmtDays(p.draft)} still draft` : ''),
    actions: p.requests[0]?.url ? <button type="button" className="link small" title="Open in BambooHR" onClick={() => openInBamboo(p.requests[0].url!)}>↗</button> : undefined,
  };
}

/** people on leave in one sprint */
function SprintWidget({ sp }: { sp: SprintLeave }) {
  const hl = sp.role === 'current' || sp.role === 'next';
  const color = useColor();
  const [mode, setMode] = useListMode('sprint-widget');
  return (
    <Widget title={sprintName(sp.name)} badge={<RoleBadge role={sp.role} />} range={fmtRange(sp.startDate, sp.endDate)}
      tools={sp.people.length ? <ListModeSwitch mode={mode} onChange={setMode} /> : undefined}
      count={sp.people.length} unit={sp.people.length === 1 ? 'person on leave' : 'people on leave'}
      className={'sprint-w ' + sp.role + (hl ? ' hl' : '')}
      extra={(
        <>
          <div className="w-pills">
            <span className="pill"><b>{n2(sp.days)}</b> days</span>
            <span className="pill"><span className="dot planned" />Approved <b>{n2(sp.planned)}</b></span>
            <span className="pill"><span className="dot draft" />Draft <b>{n2(sp.draft)}</b></span>
          </div>
          <TypeSplit parts={Object.entries(sp.byType).sort((a, b) => b[1] - a[1])} unit={fmtDays} />
        </>
      )}>
      <TeamFlow counts rows={mode === 'rows'} people={sp.people.map((p) => sprintPerson(p, color))} />
      {!sp.people.length && <div className="w-empty">Nobody on leave this sprint.</div>}
    </Widget>
  );
}

/** the clash days as ranges: consecutive weekdays join ("Mon 23 – Wed 25"), comma-separated */
function dayRuns(days: string[]): string {
  return dayRunPairs(days).map(([a, b]) => fmtRange(a, b)).join(', ');
}

/** leave applied for on days whose WFH is already approved: the WFH needs
 *  cancelling (or the leave questioning) in BambooHR. Dates only, never the type. */
function WfhConflictAlert({ list, today }: { list: WfhConflict[]; today: string }) {
  const [open, setOpen] = useState(list.length <= 3);
  const people = new Set(list.map((c) => c.employeeId)).size;
  const pending = list.filter((c) => c.leaveStatus === 'draft').length;
  return (
    <div className="wfh-clash" role="alert" data-copy>
      <div className="wfh-clash-head">
        <span className="wfh-clash-icon" aria-hidden="true">⚠</span>
        <span><b>{people === 1 ? '1 person has' : `${people} people have`} leave on days their WFH is already approved</b>
          <span className="muted small"> · next 6 weeks{pending ? ` · ${pending} awaiting approval` : ''} — cancel the WFH or check the leave in BambooHR</span></span>
        <CopyButton />
        {list.length > 3 && <button type="button" className="link small" data-nocopy onClick={() => setOpen(!open)}>{open ? 'Hide' : `Show ${list.length}`}</button>}
      </div>
      {open && (
        <ul className="wfh-clash-list">
          {list.map((c) => (
            <li key={c.leaveId} data-copy-line>
              <PersonTeam person={c.person} team={c.team} inline />
              <span className="wfh-clash-days">{dayRuns(c.days)}{c.days[0] === today && <span className="tag">today</span>}</span>
              <span className={'band ' + (c.leaveStatus === 'draft' ? 'amber' : 'red')}>{c.leaveStatus === 'draft' ? 'leave pending' : 'leave approved'} · WFH approved</span>
              <span className="wfh-clash-acts" data-nocopy>
                {c.url && <button type="button" className="link small" onClick={() => void openInBamboo(c.url!)}>Leave ↗</button>}
                {c.wfhUrl && <button type="button" className="link small" onClick={() => void openInBamboo(c.wfhUrl!)}>WFH ↗</button>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** an item's clash inside a widget's window: the short hover text, and the
 *  clashes (days trimmed to the window) the popover explains */
export interface Clash { text: string; list: WfhConflict[] }
export type ClashFn = (i: DashItem, from: string, to: string) => Clash | undefined;

/** leave items: "WFH already approved on …"; WFH items: "leave … on …".
 *  Only the clash days inside the widget's own window count. */
export function clashLookup(d: Dashboard, kind: 'leave' | 'wfh'): ClashFn {
  const by = new Map<string, WfhConflict[]>();
  for (const c of d.wfhConflicts ?? []) {
    const k = kind === 'leave' ? c.leaveId : c.wfhId;
    by.set(k, [...(by.get(k) ?? []), c]);
  }
  return (i, from, to) => {
    const list = (by.get(i.id) ?? []).map((c) => ({ ...c, days: c.days.filter((x) => x >= from && x <= to) })).filter((c) => c.days.length);
    if (!list.length) return undefined;
    const days = [...new Set(list.flatMap((c) => c.days))].sort();
    const pending = list.some((c) => c.leaveStatus === 'draft');
    return {
      list,
      text: kind === 'leave'
        ? `WFH already approved on ${dayRuns(days)}`
        : `${pending ? 'Leave pending' : 'Leave approved'} on ${dayRuns(days)} — cancel this WFH?`,
    };
  };
}

/** a FlowPerson's alert fields from a clash */
const clashProps = (c: Clash | undefined, open: OpenClash) =>
  (c ? { alert: c.text, onAlert: (e: React.MouseEvent) => open(c.list, e) } : {});

/** the widget header's "⚠ N": opens every clash in the widget */
function ClashBadge({ clashes, title }: { clashes: (Clash | undefined)[]; title: string }) {
  const open = useContext(ClashOpen);
  const hits = clashes.filter((c): c is Clash => !!c);
  if (!hits.length) return null;
  const list = [...new Map(hits.flatMap((c) => c.list).map((c) => [c.leaveId, c])).values()];
  return (
    <button type="button" className="w-clash" title={`${hits.length} ${hits.length === 1 ? 'request clashes' : 'requests clash'} with approved WFH / leave on the same day — click for details`}
      onClick={(e) => open(list, e, `${title}: ${list.length} ${list.length === 1 ? 'clash' : 'clashes'}`)}>⚠ {hits.length}</button>
  );
}

/** what the clash means and what to do, per leave status */
function clashAdvice(c: WfhConflict): string {
  return c.leaveStatus === 'draft'
    ? 'The leave is still pending, but WFH is already approved for the same day. Before approving the leave, cancel the WFH in BambooHR (or check with them which one stands).'
    : 'Leave and WFH are both approved for the same day, so the day is double-booked. Cancel the WFH in BambooHR so the day counts as leave only.';
}

/** the specifics behind a ⚠: per clash, the person, the clash days, both
 *  requests (dates + status, never the leave type) and what to do */
function ClashPopover({ list, heading, x, y, today, onClose }: { list: WfhConflict[]; heading?: string; x: number; y: number; today: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) closeRef.current(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current(); };
    const t = setTimeout(() => document.addEventListener('mousedown', close)); // not the click that opened it
    document.addEventListener('keydown', esc);
    return () => { clearTimeout(t); document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, []);
  const W = 360;
  const left = Math.max(8, Math.min(x + 8, window.innerWidth - W - 8));
  const top = Math.max(8, Math.min(y + 8, window.innerHeight - Math.min(120 + list.length * 190, window.innerHeight * 0.8) - 8));
  const when = (days: string[]) => `${dayRuns(days)}${days.includes(today) ? ' (today)' : days[0] < today ? (days[days.length - 1] < today ? ' (passed)' : ' (started)') : ''}`;
  return (
    <div className="popover clash-pop" ref={ref} style={{ left, top, width: W }} role="dialog" aria-label="WFH and leave on the same day" data-copy>
      <div className="clash-pop-head">
        <span className="wfh-clash-icon" aria-hidden="true">⚠</span>
        <span className="pop-title">{heading ?? (list.length === 1 ? 'Leave on an approved WFH day' : `${list.length} leave requests on approved WFH days`)}</span>
        <CopyButton />
        <button type="button" className="link small" data-nocopy onClick={onClose} aria-label="Close">✕</button>
      </div>
      <div className="clash-pop-list">
        {list.map((c) => (
          <div key={c.leaveId} className="clash-pop-item">
            <div className="clash-pop-who"><PersonTeam person={c.person} team={c.team} inline /></div>
            <div className="pop-grid">
              <span>Clash on</span><span><b>{when(c.days)}</b> · {c.days.length} {c.days.length === 1 ? 'day' : 'days'}</span>
              <span>Leave</span><span>{fmtRange(c.leaveFrom, c.leaveTo)} · <span className={'band ' + (c.leaveStatus === 'draft' ? 'amber' : 'red')}>{c.leaveStatus === 'draft' ? 'pending approval' : 'approved'}</span></span>
              <span>WFH</span><span>{fmtRange(c.wfhFrom, c.wfhTo)} · <span className="band green">approved</span></span>
            </div>
            <p className="clash-pop-advice">{clashAdvice(c)}</p>
            <div className="row" data-nocopy>
              {c.wfhUrl && <button type="button" className="primary" onClick={() => void openInBamboo(c.wfhUrl!)}>Open WFH ↗</button>}
              {c.url && <button type="button" onClick={() => void openInBamboo(c.url!)}>Open leave ↗</button>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** this week (Mon–Sun), split at today: already passed vs today and coming */
export function WeekWidget({ title, p, today, clash }: { title: string; p: DashPeriod; today: string; clash: ClashFn }) {
  const color = useColor();
  const canApprove = useContext(CanApprove);
  const openClash = useContext(ClashOpen);
  const [mode, setMode] = useListMode('week:' + title);
  const live = p.items.filter((i) => i.status !== 'denied');
  const person = (i: DashItem): FlowPerson => ({
    key: i.id, name: i.person, team: i.team, status: i.status,
    suffix: `${shortDays(i.days)} · ${fmtSpan(i.startDate, i.endDate)}`, value: shortDays(i.days),
    ...clashProps(clash(i, p.from, p.to), openClash),
    title: `${i.person} · ${i.team}\n${i.typeName} · ${fmtRange(i.startDate, i.endDate)} · ${fmtDays(i.days)} this week\n${STATUS_LABEL[i.status]}`,
    detail: <><span className="sd-type"><i className="type-sq" style={{ '--tc': color(i.typeName) } as React.CSSProperties} />{i.typeName}</span>
      <span className="sd-when">{fmtShort(i.startDate)}{i.endDate !== i.startDate ? `–${fmtShort(i.endDate)}` : ''}{i.startDate < today && i.endDate >= today ? ' · ongoing' : ''}</span></>,
    actions: <>
      {i.status === 'draft' && canApprove && <button type="button" className="approve icon" title="Approve in BambooHR" aria-label={`Approve ${i.person}’s leave`} onClick={() => approveLeave(i)}>✓</button>}
      {i.url && <button type="button" className="link small" title="Open in BambooHR" onClick={() => openInBamboo(i.url!)}>↗</button>}
    </>,
  });
  const passed = live.filter((i) => i.endDate < today).sort((a, b) => b.endDate.localeCompare(a.endDate) || a.person.localeCompare(b.person));
  const coming = live.filter((i) => i.endDate >= today).sort((a, b) => a.startDate.localeCompare(b.startDate) || a.person.localeCompare(b.person));
  const n = (l: DashItem[]) => new Set(l.map((i) => i.employeeId)).size;
  const plural = (k: number) => `${k} ${k === 1 ? 'person' : 'people'}`;
  const blocks: FlowBlock[] = [
    { key: 'coming', label: 'Coming', sub: plural(n(coming)), current: true, people: coming.map(person) },
    { key: 'passed', label: 'Already passed', sub: plural(n(passed)), past: true, people: passed.map(person) },
  ].filter((b) => b.people.length);
  return (
    <Widget title={title} range={fmtRange(p.from, p.to)} count={live.length} unit={live.length === 1 ? 'request' : 'requests'}
      badge={<ClashBadge clashes={live.map((i) => clash(i, p.from, p.to))} title={title} />}
      tools={live.length ? <ListModeSwitch mode={mode} onChange={setMode} /> : undefined}
      extra={<div className="w-pills"><span className="muted small">{n(coming)} coming · {n(passed)} already back · {p.people} {p.people === 1 ? 'person' : 'people'} this week</span></div>}>
      <PeopleFlow blocks={blocks} rows={mode === 'rows'} detailed={mode === 'rows'} empty={<div className="w-empty">Nobody this week.</div>} />
    </Widget>
  );
}
