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
  /** the employee's name when the cell carries one besides the id (Confluence's user cell may) */
  personName?: string | null;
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
  const who = pick(row, /employee|^name\b/i);
  const person = who.split(/[,\s]+/).find((x) => ACCOUNT.test(x)) ?? '';
  // whatever is left once the id is taken out is the name (when the cell gave one)
  const personName = who.split(/[,\s]+/).filter((x) => x && !ACCOUNT.test(x)).join(' ').trim().slice(0, 120) || null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !person) return null;
  const start = num(pick(row, /\bstart/i)), end = num(pick(row, /\bend\b/i));
  const hours = num(pick(row, /hour/i)) ?? hoursBetween(start, end);
  if (hours === null) return null;
  return {
    date, person, personName, start, end, hours,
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

// ── overtime by project ───────────────────────────────────────────────────
// A project's OT = the entries whose task mentions the project: one of its Jira keys (the idea,
// its epics, their tickets) or its name as a phrase. Dated from the project's start to `to`.
// Each entry is placed in a sprint: the Jira sprint of the ticket it names (the one whose dates hold
// the OT date, else the ticket's sprint nearest it), else the calendar sprint its date falls in.
// The hours are grouped by person (named by the caller from their Atlassian account).

/** the app's rule everywhere: 1 day = 6 hours */
export const OT_HOURS_PER_DAY = 6;

export interface OtSprint { name: string; startDate: string; endDate: string }
/** a ticket's Jira sprint (future sprints have no dates) */
export interface OtTicketSprint { name: string; startDate: string | null; endDate: string | null }
export interface ProjectOtQuery { id: string; name: string; keys: string[]; from: string; to: string;
  /** the project's sprint calendar, to say which sprint each entry falls in */
  sprints?: OtSprint[];
  /** Jira key → the sprints that ticket has been in: an entry naming the ticket goes in one of them */
  ticketSprints?: Record<string, OtTicketSprint[]> }
export interface ProjectOtLine { date: string; task: string; keys: string[]; type: string; hours: number; approved: boolean;
  /** why it counts here: a Jira key of the project, or its name */
  match: 'key' | 'name';
  /** Atlassian account id, and the name the caller found for it (null: unknown) */
  person: string; name: string | null;
  /** its ticket's Jira sprint, else the calendar sprint its date falls in; null: neither */
  sprint: string | null }
export interface ProjectOtPerson {
  person: string; name: string | null;
  hours: number; days: number; pending: number; entries: number;
  /** their hours per sprint, in calendar order; sprint null = outside every sprint */
  sprints: { sprint: string | null; hours: number; entries: number }[];
}
export interface ProjectOt {
  id: string;
  hours: number; days: number; approved: number; pending: number; entries: number;
  /** how many different people logged it */
  people: number;
  /** most hours first */
  byPerson: ProjectOtPerson[];
  lines: ProjectOtLine[];
}
export interface ProjectOtData { projects: ProjectOt[]; links: OtSource['links']; error: string | null }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** a name too short or too generic to look for in free text matches by key only */
const nameRe = (name: string): RegExp | null => {
  const t = name.trim();
  return t.length >= 4 ? new RegExp(`(^|[^\\p{L}\\p{N}])${esc(t).replace(/\s+/g, '\\s+')}($|[^\\p{L}\\p{N}])`, 'iu') : null;
};

/** one project's OT among the entries (newest first), grouped by person; nameOf names an account id */
export function projectOvertime(xs: OtEntry[], p: ProjectOtQuery, nameOf: (person: string) => string | null = () => null): ProjectOt {
  const cal = [...(p.sprints ?? [])].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const byKey = new Map(Object.entries(p.ticketSprints ?? {}).map(([k, v]) => [k.toUpperCase(), v]));
  const sprintOf = (d: string, ks: string[]): string | null => {
    const mine = ks.flatMap((k) => byKey.get(k) ?? []);
    const holds = mine.find((s) => s.startDate && s.endDate && s.startDate <= d && d <= s.endDate);
    if (holds) return holds.name;
    const onCal = cal.find((s) => s.startDate <= d && d <= s.endDate);
    if (onCal) return onCal.name;
    if (!mine.length) return null;
    // the ticket's sprint nearest the OT date (an undated one — future — counts as far away)
    const gap = (s: OtTicketSprint) => !s.startDate || !s.endDate ? Infinity
      : d < s.startDate ? Date.parse(s.startDate) - Date.parse(d) : Date.parse(d) - Date.parse(s.endDate);
    return [...mine].sort((a, b) => gap(a) - gap(b))[0].name;
  };
  const starts = new Map<string, string>([...byKey.values()].flat().filter((s) => s.startDate).map((s) => [s.name, s.startDate!]));
  for (const s of cal) starts.set(s.name, s.startDate);
  const keys = new Set(p.keys.map((k) => k.toUpperCase()));
  const byName = nameRe(p.name);
  const lines: ProjectOtLine[] = [];
  const people = new Set<string>();
  let hours = 0, approved = 0;
  for (const e of xs) {
    if (e.date < p.from || e.date > p.to) continue;
    const t = taskText(e.task);
    const match = t.keys.some((k) => keys.has(k)) ? 'key' : byName && byName.test(e.task) ? 'name' : null;
    if (!match) continue;
    lines.push({ date: e.date, task: t.text, keys: t.keys, type: e.type, hours: e.hours, approved: e.approved, match, person: e.person, name: nameOf(e.person), sprint: sprintOf(e.date, t.keys.map((k) => k.toUpperCase())) });
    people.add(e.person);
    hours += e.hours; if (e.approved) approved += e.hours;
  }
  lines.sort((a, b) => b.date.localeCompare(a.date));
  const at = (n: string) => starts.get(n) ?? '9999';
  const byPerson = [...people].map((person): ProjectOtPerson => {
    const mine = lines.filter((l) => l.person === person);
    const sp = new Map<string | null, { sprint: string | null; hours: number; entries: number }>();
    for (const l of mine) { const x = sp.get(l.sprint) ?? { sprint: l.sprint, hours: 0, entries: 0 }; x.hours += l.hours; x.entries++; sp.set(l.sprint, x); }
    const h = mine.reduce((a, l) => a + l.hours, 0);
    return {
      person, name: nameOf(person), hours: r2(h), days: r2(h / OT_HOURS_PER_DAY), entries: mine.length,
      pending: r2(mine.filter((l) => !l.approved).reduce((a, l) => a + l.hours, 0)),
      sprints: [...sp.values()].map((x) => ({ ...x, hours: r2(x.hours) }))
        .sort((a, b) => (a.sprint === null ? 1 : b.sprint === null ? -1 : at(a.sprint).localeCompare(at(b.sprint)) || a.sprint.localeCompare(b.sprint))),
    };
  }).sort((a, b) => b.hours - a.hours || (a.name ?? '~').localeCompare(b.name ?? '~'));
  return { id: p.id, hours: r2(hours), days: r2(hours / OT_HOURS_PER_DAY), approved: r2(approved), pending: r2(hours - approved), entries: lines.length, people: people.size, byPerson, lines };
}
