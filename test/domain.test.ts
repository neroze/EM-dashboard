// Unit tests for mappers, status, org tree, capacity, export. Pure modules
// only — run with: npm test  (node --experimental-strip-types --test)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { expandDays, mapEmployees, mapHolidays, mapRequest, mapTypes, requestDates } from '../backend/bamboo/mappers.ts';
import { cleanDomain } from '../backend/bamboo/client.ts';
import { capacityByTeam, teamLoad, workingDays } from '../backend/domain/capacity.ts';
import { addMonths, eachDay, isWeekend } from '../backend/domain/dates.ts';
import { band, baselineOf, closedOutByEpic, closeWithEpics, evaluateProject, quarterTotals, schedulable, mapSprint, matchPerson, sprintBreakdown, sprintParts, withCalendarDates, windowDays, workTotals, type DayFn, type ProjectEpic, type Ticket } from '../backend/domain/projectHealth.ts';
import { allocation } from '../backend/domain/allocation.ts';
import { buildReport } from '../backend/domain/forecastReport.ts';
import { mergeBurn } from '../src/burn.ts';
import { cleanSite, mapEpic, mapTicket, parseAccountId, quarterLabels, sameName } from '../backend/jira/mappers.ts';
import { toCsv, toXlsx } from '../backend/domain/export.ts';
import { sortRecords } from '../backend/domain/sort.ts';
import { appStatus, bambooStatusesFor } from '../backend/domain/status.ts';
import type { LeaveRecord } from '../backend/domain/types.ts';
import { markScope, subtree } from '../backend/sync/orgTree.ts';

const fx = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const noHol = () => false;

test('status maps 1:1 from BambooHR', () => {
  assert.equal(appStatus('approved'), 'planned');
  assert.equal(appStatus('requested'), 'draft');
  assert.equal(appStatus('denied'), 'denied');
  assert.equal(appStatus('canceled'), 'canceled');
  assert.equal(appStatus('superceded'), 'canceled');
  assert.deepEqual(bambooStatusesFor(undefined), ['approved', 'requested']);
  assert.deepEqual(bambooStatusesFor(['draft']), ['requested']);
  assert.deepEqual(bambooStatusesFor(['canceled']), ['canceled', 'superceded']);
});

test('employees: names, manager ids, fallbacks', () => {
  const e = mapEmployees(fx('employees.json'));
  assert.equal(e.length, 13);
  assert.equal(e.find((x) => x.id === '103')!.displayName, 'Person C');
  assert.equal(e.find((x) => x.id === '104')!.reportsToId, '103'); // supervisorId fallback
  assert.equal(e.find((x) => x.id === '104')!.location, null);
  assert.ok(e.every((x) => x.team === null && !x.inScope));
});

test('org tree: direct + indirect reports only, cycle-safe', () => {
  const e = mapEmployees(fx('employees.json'));
  assert.deepEqual([...subtree(e, '100')].sort(), ['101', '102', '103', '104', '105', '106', '107', '108', '109']);
  assert.deepEqual([...subtree(e, '101')].sort(), ['103', '104']);
  assert.deepEqual([...subtree(e, '201')].sort(), ['202']); // loop terminates
  const scoped = markScope(e, '100');
  assert.equal(scoped.find((x) => x.id === '200')!.inScope, false);
  assert.equal(scoped.find((x) => x.id === '100')!.inScope, false);
});

test('only active employees are in scope', () => {
  const e = mapEmployees(fx('employees.json'), '2026-11-12');
  const scoped = markScope(e, '100');
  const inScope = scoped.filter((x) => x.inScope).map((x) => x.id).sort();
  // 105 inactive, 107 termination date passed, 108 inactive lead — all hidden;
  // 106 is serving notice (future date) and 109 still reports to the departed
  // lead, so both stay visible
  assert.deepEqual(inScope, ['101', '102', '103', '104', '106', '109']);
  assert.equal(e.find((x) => x.id === '101')!.active, true); // no status field = active (directory endpoint)
});

test('leave types keep their BambooHR names', () => {
  assert.deepEqual(mapTypes(fx('types.json')), [{ id: '78', name: 'Vacation' }, { id: '79', name: 'Sick' }]);
});

test('requests: valid ones mapped, notes dropped, junk skipped', () => {
  const raw = fx('requests.json');
  const rows = raw.map((r: any) => mapRequest(r, 'now')).filter(Boolean);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r: any) => r.bambooStatus), ['approved', 'requested', 'denied', 'superceded']);
  assert.equal(rows[0].requestedAt, '2026-11-01');
  assert.ok(!('notes' in rows[0]));
  assert.equal(rows[1].amount, 0.5);
});

test('leave days: per-day hours, weekends skipped, half days, holidays', () => {
  const raw = fx('requests.json');
  const a = mapRequest(raw[0], 'now')!;
  const daysA = expandDays(a, requestDates(raw[0]), noHol, 8);
  assert.deepEqual(daysA.map((d) => [d.day, d.fraction]), [['2026-11-13', 1], ['2026-11-16', 1], ['2026-11-17', 1]]);

  const b = mapRequest(raw[1], 'now')!;
  assert.deepEqual(expandDays(b, null, noHol).map((d) => d.fraction), [0.5]);

  const d = mapRequest(raw[3], 'now')!; // 24 Dec (Thu) – 28 Dec (Mon), 25th a holiday
  const hol = (day: string) => day === '2026-12-25';
  // BambooHR charged 2 days: the holiday was off
  assert.deepEqual(expandDays({ ...d, amount: 2 }, null, hol).map((x) => x.day), ['2026-12-24', '2026-12-28']);
  // it charged 3: the person didn't get the 25th off (our holiday list is company-wide) — keep it
  assert.deepEqual(expandDays(d, null, hol).map((x) => x.day), ['2026-12-24', '2026-12-25', '2026-12-28']);
  // BambooHR's per-day amounts win over our holiday list
  assert.deepEqual(expandDays(d, { '2026-12-24': 1, '2026-12-25': 1, '2026-12-26': 0, '2026-12-27': 0, '2026-12-28': 1 }, hol).map((x) => x.day), ['2026-12-24', '2026-12-25', '2026-12-28']);

  const fourHours = { ...a, amountUnit: 'hours' };
  assert.equal(expandDays(fourHours, { '2026-11-13': 4 }, noHol, 8)[0].fraction, 0.5);
});

test('holidays: only holiday entries, ranges expanded', () => {
  const h = mapHolidays(fx('whos_out.json'));
  assert.deepEqual(h.map((x) => x.day), ['2026-12-25', '2026-12-26', '2027-01-01']);
  assert.ok(h.every((x) => x.location === '*'));
});

test('dates', () => {
  assert.equal(addMonths('2026-11-30', 3), '2027-02-28');
  assert.equal(addMonths('2026-11-12', -3), '2026-08-12');
  assert.equal(eachDay('2026-12-30', '2027-01-02').length, 4);
  assert.ok(isWeekend('2026-11-14') && !isWeekend('2026-11-13'));
});

const people = [
  { id: 'a', displayName: 'A', team: 'SOC Workflow', location: 'London' },
  { id: 'b', displayName: 'B', team: 'SOC Workflow', location: 'Kathmandu' },
  { id: 'c', displayName: 'C', team: 'SOC Workflow', location: 'London' },
  { id: 'd', displayName: 'D', team: 'Data Platform', location: 'London' },
];

test('capacity: working days − location holidays, planned vs draft separate', () => {
  // Q4 2026 Sprint 4: 13–26 Nov = 10 working days
  const hol = (day: string, loc: string) => loc === 'Kathmandu' && day === '2026-11-16';
  assert.equal(workingDays('2026-11-13', '2026-11-26', 'London', hol), 10);
  assert.equal(workingDays('2026-11-13', '2026-11-26', 'Kathmandu', hol), 9);
  const days = [
    { employeeId: 'a', day: '2026-11-13', fraction: 1, status: 'planned' as const },
    { employeeId: 'a', day: '2026-11-17', fraction: 0.5, status: 'draft' as const },
    { employeeId: 'b', day: '2026-11-18', fraction: 1, status: 'draft' as const },
    { employeeId: 'b', day: '2026-12-01', fraction: 1, status: 'planned' as const }, // outside the sprint
    { employeeId: 'd', day: '2026-11-20', fraction: 1, status: 'denied' as const }, // never counted
    { employeeId: 'a', day: '2026-11-19', fraction: 1, status: 'planned' as const, wfh: true }, // working: stays available
  ];
  const t = capacityByTeam(people, days, '2026-11-13', '2026-11-26', hol);
  const soc = t.find((x) => x.team === 'SOC Workflow')!;
  assert.equal(soc.available, 29);
  assert.equal(soc.plannedOut, 1);
  assert.equal(soc.draftOut, 1.5);
  assert.equal(soc.net, 26.5);
  assert.equal(soc.netPlanned, 28);
  assert.equal(soc.wfh, 1);
  assert.equal(soc.people.find((p) => p.id === 'a')!.net, 8.5); // 10 − 1 − 0.5, the WFH day not subtracted
  const dp = t.find((x) => x.team === 'Data Platform')!;
  assert.equal(dp.plannedOut + dp.draftOut, 0);
});

test('overlap: share ≥ threshold flags the team-day', () => {
  const days = [
    { employeeId: 'a', day: '2026-11-19', fraction: 1, status: 'planned' as const },
    { employeeId: 'b', day: '2026-11-19', fraction: 0.5, status: 'draft' as const },
    { employeeId: 'a', day: '2026-11-20', fraction: 1, status: 'planned' as const },
    { employeeId: 'a', day: '2026-11-20', fraction: 1, status: 'draft' as const }, // same person twice = 1
  ];
  const load = teamLoad(people, days, '2026-11-19', '2026-11-20', () => 0.3);
  const d19 = load.find((d) => d.day === '2026-11-19')!.teams[0];
  assert.equal(d19.out, 1.5);
  assert.equal(d19.share, 0.5);
  assert.ok(d19.flagged);
  const d20 = load.find((d) => d.day === '2026-11-20')!.teams[0];
  assert.equal(d20.out, 1);
  assert.equal(d20.planned, 1);
  assert.equal(d20.draft, 0);
  assert.ok(d20.flagged); // 1/3 ≥ 0.3
  assert.ok(!teamLoad(people, days, '2026-11-20', '2026-11-20', () => 0.5)[0].flagged);
  // ≥ N people mode
  assert.ok(teamLoad(people, days, '2026-11-19', '2026-11-19', () => 1, 2)[0].flagged);
  assert.ok(!teamLoad(people, days, '2026-11-20', '2026-11-20', () => 0, 2)[0].flagged);
});

const rec = (o: Partial<LeaveRecord>): LeaveRecord => ({
  id: '1', employeeId: 'a', person: 'A', team: 'T', location: 'L', status: 'planned', bambooStatus: 'approved',
  typeId: '1', typeName: 'Vacation', startDate: '2026-11-13', endDate: '2026-11-13', days: 1, amount: 8,
  amountUnit: 'hours', requestedAt: '2026-11-01', requestAgeDays: 11, url: '', ...o,
});

test('export: CSV escapes and neutralises formulas; xlsx is a zip', () => {
  const csv = toCsv([rec({ person: 'Doe, "J"' }), rec({ id: '2', typeName: '=HYPERLINK("x")' })]);
  const lines = csv.replace('﻿', '').trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith('"Doe, ""J"""'));
  assert.ok(lines[2].includes(`"'=HYPERLINK(""x"")"`));
  const x = toXlsx([rec({})]);
  assert.deepEqual([...x.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
});

test('sort: stable and matches the on-screen order', () => {
  const rows = [rec({ id: '1', status: 'planned', person: 'B' }), rec({ id: '2', status: 'draft', person: 'A' })];
  assert.deepEqual(sortRecords(rows, { key: 'status', dir: 'asc' }).map((r) => r.id), ['2', '1']);
  assert.deepEqual(sortRecords(rows, { key: 'person', dir: 'desc' }).map((r) => r.id), ['1', '2']);
});

test('company domain input is normalised', () => {
  assert.equal(cleanDomain('https://Acme.bamboohr.com/home'), 'acme');
  assert.equal(cleanDomain('acme'), 'acme');
  assert.throws(() => cleanDomain('ac me'));
  assert.throws(() => cleanDomain(''));
});

test('resource sampling: ps + launchctl parsing', async () => {
  const { parseEtime, parsePs, parseLaunchctl } = await import('../backend/domain/resources.ts');
  assert.equal(parseEtime('00:27'), 27);
  assert.equal(parseEtime('01:02:03'), 3723);
  assert.equal(parseEtime('2-00:00:10'), 172810);
  const rows = parsePs('17852 17747   4992   0.3     00:27 /Users/x/.tinyjs/bin/tjs\n17853 17852  69056   1.5     00:27 /var/folders/T/Leave Radar\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].comm, '/var/folders/T/Leave Radar');
  assert.equal(rows[1].ppid, 17852);
  const lc = '\tservices = {\n\t\t       0      - \tcom.apple.WebKit.WebContent\n\t\t   17864      - \tcom.apple.WebKit.Networking.600CC609\n\t\t   17861      - \tcom.apple.WebKit.WebContent.55E0D229\n\t\tcom.apple.SafariServices\n';
  assert.deepEqual([...parseLaunchctl(lc)].sort(), [17861, 17864]);
});

test('dashboard: windows, WFH split, same-day clashes, ranking', async () => {
  const { buildDashboard, dashRanges, isWfhType } = await import('../backend/domain/dashboard.ts');
  // Thursday 2026-11-12 -> next week Mon 16 .. Sun 22, month Nov 1..30
  assert.deepEqual(dashRanges('2026-11-12'), { tomorrow: '2026-11-13', week: { from: '2026-11-09', to: '2026-11-15' }, nextWeek: { from: '2026-11-16', to: '2026-11-22' }, month: { from: '2026-11-01', to: '2026-11-30' } });
  assert.deepEqual(dashRanges('2026-11-15').week, { from: '2026-11-09', to: '2026-11-15' }); // Sunday ends its week
  assert.deepEqual(dashRanges('2026-11-16').week.from, '2026-11-16');                       // Monday starts one
  assert.deepEqual(dashRanges('2026-11-15').nextWeek.from, '2026-11-16'); // Sunday -> tomorrow
  assert.deepEqual(dashRanges('2026-11-16').nextWeek.from, '2026-11-23'); // Monday -> a week on
  assert.ok(isWfhType('Work From Home') && isWfhType('WFH') && isWfhType('Remote work') && !isWfhType('Vacation'));

  const rec = (id: string, emp: string, status: any, typeName: string, s: string, e = s) =>
    ({ id, employeeId: emp, person: 'P' + emp, team: 'T', status, typeName, startDate: s, endDate: e });
  const recs = [
    rec('a', '1', 'planned', 'Vacation', '2026-11-12', '2026-11-13'),
    rec('b', '2', 'draft', 'Vacation', '2026-11-12'),
    rec('c', '3', 'denied', 'Vacation', '2026-11-12'),
    rec('d', '1', 'planned', 'Vacation', '2026-11-17'),
    rec('w', '2', 'planned', 'Work From Home', '2026-11-12'),
  ];
  const day = (requestId: string, employeeId: string, d: string, fraction = 1) => ({ requestId, employeeId, day: d, fraction });
  const days = [day('a', '1', '2026-11-12'), day('a', '1', '2026-11-13'), day('b', '2', '2026-11-12', 0.5),
    day('c', '3', '2026-11-12'), day('d', '1', '2026-11-17'), day('w', '2', '2026-11-12')];
  const d = buildDashboard('2026-11-12', recs, days);

  assert.deepEqual(d.leave.today.counts, { planned: 1, draft: 1, denied: 1, canceled: 0 });
  assert.equal(d.leave.today.people, 2); // denied doesn't count as away
  assert.deepEqual(d.leave.nextWeek.items.map((i) => i.id), ['d']);
  assert.equal(d.tomorrow, '2026-11-13');
  assert.deepEqual(d.leave.tomorrow.items.map((i) => [i.id, i.days]), [['a', 1]]);
  assert.equal(d.wfh.tomorrow.items.length, 0);
  assert.deepEqual(d.leave.month.items.map((i) => i.id).sort(), ['a', 'b', 'd']);
  assert.deepEqual(d.leave.sameDay.map((x) => [x.day, x.people.length]), [['2026-11-12', 2]]);
  assert.deepEqual(d.leave.ranking.map((r) => [r.employeeId, r.days, r.requests]), [['1', 3, 2], ['2', 0.5, 1]]);
  assert.deepEqual(d.wfh.today.items.map((i) => i.id), ['w']);
  assert.equal(d.wfh.sameDay.length, 0);
  assert.deepEqual(d.wfhTypes, ['Work From Home']);
  assert.deepEqual(d.types, ['Vacation', 'Work From Home']);
  assert.deepEqual(d.leave.ranking[0].byType, { Vacation: 3 });
  assert.equal(d.leave.ranking[0].dates.length, 3);
  assert.equal(d.leave.daily.length, 21); // Nov 2026 working days
  assert.deepEqual(d.leave.daily.find((x) => x.day === '2026-11-12'), { day: '2026-11-12', people: 2, byType: { Vacation: 1.5 } });
});

test('dashboard: sprints around today, leave per sprint', async () => {
  const { buildDashboard, pickSprints } = await import('../backend/domain/dashboard.ts');
  const sp = [
    { name: 'S1', startDate: '2026-10-19', endDate: '2026-11-01' },
    { name: 'S2', startDate: '2026-11-02', endDate: '2026-11-15' },
    { name: 'S3', startDate: '2026-11-16', endDate: '2026-11-29' },
    { name: 'S4', startDate: '2026-11-30', endDate: '2026-12-13' },
    { name: 'S5', startDate: '2026-12-14', endDate: '2026-12-27' },
  ];
  assert.deepEqual(pickSprints('2026-11-12', sp).map((s) => [s.name, s.role]),
    [['S1', 'previous'], ['S2', 'current'], ['S3', 'next'], ['S4', 'upcoming']]);
  // between sprints: no current, the first future one is next
  assert.deepEqual(pickSprints('2026-11-01', sp.filter((s) => s.name !== 'S1')).map((s) => [s.name, s.role]),
    [['S2', 'next'], ['S3', 'upcoming']]);

  const rec = (id: string, emp: string, status: any, typeName: string) =>
    ({ id, employeeId: emp, person: 'P' + emp, team: 'T', status, typeName, startDate: '2026-11-12', endDate: '2026-11-17' });
  const recs = [rec('a', '1', 'planned', 'Vacation'), rec('b', '2', 'draft', 'Sick'), rec('w', '3', 'planned', 'WFH'), rec('x', '4', 'denied', 'Vacation')];
  const day = (requestId: string, employeeId: string, d: string) => ({ requestId, employeeId, day: d, fraction: 1 });
  const days = [day('a', '1', '2026-11-12'), day('a', '1', '2026-11-13'), day('a', '1', '2026-11-16'),
    day('b', '2', '2026-11-13'), day('w', '3', '2026-11-12'), day('x', '4', '2026-11-12')];
  const d = buildDashboard('2026-11-12', recs, days, sp);
  const s2 = d.sprints.find((s) => s.name === 'S2')!;
  assert.equal(s2.role, 'current');
  assert.deepEqual([s2.days, s2.planned, s2.draft], [3, 2, 1]); // WFH and denied left out
  assert.deepEqual(s2.people.map((p) => [p.employeeId, p.days, p.first, p.last]), [['1', 2, '2026-11-12', '2026-11-13'], ['2', 1, '2026-11-13', '2026-11-13']]);
  assert.deepEqual(d.sprints.find((s) => s.name === 'S3')!.byType, { Vacation: 1 });
});

test('year summary: months, quarters, leave vs WFH', async () => {
  const { yearSummary } = await import('../backend/domain/dashboard.ts');
  const rec = (id: string, emp: string, status: any, typeName: string) =>
    ({ id, employeeId: emp, person: 'P' + emp, team: 'T', status, typeName, startDate: '', endDate: '' });
  const recs = [rec('a', '1', 'planned', 'Vacation'), rec('w', '2', 'draft', 'Work From Home'), rec('x', '3', 'denied', 'Vacation')];
  const day = (requestId: string, employeeId: string, d: string, fraction = 1) => ({ requestId, employeeId, day: d, fraction });
  const days = [day('a', '1', '2026-03-31'), day('a', '1', '2026-04-01'), day('w', '2', '2026-04-02', 0.5),
    day('x', '3', '2026-04-03'), day('a', '1', '2025-12-31')];
  const y = yearSummary(2026, '2026-11-12', recs, days);
  assert.equal(y.months.length, 12);
  assert.deepEqual([y.months[2].leave.days, y.months[3].leave.days, y.months[3].wfh.days], [1, 1, 0.5]);
  assert.deepEqual(y.quarters.map((q) => [q.q, q.leave.days, q.leave.requests, q.wfh.days]), [[1, 1, 1, 0], [2, 1, 1, 0.5], [3, 0, 0, 0], [4, 0, 0, 0]]);
  assert.deepEqual([y.quarters[1].from, y.quarters[1].to], ['2026-04-01', '2026-06-30']);
  assert.deepEqual(y.quarters[1].leave.byPerson, { 1: { person: 'P1', team: 'T', days: 1, requests: 1 } });
  assert.deepEqual(y.quarters[1].wfh.byPerson, { 2: { person: 'P2', team: 'T', days: 0.5, requests: 1 } });
});

test('long / mini leave: runs across weekends, holidays and back-to-back requests', async () => {
  const { findRuns, longLeaveYear } = await import('../backend/domain/longleave.ts');
  const { eachDay, isWeekend } = await import('../backend/domain/dates.ts');
  const rec = (id: string, emp: string, status: any, typeName = 'Vacation') =>
    ({ id, employeeId: emp, person: 'P' + emp, team: 'T', status, typeName, startDate: '', endDate: '' });
  const work = (a: string, b: string) => eachDay(a, b).filter((d) => !isWeekend(d));
  const days = [
    // person 1: Mon 2 Nov – Fri 6 Nov (a) + Mon 9 – Fri 13 Nov (b, draft) = 10 → long, mixed
    ...work('2026-11-02', '2026-11-06').map((d) => ({ requestId: 'a', employeeId: '1', day: d, fraction: 1 })),
    ...work('2026-11-09', '2026-11-13').map((d) => ({ requestId: 'b', employeeId: '1', day: d, fraction: 1 })),
    // person 2: Thu 24 Dec – Thu 31 Dec, holiday Fri 25 Dec skipped → 5 days → mini, crosses nothing
    ...work('2026-12-24', '2026-12-31').filter((d) => d !== '2026-12-25').map((d) => ({ requestId: 'c', employeeId: '2', day: d, fraction: 1 })),
    // person 3: 4 days only → nothing; WFH week → nothing
    ...work('2026-11-16', '2026-11-19').map((d) => ({ requestId: 'e', employeeId: '3', day: d, fraction: 1 })),
    ...work('2026-11-16', '2026-11-27').map((d) => ({ requestId: 'w', employeeId: '4', day: d, fraction: 1 })),
    // person 5: a gap day breaks the run (5 + 5 → two minis)
    ...work('2026-10-05', '2026-10-09').map((d) => ({ requestId: 'f', employeeId: '5', day: d, fraction: 1 })),
    ...work('2026-10-13', '2026-10-19').map((d) => ({ requestId: 'g', employeeId: '5', day: d, fraction: 1 })),
  ];
  const recs = [rec('a', '1', 'planned'), rec('b', '1', 'draft'), rec('c', '2', 'planned'), rec('e', '3', 'planned'),
    rec('w', '4', 'planned', 'Work From Home'), rec('f', '5', 'planned'), rec('g', '5', 'draft')];
  const runs = findRuns(recs, days, (d) => d === '2026-12-25');
  assert.deepEqual(runs.map((r) => [r.employeeId, r.kind, r.start, r.end, r.days, r.status]), [
    ['5', 'mini', '2026-10-05', '2026-10-09', 5, 'planned'],
    ['5', 'mini', '2026-10-13', '2026-10-19', 5, 'draft'],
    ['1', 'long', '2026-11-02', '2026-11-13', 10, 'mixed'],
    ['2', 'mini', '2026-12-24', '2026-12-31', 5, 'planned'],
  ]);
  const y = longLeaveYear(2026, '2026-11-12', runs);
  assert.equal(y.long.length, 1);
  assert.equal(y.mini.length, 3);
  assert.deepEqual(y.months[10].long.map((r) => r.employeeId), ['1']);
  assert.equal(y.months[9].mini.length, 2);
});

test('long leave never counts work from home, even right next to leave', async () => {
  const { findRuns } = await import('../backend/domain/longleave.ts');
  const { eachDay, isWeekend } = await import('../backend/domain/dates.ts');
  const work = (a: string, b: string) => eachDay(a, b).filter((d) => !isWeekend(d));
  const rec = (id: string, typeName: string) => ({ id, employeeId: '1', person: 'P', team: 'T', status: 'planned' as any, typeName, startDate: '', endDate: '' });
  // a leave week, then a WFH week (both spellings): 5 leave days → mini, never long
  const days = [
    ...work('2026-11-02', '2026-11-06').map((d) => ({ requestId: 'l', employeeId: '1', day: d, fraction: 1 })),
    ...work('2026-11-09', '2026-11-11').map((d) => ({ requestId: 'w1', employeeId: '1', day: d, fraction: 1 })),
    ...work('2026-11-12', '2026-11-13').map((d) => ({ requestId: 'w2', employeeId: '1', day: d, fraction: 1 })),
  ];
  const runs = findRuns([rec('l', 'Annual Leave'), rec('w1', 'Work From Home'), rec('w2', 'WFH')], days, () => false);
  assert.deepEqual(runs.map((r) => [r.kind, r.start, r.end, r.days, r.types]), [['mini', '2026-11-02', '2026-11-06', 5, ['Annual Leave']]]);
});

test('long leave: sick leave breaks a run; substitute leave alone never makes one', async () => {
  const { findRuns, countsAsLongLeave } = await import('../backend/domain/longleave.ts');
  const { eachDay, isWeekend } = await import('../backend/domain/dates.ts');
  const work = (a: string, b: string) => eachDay(a, b).filter((d) => !isWeekend(d));
  const rec = (id: string, typeName: string) => ({ id, employeeId: '1', person: 'P', team: 'T', status: 'planned' as any, typeName, startDate: '', endDate: '' });
  for (const t of ['Sick Leave', 'Substitute Leave', 'Work From Home', 'WFH']) assert.equal(countsAsLongLeave(t), false, t);
  for (const t of ['Annual Leave', 'Vacation', 'Paternity Leave']) assert.equal(countsAsLongLeave(t), true, t);
  // annual Mon–Fri, sick Mon–Wed, annual Thu–Fri: 5 + 2 → one mini only, no long
  const days = [
    ...work('2026-11-02', '2026-11-06').map((d) => ({ requestId: 'a', employeeId: '1', day: d, fraction: 1 })),
    ...work('2026-11-09', '2026-11-11').map((d) => ({ requestId: 's', employeeId: '1', day: d, fraction: 1 })),
    ...work('2026-11-12', '2026-11-13').map((d) => ({ requestId: 'b', employeeId: '1', day: d, fraction: 1 })),
    // two weeks of substitute leave → nothing
    ...work('2026-12-07', '2026-12-18').map((d) => ({ requestId: 'u', employeeId: '1', day: d, fraction: 1 })),
  ];
  const runs = findRuns([rec('a', 'Annual Leave'), rec('s', 'Sick Leave'), rec('b', 'Annual Leave'), rec('u', 'Substitute Leave')], days, () => false);
  assert.deepEqual(runs.map((r) => [r.kind, r.start, r.end, r.days]), [['mini', '2026-11-02', '2026-11-06', 5]]);
});

test('demo teams get their own reporting lines', async () => {
  const { demoRootFor, DEMO_ME } = await import('../backend/bamboo/demo.ts');
  assert.equal(demoRootFor(0, 1), DEMO_ME); // one demo team: whole demo org
  assert.equal(demoRootFor(0, 2), '9001');  // two: lead A's and lead B's people
  assert.equal(demoRootFor(1, 2), '9002');
});

test('auto layout: charts wide, tall widgets wider, rows filled', async () => {
  const { autoSpans } = await import('../src/state/layout.ts');
  const w = (want: number, h: number) => ({ want, h });
  // 4 columns: today/week/month/same-day/person (person is very tall), chart wants 2
  assert.deepEqual(autoSpans([w(1, 200), w(1, 220), w(1, 210), w(1, 230), w(1, 600)], 4), [1, 1, 1, 1, 4]);
  // 3 columns: the tall one widens to 2, rows end flush
  assert.deepEqual(autoSpans([w(1, 200), w(1, 600), w(1, 210), w(1, 220)], 3), [1, 2, 1, 2]); // spare column → the row's tallest
  // a chart (wants 2) never exceeds the columns that fit
  assert.deepEqual(autoSpans([w(2, 300), w(1, 200)], 1), [1, 1]);
  // every row sums to the column count
  const s = autoSpans([w(1, 100), w(2, 300), w(1, 150), w(1, 160), w(1, 170)], 3);
  let row = 0; for (const x of s) { row += x; if (row > 3) assert.fail('row overflow'); if (row === 3) row = 0; }
  assert.equal(row, 0);
});

test('auto layout keeps widths the user set and packs around them', async () => {
  const { autoPlan } = await import('../src/state/layout.ts');
  const it = (key: string, want: number, h: number, fixed = false) => ({ key, want, h, fixed });
  // 4 columns; user made "today" 3 wide. Week (1) fits beside it; month+same day+person follow.
  let p = autoPlan([it('today', 3, 200, true), it('week', 1, 200), it('month', 1, 210), it('same', 1, 220), it('person', 1, 250)], 4);
  assert.equal(p.spans.today, 3);                       // untouched
  assert.deepEqual(p.order, ['today', 'week', 'month', 'same', 'person']);
  assert.equal(p.spans.month + p.spans.same + p.spans.person, 4); // second row flush, spare to the tallest free one
  assert.equal(p.spans.person, 2);
  // user made "week" 2 wide in 3 columns: today(1)+week(2) fill row 1; nothing of theirs changes
  p = autoPlan([it('today', 1, 200), it('week', 2, 200, true), it('month', 1, 300), it('same', 1, 200)], 3);
  assert.equal(p.spans.week, 2);
  assert.deepEqual(p.order.slice(0, 2), ['today', 'week']);
  // a row the user filled with fixed widths that don't fit: a later narrow item is pulled forward
  p = autoPlan([it('a', 2, 200, true), it('b', 2, 200, true), it('c', 1, 200), it('d', 1, 200)], 3);
  assert.deepEqual(p.order.slice(0, 2), ['a', 'c']);     // c fills the gap after a; b starts the next row
  assert.equal(p.spans.a, 2); assert.equal(p.spans.b, 2);
  // a user width wider than the window is capped for layout, but kept
  p = autoPlan([it('a', 4, 200, true), it('b', 1, 200)], 2);
  assert.equal(p.spans.a, 2);
});

// ---- project health --------------------------------------------------------------
// Fri 13 – Thu 26 Nov 2026 = 10 working days (Mon–Fri, no holidays)
const PR = { startDate: '2026-11-13', deadline: '2026-11-26' };
const dayOf = (leave: Record<string, number> = {}): DayFn => (id, d) =>
  isWeekend(d) ? { working: false, out: 0 } : { working: true, out: leave[id + '|' + d] ?? 0 };
let rank = 0;
const tk = (key: string, x: Partial<Ticket> = {}): Ticket => ({
  key, summary: key, status: x.done ? 'Done' : 'To Do', done: false, epicKey: 'E-1', assigneeId: null, assigneeName: null,
  originalDays: null, remainingDays: null, sprint: null, rank: rank++, ...x,
});
const E1: ProjectEpic = { key: 'E-1', summary: 'Epic one', status: 'In Progress', done: false, dueDate: null };
const same = (id: string | null) => id;

test('project: totals — done = burned estimate, remaining, scope growth', () => {
  const ts = [
    tk('T-1', { originalDays: 3, remainingDays: 0, done: true }),
    tk('T-2', { originalDays: 4, remainingDays: 1.5 }), // 2.5 burned
    tk('T-3', { originalDays: 2, remainingDays: 3 }),   // grew: 0 burned, 3 left
    tk('T-4'),                                           // unestimated
  ];
  assert.deepEqual(workTotals(ts), { original: 9, current: 10, done: 5.5, remaining: 4.5, tickets: 4, open: 3, unestimated: 1 });
});

test('project: capacity = working days − booked leave, everyone at 100%', () => {
  const day = dayOf({ 'a|2026-11-16': 1, 'a|2026-11-17': 1, 'a|2026-11-18': 0.5 });
  assert.deepEqual(windowDays('a', PR.startDate, PR.deadline, day), { working: 10, unavailable: 2.5, available: 7.5 });
});

test('project: health bands — green ≤ 80%, amber ≤ 100%, red above', () => {
  assert.equal(band(0.8), 'green');
  assert.equal(band(0.80001), 'amber');
  assert.equal(band(1.0), 'amber');
  assert.equal(band(1.01), 'red');
  assert.equal(band(Infinity), 'red');
});

test('project: forecast walks each person’s tickets around their leave', () => {
  const ts = [tk('T-1', { assigneeId: 'a', originalDays: 5 }), tk('T-2', { assigneeId: 'a', originalDays: 3 })];
  let h = evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-01');
  assert.equal(h.ticketFinish['T-1'], '2026-11-19'); // 5 days from Fri 13
  assert.equal(h.finish, '2026-11-24');
  assert.equal(h.lateDays, 0);
  assert.equal(h.status, 'green'); // 8 / 10
  // 4 days of booked leave: 6 available, finishes 2 working days late
  h = evaluateProject(PR, [E1], ts, same, dayOf({ 'a|2026-11-16': 1, 'a|2026-11-17': 1, 'a|2026-11-18': 1, 'a|2026-11-19': 1 }), '2026-11-01');
  assert.equal(h.finish, '2026-11-30');
  assert.equal(h.lateDays, 2);
  assert.equal(h.status, 'red');
  assert.equal(h.epics[0].health, 'red');
  assert.equal(h.people[0].leave, 4);
});

test('project: active sprint first, then future, then backlog', () => {
  const s = (state: 'active' | 'future', startDate: string) => ({ name: state, state, startDate, endDate: '2026-12-31' });
  const ts = [tk('B', { assigneeId: 'a', originalDays: 1 }), tk('F', { assigneeId: 'a', originalDays: 1, sprint: s('future', '2026-11-27') }),
    tk('A', { assigneeId: 'a', originalDays: 1, sprint: s('active', '2026-11-13') })];
  const h = evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-01');
  assert.equal(h.ticketFinish['A'], '2026-11-13');
  assert.equal(h.ticketFinish['F'], '2026-11-16');
  assert.equal(h.ticketFinish['B'], '2026-11-17');
});

test('project: unassigned work goes to whoever frees up first; pooled finish', () => {
  const ts = [tk('T-1', { assigneeId: 'a', originalDays: 6 }), tk('T-2', { assigneeId: 'b', originalDays: 2 }), tk('T-3', { originalDays: 2 })];
  const h = evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-01');
  assert.equal(h.ticketFinish['T-3'], '2026-11-18'); // b is free after 2 days
  assert.equal(h.finish, '2026-11-20');                // a's 6 days
  assert.equal(h.pooledFinish, '2026-11-19');          // 10 days ÷ 2 people
  assert.deepEqual(h.unassigned, { remaining: 2, tickets: 1 });
});

test('project: mid-way — capacity burned, pace, remaining from today', () => {
  const ts = [tk('T-1', { assigneeId: 'a', originalDays: 4, remainingDays: 0, done: true }), tk('T-2', { assigneeId: 'a', originalDays: 6, remainingDays: 6 })];
  const h = evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-19'); // Thu: 4 days burned (13, 16, 17, 18)
  assert.equal(h.burned, 4);
  assert.equal(h.availableAhead, 6);
  assert.equal(h.capacityUsedPct, 0.4);
  assert.equal(h.workDonePct, 0.4);
  assert.deepEqual(h.pace, { rate: 1, capacityNeeded: 6 });
  assert.equal(h.finish, '2026-11-26');
  assert.equal(h.status, 'amber'); // 6 left / 6 available = 100%
});

test('project: match Jira assignees — manual, email, unique name', () => {
  const people = [{ id: '1', displayName: 'Ana Núñez', email: 'ana@x.io' }, { id: '2', displayName: 'Bo Li', email: null }, { id: '3', displayName: 'Bo Li', email: null }];
  assert.deepEqual(matchPerson({ accountId: 'j1', name: 'Someone', email: 'ANA@x.io' }, people, {}), { id: '1', how: 'email' });
  assert.deepEqual(matchPerson({ accountId: 'j1', name: 'ana nunez', email: null }, people, {}), { id: '1', how: 'name' });
  assert.deepEqual(matchPerson({ accountId: 'j2', name: 'Bo Li', email: null }, people, {}), { id: null, how: 'none' }); // ambiguous
  assert.deepEqual(matchPerson({ accountId: 'j2', name: 'Bo Li', email: null }, people, { j2: '3' }), { id: '3', how: 'manual' });
});

test('project: Jira mapper — 6-hour days, sprint pick, parent epic', () => {
  const t = mapTicket({ key: 'P-7', fields: { summary: 'x', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
    parent: { key: 'E-1' }, assignee: { accountId: 'acc', displayName: 'A' },
    timeoriginalestimate: 6 * 3600 * 2, timeestimate: 3 * 3600, resolution: null, issuetype: { subtask: false },
    customfield_10020: [{ name: 'S3', state: 'closed', endDate: '2026-11-12T10:00:00Z' }, { name: 'S4', state: 'active', startDate: '2026-11-13T09:00:00Z', endDate: '2026-11-26T17:00:00Z' }] } }, 0, 'customfield_10020')!;
  assert.equal(t.originalDays, 2);
  assert.equal(t.remainingDays, 0.5);
  assert.equal(t.epicKey, 'E-1');
  assert.deepEqual(t.sprint, { id: null, name: 'S4', state: 'active', startDate: '2026-11-13', endDate: '2026-11-26', startedAt: '2026-11-13T09:00:00Z' }); // the exact start moment is kept
  assert.equal(t.assignee?.accountId, 'acc');
  assert.equal(cleanSite('acme'), 'acme.atlassian.net');
});

// two-week calendar sprints: S4 13–26 Nov, S5 27 Nov – 10 Dec (each 10 working days)
const CAL = [
  { name: 'Q4 2026 Sprint 4', startDate: '2026-11-13', endDate: '2026-11-26' },
  { name: 'Q4 2026 Sprint 5', startDate: '2026-11-27', endDate: '2026-12-10' },
];

test('sprints: Jira sprint → calendar sprint by name, else by date', () => {
  assert.equal(mapSprint({ name: 'q4 2026 sprint 4', state: 'active', startDate: null, endDate: null }, CAL), 'Q4 2026 Sprint 4');
  assert.equal(mapSprint({ name: 'SOC Sprint 41', state: 'future', startDate: '2026-11-27', endDate: '2026-12-10' }, CAL), 'Q4 2026 Sprint 5');
  assert.equal(mapSprint({ name: 'Old', state: 'closed', startDate: '2026-01-01', endDate: '2026-01-14' }, CAL), null);
  assert.equal(mapSprint(null, CAL), null);
});

test('sprints: capacity, burned, Jira load and forecast load per sprint', () => {
  const P2 = { startDate: '2026-11-13', deadline: '2026-12-10' };
  const s4 = { name: 'Q4 2026 Sprint 4', state: 'active' as const, startDate: '2026-11-13', endDate: '2026-11-26' };
  const s5 = { name: 'Q4 2026 Sprint 5', state: 'future' as const, startDate: '2026-11-27', endDate: '2026-12-10' };
  const ts = [
    tk('T-1', { assigneeId: 'a', originalDays: 4, remainingDays: 0, done: true, sprint: s4 }),
    tk('T-2', { assigneeId: 'a', originalDays: 6, remainingDays: 6, sprint: s4 }),
    tk('T-3', { assigneeId: 'a', originalDays: 3, sprint: s5 }),
    tk('T-4', { assigneeId: 'a', originalDays: 2 }), // backlog
  ];
  const day = dayOf({ 'a|2026-11-30': 1, 'a|2026-12-01': 1 }); // 2 days leave in S5
  const today = '2026-11-19'; // Thu of S4: 13, 16, 17, 18 have passed
  const r = evaluateProject(P2, [E1], ts, same, day, today);
  const b = sprintBreakdown(P2, CAL, ts, same, r, day, today);
  const [x4, x5] = b.sprints;
  assert.equal(x4.state, 'active');
  assert.equal(x4.available, 10);
  assert.equal(x4.elapsed, 4);
  assert.equal(x4.elapsedPct, 0.4);
  assert.equal(x4.burnedPct, 0.4); // 4 estimate-days done of 10 available
  assert.equal(x4.pace, 'on-pace');
  assert.equal(x5.burnedPct, 0);
  assert.equal(x4.people[0].done, 4);
  assert.equal(x4.committed, 10);
  assert.equal(x4.done, 4);
  assert.equal(x4.remaining, 6);
  assert.equal(x4.band, 'amber');  // 6 left / 6 days left
  assert.equal(x4.forecast, 6);    // T-2 fills the rest of S4
  assert.equal(x5.leave, 2);
  assert.equal(x5.available, 8);
  assert.equal(x5.committed, 3);
  assert.equal(x5.forecast, 5);    // T-3 (3) + backlog T-4 (2)
  assert.equal(x5.people[0].utilisation, 3 / 8);
  assert.deepEqual(b.backlog, { remaining: 2, tickets: 1 });
});

test('sprints: the table starts at Sprint 1, even before the project start', () => {
  const cal = [{ name: 'Q4 2026 Sprint 1', startDate: '2026-10-02', endDate: '2026-10-15' }, ...CAL];
  const P3 = { startDate: '2026-11-13', deadline: '2026-11-26' };
  const ts = [tk('T-1', { assigneeId: 'a', originalDays: 2, remainingDays: 0, done: true, sprint: { name: 'Q4 2026 Sprint 1', state: 'closed', startDate: null, endDate: null } })];
  const r = evaluateProject(P3, [E1], ts, same, dayOf(), '2026-11-19');
  const b = sprintBreakdown(P3, cal, ts, same, r, dayOf(), '2026-11-19');
  assert.deepEqual(b.sprints.map((s) => s.name), ['Q4 2026 Sprint 1', 'Q4 2026 Sprint 4']); // ends at the deadline sprint
  assert.equal(b.sprints[0].beforeStart, true);
  assert.equal(b.sprints[0].state, 'past');
  assert.equal(b.sprints[0].available, 10); // full sprint, not clipped
  assert.equal(b.sprints[0].done, 2);
  assert.equal(b.sprints[1].beforeStart, false);
});

test('sprints: capacity counts only people with tickets in that sprint', () => {
  const P4 = { startDate: '2026-11-13', deadline: '2026-12-10' };
  const s4 = { name: 'Q4 2026 Sprint 4', state: 'active' as const, startDate: '2026-11-13', endDate: '2026-11-26' };
  const ts = [
    tk('A-1', { assigneeId: 'a', originalDays: 3, sprint: s4 }),   // a: in Sprint 4
    tk('B-1', { assigneeId: 'b', originalDays: 2 }),               // b: backlog only
  ];
  const day = dayOf({ 'b|2026-11-16': 1 });
  const r = evaluateProject(P4, [E1], ts, same, day, '2026-11-01');
  const [x4, x5] = sprintBreakdown(P4, CAL, ts, same, r, day, '2026-11-01').sprints;
  // Sprint 4: only a counts — b's leave and days are not in its capacity
  assert.equal(x4.assignedPeople, 1);
  assert.equal(x4.working, 10);
  assert.equal(x4.leave, 0);
  assert.equal(x4.available, 10);
  assert.equal(x4.committed, 3);
  // b still shows, as forecast-only (they'll do their backlog ticket in Sprint 4)
  const b = x4.people.find((q) => q.id === 'b')!;
  assert.equal(b.assigned, false);
  assert.equal(b.forecast, 2);
  assert.equal(x4.forecast, 3);
  assert.equal(x4.forecastOthers, 2);
  // Sprint 5: nobody has tickets → no capacity
  assert.equal(x5.assignedPeople, 0);
  assert.equal(x5.available, 0);
  assert.equal(x5.people.length, 0);
});

test('sprints: board naming schemes and undated future sprints still map', () => {
  assert.deepEqual(sprintParts('Q4 2026 Sprint 4'), { year: 2026, quarter: 4, num: 4 });
  assert.deepEqual(sprintParts('Data_Platform_2026_Q4_Sprint4'), { year: 2026, quarter: 4, num: 4 });
  assert.deepEqual(sprintParts('DI_Q4_26Sprint5'), { year: 2026, quarter: 4, num: 5 });
  assert.equal(sprintParts('Hardening week'), null);
  const cal = CAL.map((c, i) => ({ ...c, boards: { 'Data Platform': 8575 + i } }));
  const fut = (name: string, id: string | null = null) => ({ id, name, state: 'future' as const, startDate: null, endDate: null });
  assert.equal(mapSprint(fut('Data_Platform_2026_Q4_Sprint4'), cal), 'Q4 2026 Sprint 4');   // by name parts, no dates
  assert.equal(mapSprint(fut('Data_Platform_2026_Q3_Sprint4'), cal), null);                 // another quarter
  assert.equal(mapSprint(fut('Anything at all', '8576'), cal), 'Q4 2026 Sprint 5');         // by Jira sprint id
  // undated tickets get the calendar's dates, so the forecast orders Sprint 4 before Sprint 5
  const [t] = withCalendarDates([tk('X', { sprint: fut('Data_Platform_2026_Q4_Sprint5') })], cal);
  assert.deepEqual([t.sprint!.startDate, t.sprint!.endDate], ['2026-11-27', '2026-12-10']);
});

test('people: one window, done-only people not counted ahead, late flagged', () => {
  const ts = [
    tk('A-1', { assigneeId: 'a', originalDays: 12 }),                                  // a: open work
    tk('D-1', { assigneeId: 'd', originalDays: 3, remainingDays: 0, done: true }),     // d: finished their part
    tk('U-1', { originalDays: 1 }),                                                    // unassigned
  ];
  const day = dayOf({ 'a|2026-11-16': 1 });
  const h = evaluateProject(PR, [E1], ts, same, day, '2026-11-01');
  const a = h.people.find((x) => x.id === 'a')!, d = h.people.find((x) => x.id === 'd')!;
  // working − leave = available, same window
  assert.equal(a.workingAhead - a.leaveAhead, a.availableAhead);
  assert.deepEqual([a.workingAhead, a.leaveAhead, a.availableAhead], [10, 1, 9]);
  assert.equal(a.active, true);
  assert.equal(a.openTickets, 1);
  assert.equal(d.active, false);
  // team ahead = active people only; d's 10 free days don't hide a's overload
  assert.equal(h.availableAhead, 9);
  assert.equal(h.ticketFinish['U-1'], '2026-12-02'); // queued behind a (done 1 Dec), not handed to d
  assert.equal(a.lateDays, 3);                       // a: 13 days of work, 9 available
  assert.equal(h.people[0].id, 'a');                 // people with open work listed first
});

test('progress: one cut-off (start of today), delivered estimate only, carried-in work set apart', () => {
  const old = { name: 'Q3 Sprint 6', state: 'closed' as const, startDate: '2026-09-18', endDate: '2026-10-01' };
  const ts = [
    tk('O-1', { assigneeId: 'a', originalDays: 6, remainingDays: 0, done: true, sprint: old }),                  // delivered before the window
    tk('N-1', { assigneeId: 'a', originalDays: 2, remainingDays: 0, done: true, resolvedDate: '2026-10-20' }),  // no sprint, resolved before
    tk('W-1', { assigneeId: 'a', originalDays: 2, remainingDays: 0, done: true, resolvedDate: '2026-11-17' }),  // delivered in the window
    tk('X-1', { assigneeId: 'a', originalDays: 1, remainingDays: 0, done: true, resolvedDate: '2026-11-19' }),  // delivered today
    tk('Y-1', { assigneeId: 'a', originalDays: 4, remainingDays: 2 }),                                          // open, 2 d burned: not counted
  ];
  const h = evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-19'); // Thu: 13, 16, 17, 18 have passed
  assert.equal(h.burned, 4);                 // capacity used up to the start of today
  assert.equal(h.carriedIn, 8);
  assert.equal(h.workDone, 2);               // W-1 only: X-1 counts from tomorrow, Y-1's partial burn has no date
  assert.equal(h.deliveredToday, 1);
  assert.equal(h.workTaken, 7);              // 15 estimate − 8 delivered before the start
  assert.equal(h.windowDonePct, 0.29);       // 2 of 7
  assert.equal(h.workDonePct, 0.73);         // overall: 11 of 15 delivered
  assert.equal(h.firstWorkDate, '2026-09-18');
  assert.deepEqual(h.pace, { rate: 0.5, capacityNeeded: 4 }); // 2 d delivered in 4 d of capacity; 2 d remaining
  // day one: nothing used yet → no pace, and nothing counted as done in the window
  const fresh = evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-13');
  assert.equal(fresh.burned, 0);
  assert.equal(fresh.capacityUsedPct, 0);
  assert.equal(fresh.workDone, 0);
  assert.equal(fresh.pace, null);
});

test('progress: the window team excludes people whose work all finished before the start', () => {
  const old = { name: 'Q3 Sprint 6', state: 'closed' as const, startDate: '2026-09-18', endDate: '2026-10-01' };
  const ts = [tk('A-1', { assigneeId: 'a', originalDays: 3 }), tk('Z-1', { assigneeId: 'z', originalDays: 5, remainingDays: 0, done: true, sprint: old })];
  const h = evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-19');
  assert.equal(h.team, 1);
  assert.equal(h.available, 10);             // a only — z's days don't inflate capacity
  assert.equal(h.burned, 4);
});

test('progress: a ticket resolved inside the window stays in it, sprint or not', () => {
  const ts = [tk('K-1', { assigneeId: 'a', originalDays: 3, remainingDays: 0, done: true, resolvedDate: '2026-11-17' }),
    tk('K-2', { assigneeId: 'a', originalDays: 3, remainingDays: 3 })];
  const h = evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-19');
  assert.equal(h.carriedIn, 0);
  assert.equal(h.workDone, 3);
  assert.equal(h.windowDonePct, 0.5);
});

test('people: leave dates behind the leave total', () => {
  const ts = [tk('A-1', { assigneeId: 'a', originalDays: 3 })];
  const day = dayOf({ 'a|2026-11-16': 1, 'a|2026-11-17': 1, 'a|2026-11-20': 0.5 });
  const h = evaluateProject(PR, [E1], ts, same, day, '2026-11-01');
  const a = h.people[0];
  assert.deepEqual(a.leaveDatesAhead, [{ day: '2026-11-16', out: 1 }, { day: '2026-11-17', out: 1 }, { day: '2026-11-20', out: 0.5 }]);
  assert.equal(a.leaveDatesAhead.reduce((s, d) => s + d.out, 0), a.leaveAhead); // dates add up to the total
});

// ---- forecast report: parity with the epic-capacity-forecast skill ----------------
// forecast-report.md is the skill's own compute.py output for the same input.
test('forecast report: identical to the skill (tables, rounding, change table, snapshot)', async () => {
  const { buildReport, parseSnapshot } = await import('../backend/domain/forecastReport.ts');
  const raw = fx('forecast-issues.json');
  const byKey = new Map(raw.map((x: any) => [x.key, x]));
  const epicOf = (x: any): string => (x.parent.startsWith('EP-') ? x.parent : epicOf(byKey.get(x.parent)));
  const tickets = raw.map((x: any, i: number) => ({
    key: x.key, summary: '', status: x.status, done: x.category === 'done', epicKey: epicOf(x), assigneeId: null, assigneeName: null,
    originalDays: null, remainingDays: null, origSec: x.orig, remSec: x.rem, resolution: x.resolution, rank: i, sprint: null,
    sprints: x.sprints.map((s: any) => ({ id: String(s.id), name: s.name, state: s.state, startDate: null, endDate: null })),
  }));
  const cal = [
    { name: 'Q4 2026 Sprint 4', startDate: '2026-11-13', endDate: '2026-11-26', boards: { 'Data Platform': 8575 } },
    { name: 'Q4 2026 Sprint 5', startDate: '2026-11-27', endDate: '2026-12-10', boards: { 'Data Platform': 8576 } },
    { name: 'Q4 2026 Sprint 6', startDate: '2026-12-11', endDate: '2026-12-24', boards: { 'Data Platform': 8577 } },
  ];
  const r = buildReport({
    project: 'Parity', date: '2026-11-13', tickets, cal, engineers: 4,
    epics: [{ key: 'EP-1', summary: 'M2 Block indexing', status: '', done: false, dueDate: null }, { key: 'EP-2', summary: 'M3 Record-scoped search', status: '', done: false, dueDate: null }],
    sprints: [{ name: 'Q4 2026 Sprint 4', label: 'Sprint 4', days: 8, capacity: 32 }, { name: 'Q4 2026 Sprint 5', label: 'Sprint 5', days: 8, capacity: 32 }],
    prev: parseSnapshot(JSON.stringify(fx('forecast-prev.json'))),
  });
  assert.equal(r.markdown, readFileSync(new URL('./fixtures/forecast-report.md', import.meta.url), 'utf8'));
  assert.equal(r.snapshot.rt, 13.75);
  assert.deepEqual(r.snapshot.t['LP-5'], [43200, 43200, 'c']);
  assert.throws(() => parseSnapshot('not json'));
  // the per-person split (unassigned here) adds up to the table's total
  const split = Object.values(r.loadByPerson).reduce((t, x) => t + x.sprints.reduce((a, b) => a + b, 0) + x.none, 0);
  assert.ok(Math.abs(split - r.totalRemaining) < 1e-9);
});

test('progress: measured from Sprint 1 when that is earlier than the project start', () => {
  const s1 = { name: 'Q4 2026 Sprint 1', state: 'closed' as const, startDate: '2026-10-02', endDate: '2026-10-15' };
  const ts = [
    tk('D-1', { assigneeId: 'a', originalDays: 5, remainingDays: 0, done: true, resolvedDate: '2026-10-09', sprint: s1 }), // delivered in Sprint 1
    tk('O-1', { assigneeId: 'a', originalDays: 5 }),
  ];
  const own = evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-19');
  assert.equal(own.progressFrom, '2026-11-13');
  assert.equal(own.carriedIn, 5); // before the project start
  assert.equal(own.workDone, 0);
  const s1on = evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-19', { progressFrom: '2026-10-02' });
  assert.equal(s1on.progressFrom, '2026-10-02');
  assert.equal(s1on.carriedIn, 0);
  assert.equal(s1on.workDone, 5);             // Sprint 1's delivery now counts
  assert.equal(s1on.workTaken, 10);
  assert.equal(s1on.burned, 34);              // 2 Oct → 18 Nov: 34 weekdays
  assert.equal(s1on.available, 40);           // 2 Oct → 26 Nov
  // a later "progressFrom" never moves the start forward
  assert.equal(evaluateProject(PR, [E1], ts, same, dayOf(), '2026-11-19', { progressFrom: '2026-12-01' }).progressFrom, '2026-11-13');
});

// ---- people allocation ------------------------------------------------------------
test('allocation: one person across two projects, per sprint, after their own leave', () => {
  const S4 = { name: 'Q4 2026 Sprint 4', state: 'active' as const, startDate: '2026-11-13', endDate: '2026-11-26' };
  const S5 = { name: 'Q4 2026 Sprint 5', state: 'future' as const, startDate: null, endDate: null };
  const E2: ProjectEpic = { key: 'E-2', summary: 'Epic two', status: 'To Do', done: false, dueDate: null };
  const shared = tk('T-3', { epicKey: 'E-1', assigneeId: 'a', originalDays: 2, remainingDays: 2, sprint: S5 });
  const sources = [
    { projectId: 'p1', projectName: 'One', epics: [E1], tickets: [
      tk('T-1', { assigneeId: 'a', originalDays: 4, remainingDays: 1, sprint: S4 }), // 3 burned + 1 left
      shared,
      tk('T-5', { assigneeId: 'a', originalDays: 1, remainingDays: 1 }),           // no sprint → backlog
      tk('T-6', { originalDays: 2, remainingDays: 2, sprint: S4 }),                // unassigned
    ] },
    { projectId: 'p2', projectName: 'Two', epics: [E2, E1], tickets: [
      tk('T-2', { epicKey: 'E-2', assigneeId: 'a', originalDays: 5, remainingDays: 5, sprint: S4 }),
      shared, // linked to both projects: counted once
      tk('T-4', { epicKey: 'E-2', assigneeId: 'b', originalDays: 1, remainingDays: 0, done: true, sprint: S4 }),
    ] },
  ];
  // a: 2 days of leave in Sprint 4 (one of them half) → 10 working, 1.5 leave, 8.5 available
  const day = dayOf({ 'a|2026-11-16': 1, 'a|2026-11-17': 0.5 });
  const r = allocation(sources, CAL, same, day, '2026-11-19', '2026-11-26');
  assert.deepEqual(r.sprints.map((s) => [s.name, s.state]), [['Q4 2026 Sprint 4', 'active'], ['Q4 2026 Sprint 5', 'future']]); // S5 kept: open work there
  const a = r.people.find((p) => p.id === 'a')!;
  const [c4, c5] = a.cells;
  assert.deepEqual([c4.working, c4.leave, c4.available], [10, 1.5, 8.5]);
  assert.deepEqual(c4.leaveDates, [{ day: '2026-11-16', out: 1 }, { day: '2026-11-17', out: 0.5 }]);
  assert.deepEqual(c4.items.map((i) => [i.epicKey, i.jira, i.remaining]), [['E-2', 5, 5], ['E-1', 4, 1]]);
  assert.equal(c4.jira, 9);
  assert.equal(Math.round(c4.load * 1000) / 1000, 1.059); // 9 ÷ 8.5 → over
  assert.equal(c4.band, 'red');
  assert.equal(c4.availableAhead, 6);       // Thu 19 – Thu 26: 6 working days, no leave left
  assert.equal(c4.loadAhead, 1);            // 6 left ÷ 6 ahead
  assert.deepEqual([c5.available, c5.jira, c5.items.length], [10, 2, 1]);
  assert.deepEqual(a.backlog, { remaining: 1, tickets: 1, items: [{ epicKey: 'E-1', jira: 1, done: 0, remaining: 1, tickets: 1, open: 1 }] });
  assert.deepEqual(a.epics, ['E-1', 'E-2']); // most days first: E-1 4+2+1, E-2 5
  assert.deepEqual(a.projects.sort(), ['p1', 'p2']);
  // epic E-1 knows both projects; unassigned work is kept apart
  assert.deepEqual(r.epics.find((e) => e.key === 'E-1')!.projects.map((p) => p.id), ['p1', 'p2']);
  assert.deepEqual(r.unassigned[0], { jira: 2, remaining: 2, tickets: 1 });
  // b only has a done ticket in S4: still on the board for that sprint
  const b = r.people.find((p) => p.id === 'b')!;
  assert.deepEqual([b.cells[0].jira, b.cells[0].remaining, b.cells[1].tickets], [1, 0, 0]);
});

// ---- projects side bar: capacity burn across projects ------------------------------
test('burn: per sprint across projects, each person counted once', () => {
  const person = (id: string, available: number, elapsed: number, assigned = true) => ({ id, working: 10, leave: 10 - available, available, elapsed, assigned });
  const sp = (name: string, startDate: string, state: 'past' | 'active' | 'future', x: Partial<Parameters<typeof mergeBurn>[0][0]['sprints'][0]>) =>
    ({ name, startDate, endDate: startDate, state, available: 0, done: 0, committed: 0, remaining: 0, tickets: 0, open: 0, assignedPeople: 0, people: [], ...x });
  const r = mergeBurn([
    { id: 'p1', name: 'One', sprints: [
      sp('S3', '2026-10-30', 'past', { available: 10, done: 6, committed: 6, tickets: 2, assignedPeople: 1, people: [person('a', 10, 10)] }),
      sp('S4', '2026-11-13', 'active', { available: 18, done: 4, committed: 12, remaining: 8, tickets: 3, open: 2, assignedPeople: 2, people: [person('a', 8, 4), person('b', 10, 5)] }),
      sp('S5', '2026-11-27', 'future', {}), // no tickets: left out
    ] },
    { id: 'p2', name: 'Two', sprints: [
      sp('S4', '2026-11-13', 'active', { available: 8, done: 1, committed: 6, remaining: 5, tickets: 1, open: 1, assignedPeople: 1,
        people: [person('a', 8, 4), person('c', 10, 5, false)] }), // a again; c has no ticket here
    ] },
  ]);
  assert.deepEqual(r.sprints.map((s) => s.name), ['S3', 'S4']);
  const s4 = r.sprints[1];
  assert.deepEqual([s4.people, s4.available, s4.elapsed, s4.done, s4.committed, s4.remaining], [2, 18, 9, 5, 18, 13]); // a once, not 26 d
  assert.equal(Math.round(s4.burnedPct! * 100), 28);
  assert.equal(s4.load, 1);
  assert.equal(s4.pace, 'behind'); // 28% burned vs 50% of the time passed
  assert.deepEqual(s4.parts.map((p) => [p.name, p.available, p.committed]), [['One', 18, 12], ['Two', 8, 6]]);
  assert.deepEqual([r.total.available, r.total.elapsed, r.total.done, r.total.committed], [28, 19, 11, 24]);
  assert.deepEqual(mergeBurn([]).total, { sprints: 0, available: 0, elapsed: 0, done: 0, committed: 0, remaining: 0, burnedPct: 0, elapsedPct: 0, load: 0 });
});

// ---- baseline: the project's high-level original estimate --------------------------
test('baseline: project issue estimate first, else the epics’ own, else none', () => {
  // COS-3815-like: 1,015,200 s on the project issue = 47 d of 6 h; tickets now 75.34 d
  const e = mapEpic({ key: 'E-1', fields: { summary: 'x', status: { name: 'Done', statusCategory: { key: 'done' } }, timeoriginalestimate: 172800 } })!;
  assert.equal(e.estimateDays, 8);
  assert.deepEqual(baselineOf({ estimateDays: 47 }, [e], 75.34), { days: 47, source: 'project', epicSum: 8, tickets: 75.34, growth: 28.34, growthPct: 0.603, fetched: true });
  // an Idea has no estimate: fall back to its epics' own
  assert.deepEqual(baselineOf({ estimateDays: null }, [{ estimateDays: 8 }, { estimateDays: null }, { estimateDays: 12 }], 18), { days: 20, source: 'epics', epicSum: 20, tickets: 18, growth: -2, growthPct: -0.1, fetched: true });
  // nothing estimated anywhere
  assert.equal(baselineOf({ estimateDays: null }, [{ estimateDays: null }], 5).days, null);
  // a snapshot from before estimates were read: ask for a refresh
  assert.equal(baselineOf({}, [{}], 5).fetched, false);
});

// ---- estimate by quarter label ------------------------------------------------------
test('quarters: labels parsed; estimate split by epic label, multi-quarter epics by sprint', () => {
  assert.deepEqual(quarterLabels(['Q4-2026', 'block-join', 'q3_2026', 'Q3 2026', 'nested-json']), ['Q3-2026', 'Q4-2026']);
  assert.deepEqual(quarterLabels(undefined), []);
  const S = (name: string) => ({ name, state: 'closed' as const, startDate: null, endDate: null });
  const ep = (key: string, quarters?: string[]): ProjectEpic => ({ key, summary: key, status: '', done: false, dueDate: null, quarters });
  const epics = [ep('A', ['Q3-2026']), ep('B', ['Q3-2026', 'Q4-2026']), ep('C')];
  const r = quarterTotals(epics, [
    tk('A-1', { epicKey: 'A', originalDays: 4, remainingDays: 0, done: true }),
    tk('B-1', { epicKey: 'B', originalDays: 3, remainingDays: 0, done: true, sprint: S('Data_Platform_2026_Q3_Sprint6') }), // → Q3
    tk('B-2', { epicKey: 'B', originalDays: 5, remainingDays: 2, sprint: S('Q4 2026 Sprint 4') }),                         // → Q4
    tk('B-3', { epicKey: 'B', originalDays: 1, remainingDays: 1 }),                                                        // no sprint → latest (Q4)
    tk('C-1', { epicKey: 'C', originalDays: 2, remainingDays: 2 }),                                                        // unlabelled
  ]);
  assert.deepEqual(r.map((q) => [q.quarter, q.epics, q.estimate, q.done, q.remaining]), [
    ['Q3-2026', ['A', 'B'], 7, 7, 0],
    ['Q4-2026', ['B'], 6, 3, 3],
    [null, ['C'], 2, 0, 2],
  ]);
  assert.equal(r.reduce((a, q) => a + q.estimate, 0), 15); // parts add up to the total
  assert.deepEqual(quarterTotals([ep('X')], [tk('X-1', { epicKey: 'X', originalDays: 1 })]), []); // no labels anywhere: nothing to split
});

// ---- a closed epic closes its open tickets ------------------------------------------
test('closed epic: open tickets closed out — 0 remaining, 100% done, in health and the report', () => {
  // LP-76914-like: closed epic, 8 d delivered, 2 tickets (6 d) left open in Jira, one cancelled
  const epic: ProjectEpic = { key: 'E-9', summary: 'Spike', status: 'Closed', done: true, dueDate: null, estimateDays: 16 };
  const open1 = tk('T-91', { epicKey: 'E-9', originalDays: 4, remainingDays: 4, origSec: 4 * 21600, remSec: 4 * 21600 });
  const raw = [
    tk('T-90', { epicKey: 'E-9', originalDays: 8, remainingDays: 0, done: true, resolution: 'Done', origSec: 8 * 21600, remSec: 0 }),
    open1,
    tk('T-92', { epicKey: 'E-9', originalDays: 2, remainingDays: 2, origSec: 2 * 21600, remSec: 2 * 21600 }),
    tk('T-93', { epicKey: 'E-9', originalDays: 6, remainingDays: 0, done: true, resolution: 'Invalid', origSec: 6 * 21600, remSec: 0 }),
  ];
  const ts = closeWithEpics([epic], raw);
  assert.equal(raw[1].closedWithEpic, undefined); // input untouched
  assert.deepEqual(ts.map((x) => !!x.closedWithEpic), [false, true, true, false]);
  assert.deepEqual([...closedOutByEpic(ts)], [['E-9', { tickets: 2, days: 6, keys: ['T-91', 'T-92'], subtasks: 0, parents: [] }]]);
  // health: cancelled + closed-out tickets are left out → 8 of 8 d, nothing remaining
  const live = ts.filter((x) => !x.closedWithEpic && !(x.done && x.resolution === 'Invalid'));
  assert.deepEqual([workTotals(live).done, workTotals(live).remaining, workTotals(live).current], [8, 0, 8]);
  // the report row: 8 active, 8 delivered, 0 remaining → 100%
  const r = buildReport({ project: 'x', date: '2026-11-17', epics: [epic], tickets: ts, sprints: [], engineers: 0, cal: [], prev: null });
  assert.deepEqual([r.epics[0].est, r.epics[0].done, r.epics[0].rem], [8, 8, 0]);
  // an open epic keeps its open tickets
  assert.equal(closeWithEpics([{ ...epic, done: false }], [open1])[0].closedWithEpic, undefined);
});

test('closed story: its open sub-tasks are closed out even when the epic is open', () => {
  // LP-76918-like: a story closed as Invalid, two sub-tasks never closed (invisible in Jira's epic view)
  const epic: ProjectEpic = { key: 'E-5', summary: 'x', status: 'In Progress', done: false, dueDate: null };
  const ts = closeWithEpics([epic], [
    tk('S-1', { epicKey: 'E-5', originalDays: 6, remainingDays: 0, done: true, resolution: 'Invalid' }),
    tk('S-2', { epicKey: 'E-5', originalDays: 4, remainingDays: 4, subtask: true, parentKey: 'S-1' }),
    tk('S-3', { epicKey: 'E-5', originalDays: 2, remainingDays: 2, subtask: true, parentKey: 'S-1' }),
    tk('S-4', { epicKey: 'E-5', originalDays: 3, remainingDays: 3 }),                               // open story: stays open
    tk('S-5', { epicKey: 'E-5', originalDays: 1, remainingDays: 1, subtask: true, parentKey: 'S-4' }), // sub-task of an open story: stays
  ]);
  assert.deepEqual(ts.map((x) => x.closedBy ?? null), [null, 'story', 'story', null, null]);
  assert.deepEqual(closedOutByEpic(ts).get('E-5'), { tickets: 2, days: 6, keys: ['S-2', 'S-3'], subtasks: 2, parents: ['S-1'] });
});

// ---- actual available capacity: max 8 d a person a sprint ---------------------------
test('schedulable: available, capped at 8 d a sprint, scaled for the part left', () => {
  const [a, b] = ['2026-11-13', '2026-11-26']; // Fri 13 – Thu 26: 10 weekdays
  assert.equal(schedulable(10, a, b, a, b), 8);       // full sprint, no leave → 8, not 10
  assert.equal(schedulable(6.5, a, b, a, b), 6.5);    // leave brings them under the cap → their available days
  assert.equal(schedulable(6, '2026-11-19', b, a, b), 4.8); // from Thu 19: 6 of 10 weekdays left → cap 4.8
  assert.equal(schedulable(3, '2026-11-19', b, a, b), 3);
  assert.equal(schedulable(0, a, b, a, b), 0);
});

// ---- release readiness (Requirements Baseline v1) ----
import { artifactOf, buildsOf, catOf, inferPlanningDay, releaseView, RELEASE_EPIC_KEY, burnedSec, quarterBurn, quarterOf, releaseEpicJql, type ReleaseTask } from '../backend/domain/release.ts';
import { mapReleaseTask } from '../backend/jira/releaseMappers.ts';

const rt = (o: Partial<ReleaseTask> & { key: string; summary: string }): ReleaseTask => ({
  status: 'To Do', cat: 'todo', type: 'Task', assigneeId: null, assigneeName: null, created: '2026-10-01T09:00:00.000+0000',
  dueDate: null, resolved: null, origSec: null, remSec: null, spentSec: null, fixVersions: [], ...o,
});
const relEpic = { key: 'LP-78935', summary: 'Release activities - 8.0.0.0', status: 'In Progress', cat: 'inprogress' as const, created: null, dueDate: null };

test('release: artifact rules apply in order, case-insensitive, whole words where required', () => {
  assert.equal(artifactOf('Patch Installation on AZURE'), 'Azure');
  assert.equal(artifactOf('Patch Installation on AMI'), 'AMI'); // rule 2 beats rule 7
  assert.equal(artifactOf('Deployment of build to SaaS Stage Environment'), 'SaaS');
  assert.equal(artifactOf('Upload Plugins in Customer Portal'), 'Plugins');
  assert.equal(artifactOf('[Patch] - Feature Upgrade Test'), 'Patch');
  assert.equal(artifactOf('Sanity Testing on Snyk Reported Bugs'), 'Other release tasks');
  assert.equal(artifactOf('Upload VHD'), 'Azure');
  assert.equal(artifactOf('Camino review'), 'Other release tasks'); // "ami" inside a word is not AMI
  assert.equal(artifactOf('Isolation tests'), 'Other release tasks'); // nor "iso"
  assert.equal(artifactOf('Build the ISO'), 'ISO');
  assert.equal(artifactOf('Export OVA'), 'OVA');
});

test('release: build tags, single and multiple', () => {
  assert.deepEqual(buildsOf('[Build-3] Patch test'), [3]);
  assert.deepEqual(buildsOf('[Build-3, 4, 5] Patch test'), [3, 4, 5]);
  assert.deepEqual(buildsOf('[build-12]'), [12]);
  assert.deepEqual(buildsOf('Patch test'), []);
});

test('release: epic key filter and status categories', () => {
  assert.ok(RELEASE_EPIC_KEY.test('LP-78935'));
  assert.ok(!RELEASE_EPIC_KEY.test('LP-12345678'));
  assert.ok(!RELEASE_EPIC_KEY.test('XP-1'));
  for (const k of ['COM-12', 'LPSM-3', 'COS-4815']) assert.ok(RELEASE_EPIC_KEY.test(k), k);
  assert.ok(!RELEASE_EPIC_KEY.test('COMX-1'));
  assert.ok(!RELEASE_EPIC_KEY.test('LP-1 OR 1=1'));
  assert.equal(catOf('done'), 'done');
  assert.equal(catOf('indeterminate'), 'inprogress');
  assert.equal(catOf('new'), 'todo');
  // a status named Scheduled is its own state, whichever category Jira files it under
  assert.equal(catOf('new', 'Scheduled'), 'scheduled');
  assert.equal(catOf('indeterminate', ' scheduled '), 'scheduled');
  assert.equal(catOf('done', 'Scheduled'), 'done');
  assert.equal(catOf('new', 'Rescheduled'), 'todo');
});

test('release: scheduled tasks are counted on their own and stay open', () => {
  const ts = [
    rt({ key: 'LP-1', summary: 'OVA build', cat: 'scheduled', assigneeId: 'a', assigneeName: 'Alex', origSec: 7200, remSec: 7200 }),
    rt({ key: 'LP-2', summary: 'OVA upload', cat: 'todo', assigneeId: 'a', assigneeName: 'Alex', origSec: 3600, remSec: 3600 }),
    rt({ key: 'LP-3', summary: 'AMI build', cat: 'done' }),
  ];
  const v = releaseView(relEpic, ts, '2026-11-17');
  assert.deepEqual(v.counts, { total: 3, done: 1, inprogress: 0, scheduled: 1, todo: 1 });
  assert.equal(v.hours.remaining, 3);                                   // scheduled work is still left to do
  assert.equal(v.artifacts.find((a) => a.artifact === 'OVA')!.state, 'notstarted');
  assert.equal(v.assignees[0].scheduled, 1);
});

test('release: planning day = most tasks created, earliest on a tie', () => {
  const ts = [rt({ key: 'A', summary: '', created: '2026-10-02T10:00:00Z' }), rt({ key: 'B', summary: '', created: '2026-10-02T11:00:00Z' }),
    rt({ key: 'C', summary: '', created: '2026-10-05T10:00:00Z' }), rt({ key: 'D', summary: '', created: '2026-10-05T10:00:00Z' })];
  assert.equal(inferPlanningDay(ts), '2026-10-02');
});

test('release: metrics over the epic children', () => {
  const v80 = { id: '100', name: '8.0.0.0', releaseDate: '2026-12-01', released: false };
  const v711 = { id: '90', name: '7.11.0.2', releaseDate: '2026-09-01', released: true };
  const tasks = [
    rt({ key: 'LP-1', summary: '[Build-2] Patch Installation on AMI', cat: 'done', assigneeId: 'a', assigneeName: 'Alex', origSec: 7200, remSec: 3600, spentSec: 7200, fixVersions: [v80], dueDate: '2026-11-01' }),
    rt({ key: 'LP-2', summary: '[Build-3, 4] [Patch] - Feature Upgrade Test', cat: 'inprogress', assigneeId: 'a', assigneeName: 'Alex', origSec: 36000, remSec: 18000, fixVersions: [v80], dueDate: '2026-11-10' }),
    rt({ key: 'LP-3', summary: 'Upload Plugins in Customer Portal', cat: 'todo', assigneeId: 'b', assigneeName: 'Sam', origSec: 10800, remSec: 10800, fixVersions: [v711], dueDate: '2026-12-01' }),
    rt({ key: 'LP-4', summary: 'Sanity Testing', cat: 'todo', created: '2026-10-08T10:00:00Z' , origSec: 3600, remSec: 3600 }),
  ];
  const v = releaseView(relEpic, tasks, '2026-11-17');
  assert.deepEqual(v.counts, { total: 4, done: 1, inprogress: 1, scheduled: 0, todo: 2 });
  assert.equal(v.pctDone, 25);
  assert.equal(v.hours.estimate, 16);
  assert.equal(v.hours.remaining, 9);      // Done task's leftover 1 h is excluded
  assert.equal(v.hours.logged, 2);
  assert.equal(v.days.estimate, 2.7);      // 16 h / 6
  assert.equal(v.days.duration, 2);        // Alex: 12 h / 6 — the most-loaded person, not the sum
  assert.equal(v.days.durationBy, 'Alex');
  assert.equal(v.planning.day, '2026-10-01');
  assert.equal(v.scopeAdded.tasks, 1);
  assert.equal(v.scopeAdded.hours, 1);
  assert.equal(v.builds.triggered, 4);
  // LP-3 and LP-4 have no tag: they count as Build-1 and are still listed as untagged
  assert.deepEqual(v.builds.rows.map((r) => [r.build, r.tasks, r.done]), [[1, 2, 0], [2, 1, 1], [3, 1, 0], [4, 1, 0]]);
  assert.deepEqual(v.builds.untagged, ['LP-3', 'LP-4']);
  assert.deepEqual(v.tasks.map((t) => t.buildDefault), [false, false, true, true]);
  assert.deepEqual(v.overdue.map((t) => t.key), ['LP-2']); // LP-1 is Done, LP-4 has no due date
  assert.equal(v.release.date, '2026-12-01');
  assert.equal(v.release.daysTo, 14);
  const art = Object.fromEntries(v.artifacts.map((a) => [a.artifact, a]));
  assert.equal(art.AMI.state, 'complete');
  assert.equal(art.Patch.state, 'inprogress');
  assert.equal(art.Patch.latestBuild, 4);
  assert.equal(art.Plugins.state, 'notstarted');
  assert.equal(art.Plugins.latestBuild, 1);    // untagged → Build-1
  assert.equal(art.ISO.latestBuild, null);       // no tasks, no build
  assert.equal(art.ISO.state, 'none');
  assert.deepEqual(v.gaps.otherFixVersion, ['LP-3']);
  assert.deepEqual(v.gaps.noFixVersion, ['LP-4']);
  assert.deepEqual(v.gaps.noBuildTag, ['LP-3', 'LP-4']);
  assert.equal(v.assignees.at(-1)!.name, 'Unassigned');
  assert.equal(v.assignees[0].loggedH, 2); // Alex logged 2 h of a 12 h estimate
  // a hand-picked planning date wins
  const m = releaseView(relEpic, tasks, '2026-11-17', { planningDate: '2026-10-08' });
  assert.equal(m.planning.day, '2026-10-08');
  assert.equal(m.scopeAdded.tasks, 0);
});

test('release: task mapper reads Jira JSON', () => {
  const t = mapReleaseTask({ key: 'LP-9', fields: { summary: 'x', status: { name: 'In Review', statusCategory: { key: 'indeterminate' } }, timeoriginalestimate: 3600, timespent: null,
    fixVersions: [{ id: '10', name: 'Not Applicable' }, { id: 11, name: '8.0.0.0', releaseDate: '2026-12-01' }], created: '2026-10-01T10:00:00.000+0545', duedate: '2026-11-01' } })!;
  assert.equal(t.cat, 'inprogress');
  assert.equal(t.origSec, 3600);
  assert.equal(t.spentSec, null);
  assert.deepEqual(t.fixVersions.map((v) => [v.id, v.releaseDate]), [['10', null], ['11', '2026-12-01']]);
});

// ---- widget grid geometry (src/components/gridLayout.ts) ----
import { columnsFor, columnsOf, dropPlan, pack, rowsFor, rowUnit, unitsPx, visualOrder } from '../src/components/gridLayout.ts';

{
  // 5 columns of 100 px (gap 14): widgets 1–4 one column each, 5 is full width
  const H: Record<string, number> = { w1: 200, w2: 120, w3: 300, w4: 150, w5: 100 };
  const S: Record<string, number> = { w1: 1, w2: 1, w3: 1, w4: 1, w5: 6 };
  const base = { span: (k: string) => S[k], height: (k: string) => H[k], cols: 5, colW: 100 };
  const order = ['w1', 'w2', 'w3', 'w4', 'w5'];
  const step = 114;

  test('grid: masonry fills the shortest column; a span is capped to the columns', () => {
    const { pos } = pack({ ...base, order });
    assert.deepEqual(order.map((k) => pos.get(k)!.col), [0, 1, 2, 3, 0]);
    assert.equal(pos.get('w5')!.span, 5);
    assert.equal(pos.get('w5')!.top, 314); // under the tallest (w3: 300 + gap)
  });

  test('grid: dragging widget 2 onto column 4 moves only it sideways', () => {
    const at = columnsOf(pack({ ...base, order }).pos);
    const plan = dropPlan({ ...base, order, key: 'w2', at, left: 3 * step + 5, top: 0 });
    assert.equal(plan.col, 3);
    const { pos } = pack({ ...base, order: plan.order, col: (k) => (k === 'w2' ? plan.col : at[k]) });
    assert.equal(pos.get('w1')!.col, 0); assert.equal(pos.get('w3')!.col, 2); assert.equal(pos.get('w4')!.col, 3);
    assert.equal(pos.get('w2')!.col, 3);
    assert.equal(pos.get('w2')!.top, 0);                 // it takes the top of column 4…
    assert.equal(pos.get('w4')!.top, 120 + 14);          // …and widget 4 slides down under it
  });

  test('grid: the empty 5th column is a drop target', () => {
    const at = columnsOf(pack({ ...base, order }).pos);
    const plan = dropPlan({ ...base, order, key: 'w3', at, left: 4 * step, top: 0 });
    const { pos } = pack({ ...base, order: plan.order, col: (k) => (k === 'w3' ? plan.col : at[k]) });
    assert.deepEqual([pos.get('w3')!.col, pos.get('w3')!.top], [4, 0]);
    assert.deepEqual(['w1', 'w2', 'w4'].map((k) => pos.get(k)!.col), [0, 1, 3]); // nobody else moved sideways
  });

  test('grid: dropping low in a column stacks the widget below the others there', () => {
    const at = columnsOf(pack({ ...base, order }).pos);
    const plan = dropPlan({ ...base, order, key: 'w4', at, left: 0, top: 260 });
    const { pos } = pack({ ...base, order: plan.order, col: (k) => (k === 'w4' ? plan.col : at[k]) });
    assert.deepEqual([pos.get('w4')!.col, pos.get('w4')!.top], [0, 214]); // under w1 (200 + gap)
    assert.equal(pos.get('w1')!.top, 0);
  });

  test('grid: widening widget 1 keeps the others in their columns', () => {
    const at = columnsOf(pack({ ...base, order }).pos);
    const wide = { ...base, span: (k: string) => (k === 'w1' ? 2 : S[k]) };
    const { pos } = pack({ ...wide, order, col: (k) => at[k] });
    assert.deepEqual([pos.get('w1')!.col, pos.get('w1')!.span], [0, 2]);
    assert.equal(pos.get('w2')!.col, 1);
    assert.equal(pos.get('w2')!.top, 214);              // w2 slides down under the widened w1
    assert.equal(pos.get('w3')!.top, 0);
  });

  test('grid: visual order is top-to-bottom, left-to-right', () => {
    const { pos } = pack({ ...base, order });
    assert.deepEqual(visualOrder(pos), ['w1', 'w2', 'w3', 'w4', 'w5']);
  });
}

test('grid units: rows fill the visible height exactly; widgets snap to 1–4 rows', () => {
  for (const h of [600, 760, 900, 1200]) {
    const { rows, rowH } = rowUnit(h);
    assert.ok(rows >= 2 && rows <= 4);
    assert.ok(Math.abs(unitsPx(rows, rowH) - h) < 0.01, `rows fill ${h}px`);
  }
  assert.equal(rowUnit(900).rows, 4);
  assert.equal(rowUnit(600).rows, 2);
  const rowH = 200;
  assert.equal(rowsFor(150, rowH), 1);
  assert.equal(rowsFor(200, rowH), 1);
  assert.equal(rowsFor(201, rowH), 2);
  assert.equal(rowsFor(414, rowH), 2);   // 2 rows = 200 + 14 + 200
  assert.equal(rowsFor(5000, rowH), 4);  // capped: the rest opens in "More"
  assert.equal(columnsFor(1700, 300, 4), 4);
  assert.equal(columnsFor(500, 300, 4), 1);
});

test('wfhConflicts: leave on an approved WFH day is flagged; pending WFH, denied leave and other people are not', async () => {
  const { wfhConflicts } = await import('../backend/domain/dashboard.ts');
  const R = (id: string, e: string, status: 'planned' | 'draft' | 'denied', typeName: string) =>
    ({ id, employeeId: e, person: 'P' + e, team: 'T', status, typeName, startDate: '2026-11-23', endDate: '2026-11-25' });
  const recs = [
    R('w1', 'a', 'planned', 'Work From Home'), R('l1', 'a', 'draft', 'Annual Leave'),   // clash, leave pending
    R('w2', 'b', 'draft', 'Work From Home'), R('l2', 'b', 'draft', 'Annual Leave'),     // WFH not approved: no clash
    R('w3', 'c', 'planned', 'Work From Home'), R('l3', 'c', 'denied', 'Sick Leave'),    // leave denied: no clash
    R('l4', 'a', 'planned', 'Sick Leave'),                                              // a: approved leave too
  ];
  const D = (requestId: string, employeeId: string, day: string) => ({ requestId, employeeId, day, fraction: 1 });
  const days = [
    D('w1', 'a', '2026-11-23'), D('w1', 'a', '2026-11-24'), D('l1', 'a', '2026-11-24'), D('l1', 'a', '2026-11-25'),
    D('l4', 'a', '2026-11-23'),
    D('w2', 'b', '2026-11-23'), D('l2', 'b', '2026-11-23'),
    D('w3', 'c', '2026-11-23'), D('l3', 'c', '2026-11-23'),
  ];
  const c = wfhConflicts(recs, days, '2026-11-20', '2026-12-31');
  assert.deepEqual(c.map((x) => [x.leaveId, x.leaveStatus, x.wfhId, x.days]), [
    ['l4', 'planned', 'w1', ['2026-11-23']],
    ['l1', 'draft', 'w1', ['2026-11-24']],
  ]);
  assert.equal(wfhConflicts(recs, days, '2026-11-25', '2026-12-31').length, 0); // window excludes the clash days
  const { upcomingClashes } = await import('../backend/domain/dashboard.ts');
  assert.deepEqual(upcomingClashes(c, '2026-11-24').map((x) => [x.leaveId, x.days]), [['l1', ['2026-11-24']]]); // the 23rd has passed
});

test('sprintScope: committed vs pulled from the next sprint vs backlog vs new vs pushed out', async () => {
  const { sprintScope } = await import('../backend/domain/sprintScope.ts');
  const cal = [
    { name: 'Q4 2026 Sprint 4', startDate: '2026-11-13', endDate: '2026-11-26' },
    { name: 'Q4 2026 Sprint 5', startDate: '2026-11-27', endDate: '2026-12-10' },
  ];
  const s4 = { id: '41', name: 'DP_2026_Q4_Sprint4', state: 'active' as const, startDate: '2026-11-13', endDate: '2026-11-26' };
  const s5 = { id: '51', name: 'DP_2026_Q4_Sprint5', state: 'future' as const, startDate: null, endDate: null };
  const T = (key: string, days: number, done: boolean, sprints: (typeof s4 | typeof s5)[], extra: object = {}) => ({
    key, summary: key, status: done ? 'Done' : 'In Progress', done, epicKey: 'E', assigneeId: null, assigneeName: null,
    originalDays: days, remainingDays: done ? 0 : days, origSec: days * 21600, remSec: done ? 0 : days * 21600,
    sprint: sprints[sprints.length - 1] ?? null, sprints, rank: 0, ...extra });
  const ch = (at: string, from: (typeof s4 | typeof s5)[], to: (typeof s4 | typeof s5)[]) => ({
    at: at + 'T10:00:00.000+0545', from: from.map((s) => ({ id: s.id, name: s.name })), to: to.map((s) => ({ id: s.id, name: s.name })) });
  const tickets = [
    T('A', 3, true, [s4]),                         // planned before the start, done
    T('B', 2, false, [s4]),                        // no sprint history: there from the start
    T('C', 4, false, [s4]),                        // pulled forward from Sprint 5 mid-sprint
    T('D', 1, true, [s4]),                         // created mid-sprint straight into it
    T('E', 5, false, [s5]),                        // pushed out to Sprint 5
    T('F', 2, false, [s4]),                        // from the backlog mid-sprint
    T('G', 9, true, [s4], { resolution: 'Won\'t Do' }), // cancelled: ignored
    T('H', 6, false, [s5]),                        // only ever in Sprint 5
  ];
  const history = {
    A: [ch('2026-11-12', [], [s4])], B: [],
    C: [ch('2026-11-10', [], [s5]), ch('2026-11-18', [s5], [s4])],
    E: [ch('2026-11-12', [], [s4]), ch('2026-11-21', [s4], [s5])],
    F: [ch('2026-11-20', [], [s4])], H: [ch('2026-11-10', [], [s5])], G: [],
  };
  const created = { A: '2026-11-01', B: '2026-11-01', C: '2026-11-01', D: '2026-11-19T09:00:00.000+0545', E: '2026-11-01', F: '2026-11-01', H: '2026-11-01' };
  const r = sprintScope({ sprint: cal[0], next: cal[1], cal, tickets: tickets as any, history, created });
  assert.deepEqual(r.committed.rows.map((x) => x.key), ['A', 'B']);
  assert.deepEqual([r.committed.days, r.committed.doneDays, r.committed.remaining], [5, 3, 2]);
  assert.deepEqual(r.added.rows.map((x) => [x.key, x.via]), [['C', 'next'], ['D', 'new'], ['F', 'backlog']]);
  assert.deepEqual(r.added.bySource, { next: 4, backlog: 2, new: 1, other: 0 });
  assert.deepEqual(r.removed.rows.map((x) => [x.key, x.via, x.at]), [['E', 'next', '2026-11-21']]);
  assert.deepEqual(r.nextChange, { pulledIn: 4, pushedOut: 5 });
  assert.equal(r.noHistory, 1); // D: Jira returned no history entry for it
});

test('sprintScope: the sprint start MOMENT splits initial from added scope (later the same day = added)', async () => {
  const { sprintScope } = await import('../backend/domain/sprintScope.ts');
  const cal = [{ name: 'Q4 2026 Sprint 4', startDate: '2026-11-13', endDate: '2026-11-26' }, { name: 'Q4 2026 Sprint 5', startDate: '2026-11-27', endDate: '2026-12-10' }];
  const s4 = { id: '41', name: 'DP_2026_Q4_Sprint4', state: 'active' as const, startDate: '2026-11-13', endDate: '2026-11-26', startedAt: '2026-11-13T10:00:00.000+0545' };
  const s5 = { id: '51', name: 'DP_2026_Q4_Sprint5', state: 'future' as const, startDate: null, endDate: null };
  const T = (key: string) => ({ key, summary: key, status: 'To Do', done: false, epicKey: 'E', assigneeId: null, assigneeName: null,
    originalDays: 1, remainingDays: 1, origSec: 21600, remSec: 21600, sprint: s4, sprints: [s4], rank: 0 });
  const ch = (at: string, from: object[], to: object[]) => ({ at, from: from.map((x: any) => ({ id: x.id, name: x.name })), to: to.map((x: any) => ({ id: x.id, name: x.name })) });
  const history = {
    P: [ch('2026-11-13T09:30:00.000+0545', [], [s4])],   // planned 30 min before the start
    L: [ch('2026-11-13T15:00:00.000+0545', [s5], [s4])], // pulled in 5 h after the start, same day
    N: [],                                                // created after the start, straight into the sprint
  };
  const created = { P: '2026-11-10T09:00:00.000+0545', L: '2026-11-10T09:00:00.000+0545', N: '2026-11-13T12:00:00.000+0545' };
  const r = sprintScope({ sprint: cal[0], next: cal[1], cal, tickets: ['P', 'L', 'N'].map(T) as any, history, created });
  assert.deepEqual(r.committed.rows.map((x) => x.key), ['P']);
  assert.deepEqual(r.added.rows.map((x) => [x.key, x.via]), [['L', 'next'], ['N', 'new']]);
  assert.equal(r.startedAt, '2026-11-13T04:15:00.000Z');
});

test('sprintCheck: a sound plan near the sprint end reads as carry-over, not over capacity', async () => {
  const { sprintCheck } = await import('../src/burn.ts');
  const s = { name: 'Q4 Sprint 4', startDate: '2026-11-13', endDate: '2026-11-26', state: 'active' as const,
    committed: 35, done: 15, remaining: 20, assignedPeople: 5, scheduleFull: 38, scheduleLeft: 9.6 };
  const c = sprintCheck(s, '2026-11-25');
  assert.equal(c.band, 'amber');
  assert.deepEqual([c.daysLeft, c.carryOver, c.overPlanned], [2, 10.4, 0]);
  assert.equal(c.text, 'Q4 Sprint 4: 35 d planned for 38 d of capacity (5 people) · 15 d done, 20 d still open with room for 9.6 d in the 2 working days left → about 10.4 d will carry over');
  assert.equal(sprintCheck({ ...s, committed: 44 }, '2026-11-25').band, 'red');                      // planned over capacity
  assert.equal(sprintCheck({ ...s, remaining: 8, done: 27 }, '2026-11-25').band, 'green');           // fits the days left
});

test('sprintName: calendar and Jira board names read the same', async () => {
  const { sprintName } = await import('../src/format.ts');
  for (const x of ['Q4 2026 Sprint 4', 'Data_Platform_2026_Q4_Sprint4', 'SOCWorkflow_Q4_26Sprint4', 'DI_Q4_26Sprint4']) assert.equal(sprintName(x), 'Q4 Sprint 4');
  assert.equal(sprintName('Backlog sweep'), 'Backlog sweep');
});

// ---- Jira timestamps: the bulk changelog sends epoch ms, the rest ISO ----
import { jiraTime } from '../backend/domain/sprintScope.ts';
test('jiraTime: epoch ms (number or digits) → ISO, ISO kept, junk dropped', () => {
  assert.equal(jiraTime(1763456789012), new Date(1763456789012).toISOString());
  assert.equal(jiraTime('1763456789012'), new Date(1763456789012).toISOString());
  assert.equal(jiraTime('2026-11-18T10:00:00.000+0100'), '2026-11-18T10:00:00.000+01:00');
  assert.equal(jiraTime('2026-11-18T10:00:00.000Z'), '2026-11-18T10:00:00.000Z');
  for (const v of [null, undefined, '', 'soon', NaN, {}]) assert.equal(jiraTime(v), null);
});

// ---- release schedule (Confluence) — the pure part; parsing is checked in a DOM ----
import { byProduct, columnOf, monthTotals, monthWindow, projectOf, releaseJiraLink, statusTone, versionForms, upcoming, type ScheduleRow } from '../src/releaseSchedule.ts';
const sr = (o: Partial<ScheduleRow> & { product: string; release_date: string }, i = 1): ScheduleRow =>
  ({ row: i, sprint: '', deployment: 'Cloud', version: '1.0', status: '', jira: [], ...o });
test('release schedule: header columns by text', () => {
  assert.equal(columnOf('Product'), 'product');
  assert.equal(columnOf('​Release date (planned)'), 'date');
  assert.equal(columnOf('Cloud/On-prem'), 'deployment');
  assert.equal(columnOf('on-prem'), 'deployment');
  assert.equal(columnOf('Version'), 'version');
  assert.equal(columnOf('STATUS'), 'status');
  assert.equal(columnOf('Sprint'), 'sprint');
  assert.equal(columnOf('Remarks'), null);
});
test('release schedule: window rolls over the year', () => {
  assert.deepEqual(monthWindow(new Date(2026, 10, 30)), { last: '2026-10', this: '2026-11', next: '2026-12' });
  assert.deepEqual(monthWindow(new Date(2026, 11, 31)), { last: '2026-11', this: '2026-12', next: '2027-01' });
  assert.deepEqual(monthWindow(new Date(2027, 0, 15)), { last: '2026-12', this: '2027-01', next: '2027-02' });
});
test('release schedule: upcoming = this + next month, de-duplicated, blanks filled, by date then product', () => {
  const win = { last: '2026-10', this: '2026-11', next: '2026-12' };
  const rows = [
    sr({ product: 'Fleet', release_date: '2026-12-04' }, 1),
    sr({ product: 'AC', release_date: '2026-12-04', status: 'IN PROGRESS', sprint: 'S5' }, 2),
    sr({ product: 'Logpoint', release_date: '2026-11-10', status: 'released' }, 3),
    sr({ product: 'fleet', release_date: '2026-12-04' }, 4),   // the same release in another quarter table
    sr({ product: 'LPSM', release_date: '2027-01-05' }, 5),    // outside the window
    sr({ product: 'Plugins / Unix', release_date: '' }, 6),    // no date
  ];
  const up = upcoming(rows, win);
  assert.deepEqual(up.map((r) => `${r.product}|${r.which}`), ['Logpoint|this', 'AC|next', 'Fleet|next']);
  assert.equal(up[2].sprint, 'No sprint set');
  assert.equal(up[2].status, 'Scheduled');
  assert.equal(up[1].sprint, 'S5');
  assert.deepEqual(monthTotals(up, win), [
    { which: 'this', month: '2026-11', releases: 1, shipped: 1, to_ship: 0 },
    { which: 'next', month: '2026-12', releases: 2, shipped: 0, to_ship: 2 },
  ]);
  assert.deepEqual(monthTotals([], win).map((t) => t.releases), [0, 0]);
  assert.deepEqual(byProduct(up).map((g) => g.product), ['Logpoint', 'AC', 'Fleet']);
});
test('release schedule: last + this month', () => {
  const win = { last: '2026-11', this: '2026-12', next: '2027-01' };
  const rows = [
    sr({ product: 'Logpoint', release_date: '2026-11-20', status: 'released' }, 1),
    sr({ product: 'Fleet', release_date: '2026-11-28' }, 2),             // last month, never marked released
    sr({ product: 'AC', release_date: '2026-12-10' }, 3),
    sr({ product: 'LPSM', release_date: '2027-01-05' }, 4),            // next month: not in this view
    sr({ product: 'Old', release_date: '2026-10-30' }, 5),             // two months back: not in any view
  ];
  const up = upcoming(rows, win, ['last', 'this']);
  assert.deepEqual(up.map((r) => `${r.product}|${r.which}`), ['Logpoint|last', 'Fleet|last', 'AC|this']);
  assert.deepEqual(monthTotals(up, win, ['this', 'last']), [               // calendar order whatever the order asked
    { which: 'last', month: '2026-11', releases: 2, shipped: 1, to_ship: 1 },
    { which: 'this', month: '2026-12', releases: 1, shipped: 0, to_ship: 1 },
  ]);
  assert.deepEqual(upcoming(rows, win, ['last', 'this', 'next']).map((r) => r.product), ['Logpoint', 'Fleet', 'AC', 'LPSM']);
});
test('release schedule: status tones', () => {
  assert.equal(statusTone('Released'), 'ok');
  assert.equal(statusTone('completed'), 'ok');
  assert.equal(statusTone('IN PROGRESS'), 'warn');
  assert.equal(statusTone('Cancelled'), 'bad');
  assert.equal(statusTone('halted'), 'bad');
  assert.equal(statusTone('Scheduled'), 'neutral');
});

import { currentSprint, releasesBetween } from '../src/releaseSchedule.ts';
test('release schedule: the current sprint and the releases inside it', () => {
  const cal = [
    { name: 'Q4 Sprint 4', startDate: '2026-11-13', endDate: '2026-11-26' },
    { name: 'Q4 Sprint 5', startDate: '2026-11-27', endDate: '2026-12-10' },
    { name: 'Q4 Sprint 6', startDate: '2026-12-11', endDate: '2026-12-24' },
  ];
  assert.equal(currentSprint(cal, '2026-11-30')?.name, 'Q4 Sprint 5');
  assert.equal(currentSprint(cal, '2026-12-10')?.name, 'Q4 Sprint 5');
  assert.equal(currentSprint(cal, '2026-11-01')?.name, 'Q4 Sprint 4'); // before any: the next to start
  assert.equal(currentSprint(cal, '2027-01-05'), null);
  const rows = [
    sr({ product: 'Fleet', release_date: '2026-12-04' }, 1),
    sr({ product: 'AC', release_date: '2026-11-27', status: 'released' }, 2),
    sr({ product: 'fleet', release_date: '2026-12-04' }, 3),       // duplicate
    sr({ product: 'LPSM', release_date: '2026-12-11' }, 4),        // next sprint
    sr({ product: 'Logpoint', release_date: '2026-11-26' }, 5),    // previous sprint
  ];
  const l = releasesBetween(rows, '2026-11-27', '2026-12-10', '2026-11-30');
  assert.deepEqual(l.map((r) => `${r.product}|${r.daysAway}|${r.status}`), ['AC|-3|released', 'Fleet|4|Scheduled']);
});

// ---- sync: a stuck sync (Mac slept mid-sync) is abandoned, not joined forever ----
import { shouldRestart, SYNC_STALL_MS } from '../backend/sync/stall.ts';
test('sync stall: join a young sync, restart a stalled one or on wake', () => {
  const t0 = 1_000_000;
  assert.equal(shouldRestart(t0, t0 + 60_000), false);                 // 1 min in: join it
  assert.equal(shouldRestart(t0, t0 + SYNC_STALL_MS), true);           // 10 min: stuck
  assert.equal(shouldRestart(t0, t0 + 8 * 3600_000), true);            // slept overnight mid-sync
  assert.equal(shouldRestart(t0, t0 + 1000, true), true);              // back from sleep: always over
});

import { isPlugin, pluginName } from '../src/releaseSchedule.ts';
test('release schedule: plugin products gather in one widget', () => {
  for (const p of ['Plugins / Unix', 'Plugin - Threat Intelligence', 'plugins: SOAR', 'Plugins']) assert.ok(isPlugin(p), p);
  for (const p of ['Logpoint', 'Fleet', 'Pluginsville', 'AC']) assert.ok(!isPlugin(p), p);
  assert.equal(pluginName('Plugins / Threat Intelligence'), 'Threat Intelligence');
  assert.equal(pluginName('Plugin - Unix'), 'Unix');
  assert.equal(pluginName('Plugins'), 'Plugins');
});

test('parseAccountId: an id, JQL, or a profile link', () => {
  const id = '5efe9be278797a0bb706fe83';
  assert.equal(parseAccountId(id), id);
  assert.equal(parseAccountId(`sprint in openSprints() AND (project = LPSM) AND assignee = ${id}`), id);
  assert.equal(parseAccountId(`assignee in ("${id}")`), id);
  assert.equal(parseAccountId(`https://x.atlassian.net/jira/people/${id}`), id);
  assert.equal(parseAccountId(`https://x.atlassian.net/issues/?jql=assignee%3D${id}`), id);
  const v2 = '712020:0a1b2c3d-1111-2222-3333-444455556666';
  assert.equal(parseAccountId(v2), v2);
  assert.equal(parseAccountId('someone'), null);
  assert.equal(parseAccountId(''), null);
});

test('sameName: word subsets, accents, order; not partial words', () => {
  assert.equal(sameName('Ana Lee', 'Ana M. Lee'), true);
  assert.equal(sameName('Lee, Ana', 'ana lee'), true);
  assert.equal(sameName('Ánâ Lee', 'Ana Lee'), true);
  assert.equal(sameName('Ana Lee', 'Ana Leeson'), false);
  assert.equal(sameName('', 'Ana'), false);
});

// ---- long-leave team policy ----
import { checkApproval, cleanPolicy, policyUse, POLICY_DEFAULT, quarterKey, reserveDays, slotsFor, spreadReserve } from '../backend/domain/policy.ts';
import type { LeaveRun } from '../backend/domain/longleave.ts';

const lrun = (id: string, team: string, start: string, status: LeaveRun['status'], kind: LeaveRun['kind'] = 'long', reqs = [id]): LeaveRun => ({
  id, employeeId: 'e' + id, person: 'P' + id, team, kind, start, end: start, days: 10, status, types: ['Annual Leave'],
  requests: reqs.map((r) => ({ id: r, status: status === 'planned' ? 'planned' : 'draft' })),
});

test('policy: one slot per 4 people, at least one, overridable per team', () => {
  assert.equal(slotsFor('SOC', 16, POLICY_DEFAULT), 4);
  assert.equal(slotsFor('SOC', 18, POLICY_DEFAULT), 4);
  assert.equal(slotsFor('Small', 3, POLICY_DEFAULT), 1);
  assert.equal(slotsFor('Empty', 0, POLICY_DEFAULT), 0);
  assert.equal(slotsFor('SOC', 16, { ...POLICY_DEFAULT, teamSlots: { SOC: 2 } }), 2);
  assert.deepEqual(cleanPolicy({ peoplePerSlot: 'x', slotDays: -3, teamSlots: { A: 3, B: -1 } }), { ...POLICY_DEFAULT, teamSlots: { A: 3 } });
});

test('policy: a long leave counts in the quarter it starts; mixed counts as booked', () => {
  const runs = [
    lrun('1', 'SOC', '2026-10-05', 'planned'), lrun('2', 'SOC', '2026-11-18', 'mixed'), lrun('3', 'SOC', '2026-12-01', 'draft'),
    lrun('4', 'SOC', '2026-09-25', 'planned'),            // started in Q3
    lrun('5', 'SOC', '2026-10-12', 'planned', 'mini'),     // not long
    lrun('6', 'Other', '2026-10-12', 'planned'),           // other team
  ];
  const [u] = policyUse(runs, [{ team: 'SOC', headcount: 16 }], '2026-10-01', '2026-12-31', POLICY_DEFAULT);
  assert.deepEqual([u.slots, u.used, u.pending, u.open, u.openIfDrafts, u.over, u.overIfDrafts], [4, 2, 1, 2, 1, false, false]);
  assert.equal(quarterKey('2026-12-31'), '2026-Q4');
});

test('policy: open slots hold back their days, capped by what is left of the quarter', () => {
  assert.equal(reserveDays(2, 10, 40), 20);
  assert.equal(reserveDays(2, 10, 6), 12);
  assert.equal(reserveDays(3, 10, 0), 0);
  const parts = spreadReserve(40, [17, 18, 22]);
  assert.equal(+parts.reduce((a, x) => a + x, 0).toFixed(2), 40);
  assert.deepEqual(spreadReserve(10, [0, 0, 5]), [0, 0, 10]);
  assert.deepEqual(spreadReserve(10, [0, 0, 0]), [0, 0, 0]);
});

test('policy: approving the 5th long leave of a quarter is over the policy', () => {
  const runs = [1, 2, 3, 4].map((i) => lrun(String(i), 'SOC', `2026-10-0${i}`, 'planned'));
  runs.push(lrun('d', 'SOC', '2026-11-02', 'draft', 'long', ['req-a', 'req-b']));
  const c = checkApproval('req-b', runs, 16, POLICY_DEFAULT)!;
  assert.deepEqual([c.team, c.quarter, c.slots, c.used, c.after, c.over], ['SOC', 'Q4 2026', 4, 4, 5, true]);
  assert.equal(checkApproval('req-b', runs.slice(1), 16, POLICY_DEFAULT)!.over, false);
  assert.equal(checkApproval('1', runs, 16, POLICY_DEFAULT), null); // already approved
  assert.equal(checkApproval('nope', runs, 16, POLICY_DEFAULT), null);
});

test('long leave per fiscal year (March → March)', async () => {
  const { fiscalYear, longLeaveCoverage } = await import('../backend/domain/longleave.ts');
  assert.deepEqual(fiscalYear('2026-12-02'), { from: '2026-03-01', to: '2027-03-31', label: 'Mar 2026 – Mar 2027' });
  assert.equal(fiscalYear('2027-02-28').from, '2026-03-01');
  assert.equal(fiscalYear('2027-03-01').from, '2027-03-01');
  assert.equal(fiscalYear('2028-01-10').to, '2028-03-31');
  const run = (employeeId: string, start: string, end: string, status: 'planned' | 'draft', kind: 'long' | 'mini' = 'long') =>
    ({ id: employeeId + start, employeeId, person: 'P' + employeeId, team: 'T', kind, start, end, days: 10, holidays: 0, status, types: ['Vacation'], requests: [] });
  const people = ['1', '2', '3', '4', '5', '6'].map((id) => ({ id, displayName: 'P' + id, team: 'T' }));
  const c = longLeaveCoverage(people, [
    run('1', '2026-07-01', '2026-07-14', 'planned'),           // taken
    run('2', '2027-01-04', '2027-01-15', 'planned'),           // booked, still to come
    run('3', '2027-01-04', '2027-01-15', 'draft'),             // requested only
    run('4', '2026-02-16', '2026-03-03', 'planned'),           // started last fiscal year: doesn't count
    run('5', '2026-08-03', '2026-08-07', 'planned', 'mini'),  // mini leave: doesn't count
    run('6', '2027-04-05', '2027-04-16', 'draft'),             // after the year: none now, shown as later
  ], '2026-12-02');
  assert.deepEqual(c.people[5].later, { start: '2027-04-05', end: '2027-04-16', days: 10, holidays: 0, requested: true });
  assert.equal(c.people[3].later, null);
  assert.deepEqual(c.people[2].upcoming, [{ start: '2027-01-04', end: '2027-01-15', days: 10, holidays: 0, requested: true }]);
  assert.deepEqual(c.people.map((p) => p.state), ['taken', 'booked', 'planned', 'none', 'none', 'none']);
  assert.deepEqual(c.counts, { taken: 1, booked: 1, planned: 1, none: 3 });
  assert.ok(c.weekdaysLeft > 50);
});

test('long leave: a public holiday inside a run counts toward its length', async () => {
  const { findRuns } = await import('../backend/domain/longleave.ts');
  const days = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']
    .map((day) => ({ requestId: 'r1', employeeId: 'e1', day, fraction: 1 }));
  const recs = [{ id: 'r1', employeeId: 'e1', person: 'P', team: 'T', status: 'planned' as const, typeName: 'Annual Leave', startDate: '2026-12-21', endDate: '2027-01-01' }];
  const hol = (d: string) => d === '2026-12-25' || d === '2026-12-26';
  const [r] = findRuns(recs, days, hol);
  assert.equal(r.kind, 'long');
  assert.equal(r.days, 9);
  assert.equal(r.holidays, 1); // 26 Dec is a Saturday: not counted
  // if 25 Dec were a normal workday, it would split the leave: 4 days (nothing) + 5 days (mini)
  assert.deepEqual(findRuns(recs, days, () => false).map((x) => [x.kind, x.days]), [['mini', 5]]);
});

test('long leave: a holiday at the edge of the request counts too', async () => {
  const { findRuns } = await import('../backend/domain/longleave.ts');
  // requested 14–25 Dec; 25 Dec is a holiday, so the leave days are 14–24 Dec (9)
  const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']
    .map((day) => ({ requestId: 'r1', employeeId: 'e1', day, fraction: 1 }));
  const recs = [{ id: 'r1', employeeId: 'e1', person: 'P', team: 'T', status: 'draft' as const, typeName: 'Annual Leave', startDate: '2026-12-14', endDate: '2026-12-25' }];
  const [r] = findRuns(recs, days, (d) => d === '2026-12-25');
  assert.deepEqual([r.kind, r.days, r.holidays, r.end], ['long', 9, 1, '2026-12-24']);
  // a holiday just outside the request doesn't count
  const [o] = findRuns([{ ...recs[0], endDate: '2026-12-24' }], days, (d) => d === '2026-12-25');
  assert.equal(o.kind, 'mini');
});

test('long leave: substitute leave next to annual leave counts toward it', async () => {
  const { findRuns } = await import('../backend/domain/longleave.ts');
  const { eachDay, isWeekend } = await import('../backend/domain/dates.ts');
  const work = (a: string, b: string, id: string) => eachDay(a, b).filter((d) => !isWeekend(d)).map((day) => ({ requestId: id, employeeId: '1', day, fraction: 1 }));
  const rec = (id: string, typeName: string) => ({ id, employeeId: '1', person: 'P', team: 'T', status: 'planned' as const, typeName, startDate: '', endDate: '' });
  // 7 annual + 3 substitute = one long leave
  const runs = findRuns([rec('a', 'Annual Leave'), rec('u', 'Substitute Leave'), rec('b', 'Annual Leave')],
    [...work('2027-01-04', '2027-01-12', 'a'), ...work('2027-01-13', '2027-01-15', 'u'),
     // a second long leave later the same year
     ...work('2027-02-01', '2027-02-12', 'b')], () => false);
  assert.deepEqual(runs.map((r) => [r.kind, r.start, r.end, r.days, r.types]),
    [['long', '2027-01-04', '2027-01-15', 10, ['Annual Leave', 'Substitute Leave']], ['long', '2027-02-01', '2027-02-12', 10, ['Annual Leave']]]);
});

test('release: a release with no build tags at all is on Build-1', () => {
  const v = releaseView(relEpic, [rt({ key: 'LP-7', summary: 'Patch Installation on AMI', cat: 'done' }), rt({ key: 'LP-8', summary: 'OVA sanity', cat: 'todo' })], '2026-11-17');
  assert.equal(v.builds.triggered, 1);
  assert.deepEqual(v.builds.rows.map((r) => [r.build, r.tasks, r.done]), [[1, 2, 1]]);
  assert.deepEqual(v.builds.untagged, ['LP-7', 'LP-8']);
  assert.equal(v.artifacts.find((a) => a.artifact === 'AMI')!.latestBuild, 1);
});

test('release: epic list is this quarter, any product project, never user text', () => {
  const q = releaseEpicJql('COS', '2026-12-04');
  assert.equal(q, 'project = COS AND issuetype = Epic AND (summary ~ "Release*" OR summary ~ "Activit*")'
    + ' AND ((duedate >= "2026-10-01" AND duedate <= "2026-12-31") OR created >= "2026-10-01" OR statusCategory = "In Progress")'
    + ' ORDER BY created DESC'); // run as-is against Jira on 2026-12-04: lists COS-3961
  assert.doesNotMatch(q, /OfQuarter/);                                    // Jira Cloud has no startOfQuarter()
  assert.throws(() => releaseEpicJql('COS OR 1=1', '2026-12-04'));
  assert.throws(() => releaseEpicJql('COS', '2026-12-04" OR "'));
});
test('release: quarter bounds', () => {
  assert.deepEqual(quarterOf('2026-01-01'), { from: '2026-01-01', to: '2026-03-31' });
  assert.deepEqual(quarterOf('2026-05-15'), { from: '2026-04-01', to: '2026-06-30' });
  assert.deepEqual(quarterOf('2026-09-30'), { from: '2026-07-01', to: '2026-09-30' });
  assert.deepEqual(quarterOf('2026-12-31'), { from: '2026-10-01', to: '2026-12-31' });
});

test('release schedule: product → Jira project, whole words, plugins never', () => {
  const P = [{ name: 'Logpoint', project: 'LP' }, { name: 'Fleet', project: 'COM' }, { name: 'LPSM', project: 'LPSM' }, { name: 'AC', project: 'COS' }];
  assert.equal(projectOf('Logpoint', P), 'LP');
  assert.equal(projectOf('Logpoint SIEM', P), 'LP');
  assert.equal(projectOf('fleet', P), 'COM');
  assert.equal(projectOf('AC', P), 'COS');
  assert.equal(projectOf('Federated investigations', P), null); // "ac" inside a word is not AC
  assert.equal(projectOf('Plugins / Logpoint Threat Intel', P), null);
  assert.equal(projectOf('COS', P), 'COS');
});
test('release schedule: Jira link = the row\'s own issue, else a search for its release epic', () => {
  const P = [{ name: 'Logpoint', project: 'LP' }];
  assert.deepEqual(releaseJiraLink({ product: 'Logpoint', version: '7.11.3', jira: ['LP-9', 'LP-10'] }, 'x.atlassian.net', P),
    { url: 'https://x.atlassian.net/browse/LP-9', key: 'LP-9', jql: null });
  const a = releaseJiraLink({ product: 'Logpoint', version: '7.11.3', jira: [] }, 'x.atlassian.net', P);
  assert.equal(a.jql, 'project = LP AND issuetype = Epic AND (summary ~ "\\"7.11.3\\"" OR summary ~ "\\"v7.11.3\\"") ORDER BY created DESC');
  assert.equal(a.url, 'https://x.atlassian.net/issues/?jql=' + encodeURIComponent(a.jql!));
  const b = releaseJiraLink({ product: 'Plugins / Unix', version: '5.1 "beta"', jira: [] }, 'x.atlassian.net', P);
  assert.equal(b.jql, 'issuetype = Epic AND summary ~ "\\"Unix\\"" AND (summary ~ "\\"5.1  beta\\"") ORDER BY created DESC');
});
test('release schedule: version forms an epic summary may use', () => {
  assert.deepEqual(versionForms('1.15.0'), ['1.15.0', 'v1.15.0', '1.15', 'v1.15']);
  assert.deepEqual(versionForms('v1.15'), ['1.15', 'v1.15']);
  assert.deepEqual(versionForms('7.11.3'), ['7.11.3', 'v7.11.3']);
  assert.deepEqual(versionForms('8.0.0.0'), ['8.0.0.0', 'v8.0.0.0']);   // never down to a bare "8"
  assert.deepEqual(versionForms('2'), ['2', 'v2']);
  assert.deepEqual(versionForms('2026 Q4'), ['2026 Q4']);
});
test('release schedule: a duplicate row lends its Jira key to the one kept', () => {
  const win = { last: '2026-11', this: '2026-12', next: '2027-01' };
  const up = upcoming([sr({ product: 'Fleet', release_date: '2026-12-04', version: '2.3' }, 1), sr({ product: 'fleet', release_date: '2026-12-04', version: '2.3', jira: ['COM-4242'] }, 2)], win);
  assert.equal(up.length, 1);
  assert.deepEqual(up[0].jira, ['COM-4242']);
});

test('release: quarter capacity burn, total and per release', () => {
  const ep = (key: string, product: string, project: string) => ({ key, summary: key, status: 'Open', cat: 'todo' as const, created: null, dueDate: null, product, project });
  const H = 3600;
  const b = quarterBurn(
    [ep('LP-1', 'Logpoint', 'LP'), ep('COS-9', 'AC', 'COS'), ep('LP-2', 'Logpoint', 'LP'), ep('LP-1', 'Logpoint', 'LP')], // LP-1 twice: once
    [
      { parent: 'LP-1', cat: 'done', origSec: 12 * H, remSec: 2 * H, spentSec: 18 * H },   // logged past the estimate: 18 h
      { parent: 'LP-1', cat: 'inprogress', origSec: 6 * H, remSec: 4 * H, spentSec: null }, // nothing logged: 6 − 4 = 2 h used
      { parent: 'COS-9', cat: 'done', origSec: 6 * H, remSec: 0, spentSec: null },          // closed, never logged: whole 6 h
      { parent: 'COS-9', cat: 'todo', origSec: null, remSec: null, spentSec: 3 * H },       // logged, no estimate: 3 h
      { parent: 'XX-1', cat: 'done', origSec: H, remSec: 0, spentSec: H },                  // not a quarter epic: ignored
    ],
    { from: '2026-10-01', to: '2026-12-31' });
  assert.deepEqual(b.rows.map((r) => [r.key, r.burnedH, r.loggedH, r.estimateH, r.remainingH, r.burnPct, `${r.done}/${r.tasks}`]), [
    ['LP-1', 20, 18, 18, 4, 111, '1/2'],  // the done task's leftover 2 h never counts as remaining
    ['COS-9', 9, 3, 6, 0, 150, '1/2'],
    ['LP-2', 0, 0, 0, 0, null, '0/0'],    // an epic with no tasks still shows
  ]);
  assert.equal(b.total.releases, 3);
  assert.equal(b.total.burnedH, 29);
  assert.equal(b.total.burnedD, 4.8);
  assert.equal(b.total.loggedH, 21);
  assert.deepEqual(b.products.map((p) => [p.project, p.releases, p.burnedH]), [['LP', 2, 20], ['COS', 1, 9]]);
});
test('release: a task burns the larger of logged time and estimate used', () => {
  const H = 3600;
  assert.equal(burnedSec({ parent: 'A', cat: 'done', origSec: 6 * H, remSec: 2 * H, spentSec: null }), 6 * H);
  assert.equal(burnedSec({ parent: 'A', cat: 'inprogress', origSec: 6 * H, remSec: 2 * H, spentSec: H }), 4 * H);
  assert.equal(burnedSec({ parent: 'A', cat: 'inprogress', origSec: 6 * H, remSec: 9 * H, spentSec: null }), 0); // re-estimated up
  assert.equal(burnedSec({ parent: 'A', cat: 'todo', origSec: 6 * H, remSec: null, spentSec: null }), 0);
  assert.equal(burnedSec({ parent: 'A', cat: 'todo', origSec: null, remSec: null, spentSec: 5 * H }), 5 * H);
});

import { statusByProduct } from '../src/releaseSchedule.ts';
test('statusByProduct: counts per product and status, plugins together', () => {
  const s = statusByProduct([
    { product: 'Logpoint', status: 'Released' }, { product: 'Logpoint', status: 'Scheduled' },
    { product: 'Logpoint', status: 'in progress' }, { product: 'LPSM', status: '' },
    { product: 'Plugins / Unix', status: 'Released' }, { product: 'Plugin - Threat Intelligence', status: 'Scheduled' },
  ]);
  assert.deepEqual(s.statuses, ['SCHEDULED', 'IN PROGRESS', 'RELEASED']);
  assert.deepEqual(s.rows.map((r) => [r.product, r.total]), [['Logpoint', 3], ['Plugins', 2], ['LPSM', 1]]);
  assert.equal(s.rows[1].counts.RELEASED, 1);
  assert.deepEqual(s.totals, { RELEASED: 2, SCHEDULED: 3, 'IN PROGRESS': 1 });
});

import { bugKind, quarterBugJql, quarterBugs, type QuarterBug } from '../backend/domain/release.ts';
import { mapQuarterBug } from '../backend/jira/releaseMappers.ts';
test('bugKind: Snyk label first, then a Zendesk ticket means customer, else internal', () => {
  assert.equal(bugKind({ labels: ['snyk_reported'], zendesk: 0 }), 'snyk');
  assert.equal(bugKind({ labels: ['snyk_reported'], zendesk: 2 }), 'snyk');
  assert.equal(bugKind({ labels: ['jira_escalated'], zendesk: 1 }), 'customer');
  assert.equal(bugKind({ labels: ['jira_escalated'], zendesk: 0 }), 'internal');
  assert.equal(bugKind({ labels: [], zendesk: 0 }), 'internal');
});
test('quarterBugJql: literal quarter dates, release projects only', () => {
  assert.equal(quarterBugJql('LP', '2026-12-08'), 'project = LP AND issuetype = Bug AND created >= "2026-10-01" AND created <= "2026-12-31 23:59" ORDER BY key ASC');
  assert.throws(() => quarterBugJql('XX', '2026-12-08'));
  assert.throws(() => quarterBugJql('LP', '12/08/2026'));
});
test('quarterBugs: three groups per line and component, multi-component bugs under each', () => {
  const b = (key: string, components: string[], labels: string[], zendesk: number, done = false): QuarterBug => ({ key, cat: done ? 'done' : 'todo', components: components.map((name) => ({ id: name === 'UI' ? '77' : null, name })), labels, zendesk });
  const q = quarterBugs([
    { product: 'Logpoint', project: 'LP', bugs: [b('LP-1', ['Search'], [], 1), b('LP-2', ['Search', 'UI'], [], 0, true), b('LP-3', [], ['snyk_reported'], 0), b('LP-4', ['UI'], [], 0)] },
    { product: 'LPSM', project: 'LPSM', bugs: [], error: 'Jira refused' },
  ], { from: '2026-10-01', to: '2026-12-31' });
  const lp = q.lines[0];
  assert.deepEqual([lp.total, lp.customer, lp.snyk, lp.internal, lp.open, lp.customerOpen], [4, 1, 1, 2, 3, 1]);
  assert.deepEqual(lp.components.map((c) => [c.name, c.total, c.customer, c.snyk, c.internal]), [['Search', 2, 1, 0, 1], ['UI', 2, 0, 0, 2], ['No component', 1, 0, 1, 0]]);
  assert.equal(q.lines[1].error, 'Jira refused');
  assert.equal(lp.jql, 'project = LP AND issuetype = Bug AND created >= "2026-10-01" AND created <= "2026-12-31 23:59"');
  assert.equal(lp.components[1].jql, lp.jql + ' AND component = 77');
  assert.equal(lp.components[2].jql, lp.jql + ' AND component is EMPTY');
  assert.equal(q.filters.customer, '(labels is EMPTY OR labels != snyk_reported) AND cf[10108] > 0');
  assert.deepEqual(q.total, { total: 4, customer: 1, snyk: 1, internal: 2, open: 3, customerOpen: 1 });
});
test('mapQuarterBug: components, labels and the Zendesk ticket count', () => {
  const m = mapQuarterBug({ key: 'COM-1', fields: { status: { statusCategory: { key: 'done' } }, components: [{ id: '5', name: 'API ' }], labels: ['jira_escalated'], customfield_10108: 2 } });
  assert.deepEqual(m, { key: 'COM-1', cat: 'done', components: [{ id: '5', name: 'API' }], labels: ['jira_escalated'], zendesk: 2, sprint: null, created: null });
  assert.equal(mapQuarterBug({ key: 'COM-2', fields: { customfield_10108: null } })!.zendesk, 0);
});

import { filterBugs, filterOptions, groupBugs, keysJql, NONE, validFilter } from '../src/bugGroups.ts';
import { latestSprint } from '../backend/jira/releaseMappers.ts';
test('customer bugs: group by sprint/product/component, filter, link by keys', () => {
  const s5 = { id: '5', name: 'Sprint 5', start: '2026-11-27', state: 'active' }, s4 = { id: '4', name: 'Sprint 4', start: '2026-11-13', state: 'closed' };
  const bug = (key: string, project: string, components: string[], sprint: typeof s5 | null, done = false, zendesk = 1) =>
    ({ key, project, product: project === 'LP' ? 'Logpoint' : 'Fleet', cat: (done ? 'done' : 'todo') as 'done' | 'todo', components, sprint, zendesk });
  const all = [bug('LP-1', 'LP', ['Search'], s4, true), bug('LP-2', 'LP', ['Search', 'UI'], s5, false, 2), bug('COM-1', 'COM', [], null), bug('COM-2', 'COM', ['API'], s5)];
  assert.deepEqual(groupBugs(all, 'sprint').map((g) => [g.label, g.bugs.length, g.open, g.done, g.note]), [['Sprint 5', 2, 2, 0, 'active'], ['Sprint 4', 1, 0, 1, ''], ['No sprint', 1, 1, 0, '']]);
  assert.deepEqual(groupBugs(all, 'product').map((g) => [g.label, g.bugs.length, g.tickets]), [['Fleet', 2, 2], ['Logpoint', 2, 3]]);
  assert.deepEqual(groupBugs(all, 'component').map((g) => [g.id, g.bugs.length]), [['Search', 2], ['API', 1], ['UI', 1], [NONE, 1]]);
  assert.deepEqual(filterBugs(all, { sprint: '5', product: 'LP', components: [] }).map((b) => b.key), ['LP-2']);
  assert.deepEqual(filterBugs(all, { sprint: '', product: '', components: [NONE] }).map((b) => b.key), ['COM-1']);
  assert.deepEqual(filterBugs(all, { sprint: NONE, product: '', components: [] }).map((b) => b.key), ['COM-1']);
  // several components: a bug in any of them
  assert.deepEqual(filterBugs(all, { sprint: '', product: '', components: ['UI', 'API'] }).map((b) => b.key), ['LP-2', 'COM-2']);
  assert.deepEqual(groupBugs(filterBugs(all, { sprint: '', product: '', components: ['UI', 'API'] }), 'component', ['UI', 'API']).map((g) => [g.id, g.bugs.length]), [['API', 1], ['UI', 1]]);
  assert.deepEqual(validFilter({ sprint: '99', product: 'LP', components: ['Gone', 'Search'] }, filterOptions(all)), { sprint: '', product: 'LP', components: ['Search'] });
  assert.equal(keysJql(all.slice(0, 2)), 'key in (LP-1, LP-2)');
  assert.equal(keysJql([]), null);
});
test('latestSprint: the active one, else the one that started last', () => {
  assert.deepEqual(latestSprint([{ id: 4, name: 'S4', state: 'closed', startDate: '2026-11-13T03:00:00Z' }, { id: 5, name: 'S5', state: 'active', startDate: '2026-11-27T03:00:00Z' }]), { id: '5', name: 'S5', start: '2026-11-27', state: 'active' });
  assert.equal(latestSprint([{ id: 3, name: 'S3', state: 'closed', startDate: '2026-10-30T03:00:00Z' }, { id: 4, name: 'S4', state: 'closed', startDate: '2026-11-13T03:00:00Z' }])!.name, 'S4');
  assert.equal(latestSprint(null), null);
});

import { EPIC_KEY_HINT, RELEASE_EPIC_KEY as EPIC_KEY_EDR, RELEASE_PRODUCTS as PRODUCTS_EDR, releaseEpicJql as epicJqlEdr } from '../backend/domain/release.ts';
import { projectOf as projectOfEdr } from '../src/releaseSchedule.ts';
test('EDR line: schedule names map to EDR, Logpoint still to LP, epic keys and JQL accept EDR', () => {
  const P = PRODUCTS_EDR;
  assert.equal(projectOfEdr('LPA (Centralized)', P), 'EDR');
  assert.equal(projectOfEdr('LPA (Standalone)', P), 'EDR');
  assert.equal(projectOfEdr('Logpoint Agent (Centralized)', P), 'EDR');
  assert.equal(projectOfEdr('AgentX(AgentX Server v1.9.0, and Client v1.9.0)', P), 'EDR');
  assert.equal(projectOfEdr('AgenX', P), 'EDR');
  assert.equal(projectOfEdr('EDR', P), 'EDR');
  assert.equal(projectOfEdr('Logpoint', P), 'LP');
  assert.equal(projectOfEdr('Fleet (includes Federated investigations)', P), 'COM');
  assert.equal(projectOfEdr('Plugins / AgentXKB', P), null);
  assert.equal(projectOfEdr('LPAX', P), null);
  assert.ok(EPIC_KEY_EDR.test('EDR-4470'));
  assert.match(epicJqlEdr('EDR', '2026-12-08'), /^project = EDR AND issuetype = Epic/);
  assert.equal(EPIC_KEY_HINT, 'A release epic key looks like LP-12345 (or COM-, LPSM-, COS-, EDR-).');
  // LPSM's Jira project key is LPSM (it was mistyped LSPM, a project that does not exist)
  assert.ok(EPIC_KEY_EDR.test('LPSM-264'));
  assert.ok(!EPIC_KEY_EDR.test('LSPM-264'));
  // IM is part of SIEM: a companion of LP, not its own release line
  assert.ok(!EPIC_KEY_EDR.test('IM-223'));
});

import { bugTrend, trendIds, weekStarts } from '../src/bugGroups.ts';
test('bug trend: weekly lines per group, colours fixed on the unfiltered bugs, Other for the rest', () => {
  assert.deepEqual(weekStarts('2026-10-01', '2026-10-20'), ['2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19']);
  const bug = (key: string, project: string, components: string[], created: string, done = false) =>
    ({ key, project, product: project, cat: (done ? 'done' : 'todo') as 'done' | 'todo', components, sprint: null, zendesk: 1, created });
  const all = [bug('LP-1', 'LP', ['A'], '2026-10-01'), bug('LP-2', 'LP', ['A', 'B'], '2026-10-06', true), bug('COM-1', 'COM', ['C'], '2026-10-07'), bug('LP-3', 'LP', [], '2026-10-14')];
  const t = bugTrend(all, 'product', trendIds(all, 'product'), '2026-10-01', '2026-10-20');
  assert.deepEqual(t.series.map((s) => [s.id, s.slot, s.values]), [['LP', 0, [1, 1, 1, 0]], ['COM', 1, [0, 1, 0, 0]]]);
  // filtering to COM keeps COM's colour slot
  const only = bugTrend(all.filter((b) => b.project === 'COM'), 'product', trendIds(all, 'product'), '2026-10-01', '2026-10-20');
  assert.deepEqual(only.series.map((s) => [s.id, s.slot]), [['COM', 1]]);
  // components: picked ones get lines, a bug in both counts on both, the rest is Other
  const c = bugTrend(all, 'component', trendIds(all, 'component', ['B', 'C']), '2026-10-01', '2026-10-20');
  assert.deepEqual(c.series.map((s) => [s.label, s.slot, s.total]), [['B', 0, 1], ['C', 1, 1], ['Other', null, 2]]);
  // by sprint: reported vs still open
  const sp = bugTrend(all, 'sprint', trendIds(all, 'sprint'), '2026-10-01', '2026-10-20');
  assert.deepEqual(sp.series.map((s) => [s.label, s.values]), [['Reported', [1, 2, 1, 0]], ['Still open', [1, 1, 1, 0]]]);
});

import { smoothPath } from '../src/smoothPath.ts';
test('smoothPath: monotone curve, control points never leave the neighbouring values', () => {
  const pts: [number, number][] = [[0, 100], [10, 100], [20, 20], [30, 100], [40, 100]];
  const d = smoothPath(pts);
  assert.match(d, /^M0,100 C/);
  const ys = [...d.matchAll(/C([\d.-]+),([\d.-]+) ([\d.-]+),([\d.-]+) /g)].flatMap((m) => [Number(m[2]), Number(m[4])]);
  for (const yv of ys) assert.ok(yv >= 20 - 1e-9 && yv <= 100 + 1e-9, `control y ${yv} overshoots`);
  assert.equal(smoothPath([[0, 5], [10, 6]]), 'M0,5 L10,6');
});

import { statusTrend } from '../src/bugGroups.ts';
test('statusTrend: still open + done add up to all reported, per week', () => {
  const bug = (key: string, created: string, done: boolean) => ({ key, project: 'LP', product: 'LP', cat: (done ? 'done' : 'todo') as 'done' | 'todo', components: [], sprint: null, zendesk: 1, created });
  const t = statusTrend([bug('A-1', '2026-10-01', true), bug('A-2', '2026-10-02', false), bug('A-3', '2026-10-08', false)], '2026-10-01', '2026-10-10');
  assert.deepEqual(t.series.map((s) => [s.label, s.slot, s.values, s.total]), [['Still open', 1, [1, 1], 2], ['Done', 2, [1, 0], 1]]);
});

import { bugLines } from '../src/bugGroups.ts';
test('bugLines: recount the Bugs widget from filtered rows, links by exact keys', () => {
  const r = (key: string, project: string, kind: 'customer' | 'snyk' | 'internal', components: string[], done = false) =>
    ({ key, project, product: project, kind, cat: (done ? 'done' : 'todo') as 'done' | 'todo', components, sprint: null, zendesk: kind === 'customer' ? 1 : 0, created: '2026-10-05' });
  const rows = [r('LP-1', 'LP', 'customer', ['A']), r('LP-2', 'LP', 'snyk', ['A', 'B'], true), r('LP-3', 'LP', 'internal', [])];
  const [lp, com] = bugLines(rows, [{ product: 'LP', project: 'LP', error: null, incomplete: false }, { product: 'COM', project: 'COM', error: 'x', incomplete: false }]);
  assert.deepEqual([lp.total, lp.customer, lp.snyk, lp.internal, lp.open, lp.customerOpen], [3, 1, 1, 1, 2, 1]);
  assert.equal(lp.jql, 'key in (LP-1, LP-2, LP-3)');
  assert.deepEqual(lp.components.map((c) => [c.name, c.total, c.jql]), [['A', 2, 'key in (LP-1, LP-2)'], ['B', 1, 'key in (LP-2)'], ['No component', 1, 'key in (LP-3)']]);
  assert.equal(com.error, 'x');
  // only the picked components get rows
  assert.deepEqual(bugLines(rows, [{ product: 'LP', project: 'LP', error: null, incomplete: false }], ['B'])[0].components.map((c) => c.name), ['B']);
});

import { quarterBurn as qbTeams, NO_ASSIGNEE as NOA, OTHER_TEAMS as OUT } from '../backend/domain/release.ts';
test('quarterBurn teams: burn per team by assignee, releases per team, buckets last', () => {
  const H = 3600, ep = (key: string, project: string) => ({ key, summary: key, status: 'In Progress', cat: 'inprogress' as const, created: '2026-10-01', dueDate: null, product: project, project });
  const task = (parent: string, team: string, est: number, done: boolean) => ({ parent, cat: (done ? 'done' : 'todo') as 'done' | 'todo', origSec: est * H, remSec: done ? 0 : est * H, spentSec: 0, team });
  const b = qbTeams([ep('LP-1', 'LP'), ep('COS-1', 'COS')], [
    task('LP-1', 'SOC', 12, true), task('LP-1', 'ARBD', 6, true), task('COS-1', 'SOC', 6, true), task('COS-1', NOA, 6, true), task('LP-1', OUT, 3, false), task('LP-1', 'Data Platform', 6, false),
  ], { from: '2026-10-01', to: '2026-12-31' });
  assert.deepEqual(b.teams.map((t) => [t.team, t.burnedD, t.releases.length]), [['SOC', 3, 2], ['ARBD', 1, 1], ['Data Platform', 0, 1], [NOA, 1, 1], [OUT, 0, 1]]);
  assert.deepEqual(b.teams[0].releases.map((r) => [r.key, r.burnedD, r.tasks]), [['LP-1', 2, 1], ['COS-1', 1, 1]]);
});

test('release view: capacity burned per release and per person (logged, or the estimate used up when more)', () => {
  const H = 3600;
  const v = releaseView(relEpic, [
    // done, nothing logged: burns its whole 6 h estimate
    rt({ key: 'LP-81', summary: 'AMI build', cat: 'done', assigneeId: 'a', assigneeName: 'Ana', origSec: 6 * H, remSec: 0, spentSec: 0 }),
    // open, logged past its estimate: burns what was logged
    rt({ key: 'LP-82', summary: 'OVA build', cat: 'inprogress', assigneeId: 'a', assigneeName: 'Ana', origSec: 2 * H, remSec: 1 * H, spentSec: 3 * H }),
    // open, half the estimate used, nothing logged
    rt({ key: 'LP-83', summary: 'ISO build', cat: 'inprogress', assigneeId: 'b', assigneeName: 'Ben', origSec: 4 * H, remSec: 2 * H, spentSec: 0 }),
    rt({ key: 'LP-84', summary: 'Patch', cat: 'todo', origSec: 3 * H, remSec: 3 * H, spentSec: 0 }),
  ], '2026-11-17');
  assert.deepEqual(v.burn, { hours: 11, days: 1.8, pct: 73, people: 2 });
  assert.deepEqual(v.assignees.map((a) => [a.name, a.burnedH]), [['Ana', 9], ['Ben', 2], ['Unassigned', 0]]);
  assert.deepEqual(v.tasks.map((t) => t.burnedH), [6, 3, 2, 0]);
});

test('releaseChecks: missing fix version, Security = Yes (open first), customer bugs; mapper reads the fields', async () => {
  const { releaseChecks } = await import('../backend/domain/release.ts');
  const { mapReleaseTask, mapOutside } = await import('../backend/jira/releaseMappers.ts');
  const st = (cat: string, name: string) => ({ name, statusCategory: { key: cat } });
  const task = mapReleaseTask({ key: 'LP-1', fields: { summary: 'Build ISO', status: st('new', 'Open'), issuetype: { name: 'Task' }, fixVersions: [], customfield_10070: [{ value: 'Yes' }], customfield_10053: { value: 'Sev-1-High' } } })!;
  const task2 = mapReleaseTask({ key: 'LP-2', fields: { summary: 'Patch', status: st('done', 'Closed'), issuetype: { name: 'Task' }, fixVersions: [{ id: '9', name: '8.0.0.1', releaseDate: '2027-01-06' }], customfield_10070: [{ value: 'No' }] } })!;
  const bugDone = mapOutside({ key: 'LP-10', fields: { summary: 'Crash', status: st('done', 'Closed'), issuetype: { name: 'Bug' }, customfield_10108: 2, customfield_10070: [{ value: 'Yes' }], customfield_10053: { value: 'Sev-0-Critical' } } })!;
  const bugOpen = mapOutside({ key: 'LP-11', fields: { summary: 'Login', status: st('indeterminate', 'In Review'), issuetype: { name: 'Bug' }, customfield_10108: 1 } })!;
  const internal = mapOutside({ key: 'LP-12', fields: { summary: 'Typo', status: st('new', 'Open'), issuetype: { name: 'Bug' }, customfield_10108: null } })!;
  assert.equal(task.security, true); assert.equal(task2.security, false); assert.equal(bugOpen.zendesk, 1); assert.equal(task.severity, 'Sev-1-High');
  const c = releaseChecks([task, task2], [bugDone, bugOpen, internal]);
  assert.deepEqual(c.noFixVersion.map((t) => t.key), ['LP-1']);
  assert.deepEqual(c.security.map((t) => t.key), ['LP-1', 'LP-10']); // open first, then done
  assert.equal(c.securityOpen, 1);
  assert.deepEqual(c.customerBugs.map((t) => [t.key, t.status, t.zendesk]), [['LP-11', 'In Review', 1], ['LP-10', 'Closed', 2]]);
  assert.equal(c.customerOpen, 1);
  assert.equal(c.security[1].inEpic, false);
});

test('recent customer bugs: JQL (customer split, last N days), marked in / not in the release, newest first', async () => {
  const { recentCustomerBugJql, recentBugs } = await import('../backend/domain/release.ts');
  const { mapRecentBug } = await import('../backend/jira/releaseMappers.ts');
  assert.match(recentCustomerBugJql('COM', 14), /^project = COM AND issuetype = Bug AND .*cf\[10108\] > 0 AND created >= -14d ORDER BY created DESC$/);
  const jql = recentCustomerBugJql('LP', 14);
  assert.match(jql, /^project in \(LP, IM\) AND issuetype = Bug AND .*cf\[10108\] > 0 AND created >= -14d ORDER BY created DESC$/);
  assert.throws(() => recentCustomerBugJql('XX'));
  const st = (cat: string, name: string) => ({ name, statusCategory: { key: cat } });
  const a = mapRecentBug({ key: 'LP-5', fields: { summary: 'A', status: st('new', 'Open'), issuetype: { name: 'Bug' }, created: '2026-12-20T10:00:00.000+0545', fixVersions: [{ name: '8.0.0.1' }], customfield_10108: 1 } })!;
  const b = mapRecentBug({ key: 'LP-6', fields: { summary: 'B', status: st('new', 'Open'), issuetype: { name: 'Bug' }, created: '2026-12-27T10:00:00.000+0545', fixVersions: [], customfield_10108: 3, customfield_10070: [{ value: 'Yes' }] } })!;
  const c = mapRecentBug({ key: 'LP-7', fields: { summary: 'C', status: st('done', 'Closed'), issuetype: { name: 'Bug' }, created: '2026-12-22T10:00:00.000+0545', fixVersions: [{ name: '7.11.1.0' }], customfield_10108: 1 } })!;
  assert.equal(b.security, true); assert.deepEqual(a.fixVersions, ['8.0.0.1']);
  const r = recentBugs([a, b, c], '8.0.0.1', { days: 14, project: 'LP', jql });
  assert.deepEqual(r.bugs.map((x) => [x.key, x.inRelease]), [['LP-6', false], ['LP-7', false], ['LP-5', true]]);
  assert.equal(r.open, 2); assert.equal(r.notInRelease, 1);
});

import { companionJql, companionView, lineProjects, recentCustomerBugJql as recentJqlIm, recentBugs as recentBugsIm, releaseChecks as checksIm, type CompanionTicket } from '../backend/domain/release.ts';
import { mapCompanion } from '../backend/jira/releaseMappers.ts';
test('IM ships inside SIEM: companion tickets by status, in the checks and the recent customer bugs', () => {
  assert.deepEqual(lineProjects('LP'), ['LP', 'IM']);
  assert.deepEqual(lineProjects('COM'), ['COM']);
  assert.match(recentJqlIm('LP', 14), /^project in \(LP, IM\) AND issuetype = Bug AND .* AND created >= -14d/);
  assert.match(recentJqlIm('COM', 14), /^project = COM AND/);
  assert.equal(companionJql('IM', '2026-10-01'), 'project = IM AND issuetype not in subTaskIssueTypes() AND (statusCategory != Done OR resolved >= "2026-10-01") ORDER BY key DESC');
  assert.throws(() => companionJql('LP', '2026-10-01'));
  assert.throws(() => companionJql('IM', 'x" OR 1=1'));
  // mapper: newest active sprint, resolved date, project
  const raw = (key: string, status: string, cat: string, extra: any = {}) => ({ key, fields: { summary: key + ' s', status: { name: status, statusCategory: { key: cat } }, issuetype: { name: extra.type ?? 'Task' }, assignee: null,
    customfield_10020: extra.sprints ?? null, resolutiondate: extra.resolved ?? null, customfield_10070: extra.sec ? [{ value: 'Yes' }] : null, customfield_10108: extra.zd ?? null } });
  const m = mapCompanion(raw('IM-5', 'In Review', 'indeterminate', { sprints: [{ name: 'M6 - Sprint 11', state: 'closed', startDate: '2026-09-01' }, { name: 'M6 - Sprint 12', state: 'active', startDate: '2026-10-13' }] }))!;
  assert.equal(m.project, 'IM'); assert.equal(m.sprint, 'M6 - Sprint 12'); assert.equal(m.cat, 'inprogress'); assert.equal(m.status, 'In Review');
  const t: CompanionTicket[] = [
    m,
    mapCompanion(raw('IM-9', 'To Do', 'new', { sec: true }))!,
    mapCompanion(raw('IM-7', 'To Do', 'new', { type: 'Bug', zd: 2 }))!,
    mapCompanion(raw('IM-2', 'Done', 'done', { resolved: '2026-11-03T10:00:00.000+0000' }))!,
  ];
  assert.equal(t[3].resolved, '2026-11-03');
  const v = companionView({ project: 'IM', name: 'Incident Management' }, t, { jql: 'q', since: '2026-10-01' });
  assert.deepEqual(v.tickets.map((x) => x.key), ['IM-5', 'IM-9', 'IM-7', 'IM-2']);
  assert.deepEqual(v.byStatus.map((x) => [x.status, x.n]), [['In Review', 1], ['To Do', 2], ['Done', 1]]);
  assert.deepEqual([v.open, v.inProgress, v.done, v.security, v.securityOpen, v.bugsOpen], [3, 1, 1, 1, 1, 1]);
  // checks: IM tickets join security / customer bugs, marked with their project, never "missing fix version"
  const ck = checksIm([], [], t);
  assert.deepEqual(ck.security.map((x) => [x.key, x.companion]), [['IM-9', 'IM']]);
  assert.deepEqual(ck.customerBugs.map((x) => x.key), ['IM-7']);
  assert.equal(ck.noFixVersion.length, 0);
  // recent bugs: an IM bug is n/a for the fix version, not "open and not in the release"
  const rb = recentBugsIm([
    { key: 'IM-7', summary: '', type: 'Bug', status: 'To Do', cat: 'todo', assigneeName: null, severity: null, zendesk: 2, inEpic: false, created: '2026-12-20', fixVersions: [], security: false },
    { key: 'LP-1', summary: '', type: 'Bug', status: 'Open', cat: 'todo', assigneeName: null, severity: null, zendesk: 1, inEpic: false, created: '2026-12-21', fixVersions: [], security: false },
  ], '8.0.0.1', { days: 14, project: 'LP', jql: 'q' });
  assert.deepEqual(rb.bugs.map((b) => [b.key, b.inRelease, b.companion ?? null]), [['LP-1', false, null], ['IM-7', null, 'IM']]);
  assert.equal(rb.open, 2); assert.equal(rb.notInRelease, 1);
});
