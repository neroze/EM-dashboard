// Jira issue JSON → a bug heatmap row (its types are added by the sync). Pure.
import { DATE_RAW, type DateField } from '../domain/bugHeatmap.ts';
import type { BqIssueRow } from '../db/repo.ts';

export const bugFields = (dateField: DateField, severityId: string | null) =>
  [...new Set(['summary', 'status', 'priority', 'created', 'resolutiondate', 'updated', 'versions', 'components', DATE_RAW[dateField], ...(severityId ? [severityId] : [])])];

const day = (s: unknown) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
const str = (v: unknown, max = 200) => String(v ?? '').slice(0, max).trim();

/** a select / text / number / user field's display value */
function display(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (Array.isArray(v)) { const xs = v.map(display).filter(Boolean); return xs.length ? xs.join(', ') : null; }
  if (typeof v === 'object') { const o = v as any; return display(o.value ?? o.name ?? o.displayName ?? null); }
  return str(v, 80) || null;
}

/** null when the issue has no value in the date field (e.g. dateField resolved on an open bug): it sits in no quarter */
export function mapBug(raw: any, project: string, dateField: DateField, severityId: string | null): BqIssueRow | null {
  const f = raw?.fields;
  if (typeof raw?.key !== 'string' || !f) return null;
  const date = day(f[DATE_RAW[dateField]]);
  if (!date) return null;
  const cat = f.status?.statusCategory?.key === 'done' ? 'done' : f.status?.statusCategory?.key === 'indeterminate' ? 'inprogress' : 'todo';
  const versions = new Map<string, BqIssueRow['versions'][number]>();
  for (const v of Array.isArray(f.versions) ? f.versions : []) {
    const name = str(v?.name, 120);
    if (name) versions.set(name, { name, released: typeof v.released === 'boolean' ? v.released : null, releaseDate: day(v.releaseDate) });
  }
  const components = [...new Set((Array.isArray(f.components) ? f.components : []).map((c: any) => str(c?.name, 120)).filter(Boolean))] as string[];
  return {
    key: raw.key, project, summary: str(f.summary, 300), status: str(f.status?.name, 60) || 'Unknown', cat,
    priority: display(f.priority), severity: severityId ? display(f[severityId]) : null,
    date, created: day(f.created), resolved: day(f.resolutiondate), updated: typeof f.updated === 'string' ? f.updated : null,
    versions: [...versions.values()], components, kinds: [],
  };
}
