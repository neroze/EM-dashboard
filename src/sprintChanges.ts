// Changes since this viewer's earlier run of the same sprint report (the
// snapshots live in localStorage, see views/SprintReport.tsx): what moved, and
// the priority / label changes that explain it.
import type { SprintReport } from '../backend/domain/sprintReport.ts';

export interface ReportSnapshot { at: string; totals: Record<string, number | null>; majorTop: string[]; snyk: string[] }
export interface ChangeNote { metric: string; text: string }

export function snapshotOf(r: SprintReport, at: string): ReportSnapshot | null {
  if (!r.keys) return null;
  return { at, totals: Object.fromEntries(r.metrics.map((m) => [m.id, m.total.value])), majorTop: r.keys.majorTop, snyk: r.keys.snyk };
}

/** what moved since the earlier run, and the priority / label changes that explain it */
export function changesSince(prev: ReportSnapshot, r: SprintReport): ChangeNote[] {
  if (!r.keys) return [];
  const out: ChangeNote[] = [];
  const open = new Set(r.keys.unresolvedBug);
  const was = new Set(prev.majorTop), now = new Set(r.keys.majorTop);
  const left = prev.majorTop.filter((k) => !now.has(k)), joined = r.keys.majorTop.filter((k) => !was.has(k));
  const lowered = left.filter((k) => open.has(k)), resolved = left.filter((k) => !open.has(k));
  if (lowered.length) out.push({ metric: 'Total Major & Top (Unresolved)', text: `Still open but no longer Major/Top (priority lowered): ${lowered.join(', ')}` });
  if (resolved.length) out.push({ metric: 'Total Major & Top (Unresolved)', text: `Resolved or out of scope since then: ${resolved.join(', ')}` });
  if (joined.length) out.push({ metric: 'Total Major & Top (Unresolved)', text: `New to Major/Top (raised, or newly raised bugs): ${joined.join(', ')}` });
  const sWas = new Set(prev.snyk), sNow = new Set(r.keys.snyk);
  const sLeft = prev.snyk.filter((k) => !sNow.has(k)), sJoined = r.keys.snyk.filter((k) => !sWas.has(k));
  if (sLeft.length) out.push({ metric: 'SNYK – Critical & High', text: `No longer counted (resolved, label removed or score changed): ${sLeft.join(', ')}` });
  if (sJoined.length) out.push({ metric: 'SNYK – Critical & High', text: `Newly counted: ${sJoined.join(', ')}` });
  for (const m of r.metrics) {
    const a = prev.totals[m.id], b = m.total.value;
    if (m.sub || a === undefined || a === null || b === null || a === b) continue;
    out.push({ metric: m.label, text: `Total ${a} → ${b}` });
  }
  return out;
}
