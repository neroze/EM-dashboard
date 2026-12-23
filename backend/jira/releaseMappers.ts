// Jira issue JSON → the release board's records. Pure.
import { catOf, SPRINT_FIELD, ZENDESK_COUNT_FIELD, type BugSprint, type BurnTask, type FixVersion, type OutsideTicket, type QuarterBug, type ReleaseEpic, type ReleaseTask } from '../domain/release.ts';

export const RELEASE_EPIC_FIELDS = ['summary', 'status', 'created', 'duedate'];
export const RELEASE_TASK_FIELDS = ['summary', 'status', 'assignee', 'issuetype', 'created', 'duedate', 'resolutiondate',
  'timeoriginalestimate', 'timeestimate', 'timespent', 'fixVersions'];
export const OUTSIDE_FIELDS = ['summary', 'status', 'assignee', 'issuetype'];
export const BURN_FIELDS = ['parent', 'status', 'assignee', 'timeoriginalestimate', 'timeestimate', 'timespent'];

const date = (s: unknown): string | null => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
const iso = (s: unknown): string | null => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? s : null);
const secs = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const str = (v: unknown, max = 200) => String(v ?? '').slice(0, max);

export function mapFixVersion(v: any): FixVersion | null {
  if (!v || (typeof v.id !== 'string' && typeof v.id !== 'number') || typeof v.name !== 'string') return null;
  return { id: String(v.id), name: v.name, releaseDate: date(v.releaseDate), released: !!v.released };
}

export function mapReleaseEpic(raw: any): ReleaseEpic | null {
  const f = raw?.fields;
  if (typeof raw?.key !== 'string' || !f) return null;
  return { key: raw.key, summary: str(f.summary), status: str(f.status?.name, 60), cat: catOf(f.status?.statusCategory?.key, f.status?.name), created: iso(f.created), dueDate: date(f.duedate) };
}

export function mapReleaseTask(raw: any): ReleaseTask | null {
  const f = raw?.fields;
  if (typeof raw?.key !== 'string' || !f) return null;
  return {
    key: raw.key, summary: str(f.summary), status: str(f.status?.name, 60), cat: catOf(f.status?.statusCategory?.key, f.status?.name),
    type: str(f.issuetype?.name, 60),
    assigneeId: f.assignee?.accountId ? String(f.assignee.accountId) : null,
    assigneeName: f.assignee?.displayName ? String(f.assignee.displayName) : null,
    created: iso(f.created), dueDate: date(f.duedate), resolved: date(f.resolutiondate),
    origSec: secs(f.timeoriginalestimate), remSec: secs(f.timeestimate), spentSec: secs(f.timespent),
    fixVersions: (Array.isArray(f.fixVersions) ? f.fixVersions : []).map(mapFixVersion).filter((v: FixVersion | null): v is FixVersion => !!v),
  };
}

export function mapOutside(raw: any): OutsideTicket | null {
  const f = raw?.fields;
  if (typeof raw?.key !== 'string' || !f) return null;
  return { key: raw.key, summary: str(f.summary), status: str(f.status?.name, 60), cat: catOf(f.status?.statusCategory?.key, f.status?.name), type: str(f.issuetype?.name, 60), assigneeName: f.assignee?.displayName ? String(f.assignee.displayName) : null };
}

/** a release epic's child, time fields only (the quarter burn) */
export function mapBurnTask(raw: any): BurnTask | null {
  const f = raw?.fields, parent = f?.parent?.key;
  if (typeof raw?.key !== 'string' || typeof parent !== 'string') return null;
  const a = f.assignee;
  const assignee = a && typeof a.accountId === 'string' ? { accountId: a.accountId, name: a.displayName ? str(a.displayName, 120) : null, email: a.emailAddress ? str(a.emailAddress, 200) : null } : null;
  return { parent, cat: catOf(f.status?.statusCategory?.key, f.status?.name), origSec: secs(f.timeoriginalestimate), remSec: secs(f.timeestimate), spentSec: secs(f.timespent), assignee };
}

export const BUG_FIELDS = ['status', 'created', 'components', 'labels', ZENDESK_COUNT_FIELD, SPRINT_FIELD];

/** the latest of an issue's sprints: active first, else the one that started last */
export function latestSprint(v: unknown): BugSprint | null {
  const all = (Array.isArray(v) ? v : []).filter((x: any) => x && (typeof x.id === 'number' || typeof x.id === 'string') && typeof x.name === 'string')
    .map((x: any): BugSprint => ({ id: String(x.id), name: str(x.name, 120), start: date(x.startDate), state: str(x.state, 20) }));
  if (!all.length) return null;
  return all.find((x) => x.state === 'active') ?? [...all].sort((a, b) => (b.start ?? '').localeCompare(a.start ?? ''))[0];
}

export function mapQuarterBug(raw: any): QuarterBug | null {
  const f = raw?.fields;
  if (typeof raw?.key !== 'string' || !f) return null;
  const names = (v: unknown, key: string) => (Array.isArray(v) ? v : v ? [v] : []).map((x: any) => str(typeof x === 'string' ? x : x?.[key], 120).trim()).filter(Boolean);
  return {
    key: raw.key, cat: catOf(f.status?.statusCategory?.key, f.status?.name),
    components: (Array.isArray(f.components) ? f.components : []).filter((c: any) => c && typeof c.name === 'string' && c.name.trim()).map((c: any) => ({ id: c.id != null ? str(c.id, 20) : null, name: str(c.name, 120).trim() })), labels: names(f.labels, 'name'), zendesk: Math.max(0, Math.floor(Number(f[ZENDESK_COUNT_FIELD]) || 0)), sprint: latestSprint(f[SPRINT_FIELD]), created: date(f.created),
  };
}
