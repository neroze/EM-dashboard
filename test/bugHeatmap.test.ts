import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_MONTHS, cleanQuery, cleanRegistry, combineJql, compareVersions, DEFAULT_REGISTRY, heatmap, heatTable, jqlContext, NO_VERSION, projectJql, resolveField, severityRank, versionGroup,
  type BugIssue, type HeatQuery, type JiraField,
} from '../backend/domain/bugHeatmap.ts';

const FIELDS: JiraField[] = [{ id: 'customfield_10108', name: 'Zendesk Ticket Count', custom: true }, { id: 'priority', name: 'Priority', custom: false, clauseNames: ['priority'] }];
const { registry } = cleanRegistry(DEFAULT_REGISTRY);
const { ctx } = jqlContext(registry.projects, FIELDS);
const bug = (key: string, date: string, versions: string[] = [], components: string[] = [], extra: Partial<BugIssue> = {}): BugIssue =>
  ({ key, project: key.split('-')[0], summary: key, status: 'Open', cat: 'todo', priority: 'Major', severity: null, date, created: date, resolved: null, versions, components, ...extra });
const Q = (over: Partial<HeatQuery> = {}): HeatQuery => ({ projects: ['LP', 'COS', 'LPS'], year: 2026, quarter: 0, groupBy: 'project', granularity: 'family', level: 'portfolio', ...over });

const ISSUES = [
  bug('LP-1', '2026-10-02', ['7.11.0', '7.11.2.0'], ['Data Analytics']),     // two versions of one family
  bug('LP-2', '2026-11-20', ['7.10.0.5', '7.11.0'], ['Data Analytics', 'Collection']),
  bug('LP-3', '2026-02-01', [], [], { cat: 'done', status: 'Closed', priority: 'Minor' }),
  bug('LP-4', '2025-12-31', ['7.9.0.0']),                                      // last year
  bug('COS-1', '2026-10-05', ['7.11.0'], ['Search']),                          // same name as LP's version, other project
];

test('registry defaults: SOAR is LPS, LP groups by major.minor, Zendesk criterion, Snyk excluded', () => {
  assert.deepEqual(registry.projects.map((p) => [p.key, p.name]), [['LP', 'Logpoint'], ['LPSM', 'LPSM'], ['COS', 'COS'], ['COM', 'COM'], ['EDR', 'EDR'], ['LPS', 'SOAR']]);
  assert.equal(registry.projects[0].versionGrouping.strategy, 'major_minor');
  assert.equal(registry.projects[1].versionGrouping.strategy, 'exact');
  assert.equal(projectJql(registry.projects[0], FIELDS),
    'project = LP AND issuetype in ("Bug") AND cf[10108] > 0 AND (labels is EMPTY OR labels not in ("snyk_reported"))');
});

test('registry: problems are listed, never thrown', () => {
  const { errors, registry: r } = cleanRegistry({ projects: [{ key: 'lp' }, { key: 'LP' }, { key: 'bad key' }, { key: 'X', versionGrouping: { strategy: 'regex', pattern: '(' } }, { key: 'Y', customerReported: { field: 'f', operator: 'like', value: 1 } }] });
  assert.deepEqual(r.projects.map((p) => p.key), ['LP', 'X', 'Y']);
  assert.equal(errors.length, 4);
  assert.throws(() => projectJql({ ...r.projects[0], customerReported: [{ field: 'Nope', operator: '>', value: 0 }] }, FIELDS), /no field "Nope"/);
});

test('version families and ordering', () => {
  const mm = { strategy: 'major_minor' as const };
  assert.deepEqual(['7.11.0', '7.11.0.0', '7.11.0.1', '7.11.3.0', '7.9.0.0', 'Cloud'].map((v) => versionGroup(v, mm)), ['7.11', '7.11', '7.11', '7.11', '7.9', 'Cloud']);
  assert.equal(versionGroup('LPA v6.4.0', { strategy: 'regex', pattern: 'v(\\d+)\\.' }), '6');
  assert.deepEqual(['7.9', NO_VERSION, '7.11', '7.10.0.5', '6'].sort(compareVersions), ['7.11', '7.10.0.5', '7.9', '6', NO_VERSION]);
});

test('portfolio: distinct counts per quarter; a never-synced project is "–", not 0', () => {
  const v = heatmap(ISSUES, registry.projects, Q(), ctx, new Set(['LP', 'COS']), [2026]);
  assert.deepEqual(v.columns.map((c) => c.id), ['Q1', 'Q2', 'Q3', 'Q4']);
  assert.deepEqual(v.rows.map((r) => [r.id, r.cells.map((c) => c.value), r.total.value]), [
    ['LP', [1, 0, 0, 2], 3], ['COS', [0, 0, 0, 1], 1], ['LPS', [null, null, null, null], null]]);
  assert.deepEqual(v.totals.cells.map((c) => c.value), [1, 0, 0, 3]);
  assert.equal(v.rows[0].cells[3].jql,
    'project = LP AND issuetype in ("Bug") AND cf[10108] > 0 AND (labels is EMPTY OR labels not in ("snyk_reported")) AND created >= "2026-10-01" AND created < "2027-01-01" ORDER BY created DESC');
});

test('whole year by month: twelve month columns over the whole year; a month cell narrows to that month', () => {
  const v = heatmap(ISSUES, registry.projects, Q({ quarter: ALL_MONTHS }), ctx, new Set(['LP', 'COS']), [2026]);
  assert.deepEqual(v.columns.map((c) => c.label), ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
  assert.deepEqual(v.rows[0].cells.map((c) => c.value), [0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0]);
  assert.equal(v.rows[0].total.value, 3);
  assert.match(v.rows[0].cells[11].jql!, /created >= "2026-12-01" AND created < "2027-01-01"/);
  const oct = heatmap(ISSUES, registry.projects, Q({ quarter: ALL_MONTHS, level: 'issues', scope: { col: '2026-10' } }), ctx, new Set(['LP', 'COS']), [2026]);
  assert.deepEqual(oct.issues.map((i) => i.key).sort(), ['COS-1', 'LP-1']);
  assert.equal(cleanQuery({ quarter: ALL_MONTHS }, 2026).quarter, ALL_MONTHS);
});

test('status: per month of the year and per synced project, split by status category, with JQL', () => {
  const v = heatmap(ISSUES, registry.projects, Q(), ctx, new Set(['LP', 'COS']), [2026]);
  const st = v.status!;
  assert.equal(st.months.length, 12);
  assert.deepEqual(st.months.map((m) => m.total), [0, 1, 0, 0, 0, 0, 0, 0, 0, 2, 1, 0]);
  assert.deepEqual([st.months[1].done, st.months[9].todo], [1, 2]);
  assert.deepEqual(st.projects.map((p) => [p.project, p.total, p.todo, p.inprogress, p.done]), [['LP', 3, 2, 0, 1], ['COS', 1, 1, 0, 0]]);
  assert.deepEqual([st.all.total, st.all.todo, st.all.done], [4, 3, 1]);
  assert.match(st.projects[0].jql.done!, /^project = LP AND .* AND statusCategory = Done ORDER BY/);
  // one quarter picked: its three months
  assert.deepEqual(heatmap(ISSUES, registry.projects, Q({ quarter: 4 }), ctx, new Set(['LP', 'COS']), [2026]).status!.months.map((m) => m.label), ['Oct', 'Nov', 'Dec']);
  // only the portfolio carries it
  assert.equal(heatmap(ISSUES, registry.projects, Q({ level: 'issues' }), ctx, new Set(['LP']), [2026]).status, undefined);
});

test('project level: version families count each issue once, rows newest first, JQL lists the exact versions', () => {
  const v = heatmap(ISSUES, registry.projects, Q({ level: 'project', scope: { project: 'LP' } }), ctx, new Set(['LP']), [2026]);
  assert.deepEqual(v.rows.map((r) => [r.label, r.total.value]), [['7.11', 2], ['7.10', 1], [NO_VERSION, 1]]);
  assert.match(v.rows[0].cells[3].jql!, /affectedVersion in \("7\.11\.0", "7\.11\.2\.0"\)/);
  assert.match(v.rows[2].total.jql!, /affectedVersion is EMPTY/);
  // distinct: LP-2 sits in two families but the total counts it once
  assert.equal(v.totals.total.value, 3);
  const exact = heatmap(ISSUES, registry.projects, Q({ level: 'project', granularity: 'exact', scope: { project: 'LP' } }), ctx, new Set(['LP']), [2026]);
  assert.deepEqual(exact.rows.map((r) => r.label), ['7.11.2.0', '7.11.0', '7.10.0.5', NO_VERSION]);
});

test('component level (version + quarter scope): Bugs and Open, then the issue list', () => {
  const v = heatmap(ISSUES, registry.projects, Q({ level: 'component', scope: { project: 'LP', version: '7.11', col: 'Q4' } }), ctx, new Set(['LP']), [2026]);
  assert.deepEqual(v.columns.map((c) => c.label), ['Bugs', 'Open']);
  assert.deepEqual(v.rows.map((r) => [r.label, r.cells[0].value, r.cells[1].value]), [['Data Analytics', 2, 2], ['Collection', 1, 1]]);
  assert.match(v.rows[0].cells[1].jql!, /affectedVersion in \("7\.11\.0", "7\.11\.2\.0"\) AND component in \("Data Analytics"\) AND statusCategory != Done/);
  const list = heatmap(ISSUES, registry.projects, Q({ level: 'issues', scope: { project: 'LP', version: '7.11', component: 'Collection', col: 'Q4' } }), ctx, new Set(['LP']), [2026]);
  assert.deepEqual(list.issues.map((i) => i.key), ['LP-2']);
});

test('component portfolio is namespaced per project; filters narrow counts and JQL', () => {
  const v = heatmap(ISSUES, registry.projects, Q({ groupBy: 'component', priority: ['Major'] }), ctx, new Set(['LP', 'COS']), [2026]);
  assert.deepEqual(v.rows.map((r) => [r.project, r.label, r.total.value]), [['LP', 'Data Analytics', 2], ['LP', 'Collection', 1], ['COS', 'Search', 1]]);
  assert.match(v.jql!, /priority in \("Major"\)/);
  assert.deepEqual(v.facets.priority, [{ value: 'Major', n: 3 }, { value: 'Minor', n: 1 }]);
});

test('combineJql shares a clause only between projects with the same criteria', () => {
  assert.equal(combineJql([{ project: 'LP', rest: 'a' }, { project: 'COS', rest: 'a' }]), 'project in (LP, COS) AND a');
  assert.equal(combineJql([{ project: 'LP', rest: 'a' }, { project: 'EDR', rest: 'b' }]), '(project = LP AND a) OR (project = EDR AND b)');
});

test('export table and query cleaning', () => {
  const t = heatTable(heatmap(ISSUES, registry.projects, Q(), ctx, new Set(['LP', 'COS']), [2026]));
  assert.deepEqual(t.headers, ['Project', 'Q1', 'Q2', 'Q3', 'Q4', 'Total']);
  assert.deepEqual(t.rows.at(-2), ['SOAR', '', '', '', '', '']);
  const c = cleanQuery({ year: 'x', level: 'drop table', groupBy: 'version', scope: { open: 'yes' } }, 2026);
  assert.equal(c.year, 2026); assert.equal(c.level, 'portfolio'); assert.equal(c.groupBy, 'version'); assert.equal(c.scope?.open, undefined);
});

test('components: each component carries its bugs per severity, most severe first', () => {
  const sev = [
    bug('LP-901', '2026-02-03', ['7.11.0'], ['Collection'], { severity: 'Minor' }),
    bug('LP-902', '2026-02-10', ['7.11.0'], ['Collection'], { severity: 'Critical', cat: 'done' }),
    bug('LP-903', '2026-08-10', ['7.11.0'], ['Collection'], { severity: 'Critical' }),
    bug('LP-904', '2026-08-11', ['7.11.0'], ['Collection']),
    bug('LP-905', '2026-08-12', ['7.11.0'], ['Search']),
  ];
  const v = heatmap(sev, registry.projects, Q({ level: 'component', scope: { project: 'LP' } }), ctx, new Set(['LP']), [2026]);
  const col = v.rows.find((r) => r.label === 'Collection')!;
  assert.deepEqual(col.severities!.map((s) => [s.severity, s.n, s.open]), [['Critical', 2, 1], ['Minor', 1, 1], ['No severity', 1, 1]]);
  // …and per quarter: Critical had one in Q1, one in Q3
  assert.deepEqual(col.severities![0].cols.map((c) => [c.label, c.n]), [['Q1', 1], ['Q2', 0], ['Q3', 1], ['Q4', 0]]);
  // one quarter picked: split by its months
  const q1 = heatmap(sev, registry.projects, Q({ level: 'component', quarter: 1, scope: { project: 'LP' } }), ctx, new Set(['LP']), [2026]);
  assert.deepEqual(q1.rows.find((r) => r.label === 'Collection')!.severities!.find((s) => s.severity === 'Critical')!.cols.map((c) => c.n), [0, 1, 0]);
  // no bug in it has a severity: no breakdown
  assert.equal(v.rows.find((r) => r.label === 'Search')!.severities, undefined);
  assert.equal(severityRank('S1 - Critical') < severityRank('Major'), true);
});

test('earliest affected version: a bug on 7.9.x, 7.10.x and 7.11.x counts once, under 7.9', () => {
  const issues = [
    bug('LP-1', '2026-10-02', ['7.9.1', '7.10.0', '7.11.2.0'], ['Search']),
    bug('LP-2', '2026-10-03', ['7.11.0'], ['Search']),
    bug('LP-3', '2026-10-04', ['7.10.0.5', '7.11.0']),
    bug('LP-4', '2026-10-05', []),
  ];
  const all = heatmap(issues, registry.projects, Q({ level: 'project', scope: { project: 'LP' } }), ctx, new Set(['LP']), [2026]);
  assert.deepEqual(all.rows.map((r) => [r.label, r.total.value]), [['7.11', 3], ['7.10', 2], ['7.9', 1], [NO_VERSION, 1]]);
  const first = heatmap(issues, registry.projects, Q({ level: 'project', earliest: true, scope: { project: 'LP' } }), ctx, new Set(['LP']), [2026]);
  assert.deepEqual(first.rows.map((r) => [r.label, r.total.value]), [['7.11', 1], ['7.10', 1], ['7.9', 1], [NO_VERSION, 1]]);
  assert.equal(first.rows.reduce((n, r) => n + (r.total.value ?? 0), 0), first.totals.total.value); // rows add up
  assert.match(first.title, /earliest affected version/);
  // Jira: in the row's versions, not in any older one
  assert.match(first.rows[1].total.jql!, /affectedVersion in \("7\.10\.0\.5"\) AND affectedVersion not in \("7\.9\.1"\)/);
  assert.doesNotMatch(first.rows[2].total.jql!, /not in \("7/);
  // scoping the bug list to an earliest version keeps only the bugs introduced there
  const list = heatmap(issues, registry.projects, Q({ level: 'issues', earliest: true, scope: { project: 'LP', version: '7.11' } }), ctx, new Set(['LP']), [2026]);
  assert.deepEqual(list.issues.map((i) => i.key), ['LP-2']);
  assert.equal(cleanQuery({ earliest: true }, 2026).earliest, true);
  assert.equal(cleanQuery({ earliest: 'yes' }, 2026).earliest, undefined);
});

// ── bug types: customer reported, internal, security ──
const KFIELDS: JiraField[] = [...FIELDS, { id: 'security', name: 'Security Level', custom: false, clauseNames: ['level'] }, { id: 'customfield_10500', name: 'Security', custom: true }];

test('bug types: internal = no Zendesk ticket (or never filled in); security = Security Yes, not Snyk; snyk = Security Yes + snyk_reported', () => {
  const lp = registry.projects[0];
  assert.equal(projectJql(lp, KFIELDS, ['internal']),
    'project = LP AND issuetype in ("Bug") AND (cf[10108] IS EMPTY OR cf[10108] <= 0) AND (labels is EMPTY OR labels not in ("snyk_reported"))');
  assert.equal(projectJql(lp, KFIELDS, ['security']), 'project = LP AND issuetype in ("Bug") AND cf[10500] = "Yes" AND (labels is EMPTY OR labels not in ("snyk_reported"))');
  assert.equal(projectJql(lp, KFIELDS, ['snyk']), 'project = LP AND issuetype in ("Bug") AND cf[10500] = "Yes" AND labels in ("snyk_reported")');
  // several types: any of them
  assert.equal(projectJql(lp, KFIELDS, ['customer', 'snyk']),
    'project = LP AND issuetype in ("Bug") AND ((cf[10108] > 0 AND (labels is EMPTY OR labels not in ("snyk_reported"))) OR (cf[10500] = "Yes" AND labels in ("snyk_reported")))');
  // no excluded labels configured: no bug is a Snyk one
  assert.match(projectJql({ ...lp, exclude: { ...lp.exclude, labels: [] } }, KFIELDS, ['snyk']), /labels is EMPTY AND labels is not EMPTY$/);
});

test('resolveField: a field name wins over a built-in id ("Security" is not Security Level)', () => {
  assert.equal(resolveField('Security', KFIELDS)!.ref, 'cf[10500]');
  assert.equal(resolveField('security level', KFIELDS)!.id, 'security');
});

test('heatmap: counts only the picked bug types, a bug of two types once', () => {
  const issues = [
    bug('LP-10', '2026-10-02', [], [], { kinds: ['customer'] }),
    bug('LP-11', '2026-10-03', [], [], { kinds: ['internal'] }),
    bug('LP-12', '2026-10-04', [], [], { kinds: ['customer', 'security'] }),
    bug('LP-13', '2026-10-05'), // synced before types: customer
    bug('LP-14', '2026-10-06', [], [], { kinds: ['snyk'] }),
  ];
  const n = (kinds: HeatQuery['kinds']) => heatmap(issues, registry.projects, Q({ projects: ['LP'], kinds }), jqlContext(registry.projects, KFIELDS, kinds).ctx, new Set(['LP']), [2026]).rows[0].total.value;
  assert.equal(n(undefined), 3);
  assert.equal(n(['internal']), 1);
  assert.equal(n(['security']), 1);
  assert.equal(n(['customer', 'security']), 3);
  assert.equal(n(['customer', 'internal', 'security']), 4);
  assert.equal(n(['snyk']), 1);
  assert.equal(n(['security', 'snyk']), 2);
  assert.deepEqual(cleanQuery({ kinds: ['security', 'bogus', 'security'] }, 2026).kinds, ['security']);
  assert.deepEqual(cleanQuery({}, 2026).kinds, ['customer']);
});

test('summary: the selection at a glance; type counts cover every type, not just the picked ones', () => {
  const issues = [
    bug('LP-20', '2026-10-02', [], [], { kinds: ['customer'] }),
    bug('LP-21', '2026-10-03', [], [], { kinds: ['internal'], cat: 'done', status: 'Closed' }),
    bug('LP-22', '2026-10-04', [], [], { kinds: ['customer', 'security'], cat: 'inprogress', status: 'In Progress' }),
    bug('LP-23', '2025-10-04', [], [], { kinds: ['internal'] }), // another year
  ];
  const v = heatmap(issues, registry.projects, Q({ projects: ['LP'], kinds: ['customer'], level: 'issues', scope: { open: true } }), ctx, new Set(['LP']), [2026]);
  const { jql, ...counts } = v.summary;
  assert.deepEqual(counts, { total: 2, open: 2, inprogress: 1, done: 0, kinds: { customer: 2, internal: 1, security: 1, snyk: 0 } });
  // each count's Jira link ignores the open toggle (like the counts) and adds its status
  assert.doesNotMatch(jql!.total!, /statusCategory/);
  assert.match(jql!.done!, /AND statusCategory = Done ORDER BY/);
  assert.match(jql!.open!, /AND statusCategory != Done ORDER BY/);
  assert.equal(v.issues.length, 2); // the open toggle narrows the list, not the summary
});
