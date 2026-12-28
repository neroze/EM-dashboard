import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adfText, baseJql, buildReport, capacitySummary, projectCounts, sprintHealth, cellDate, classifySnyk, jqlLink, parseSprintMapping, resolveSprint, scopedJql, scopeOf, SCOPE_IDS, totalJql, exclusionReason, rollUpEstimate, historySprints, sprintHistory, sprintLabel, dueSummary, sprintDays, mergeSeries, boardSprintRows, sprintIdsOf, thisQuarter, quarterRange, personPeriods, personSprint, statusJql, statusLinks,
  type Got, type ReportInput, type ScopeId, type SprintIssue,
  impactOf, personLeave, ticketTeams,
} from '../backend/domain/sprintReport.ts';
import { changesSince, snapshotOf } from '../src/sprintChanges.ts';

// trimmed from the live Sprint Mapping – Webx page (Confluence body, 2026-12)
const row = (n: string, id: string, a: string, b: string) => `<tr data-local-id="x"><td style="background-color: #ffffff"><p><strong>${n}</strong></p></td><td><p>${id}</p></td><td><p>${a}</p></td><td><p>${b}</p></td></tr>`;
const head = '<thead><tr><th><p>Sprint</p></th><th><p>ID</p></th><th><p>Start Date</p></th><th><p>End Date</p></th></tr></thead>';
const PAGE = `<div data-type="panel-note"><p>Table data is used for Rovo agents.</p></div>
<table data-width="760">${head}<tbody>${row('SOCWorkflow_Q4_26Sprint5', '8569', '2026-11-27', '2026-12-10')}${row('SOCWorkflow_Q4_26Sprint6', '8570', '2026-12-11', '2026-12-24')}${row('SOCWorkflow_Q4_26Sprint7', '8571', '<time datetime="2026-12-25">25 Dec 2026</time>', 'Jan 7, 2027')}</tbody></table>
<table>${head}<tbody>${row('Data_Platform_2026_Q4_Sprint6', '8577', '2026-12-11', '2026-12-24')}</tbody></table>
<table>${head}<tbody>${row('ABRD_Q4_26Sprint6', '8870', '2026-12-11', '2026-12-24')}</tbody></table>`;
const ROWS = parseSprintMapping(PAGE);
const S6 = ROWS[1];

test('mapping page: both teams\' rows, tagged, dates from chips and text', () => {
  assert.deepEqual(ROWS.map((r) => [r.name, r.id, r.start, r.end, r.team]), [
    ['SOCWorkflow_Q4_26Sprint5', '8569', '2026-11-27', '2026-12-10', 'soc'],
    ['SOCWorkflow_Q4_26Sprint6', '8570', '2026-12-11', '2026-12-24', 'soc'],
    ['SOCWorkflow_Q4_26Sprint7', '8571', '2026-12-25', '2027-01-07', 'soc'],
    ['Data_Platform_2026_Q4_Sprint6', '8577', '2026-12-11', '2026-12-24', 'dp'],
    ['ABRD_Q4_26Sprint6', '8870', '2026-12-11', '2026-12-24', 'abrd'],
  ]);
  assert.equal(cellDate('<p>2 Oct 2026</p>'), '2026-10-02');
  assert.equal(cellDate('<p>tbd</p>'), '');
});

test('sprint names: exact (any case), "Sprint 6" = this quarter, otherwise not found', () => {
  assert.equal(resolveSprint(ROWS, 'socworkflow_q4_26sprint5', '2026-12-15')?.id, '8569');
  assert.equal(resolveSprint(ROWS, 'Sprint 6', '2026-12-15')?.id, '8570');
  assert.equal(resolveSprint(ROWS, 'sprint6', '2026-11-01')?.id, '8570');
  assert.equal(resolveSprint(ROWS, 'Sprint 6', '2027-01-03'), null); // Q1 2027 isn't on the page
  assert.equal(resolveSprint(ROWS, 'data_platform_2026_q4_sprint6', '2026-12-15')?.id, '8577'); // exact names work whatever team is picked
  assert.equal(resolveSprint(ROWS, 'Sprint 6', '2026-12-15', 'dp')?.id, '8577');
  assert.equal(resolveSprint(ROWS, 'Sprint 5', '2026-12-15', 'dp'), null);
  assert.equal(resolveSprint(ROWS, 'Sprint 9', '2026-12-15'), null);
});

test('queries: scope filter verbatim, inflow ends the day after, links fully encoded', () => {
  assert.equal(scopedJql('sprintTask', 'LPSM', S6), 'project = LPSM AND component IN (LPSM) AND sprint = 8570 AND issuetype != Bug AND issuetype in standardIssueTypes()');
  assert.equal(scopedJql('inflow', 'AAHC', S6), 'project in (COSMIC) AND issuetype = Bug AND issuetype in standardIssueTypes() AND created >= "2026-12-11" AND created < "2026-12-25"');
  assert.match(baseJql('inflowOther', S6), /\(labels not in \(snyk_reported\) OR labels is EMPTY\) AND \(cf\[10108\] is EMPTY OR cf\[10108\] = 0\)$/);
  const link = jqlLink(scopedJql('majorTop', 'LP', S6));
  assert.ok(link.startsWith('https://logpoint.atlassian.net/issues/?jql=project%20%3D%20LP'));
  assert.ok(link.includes('Alert%20%26%20Incidents'));
  assert.ok(!/[ "()&]/.test(link.split('?jql=')[1]));
});

test('SNYK severity from the description: score line, not the vector; fallback line; below 7 not counted', () => {
  const real = 'Introduced through: mongokit-py3, pymongo\n\nCVSS Vector: `CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:H/A:H/E:P`  \nCVSS Score: 8.3';
  assert.deepEqual(classifySnyk(real), { score: 8.3, severity: 'High', source: 'cvss' });
  assert.equal(classifySnyk('CVSS Score: 9.8').severity, 'Critical');
  assert.equal(classifySnyk('CVSS v3.1: 9.1').score, 9.1);
  assert.deepEqual(classifySnyk('CVSS Score: 5.3'), { score: 5.3, severity: null, source: 'cvss' });
  assert.deepEqual(classifySnyk('Snyk: Critical\nNo score here. CVSS:3.1/AV:N'), { score: null, severity: 'Critical', source: 'severity line' });
  assert.equal(classifySnyk('nothing').source, 'none');
  assert.equal(adfText({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'CVSS Score: ' }, { type: 'text', text: '7.0' }] }] }).trim(), 'CVSS Score: 7.0');
});

const issue = (key: string, over: Partial<SprintIssue> = {}): SprintIssue =>
  ({ key, project: key.split('-')[0], summary: `Add ${key} view`, type: 'Story', isBug: false, status: 'Open', cat: 'todo', components: [], labels: [], ...over });
const ok = <T>(items: T[]): Got<T> => ({ ok: true, items, incomplete: false });
const each = <T>(f: (sc: ScopeId) => Got<T>) => Object.fromEntries(SCOPE_IDS.map((sc) => [sc, f(sc)])) as Record<ScopeId, Got<T>>;

const INPUT: ReportInput = {
  sprint: S6, today: '2026-12-15', goal: 'Ship incident timeline',
  sprintIssues: ok([
    issue('LP-1', { components: ['Alert & Incidents'], cat: 'done', status: 'Done' }),
    issue('LP-2', { components: ['Web Configuration'], isBug: true, type: 'Bug', cat: 'done' }),
    issue('LP-3', { components: ['Web Configuration'], cat: 'inprogress', status: 'In Progress' }),
    issue('LP-4', { components: ['Data Analytics'] }),                   // excluded: another LP component
    issue('LPSM-1', { components: ['LPSM'], summary: 'Upgrade dependencies', cat: 'done' }),
    issue('COS-1', { isBug: true, type: 'Bug' }),
    issue('CE-1'),                                                        // excluded: another project
  ]),
  inflow: each((sc) => ok(sc === 'LP' ? [
    { key: 'LP-10', labels: ['snyk_reported'], zendesk: null },
    { key: 'LP-11', labels: [], zendesk: 2 },
    { key: 'LP-12', labels: ['snyk_reported'], zendesk: 1 },              // both
    { key: 'LP-13', labels: [], zendesk: 0 },
  ] : [])),
  openBugs: each((sc) => ok(sc === 'LP' ? [{ key: 'LP-20', priority: 'Major' }, { key: 'LP-21', priority: 'Top' }, { key: 'LP-22', priority: 'Minor' }] : [{ key: `${sc}-9`, priority: 'None' }])),
  snyk: each((sc) => (sc === 'AAHC' ? { ok: false, error: 'Jira 403' } : ok(sc === 'LP' ? [
    { key: 'LP-30', summary: 's', type: 'Bug', priority: 'Major', description: 'CVSS Score: 9.1' },
    { key: 'LP-31', summary: 's', type: 'Bug', priority: 'Major', description: 'CVSS Score: 7.5' },
    { key: 'LP-32', summary: 's', type: 'Bug', priority: 'Minor', description: 'CVSS Score: 4.0' },
  ] : []))),
};

test('report: per-scope counts, totals, derived rows, inflow overlap, N/A on a failed scope', () => {
  const r = buildReport(INPUT);
  const m = (id: string) => r.metrics.find((x) => x.id === id)!;
  const v = (id: string) => [...SCOPE_IDS.map((sc) => m(id).cells[sc].value), m(id).total.value];
  assert.deepEqual(r.metrics.slice(0, 3).map((x) => x.label), ['Sprint Total Task', 'Sprint Total Bug', 'Bug Inflow']);
  assert.deepEqual(v('sprintTask'), [2, 1, 0, 3]);
  assert.deepEqual(v('sprintBug'), [1, 0, 1, 2]);
  assert.deepEqual(v('taskDone'), [1, 1, 0, 2]);
  assert.deepEqual(v('notClosedTask'), [1, 0, 0, 1]);
  assert.deepEqual(v('notClosedBug'), [0, 0, 1, 1]);
  assert.deepEqual(v('inflow'), [4, 0, 0, 4]);
  assert.deepEqual(v('inflowSnyk'), [2, 0, 0, 2]);
  assert.deepEqual(v('inflowZendesk'), [2, 0, 0, 2]);
  assert.deepEqual(v('inflowOther'), [1, 0, 0, 1]);
  assert.deepEqual(r.inflowChecks[0], { scope: 'LP', total: 4, snyk: 2, zendesk: 2, other: 1, overlap: ['LP-12'], ok: false });
  assert.deepEqual(v('majorTop'), [2, 0, 0, 2]);
  assert.deepEqual(v('unresolvedBug'), [3, 1, 1, 5]);
  assert.deepEqual(v('snyk'), [2, 0, null, null]);           // AAHC failed → N/A, so TOTAL too
  assert.equal(m('snyk').cells.AAHC.error, 'Jira 403');
  assert.ok(m('snyk').cells.AAHC.link);                      // the query is kept
  assert.deepEqual(v('snykCritical').slice(0, 2), [1, 0]);
  assert.deepEqual(r.excluded.map((e) => e.key), ['LP-4', 'CE-1']);
  assert.match(r.excluded[0].reason, /non-WebApplication component \(Data Analytics\)/);
  assert.equal(r.midSprint, true);
  assert.deepEqual(r.statusByScope!.LP, { done: 2, inprogress: 1, todo: 0 });
  assert.deepEqual(r.demo.done.map((d) => d.key), ['LP-1']);  // the bug and the upgrade are not demo material
  assert.deepEqual(r.demo.watch.map((d) => d.key), ['LP-3']);
  assert.equal(r.keys, null);                                 // a failed scope: no snapshot keys
  assert.equal(scopeOf({ project: 'COS', components: [] }), 'AAHC');
});

test('changes since an earlier run explain priority and label moves', () => {
  const full = { ...INPUT, snyk: each((sc) => ok(sc === 'LP' ? [{ key: 'LP-30', summary: 's', type: 'Bug', priority: 'Major', description: 'CVSS Score: 9.1' }] : [])) };
  const r = buildReport(full);
  const prev = { at: '2026-12-12T09:00:00Z', totals: { majorTop: 3 }, majorTop: ['LP-20', 'LP-22', 'LP-99'], snyk: ['LP-30', 'LP-22'] };
  const notes = changesSince(prev, r).map((c) => c.text);
  assert.ok(notes.includes('Still open but no longer Major/Top (priority lowered): LP-22'));
  assert.ok(notes.includes('Resolved or out of scope since then: LP-99'));
  assert.ok(notes.some((n) => n.startsWith('New to Major/Top') && n.endsWith('LP-21')));
  assert.ok(notes.some((n) => n.startsWith('No longer counted') && n.endsWith('LP-22')));
  assert.ok(notes.includes('Total 3 → 2'));
  assert.equal(snapshotOf(r, 'x')!.totals.majorTop, 2);
});

test('leave vs capacity burn: per person and total, BambooHR leave, done vs open estimates', () => {
  const H = 6 * 3600; // one estimate day
  const ann = { accountId: 'a1', name: 'Ann', email: 'ann@x' }, bo = { accountId: 'b1', name: 'Bo', email: null };
  const issues = [
    issue('LP-1', { components: ['UX Analytics'], cat: 'done', assignee: ann, origSec: 3 * H, remSec: 0, spentSec: 4 * H }),
    issue('LP-2', { components: ['UX Analytics'], cat: 'inprogress', assignee: ann, origSec: 4 * H, remSec: 1 * H }),   // 3 d done, 1 left
    issue('COS-1', { cat: 'todo', assignee: bo, origSec: 2 * H }),                                                     // not linked to BambooHR
    issue('LPSM-1', { components: ['LPSM'], cat: 'todo', assignee: null, origSec: 5 * H }),                            // unassigned
    issue('CE-1', { assignee: ann, origSec: 9 * H }),                                                                  // out of scope: ignored
    issue('LP-3', { components: ['UX Analytics'], cat: 'todo', assignee: ann }),                                        // no estimate
  ];
  // Ann: on leave the whole of Mon 14 Dec and half of Tue 15 Dec
  const day = (id: string, d: string) => {
    const wd = new Date(d + 'T00:00:00Z').getUTCDay();
    if (wd === 0 || wd === 6) return { working: false, out: 0 };
    return { working: true, out: id === 'p-ann' ? (d === '2026-12-14' ? 1 : d === '2026-12-15' ? 0.5 : 0) : 0 };
  };
  const cap = capacitySummary(issues, S6, '2026-12-16', {
    resolve: (a) => (a.accountId === 'a1' ? { id: 'p-ann', name: 'Ann A.' } : { id: null, name: a.name ?? '?' }), day,
  });
  const ann1 = cap.people.find((p) => p.name === 'Ann A.')!, bo1 = cap.people.find((p) => p.name === 'Bo')!;
  // Sprint 6: 11–24 Dec = 10 weekdays
  assert.deepEqual([ann1.working, ann1.leave, ann1.present, ann1.available, ann1.done, ann1.committed, ann1.remaining, ann1.logged, ann1.tickets], [10, 1.5, 8.5, 6.8, 6, 7, 1, 4, 3]); // capacity = 8.5 d at work × 80% focus
  assert.deepEqual(ann1.leaveDates, [{ day: '2026-12-14', out: 1 }, { day: '2026-12-15', out: 0.5 }]);
  assert.equal(ann1.burnedPct, 0.88);
  assert.deepEqual(ann1.items.map((i) => [i.key, i.project, i.type, i.done, i.committed, i.remaining, i.burnedPct, i.estimated]), [
    ['LP-2', 'LP', 'Story', 3, 4, 1, 0.44, true],    // biggest burn first, then most committed
    ['LP-1', 'LP', 'Story', 3, 3, 0, 0.44, true],
    ['LP-3', 'LP', 'Story', 0, 0, 0, 0, false],
  ]);
  assert.equal(ann1.elapsed, 1.2); // 11, 14 (out), 15 (half) passed → (1 + 0 + 0.5) × 80%
  assert.deepEqual([bo1.matched, bo1.leave, bo1.available, bo1.done, bo1.committed], [false, 0, 8, 0, 2]);
  assert.deepEqual(bo1.leaveDates, []);
  assert.equal(cap.people[0].name, 'Ann A.'); // most leave first
  assert.deepEqual([cap.total.working, cap.total.leave, cap.total.available, cap.total.done, cap.total.leavePct, cap.total.burnedPct, cap.total.people, cap.total.matched], [20, 1.5, 14.8, 6, 0.08, 0.41, 2, 1]);
  assert.equal(cap.total.present, 18.5);
  assert.equal(cap.focus, 0.8);
  assert.deepEqual(cap.unassigned, { tickets: 1, committed: 5, done: 0 });
  assert.equal(cap.unestimated, 1);
  // buildReport carries it, and no assignee detail (email, account id) reaches the report
  const r = buildReport({ ...INPUT, sprintIssues: ok(issues), capacity: { resolve: () => ({ id: null, name: 'X' }), day } });
  assert.ok(r.capacity);
  assert.ok(!JSON.stringify(r).includes('ann@x') && !JSON.stringify(r).includes('"a1"'));
  assert.equal(buildReport(INPUT).capacity, null);
});

test('sprint health, days left and tickets by project', () => {
  const base = { done: 4, committed: 10, remaining: 6, available: 20, elapsed: 8 };
  assert.equal(sprintHealth({ ...base, availableLeft: 12 }, S6, '2026-12-15').status, 'on-track');      // 40% done, 40% passed, 6 ≤ 12
  assert.equal(sprintHealth({ ...base, done: 2, remaining: 8, availableLeft: 12 }, S6, '2026-12-15').status, 'at-risk'); // 20% done vs 40% passed
  assert.equal(sprintHealth({ ...base, availableLeft: 5 }, S6, '2026-12-15').status, 'off-track');     // 6 d left > 5 d capacity
  assert.equal(sprintHealth({ ...base, availableLeft: 12 }, S6, '2026-12-01').status, 'not-started');
  assert.match(sprintHealth({ ...base, availableLeft: 0 }, S6, '2026-12-28').reason, /40% of the committed estimate done/);
  assert.deepEqual(projectCounts([{ project: 'LP', cat: 'done' }, { project: 'COS', cat: 'todo' }, { project: 'LP', cat: 'inprogress' }, { project: 'COS', cat: 'todo' }, { project: 'LP', cat: 'todo' }]), [
    { project: 'COS', done: 0, inprogress: 0, todo: 2, total: 2 }, { project: 'LP', done: 1, inprogress: 1, todo: 1, total: 3 }]);
  const H = 6 * 3600, ann = { accountId: 'a1', name: 'Ann', email: null };
  const cap = capacitySummary([
    issue('LP-1', { components: ['UX Analytics'], cat: 'done', assignee: ann, origSec: 2 * H, remSec: 0 }),
    issue('LP-2', { components: ['UX Analytics'], cat: 'inprogress', assignee: ann, origSec: 4 * H, remSec: 3 * H }),
    issue('COS-1', { cat: 'todo', assignee: null, origSec: 1 * H }),
  ], S6, '2026-12-16', { resolve: () => ({ id: 'p', name: 'Ann' }), day: (_id, d) => ({ working: ![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay()), out: 0 }) });
  assert.deepEqual([cap.sprintDays, cap.daysLeft], [10, 7]);                         // 16–24 Dec: 7 weekdays, today included
  const a = cap.people[0];
  assert.deepEqual([a.available, a.availableLeft, a.done, a.capacityLeft, a.remaining, a.health.status], [8, 5.6, 3, 5, 3, 'on-track']); // 10 d × 80%; 7 days left × 80%
  assert.deepEqual(a.byProject, [{ project: 'LP', done: 1, inprogress: 1, todo: 0, total: 2 }]);
  assert.deepEqual(cap.byProject.map((x) => [x.project, x.inprogress, x.todo]), [['COS', 0, 1], ['LP', 1, 0]]); // unassigned tickets counted too
  assert.equal(cap.total.capacityLeft, 5);
  // the focus factor comes from the caller (the Quarter Plan's setting)
  const full = capacitySummary([issue('LP-1', { components: ['UX Analytics'], assignee: ann, origSec: 2 * H })], S6, '2026-12-16',
    { resolve: () => ({ id: 'p', name: 'Ann' }), day: (_id, d) => ({ working: ![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay()), out: 0 }), focus: 1 });
  assert.deepEqual([full.focus, full.people[0].available, full.people[0].availableLeft], [1, 10, 7]);
});

test('Data Platform: one DP scope (LP, its own components), TOTAL = DP, Web components excluded', () => {
  const D6 = ROWS[3];
  assert.equal(scopedJql('sprintTask', 'DP', D6), 'project = LP AND component IN ("Data Analytics", "Data Pipeline", "Anomaly Detection") AND sprint = 8577 AND issuetype != Bug AND issuetype in standardIssueTypes()');
  assert.equal(totalJql('sprintBug', D6), scopedJql('sprintBug', 'DP', D6));
  assert.equal(scopeOf({ project: 'LP', components: ['Data Analytics', 'Web Configuration'] }, 'dp'), 'DP');
  assert.equal(scopeOf({ project: 'LP', components: ['Web Configuration'] }, 'dp'), null);
  assert.equal(scopeOf({ project: 'LP', components: ['Data Pipeline'] }), null); // not a SOC Workflow component
  assert.match(exclusionReason({ project: 'LP', components: ['Collection'] }, 'dp'), /outside Data Platform's components \(Collection\)/);
  const r = buildReport({
    sprint: D6, today: '2026-12-15', goal: null,
    sprintIssues: ok([issue('LP-1', { components: ['Data Analytics'] }), issue('LP-2', { components: ['Data Pipeline'], isBug: true, type: 'Bug', cat: 'done' }), issue('LP-3', { components: ['Web Configuration'] })]),
    inflow: { DP: ok([{ key: 'LP-9', labels: [], zendesk: null }]) }, openBugs: { DP: ok([]) }, snyk: { DP: ok([]) },
  });
  assert.deepEqual(r.scopes, ['DP']);
  assert.equal(r.teamLabel, 'Data Platform');
  const m = (id: string) => r.metrics.find((x) => x.id === id)!;
  assert.deepEqual(Object.keys(m('sprintTask').cells), ['DP']);
  assert.equal(m('sprintTask').total.value, 1);
  assert.equal(m('bugDone').total.value, 1);
  assert.equal(m('inflow').total.value, 1);
  assert.deepEqual(r.excluded.map((e) => e.key), ['LP-3']);
  assert.deepEqual(r.inflowChecks.map((c) => c.scope), ['DP']);
});

test('ABRD: LP and LPSM by Build & Deployment, SS whole; scope ids resolve within the sprint\'s team', () => {
  const A6 = ROWS[4];
  assert.equal(resolveSprint(ROWS, 'Sprint 6', '2026-12-15', 'abrd')?.id, '8870');
  assert.equal(scopedJql('sprintTask', 'LP', A6), 'project = LP AND component IN ("Build & Deployment") AND sprint = 8870 AND issuetype != Bug AND issuetype in standardIssueTypes()');
  assert.ok(scopedJql('sprintTask', 'LP', S6).includes('"Web Configuration"')); // SOC Workflow's LP is untouched
  assert.equal(scopedJql('inflow', 'SS', A6).split(' AND ')[0], 'project = SS');
  assert.ok(totalJql('sprintBug', A6).startsWith('((project = LP AND component IN ("Build & Deployment")) OR (project = LPSM AND component IN ("Build & Deployment")) OR (project = SS)) AND'));
  assert.equal(scopeOf({ project: 'LPSM', components: ['LPSM'] }, 'abrd'), null);
  assert.equal(scopeOf({ project: 'LPSM', components: ['Build & Deployment', 'System'] }, 'abrd'), 'LPSM');
  assert.equal(scopeOf({ project: 'SS', components: [] }, 'abrd'), 'SS');
  const r = buildReport({
    sprint: A6, today: '2026-12-15', goal: null,
    sprintIssues: ok([issue('LP-1', { components: ['Build & Deployment'] }), issue('SS-1'), issue('QALC-1'), issue('LP-2', { components: ['UX Analytics'] })]),
    inflow: { LP: ok([]), LPSM: ok([]), SS: ok([]) }, openBugs: { LP: ok([]), LPSM: ok([]), SS: ok([]) }, snyk: { LP: ok([]), LPSM: ok([]), SS: ok([]) },
  });
  assert.deepEqual([r.scopes, r.teamLabel], [['LP', 'LPSM', 'SS'], 'ABRD']);
  assert.equal(r.metrics.find((m) => m.id === 'sprintTask')!.total.value, 2);
  assert.deepEqual(r.excluded.map((e) => e.key), ['QALC-1', 'LP-2']);
});

test('estimates: Epics carry none, closed tickets and closed sub-tasks never add work left (LP-78387, ABRD Sprint 6)', () => {
  const H = 6 * 3600;
  // the Epic: own 7 d → 5 d; Jira's aggregate (14.5 → 10.5 d) also held its children, one closed in Sprint 5, one outside the sprint
  const epic = issue('LP-78387', { type: 'Epic', components: ['Build & Deployment'], cat: 'inprogress', origSec: 7 * H, remSec: 5 * H, container: true });
  assert.deepEqual([rollUpEstimate(epic, []).origSec, rollUpEstimate(epic, []).remSec], [null, null]);
  // an open task with a closed sub-task (2 d, 1 d left on it) and an open one (1 d)
  const t = issue('LP-1', { cat: 'inprogress', origSec: 3 * H, remSec: 2 * H });
  const subs = [{ parent: 'LP-1', cat: 'done' as const, origSec: 2 * H, remSec: 1 * H, spentSec: 2 * H }, { parent: 'LP-1', cat: 'todo' as const, origSec: 1 * H, remSec: null, spentSec: null }, { parent: 'LP-9', cat: 'todo' as const, origSec: 5 * H, remSec: 5 * H, spentSec: null }];
  const r = rollUpEstimate(t, subs);
  assert.deepEqual([r.origSec! / H, r.remSec! / H, r.spentSec! / H], [6, 3, 2]); // remaining: own 2 + open sub-task 1, never the closed one's 1
  // a closed ticket: all done, whatever is left on it or its sub-tasks
  const c = rollUpEstimate(issue('LP-2', { cat: 'done', origSec: 2 * H, remSec: 2 * H }), [{ parent: 'LP-2', cat: 'todo', origSec: H, remSec: H, spentSec: null }]);
  assert.deepEqual([c.origSec! / H, c.remSec], [3, 0]);
  // in the capacity: the Epic counts 0 and isn't "no estimate"; its children count once
  const manu = { accountId: 'm', name: 'Manu', email: null };
  const A6 = ROWS[4];
  const kids = [
    issue('LP-78969', { components: ['Build & Deployment'], cat: 'inprogress', assignee: manu, origSec: 3 * H, remSec: 3 * H }),
    issue('LP-79265', { components: ['Build & Deployment'], cat: 'todo', assignee: manu, origSec: 1.5 * H, remSec: 1.5 * H }),
  ];
  const cap = capacitySummary([rollUpEstimate({ ...epic, assignee: manu }, []), ...kids], A6, '2026-12-16',
    { resolve: () => ({ id: 'p-m', name: 'Manu' }), day: (_id, d) => ({ working: ![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay()), out: 0 }) });
  const m = cap.people[0];
  assert.deepEqual([m.remaining, m.done, m.committed], [4.5, 0, 4.5]); // was 10.5 + 3 + 1.5 = 15 d with the Epic's aggregate
  assert.deepEqual(m.items.find((i) => i.key === 'LP-78387')!.container, true);
  assert.equal(cap.unestimated, 0);
});

test('burn by sprint: capacity, committed, burned per sprint; past sprints burn by resolution date, carried work burns where finished', () => {
  const H = 6 * 3600;
  const S5 = ROWS[0], S6r = ROWS[1], S7 = ROWS[2];
  assert.deepEqual(historySprints(ROWS, S6r, '2026-12-16').map((x) => x.name), ['SOCWorkflow_Q4_26Sprint5', 'SOCWorkflow_Q4_26Sprint6']);
  assert.deepEqual(historySprints(ROWS, S7, '2026-12-16').map((x) => x.id), ['8569', '8570']); // S7 hasn't started
  const ann = { accountId: 'a', name: 'Ann', email: null };
  const t = (key: string, o: Partial<SprintIssue> & { sprintIds: string[]; resolved?: string | null }) =>
    ({ ...issue(key, { components: ['UX Analytics'], assignee: ann, ...o }), resolved: o.resolved ?? null, sprintIds: o.sprintIds });
  const h = sprintHistory([
    t('LP-1', { cat: 'done', origSec: 2 * H, remSec: 0, sprintIds: ['8569'], resolved: '2026-12-05' }),            // S5: done in S5
    t('LP-2', { cat: 'done', origSec: 3 * H, remSec: 0, sprintIds: ['8569', '8570'], resolved: '2026-12-14' }),     // carried S5 → S6, finished in S6
    t('LP-3', { cat: 'inprogress', origSec: 4 * H, remSec: 1 * H, sprintIds: ['8570'] }),                            // S6 (now): 3 d burned
    t('LP-4', { cat: 'todo', origSec: 9 * H, sprintIds: ['8570'], container: true }),                                // an Epic: never counted
    t('CE-1', { cat: 'done', origSec: 5 * H, sprintIds: ['8569'], resolved: '2026-12-01', components: [] }),         // out of scope
  ], [S5, S6r], '2026-12-16', { resolve: () => ({ id: 'p-a', name: 'Ann A.' }), day: (_id, d) => ({ working: ![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay()), out: 0 }) });
  assert.deepEqual(h.sprints.map((x) => x.label), ['S5', 'S6']);
  const [s5, s6] = h.people['Ann A.'];
  assert.deepEqual([s5.capacity, s5.committed, s5.burned, s5.carried, s5.tickets, s5.current], [8, 5, 2, 3, 2, false]);
  assert.deepEqual([s6.capacity, s6.committed, s6.burned, s6.carried, s6.tickets, s6.current], [8, 7, 6, 0, 2, true]);
  assert.deepEqual([s6.burnedPct, s6.committedPct], [0.75, 0.88]);
  assert.ok(!JSON.stringify(h).includes('"a"'));
});

test('due dates: open in-scope tickets only, not set vs crossed (due today is not crossed), grouped by assignee', () => {
  const ann = { accountId: 'a', name: 'Ann', email: 'ann@x' }, bo = { accountId: 'b', name: 'Bo', email: null };
  const c = { components: ['UX Analytics'] };
  const d = dueSummary([
    issue('LP-1', { ...c, assignee: ann }),                                   // not set
    issue('LP-2', { ...c, assignee: ann, due: '2026-12-10' }),                // 6 days late
    issue('LP-3', { ...c, assignee: ann, due: '2026-12-16' }),                // due today: fine
    issue('LP-4', { ...c, assignee: bo, due: '2026-12-01', cat: 'inprogress' }), // 15 days late
    issue('LP-5', { ...c, assignee: bo, cat: 'done' }),                      // done: ignored
    issue('LP-6', { ...c, assignee: null }),                                 // not set, unassigned
    issue('CE-1', { assignee: ann }),                                        // out of scope
  ], 'soc', '2026-12-16', (a) => ({ id: null, name: a.name + ' X' }));
  assert.equal(d.notSet.count, 2);
  assert.deepEqual(d.notSet.groups.map((g) => [g.name, g.tickets.map((t) => t.key)]), [['Ann X', ['LP-1']], ['Unassigned', ['LP-6']]]);
  assert.equal(d.overdue.count, 2);
  assert.deepEqual(d.overdue.groups.map((g) => [g.name, g.tickets.map((t) => [t.key, t.daysOver])]), [['Ann X', [['LP-2', 6]]], ['Bo X', [['LP-4', 15]]]]);
  assert.ok(!JSON.stringify(d).includes('ann@x'));
});

test('Fleet: its own table layout ("Sprint ID", "Start", "End", "State"), Director_… sprints, whole COM project', () => {
  const fhead = '<thead><tr><th><p>Sprint</p></th><th><p>Sprint ID</p></th><th><p>Start</p></th><th><p>End</p></th><th><p>State</p></th></tr></thead>';
  const frow = (n: string, id: string, a: string, b: string, st: string) => `<tr><td><p>${n}</p></td><td><p><strong>${id}</strong></p></td><td><p>${a}</p></td><td><p>${b}</p></td><td><p>${st}</p></td></tr>`;
  const rows = parseSprintMapping(PAGE + `<table>${fhead}<tbody>${frow('Director_Q4_26Sprint5', '7565', '2026-11-27', '2026-12-10', 'Closed')}${frow('Director_Q4_26Sprint6', '7566', '2026-12-11', '2026-12-24', 'Active')}</tbody></table>`);
  const f6 = rows.find((r) => r.id === '7566')!;
  assert.deepEqual([f6.name, f6.start, f6.end, f6.team], ['Director_Q4_26Sprint6', '2026-12-11', '2026-12-24', 'fleet']);
  assert.equal(rows.length, ROWS.length + 2); // the other teams' tables still parse
  assert.equal(resolveSprint(rows, 'Sprint 6', '2026-12-16', 'fleet')?.id, '7566');
  assert.equal(scopedJql('sprintTask', 'COM', f6), 'project = COM AND sprint = 7566 AND issuetype != Bug AND issuetype in standardIssueTypes()');
  assert.equal(totalJql('inflow', f6), scopedJql('inflow', 'COM', f6));
  assert.equal(scopeOf({ project: 'COM', components: ['Director_Console '] }, 'fleet'), 'COM');
  assert.equal(scopeOf({ project: 'LP', components: ['Build & Deployment'] }, 'fleet'), null);
});

test('EDR: Agents_… sprints in the Fleet layout, a row without an ID skipped, whole EDR project', () => {
  const fhead = '<thead><tr><th><p>Sprint</p></th><th><p>Sprint ID</p></th><th><p>Start</p></th><th><p>End</p></th><th><p>State</p></th></tr></thead>';
  const frow = (n: string, id: string, a: string, b: string, st: string) => `<tr><td><p>${n}</p></td><td><p><strong>${id}</strong></p></td><td><p>${a}</p></td><td><p>${b}</p></td><td><p>${st}</p></td></tr>`;
  const rows = parseSprintMapping(PAGE + `<table>${fhead}<tbody>${frow('Agents_Q4_26Sprint1', '8611', '2026-10-02', '2026-10-16', 'Closed')}${frow('Agents_Q4_26Sprint2', 'not found', '—', '—', '—')}${frow('Agents_Q4_26Sprint6', '8616', '2026-12-11', '2026-12-25', 'Active')}</tbody></table>`);
  assert.equal(rows.length, ROWS.length + 2); // Sprint2 has no id on the page: skipped
  const e6 = rows.find((r) => r.id === '8616')!;
  assert.deepEqual([e6.name, e6.start, e6.end, e6.team], ['Agents_Q4_26Sprint6', '2026-12-11', '2026-12-25', 'edr']);
  assert.equal(resolveSprint(rows, 'Sprint 6', '2026-12-16', 'edr')?.id, '8616');
  assert.equal(resolveSprint(rows, 'Sprint 2', '2026-12-16', 'edr'), null);
  assert.equal(scopedJql('sprintTask', 'EDR', e6), 'project = EDR AND sprint = 8616 AND issuetype != Bug AND issuetype in standardIssueTypes()');
  assert.equal(totalJql('inflow', e6), scopedJql('inflow', 'EDR', e6));
  assert.equal(scopeOf({ project: 'EDR', components: ['lpa_standalone'] }, 'edr'), 'EDR');
  assert.equal(scopeOf({ project: 'COM', components: [] }, 'edr'), null);
});

test('EDR: the LogAgent board merges into the Agents sprint of the same number (both ids, page dates win)', () => {
  const agents = [
    { name: 'Agents_Q4_26Sprint1', id: '8611', start: '2026-10-02', end: '2026-10-16', team: 'edr' as const },
    { name: 'Agents_Q4_26Sprint6', id: '8616', start: '2026-12-11', end: '2026-12-25', team: 'edr' as const },
  ];
  const board = boardSprintRows('edr', [
    { id: '8494', name: 'LogAgent_Q4_26_Sprint2', start: '2026-10-16T08:00:00.000Z', end: '2026-10-30T08:00:00.000Z' },
    { id: '8498', name: 'LogAgent_Q4_26_Sprint6', start: '2026-12-11T07:59:19.429Z', end: '2026-12-25T11:38:47.000Z' },
    { id: '8500', name: 'LogAgent_Q1_27_Sprint1', start: null, end: null },   // no dates yet: skipped
    { id: '9000', name: 'Some other board sprint', start: '2026-12-11T00:00:00Z', end: '2026-12-25T00:00:00Z' },
  ]);
  assert.deepEqual(board.map((r) => [r.name, r.start, r.end]), [['LogAgent_Q4_26_Sprint2', '2026-10-16', '2026-10-30'], ['LogAgent_Q4_26_Sprint6', '2026-12-11', '2026-12-25']]);
  const soc = { name: 'SOCWorkflow_Q4_26Sprint6', id: '8570', start: '2026-12-11', end: '2026-12-24', team: 'soc' as const };
  const rows = mergeSeries([soc, ...agents, ...board]);
  assert.equal(rows.length, 4); // SOC untouched; Agents 1, Agents 6 (+ LogAgent 6), Sprint 2 from LogAgent alone
  const s6 = resolveSprint(rows, 'Sprint 6', '2026-12-16', 'edr')!;
  assert.deepEqual([s6.name, s6.id, sprintIdsOf(s6), s6.alsoNames, s6.end], ['Agents_Q4_26Sprint6', '8616', ['8616', '8498'], ['LogAgent_Q4_26_Sprint6'], '2026-12-25']);
  assert.equal(scopedJql('sprintTask', 'EDR', s6), 'project = EDR AND sprint in (8616, 8498) AND issuetype != Bug AND issuetype in standardIssueTypes()');
  const s2 = resolveSprint(rows, 'Sprint 2', '2026-12-16', 'edr')!; // the page has no Agents Sprint 2: LogAgent's stands in
  assert.deepEqual([s2.name, sprintIdsOf(s2), s2.alsoNames], ['Agents_Q4_26Sprint2', ['8494'], ['LogAgent_Q4_26_Sprint2']]);
  assert.deepEqual(rows.find((r) => r.team === 'soc'), soc);
  assert.deepEqual(mergeSeries([...agents, ...board, ...board]).find((r) => r.id === '8616')!.ids, ['8616', '8498']); // listed twice: merged once
  // the page may list the LogAgent table itself: its names parse as EDR
  const fhead = '<thead><tr><th><p>Sprint</p></th><th><p>Sprint ID</p></th><th><p>Start</p></th><th><p>End</p></th></tr></thead>';
  const parsed = parseSprintMapping(`<table>${fhead}<tbody><tr><td>LogAgent_Q4_26_Sprint6</td><td>8498</td><td>2026-12-11</td><td>2026-12-25</td></tr></tbody></table>`);
  assert.deepEqual(parsed.map((r) => r.team), ['edr']);
});

test('EDR burn by sprint: a ticket on either board counts in the merged sprint', () => {
  const s6 = { name: 'Agents_Q4_26Sprint6', id: '8616', ids: ['8616', '8498'], start: '2026-12-11', end: '2026-12-25', team: 'edr' as const };
  const ctx = { resolve: (a: { displayName: string }) => ({ id: a.displayName, name: a.displayName }), day: () => ({ working: true, out: 0 }) } as any;
  const i = (key: string, sprintId: string) => ({ key, project: 'EDR', components: [], type: 'Task', summary: '', status: 'Open', cat: 'new', origSec: 6 * 3600, remSec: 6 * 3600, spentSec: 0,
    assignee: { accountId: key, displayName: 'Dev ' + key }, sprintIds: [sprintId], resolved: null }) as any;
  const h = sprintHistory([i('EDR-1', '8616'), i('EDR-2', '8498')], [s6], '2026-12-16', ctx);
  assert.deepEqual(Object.keys(h.people).sort(), ['Dev EDR-1', 'Dev EDR-2']);
  assert.ok(Object.values(h.people).every((b) => b[0].committed === 1));
});

test('this quarter only: sprints named for the quarter, plus one still running today', () => {
  assert.deepEqual(quarterRange('2026-12-16'), { from: '2026-10-01', to: '2026-12-31' });
  assert.deepEqual(quarterRange('2027-02-10'), { from: '2027-01-01', to: '2027-03-31' });
  const row = (name: string, start: string, end: string, team: any = 'soc') => ({ name, id: '1', start, end, team });
  const rows = [
    row('SOCWorkflow_Q3_26Sprint7', '2026-09-18', '2026-10-01'),
    row('SOCWorkflow_Q4_26Sprint6', '2026-12-11', '2026-12-24'),
    row('SOCWorkflow_Q4_26Sprint7', '2026-12-25', '2027-01-07'),
    row('Agents_Q3_26Sprint5', '2026-08-28', '2026-09-11', 'edr'),
  ];
  assert.deepEqual(thisQuarter(rows, '2026-12-16').map((r) => r.name), ['SOCWorkflow_Q4_26Sprint6', 'SOCWorkflow_Q4_26Sprint7']);
  // 2 Jan: Q4's Sprint 7 still runs, so it stays; the rest of Q4 goes
  assert.deepEqual(thisQuarter(rows, '2027-01-02').map((r) => r.name), ['SOCWorkflow_Q4_26Sprint7']);
});

test('person lookup: their sprints this quarter, boards that start together as one, any project counted', () => {
  const today = '2026-12-16';
  const page = [{ name: 'Agents_Q4_26Sprint6', id: '8616', start: '2026-12-11', end: '2026-12-25', team: 'edr' as const }];
  const ref = (id: string, name: string, start: string, end: string) => ({ id, name, start: start + 'T08:00:00.000Z', end: end + 'T08:00:00.000Z', state: '' });
  const r5 = ref('8497', 'LogAgent_Q4_26_Sprint5', '2026-11-27', '2026-12-11'), r6 = ref('8498', 'LogAgent_Q4_26_Sprint6', '2026-12-11', '2026-12-25');
  const a6 = ref('8616', 'Agents_Q4_26Sprint6', '2026-12-10', '2026-12-26'), old = ref('8400', 'LogAgent_Q3_26_Sprint6', '2026-09-01', '2026-09-14');
  const next = ref('8499', 'LogAgent_Q4_26_Sprint7', '2026-12-25', '2027-01-08');
  const periods = personPeriods([r5, r6, a6, old, next], page, today);
  // Q3 and the future sprint dropped; LogAgent 6 and Agents 6 (page dates) are one period
  assert.deepEqual(periods.map((p) => [p.name, sprintIdsOf(p), p.start, p.end]), [
    ['LogAgent_Q4_26_Sprint5', ['8497'], '2026-11-27', '2026-12-11'],
    ['Agents_Q4_26Sprint6', ['8616', '8498'], '2026-12-11', '2026-12-25'],
  ]);
  assert.deepEqual(periods[1].alsoNames, ['LogAgent_Q4_26_Sprint6']);
  const who = { accountId: 'acc-karan', name: 'Karan Pant', email: null };
  const issue = (key: string, project: string, refs: any[], cat: any, origH: number, remH: number, resolved: string | null = null) => ({
    key, project, summary: key, type: 'Task', isBug: false, status: cat, cat, components: [], labels: [], assignee: who,
    origSec: origH * 3600, remSec: remH * 3600, spentSec: 0, container: false, due: null,
    sprintIds: refs.map((x) => x.id), sprintRefs: refs, resolved,
  });
  const ctx = { resolve: () => ({ id: 'p1', name: 'Karan Pant' }), day: () => ({ working: true, out: 0 }), focus: 0.8 } as any;
  const out = personSprint([
    issue('EDR-1', 'EDR', [r6], 'inprogress', 12, 6),       // 2 d, 1 d done
    issue('LP-9', 'LP', [a6], 'done', 6, 0, '2026-12-14'),   // other project, other board, same period: counts
    issue('EDR-2', 'EDR', [r5], 'done', 6, 0, '2026-12-09'), // last sprint: history only
  ], page, today, ctx, 'Karan');
  assert.equal(out.name, 'Karan Pant');
  assert.deepEqual([out.sprint?.name, out.teams, out.midSprint], ['Agents_Q4_26Sprint6', ['EDR'], true]);
  assert.deepEqual(out.load!.items.map((i) => i.key).sort(), ['EDR-1', 'LP-9']);
  assert.deepEqual([out.load!.committed, out.load!.done, out.load!.remaining], [3, 2, 1]);
  assert.deepEqual(out.history.people['Karan Pant'].map((b) => [b.label, b.burned]), [['S5', 1], ['S6', 2]]);
  const none = personSprint([], page, today, ctx, 'Nobody');
  assert.deepEqual([none.name, none.sprint, none.load], ['Nobody', null, null]);
});

test('status widget links: each count opens the scope (verbatim) + sprint + status category in Jira', () => {
  assert.equal(statusJql('done', 'LP', S6), 'project = LP AND component IN ("Web Configuration", "UX Analytics", "Alert & Incidents", "SOAR Integration", "UEBA Integration") AND sprint = 8570 AND issuetype in standardIssueTypes() AND statusCategory = Done');
  assert.equal(statusJql('inprogress', 'AAHC', S6), 'project in (COSMIC) AND sprint = 8570 AND issuetype in standardIssueTypes() AND statusCategory = "In Progress"');
  assert.equal(statusJql('todo', 'LPSM', S6), 'project = LPSM AND component IN (LPSM) AND sprint = 8570 AND issuetype in standardIssueTypes() AND statusCategory not in (Done, "In Progress")');
  assert.ok(statusJql('all', null, S6).startsWith('((project = LP AND component IN ('));
  assert.ok(statusJql('all', null, S6).endsWith(') OR (project in (COSMIC))) AND sprint = 8570 AND issuetype in standardIssueTypes()'));
  // a merged EDR sprint: both boards' ids, the one EDR scope
  const e6 = { name: 'Agents_Q4_26Sprint6', id: '8616', ids: ['8616', '8498'], start: '2026-12-11', end: '2026-12-25', team: 'edr' as const };
  assert.equal(statusJql('done', null, e6), 'project = EDR AND sprint in (8616, 8498) AND issuetype in standardIssueTypes() AND statusCategory = Done');
  const L = statusLinks(S6);
  assert.deepEqual(Object.keys(L.byScope), ['LP', 'LPSM', 'AAHC']);
  assert.ok(L.total.done.startsWith('https://logpoint.atlassian.net/issues/?jql='));
  assert.equal(decodeURIComponent(L.byScope.LP.done.split('jql=')[1]), statusJql('done', 'LP', S6));
});

test('days passed since the sprint start: working and calendar days, today not counted as passed', () => {
  const f = (d: string) => { const x = sprintDays(S6, d); return [x.passed, x.left, x.total, x.calendarPassed, x.dayNo]; };
  // Sprint 6: Fri 11 Dec → Thu 24 Dec, 10 weekdays
  assert.deepEqual(f('2026-12-10'), [0, 10, 10, 0, null]);  // the day before
  assert.deepEqual(f('2026-12-11'), [0, 10, 10, 0, 1]);     // the start day: day 1, nothing passed yet
  assert.deepEqual(f('2026-12-16'), [3, 7, 10, 5, 4]);      // Wed: 11, 14, 15 passed; day 4
  assert.deepEqual(f('2026-12-19'), [6, 4, 10, 8, null]);   // Sat: 21–24 left, no working day number
  assert.deepEqual(f('2026-12-28'), [10, 0, 10, 14, null]); // over
  assert.deepEqual([buildReport(INPUT).days.passed, buildReport(INPUT).days.total], [sprintDays(S6, INPUT.today).passed, 10]);
});

test('person quarter: sprint 1 to now — burned and not burned per sprint, projects by epic, impact lists, leave, prompts', () => {
  const today = '2026-12-16';
  const page = [{ name: 'Agents_Q4_26Sprint6', id: '8616', start: '2026-12-11', end: '2026-12-25', team: 'edr' as const }];
  const ref = (id: string, name: string, start: string, end: string) => ({ id, name, start: start + 'T08:00:00.000Z', end: end + 'T08:00:00.000Z', state: '' });
  const r5 = ref('8497', 'LogAgent_Q4_26_Sprint5', '2026-11-27', '2026-12-11'), a6 = ref('8616', 'Agents_Q4_26Sprint6', '2026-12-10', '2026-12-26');
  const who = { accountId: 'acc-x', name: 'Ana', email: null };
  const issue = (key: string, refs: any[], cat: any, origH: number | null, remH: number, extra: any = {}) => ({
    key, project: key.split('-')[0], summary: key, type: 'Task', isBug: false, status: cat, cat, components: [], labels: [], assignee: who,
    origSec: origH === null ? null : origH * 3600, remSec: remH * 3600, spentSec: 0, container: false, due: null,
    sprintIds: refs.map((x) => x.id), sprintRefs: refs, resolved: null, priority: 'Medium', zendesk: 0, parent: null, ...extra,
  });
  const ctx = { resolve: () => ({ id: 'p1', name: 'Ana' }), day: (_: string, d: string) => ({ working: !['0', '6'].includes(String(new Date(d + 'T00:00:00Z').getUTCDay())), out: 0 }), focus: 0.8 } as any;
  const leave = { matched: true, rows: [
    { day: '2026-12-01', out: 1, status: 'approved' as const }, { day: '2026-12-15', out: 0.5, status: 'approved' as const },
    { day: '2026-12-22', out: 1, status: 'requested' as const }, { day: '2026-12-29', out: 1, status: 'approved' as const },
  ] };
  const out = personSprint([
    issue('EDR-1', [r5], 'done', 12, 0, { resolved: '2026-12-04', parent: { key: 'EDR-100', summary: 'Agent v2' } }),
    issue('EDR-2', [r5, a6], 'inprogress', 6, 3, { parent: { key: 'EDR-100', summary: 'Agent v2' } }),  // carried from S5
    issue('LP-5', [a6], 'done', 6, 0, { isBug: true, type: 'Bug', zendesk: 2, resolved: '2026-12-14' }),
    issue('LP-6', [a6], 'todo', null, 0, { summary: 'Add CI pipeline caching' }),
  ], page, today, ctx, 'Ana', leave);
  const q = out.quarter!;
  assert.deepEqual(q.sprints.map((s) => [s.label, s.burned, s.carried, s.current]), [['S5', 2, 1, false], ['S6', 1.5, 0, true]]);
  for (const s of q.sprints) assert.equal(s.notBurned, Math.max(0, Math.round((s.capacity - s.burned) * 100) / 100));
  assert.equal(q.totals.burned, 3.5);
  // clicking a sprint: its tickets, adding up to the sprint's numbers
  for (const s of q.sprints) {
    assert.equal(s.items.length, s.tickets);
    assert.equal(Math.round(s.items.reduce((n, t) => n + t.burned, 0) * 100) / 100, s.burned);
    assert.equal(Math.round(s.items.reduce((n, t) => n + t.committed, 0) * 100) / 100, s.committed);
  }
  assert.deepEqual(q.sprints[0].items.map((t) => [t.key, t.burned, t.carried]), [['EDR-1', 2, false], ['EDR-2', 0, true]]);
  assert.deepEqual(q.sprints[0].ids, ['8497']);
  // moved tickets: EDR-2 went S5 → S6 (its Sprint field keeps both)
  const e2 = (n: number) => q.sprints[n].items.find((t) => t.key === 'EDR-2')!;
  assert.deepEqual(e2(0).path.map((x) => [x.label, x.here]), [['S5', true], ['S6', false]]);
  assert.deepEqual([e2(0).movedFrom, e2(0).movedTo, e2(1).movedFrom, e2(1).movedTo], [null, 'S6', 'S5', null]);
  assert.deepEqual(q.sprints.map((s) => [s.movedIn, s.movedOut]), [[0, 1], [1, 0]]);
  assert.deepEqual(q.sprints[0].leaveDays, [{ day: '2026-12-01', out: 1, status: 'approved' }]);
  assert.deepEqual(q.sprints[1].leaveDays.map((d) => [d.day, d.status]), [['2026-12-15', 'approved'], ['2026-12-22', 'requested']]);
  assert.deepEqual([q.sprints[1].leave, q.sprints[1].leaveRequested], [0.5, 1]);
  assert.deepEqual(q.projects.map((p) => [p.project, p.tickets, p.done]), [['EDR', 2, 1], ['LP', 2, 1]]);
  assert.deepEqual(q.projects[0].epics.map((e) => [e.key, e.tickets]), [['EDR-100', 2]]);
  assert.deepEqual([q.work.done, q.work.bugsFixed, q.work.unestimated], [2, 1, 1]);
  assert.deepEqual(q.impact.customer.map((t) => t.key), ['LP-5']);
  assert.deepEqual(q.impact.engineering.map((t) => t.key), ['LP-6']);
  assert.deepEqual([q.leave.quarter.taken, q.leave.quarter.planned, q.leave.sprint.approved, q.leave.sprint.requested, q.leave.pending.days], [1.5, 1, 0.5, 1, 1]);
  assert.ok(q.prompts.some((p) => p.includes('no estimate')));
  assert.ok(q.prompts.some((p) => p.includes('awaiting approval')));
});

test('impact rules: Zendesk or high-priority bug = customer; high-priority non-bug = business; security and workflow by wording', () => {
  const i = (o: any) => ({ isBug: false, labels: [], summary: 'x', priority: 'Medium', zendesk: 0, ...o });
  assert.deepEqual(impactOf(i({ zendesk: 1 })), ['customer']);
  assert.deepEqual(impactOf(i({ isBug: true, priority: 'Major' })), ['customer']);
  assert.deepEqual(impactOf(i({ priority: 'Top' })), ['business']);
  assert.deepEqual(impactOf(i({ summary: 'Refactor the parser' })), ['engineering']);
  assert.deepEqual(impactOf(i({ labels: ['snyk_reported'], priority: 'Top' })), ['security']);
  assert.deepEqual(impactOf(i({})), []);
  assert.deepEqual(personLeave([], { from: '2026-10-01', to: '2026-12-31' }, null, '2026-12-16', false).quarter, { taken: 0, planned: 0, total: 0 });
});

test('sprint labels name the quarter when it is not this one', () => {
  const today = '2026-12-16';
  assert.equal(sprintLabel('LogAgent_Q4_26_Sprint5', 'edr', '2026-11-27', today), 'S5');
  assert.equal(sprintLabel('LogAgent_Q3_26_Sprint6', 'edr', '2026-09-25', today), 'Q3 S6');
  assert.equal(sprintLabel('LogAgent_Q4_25_Sprint6', 'edr', '2025-12-20', today), "Q4 '25 S6");
  assert.equal(sprintLabel('Team Sprint 6', 'edr', '2026-09-28', today), 'Q3 S6');   // no quarter in the name: its start date
  assert.equal(sprintLabel('Team Sprint 2', 'edr', '2026-10-20', today), 'S2');
  assert.equal(sprintLabel('Release hardening', 'edr', '2026-09-28', today), 'Release hardening');
});

test('ticketTeams: a ticket takes the team of the mapping-page sprint it is in, within the period', () => {
  const rows = [
    { name: 'SOC 1', id: '10', start: '2026-10-01', end: '2026-10-14', team: 'soc' as const },
    { name: 'DP 1', id: '20', start: '2026-10-01', end: '2026-10-14', team: 'dp' as const },
  ];
  const period = { name: 'SOC 1', id: '10', ids: ['10', '20', '30'], start: '2026-10-01', end: '2026-10-14', team: 'any' as const };
  const teamOf = ticketTeams(rows);
  assert.deepEqual(teamOf(['10'], period), { team: 'SOC Workflow', teamSprint: 'SOC Workflow · SOC 1' });
  assert.deepEqual(teamOf(['5', '20'], period), { team: 'Data Platform', teamSprint: 'Data Platform · DP 1' }); // an earlier sprint outside the period is ignored
  assert.deepEqual(teamOf(['10', '20'], period), { team: 'SOC Workflow, Data Platform', teamSprint: 'SOC Workflow · SOC 1 + Data Platform · DP 1' });
  assert.deepEqual(teamOf(['30'], period), { team: '', teamSprint: '' }); // a sprint not on the page
});

test('someone on two teams: their tickets in the other team\'s overlapping sprint, per person, outside the totals', () => {
  const H = 6 * 3600, ann = { accountId: 'a1', name: 'Ann', email: null }, bo = { accountId: 'b1', name: 'Bo', email: null };
  const DP6 = ROWS.find((r) => r.team === 'dp')!, AB6 = ROWS.find((r) => r.team === 'abrd')!;
  const day = (_id: string, d: string) => ({ working: ![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay()), out: 0 });
  const cap = capacitySummary([
    issue('LP-1', { components: ['UX Analytics'], cat: 'inprogress', assignee: ann, origSec: 4 * H, remSec: 1 * H }),
    issue('COS-1', { cat: 'todo', assignee: bo, origSec: 2 * H }),
  ], S6, '2026-12-16', {
    resolve: (a) => ({ id: 'p-' + a.accountId, name: a.name ?? '?' }), day,
    others: [
      { sprint: DP6, issue: issue('LP-10', { components: ['Data Pipeline'], cat: 'done', assignee: ann, origSec: 2 * H, remSec: 0 }) },
      { sprint: DP6, issue: issue('LP-11', { components: ['Data Analytics'], cat: 'todo', assignee: ann, origSec: 3 * H }) },
      { sprint: DP6, issue: issue('LP-12', { components: ['UX Analytics'], assignee: ann, origSec: 9 * H }) },        // not Data Platform's scope: not counted
      { sprint: AB6, issue: issue('SS-1', { cat: 'inprogress', assignee: ann, origSec: 2 * H, remSec: 1 * H }) },
      { sprint: DP6, issue: issue('LP-13', { components: ['Data Pipeline'], assignee: { accountId: 'z9', name: 'Zed', email: null }, origSec: H }) }, // not on this team
      { sprint: S6, issue: issue('LP-14', { components: ['UX Analytics'], assignee: ann, origSec: H }) },              // this team's own sprint: ignored
    ],
  });
  const a = cap.people.find((p) => p.name === 'Ann')!, b = cap.people.find((p) => p.name === 'Bo')!;
  assert.deepEqual(a.otherTeams.map((o) => [o.team, o.sprint, o.tickets, o.committed, o.done, o.remaining]), [
    ['Data Platform', 'Data_Platform_2026_Q4_Sprint6', 2, 5, 2, 3],   // most estimate first
    ['ABRD', 'ABRD_Q4_26Sprint6', 1, 2, 1, 1],
  ]);
  assert.deepEqual(a.otherTeams[0].byProject, [{ project: 'LP', done: 1, inprogress: 0, todo: 1, total: 2 }]);
  assert.deepEqual(b.otherTeams, []);
  assert.deepEqual([a.committed, cap.total.committed, cap.people.length], [4, 6, 2]); // this team's figures and totals unchanged, Zed not added
});

test('PLUG: DI_… sprints from board 304 (no table on the page), whole PLUG project', () => {
  const board = [
    { id: '8392', name: 'DI_Q4_26Sprint5', start: '2026-11-27T03:05:12.950Z', end: '2026-12-10T11:15:00.000Z' },
    { id: '8393', name: 'DI_Q4_26Sprint6', start: '2026-12-11T11:03:17.087Z', end: '2026-12-24T11:15:00.000Z' },
    { id: '8394', name: 'DI_Q4_26Sprint7', start: null, end: null }, // future, no dates yet: skipped
    { id: '1', name: 'Some other board sprint', start: '2026-12-11T00:00:00Z', end: '2026-12-24T00:00:00Z' },
  ];
  const plug = boardSprintRows('plug', board, 'main');
  assert.deepEqual(plug.map((r) => [r.name, r.id, r.start, r.end, r.team]), [
    ['DI_Q4_26Sprint5', '8392', '2026-11-27', '2026-12-10', 'plug'], ['DI_Q4_26Sprint6', '8393', '2026-12-11', '2026-12-24', 'plug'],
  ]);
  assert.deepEqual(boardSprintRows('plug', board), []); // PLUG has no second series
  const rows = thisQuarter(mergeSeries([...parseSprintMapping(PAGE), ...plug]), '2026-12-16');
  const p6 = resolveSprint(rows, 'Sprint 6', '2026-12-16', 'plug')!;
  assert.equal(p6.id, '8393');
  assert.equal(resolveSprint(rows, 'Sprint 6', '2026-12-16', 'soc')?.id, '8570'); // other teams unchanged
  assert.equal(scopedJql('sprintTask', 'PLUG', p6), 'project = PLUG AND sprint = 8393 AND issuetype != Bug AND issuetype in standardIssueTypes()');
  assert.equal(scopeOf({ project: 'PLUG', components: ['Log Forwarder'] }, 'plug'), 'PLUG');
  assert.equal(scopeOf({ project: 'SR', components: [] }, 'plug'), null);
});
