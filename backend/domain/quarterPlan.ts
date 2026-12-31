// Quarterly capacity planning: does the work estimated for a quarter fit the
// team's real capacity — per project and per person. Pure.
//
// A quarter = its sprints in the sprint calendar ("Q4 2026 Sprint 1" …), so
// a sprint that runs into January still belongs to Q4. A quarter with no
// sprints in the calendar gets planned 2-week sprints (marked as such).
//
// Per person (public holidays are ignored, as is the long-leave holdback):
//   total      = sprints × working days per sprint
//   leave      = approved + pending leave days in the quarter's sprints
//                (weekdays only, half days count, work from home never)
//   actual     = (total − leave) × focus factor
//   project    = actual × allocation %
//   per sprint = (sprint days − leave in it) × focus factor
// Allocation % always applies AFTER leave and focus.
//
// Estimates: the epic's own Jira original estimate (6-hour days) wins; a
// manual high-level estimate is used only while Jira has none; no estimate
// at all = Unestimated, never counted as 0. A Jira estimate of 0 is "none".
// Before its epics exist, a project can carry a high-level estimate of its
// own: used while none of its linked epics has an estimate, then replaced by
// the epics' sum (kept, so it returns if those epics are unlinked).
//
// Nothing here knows a leave TYPE — only days, and whether they're pending.
import { eachDay, isWeekend } from './dates.ts';

export type Risk = 'green' | 'amber' | 'red';
export type EstimateSource = 'jira' | 'manual';

export interface PlanSettings {
  daysPerSprint: number;
  /** 0–1: share of a working day spent on project work */
  focus: number;
  /** load below this = green */
  greenBelow: number;
  /** load above this = red (amber in between) */
  redAbove: number;
  /** a project losing more than this share of a sprint's capacity to leave is flagged */
  dipPct: number;
  /** a flat per-person ceiling for a quarter: capacity before leave, at most this (days; "capped capacity") */
  capDays: number;
}
export const PLAN_DEFAULTS: PlanSettings = { daysPerSprint: 10, focus: 0.8, greenBelow: 0.85, redAbove: 1.0, dipPct: 0.25, capDays: 44 };

export function cleanPlanSettings(v: unknown): PlanSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof PlanSettings, unknown>>;
  const num = (x: unknown, lo: number, hi: number, d: number) => {
    const n = Number(x);
    return x !== null && x !== '' && Number.isFinite(n) && n >= lo && n <= hi ? n : d;
  };
  const greenBelow = num(o.greenBelow, 0.05, 5, PLAN_DEFAULTS.greenBelow);
  const redAbove = num(o.redAbove, 0.05, 5, PLAN_DEFAULTS.redAbove);
  return {
    daysPerSprint: Math.round(num(o.daysPerSprint, 1, 30, PLAN_DEFAULTS.daysPerSprint) * 2) / 2,
    focus: num(o.focus, 0.05, 1, PLAN_DEFAULTS.focus),
    greenBelow: Math.min(greenBelow, redAbove),
    redAbove: Math.max(greenBelow, redAbove),
    dipPct: num(o.dipPct, 0.01, 1, PLAN_DEFAULTS.dipPct),
    capDays: Math.round(num(o.capDays, 1, 1000, PLAN_DEFAULTS.capDays) * 2) / 2,
  };
}

export interface PlanSprint { name: string; startDate: string; endDate: string; /** generated, not in the sprint calendar */ planned?: boolean }
export interface PlanMember { personId: string; name: string; pct: number }
export interface PlanProject {
  id: string; quarter: string; name: string; epics: string[]; members: PlanMember[];
  /** the project's own high-level estimate in days, for before its epics are known */
  estimateDays?: number | null;
}
/** where a project's estimate comes from: its epics, or its own high-level figure */
export type ProjectEstimateSource = 'epics' | 'project';
export interface PlanEpic {
  key: string; summary: string; status: string; done: boolean;
  /** the epic's own Jira original estimate in days; null = none (or never fetched) */
  jiraDays: number | null;
  manualDays: number | null;
  fetchedAt: string | null;
  error?: string | null;
}
export interface PlanLeaveDay { personId: string; day: string; fraction: number; pending: boolean }
export interface PlanPerson { id: string; name: string; team: string }
export interface EstimateChange {
  /** 'project': a project's high-level estimate replaced by its epics' (or back); epicKey is '' */
  kind?: 'epic' | 'project';
  id: string; at: string; epicKey: string; projectId: string; projectName: string; quarter: string;
  from: number | null; fromSource: EstimateSource | null; to: number | null; toSource: EstimateSource | null;
  diff: number | null; diffPct: number | null;
  riskBefore: Risk | null; riskAfter: Risk | null; statusChanged: boolean;
  seen?: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const EPS = 1e-9;

// ---- quarters ------------------------------------------------------------------

/** "2026-Q4" ↔ "Q4 2026" */
export const quarterLabel = (q: string) => { const m = /^(\d{4})-Q([1-4])$/.exec(q); return m ? `Q${m[2]} ${m[1]}` : q; };
export const isQuarter = (q: unknown): q is string => typeof q === 'string' && /^\d{4}-Q[1-4]$/.test(q);
export const quarterOf = (day: string) => `${day.slice(0, 4)}-Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`;
/** the quarter a calendar sprint is named for ("Q4 2026 Sprint 3" → "2026-Q4"), else null */
export function sprintQuarterOf(name: string): string | null {
  const m = /^\s*Q([1-4])[\s_-]*(20\d\d)\b/i.exec(name);
  return m ? `${m[2]}-Q${m[1]}` : null;
}
export function shiftQuarter(q: string, n: number): string {
  const y = Number(q.slice(0, 4)), i = Number(q.slice(6)) - 1 + n;
  return `${y + Math.floor(i / 4)}-Q${((i % 4) + 4) % 4 + 1}`;
}
const quarterBounds = (q: string) => {
  const y = q.slice(0, 4), i = Number(q.slice(6));
  const m1 = String((i - 1) * 3 + 1).padStart(2, '0'), m3 = (i - 1) * 3 + 3;
  const last = new Date(Date.UTC(Number(y), m3, 0)).getUTCDate();
  return { from: `${y}-${m1}-01`, to: `${y}-${String(m3).padStart(2, '0')}-${last}` };
};
const plusDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

/**
 * The quarter's sprints: the calendar sprints named for it. None named → the
 * calendar sprints starting inside the calendar quarter. None at all → 2-week
 * sprints from the day after the previous calendar sprint (or the quarter's
 * first day) while they start inside the quarter, marked `planned`.
 */
export function quarterSprints(q: string, cal: PlanSprint[]): PlanSprint[] {
  const sorted = [...cal].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const named = sorted.filter((s) => sprintQuarterOf(s.name) === q);
  if (named.length) return named.map(({ name, startDate, endDate }) => ({ name, startDate, endDate }));
  const { from, to } = quarterBounds(q);
  const inside = sorted.filter((s) => !sprintQuarterOf(s.name) && s.startDate >= from && s.startDate <= to);
  if (inside.length) return inside.map(({ name, startDate, endDate }) => ({ name, startDate, endDate }));
  const before = sorted.filter((s) => s.endDate < from || (s.startDate < from && s.endDate <= to)).pop();
  let start = before && before.endDate >= plusDays(from, -14) ? plusDays(before.endDate, 1) : from;
  const out: PlanSprint[] = [];
  for (let i = 1; start <= to && i <= 8; i++, start = plusDays(start, 14)) {
    out.push({ name: `${quarterLabel(q)} Sprint ${i}`, startDate: start, endDate: plusDays(start, 13), planned: true });
  }
  return out;
}

// ---- estimates -------------------------------------------------------------------

export interface EffectiveEstimate { days: number | null; source: EstimateSource | null }
export function effectiveEstimate(e: Pick<PlanEpic, 'jiraDays' | 'manualDays'> | undefined): EffectiveEstimate {
  if (e && e.jiraDays != null && e.jiraDays > EPS) return { days: r2(e.jiraDays), source: 'jira' };
  if (e && e.manualDays != null && e.manualDays > EPS) return { days: r2(e.manualDays), source: 'manual' };
  return { days: null, source: null };
}

export function riskOf(load: number | null, s: PlanSettings): Risk {
  if (load === null) return 'red'; // work, but no capacity at all
  if (load < s.greenBelow - EPS) return 'green';
  if (load <= s.redAbove + EPS) return 'amber';
  return 'red';
}
/** estimate ÷ capacity; nothing to do = 0; work but no capacity = null */
export const loadOf = (estimate: number, capacity: number): number | null =>
  estimate <= EPS ? 0 : capacity <= EPS ? null : Math.round((estimate / capacity) * 10000) / 10000;

// ---- capacity --------------------------------------------------------------------

export interface PersonSprint {
  leave: number; pending: number; capacity: number;
  leaveDates: { day: string; out: number; pending: boolean }[];
  byProject: { projectId: string; days: number }[];
}
export interface PersonCapacity {
  total: number; leave: number; pending: number; actual: number;
  sprints: Omit<PersonSprint, 'byProject'>[];
}

/** one person's quarter: leave per sprint (weekdays only, ≤ 1 a day, ≤ sprint days a sprint) */
export function personCapacity(personId: string, sprints: PlanSprint[], leave: PlanLeaveDay[], s: PlanSettings): PersonCapacity {
  const mine = new Map<string, { out: number; pending: number }>();
  for (const d of leave) {
    if (d.personId !== personId || isWeekend(d.day)) continue;
    const x = mine.get(d.day) ?? { out: 0, pending: 0 };
    x.out += d.fraction; if (d.pending) x.pending += d.fraction;
    mine.set(d.day, x);
  }
  const rows = sprints.map((sp) => {
    let out = 0, pending = 0;
    const leaveDates: PersonSprint['leaveDates'] = [];
    for (const day of eachDay(sp.startDate, sp.endDate)) {
      const x = mine.get(day);
      if (!x || x.out <= EPS) continue;
      const o = Math.min(1, x.out), p = Math.min(o, x.pending);
      out += o; pending += p;
      leaveDates.push({ day, out: r2(o), pending: p > EPS });
    }
    const leaveDays = r2(Math.min(s.daysPerSprint, out));
    return { leave: leaveDays, pending: r2(Math.min(leaveDays, pending)), capacity: r2((s.daysPerSprint - leaveDays) * s.focus), leaveDates };
  });
  const total = r2(sprints.length * s.daysPerSprint);
  const leaveTotal = r2(rows.reduce((a, x) => a + x.leave, 0));
  return {
    total, leave: leaveTotal, pending: r2(rows.reduce((a, x) => a + x.pending, 0)),
    actual: r2((total - leaveTotal) * s.focus),
    sprints: rows,
  };
}

// ---- the quarter -----------------------------------------------------------------

export interface FitEpic extends PlanEpic { days: number | null; source: EstimateSource | null; unestimated: boolean }
export interface FitMember { personId: string; name: string; pct: number; capacity: number; perSprint: number[] }
export interface FitSprint { name: string; capacity: number; baseline: number; lossPct: number; dip: boolean }
export interface ProjectFit {
  id: string; name: string;
  epics: FitEpic[]; epicCount: number; unestimated: number;
  /** what's used: the epics' sum once one has an estimate, else the high-level figure */
  estimate: number; estimateSource: ProjectEstimateSource | null;
  /** the epics' part (0 while the high-level figure is used) */
  jiraEstimate: number; manualEstimate: number;
  /** the project's own figure, whether in use or replaced */
  highLevel: number | null; highLevelInUse: boolean;
  /** sum of the epics' estimates, in use or not */
  epicEstimate: number;
  capacity: number; gap: number; load: number | null; risk: Risk;
  members: FitMember[]; sprints: FitSprint[];
}
export interface PersonFit extends PersonCapacity {
  id: string; name: string; team: string; known: boolean;
  projects: number; allocPct: number;
  byProject: { projectId: string; name: string; pct: number; days: number }[];
  allocated: number; unallocated: number; overAllocated: boolean;
  /** capacity WITHOUT leave (total × focus), at most the per-person cap; and what's left of it after allocations */
  capped: number; unallocatedCapped: number;
  sprints: PersonSprint[];
}
export type FlagKind = 'over-capacity' | 'unstaffed' | 'at-risk' | 'unestimated' | 'over-allocated' | 'sprint-dip' | 'estimate-change';
export interface Flag { kind: FlagKind; text: string; projectId?: string; personId?: string; epicKey?: string; sprint?: string; changeId?: string }
export interface QuarterView {
  quarter: string; label: string; settings: PlanSettings;
  sprints: PlanSprint[];
  team: {
    members: number; total: number; leave: number; pending: number; actual: number;
    estimate: number; jiraEstimate: number; manualEstimate: number; highLevelEstimate: number; unestimated: number;
    /** projects with neither an estimated epic nor a high-level estimate */
    unestimatedProjects: number;
    /** estimate ÷ everyone's actual capacity */
    load: number | null; risk: Risk;
    /** all projects together: Σ project capacity, capacity − estimate, estimate ÷ project capacity */
    projects: number; projectCapacity: number; gap: number; projectLoad: number | null; projectRisk: Risk;
  };
  projects: ProjectFit[];
  people: PersonFit[];
  flags: Flag[];
  changes: EstimateChange[];
}

export function quarterView(input: {
  quarter: string; settings: PlanSettings; calendar: PlanSprint[];
  projects: PlanProject[]; epics: Record<string, PlanEpic>;
  people: PlanPerson[]; leave: PlanLeaveDay[]; changes?: EstimateChange[];
}): QuarterView {
  const { quarter: q, settings: s } = input;
  const sprints = quarterSprints(q, input.calendar);
  const projects = input.projects.filter((p) => p.quarter === q);
  const known = new Map(input.people.map((p) => [p.id, p]));

  // everyone on at least one of the quarter's projects
  const memberIds = [...new Set(projects.flatMap((p) => p.members.map((m) => m.personId)))];
  const caps = new Map(memberIds.map((id) => [id, personCapacity(id, sprints, input.leave, s)]));

  const fits: ProjectFit[] = projects.map((p) => {
    const epics: FitEpic[] = p.epics.map((k) => {
      const e = input.epics[k] ?? { key: k, summary: '', status: '', done: false, jiraDays: null, manualDays: null, fetchedAt: null };
      const est = effectiveEstimate(e);
      return { ...e, key: k, days: est.days, source: est.source, unestimated: est.days === null };
    });
    const sum = (src?: EstimateSource) => r2(epics.reduce((a, e) => a + (e.days !== null && (!src || e.source === src) ? e.days : 0), 0));
    const members: FitMember[] = p.members.map((m) => {
      const c = caps.get(m.personId)!;
      return {
        personId: m.personId, name: known.get(m.personId)?.name ?? m.name, pct: m.pct,
        capacity: r2(c.actual * m.pct / 100),
        perSprint: c.sprints.map((x) => r2(x.capacity * m.pct / 100)),
      };
    });
    const capacity = r2(members.reduce((a, m) => a + m.capacity, 0));
    const epicEstimate = sum();
    const anyEpicEstimate = epics.some((e) => e.days !== null);
    const highLevel = p.estimateDays != null && p.estimateDays > EPS ? r2(p.estimateDays) : null;
    const highLevelInUse = !anyEpicEstimate && highLevel !== null;
    const estimate = highLevelInUse ? highLevel! : epicEstimate;
    const estimateSource: ProjectEstimateSource | null = anyEpicEstimate ? 'epics' : highLevelInUse ? 'project' : null;
    const load = loadOf(estimate, capacity);
    const pctSum = p.members.reduce((a, m) => a + m.pct, 0) / 100;
    const baseline = r2(s.daysPerSprint * s.focus * pctSum);
    const fitSprints: FitSprint[] = sprints.map((sp, i) => {
      const cap = r2(members.reduce((a, m) => a + m.perSprint[i], 0));
      const lossPct = baseline > EPS ? r2((1 - cap / baseline) * 1000) / 1000 : 0;
      return { name: sp.name, capacity: cap, baseline, lossPct, dip: lossPct > s.dipPct + EPS };
    });
    return {
      id: p.id, name: p.name, epics, epicCount: epics.length, unestimated: epics.filter((e) => e.unestimated).length,
      estimate, estimateSource, jiraEstimate: highLevelInUse ? 0 : sum('jira'), manualEstimate: highLevelInUse ? 0 : sum('manual'),
      highLevel, highLevelInUse, epicEstimate,
      capacity, gap: r2(capacity - estimate), load, risk: riskOf(load, s),
      members, sprints: fitSprints,
    };
  });

  const people: PersonFit[] = memberIds.map((id) => {
    const c = caps.get(id)!;
    const on = projects.flatMap((p) => p.members.filter((m) => m.personId === id).map((m) => ({ p, m })));
    const byProject = on.map(({ p, m }) => ({ projectId: p.id, name: p.name, pct: m.pct, days: r2(c.actual * m.pct / 100) }));
    const allocPct = r2(on.reduce((a, x) => a + x.m.pct, 0));
    const allocated = r2(byProject.reduce((a, x) => a + x.days, 0));
    const who = known.get(id);
    // leave is deliberately not taken out here: the cap is a flat planning ceiling
    const capped = r2(Math.min(c.total * s.focus, s.capDays));
    return {
      ...c, id, name: who?.name ?? on[0]?.m.name ?? id, team: who?.team ?? '', known: !!who,
      projects: on.length, allocPct, byProject, allocated, unallocated: r2(c.actual - allocated), overAllocated: allocPct > 100 + EPS,
      capped, unallocatedCapped: r2(capped - allocated),
      sprints: c.sprints.map((x) => ({ ...x, byProject: on.map(({ p, m }) => ({ projectId: p.id, days: r2(x.capacity * m.pct / 100) })) })),
    };
  }).sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name));

  const total = r2(people.reduce((a, p) => a + p.total, 0));
  const leaveSum = r2(people.reduce((a, p) => a + p.leave, 0));
  const actual = r2(people.reduce((a, p) => a + p.actual, 0));
  const estimate = r2(fits.reduce((a, p) => a + p.estimate, 0));
  const teamLoad = loadOf(estimate, actual);
  const projectCapacity = r2(fits.reduce((a, p) => a + p.capacity, 0));
  const projectLoad = loadOf(estimate, projectCapacity);

  // a ratio that rounds to 100% but isn't exactly 100% keeps a decimal, so it never reads as 100% beside "Under capacity"
  const pct = (x: number | null) => {
    if (x === null) return 'no capacity';
    const v = x * 100;
    return Math.round(v) === 100 && Math.abs(v - 100) > 0.001 ? `${(Math.trunc(v * 10) / 10 === 100 ? v.toFixed(2) : (Math.trunc(v * 10) / 10).toFixed(1))}%` : `${Math.round(v)}%`;
  };
  const flags: Flag[] = [];
  for (const p of fits) {
    if (p.load === null) flags.push({ kind: 'unstaffed', projectId: p.id, text: p.members.length
      ? `${p.name}: ${p.estimate} d of work, but its ${p.members.length === 1 ? 'member has' : `${p.members.length} members have`} no capacity this quarter`
      : `${p.name}: ${p.estimate} d of work and no one assigned — add members` });
    // read from the capacity side: how much of the estimate the planned capacity covers (1 ÷ load)
    else if (p.risk === 'red' && p.estimate > EPS) flags.push({ kind: 'over-capacity', projectId: p.id, text: `${p.name}: capacity covers ${pct(1 / p.load!)} of the estimate — ${Math.abs(p.gap)} d still to schedule` });
    else if (p.risk === 'amber') flags.push({ kind: 'at-risk', projectId: p.id, text: `${p.name}: capacity covers ${pct(1 / p.load!)} of the estimate — ${p.gap} d to spare` });
    if (p.estimateSource === null) flags.push({ kind: 'unestimated', projectId: p.id, text: `${p.name} has no estimate: link an estimated epic or enter a high-level estimate` });
    for (const e of p.epics) if (e.unestimated) flags.push({ kind: 'unestimated', projectId: p.id, epicKey: e.key, text: `${e.key}${e.summary ? ' ' + e.summary : ''} (${p.name}) has no Jira or manual estimate` });
    for (const sp of p.sprints) if (sp.dip) flags.push({ kind: 'sprint-dip', projectId: p.id, sprint: sp.name, text: `${p.name} loses ${Math.round(sp.lossPct * 100)}% of its capacity in ${sp.name} to leave` });
  }
  for (const x of people) if (x.overAllocated) flags.push({ kind: 'over-allocated', personId: x.id, text: `${x.name} is allocated ${x.allocPct}% across ${x.projects} projects` });
  const changes = (input.changes ?? []).filter((c) => c.quarter === q).sort((a, b) => b.at.localeCompare(a.at));
  for (const c of changes) if (c.statusChanged && !c.seen) {
    flags.push({ kind: 'estimate-change', projectId: c.projectId, epicKey: c.epicKey, changeId: c.id,
      text: c.kind === 'project'
        ? `${c.projectName}: ${c.toSource === null ? 'high-level estimate back in use' : 'epic estimates replaced the high-level estimate'} (${c.from ?? '—'} → ${c.to ?? '—'} d) — went ${c.riskBefore} → ${c.riskAfter}`
        : `${c.epicKey}: Jira estimate ${c.to ?? 'removed'}${c.to != null ? ' d' : ''} replaced ${c.fromSource ?? 'no'} estimate ${c.from ?? ''}${c.from != null ? ' d' : ''} — ${c.projectName} went ${c.riskBefore} → ${c.riskAfter}` });
  }

  return {
    quarter: q, label: quarterLabel(q), settings: s, sprints,
    team: {
      members: people.length, total, leave: leaveSum, pending: r2(people.reduce((a, p) => a + p.pending, 0)), actual,
      estimate, jiraEstimate: r2(fits.reduce((a, p) => a + p.jiraEstimate, 0)), manualEstimate: r2(fits.reduce((a, p) => a + p.manualEstimate, 0)),
      highLevelEstimate: r2(fits.reduce((a, p) => a + (p.highLevelInUse ? p.estimate : 0), 0)),
      unestimated: fits.reduce((a, p) => a + p.unestimated, 0),
      unestimatedProjects: fits.filter((p) => p.estimateSource === null).length,
      load: teamLoad, risk: riskOf(teamLoad, s),
      projects: fits.length, projectCapacity, gap: r2(projectCapacity - estimate), projectLoad, projectRisk: riskOf(projectLoad, s),
    },
    projects: fits, people, flags, changes,
  };
}

/**
 * Jira's fresh estimates for some epics → the change log entries, and the
 * epics as they are after the update (a Jira estimate replaces — and clears —
 * a manual one). `risks` gives each project's risk for a given epic table, so
 * the entry can say whether the change moved the project's fit status.
 */
export function applyJiraEstimates(
  epics: Record<string, PlanEpic>,
  fresh: Record<string, { summary: string; status: string; done: boolean; jiraDays: number | null }>,
  projectOf: (key: string) => PlanProject | null,
  risks: (epics: Record<string, PlanEpic>) => Map<string, Risk>,
  at: string,
): { epics: Record<string, PlanEpic>; changes: EstimateChange[] } {
  const next: Record<string, PlanEpic> = { ...epics };
  const changed: { key: string; before: EffectiveEstimate }[] = [];
  for (const [key, f] of Object.entries(fresh)) {
    const cur = epics[key];
    const before = effectiveEstimate(cur);
    const jira = f.jiraDays != null && f.jiraDays > EPS ? r2(f.jiraDays) : null;
    const e: PlanEpic = { key, summary: f.summary, status: f.status, done: f.done, jiraDays: jira, manualDays: cur?.manualDays ?? null, fetchedAt: at, error: null };
    if (jira !== null) e.manualDays = null; // replaced
    next[key] = e;
    // first fetch of a fresh link isn't a change; a different Jira estimate (or one replacing a manual) is
    const prevJira = cur?.jiraDays ?? null;
    if (cur && prevJira !== jira && (cur.fetchedAt || before.source === 'manual')) changed.push({ key, before });
  }
  if (!changed.length) return { epics: next, changes: [] };
  const rBefore = risks(epics), rAfter = risks(next);
  const changes = changed.flatMap(({ key, before }) => {
    const p = projectOf(key);
    if (!p) return [];
    const after = effectiveEstimate(next[key]);
    const diff = before.days !== null && after.days !== null ? r2(after.days - before.days) : null;
    const riskBefore = rBefore.get(p.id) ?? null, riskAfter = rAfter.get(p.id) ?? null;
    return [{
      id: `ec-${Date.parse(at).toString(36)}-${key}`, at, epicKey: key, projectId: p.id, projectName: p.name, quarter: p.quarter,
      from: before.days, fromSource: before.source, to: after.days, toSource: after.source,
      diff, diffPct: diff !== null && before.days ? r2(diff / before.days * 1000) / 1000 : null,
      riskBefore, riskAfter, statusChanged: riskBefore !== riskAfter,
    } satisfies EstimateChange];
  });
  return { epics: next, changes };
}

/** may this epic join that project? null = yes, else why not */
export function linkBlocked(key: string, projectId: string, projects: PlanProject[]): string | null {
  const other = projects.find((p) => p.id !== projectId && p.epics.includes(key));
  if (!other) return null;
  const target = projects.find((p) => p.id === projectId);
  return other.quarter !== target?.quarter
    ? `${key} already belongs to “${other.name}” in ${quarterLabel(other.quarter)}. An epic can be planned in one quarter only — unlink it there first.`
    : `${key} already belongs to “${other.name}” in this quarter. An epic can be on one project only — unlink it there first.`;
}

/**
 * Projects whose estimate switched between the high-level figure and their
 * epics' estimates (an epic was linked or estimated, or unlinked) → log entries.
 * toSource/fromSource: 'manual' = the high-level figure, 'jira' = epics.
 */
export function projectSourceChanges(before: ProjectFit[], after: ProjectFit[], quarter: string, at: string): EstimateChange[] {
  const was = new Map(before.map((p) => [p.id, p]));
  return after.flatMap((p) => {
    const b = was.get(p.id);
    if (!b || b.highLevelInUse === p.highLevelInUse || (!b.highLevelInUse && !p.highLevelInUse)) return [];
    const diff = r2(p.estimate - b.estimate);
    const src = (x: ProjectFit): EstimateSource | null => (x.highLevelInUse ? 'manual' : x.estimateSource === 'epics' ? 'jira' : null);
    return [{
      kind: 'project' as const, id: `pc-${Date.parse(at).toString(36)}-${p.id}`, at, epicKey: '', projectId: p.id, projectName: p.name, quarter,
      from: b.estimateSource ? b.estimate : null, fromSource: src(b), to: p.estimateSource ? p.estimate : null, toSource: src(p),
      diff, diffPct: b.estimate ? r2(diff / b.estimate * 1000) / 1000 : null,
      riskBefore: b.risk, riskAfter: p.risk, statusChanged: b.risk !== p.risk,
    }];
  });
}
