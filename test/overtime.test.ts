import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoursBetween, otEntryOf, otMonthsFor, otPeriod, otSummary, projectOvertime, taskText, type OtEntry } from '../backend/domain/overtime.ts';
import { historyOvertime, personSprint, type PersonIssue, type SprintHistory, type SprintRow } from '../backend/domain/sprintReport.ts';

// column names as HR's "Overtime Record (December 2026)" database has them (ids are made up)
const A = '712020:00000000-0000-4000-8000-000000000001', B = '5dc3d0e128be230df5800000';
const row = (o: Partial<Record<string, string>>) => ({
  'OT Date': '', 'OT Task': '', 'Name of Employee': '', 'Type of OT': '', 'Start time': '', 'End Time': '', 'OT in Hours': '', 'Recorded By': '', 'Approved By': '', ...o,
} as Record<string, string>);

test('otPeriod: pay month = 26th of the month before to the 25th, from either title', () => {
  assert.deepEqual(otPeriod('December 2026 (26th November to 25th December)'), { month: '2026-12', from: '2026-11-26', to: '2026-12-25' });
  assert.deepEqual(otPeriod('Overtime Record (Jan 2026)'), { month: '2026-01', from: '2025-12-26', to: '2026-01-25' });
  assert.deepEqual(otPeriod('March 2026 ( 26th Feb to 25th March)'), { month: '2026-03', from: '2026-02-26', to: '2026-03-25' });
  assert.equal(otPeriod('Shift notes'), null);
});

test('otMonthsFor: overlapping months plus later ones that may hold late entries', () => {
  const ms = ['Oct 2026', 'Nov 2026', 'Dec 2026', 'Jan 2027', 'Mar 2027'].map((t) => ({ t, ...otPeriod(t)! }));
  assert.deepEqual(otMonthsFor(ms, '2026-11-20', '2026-12-10').map((m) => m.t), ['Nov 2026', 'Dec 2026', 'Jan 2027']);
});

test('hoursBetween: HHMM, past midnight wraps', () => {
  assert.equal(hoursBetween(1800, 100), 7);
  assert.equal(hoursBetween(1900, 2300), 4);
  assert.equal(hoursBetween(1730, 2000), 2.5);
  assert.equal(hoursBetween(null, 2000), null);
  assert.equal(hoursBetween(1790, 2000), null);
});

test('otEntryOf: reads a row, skips blanks, approval from Approved By, hours from times when blank', () => {
  assert.deepEqual(otEntryOf(row({ 'OT Date': '2026-12-07', 'OT Task': 'Release build', 'Name of Employee': A, 'Type of OT': 'Evening', 'Start time': '1800', 'End Time': '0100', 'OT in Hours': '7', 'Approved By': B })),
    { date: '2026-12-07', person: A, personName: null, start: 1800, end: 100, hours: 7, task: 'Release build', type: 'Evening', approved: true });
  assert.equal(otEntryOf(row({})), null);
  const e = otEntryOf(row({ 'OT Date': '2026-12-08', 'Name of Employee': A, 'Start time': '1700', 'End Time': '2100' }))!;
  assert.equal(e.hours, 4); assert.equal(e.approved, false); assert.equal(e.type, 'Other');
  assert.equal(otEntryOf(row({ 'OT Date': '2026-10-19', 'Name of Employee': B, 'OT in Hours': '-6' }))!.hours, -6); // HR adjustment
});

test('taskText: Jira links become keys', () => {
  assert.deepEqual(taskText('https://logpoint.atlassian.net/jira/browse/LP-79078 '), { text: 'LP-79078', keys: ['LP-79078'] });
  assert.deepEqual(taskText('Perf test: https://logpoint.atlassian.net/browse/LP-78967 ; query LP-78966'), { text: 'Perf test: LP-78967 ; query LP-78966', keys: ['LP-78967', 'LP-78966'] });
});

const E = (date: string, hours: number, o: Partial<OtEntry> = {}): OtEntry => ({ date, hours, person: A, task: 't', type: 'Evening', start: null, end: null, approved: true, ...o });

test('otSummary: one person, inclusive dates, approved vs awaiting, by type', () => {
  const s = otSummary([E('2026-11-27', 4), E('2026-11-29', 11, { type: 'Weekend', approved: false }), E('2026-12-10', 3), E('2026-12-11', 5), E('2026-12-01', 9, { person: B })], A, '2026-11-27', '2026-12-10');
  assert.equal(s.entries, 3); assert.equal(s.hours, 18); assert.equal(s.approved, 7); assert.equal(s.pending, 11); assert.equal(s.days, 3);
  assert.deepEqual(s.byType, [{ type: 'Weekend', hours: 11, entries: 1 }, { type: 'Evening', hours: 7, entries: 2 }]);
});

test('personSprint: overtime in the current sprint and per quarter sprint, outside-sprint OT kept apart', () => {
  const s1 = { id: '1', name: 'S1', start: '2026-11-27', end: '2026-12-10', state: 'closed' }, s2 = { id: '2', name: 'S2', start: '2026-12-11', end: '2026-12-24', state: 'active' };
  const rows: SprintRow[] = [{ name: 'SOCWorkflow_Q4_26Sprint5', id: '1', start: '2026-11-27', end: '2026-12-10', team: 'soc' }, { name: 'SOCWorkflow_Q4_26Sprint6', id: '2', start: '2026-12-11', end: '2026-12-24', team: 'soc' }];
  const issue = (key: string, ref: typeof s1): PersonIssue => ({
    key, project: 'LP', summary: 'x', type: 'Task', isBug: false, status: 'Done', cat: 'done', components: ['Web Configuration'], labels: [],
    assignee: { accountId: A, name: 'Pat', email: null }, origSec: 6 * 3600, remSec: 0, spentSec: 0, container: false, due: null,
    sprintIds: [ref.id], sprintRefs: [ref], resolved: ref.start,
  });
  const ctx = { resolve: () => ({ id: null, name: 'Pat' }), day: () => ({ working: true, out: 0 }) } as any;
  const ot = { person: A, source: { entries: [E('2026-12-01', 4), E('2026-12-15', 5, { approved: false }), E('2026-11-20', 2)], links: [], error: null } };
  const p = personSprint([issue('LP-1', s1), issue('LP-2', s2)], rows, '2026-12-16', ctx, 'Pat', undefined, ot);
  assert.equal(p.overtime?.sprint?.hours, 5);
  assert.equal(p.overtime?.sprint?.pending, 5);
  assert.deepEqual(p.quarter?.sprints.map((s) => s.ot?.hours), [4, 5]);
  assert.equal(p.quarter?.overtime?.total.hours, 9);
  assert.equal(p.quarter?.overtime?.outside.hours, 2); // 20 Nov: in Q4, before sprint 1 — shown apart, not in the total
});

test('historyOvertime: per person, one summary per team sprint, matched by account id', () => {
  const burn = { capacity: 8, committed: 6, burned: 4, carried: 0, burnedPct: 0.5, committedPct: 0.75, tickets: 2, current: false };
  const sprints = [{ name: 'S5', label: 'S5', start: '2026-11-27', end: '2026-12-10' }, { name: 'S6', label: 'S6', start: '2026-12-11', end: '2026-12-24' }];
  const h: SprintHistory = { sprints, people: {
    Ana: sprints.map((s) => ({ ...burn, sprint: s.name, label: s.label, start: s.start, end: s.end })),
    Ben: sprints.map((s) => ({ ...burn, sprint: s.name, label: s.label, start: s.start, end: s.end })),
    NoAccount: [],
  } };
  const src = { entries: [E('2026-12-01', 3), E('2026-12-15', 2), E('2026-12-16', 1.5, { approved: false }), E('2026-12-15', 4, { person: B }), E('2026-12-28', 9)], links: [], error: null };
  const o = historyOvertime(h, new Map([['Ana', A], ['Ben', B]]), src);
  assert.deepEqual(o.people.Ana.map((x) => x.hours), [3, 3.5]);
  assert.equal(o.people.Ana[1].pending, 1.5);
  assert.deepEqual(o.people.Ben.map((x) => x.hours), [0, 4]);
  assert.equal(o.people.NoAccount, undefined);
  assert.equal(o.error, null);
});

test('projectOvertime: entries mentioning a project key or its name, in its window; hours, days, approval, people', () => {
  const e = (date: string, task: string, hours: number, person = A, approved = true): OtEntry => ({ date, task, person, type: 'Weekday', start: null, end: null, hours, approved });
  const xs = [
    e('2026-10-05', 'Hotfix https://x.atlassian.net/browse/LP-120 parser', 3),
    e('2026-10-06', 'Nested JSON search release prep', 2, B, false),
    e('2026-10-07', 'LP-999 unrelated', 4),
    e('2026-09-01', 'LP-120 before the start', 5),
    e('2026-10-08', 'json work, no name', 1),
  ];
  const ot = projectOvertime(xs, { id: 'p1', name: 'Nested JSON', keys: ['LP-100', 'lp-120'], from: '2026-10-01', to: '2026-12-30' });
  assert.deepEqual(ot.lines.map((l) => [l.date, l.match]), [['2026-10-06', 'name'], ['2026-10-05', 'key']]);
  assert.deepEqual([ot.hours, ot.days, ot.approved, ot.pending, ot.entries, ot.people], [5, 0.83, 3, 2, 2, 2]);
  assert.equal(ot.lines[1].task, 'Hotfix LP-120 parser');
  // by person and sprint
  const cal = [{ name: 'Q4 Sprint 1', startDate: '2026-10-01', endDate: '2026-10-05' }, { name: 'Q4 Sprint 2', startDate: '2026-10-07', endDate: '2026-10-20' }];
  const xs2 = [...xs, e('2026-10-09', 'LP-100 follow-up', 2)];
  const named = projectOvertime(xs2, { id: 'p1', name: 'Nested JSON', keys: ['LP-100', 'LP-120'], from: '2026-10-01', to: '2026-12-30', sprints: cal }, (a) => (a === A ? 'Asha' : null));
  assert.deepEqual(named.lines.map((l) => [l.date, l.sprint, l.name]), [['2026-10-09', 'Q4 Sprint 2', 'Asha'], ['2026-10-06', null, null], ['2026-10-05', 'Q4 Sprint 1', 'Asha']]);
  assert.deepEqual(named.byPerson.map((x) => [x.name, x.hours, x.entries, x.pending, x.sprints.map((s) => [s.sprint, s.hours])]), [
    ['Asha', 5, 2, 0, [['Q4 Sprint 1', 3], ['Q4 Sprint 2', 2]]],
    [null, 2, 1, 2, [[null, 2]]],
  ]);
  // a short name is matched by key only
  assert.equal(projectOvertime(xs, { id: 'p2', name: 'LP', keys: [], from: '2026-01-01', to: '2026-12-31' }).entries, 0);
});

test('projectOvertime: an entry naming a ticket goes in that ticket\'s Jira sprint, even off the calendar', () => {
  const e = (date: string, task: string): OtEntry => ({ date, task, person: A, type: 'Weekday', start: null, end: null, hours: 2, approved: true });
  const cal = [{ name: 'Q4 Sprint 1', startDate: '2026-10-01', endDate: '2026-10-14' }];
  const ticketSprints = {
    'LP-7': [{ name: 'Q3 Sprint 6', startDate: '2026-09-10', endDate: '2026-09-24' }, { name: 'Q4 Sprint 2', startDate: '2026-10-15', endDate: '2026-10-28' }],
    'LP-8': [{ name: 'SOC Sprint 3', startDate: '2026-10-01', endDate: '2026-10-14' }],
  };
  const ot = projectOvertime([
    e('2026-09-20', 'LP-7 before the calendar'),   // the ticket's own sprint holds the date
    e('2026-09-26', 'LP-7 in a gap'),              // no sprint holds it: the ticket's nearest
    e('2026-10-03', 'LP-8 board naming'),          // the ticket's sprint wins over the calendar's
    e('2026-10-04', 'LP-9 no sprint known'),       // calendar
    e('2026-09-05', 'LP-9 nothing at all'),        // none
  ], { id: 'p', name: 'x', keys: ['LP-7', 'LP-8', 'LP-9'], from: '2026-09-01', to: '2026-12-30', sprints: cal, ticketSprints });
  assert.deepEqual(ot.lines.map((l) => [l.date, l.sprint]), [
    ['2026-10-04', 'Q4 Sprint 1'], ['2026-10-03', 'SOC Sprint 3'], ['2026-09-26', 'Q3 Sprint 6'], ['2026-09-20', 'Q3 Sprint 6'], ['2026-09-05', null]]);
  assert.deepEqual(ot.byPerson[0].sprints.map((s) => s.sprint), ['Q3 Sprint 6', 'Q4 Sprint 1', 'SOC Sprint 3', null]);
});

test('otEntryOf: Name of Employee keeps the name when the cell carries one besides the account id', () => {
  const r = otEntryOf(row({ 'OT Date': '2026-10-05', 'OT Task': 'LP-1', 'Name of Employee': `${A} Asha Rai`, 'OT in Hours': '2' }))!;
  assert.deepEqual([r.person, r.personName], [A, 'Asha Rai']);
  assert.equal(otEntryOf(row({ 'OT Date': '2026-10-05', 'Name of Employee': B, 'OT in Hours': '2' }))!.personName, null);
});
