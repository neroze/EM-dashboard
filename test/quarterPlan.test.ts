// Quarterly capacity planning — the requirement's acceptance criteria, plus
// the quarter / estimate / linking rules. Pure modules only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyJiraEstimates, projectSourceChanges, cleanPlanSettings, effectiveEstimate, linkBlocked, PLAN_DEFAULTS, personCapacity, quarterSprints, quarterView, riskOf,
  type PlanEpic, type PlanLeaveDay, type PlanProject, type PlanSprint,
} from '../backend/domain/quarterPlan.ts';

const S = PLAN_DEFAULTS;
/** n back-to-back 2-week sprints (Fri → Thu, 10 weekdays each) named for Q4 2026 */
function cal(n: number, q = 'Q4 2026', first = '2026-10-02'): PlanSprint[] {
  return Array.from({ length: n }, (_, i) => {
    const start = new Date(Date.parse(first) + i * 14 * 864e5).toISOString().slice(0, 10);
    const end = new Date(Date.parse(first) + (i * 14 + 13) * 864e5).toISOString().slice(0, 10);
    return { name: `${q} Sprint ${i + 1}`, startDate: start, endDate: end };
  });
}
const day = (personId: string, d: string, fraction = 1, pending = false): PlanLeaveDay => ({ personId, day: d, fraction, pending });
const epic = (key: string, jiraDays: number | null, manualDays: number | null = null, fetched = true): PlanEpic =>
  ({ key, summary: key, status: 'To Do', done: false, jiraDays, manualDays, fetchedAt: fetched ? '2026-12-01T00:00:00Z' : null });
const proj = (id: string, epics: string[], members: [string, number][], quarter = '2026-Q4'): PlanProject =>
  ({ id, quarter, name: id.toUpperCase(), epics, members: members.map(([personId, pct]) => ({ personId, name: personId, pct })) });
const people = [{ id: 'a', name: 'Person A', team: 'T' }, { id: 'b', name: 'Person B', team: 'T' }];
// 5 leave days in sprint 1 (Mon 5 – Fri 9 Oct 2026)
const fiveDays = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'];

test('AC1: 6 sprints, 5 days leave → 60 total, 44 actual; 50% → 22 project days', () => {
  const c = personCapacity('a', cal(6), fiveDays.map((d) => day('a', d)), S);
  assert.equal(c.total, 60);
  assert.equal(c.leave, 5);
  assert.equal(c.actual, 44);
  const v = quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(6), projects: [proj('p', [], [['a', 50]])], epics: {}, people, leave: fiveDays.map((d) => day('a', d)) });
  assert.equal(v.projects[0].capacity, 22);
  assert.equal(v.people[0].unallocated, 22);
  // capped ignores leave: 60 × 0.8 = 48 → capped at 44, minus 22 allocated
  assert.deepEqual([v.people[0].capped, v.people[0].unallocatedCapped], [44, 22]);
  // 10 days of leave: actual drops to 40, capped stays 44
  const v10 = quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(6), projects: [proj('p', [], [['a', 50]])], epics: {}, people,
    leave: [...fiveDays, '2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23'].map((d) => day('a', d)) });
  assert.deepEqual([v10.people[0].actual, v10.people[0].capped, v10.people[0].allocated, v10.people[0].unallocatedCapped], [40, 44, 20, 24]);
});

test('AC2: 7 sprints, no leave → 56 actual', () => {
  assert.equal(personCapacity('a', cal(7), [], S).actual, 56);
  // 56 d actual is capped at 44; 50% allocated = 28 d, leaving 16 of the capped 44
  const v = quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(7), projects: [proj('p', [], [['a', 50]])], epics: {}, people, leave: [] });
  assert.deepEqual([v.people[0].actual, v.people[0].capped, v.people[0].allocated, v.people[0].unallocated, v.people[0].unallocatedCapped], [56, 44, 28, 28, 16]);
});

test('AC3: pending leave reduces capacity like approved leave', () => {
  const approved = personCapacity('a', cal(6), fiveDays.map((d) => day('a', d)), S);
  const pending = personCapacity('a', cal(6), fiveDays.map((d) => day('a', d, 1, true)), S);
  assert.equal(pending.actual, approved.actual);
  assert.equal(pending.pending, 5);
  assert.ok(pending.sprints[0].leaveDates.every((x) => x.pending));
});

test('half days, weekends and days outside the sprints', () => {
  const c = personCapacity('a', cal(6), [day('a', '2026-10-05', 0.5), day('a', '2026-10-10'), day('a', '2026-10-01'), day('a', '2027-03-01')], S);
  assert.equal(c.leave, 0.5); // Sat 10 Oct, 1 Oct (before sprint 1) and March don't count
  assert.equal(c.sprints[0].capacity, 7.6); // (10 − 0.5) × 0.8
});

test('AC4: manual estimate until Jira has one; then replaced and logged', () => {
  const p = proj('p', ['E-1'], [['a', 100]]);
  let epics: Record<string, PlanEpic> = { 'E-1': { ...epic('E-1', null), manualDays: 10 } };
  assert.deepEqual(effectiveEstimate(epics['E-1']), { days: 10, source: 'manual' });
  // capacity 6 sprints × 8 = 48: 10 d green, 50 d red
  const risks = (e: Record<string, PlanEpic>) => new Map(quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(6), projects: [p], epics: e, people, leave: [] }).projects.map((x) => [x.id, x.risk]));
  const r = applyJiraEstimates(epics, { 'E-1': { summary: 'E-1', status: 'To Do', done: false, jiraDays: 50 } }, () => p, risks, '2026-12-07T10:00:00Z');
  epics = r.epics;
  assert.equal(epics['E-1'].manualDays, null);
  assert.deepEqual(effectiveEstimate(epics['E-1']), { days: 50, source: 'jira' });
  assert.equal(r.changes.length, 1);
  const c = r.changes[0];
  assert.deepEqual([c.from, c.fromSource, c.to, c.toSource, c.diff, c.diffPct], [10, 'manual', 50, 'jira', 40, 4]);
  assert.deepEqual([c.riskBefore, c.riskAfter, c.statusChanged], ['green', 'red', true]);
  const v = quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(6), projects: [p], epics, people, leave: [], changes: r.changes });
  assert.ok(v.flags.some((f) => f.kind === 'estimate-change' && f.epicKey === 'E-1'));
  // same estimate again: nothing logged
  assert.equal(applyJiraEstimates(epics, { 'E-1': { summary: 'E-1', status: 'To Do', done: false, jiraDays: 50 } }, () => p, risks, '2026-12-08T10:00:00Z').changes.length, 0);
  // a Jira → Jira re-estimate is logged too
  assert.equal(applyJiraEstimates(epics, { 'E-1': { summary: 'E-1', status: 'To Do', done: false, jiraDays: 40 } }, () => p, risks, '2026-12-08T10:00:00Z').changes[0].fromSource, 'jira');
});

test('the first fetch of a new link is not a change', () => {
  const p = proj('p', ['E-1'], [['a', 100]]);
  const r = applyJiraEstimates({}, { 'E-1': { summary: 'E-1', status: '', done: false, jiraDays: 5 } }, () => p, () => new Map(), '2026-12-07T10:00:00Z');
  assert.equal(r.changes.length, 0);
});

test('AC5: an unestimated epic is flagged and not counted as 0', () => {
  const v = quarterView({
    quarter: '2026-Q4', settings: S, calendar: cal(6), people, leave: [],
    projects: [proj('p', ['E-1', 'E-2', 'E-3'], [['a', 100]])],
    epics: { 'E-1': epic('E-1', 20), 'E-2': epic('E-2', null, 5), 'E-3': epic('E-3', 0) },
  });
  const p = v.projects[0];
  assert.equal(p.estimate, 25);
  assert.equal(p.jiraEstimate, 20);
  assert.equal(p.manualEstimate, 5);
  assert.equal(p.unestimated, 1);
  assert.equal(p.epics.find((e) => e.key === 'E-3')!.days, null);
  assert.ok(v.flags.some((f) => f.kind === 'unestimated' && f.epicKey === 'E-3'));
  assert.equal(v.team.unestimated, 1);
});

test('AC6: 60% + 50% → over-allocated', () => {
  const v = quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(6), epics: {}, people, leave: [],
    projects: [proj('p', [], [['a', 60]]), proj('q', [], [['a', 50]])] });
  const a = v.people.find((x) => x.id === 'a')!;
  assert.equal(a.allocPct, 110);
  assert.ok(a.overAllocated);
  assert.equal(a.unallocated, -4.8); // 48 actual − 52.8 allocated
  assert.ok(v.flags.some((f) => f.kind === 'over-allocated' && f.personId === 'a'));
});

test('AC7: an epic in another project is blocked, in any quarter', () => {
  const ps = [proj('p', ['E-1'], [], '2026-Q4'), proj('q', [], [], '2027-Q1'), proj('r', [], [], '2026-Q4')];
  assert.match(linkBlocked('E-1', 'q', ps)!, /Q4 2026/);
  assert.match(linkBlocked('E-1', 'r', ps)!, /this quarter/);
  assert.equal(linkBlocked('E-1', 'p', ps), null);
  assert.equal(linkBlocked('E-2', 'q', ps), null);
});

test('AC8: leave by sprint adds up to the quarter total', () => {
  const leave = [...fiveDays.map((d) => day('a', d)), day('a', '2026-11-02', 0.5, true), day('a', '2026-12-28'), day('a', '2027-01-05')];
  const c = personCapacity('a', cal(7), leave, S);
  assert.equal(c.leave, 7.5); // Jan 5 is in Q4 Sprint 7
  assert.equal(c.sprints.reduce((s, x) => s + x.leave, 0), c.leave);
});

test('fit: gap, load and risk bands (green < 85%, amber ≤ 100%, red above)', () => {
  assert.equal(riskOf(0.84, S), 'green');
  assert.equal(riskOf(0.85, S), 'amber');
  assert.equal(riskOf(1, S), 'amber');
  assert.equal(riskOf(1.01, S), 'red');
  assert.equal(riskOf(null, S), 'red');
  const v = quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(6), people, leave: [],
    projects: [proj('p', ['E-1'], [['a', 50], ['b', 50]])], epics: { 'E-1': epic('E-1', 44) } });
  const p = v.projects[0];
  assert.deepEqual([p.capacity, p.gap, p.load, p.risk], [48, 4, 0.9167, 'amber']);
  assert.equal(v.team.actual, 96);
  assert.equal(v.team.load, 0.4583);
  assert.deepEqual([v.team.projects, v.team.projectCapacity, v.team.gap, v.team.projectLoad, v.team.projectRisk], [1, 48, 4, 0.9167, 'amber']);
  assert.ok(v.flags.some((f) => f.kind === 'at-risk'));
});

test('sprint dip: a project losing more than X% of a sprint to leave', () => {
  const v = quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(6), people, epics: {},
    projects: [proj('p', [], [['a', 100], ['b', 100]])], leave: fiveDays.map((d) => day('a', d)) });
  const s1 = v.projects[0].sprints[0];
  assert.deepEqual([s1.baseline, s1.capacity, s1.lossPct, s1.dip], [16, 12, 0.25, false]); // exactly 25%: not more than
  const v2 = quarterView({ quarter: '2026-Q4', settings: { ...S, dipPct: 0.2 }, calendar: cal(6), people, epics: {},
    projects: [proj('p', [], [['a', 100], ['b', 100]])], leave: fiveDays.map((d) => day('a', d)) });
  assert.ok(v2.flags.some((f) => f.kind === 'sprint-dip' && f.sprint === 'Q4 2026 Sprint 1'));
});

test('quarter sprints: named ones (Jan days stay in Q4); planned 2-week sprints when the calendar has none', () => {
  const c = cal(7);
  assert.equal(quarterSprints('2026-Q4', c).length, 7);
  assert.equal(quarterSprints('2026-Q4', c)[6].endDate, '2027-01-07');
  const q1 = quarterSprints('2027-Q1', c);
  assert.equal(q1[0].startDate, '2027-01-08');
  assert.ok(q1.every((s) => s.planned));
  assert.equal(q1.length, 6);
});

test('settings are cleaned', () => {
  assert.deepEqual(cleanPlanSettings({}), PLAN_DEFAULTS);
  assert.equal(cleanPlanSettings({ capDays: 50 }).capDays, 50);
  assert.equal(cleanPlanSettings({ focus: 2 }).focus, 0.8);
  assert.equal(cleanPlanSettings({ greenBelow: 1.2, redAbove: 0.9 }).greenBelow, 0.9);
});

test('high-level project estimate: used until a linked epic has an estimate, then replaced (and kept)', () => {
  const view = (p: PlanProject, epics: Record<string, PlanEpic>) =>
    quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(6), projects: [p], epics, people, leave: [] });
  // no epics yet: the high-level figure is the estimate (48 d capacity)
  const p0 = { ...proj('p', [], [['a', 100]]), estimateDays: 30 };
  let f = view(p0, {}).projects[0];
  assert.deepEqual([f.estimate, f.estimateSource, f.highLevelInUse, f.risk], [30, 'project', true, 'green']);
  assert.equal(view(p0, {}).team.highLevelEstimate, 30);
  // an unestimated epic linked: still the high-level figure
  const p1 = { ...p0, epics: ['E-1'] };
  f = view(p1, { 'E-1': epic('E-1', null) }).projects[0];
  assert.deepEqual([f.estimate, f.estimateSource, f.unestimated], [30, 'project', 1]);
  // the epic gets an estimate: epics replace the high-level figure, which is kept
  const after = view(p1, { 'E-1': epic('E-1', 50) }).projects[0];
  assert.deepEqual([after.estimate, after.estimateSource, after.highLevelInUse, after.highLevel, after.risk], [50, 'epics', false, 30, 'red']);
  const log = projectSourceChanges([f], [after], '2026-Q4', '2026-12-07T10:00:00Z');
  assert.equal(log.length, 1);
  assert.deepEqual([log[0].kind, log[0].from, log[0].to, log[0].diff, log[0].riskBefore, log[0].riskAfter, log[0].statusChanged], ['project', 30, 50, 20, 'green', 'red', true]);
  // nothing switched: nothing logged
  assert.equal(projectSourceChanges([after], [after], '2026-Q4', '2026-12-07T10:00:00Z').length, 0);
});

test('a project with no estimate at all is flagged', () => {
  const v = quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(6), projects: [proj('p', [], [['a', 100]])], epics: {}, people, leave: [] });
  assert.equal(v.projects[0].estimateSource, null);
  assert.equal(v.team.unestimatedProjects, 1);
  assert.ok(v.flags.some((x) => x.kind === 'unestimated' && x.projectId === 'p' && !x.epicKey));
});

test('work with no one assigned is flagged unstaffed, not over capacity', () => {
  const p = { ...proj('p', [], []), estimateDays: 12 };
  const v = quarterView({ quarter: '2026-Q4', settings: S, calendar: cal(6), projects: [p], epics: {}, people, leave: [] });
  const f = v.projects[0];
  assert.deepEqual([f.estimate, f.capacity, f.gap, f.load], [12, 0, -12, null]);
  assert.ok(v.flags.some((x) => x.kind === 'unstaffed' && x.projectId === 'p' && /no one assigned/.test(x.text)));
  assert.ok(!v.flags.some((x) => x.kind === 'over-capacity'));
});
