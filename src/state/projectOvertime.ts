// A project's overtime, as the Overview / Projects boards and the project details panel read it:
// what to match (its Jira keys, name, window, sprint calendar), one request per set of projects,
// and its Jira burn to add the overtime to. Rules: backend/domain/overtime.ts.
import { useEffect, useMemo, useState } from 'react';
import { api, type ProjectHealth, type ProjectOtData, type ProjectOtQuery } from '../api.ts';

export type OvertimeState = { data: (ProjectOtData & { jiraSite: string | null }) | null; err: string };

/** what the overtime is matched against: every Jira key of the project, its name, its window */
export function queryOf(p: ProjectHealth): ProjectOtQuery {
  const h = p.health;
  const keys = new Set<string>([p.key, ...p.linkedEpics.filter((e) => !e.excluded).map((e) => e.key), ...(h?.epics.map((e) => e.key) ?? []), ...(h?.tickets.map((t) => t.key) ?? [])]);
  // from the project's start, or its first sprint with work in it when that's earlier
  const first = h?.sprints.sprints.find((s) => s.tickets > 0 && s.state !== 'future')?.startDate;
  const from = first && first < p.startDate ? first : p.startDate;
  const sprints = (h?.sprints.sprints ?? []).map((s) => ({ name: s.name, startDate: s.startDate, endDate: s.endDate }));
  // each ticket's own Jira sprints: an OT entry naming the ticket goes in one of them
  const ticketSprints: Record<string, { name: string; startDate: string | null; endDate: string | null }[]> = {};
  for (const t of h?.tickets ?? []) {
    const ss = (t.sprints?.length ? t.sprints : t.sprint ? [t.sprint] : []).map((s) => ({ name: s.name, startDate: s.startDate, endDate: s.endDate }));
    if (ss.length) ticketSprints[t.key] = ss;
  }
  return { id: p.id, name: p.name, keys: [...keys].filter(Boolean), from, to: p.today, sprints, ticketSprints };
}

/** the projects' overtime, read once per set of projects (the backend caches HR's pages a few minutes) */
export function useProjectOvertime(projects: ProjectHealth[]): OvertimeState {
  const qs = useMemo(() => projects.filter((p) => p.health).map(queryOf), [projects]);
  const key = JSON.stringify(qs);
  const [got, setGot] = useState<{ key: string; data: (ProjectOtData & { jiraSite: string | null }) | null; err: string }>({ key: '', data: null, err: '' });
  useEffect(() => {
    if (!qs.length) return;
    let live = true;
    api.getProjectOvertime(qs)
      .then((data) => { if (live) setGot({ key, data, err: '' }); })
      .catch((e: any) => { if (live) setGot({ key, data: null, err: String(e?.message ?? e) }); });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  // anyone the backend couldn't name: the projects' own assignees (Jira account → name) are the likeliest
  const filled = useMemo(() => {
    const d = got.key === key ? got.data : null;
    if (!d) return null;
    const known = new Map<string, string>();
    for (const p of projects) for (const x of p.health?.people ?? []) if (x.accountId && x.name) known.set(x.accountId, x.name);
    const nm = (person: string, name: string | null) => name ?? known.get(person) ?? null;
    return { ...d, projects: d.projects.map((o) => ({ ...o,
      lines: o.lines.map((l) => ({ ...l, name: nm(l.person, l.name) })),
      byPerson: o.byPerson.map((x) => ({ ...x, name: nm(x.person, x.name) })) })) };
  }, [got, key, projects]);
  return got.key === key ? { data: filled, err: got.err } : { data: null, err: '' };
}

/** a project's Jira burn: estimate done and capacity elapsed over its sprints so far */
export function jiraBurn(p: ProjectHealth): { done: number; elapsed: number } {
  const ss = (p.health?.sprints.sprints ?? []).filter((s) => s.tickets > 0 && s.state !== 'future');
  return { done: ss.reduce((a, s) => a + s.done, 0), elapsed: ss.reduce((a, s) => a + s.elapsed, 0) };
}

