// The sprint in progress, opened up — one block shared by the Overview, the
// Projects cards and the People board: what its "done" and "open" are made of
// (by Jira status), its initial scope (in it when it started) vs added scope
// (joined after), and on the right the same tickets by assignee.
import { useEffect, useState } from 'react';
import { api, type ProjectHealth, type ScopeSource, type SprintScopeData } from '../api.ts';
import { fmtShort, sprintName } from '../format.ts';

type Health = NonNullable<ProjectHealth['health']>;
export type LiveSprint = Health['sprints']['sprints'][number];
const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));

export /** a Jira key that opens the issue (plain text when Jira isn't connected); never toggles the row it sits in */
function JiraLink({ k, url, children }: { k: string; url: (k: string) => string; children?: React.ReactNode }) {
  const u = url(k);
  if (!u) return <>{children ?? k}</>;
  return <a href={u} className="jira-link" title={`Open ${k} in Jira`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void tiny.app.shell.open(u).catch(() => {}); }}>{children ?? k}</a>;
}

/** the sprint in progress, opened up: what its "done" and "open" are made of
 *  (by Jira status), and its initial scope (in it when it started) vs added scope (joined after)
 *  — the latter read from Jira's sprint history when the project is expanded */
export function SprintNow({ p, s, jiraUrl }: { p: ProjectHealth; s: Health['sprints']['sprints'][number]; jiraUrl: (k: string) => string }) {
  const [scope, setScope] = useState<{ key: string; data?: SprintScopeData; err?: string } | null>(null);
  const want = `${p.id}|${p.fetchedAt}|${s.name}`;
  useEffect(() => {
    let stale = false;
    api.getSprintScope(p.id, s.name)
      .then((d) => { if (!stale) setScope({ key: want, data: d }); })
      .catch((e) => { if (!stale) setScope({ key: want, err: String(e?.message ?? e) }); });
    return () => { stale = true; };
  }, [p.id, s.name, want]);
  const sc = scope?.key === want ? scope : null;
  const S = sprintName(s.name);
  const reviewDone = s.byStatus.filter((x) => !x.done && x.remaining <= 0.05 && x.donePart > 0);
  const N = sc?.data?.next ? sprintName(sc.data.next.name) : 'the next sprint';
  const SRC: Record<ScopeSource, string> = { next: `from ${N}`, backlog: 'from the backlog', new: 'new', other: 'from another sprint' };
  return (
    <div className="ov-now" data-copy>
      <h5>{S} in progress <span className="muted small">{n(s.committed)} d in it · {n(s.done)} d done · {n(s.remaining)} d open</span></h5>
      <div className="ov-now-cols">
      <div className="ov-now-left" data-copy-group="Overview">
      <div className="ov-status">
        {s.byStatus.map((x) => (
          <span key={x.status} className={'ov-st' + (x.done ? ' done' : x.remaining > 0.05 ? ' open' : ' review')} data-copy-line
            title={`${x.tickets} ${x.tickets === 1 ? 'ticket' : 'tickets'} · ${n(x.estimate)} d estimate · ${n(x.donePart)} d done · ${n(x.remaining)} d left`}>
            <b>{x.status}</b> {x.tickets} · {x.done ? `${n(x.estimate)} d done` : x.remaining > 0.05 ? `${n(x.remaining)} d left` : `${n(x.donePart)} d, nothing left`}
          </span>
        ))}
      </div>
      {reviewDone.length > 0 && (
        <p className="muted small">“Done” counts finished work, so it includes {reviewDone.map((x) => `${n(x.donePart)} d ${x.status}`).join(' and ')} with no remaining estimate — not yet closed in Jira.</p>
      )}
      <div className="ov-scope">
        {!sc ? <span className="muted small">Reading {S}’s history from Jira…</span>
          : sc.err ? <span className="warn-text small">Planned vs added: {sc.err}</span>
            : sc.data && (() => {
              const d = sc.data, a = d.added;
              return (
                <>
                  {d.startedAt && <div className="muted small">Sprint started {new Date(d.startedAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} — anything that joined after that is added scope.</div>}
                  <div data-copy-line><b>Initial scope:</b> {n(d.committed.days)} d ({d.committed.tickets} tickets) — {n(d.committed.doneDays)} d done{d.committed.remaining > 0 ? `, ${n(d.committed.remaining)} d left` : ' ✓'}</div>
                  <div data-copy-line><b>Added scope:</b> {a.tickets ? <>{n(a.days)} d ({a.tickets} tickets: {(['next', 'backlog', 'new', 'other'] as ScopeSource[]).filter((k) => a.bySource[k] > 0).map((k) => `${n(a.bySource[k])} d ${SRC[k]}`).join(', ')}) — {n(a.doneDays)} d done{a.remaining > 0 ? `, ${n(a.remaining)} d left` : ' ✓'}</> : 'nothing'}</div>
                  {d.removed.tickets > 0 && <div data-copy-line><b>Moved out:</b> {n(d.removed.days)} d ({d.removed.tickets} tickets)</div>}
                  {d.next && d.nextChange.pulledIn > 0 && <div data-copy-line className="small">{N} is {n(d.nextChange.pulledIn)} d lighter: that work was pulled forward into {S}.</div>}
                  {a.tickets > 0 && (
                    <table className="ov-mini ov-added">
                      <tbody>
                        {a.rows.map((x) => (
                          <tr key={x.key} className={x.done ? 'muted' : ''}>
                            <td><JiraLink k={x.key} url={jiraUrl} /> {x.summary}</td>
                            <td className="nowrap muted small">{x.at ? fmtShort(x.at) : ''} · {SRC[x.via!]}</td>
                            <td className="nowrap small">{x.status}</td>
                            <td className="num">{n(x.days)} d</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </>
              );
            })()}
      </div>
      </div>
      <SprintByAssignee p={p} s={s} jiraUrl={jiraUrl} scope={sc?.data ?? null} scopeState={!sc ? 'loading' : sc.err ? 'error' : 'ready'} />
      </div>
    </div>
  );
}

/** the sprint's tickets per assignee: their status mix, done and left, and the tickets */
function SprintByAssignee({ p, s, jiraUrl, scope, scopeState }: {
  p: ProjectHealth; s: Health['sprints']['sprints'][number]; jiraUrl: (k: string) => string;
  /** the sprint's history (planned vs added); null while loading or on error */
  scope: SprintScopeData | null; scopeState: 'loading' | 'error' | 'ready';
}) {
  const h = p.health!;
  const S = sprintName(s.name);
  // ticket → how it joined after the sprint started (absent = initial scope)
  const added = new Map((scope?.added.rows ?? []).map((r) => [r.key, r]));
  const N = scope?.next ? sprintName(scope.next.name) : 'the next sprint';
  const groupOf = (key: string): { order: number; label: string } => {
    const a = added.get(key);
    if (!a) return { order: 0, label: 'Initial scope' };
    if (a.via === 'next') return { order: 1, label: `Added scope · from ${N}` };
    if (a.via === 'other') return { order: 2, label: `Added scope · from ${a.viaName ? sprintName(a.viaName) : 'another sprint'}` };
    if (a.via === 'backlog') return { order: 3, label: 'Added scope · from the backlog' };
    return { order: 4, label: 'Added scope · new ticket' };
  };
  const ts = h.tickets.filter((t) => t.sprint && sprintName(t.sprint.name) === S);
  const left = (t: (typeof ts)[number]) => (t.done ? 0 : t.remainingDays ?? t.originalDays ?? 0);
  const donePart = (t: (typeof ts)[number]) => (t.done ? t.originalDays ?? 0 : Math.max(0, (t.originalDays ?? 0) - left(t)));
  const by = new Map<string, typeof ts>();
  for (const t of ts) { const k = t.assigneeName ?? 'Unassigned'; by.set(k, [...(by.get(k) ?? []), t]); }
  const people = [...by.entries()].map(([name, list]) => ({
    name, list: [...list].sort((a, b) => Number(a.done) - Number(b.done) || left(b) - left(a)),
    left: list.reduce((a, t) => a + left(t), 0), done: list.reduce((a, t) => a + donePart(t), 0),
    statuses: [...list.reduce((m, t) => m.set(t.status, { n: (m.get(t.status)?.n ?? 0) + 1, done: t.done, left: (m.get(t.status)?.left ?? 0) + left(t) }), new Map<string, { n: number; done: boolean; left: number }>())],
  })).sort((a, b) => (a.name === 'Unassigned' ? 1 : b.name === 'Unassigned' ? -1 : 0) || b.left - a.left || a.name.localeCompare(b.name));
  const cls = (st: { done: boolean; left: number }) => (st.done ? ' done' : st.left > 0.05 ? ' open' : ' review');
  return (
    <div className="ov-now-right" data-copy-group="By assignee">
      <div className="ov-now-sub">By assignee <span className="muted small">· {people.length} {people.length === 1 ? 'person' : 'people'} · {ts.length} tickets
        {scopeState === 'loading' ? ' · reading added tickets from Jira…' : scopeState === 'error' ? ' · added scope unavailable' : added.size ? ` · ${added.size} added after the start` : ' · no added scope'}</span></div>
      {!people.length ? <p className="muted small">No tickets in {S}.</p> : (
        <div className="ov-assignees">
          {people.map((x) => (
            <details key={x.name} className="ov-person" open={x.left > 0.05}>
              <summary data-copy-line>
                <span className={'ov-person-name' + (x.name === 'Unassigned' ? ' warn-text' : '')}>{x.name}</span>
                <span className="ov-person-st">
                  {x.statuses.map(([st, v]) => <span key={st} className={'ov-st' + cls(v)}><b>{st}</b> {v.n}</span>)}
                </span>
                <span className="ov-person-fig num">
                  {(() => { const ex = x.list.filter((t) => added.has(t.key)); return ex.length ? <span className="ov-added-badge" title={`${ex.length} ${ex.length === 1 ? 'ticket' : 'tickets'} of added scope (joined after the sprint started)`}>+{ex.length} added · {n(ex.reduce((a, t) => a + (t.originalDays ?? 0), 0))} d</span> : null; })()}
                  {n(x.done)} d done · <b>{n(x.left)} d left</b>
                </span>
              </summary>
              <table className="ov-mini ov-person-tickets">
                {[...x.list.reduce((m, t) => { const g = groupOf(t.key); const k = `${g.order}|${g.label}`; return m.set(k, [...(m.get(k) ?? []), t]); }, new Map<string, typeof x.list>())]
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([k, list]) => {
                    const label = k.slice(k.indexOf('|') + 1);
                    const isAdded = !k.startsWith('0|');
                    return (
                      <tbody key={k}>
                        {(scope || isAdded) && (
                          <tr className={'ov-grp' + (isAdded ? ' added' : '')}><td colSpan={3}>{label} <span className="muted">· {list.length} · {n(list.reduce((a, t) => a + (t.originalDays ?? 0), 0))} d</span></td></tr>
                        )}
                        {list.map((t) => (
                          <tr key={t.key} className={t.done ? 'muted' : ''}>
                            <td><JiraLink k={t.key} url={jiraUrl} /> {t.summary}{isAdded && added.get(t.key)?.at && <span className="muted small"> · added {fmtShort(added.get(t.key)!.at!)}</span>}</td>
                            <td className="nowrap small">{t.status}</td>
                            <td className="num nowrap">{t.done ? `${n(t.originalDays ?? 0)} d ✓` : `${n(left(t))} d left`}</td>
                          </tr>
                        ))}
                      </tbody>
                    );
                  })}
              </table>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}
