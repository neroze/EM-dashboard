// A person's sprint as a two-week calendar (the individual report's sprint tab, and the team report's
// person panel): each of the person's tickets on its
// Jira due date, with their leave days, weekends, today and overtime marked. Tickets due outside the
// sprint, or with no due date, sit in lanes beside it so nothing in the sprint is hidden.
// Weeks start on the sprint's first day (sprints run Friday → Thursday), so two rows = the sprint.
import type { PersonSprintDetail } from '../api.ts';
import type { OtLine } from '../../backend/domain/overtime.ts';
import { Key, Section } from './SprintCapacity.tsx';

type Load = NonNullable<PersonSprintDetail['load']>;
type Item = Load['items'][number];

const DAY = 864e5;
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const dow = (d: string) => new Date(d + 'T00:00:00Z').getUTCDay();
const fmt = (d: string, o: Intl.DateTimeFormatOptions) => new Date(d + 'T00:00:00Z').toLocaleDateString(undefined, { ...o, timeZone: 'UTC' });
const d1 = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const CAT = { done: 'Done', inprogress: 'In progress', todo: 'Open' } as const;

function Chip({ t, site, today, tag }: { t: Item; site: string | null; today: string; tag?: string }) {
  const late = t.cat !== 'done' && !!t.due && t.due < today;
  const tip = `${t.key} · ${t.summary}\n${t.type} · ${t.status}${t.due ? ` · due ${t.due}` : ' · no due date'}${late ? ' (overdue)' : ''}\nEstimate left ${d1(t.remaining)} d of ${d1(t.committed)} d${t.teamSprint ? `\n${t.teamSprint}` : ''}`;
  return (
    <div className={`scal-chip c-${t.cat}${late ? ' late' : ''}`} title={tip}>
      <span className="scal-chip-k"><Key k={t.key} site={site} />{tag && <span className="scal-tag">{tag}</span>}</span>
      <span className="scal-chip-s">{t.summary}</span>
    </div>
  );
}

function Lane({ title, note, items, site, today, tag, warn }: { title: string; note: string; items: Item[]; site: string | null; today: string; tag?: (t: Item) => string | undefined; warn?: boolean }) {
  if (!items.length) return null;
  return (
    <div className={'scal-lane' + (warn ? ' warn' : '')}>
      <div className="scal-lane-h"><b>{title}</b> <span className="muted small">{items.length} · {note}</span></div>
      <div className="scal-lane-b">{items.map((t) => <Chip key={t.key} t={t} site={site} today={today} tag={tag?.(t)} />)}</div>
    </div>
  );
}

export function SprintCalendar({ name, sprint: s, load, today, ot: otLines, site }: {
  name: string; sprint: { start: string; end: string } | null; load: Load | null; today: string;
  /** their overtime entries (HR's Overtime Record), drawn as hours on each day; absent: not read */
  ot?: OtLine[] | null; site: string | null;
}) {
  if (!s || !load) return null;
  const items = load.items.filter((t) => !t.container);
  // two weeks from the sprint's first day; a longer sprint gets more rows
  const span = Math.max(14, Math.round((Date.parse(s.end) - Date.parse(s.start)) / DAY) + 1);
  const days = Array.from({ length: Math.ceil(span / 7) * 7 }, (_, i) => addDays(s.start, i));
  const byDay = new Map<string, Item[]>();
  for (const t of items) if (t.due && t.due >= s.start && t.due <= s.end) byDay.set(t.due, [...(byDay.get(t.due) ?? []), t]);
  const order = (a: Item, b: Item) => ['inprogress', 'todo', 'done'].indexOf(a.cat) - ['inprogress', 'todo', 'done'].indexOf(b.cat) || a.key.localeCompare(b.key, undefined, { numeric: true });
  for (const xs of byDay.values()) xs.sort(order);
  const leave = new Map(load.leaveDates.map((l) => [l.day, l.out]));
  const ot = new Map<string, number>();
  for (const l of otLines ?? []) ot.set(l.date, (ot.get(l.date) ?? 0) + l.hours);
  const before = items.filter((t) => t.due && t.due < s.start).sort(order);
  const after = items.filter((t) => t.due && t.due > s.end).sort(order);
  const none = items.filter((t) => !t.due).sort(order);
  const inSprint = items.length - before.length - after.length - none.length;
  const lateOpen = items.filter((t) => t.cat !== 'done' && t.due && t.due < today).length;
  const leaveDays = load.leaveDates.filter((l) => l.day >= s.start && l.day <= s.end).reduce((n, l) => n + l.out, 0);
  const clashes = items.filter((t) => t.cat !== 'done' && t.due && leave.has(t.due)).length;

  return (
    <Section title="Sprint calendar — tickets by due date" note={`${fmt(s.start, { day: 'numeric', month: 'short' })} → ${fmt(s.end, { day: 'numeric', month: 'short' })} · ${inSprint} of ${items.length} due in the sprint${lateOpen ? ` · ${lateOpen} open past due` : ''}${leaveDays ? ` · ${d1(leaveDays)} d leave` : ''}${clashes ? ` · ${clashes} open due on a leave day` : ''}`}>
      <div className="row wrap small muted scal-legend" aria-hidden="true">
        <span><i className="scal-sw c-inprogress" />In progress</span><span><i className="scal-sw c-todo" />Open</span><span><i className="scal-sw c-done" />Done</span>
        <span><i className="scal-sw late" />Open, past due</span><span><i className="scal-sw leave" />Leave (½: half day)</span><span><i className="scal-sw clash" />Open ticket due on leave</span>{ot.size > 0 && <span><i className="scal-sw ot" />Overtime</span>}
      </div>
      <div className="scal-grid" role="grid" aria-label={`${name}'s tickets by due date, ${s.start} to ${s.end}`}>
        {days.map((d, i) => {
          const off = dow(d) === 0 || dow(d) === 6, out = d > s.end;
          const lv = leave.get(d), h = ot.get(d), xs = byDay.get(d) ?? [];
          return (
            <div key={d} role="gridcell" className={'scal-day' + (off ? ' off' : '') + (out ? ' out' : '') + (d === today ? ' today' : '') + (d < today ? ' past' : '') + (lv !== undefined ? (lv < 1 ? ' leave half' : ' leave') : '') + (lv !== undefined && xs.some((t) => t.cat !== 'done') ? ' clash' : '')}
              title={lv !== undefined ? `${lv < 1 ? 'Half day of leave' : 'On leave'}${xs.some((t) => t.cat !== 'done') ? ` · ${xs.filter((t) => t.cat !== 'done').length} open ticket${xs.filter((t) => t.cat !== 'done').length === 1 ? '' : 's'} due this day` : ''}` : undefined}>
              <div className="scal-day-h">
                <span className="scal-dow">{fmt(d, { weekday: 'short' })}</span>
                <span className="scal-date">{fmt(d, { day: 'numeric', month: i === 0 || d.endsWith('-01') ? 'short' : undefined })}</span>
                {d === today && <span className="scal-now">today</span>}
                <span className="spacer" />
                {lv !== undefined && <span className="scal-badge leave">{lv < 1 ? '½ day leave' : 'On leave'}</span>}
                {h !== undefined && <span className="scal-badge ot" title="Overtime logged for this date (HR's Overtime Record)">{d1(h)} h OT</span>}
              </div>
              <div className="scal-day-b">
                {xs.map((t) => <Chip key={t.key} t={t} site={site} today={today} />)}
                {!xs.length && lv !== undefined && lv >= 1 && <span className="scal-leave-mark" aria-hidden="true">Away</span>}
                {!xs.length && !out && !off && lv === undefined && <span className="scal-empty" />}
              </div>
            </div>
          );
        })}
      </div>
      <div className="scal-lanes">
        <Lane title="Due before the sprint" note="carried in; open ones are overdue" items={before} site={site} today={today} warn={before.some((t) => t.cat !== 'done')} tag={(t) => t.due!.slice(5)} />
        <Lane title="Due after the sprint" note="in this sprint, due later" items={after} site={site} today={today} tag={(t) => t.due!.slice(5)} />
        <Lane title="No due date" note="set one in Jira to place it" items={none} site={site} today={today} />
      </div>
      <p className="small muted">Each ticket sits on its Jira due date. The colour is its status category ({Object.values(CAT).join(', ')}); a red edge marks an open ticket past its due date. Leave is BambooHR days off (never the type); overtime is HR's Overtime Record by OT date. Epics are left out.</p>
    </Section>
  );
}
