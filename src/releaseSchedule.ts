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
//  - upcoming = this month + next (viewer's clock), de-duplicated across quarter tables

export interface ScheduleRow {
  row: number; product: string; sprint: string; deployment: string; version: string;
  release_date: string; // YYYY-MM-DD, '' when none
  status: string;
}
export type Which = 'this' | 'next';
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
      const product = text('product'), version = text('version');
      // a full-width note row ("Vacation …") spans product and version: not a release
      if (!product || !version || at('product') === at('version')) continue;
      const chips = Array.from(at('date')?.querySelectorAll('time[datetime]') ?? []);
      const last = chips.length ? chips[chips.length - 1].getAttribute('datetime') ?? '' : '';
      rows.push({
        row: rows.length + 1, product, version,
        sprint: text('sprint'), deployment: text('deployment'), status: text('status'),
        release_date: /^\d{4}-\d{2}-\d{2}/.test(last) ? last.slice(0, 10) : '',
      });
    }
  }
  return rows;
}

/** YYYY-MM of this month and the next, from a local clock */
export function monthWindow(now = new Date()): Record<Which, string> {
  const ym = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, '0')}`;
  const y = now.getFullYear(), m = now.getMonth();
  return { this: ym(y, m), next: m === 11 ? ym(y + 1, 0) : ym(y, m + 1) };
}

/** releases this month and next: de-duplicated, labelled, blanks filled, by date then product */
export function upcoming(rows: ScheduleRow[], win: Record<Which, string>): UpcomingRow[] {
  const seen = new Set<string>();
  const out: UpcomingRow[] = [];
  for (const r of rows) {
    const month = r.release_date.slice(0, 7);
    const which: Which | null = month === win.this ? 'this' : month === win.next ? 'next' : null;
    if (!which) continue;
    const key = [r.product, r.deployment, r.version, r.release_date].join('|').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...r, which, month, sprint: r.sprint || 'No sprint set', status: r.status || 'Scheduled' });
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
  const seen = new Set<string>();
  const out: SprintRelease[] = [];
  const day = (d: string) => Date.parse(d + 'T00:00:00Z');
  for (const r of rows) {
    if (!r.release_date || r.release_date < from || r.release_date > to) continue;
    const key = [r.product, r.deployment, r.version, r.release_date].join('|').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...r, sprint: r.sprint || 'No sprint set', status: r.status || 'Scheduled', daysAway: Math.round((day(r.release_date) - day(today)) / 864e5) });
  }
  return out.sort((a, b) => a.release_date.localeCompare(b.release_date) || a.product.localeCompare(b.product));
}

export const isShipped = (status: string) => status.toLowerCase().includes('released');

/** always two rows, this and next, even when a month is empty */
export function monthTotals(up: UpcomingRow[], win: Record<Which, string>): MonthTotal[] {
  return (['this', 'next'] as Which[]).map((which) => {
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
