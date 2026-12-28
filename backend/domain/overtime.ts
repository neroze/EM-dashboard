// Overtime (OT) from HR's Confluence records (space HREMEA) — the rules; backend/overtime.ts
// does the fetching. Layout on Confluence: one page per year ("Overtime Record 2026"), one child
// page per pay month titled with its period ("December 2026 (26th November to 25th December)"),
// and under that an "Overtime Record (December 2026)" database, one row per OT entry.
// An entry belongs to the sprint its OT DATE falls in, whichever month's database holds it
// (late entries are logged in a later month). Facts only: hours, type, approval state — never
// a judgement of the person, and nothing here feeds pay.

export const OT_SPACE_ID = '2034597948'; // HREMEA
/** the year pages we already know (others are looked up by title, "Overtime Record <year>") */
export const OT_YEAR_PAGES: Record<number, string> = { 2026: '5710872989' };
export const OT_YEAR_TITLE = (y: number) => `Overtime Record ${y}`;

export interface OtEntry {
  date: string; task: string;
  /** Atlassian account id of "Name of Employee" (the same id as the Jira assignee) */
  person: string;
  type: string;
  /** HHMM as typed (1800, 0100); null when left blank */
  start: number | null; end: number | null;
  hours: number;
  /** "Approved By" is filled in */
  approved: boolean;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

/** "December 2026 (…)" or "Overtime Record (Dec 2026)" → that pay month's period, 26th of the month
 *  before to the 25th (HR's rule; the titles' own ranges are free text and sometimes wrong) */
export function otPeriod(title: string): { month: string; from: string; to: string } | null {
  const m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{4})\b/i.exec(title);
  if (!m) return null;
  const mi = MONTHS.indexOf(m[1].toLowerCase()), y = Number(m[2]);
  return { month: iso(y, mi, 1).slice(0, 7), from: iso(y, mi - 1, 26), to: iso(y, mi, 25) };
}

/** the month databases worth reading for OT dated from..to: their period overlaps it, or starts
 *  within ~6 weeks after (entries logged late, in a later month) */
export function otMonthsFor<T extends { from: string; to: string }>(months: T[], from: string, to: string): T[] {
  const late = addDays(to, 42);
  return months.filter((p) => p.to >= from && p.from <= late);
}

/** hours from HHMM start/end; an end before the start ran past midnight (1800 → 0100 = 7 h) */
export function hoursBetween(start: number | null, end: number | null): number | null {
  if (start === null || end === null) return null;
  const min = (x: number) => Math.floor(x / 100) * 60 + (x % 100);
  if (start % 100 >= 60 || end % 100 >= 60 || start > 2400 || end > 2400) return null;
  let d = min(end) - min(start);
  if (d <= 0) d += 24 * 60;
  return Math.round((d / 60) * 100) / 100;
}

const ACCOUNT = /^(\d{6}:[0-9a-f-]{36}|[0-9a-f]{24})$/i;
const num = (s: string | undefined): number | null => {
  const t = (s ?? '').trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};
const pick = (row: Record<string, string>, re: RegExp) => {
  const k = Object.keys(row).find((x) => re.test(x));
  return k === undefined ? '' : row[k] ?? '';
};

/** one database row (column name → text, as the API or a CSV gives it) → an entry; null: blank row,
 *  no date, or no person. Column names are matched loosely: HR renames them between months. */
export function otEntryOf(row: Record<string, string>): OtEntry | null {
  const date = pick(row, /\bdate\b/i).trim().slice(0, 10);
  const person = pick(row, /employee|^name\b/i).split(/[,\s]+/).find((x) => ACCOUNT.test(x)) ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !person) return null;
  const start = num(pick(row, /\bstart/i)), end = num(pick(row, /\bend\b/i));
  const hours = num(pick(row, /hour/i)) ?? hoursBetween(start, end);
  if (hours === null) return null;
  return {
    date, person, start, end, hours,
    task: pick(row, /task/i).replace(/\s+/g, ' ').trim().slice(0, 500),
    type: pick(row, /type/i).trim() || 'Other',
    approved: pick(row, /approved/i).trim() !== '',
  };
}

const KEY = /\b[A-Z][A-Z0-9]{1,9}-\d{1,7}\b/g;
/** the task as a reader wants it: Jira links shortened to their keys */
export function taskText(t: string): { text: string; keys: string[] } {
  const keys = [...new Set(t.match(KEY) ?? [])];
  const text = t.replace(/https?:\/\/\S*?\/(?:jira\/)?browse\/([A-Z][A-Z0-9]{1,9}-\d{1,7})\S*/g, '$1').replace(/\s+/g, ' ').trim();
  return { text: text || '(no task given)', keys };
}

export interface OtLine {
  date: string; task: string; keys: string[]; type: string;
  start: number | null; end: number | null; hours: number; approved: boolean;
}
export interface OtSummary {
  entries: number; hours: number; approved: number; pending: number;
  /** distinct days with OT */
  days: number;
  byType: { type: string; hours: number; entries: number }[];
  lines: OtLine[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
/** a person's OT dated from..to (inclusive), oldest first */
export function otSummary(xs: OtEntry[], person: string, from: string, to: string): OtSummary {
  const mine = xs.filter((e) => e.person === person && e.date >= from && e.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? 0) - (b.start ?? 0));
  const types = new Map<string, { type: string; hours: number; entries: number }>();
  for (const e of mine) { const t = types.get(e.type) ?? { type: e.type, hours: 0, entries: 0 }; t.hours += e.hours; t.entries++; types.set(e.type, t); }
  const sum = (f: (e: OtEntry) => boolean) => r2(mine.filter(f).reduce((a, e) => a + e.hours, 0));
  return {
    entries: mine.length, hours: sum(() => true), approved: sum((e) => e.approved), pending: sum((e) => !e.approved),
    days: new Set(mine.map((e) => e.date)).size,
    byType: [...types.values()].map((t) => ({ ...t, hours: r2(t.hours) })).sort((a, b) => b.hours - a.hours || a.type.localeCompare(b.type)),
    lines: mine.map((e) => { const t = taskText(e.task); return { date: e.date, task: t.text, keys: t.keys, type: e.type, start: e.start, end: e.end, hours: e.hours, approved: e.approved }; }),
  };
}

/** what the person report carries: the OT read (or why it could not be), and where it came from */
export interface OtSource {
  entries: OtEntry[];
  /** the month databases read, for "Open in Confluence" */
  links: { title: string; url: string }[];
  /** null: every database needed was read */
  error: string | null;
}
export interface PersonOvertime {
  /** in their current sprint (null: no sprint) */
  sprint: OtSummary | null;
  links: OtSource['links'];
  error: string | null;
}
export interface QuarterOvertime {
  /** over the quarter's sprints shown (the per-sprint rows add up to this) */
  total: OtSummary;
  /** dated in the quarter but outside every sprint shown (gaps between sprints, before sprint 1) */
  outside: OtSummary;
  links: OtSource['links'];
  error: string | null;
}
