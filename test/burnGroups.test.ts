import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quarterBurn, NO_ASSIGNEE } from '../backend/domain/release.ts';
import { assigneesFor } from '../src/burnGroups.ts';

const H = 3600, Q = { from: '2026-10-01', to: '2026-12-31' };
const ep = (key: string, project: string) => ({ key, summary: key, status: 'Open', cat: 'todo' as const, created: null, dueDate: null, product: project, project });
const task = (parent: string, person: string | null, team: string, origH: number, done = true) =>
  ({ parent, cat: done ? 'done' as const : 'todo' as const, origSec: origH * H, remSec: done ? 0 : origH * H, spentSec: null, team, person });

const burn = quarterBurn([ep('LP-1', 'LP'), ep('COS-1', 'COS')], [
  task('LP-1', 'Ana', 'SOC', 12), task('LP-1', 'Ben', 'ARBD', 6), task('COS-1', 'Ana', 'SOC', 6),
  task('COS-1', null, 'No assignee', 6), task('COS-1', 'Ben', 'ARBD', 6, false),
], Q);

test('quarterBurn: per assignee, most burned first, unassigned last, split by release', () => {
  assert.deepEqual(burn.assignees.map((a) => [a.name, a.team, a.burnedD, a.tasks]), [['Ana', 'SOC', 3, 2], ['Ben', 'ARBD', 1, 2], [NO_ASSIGNEE, 'No assignee', 1, 1]]);
  assert.deepEqual(burn.assignees[0].releases.map((r) => [r.key, r.burnedD]), [['LP-1', 2], ['COS-1', 1]]);
  // every task is counted once: the assignees add up to the total
  assert.equal(burn.assignees.reduce((n, a) => n + a.burnedD, 0), burn.total.burnedD);
});

test('assigneesFor keeps to one product line, re-totals, and drops people with nothing there', () => {
  const cos = assigneesFor(burn.assignees, (r) => r.project === 'COS');
  assert.deepEqual(cos.map((a) => [a.name, a.releases, a.burnedD, a.done, a.tasks]), [['Ana', 1, 1, 1, 1], ['Ben', 1, 0, 0, 1], [NO_ASSIGNEE, 1, 1, 1, 1]]);
  assert.equal(cos.find((a) => a.name === 'Ben')!.burnPct, 0);
  assert.deepEqual(assigneesFor(burn.assignees, () => true, 'ARBD').map((a) => a.name), ['Ben']);
  assert.deepEqual(assigneesFor(burn.assignees, (r) => r.project === 'EDR'), []);
});
