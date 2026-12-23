// Column sorting for the release dashboard's widget tables. Pure, so it is
// tested on its own; the header buttons and remembered state live in the view.

export type SortDir = 'asc' | 'desc';
export interface SortState { key: string; dir: SortDir }
/** a sort value; null / '' (no value) always sorts last, whichever the direction */
export type SortValue = number | string | null;

const cmpText = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

/** `rows` ordered by `value`, stable (equal values keep their order); empty values last */
export function sortRows<T>(rows: readonly T[], value: (x: T) => SortValue, dir: SortDir): T[] {
  const m = dir === 'asc' ? 1 : -1;
  return rows
    .map((x, i) => ({ x, i, v: value(x) }))
    .sort((a, b) => {
      const ea = a.v === null || a.v === '', eb = b.v === null || b.v === '';
      if (ea || eb) return ea === eb ? a.i - b.i : ea ? 1 : -1;
      const d = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : cmpText(String(a.v), String(b.v));
      return d * m || a.i - b.i;
    })
    .map((r) => r.x);
}

/** a click on a header: a new column starts in its natural direction (numbers high→low, text A→Z),
 *  the same column flips, and a third click goes back to the table's own order (null) */
export function nextSort(cur: SortState | null, key: string, num: boolean): SortState | null {
  const first: SortDir = num ? 'desc' : 'asc';
  if (!cur || cur.key !== key) return { key, dir: first };
  return cur.dir === first ? { key, dir: first === 'asc' ? 'desc' : 'asc' } : null;
}
