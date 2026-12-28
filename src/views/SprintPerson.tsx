// Sprint board → Person: type a name, pick the Jira user, and see their sprint
// details whatever team or project they work in — the same panel as the team
// board's per-person view (health, capacity after leave, burn, due dates, burn
// by sprint, tickets), over every ticket assigned to them in their current
// sprint(s). backend/domain/sprintReport.ts personSprint holds the rules.
import { useEffect, useRef, useState } from 'react';
import { sprintApi, type PersonSprintDetail } from '../api.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { PersonDetails } from './SprintCapacity.tsx';
import { PersonQuarter } from './SprintQuarter.tsx';
import { SprintOvertime } from './Overtime.tsx';
import { SprintCalendar } from './SprintCalendar.tsx';

const PERSON_KEY = 'leave-radar.sprint.person';
const TAB_KEY = 'leave-radar.sprint.person.tab';
type Tab = 'sprint' | 'quarter';
type Pick = { accountId: string; name: string };
const loadPick = (): Pick | null => { try { const v = localStorage.getItem(PERSON_KEY); return v ? (JSON.parse(v) as Pick) : null; } catch { return null; } };
/** people already opened this session: switching back shows them at once, then refreshes */
const seen = new Map<string, { jiraSite: string; person: PersonSprintDetail }>();
const pc = (x: number) => `${Math.round(x * 100)}%`;
const pl = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function daysLine(p: PersonSprintDetail): string {
  const s = p.sprint!, x = p.days!;
  if (p.asOf < s.start) return `starts ${s.start} · ${x.total} working days`;
  if (p.asOf > s.end) return `ended · all ${x.total} working days passed`;
  return `${x.dayNo ? `Day ${x.dayNo} of ${x.total} · ` : ''}${pl(x.passed, 'working day')} passed · ${x.left} left`;
}

export function SprintPerson() {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Pick[] | null>(null);
  const [pick, setPick] = useState<Pick | null>(loadPick);
  const [data, setData] = useState<{ jiraSite: string; person: PersonSprintDetail; id: string } | null>(null); // id: whose sprint this is
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<'' | 'search' | 'load'>('');
  const [tab, setTab] = useState<Tab>(() => { try { return localStorage.getItem(TAB_KEY) === 'quarter' ? 'quarter' : 'sprint'; } catch { return 'sprint'; } });
  const pickTab = (t: Tab) => { setTab(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* not remembered */ } };
  const seq = useRef(0);

  const search = async () => {
    if (q.trim().length < 2) return;
    setBusy('search'); setErr('');
    try {
      const h = await sprintApi.findPeople(q);
      setHits(h);
      if (h.length === 1) void show(h[0]);
    } catch (e: any) { setErr(String(e?.message ?? e)); }
    finally { setBusy((b) => (b === 'search' ? '' : b)); }
  };
  const show = async (p: Pick) => {
    const n = ++seq.current;
    setPick(p); setBusy('load'); setErr(''); setHits(null);
    // seen before: show it now; otherwise the current person stays (dimmed) until the new one lands
    const cached = seen.get(p.accountId);
    if (cached) setData({ ...cached, id: p.accountId });
    try { localStorage.setItem(PERSON_KEY, JSON.stringify(p)); } catch { /* not remembered */ }
    try {
      const d = await sprintApi.person(p.accountId, p.name);
      seen.set(p.accountId, d);
      if (n === seq.current) { setData({ ...d, id: p.accountId }); setQ(''); }
    } catch (e: any) { if (n === seq.current) { setData(null); setErr(String(e?.message ?? e)); } }
    finally { if (n === seq.current) setBusy(''); }
  };

  // the last person looked up opens again
  useEffect(() => { if (pick) void show(pick); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const p = data?.person ?? null;
  return (
    <>
      <div className="row wrap rel-bar" data-nocopy>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void search(); }}>
          <input className="sr-person-q" placeholder="Name, e.g. Alex Morgan" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Person's name" spellCheck={false} autoFocus />
          <button type="submit" disabled={q.trim().length < 2 || !!busy}>{busy === 'search' ? 'Searching…' : 'Find'}</button>
        </form>
        <div className="spacer" />
        {pick && <button type="button" onClick={() => void show(pick)} disabled={!!busy}>{busy === 'load' ? 'Loading…' : 'Refresh'}</button>}
      </div>
      {pick && (
        <div className="rs-tabs sq-tabs" role="tablist" aria-label="Individual report" data-nocopy>
          <button type="button" role="tab" aria-selected={tab === 'sprint'} className={'rs-tab' + (tab === 'sprint' ? ' on' : '')} onClick={() => pickTab('sprint')}
            title="The current sprint: health, capacity after leave, burn, due dates, tickets">Sprint details</button>
          <button type="button" role="tab" aria-selected={tab === 'quarter'} className={'rs-tab' + (tab === 'quarter' ? ' on' : '')} onClick={() => pickTab('quarter')}
            title="Sprint 1 to the current sprint: capacity burned and not burned, projects, impact, leave">
            Overall quarter update{p?.quarter?.sprints.length ? <span className="rs-tab-n">{p.quarter.sprints[0].label} → {p.quarter.sprints[p.quarter.sprints.length - 1].label}</span> : null}</button>
        </div>
      )}
      {err && <div className="banner">{err}</div>}
      {hits && (hits.length === 0
        ? <div className="empty">No Jira user matches “{q}”.</div>
        : hits.length > 1 && <div className="card"><h3 className="sr-person-h">Pick a person</h3><ul className="sr-list">{hits.map((h) => (
            <li key={h.accountId}><button type="button" className="link" onClick={() => void show(h)}>{h.name}</button></li>
          ))}</ul></div>)}
      {busy === 'load' && !p && <div className="empty">Reading {pick?.name}'s sprint tickets from Jira…</div>}
      {!pick && !hits && !busy && <div className="empty">Type a name to see that person's sprint: any team, any project.</div>}
      {p && (() => {
        const stale = busy === 'load' && pick?.accountId !== data!.id; // still showing the previous person
        const updating = busy === 'load' && !stale; // this person, refreshing
        return (
        <div key={data!.id} className={'card sr-person-card' + (stale ? ' sr-stale' : '')} data-copy aria-busy={busy === 'load'}>
          <div className="qp-drawer-head">
            <h3 className="sr-drawer-name">{p.name}</h3>
            {stale && <span className="sr-switching small" data-nocopy>Loading {pick!.name}…</span>}
            {updating && <span className="sr-switching small" data-nocopy>Updating…</span>}
            {p.load && <span className="muted small">{pl(p.load.tickets, 'ticket')} in the sprint{!p.load.matched ? ' · not linked to BambooHR, leave unknown' : ''}</span>}
            <div className="spacer" /><CopyButton />
          </div>
          {!p.sprint ? <p className="muted">{p.name} has no tickets in a sprint this quarter.</p> : tab === 'quarter' ? (
            p.quarter ? <PersonQuarter q={p.quarter} name={p.name} site={data!.jiraSite} accountId={data!.id} /> : <p className="muted">No quarter data.</p>
          ) : <>
            <p className="small sr-person-sprint">
              <b>{[p.sprint.name, ...(p.sprint.alsoNames ?? [])].join(' + ')}</b>
              {p.teams.length > 0 && <> · {p.teams.join(', ')}</>}
              <span className="muted"> · {p.sprint.start} → {p.sprint.end} · {daysLine(p)}</span>
            </p>
            {p.warnings.map((w) => <p key={w} className="warn-text small">{w}</p>)}
            {p.load
              ? <PersonDetails p={p.load} site={data!.jiraSite} midSprint={p.midSprint} focus={pc(p.focus)} today={p.asOf} scopeWord="(any project)"
                  hist={{ data: p.history, error: null }} histNote="this quarter's sprints they had tickets in, up to this one" showBurn={false} ot={p.overtime?.sprint} />
              : <p className="muted">No tickets assigned to {p.name} in this sprint.</p>}
            {p.load && <SprintCalendar name={p.name} sprint={p.sprint} load={p.load} today={p.asOf} ot={p.overtime?.sprint?.lines} site={data!.jiraSite} />}
            {p.overtime && <SprintOvertime ot={p.overtime} name={p.name} site={data!.jiraSite} />}
          </>}
        </div>
        );
      })()}
    </>
  );
}
