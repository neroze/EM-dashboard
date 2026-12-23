// The Guardsix Release Schedule (Confluence page 4799267521) → one row per
// release, and the two-month view on top of it. The page HTML is parsed here
// with the browser's DOMParser; everything after parsing is pure.
//
// Rules (Release Schedule Dashboard spec):
//  - every table whose header row has a cell starting "Product" is read, by
//    header text, never by position; tables without Product or Release date are skipped
//  - struck-through content (s / del / strike / line-through) is removed first
//  - rows without a product or version (vacation markers) are skipped
//  - release date = the LAST date chip (time[datetime]) left in the cell
//  - in view = this month + next by default, or last month too (viewer's clock), de-duplicated across quarter tables

export interface ScheduleRow {
  row: number; product: string; sprint: string; deployment: string; version: string;
  release_date: string; // YYYY-MM-DD, '' when none
  status: string;
  /** Jira issue keys linked anywhere in the row (Jira macros, /browse/ links), page order */
  jira: string[];
}
export type Which = 'last' | 'this' | 'next';
export type MonthWin = Record<Which, string>;
/** the months the view shows by default */
export const DEFAULT_MONTHS: Which[] = ['this', 'next'];
export interface UpcomingRow extends ScheduleRow { which: Which; month: string /* YYYY-MM */ }
export interface MonthTotal { which: Which; month: string; releases: number; shipped: number; to_ship: number }

type Col = 'product' | 'sprint' | 'deployment' | 'version' | 'date' | 'status';
const ZW = /[​-‍⁠﻿]/g;
const clean = (s: string | null | undefined) => (s ?? '').replace(ZW, '').replace(/\s+/g, ' ').trim();

/** which column a header cell is (case-insensitive, zero-width spaces ignored) */
export function columnOf(header: string): Col | null {
  const h = clean(header).toLowerCase();
  if (h.startsWith('product')) return 'product';
  if (h.startsWith('sprint')) return 'sprint';
  if (h.includes('release date')) return 'date';
  if (h.includes('cloud') || h.includes('on-prem')) return 'deployment';
  if (h.startsWith('version')) return 'version';
  if (h.startsWith('status')) return 'status';
  return null;
}

/** a table as a grid: rowspan / colspan cells repeated in every slot they cover */
function grid(table: HTMLTableElement): Element[][] {
  const out: Element[][] = [];
  Array.from(table.rows).forEach((tr, r) => {
    out[r] ??= [];
    let c = 0;
    for (const cell of Array.from(tr.cells)) {
      while (out[r][c]) c++;
      const rs = Math.max(1, Math.min(cell.rowSpan || 1, 200)), cs = Math.max(1, Math.min(cell.colSpan || 1, 50));
      for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) (out[r + i] ??= [])[c + j] = cell;
      c += cs;
    }
  });
  return out;
}

const STRUCK = 's, del, strike, [style*="line-through"]';

/** the page HTML → one row per release, in page order */
export function parseSchedule(html: string, parser: { parseFromString(s: string, t: 'text/html'): Document } = new DOMParser()): ScheduleRow[] {
  const doc = parser.parseFromString(html, 'text/html');
  const rows: ScheduleRow[] = [];
  for (const table of Array.from(doc.querySelectorAll('table'))) {
    // struck-through content is gone before any cell is read (old dates, old versions)
    table.querySelectorAll(STRUCK).forEach((x) => x.remove());
    const g = grid(table as HTMLTableElement);
    const h = g.findIndex((r) => r.some((c) => c && clean(c.textContent).toLowerCase().startsWith('product')));
    if (h < 0) continue;
    const cols: Partial<Record<Col, number>> = {};
    g[h].forEach((c, i) => { const k = c ? columnOf(c.textContent ?? '') : null; if (k && cols[k] === undefined) cols[k] = i; });
    if (cols.product === undefined || cols.date === undefined) continue;
    for (const r of g.slice(h + 1)) {
      const at = (k: Col) => (cols[k] === undefined ? undefined : r[cols[k]!]);
      const text = (k: Col) => clean(at(k)?.textContent);
      const cells = [...new Set(r.filter(Boolean))];
      const jira = jiraKeysIn(cells);
      // a Jira macro in a cell renders its key as text: read the cell without it
      const bare = (k: Col) => jira.reduce((t, key) => t.replace(new RegExp(`\\b${key}\\b`, 'gi'), ' '), text(k)).replace(/\s+/g, ' ').trim();
      const product = bare('product'), version = bare('version');
      // a full-width note row ("Vacation …") spans product and version: not a release
      if (!product || !version || at('product') === at('version')) continue;
      const chips = Array.from(at('date')?.querySelectorAll('time[datetime]') ?? []);
      const last = chips.length ? chips[chips.length - 1].getAttribute('datetime') ?? '' : '';
      rows.push({
        row: rows.length + 1, product, version,
        sprint: bare('sprint'), deployment: bare('deployment'), status: bare('status'), jira,
        release_date: /^\d{4}-\d{2}-\d{2}/.test(last) ? last.slice(0, 10) : '',
      });
    }
  }
  return rows;
}

const KEY = /^[A-Z][A-Z0-9_]{1,9}-\d{1,7}$/;
/** Jira keys in some cells: the Jira issue macro's data-jira-key, then any …/browse/KEY link */
function jiraKeysIn(cells: Element[]): string[] {
  const out = new Set<string>();
  for (const c of cells) {
    c.querySelectorAll('[data-jira-key]').forEach((x) => { const k = (x.getAttribute('data-jira-key') ?? '').trim().toUpperCase(); if (KEY.test(k)) out.add(k); });
    c.querySelectorAll('a[href*="/browse/"]').forEach((x) => { const m = /\/browse\/([A-Za-z][A-Za-z0-9_]{1,9}-\d{1,7})(?![\w-])/.exec(x.getAttribute('href') ?? ''); if (m) out.add(m[1].toUpperCase()); });
  }
  return [...out];
}

/** the Jira project of a product as the page names it ("Logpoint", "Fleet 2", "LPA (Centralized)"): whole-word match on a
 *  product line's name or one of its aliases; the longest name that matches wins ("Logpoint Agent" → EDR, not "Logpoint" → LP) */
export function projectOf(product: string, products: readonly { name: string; project: string; aliases?: readonly string[] }[]): string | null {
  if (isPlugin(product)) return null; // "Plugins / Logpoint …" is a plugin, not the product line
  const p = product.toLowerCase();
  const exact = products.find((x) => p.trim() === x.project.toLowerCase());
  if (exact) return exact.project;
  const names = products.flatMap((x) => [x.name, ...(x.aliases ?? [])].map((name) => ({ name: name.toLowerCase(), project: x.project })))
    .sort((a, b) => b.name.length - a.name.length);
  for (const x of names) {
    const n = x.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^a-z0-9])${n}([^a-z0-9]|$)`).test(p)) return x.project;
  }
  return null;
}

/** how an epic summary may write a version: Jira's search keeps "v1.15" as one word, so "1.15" never finds it.
 *  "1.15.0" → 1.15.0, v1.15.0, 1.15, v1.15 (trailing ".0"s dropped); "v2.3" → v2.3, 2.3 */
export function versionForms(version: string): string[] {
  const bare = version.trim().replace(/^v(?=\d)/i, '');
  if (!/^\d+(\.\d+)*$/.test(bare)) return [version.trim()];
  const short = bare.replace(/(\.0)+$/, '');
  return [...new Set([bare, 'v' + bare, ...(short.includes('.') ? [short, 'v' + short] : [])])];
}

/** where a schedule row opens in Jira: its own linked issue, else a search for the release epic
 *  (an Epic whose summary names the version, in the product's project; across projects by name when unknown) */
export function releaseJiraLink(r: Pick<ScheduleRow, 'product' | 'version' | 'jira'>, site: string, products: { name: string; project: string }[]): { url: string; key: string | null; jql: string | null } {
  if (r.jira.length) return { url: `https://${site}/browse/${r.jira[0]}`, key: r.jira[0], jql: null };
  const q = (s: string) => `"\\"${s.replace(/["\\]/g, ' ').trim()}\\""`;
  const proj = projectOf(r.product, products);
  const ver = `(${versionForms(r.version).map((v) => `summary ~ ${q(v)}`).join(' OR ')})`;
  const jql = proj
    ? `project = ${proj} AND issuetype = Epic AND ${ver} ORDER BY created DESC`
    : `issuetype = Epic AND summary ~ ${q(isPlugin(r.product) ? pluginName(r.product) : r.product)} AND ${ver} ORDER BY created DESC`;
  return { url: `https://${site}/issues/?jql=${encodeURIComponent(jql)}`, key: null, jql };
}

/** YYYY-MM of last month, this month and the next, from a local clock */
export function monthWindow(now = new Date()): MonthWin {
  const ym = (y: number, m: number) => { const d = new Date(y, m, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const y = now.getFullYear(), m = now.getMonth();
  return { last: ym(y, m - 1), this: ym(y, m), next: ym(y, m + 1) };
}

/** releases in the given months (this + next by default): de-duplicated, labelled, blanks filled, by date then product */
export function upcoming(rows: ScheduleRow[], win: MonthWin, months: Which[] = DEFAULT_MONTHS): UpcomingRow[] {
  const seen = new Map<string, UpcomingRow>();
  const out: UpcomingRow[] = [];
  for (const r of rows) {
    const month = r.release_date.slice(0, 7);
    const which = months.find((w) => win[w] === month) ?? null;
    if (!which) continue;
    const key = [r.product, r.deployment, r.version, r.release_date].join('|').toLowerCase();
    const kept = seen.get(key);
    if (kept) { kept.jira = [...new Set([...kept.jira, ...r.jira])]; continue; } // a copy in another table may carry the Jira link
    const row = { ...r, which, month, sprint: r.sprint || 'No sprint set', status: r.status || 'Scheduled' };
    seen.set(key, row);
    out.push(row);
  }
  return out.sort((a, b) => a.release_date.localeCompare(b.release_date) || a.product.localeCompare(b.product));
}

/** the sprint in progress on `today` (else the next to start), from the sprint calendar */
export function currentSprint<S extends { name: string; startDate: string; endDate: string }>(sprints: S[], today: string): S | null {
  const sorted = [...sprints].filter((s) => s.startDate && s.endDate).sort((a, b) => a.startDate.localeCompare(b.startDate));
  return sorted.find((s) => s.startDate <= today && today <= s.endDate) ?? sorted.find((s) => s.startDate > today) ?? null;
}

export type SprintRelease = ScheduleRow & { daysAway: number };
/** releases dated inside [from, to] (a sprint can cross a month, so this reads every row,
 *  not only the two-month window): same de-duplication and blanks as upcoming, by date then product */
export function releasesBetween(rows: ScheduleRow[], from: string, to: string, today: string): SprintRelease[] {
  const seen = new Map<string, SprintRelease>();
  const out: SprintRelease[] = [];
  const day = (d: string) => Date.parse(d + 'T00:00:00Z');
  for (const r of rows) {
    if (!r.release_date || r.release_date < from || r.release_date > to) continue;
    const key = [r.product, r.deployment, r.version, r.release_date].join('|').toLowerCase();
    const kept = seen.get(key);
    if (kept) { kept.jira = [...new Set([...kept.jira, ...r.jira])]; continue; }
    const row = { ...r, sprint: r.sprint || 'No sprint set', status: r.status || 'Scheduled', daysAway: Math.round((day(r.release_date) - day(today)) / 864e5) };
    seen.set(key, row);
    out.push(row);
  }
  return out.sort((a, b) => a.release_date.localeCompare(b.release_date) || a.product.localeCompare(b.product));
}

export const isShipped = (status: string) => status.toLowerCase().includes('released');

/** one row per month in view, in calendar order, even when a month is empty */
export function monthTotals(up: UpcomingRow[], win: MonthWin, months: Which[] = DEFAULT_MONTHS): MonthTotal[] {
  return (['last', 'this', 'next'] as Which[]).filter((w) => months.includes(w)).map((which) => {
    const m = up.filter((r) => r.which === which);
    const shipped = m.filter((r) => isShipped(r.status)).length;
    return { which, month: win[which], releases: m.length, shipped, to_ship: m.length - shipped };
  });
}

/** status pill tone */
export function statusTone(status: string): 'ok' | 'warn' | 'bad' | 'neutral' {
  const s = status.toLowerCase();
  if (s.includes('released') || s.includes('completed')) return 'ok';
  if (s.includes('progress')) return 'warn';
  if (s.includes('cancel') || s.includes('halt')) return 'bad';
  return 'neutral';
}

/** products in view: by earliest release date, then name */
export function byProduct(up: UpcomingRow[]): { product: string; rows: UpcomingRow[] }[] {
  const m = new Map<string, UpcomingRow[]>();
  for (const r of up) m.set(r.product, [...(m.get(r.product) ?? []), r]);
  return [...m.entries()].map(([product, rows]) => ({ product, rows: [...rows].sort((a, b) => a.release_date.localeCompare(b.release_date)) }))
    .sort((a, b) => a.rows[0].release_date.localeCompare(b.rows[0].release_date) || a.product.localeCompare(b.product));
}

/** a plugin release: the page names them "Plugins / Unix", "Plugin - Threat Intelligence", … */
export const isPlugin = (product: string) => /^\s*plugins?\b/i.test(product);
/** "Plugins / Threat Intelligence" → "Threat Intelligence" (a bare "Plugins" stays as is) */
export const pluginName = (product: string) => product.replace(/^\s*plugins?\s*[/:\-–—|]\s*/i, '').trim() || product.trim();

export interface StatusCounts {
  /** statuses present, upper-cased: to-do first, then in progress, released, cancelled */
  statuses: string[];
  /** one row per product (every plugin counts under "Plugins"), most releases first */
  rows: { product: string; total: number; counts: Record<string, number> }[];
  totals: Record<string, number>;
}

/** release counts by status, grouped by product: what a month widget shows under its count */
export function statusByProduct(rows: { product: string; status: string }[]): StatusCounts {
  const TONE_ORDER = { neutral: 0, warn: 1, ok: 2, bad: 3 };
  const by = new Map<string, Record<string, number>>(), totals: Record<string, number> = {};
  for (const r of rows) {
    const p = isPlugin(r.product) ? 'Plugins' : r.product.trim();
    const s = (r.status.trim() || 'Scheduled').toUpperCase();
    const c = by.get(p) ?? {};
    c[s] = (c[s] ?? 0) + 1; totals[s] = (totals[s] ?? 0) + 1;
    by.set(p, c);
  }
  const statuses = Object.keys(totals).sort((a, b) => TONE_ORDER[statusTone(a)] - TONE_ORDER[statusTone(b)] || a.localeCompare(b));
  const out = [...by.entries()].map(([product, counts]) => ({ product, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total || a.product.localeCompare(b.product));
  return { statuses, rows: out, totals };
}
