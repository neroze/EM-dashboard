// Long / mini leave: runs of consecutive working days away. A run is one
// person's leave days where nothing but weekends / their holidays sits
// between one leave day and the next — so back-to-back requests join into a
// single run. Long = 10+ working days, mini = 5–9. Approved and draft (still
// planned) only. Scheduled leave (annual, vacation, paternity, …) makes a run;
// substitute leave JOINS one and counts toward its length (a long leave is
// often part annual, part substitute) but never makes a run on its own. Work
// from home and sick leave never count — a day of them breaks a run. Pure functions.
import { addDays, addMonths, isWeekend } from './dates.ts';
import { isActive } from './status.ts';
import type { AppStatus } from './types.ts';
import { isWfhType, type DashDay, type DashRecord } from './dashboard.ts';

/** types that are not scheduled time off (besides work from home) */
export const UNSCHEDULED_RE = /\bsick|substitut/i;
/** leave that extends a long / mini leave but never makes one on its own */
export const JOINS_RE = /substitut/i;
/** does this leave type make a long / mini leave? */
export const countsAsLongLeave = (typeName: string) => !isWfhType(typeName) && !UNSCHEDULED_RE.test(typeName || '');
/** can its days be part of one (scheduled leave, or substitute leave next to it)? */
export const partOfLongLeave = (typeName: string) => countsAsLongLeave(typeName) || JOINS_RE.test(typeName || '');

export const LONG_DAYS = 10;
export const MINI_DAYS = 5;

export type RunKind = 'long' | 'mini';
export interface LeaveRun {
  id: string; // first request id + start day
  employeeId: string; person: string; team: string;
  kind: RunKind;
  start: string; end: string;
  days: number; // working days of leave (half days count ½)
  /** public holidays on weekdays the person is away for: inside the run, or at
   *  its edge when their request covers the day. They count toward long / mini
   *  — a two-week block over Christmas is 9 leave days + 1 holiday = long */
  holidays: number;
  status: 'planned' | 'draft' | 'mixed'; // approved / requested / some of each
  types: string[];
  requests: { id: string; status: AppStatus; url?: string }[];
}

/** split each person's leave days into runs of consecutive working days */
export function findRuns(recs: DashRecord[], days: DashDay[], isHoliday: (day: string, employeeId: string) => boolean): LeaveRun[] {
  const byId = new Map(recs.map((r) => [r.id, r]));
  const perPerson = new Map<string, Map<string, { fraction: number; reqs: Set<string> }>>();
  for (const d of days) {
    const r = byId.get(d.requestId);
    if (!r || !isActive(r.status) || !partOfLongLeave(r.typeName) || d.fraction <= 0) continue;
    const m = perPerson.get(d.employeeId) ?? new Map();
    const cur = m.get(d.day) ?? { fraction: 0, reqs: new Set<string>() };
    cur.fraction = Math.min(1, cur.fraction + d.fraction);
    cur.reqs.add(d.requestId);
    m.set(d.day, cur);
    perPerson.set(d.employeeId, m);
  }

  const out: LeaveRun[] = [];
  for (const [emp, m] of perPerson) {
    const daysSorted = [...m.keys()].sort();
    let run: string[] = [];
    const flush = () => {
      if (!run.length) return;
      const total = run.reduce((a, d) => a + m.get(d)!.fraction, 0);
      // public holidays the person is away for: inside the run, and at its edges
      // when the request itself covers them (a request for 14–25 Dec ends on
      // Christmas: BambooHR charges 10 days, the leave days are 14–24 Dec)
      const rq = [...new Set(run.flatMap((d) => [...m.get(d)!.reqs]))].map((id) => byId.get(id)!);
      const lo = rq.reduce((a, r) => (r.startDate < a ? r.startDate : a), run[0]);
      const hi = rq.reduce((a, r) => (r.endDate > a ? r.endDate : a), run[run.length - 1]);
      let hol = 0;
      for (let d = lo, n = 0; d <= hi && n < 400; d = addDays(d, 1), n++) {
        const inside = d > run[0] && d < run[run.length - 1];
        const edge = !inside && rq.some((r) => d >= r.startDate && d <= r.endDate);
        if ((inside || edge) && !m.has(d) && !isWeekend(d) && isHoliday(d, emp)) hol++;
      }
      const span = total + hol;
      // substitute leave alone is never a long / mini leave
      const kind: RunKind | null = !rq.some((r) => countsAsLongLeave(r.typeName)) ? null
        : span >= LONG_DAYS ? 'long' : span >= MINI_DAYS ? 'mini' : null;
      if (kind) {
        const reqIds = [...new Set(run.flatMap((d) => [...m.get(d)!.reqs]))];
        const reqs = reqIds.map((id) => byId.get(id)!).sort((a, b) => a.startDate.localeCompare(b.startDate));
        const st = new Set(reqs.map((r) => r.status));
        out.push({
          id: `${reqs[0].id}:${run[0]}`, employeeId: emp, person: reqs[0].person, team: reqs[0].team,
          kind, start: run[0], end: run[run.length - 1], days: Math.round(total * 100) / 100, holidays: hol,
          status: st.size > 1 ? 'mixed' : st.has('draft') ? 'draft' : 'planned',
          types: [...new Set(reqs.map((r) => r.typeName))],
          requests: reqs.map((r) => ({ id: r.id, status: r.status, url: r.url })),
        });
      }
      run = [];
    };
    for (const d of daysSorted) {
      if (run.length && !onlyBreaksBetween(run[run.length - 1], d, (x) => isHoliday(x, emp))) flush();
      run.push(d);
    }
    flush();
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.person.localeCompare(b.person));
}

/** true when every day strictly between a and b is a weekend or holiday */
function onlyBreaksBetween(a: string, b: string, isHoliday: (d: string) => boolean): boolean {
  for (let d = addDays(a, 1), n = 0; d < b; d = addDays(d, 1), n++) {
    if (n > 40) return false; // nobody has a 6-week holiday gap
    if (!isWeekend(d) && !isHoliday(d)) return false;
  }
  return true;
}

export interface MonthRuns { month: string /* YYYY-MM */; from: string; to: string; long: LeaveRun[]; mini: LeaveRun[] }
export interface LongLeaveYear {
  year: number;
  today: string;
  dataFrom: string | null;
  months: MonthRuns[];
  long: LeaveRun[]; // every run touching the year
  mini: LeaveRun[];
}

/** runs placed in every month of `year` they overlap */
export function longLeaveYear(year: number, t: string, runs: LeaveRun[], dataFrom: string | null = null): LongLeaveYear {
  const y = String(year);
  const inYear = runs.filter((r) => r.end >= `${y}-01-01` && r.start <= `${y}-12-31`);
  const months = Array.from({ length: 12 }, (_, i) => {
    const from = `${y}-${String(i + 1).padStart(2, '0')}-01`;
    const to = addDays(addMonths(from, 1), -1);
    const here = inYear.filter((r) => r.end >= from && r.start <= to);
    return { month: from.slice(0, 7), from, to, long: here.filter((r) => r.kind === 'long'), mini: here.filter((r) => r.kind === 'mini') };
  });
  return {
    year, today: t, dataFrom, months,
    long: inYear.filter((r) => r.kind === 'long'),
    mini: inYear.filter((r) => r.kind === 'mini'),
  };
}

// ---- long leave per fiscal year (March → end of February) ---------------------

/** the fiscal year starts on the 1st of this month and runs to the END of the
 *  same month a year later (3 = 1 March → 31 March next year, "March to March") */
export const FY_START_MONTH = 3;

export interface FiscalYear { from: string; to: string; label: string }
/** the fiscal year containing `t` */
export function fiscalYear(t: string, startMonth = FY_START_MONTH): FiscalYear {
  const y = Number(t.slice(0, 4)), m = Number(t.slice(5, 7));
  const start = m >= startMonth ? y : y - 1;
  const from = `${start}-${String(startMonth).padStart(2, '0')}-01`;
  const to = addDays(addMonths(from, 13), -1);
  const mon = (d: string) => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1];
  return { from, to, label: `${mon(from)} ${from.slice(0, 4)} – ${mon(to)} ${to.slice(0, 4)}` };
}

/**
 * where each person stands on long leave this fiscal year:
 *  taken   — an approved long leave has started (or finished) in the year
 *  booked  — an approved long leave is still to come in the year
 *  planned — only a requested (draft) one
 *  none    — no long leave touching the year at all
 * A run counts for the year it starts in, so one crossing 1 March belongs to the earlier year.
 */
export type CoverageState = 'taken' | 'booked' | 'planned' | 'none';
export interface CoveragePerson {
  employeeId: string; person: string; team: string; state: CoverageState;
  run: { start: string; end: string; days: number; holidays: number } | null; // the run behind the state
  /** state 'none' only: a long leave already scheduled after the fiscal year ends */
  later: { start: string; end: string; days: number; holidays: number; requested: boolean } | null;
  /** every long leave of theirs that has started this year (a person can take more than one) */
  taken: { start: string; end: string; days: number; holidays: number }[];
  /** every long leave of theirs not started yet in the year — approved AND draft */
  upcoming: { start: string; end: string; days: number; holidays: number; requested: boolean }[];
}
export interface LongLeaveCoverage {
  fy: FiscalYear; today: string;
  /** working days left in the year from today (weekdays; holidays not removed) */
  weekdaysLeft: number;
  people: CoveragePerson[];
  counts: Record<CoverageState, number>;
}
export function longLeaveCoverage(people: { id: string; displayName: string; team: string }[], runs: LeaveRun[], t: string, fy = fiscalYear(t)): LongLeaveCoverage {
  const mine = new Map<string, LeaveRun[]>();
  const after = new Map<string, LeaveRun>(); // first long leave starting after the year
  for (const r of runs) {
    if (r.kind === 'long' && r.start > fy.to && (!after.has(r.employeeId) || r.start < after.get(r.employeeId)!.start)) after.set(r.employeeId, r);
    if (r.kind !== 'long' || r.start < fy.from || r.start > fy.to) continue;
    const l = mine.get(r.employeeId); if (l) l.push(r); else mine.set(r.employeeId, [r]);
  }
  const counts: Record<CoverageState, number> = { taken: 0, booked: 0, planned: 0, none: 0 };
  const list = people.map((p): CoveragePerson => {
    const rs = (mine.get(p.id) ?? []).sort((a, b) => a.start.localeCompare(b.start));
    const approved = rs.filter((r) => r.status !== 'draft');
    const pick = approved.find((r) => r.start <= t) ?? approved[0] ?? rs[0] ?? null;
    const state: CoverageState = !pick ? 'none' : pick.status === 'draft' ? 'planned' : pick.start <= t ? 'taken' : 'booked';
    counts[state]++;
    const a = state === 'none' ? after.get(p.id) : undefined;
    return {
      employeeId: p.id, person: p.displayName, team: p.team, state, run: pick && { start: pick.start, end: pick.end, days: pick.days, holidays: pick.holidays ?? 0 },
      later: a ? { start: a.start, end: a.end, days: a.days, holidays: a.holidays ?? 0, requested: a.status === 'draft' } : null,
      taken: approved.filter((r) => r.start <= t).map((r) => ({ start: r.start, end: r.end, days: r.days, holidays: r.holidays ?? 0 })),
      upcoming: rs.filter((r) => r.start > t).map((r) => ({ start: r.start, end: r.end, days: r.days, holidays: r.holidays ?? 0, requested: r.status === 'draft' })),
    };
  });
  let weekdaysLeft = 0;
  for (let d = t; d <= fy.to; d = addDays(d, 1)) if (!isWeekend(d)) weekdaysLeft++;
  return { fy, today: t, weekdaysLeft, people: list, counts };
}
