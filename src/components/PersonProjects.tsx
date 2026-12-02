// One engineer's projects in the sprint in progress — for the People board,
// where someone working on several projects needs them side by side: per
// project their tickets by status, done and left, and which of them joined the
// sprint after it started (added scope, from where).
import type { ProjectHealth, ScopeRow, SprintScopeData, SprintWorkTicket } from '../api.ts';
import { fmtShort, jiraProjectKey, sprintName } from '../format.ts';

type Tk = NonNullable<ProjectHealth['health']>['tickets'][number];
interface Mine { p: ProjectHealth; sprint: string; tickets: Tk[]; left: number; done: number; added: Tk[] }

const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const leftOf = (t: Tk) => (t.done ? 0 : t.remainingDays ?? t.originalDays ?? 0);
const doneOf = (t: Tk) => (t.done ? t.originalDays ?? 0 : Math.max(0, (t.originalDays ?? 0) - leftOf(t)));

/** this person's tickets in each project's sprint in progress */
function mineIn(personId: string, projects: ProjectHealth[], scopes: Record<string, SprintScopeData | undefined>): Mine[] {
  const out: Mine[] = [];
  for (const p of projects) {
    const h = p.health;
    const live = h?.sprints.sprints.find((x) => x.state === 'active' && x.tickets > 0);
    if (!h || !live) continue;
    // their Jira accounts on this project (a BambooHR person can have one; unmatched = "jira:<account>")
    const accounts = new Set(h.people.filter((x) => x.id === personId && x.accountId).map((x) => x.accountId!));
    if (personId.startsWith('jira:')) accounts.add(personId.slice(5));
    const S = sprintName(live.name);
    const tickets = h.tickets.filter((t) => t.assigneeId && accounts.has(t.assigneeId) && t.sprint && sprintName(t.sprint.name) === S)
      .sort((a, b) => Number(a.done) - Number(b.done) || leftOf(b) - leftOf(a));
    if (!tickets.length) continue;
    const addedKeys = new Set((scopes[p.id]?.added.rows ?? []).map((r) => r.key));
    out.push({ p, sprint: live.name, tickets, left: tickets.reduce((a, t) => a + leftOf(t), 0), done: tickets.reduce((a, t) => a + doneOf(t), 0), added: tickets.filter((t) => addedKeys.has(t.key)) });
  }
  return out.sort((a, b) => b.left - a.left || a.p.name.localeCompare(b.p.name));
}

const statusMix = (ts: Tk[]) => [...ts.reduce((m, t) => m.set(t.status, { n: (m.get(t.status)?.n ?? 0) + 1, done: t.done, left: (m.get(t.status)?.left ?? 0) + leftOf(t) }),
  new Map<string, { n: number; done: boolean; left: number }>())];
/** tickets outside the tracked projects, grouped by ticket prefix (LP-1 → LP) */
function byJiraProject(ts: SprintWorkTicket[]) {
  const m = new Map<string, { key: string; tickets: SprintWorkTicket[] }>();
  for (const t of ts) {
    const key = jiraProjectKey(t.key) || 'Other';
    const g = m.get(key) ?? { key, tickets: [] };
    g.tickets.push(t); m.set(key, g);
  }
  return [...m.values()].map((g) => ({ ...g, left: g.tickets.reduce((a, t) => a + t.remaining, 0), done: g.tickets.reduce((a, t) => a + (t.days - t.remaining), 0) }))
    .sort((a, b) => b.left - a.left || a.key.localeCompare(b.key));
}

const stCls = (v: { done: boolean; left: number }) => 'ov-st' + (v.done ? ' done' : v.left > 0.05 ? ' open' : ' review');

/** collapsed row: "Nested Json 3 d left · Sunset ExtJS 2 d left" — only when they're on 2+ projects */
export function PersonProjectsLine({ personId, projects, scopes, other = [] }: { personId: string; projects: ProjectHealth[]; scopes: Record<string, SprintScopeData | undefined>; other?: SprintWorkTicket[] }) {
  const mine = mineIn(personId, projects, scopes);
  const groups = byJiraProject(other);
  if (mine.length + groups.length < 2) return null;
  return (
    <div className="pp-line small" title="Their work in the sprint in progress">
      {mine.map((m) => (
        <span key={m.p.id} className="pp-chip">{m.p.name} <b>{n(m.left)} d left</b>{m.added.length > 0 && <span className="ov-added-badge">+{m.added.length}</span>}</span>
      ))}
      {groups.map((g) => <span key={g.key} className="pp-chip pp-other" title="Jira sprint tickets the Projects board doesn’t track">{g.key} <b>{n(g.left)} d left</b></span>)}
    </div>
  );
}

/** expanded: per project, their tickets in its sprint in progress — status mix, done / left, added scope */
export function PersonProjects({ personId, projects, scopes, jiraUrl, other = [], sprint = null, epicName }: {
  personId: string; projects: ProjectHealth[]; scopes: Record<string, SprintScopeData | undefined>; jiraUrl: (k: string) => string;
  /** their sprint tickets outside every tracked project (Jira, any project) */
  other?: SprintWorkTicket[]; sprint?: string | null; epicName?: (k: string) => string;
}) {
  const mine = mineIn(personId, projects, scopes);
  if (!mine.length && !other.length) return <div className="muted small">No tickets in a sprint in progress.</div>;
  const title = sprintName(mine[0]?.sprint ?? sprint ?? '');
  const otherLeft = other.reduce((a, t) => a + t.remaining, 0), otherDone = other.reduce((a, t) => a + (t.days - t.remaining), 0);
  const link = (k: string) => { const u = jiraUrl(k); return u ? <a href={u} className="jira-link" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void tiny.app.shell.open(u).catch(() => {}); }}>{k}</a> : k; };
  const via = (p: ProjectHealth, key: string): ScopeRow | undefined => scopes[p.id]?.added.rows.find((r) => r.key === key);
  const from = (p: ProjectHealth, r: ScopeRow) => {
    const next = scopes[p.id]?.next ? sprintName(scopes[p.id]!.next!.name) : 'the next sprint';
    return r.via === 'next' ? `from ${next}` : r.via === 'other' ? `from ${r.viaName ? sprintName(r.viaName) : 'another sprint'}` : r.via === 'backlog' ? 'from the backlog' : 'new ticket';
  };
  return (
    <div className="pp" data-copy-group={`Work in ${title}`}>
      <div className="pp-head small"><b>Work in {title}</b> <span className="muted">· {mine.length} {mine.length === 1 ? 'project' : 'projects'}{other.length > 0 && ` + ${other.length} other ${other.length === 1 ? 'ticket' : 'tickets'}`} · {n(mine.reduce((a, m) => a + m.done, 0) + otherDone)} d done · {n(mine.reduce((a, m) => a + m.left, 0) + otherLeft)} d left</span></div>
      <div className="pp-grid">
        {mine.map((m) => (
          <div key={m.p.id} className="pp-proj">
            <div className="pp-proj-head" data-copy-line>
              <b>{m.p.name}</b> <span className="muted small">{m.p.key}</span>
              <span className="pp-st">{statusMix(m.tickets).map(([st, v]) => <span key={st} className={stCls(v)}><b>{st}</b> {v.n}</span>)}</span>
              <span className="small nowrap">{n(m.done)} d done · <b>{n(m.left)} d left</b></span>
              {m.added.length > 0 && <span className="ov-added-badge" title="Joined the sprint after it started">+{m.added.length} added · {n(m.added.reduce((a, t) => a + (t.originalDays ?? 0), 0))} d</span>}
              {!scopes[m.p.id] && <span className="muted small">· added scope loading…</span>}
            </div>
            <table className="ov-mini pp-tickets">
              <tbody>
                {m.tickets.map((t) => {
                  const r = via(m.p, t.key), u = jiraUrl(t.key);
                  return (
                    <tr key={t.key} className={t.done ? 'muted' : ''}>
                      <td>
                        {u ? <a href={u} className="jira-link" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void tiny.app.shell.open(u).catch(() => {}); }}>{t.key}</a> : t.key} {t.summary}
                        {r && <span className="pp-added small"> · added {r.at ? fmtShort(r.at) + ' ' : ''}{from(m.p, r)}</span>}
                      </td>
                      <td className="nowrap small">{t.status}</td>
                      <td className="num nowrap">{t.done ? `${n(t.originalDays ?? 0)} d ✓` : `${n(leftOf(t))} d left`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))}
        {byJiraProject(other).map((g) => (
          <div key={g.key} className="pp-proj pp-other">
            <div className="pp-proj-head" data-copy-line>
              <b>{g.key}</b> <span className="muted small">· not on the Projects board</span>
              <span className="pp-st">{statusMix(g.tickets.map((t) => ({ status: t.status, done: t.done, remainingDays: t.remaining, originalDays: t.days }) as Tk)).map(([st, v]) => <span key={st} className={stCls(v)}><b>{st}</b> {v.n}</span>)}</span>
              <span className="small nowrap">{n(g.done)} d done · <b>{n(g.left)} d left</b></span>
            </div>
            <table className="ov-mini pp-tickets">
              <tbody>
                {[...g.tickets].sort((a, b) => Number(a.done) - Number(b.done) || b.remaining - a.remaining).map((t) => (
                  <tr key={t.key} className={t.done ? 'muted' : ''}>
                    <td>{link(t.key)} {t.summary}<span className="muted small"> · {epicName ? epicName(t.epicKey) : t.epicKey}</span></td>
                    <td className="nowrap small">{t.status}</td>
                    <td className="num nowrap">{t.done ? `${n(t.days)} d ✓` : t.days || t.remaining ? `${n(t.remaining)} d left` : <span className="warn-text">no estimate</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </div>
  );
}
