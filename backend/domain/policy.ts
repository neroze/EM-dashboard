// Long-leave team policy: per calendar quarter a team may have a fixed number
// of long leaves (runs of 10+ scheduled working days, see longleave.ts) —
// by default one per 4 people (16 people → 4). The policy does two things:
//  - capacity: every slot not yet taken by an APPROVED long leave holds back
//    `slotDays` working days, so the projection plans for leave that is
//    allowed but not booked yet (no double count: booked leave is already
//    subtracted as leave);
//  - a cap: approving a draft that would be a team's (slots + 1)th long leave
//    in a quarter warns first.
// A long leave belongs to the quarter it STARTS in. Pure functions.
import type { LeaveRun } from './longleave.ts';

export interface LongLeavePolicy {
  enabled: boolean;
  /** one long-leave slot per this many people (floor, at least 1 per team) */
  peoplePerSlot: number;
  /** working days held back per open slot */
  slotDays: number;
  /** per-team slot count overriding the ratio (by team name) */
  teamSlots: Record<string, number>;
}
export const POLICY_DEFAULT: LongLeavePolicy = { enabled: true, peoplePerSlot: 4, slotDays: 10, teamSlots: {} };

/** a stored / posted policy, cleaned (bad values fall back to the defaults) */
export function cleanPolicy(v: unknown): LongLeavePolicy {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<LongLeavePolicy>;
  const int = (x: unknown, lo: number, hi: number, dflt: number) => {
    const n = Math.round(Number(x));
    return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt;
  };
  const teamSlots: Record<string, number> = {};
  if (o.teamSlots && typeof o.teamSlots === 'object') {
    for (const [k, x] of Object.entries(o.teamSlots)) {
      const n = int(x, 0, 99, -1);
      if (k && n >= 0) teamSlots[k] = n;
    }
  }
  return {
    enabled: o.enabled === undefined ? POLICY_DEFAULT.enabled : !!o.enabled,
    peoplePerSlot: int(o.peoplePerSlot, 1, 100, POLICY_DEFAULT.peoplePerSlot),
    slotDays: int(o.slotDays, 1, 60, POLICY_DEFAULT.slotDays),
    teamSlots,
  };
}

/** long leaves a team may have per quarter */
export function slotsFor(team: string, headcount: number, p: LongLeavePolicy): number {
  if (p.teamSlots[team] !== undefined) return p.teamSlots[team];
  return headcount > 0 ? Math.max(1, Math.floor(headcount / p.peoplePerSlot)) : 0;
}

/** "2026-Q4" for a day */
export const quarterKey = (day: string) => `${day.slice(0, 4)}-Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`;

export interface PolicyRun { id: string; employeeId: string; start: string; end: string; days: number; status: LeaveRun['status'] }
export interface TeamPolicyUse {
  team: string;
  slots: number;
  /** long leaves starting this quarter with an approved part (approved or mixed) */
  used: number;
  /** long leaves starting this quarter that are still all draft */
  pending: number;
  /** slots left once drafts are ignored / once every draft is approved */
  open: number;
  openIfDrafts: number;
  over: boolean;         // used > slots
  overIfDrafts: boolean; // used + pending > slots
  runs: PolicyRun[];
}

const booked = (r: { status: LeaveRun['status'] }) => r.status !== 'draft';

/** each team's use of its long-leave slots in one quarter [from, to] */
export function policyUse(runs: LeaveRun[], teams: { team: string; headcount: number }[], from: string, to: string, p: LongLeavePolicy): TeamPolicyUse[] {
  return teams.map(({ team, headcount }) => {
    const mine = runs.filter((r) => r.kind === 'long' && r.team === team && r.start >= from && r.start <= to);
    const slots = slotsFor(team, headcount, p);
    const used = mine.filter(booked).length;
    const pending = mine.length - used;
    return {
      team, slots, used, pending,
      open: Math.max(0, slots - used),
      openIfDrafts: Math.max(0, slots - used - pending),
      over: used > slots,
      overIfDrafts: used + pending > slots,
      runs: mine.map((r) => ({ id: r.id, employeeId: r.employeeId, start: r.start, end: r.end, days: r.days, status: r.status })),
    };
  });
}

/** days held back for open slots. A slot can only hold what is left of the
 *  quarter: `remainingPerPerson` = working days from today (or the quarter's
 *  start) to its end for a typical team member; past quarters hold nothing. */
export const reserveDays = (open: number, slotDays: number, remainingPerPerson: number) =>
  Math.round(open * Math.max(0, Math.min(slotDays, remainingPerPerson)) * 100) / 100;

/** split a reserve over months in proportion to each month's remaining working days */
export function spreadReserve(total: number, remaining: number[]): number[] {
  const sum = remaining.reduce((a, x) => a + x, 0);
  if (!total || !sum) return remaining.map(() => 0);
  const out = remaining.map((x) => Math.round((total * x / sum) * 100) / 100);
  // rounding: put any cent left over on the largest month so the parts add up
  const diff = Math.round((total - out.reduce((a, x) => a + x, 0)) * 100) / 100;
  if (diff) { const i = remaining.indexOf(Math.max(...remaining)); out[i] = Math.round((out[i] + diff) * 100) / 100; }
  return out;
}

export interface PolicyCheck {
  team: string; quarter: string; slots: number;
  /** approved long leaves in that quarter now, and after approving this request */
  used: number; after: number;
  over: boolean; // approving makes the team go over its slots
  runDays: number; runStart: string; runEnd: string;
}

/** would approving `requestId` push its team over the quarter's slots?
 *  null when the request isn't part of a long leave, or its leave is already
 *  counted (another part is approved). */
export function checkApproval(requestId: string, runs: LeaveRun[], headcount: number, p: LongLeavePolicy): PolicyCheck | null {
  const run = runs.find((r) => r.kind === 'long' && r.requests.some((q) => q.id === requestId));
  if (!run || run.status !== 'draft') return null;
  const q = quarterKey(run.start);
  const slots = slotsFor(run.team, headcount, p);
  const used = runs.filter((r) => r.kind === 'long' && r.team === run.team && quarterKey(r.start) === q && booked(r)).length;
  return { team: run.team, quarter: `${q.slice(5)} ${q.slice(0, 4)}`, slots, used, after: used + 1, over: used + 1 > slots, runDays: run.days, runStart: run.start, runEnd: run.end };
}
