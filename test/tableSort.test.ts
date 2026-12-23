import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextSort, sortRows } from '../src/tableSort.ts';

const rows = [
  { k: 'LP-10', n: 2, v: 'v6.10.0' }, { k: 'LP-9', n: 5, v: '' }, { k: 'LP-100', n: 2, v: 'v6.9.1' }, { k: 'LP-1', n: null as number | null, v: 'v6.2' },
];

test('sortRows: numbers both ways, stable on ties, empty values always last', () => {
  assert.deepEqual(sortRows(rows, (r) => r.n, 'desc').map((r) => r.k), ['LP-9', 'LP-10', 'LP-100', 'LP-1']);
  assert.deepEqual(sortRows(rows, (r) => r.n, 'asc').map((r) => r.k), ['LP-10', 'LP-100', 'LP-9', 'LP-1']);
});

test('sortRows: text sorts naturally (LP-9 before LP-10, v6.9 before v6.10), blanks last', () => {
  assert.deepEqual(sortRows(rows, (r) => r.k, 'asc').map((r) => r.k), ['LP-1', 'LP-9', 'LP-10', 'LP-100']);
  assert.deepEqual(sortRows(rows, (r) => r.v || null, 'asc').map((r) => r.v), ['v6.2', 'v6.9.1', 'v6.10.0', '']);
  assert.deepEqual(sortRows(rows, (r) => r.v || null, 'desc').map((r) => r.v), ['v6.10.0', 'v6.9.1', 'v6.2', '']);
});

test('sortRows leaves its input alone', () => {
  const before = rows.map((r) => r.k);
  sortRows(rows, (r) => r.k, 'desc');
  assert.deepEqual(rows.map((r) => r.k), before);
});

test('nextSort: natural direction first, then reversed, then the table’s own order', () => {
  assert.deepEqual(nextSort(null, 'burned', true), { key: 'burned', dir: 'desc' });
  assert.deepEqual(nextSort({ key: 'burned', dir: 'desc' }, 'burned', true), { key: 'burned', dir: 'asc' });
  assert.equal(nextSort({ key: 'burned', dir: 'asc' }, 'burned', true), null);
  assert.deepEqual(nextSort(null, 'name', false), { key: 'name', dir: 'asc' });
  assert.deepEqual(nextSort({ key: 'name', dir: 'asc' }, 'name', false), { key: 'name', dir: 'desc' });
  assert.deepEqual(nextSort({ key: 'name', dir: 'desc' }, 'burned', true), { key: 'burned', dir: 'desc' });
});
