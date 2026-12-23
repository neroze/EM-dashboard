// Customer-reported bugs, filtered and grouped for the release dashboard's
// "Customer-reported bugs" widget. Pure.
import type { RelCustomerBug } from './api.ts';

export type BugGroupBy = 'sprint' | 'product' | 'component';
/** '' / [] = all; NONE = bugs without a sprint / component; components: a bug in any of them */
export interface BugFilter { sprint: string; product: string; components: string[] }
export const NONE = '__none';
export const NO_SPRINT = 'No sprint';
export const NO_COMPONENT = 'No component';
/** a Jira `key in (…)` search stays usable up to this many keys */
export const MAX_LINK_KEYS = 200;

export interface BugGroup { id: string; label: string; note: string; bugs: RelCustomerBug[]; open: number; done: number; tickets: number }
export interface FilterOption { value: string; label: string; note?: string }

const compsOf = (b: RelCustomerBug) => (b.components.length ? b.components : [NO_COMPONENT]);
const sprintId = (b: RelCustomerBug) => b.sprint?.id ?? NONE;
/** a bug's component ids as the filter knows them (NONE when it has none) */
const compIds = (b: RelCustomerBug) => (b.components.length ? b.components : [NONE]);

export function filterBugs(bugs: RelCustomerBug[], f: BugFilter): RelCustomerBug[] {
  return bugs.filter((b) =>
    (!f.sprint || sprintId(b) === f.sprint)
    && (!f.product || b.project === f.product)
    && (!f.components.length || compIds(b).some((c) => f.components.includes(c))));
}

/** sprints newest first (by start date), "No sprint" last */
function sprintOrder(a: RelCustomerBug['sprint'], b: RelCustomerBug['sprint']): number {
  if (!a || !b) return (a ? 0 : 1) - (b ? 0 : 1);
  return (b.start ?? '').localeCompare(a.start ?? '') || a.name.localeCompare(b.name);
}

/** groups by most bugs (sprints by date); a bug in two components sits in both component groups,
 *  but only in the `onlyComponents` ones when given (so picking Search never shows a UI group) */
export function groupBugs(bugs: RelCustomerBug[], by: BugGroupBy, onlyComponents: string[] = []): BugGroup[] {
  const m = new Map<string, BugGroup & { sprint?: RelCustomerBug['sprint'] }>();
  const put = (id: string, label: string, note: string, b: RelCustomerBug, sprint?: RelCustomerBug['sprint']) => {
    let g = m.get(id);
    if (!g) m.set(id, g = { id, label, note, bugs: [], open: 0, done: 0, tickets: 0, sprint });
    g.bugs.push(b); if (b.cat === 'done') g.done++; else g.open++; g.tickets += b.zendesk;
  };
  for (const b of bugs) {
    if (by === 'sprint') put(sprintId(b), b.sprint?.name ?? NO_SPRINT, b.sprint?.state === 'active' ? 'active' : '', b, b.sprint);
    else if (by === 'product') put(b.project, b.product, b.project, b);
    else for (const c of compsOf(b)) { const id = b.components.length ? c : NONE; if (!onlyComponents.length || onlyComponents.includes(id)) put(id, c, '', b); }
  }
  const last = (g: BugGroup) => (g.id === NONE ? 1 : 0);
  return [...m.values()]
    .sort((a, b) => last(a) - last(b) || (by === 'sprint' ? sprintOrder(a.sprint ?? null, b.sprint ?? null) : b.bugs.length - a.bugs.length || a.label.localeCompare(b.label)))
    .map(({ sprint: _s, ...g }) => g);
}

/** the choices for each filter, from the bugs themselves (so a choice never shows an empty table) */
export function filterOptions(bugs: RelCustomerBug[]): { sprint: FilterOption[]; product: FilterOption[]; component: FilterOption[] } {
  const opt = (by: BugGroupBy) => groupBugs(bugs, by).map((g) => ({ value: g.id, label: g.label, note: String(g.bugs.length) }));
  return { sprint: opt('sprint'), product: opt('product'), component: opt('component') };
}

/** a filter value that no longer exists (the quarter moved on, data refreshed) falls back to all */
export function validFilter(f: BugFilter, o: ReturnType<typeof filterOptions>): BugFilter {
  const ok = (v: string, list: FilterOption[]) => (v && list.some((x) => x.value === v) ? v : '');
  const comps = Array.isArray(f.components) ? f.components.filter((c) => o.component.some((x) => x.value === c)) : [];
  return { sprint: ok(f.sprint, o.sprint), product: ok(f.product, o.product), components: comps };
}

/** the exact bugs, as a Jira search (null when too many keys for one url) */
export function keysJql(bugs: RelCustomerBug[]): string | null {
  const keys = [...new Set(bugs.map((b) => b.key))].filter((k) => /^[A-Z][A-Z0-9]+-\d+$/.test(k));
  return keys.length && keys.length <= MAX_LINK_KEYS ? `key in (${keys.join(', ')})` : null;
}

// ── trend: customer-reported bugs created per week ──

/** at most this many named lines; the rest fold into "Other" (never a generated colour) */
export const MAX_SERIES = 5;
export interface TrendSeries { id: string; label: string; /** colour slot 0..4, null = Other / neutral */ slot: number | null; values: number[]; total: number }
export interface BugTrend { weeks: string[] /* Mondays, YYYY-MM-DD */; series: TrendSeries[] }

const day = (s: string) => new Date(s + 'T00:00:00Z');
const iso = (d: Date) => d.toISOString().slice(0, 10);
const monday = (s: string) => { const d = day(s); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return iso(d); };

/** the Mondays of every week from `from`'s to `to`'s */
export function weekStarts(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = day(monday(from)); iso(d) <= to; d.setUTCDate(d.getUTCDate() + 7)) out.push(iso(d));
  return out;
}

/** which groups get a coloured line, decided on the unfiltered bugs so a filter never repaints a line:
 *  the picked components when components are picked, else the biggest groups */
export function trendIds(all: RelCustomerBug[], by: BugGroupBy, picked: string[] = []): string[] {
  if (by === 'sprint') return ['all', 'open'];
  const ranked = groupBugs(all, by).map((g) => g.id);
  return (by === 'component' && picked.length ? ranked.filter((id) => picked.includes(id)) : ranked).slice(0, MAX_SERIES);
}

/** bugs created per week: one line per coloured group (+ Other); by sprint, all reported vs still open */
export function bugTrend(bugs: RelCustomerBug[], by: BugGroupBy, ids: string[], from: string, to: string): BugTrend {
  const weeks = weekStarts(from, to), at = new Map(weeks.map((w, i) => [w, i]));
  const mk = (id: string, label: string, slot: number | null): TrendSeries => ({ id, label, slot, values: weeks.map(() => 0), total: 0 });
  const inc = (s: TrendSeries, w: number) => { s.values[w]++; s.total++; };
  const dated = bugs.filter((b) => b.created && at.has(monday(b.created)));
  if (by === 'sprint') {
    const all = mk('all', 'Reported', 0), open = mk('open', 'Still open', 1);
    for (const b of dated) { const w = at.get(monday(b.created!))!; inc(all, w); if (b.cat !== 'done') inc(open, w); }
    return { weeks, series: [all, open] };
  }
  const labels = new Map(groupBugs(bugs, by).map((g) => [g.id, g.label]));
  const named = ids.map((id, i) => mk(id, labels.get(id) ?? (id === NONE ? NO_COMPONENT : id), i));
  const other = mk('__other', 'Other', null);
  for (const b of dated) {
    const w = at.get(monday(b.created!))!;
    const mine = by === 'product' ? [b.project] : compIds(b);
    const hit = named.filter((s) => mine.includes(s.id));
    for (const s of hit) inc(s, w);
    if (!hit.length) inc(other, w);
  }
  return { weeks, series: [...named.filter((s) => s.total > 0), ...(other.total ? [other] : [])] };
}

/** by sprint, the parts that add up to all reported bugs: still open + done (for stacked bars and the pie;
 *  "Still open" keeps the slot it has on the line chart) */
export function statusTrend(bugs: RelCustomerBug[], from: string, to: string): BugTrend {
  const weeks = weekStarts(from, to), at = new Map(weeks.map((w, i) => [w, i]));
  const open: TrendSeries = { id: 'open', label: 'Still open', slot: 1, values: weeks.map(() => 0), total: 0 };
  const done: TrendSeries = { id: 'done', label: 'Done', slot: 2, values: weeks.map(() => 0), total: 0 };
  for (const b of bugs) {
    const w = b.created ? at.get(monday(b.created)) : undefined;
    if (w === undefined) continue;
    const s = b.cat === 'done' ? done : open;
    s.values[w]++; s.total++;
  }
  return { weeks, series: [open, done].filter((s) => s.total > 0) };
}

// ── the overall Bugs widget, recounted from filtered rows ──

export interface LineCount { total: number; customer: number; snyk: number; internal: number; open: number; customerOpen: number }
/** jql = the exact bugs as `key in (…)`, null when too many for one search */
export interface FilteredLine extends LineCount { product: string; project: string; jql: string | null; components: (LineCount & { name: string; jql: string | null })[]; error: string | null; incomplete: boolean }

const zeroCount = (): LineCount => ({ total: 0, customer: 0, snyk: 0, internal: 0, open: 0, customerOpen: 0 });
function addRow(c: LineCount, b: RelCustomerBug) {
  const kind = b.kind ?? 'customer', open = b.cat !== 'done';
  c.total++; c[kind]++;
  if (open) { c.open++; if (kind === 'customer') c.customerOpen++; }
}

/** per product line (in the lines' order, errors kept), then per component (only `onlyComponents` when given) */
export function bugLines(rows: RelCustomerBug[], lines: { product: string; project: string; error: string | null; incomplete: boolean }[], onlyComponents: string[] = []): FilteredLine[] {
  return lines.map((l) => {
    const mine = rows.filter((b) => b.project === l.project), c = zeroCount();
    const comps = new Map<string, { c: LineCount; rows: RelCustomerBug[]; name: string }>();
    for (const b of mine) {
      addRow(c, b);
      for (const id of compIds(b)) {
        if (onlyComponents.length && !onlyComponents.includes(id)) continue;
        if (!comps.has(id)) comps.set(id, { c: zeroCount(), rows: [], name: id === NONE ? NO_COMPONENT : id });
        const g = comps.get(id)!; addRow(g.c, b); g.rows.push(b);
      }
    }
    const components = [...comps.entries()].map(([id, g]) => ({ ...g.c, name: g.name, jql: keysJql(g.rows), none: id === NONE }))
      .sort((a, b) => Number(a.none) - Number(b.none) || b.total - a.total || a.name.localeCompare(b.name))
      .map(({ none: _n, ...x }) => x);
    return { product: l.product, project: l.project, ...c, jql: keysJql(mine), components, error: l.error, incomplete: l.incomplete };
  });
}
