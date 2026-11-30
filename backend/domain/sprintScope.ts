// Sprint scope: what a sprint committed to at its start, what joined it
// mid-sprint (and from where — the next sprint, the backlog, a new ticket),
// what left it, and how much of each is done. Built from Jira's change history
// of the Sprint field, because neither the sprint field (Jira forgets a future
// sprint once a ticket leaves it) nor the daily snapshots record moves.
// Pure: no tjs, no database — the tests load it directly.
import { mapSprint, type CalendarSprint, type Ticket } from './projectHealth.ts';
import { isCancelled } from './forecastReport.ts';

/** one change of a ticket's Sprint field: the sprints before → after */
export interface SprintChange { at: string /* ISO, Jira's created */; from: { id: string | null; name: string }[]; to: { id: string | null; name: string }[] }

export type ScopeSource = 'next' | 'backlog' | 'new' | 'other';
export interface ScopeRow {
  key: string; summary: string; status: string; assigneeName: string | null;
  days: number;      // original estimate (6-hour days)
  remaining: number; // 0 once done
  done: boolean;
  /** added: where it came from; removed: where it went */
  via?: ScopeSource; viaName?: string | null;
  at?: string;       // when it was added / removed (YYYY-MM-DD)
}
export interface ScopeGroup { tickets: number; days: number; done: number; doneDays: number; remaining: number; rows: ScopeRow[] }
export interface SprintScope {
  sprint: CalendarSprint; next: CalendarSprint | null;
  /** initial scope: in the sprint at the moment it was started, and still in it */
  committed: ScopeGroup;
  /** added scope: joined after that moment (later the same day included) */
  added: ScopeGroup & { bySource: Record<ScopeSource, number> /* days */ };
  /** when the sprint started (ISO, earliest board); null = Jira gave no time, the start day was used */
  startedAt: string | null;
  /** in it at some point, not any more */
  removed: ScopeGroup;
  /** next sprint's scope change from these moves: − pulled forward, + pushed out to it */
  nextChange: { pulledIn: number; pushedOut: number };
  /** tickets whose history Jira didn't return (counted from today's sprint only) */
  noHistory: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const day = (iso: string) => iso.slice(0, 10);

/** a Jira timestamp as ISO, or null. The bulk changelog endpoint sends
 *  `created` as epoch milliseconds (a number); the per-issue one, and search
 *  fields, send an ISO string. Anything unparseable is dropped. */
export function jiraTime(v: unknown): string | null {
  if (typeof v === 'number' || (typeof v === 'string' && /^\d{10,}$/.test(v.trim()))) {
    const ms = Number(v);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  // ISO kept as sent, its "+0100" offset written "+01:00" so every engine's Date.parse reads it
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.trim())) return v.trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  return null;
}

function group(rows: ScopeRow[]): ScopeGroup {
  const done = rows.filter((r) => r.done);
  return {
    tickets: rows.length, days: r2(rows.reduce((a, r) => a + r.days, 0)),
    done: done.length, doneDays: r2(done.reduce((a, r) => a + r.days, 0)),
    remaining: r2(rows.reduce((a, r) => a + r.remaining, 0)), rows,
  };
}

/**
 * `tickets`: the project's tickets (cancelled ones are left out here);
 * `history`: per ticket key, its Sprint-field changes; `created`: per key, ISO.
 * A ticket is in the sprint when any of its Jira sprints maps to `sprint` on
 * the calendar (each team's board names its sprints its own way).
 */
export function sprintScope(args: {
  sprint: CalendarSprint; next: CalendarSprint | null; cal: CalendarSprint[];
  tickets: Ticket[]; history: Record<string, SprintChange[] | undefined>; created: Record<string, string | undefined>;
}): SprintScope {
  const { sprint, next, cal, tickets, history, created } = args;
  const S = sprint.name;
  const cal1 = (x: { id: string | null; name: string }) => mapSprint({ id: x.id, name: x.name, state: 'future', startDate: null, endDate: null }, cal) ?? x.name;
  const names = (l: { id: string | null; name: string }[]) => l.map(cal1);
  const start = sprint.startDate;

  // the moment each board's sprint was started: one calendar sprint can be
  // several Jira sprints (one per team board), started at different times
  const startOfId = new Map<string, number>();
  for (const t of tickets) for (const s of t.sprints ?? (t.sprint ? [t.sprint] : [])) {
    if (s.id && s.startedAt && mapSprint(s, cal) === S) startOfId.set(String(s.id), Date.parse(s.startedAt));
  }
  const earliest = startOfId.size ? Math.min(...startOfId.values()) : null;
  /** the instant that separates initial from added scope for this ticket;
   *  without one, the end of the start day (the calendar only knows dates) */
  const cutFor = (t: Ticket, hist: SprintChange[]): ((iso: string) => boolean) => {
    const ids = new Set<string>();
    for (const s of t.sprints ?? (t.sprint ? [t.sprint] : [])) if (s.id && mapSprint(s, cal) === S) ids.add(String(s.id));
    for (const h of hist) for (const x of [...h.from, ...h.to]) if (x.id && cal1(x) === S) ids.add(x.id);
    const mine = [...ids].map((id) => startOfId.get(id)).filter((x): x is number => x !== undefined);
    const at = mine.length ? Math.min(...mine) : earliest;
    return at !== null ? (iso) => Date.parse(iso) <= at : (iso) => day(iso) <= start;
  };

  const committed: ScopeRow[] = [], added: ScopeRow[] = [], removed: ScopeRow[] = [];
  let noHistory = 0;
  const sourceOf = (others: string[], createdAfter: boolean): { via: ScopeSource; viaName: string | null } => {
    const o = others.filter((n) => n !== S);
    if (next && o.includes(next.name)) return { via: 'next', viaName: next.name };
    if (o.length) return { via: 'other', viaName: o[0] };
    return createdAfter ? { via: 'new', viaName: null } : { via: 'backlog', viaName: null };
  };

  for (const t of tickets) {
    if (isCancelled(t)) continue;
    const inNow = (t.sprints?.length ? t.sprints : t.sprint ? [t.sprint] : []).some((s) => mapSprint(s, cal) === S);
    const hist = [...(history[t.key] ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const atOrBefore = cutFor(t, hist);
    const createdAfter = !!created[t.key] && !atOrBefore(created[t.key]!);
    const before = hist.filter((h) => atOrBefore(h.at)), after = hist.filter((h) => !atOrBefore(h.at));
    const atStart = createdAfter ? false
      : before.length ? names(before[before.length - 1].to).includes(S)
        : hist.length ? names(hist[0].from).includes(S)
          : inNow;
    if (!history[t.key] && inNow) noHistory++;
    const everAfter = after.some((h) => names(h.to).includes(S));
    if (!atStart && !inNow && !everAfter) continue; // never in this sprint

    const days = r2((t.origSec ?? (t.originalDays ?? 0) * 21600) / 21600);
    const row: ScopeRow = {
      key: t.key, summary: t.summary, status: t.status, assigneeName: t.assigneeName,
      days, remaining: t.done ? 0 : r2(((t.remSec ?? t.origSec) ?? (t.remainingDays ?? t.originalDays ?? 0) * 21600) / 21600), done: t.done,
    };
    if (atStart && inNow) { committed.push(row); continue; }
    if (!inNow) {
      // left the sprint: where to (its last change that took S away)
      const out = [...hist].reverse().find((h) => names(h.from).includes(S) && !names(h.to).includes(S));
      const dest = out ? sourceOf(names(out.to), false) : { via: 'backlog' as ScopeSource, viaName: null };
      removed.push({ ...row, via: dest.via, viaName: dest.viaName, at: out ? day(out.at) : undefined });
      continue;
    }
    // joined mid-sprint: from where (the first change after the start that put it in S)
    const join = after.find((h) => names(h.to).includes(S) && !names(h.from).includes(S));
    const src = join ? sourceOf(names(join.from), createdAfter)
      : { via: (createdAfter ? 'new' : 'backlog') as ScopeSource, viaName: null };
    added.push({ ...row, via: src.via, viaName: src.viaName, at: join ? day(join.at) : created[t.key] ? day(created[t.key]!) : undefined });
  }

  const A = group(added);
  const bySource: Record<ScopeSource, number> = { next: 0, backlog: 0, new: 0, other: 0 };
  for (const r of added) bySource[r.via!] = r2(bySource[r.via!] + r.days);
  const pushedOut = r2(removed.filter((r) => r.via === 'next').reduce((a, r) => a + r.remaining, 0));
  return {
    sprint, next,
    committed: group(committed), added: { ...A, bySource }, removed: group(removed),
    nextChange: { pulledIn: bySource.next, pushedOut },
    noHistory,
    startedAt: earliest !== null ? new Date(earliest).toISOString() : null,
  };
}
