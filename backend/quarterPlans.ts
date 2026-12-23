// Quarter plans: the planner's projects per quarter (linked epics, members and
// their allocation %), each epic's last Jira estimate and manual fallback, the
// estimate change log and the planning settings. Kept in
// <data>/quarter-plans.json — like projects.json, NOT the disposable SQLite
// cache. Separate from the Projects board (a Jira idea + deadline): a quarter
// plan is made by hand, and an epic belongs to one plan project only.
import { dataPath } from './config.ts';
import { JIRA_KEY } from './jira/mappers.ts';
import {
  cleanPlanSettings, isQuarter, linkBlocked, PLAN_DEFAULTS,
  type EstimateChange, type PlanEpic, type PlanProject, type PlanSettings,
} from './domain/quarterPlan.ts';

interface PlanFile { settings: PlanSettings; projects: PlanProject[]; epics: Record<string, PlanEpic>; log: EstimateChange[] }

const FILE = 'quarter-plans.json';
const MAX_LOG = 500;
let state: PlanFile = { settings: { ...PLAN_DEFAULTS }, projects: [], epics: {}, log: [] };

export async function loadPlans(): Promise<void> {
  try {
    const j = JSON.parse(new TextDecoder().decode(await tjs.readFile(dataPath(FILE))));
    state = {
      settings: cleanPlanSettings(j?.settings),
      projects: (Array.isArray(j?.projects) ? j.projects : []).filter((p: any) => typeof p?.id === 'string' && isQuarter(p.quarter))
        .map((p: any) => ({ id: p.id, quarter: p.quarter, name: String(p.name ?? ''), epics: Array.isArray(p.epics) ? p.epics.filter((k: unknown) => typeof k === 'string') : [],
          members: Array.isArray(p.members) ? p.members.filter((m: any) => typeof m?.personId === 'string' && Number.isFinite(m.pct)) : [],
          estimateDays: typeof p.estimateDays === 'number' && p.estimateDays > 0 ? p.estimateDays : null })),
      epics: j?.epics && typeof j.epics === 'object' ? j.epics : {},
      log: Array.isArray(j?.log) ? j.log : [],
    };
  } catch { /* first run */ }
}
async function save() {
  await tjs.writeFile(dataPath(FILE), new TextEncoder().encode(JSON.stringify(state, null, 2) + '\n'));
}

export const settings = (): PlanSettings => ({ ...state.settings });
export const planProjects = (): PlanProject[] => structuredClone(state.projects);
export const planEpics = (): Record<string, PlanEpic> => structuredClone(state.epics);
export const changeLog = (): EstimateChange[] => structuredClone(state.log);
export const projectOfEpic = (key: string): PlanProject | null => structuredClone(state.projects.find((p) => p.epics.includes(key)) ?? null);

const find = (id: string) => {
  const p = state.projects.find((x) => x.id === id);
  if (!p) throw new Error('This project was removed from the plan.');
  return p;
};
const cleanName = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);

export async function saveSettings(v: unknown): Promise<PlanSettings> {
  state.settings = cleanPlanSettings({ ...state.settings, ...(v && typeof v === 'object' ? v : {}) });
  await save();
  return settings();
}

export async function saveProject(input: any): Promise<PlanProject> {
  const name = cleanName(input?.name);
  if (!name) throw new Error('Give the project a name.');
  if (typeof input?.id === 'string' && input.id) {
    const p = find(input.id);
    if (state.projects.some((x) => x.id !== p.id && x.quarter === p.quarter && x.name.toLowerCase() === name.toLowerCase())) throw new Error(`“${name}” is already planned this quarter.`);
    p.name = name;
    for (const c of state.log) if (c.projectId === p.id) c.projectName = name;
    await save();
    return structuredClone(p);
  }
  if (!isQuarter(input?.quarter)) throw new Error('Pick a quarter.');
  if (state.projects.some((x) => x.quarter === input.quarter && x.name.toLowerCase() === name.toLowerCase())) throw new Error(`“${name}” is already planned this quarter.`);
  const p: PlanProject = { id: `qp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, quarter: input.quarter, name, epics: [], members: [] };
  state.projects.push(p);
  await save();
  return structuredClone(p);
}

/** removes the project, its epics' estimates (manual ones included) and its log entries */
export async function deleteProject(id: string): Promise<boolean> {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return false;
  state.projects = state.projects.filter((x) => x.id !== id);
  for (const k of p.epics) delete state.epics[k];
  state.log = state.log.filter((c) => c.projectId !== id);
  await save();
  return true;
}

export function checkLink(projectId: string, rawKey: unknown): string {
  const key = String(rawKey ?? '').trim().toUpperCase();
  if (!JIRA_KEY.test(key)) throw new Error('Enter an epic key, e.g. LP-1234.');
  find(projectId);
  const why = linkBlocked(key, projectId, state.projects);
  if (why) throw new Error(why);
  return key;
}

/** links an epic (already checked and, with Jira connected, fetched) */
export async function linkEpic(projectId: string, key: string, epic: PlanEpic): Promise<void> {
  const p = find(projectId);
  const why = linkBlocked(key, projectId, state.projects); // again: another link may have landed meanwhile
  if (why) throw new Error(why);
  if (!p.epics.includes(key)) p.epics.push(key);
  state.epics[key] = { ...epic, manualDays: epic.jiraDays ? null : state.epics[key]?.manualDays ?? null };
  await save();
}

export async function unlinkEpic(projectId: string, key: string): Promise<void> {
  const p = find(projectId);
  p.epics = p.epics.filter((k) => k !== key);
  delete state.epics[key];
  await save();
}

export async function setManual(key: string, days: unknown): Promise<void> {
  const e = state.epics[key];
  if (!e) throw new Error(`${key} is not on a plan.`);
  if (e.jiraDays) throw new Error(`${key} has a Jira estimate (${e.jiraDays} d); the manual estimate is used only when Jira has none.`);
  if (days === null || days === '' || days === undefined) e.manualDays = null;
  else {
    const n = Number(days);
    if (!Number.isFinite(n) || n <= 0 || n > 10_000) throw new Error('A manual estimate is a number of days above 0.');
    e.manualDays = Math.round(n * 100) / 100;
  }
  await save();
}

/** the project's high-level estimate in days (null clears it) */
export async function setProjectEstimate(projectId: string, days: unknown): Promise<void> {
  const p = find(projectId);
  if (days === null || days === '' || days === undefined) p.estimateDays = null;
  else {
    const n = Number(days);
    if (!Number.isFinite(n) || n <= 0 || n > 100_000) throw new Error('A high-level estimate is a number of days above 0.');
    p.estimateDays = Math.round(n * 100) / 100;
  }
  await save();
}

export async function addChanges(changes: EstimateChange[]): Promise<void> {
  if (!changes.length) return;
  state.log = [...changes, ...state.log].slice(0, MAX_LOG);
  await save();
}

export async function setMember(projectId: string, personId: string, name: string, pct: unknown): Promise<void> {
  const p = find(projectId);
  if (!personId) throw new Error('Pick a person.');
  if (pct === null || pct === '' || pct === undefined || Number(pct) === 0) { p.members = p.members.filter((m) => m.personId !== personId); await save(); return; }
  const n = Math.round(Number(pct));
  if (!Number.isFinite(n) || n < 1 || n > 100) throw new Error('Allocation is a percentage from 1 to 100.');
  const m = p.members.find((x) => x.personId === personId);
  if (m) { m.pct = n; if (name) m.name = name; } else p.members.push({ personId, name: name || personId, pct: n });
  await save();
}

/** fresh epics from Jira, plus the change log entries they made */
export async function applyRefresh(epics: Record<string, PlanEpic>, changes: EstimateChange[], errors: Record<string, string>): Promise<void> {
  // only epics still linked (one may have been unlinked while Jira answered)
  const linked = new Set(state.projects.flatMap((p) => p.epics));
  for (const [k, e] of Object.entries(epics)) if (linked.has(k)) state.epics[k] = e;
  for (const [k, msg] of Object.entries(errors)) if (linked.has(k) && state.epics[k]) state.epics[k].error = msg;
  state.log = [...changes.filter((c) => linked.has(c.epicKey)), ...state.log].slice(0, MAX_LOG);
  await save();
}

export async function markSeen(changeId: string): Promise<void> {
  const c = state.log.find((x) => x.id === changeId);
  if (c) { c.seen = true; await save(); }
}
