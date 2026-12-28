// Sprint metrics report, under Releases, for SOC Workflow (WebApplication) or
// Data Platform, ABRD, Fleet, EDR or PLUG (PLUG's sprints come from its Jira board, not the page). The sprint is picked from the Sprint Mapping – Webx Confluence
// page (or typed: its exact name, or "Sprint 6" for this quarter of the chosen
// team); every count is a live Jira query per scope of the sprint's team (SOC
// Workflow: LP, LPSM, AAHC; Data Platform: DP) — backend/domain/sprintReport.ts holds the rules.
// Raw JQL is never shown: every number opens its query in Jira.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sprintApi, type SprintMappingData, type SprintReport, type SprintTeam, type SrCell, type SrMetric } from '../api.ts';
import { changesSince, snapshotOf, type ChangeNote as SrChange, type ReportSnapshot as SrSnapshot } from '../sprintChanges.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { Select } from '../components/Select.tsx';
import { fmtAgo } from '../format.ts';
import { CapacitySection, DueWidgets, InflowCheck } from './SprintCapacity.tsx';
import { SprintPerson } from './SprintPerson.tsx';

const TEAMS: { id: SprintTeam; label: string }[] = [{ id: 'soc', label: 'SOC Workflow' }, { id: 'dp', label: 'Data Platform' }, { id: 'abrd', label: 'ABRD' }, { id: 'fleet', label: 'Fleet' }, { id: 'edr', label: 'EDR' }, { id: 'plug', label: 'PLUG' }];
const NAME_KEY = 'leave-radar.sprint.name';
/** "8616" or "8616 + 8498" (a team's second sprint series merged in) */
const idsOf = (s: { id: string; ids?: string[] }) => (s.ids ?? [s.id]).join(' + ');
/** the sprint's name, plus the merged-in series' names */
const fullName = (s: { name: string; alsoNames?: string[] }) => [s.name, ...(s.alsoNames ?? [])].join(' + ');
const TEAM_KEY = 'leave-radar.sprint.team';
const scopeList = (r: SprintReport) => r.scopes.join(' / ');
const marksKey = (id: string) => `leave-radar.sprint.marks.${id}`;
const snapsKey = (id: string) => `leave-radar.sprint.snaps.${id}`;
type Marks = { goal: 'YES' | 'NO' | 'N/A'; demo: 'Yes' | 'No' | null };

const load = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } };
const save = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* not remembered */ } };
const open = (u: string) => { void tiny.app.shell.open(u).catch(() => {}); };
const browse = (site: string | null, k: string) => `https://${site ?? 'logpoint.atlassian.net'}/browse/${encodeURIComponent(k)}`;

/** one snapshot per day, latest 10; the comparison is with the newest from an earlier day */
function keepSnapshot(id: string, s: SrSnapshot): SrSnapshot | null {
  const all = load<SrSnapshot[]>(snapsKey(id), []);
  const day = s.at.slice(0, 10);
  const earlier = all.filter((x) => x.at.slice(0, 10) < day).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
  save(snapsKey(id), [...all.filter((x) => x.at.slice(0, 10) !== day), s].sort((a, b) => a.at.localeCompare(b.at)).slice(-10));
  return earlier;
}

function Num({ c }: { c: SrCell }) {
  if (c.value === null) return <span className="warn-text" title={c.error ?? 'Query failed'}>N/A</span>;
  const v = `${c.value}${c.incomplete ? '+' : ''}`;
  if (!c.link) return <span>{v}</span>;
  return <a href={c.link} className="jira-link" title="Open this query in Jira" onClick={(e) => { e.preventDefault(); open(c.link!); }}>{v}</a>;
}

function Key({ k, site }: { k: string; site: string | null }) {
  const u = browse(site, k);
  return <a href={u} className="jira-link" onClick={(e) => { e.preventDefault(); open(u); }}>{k}</a>;
}

function Card({ title, note, children }: { title: string; note?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rel-card" data-copy>
      <header className="rel-card-h"><h3>{title}</h3>{note && <span className="muted small">{note}</span>}<div className="spacer" /><CopyButton /></header>
      {children}
    </section>
  );
}

// ---- sprint issues by status: a widget (tiles, one bar for the sprint, one per scope) ----
type StatusCounts = Record<'done' | 'inprogress' | 'todo', number>;
const STATUSES = [
  { c: 'done', label: 'Done', sw: 's-done' },
  { c: 'inprogress', label: 'In progress', sw: 's-prog' },
  { c: 'todo', label: 'To do', sw: 's-todo' },
] as const;
const sumStatus = (xs: StatusCounts[]): StatusCounts => xs.reduce((a, x) => ({ done: a.done + x.done, inprogress: a.inprogress + x.inprogress, todo: a.todo + x.todo }), { done: 0, inprogress: 0, todo: 0 });
const nOf = (x: StatusCounts) => x.done + x.inprogress + x.todo;
const share = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '—');
/** the per-status line of a scope, for the copy-out ("LP: 12 done · 4 in progress · 3 to do (19)") */
const statusLine = (x: StatusCounts) => `${x.done} done · ${x.inprogress} in progress · ${x.todo} to do (${nOf(x)})`;
function StatusBar({ x, wide }: { x: StatusCounts; wide?: boolean }) {
  const n = nOf(x), w = (v: number) => `${n ? (v / n) * 100 : 0}%`;
  return (
    <span className={'rel-stack sr-st-bar' + (wide ? ' wide' : '')} role="img" aria-label={statusLine(x)} title={statusLine(x)}>
      {STATUSES.map((s) => <span key={s.c} className={s.sw} style={{ width: w(x[s.c]) }} />)}
    </span>
  );
}
type StatusLinks = SprintReport['statusLinks'];
/** a count that opens its issues in Jira */
function Count({ n, href, what }: { n: number; href?: string; what: string }) {
  if (!href) return <>{n}</>;
  return <a href={href} className="jira-link" title={`Open ${what} in Jira`} onClick={(e) => { e.preventDefault(); open(href); }}>{n}</a>;
}
function StatusWidget({ by, scopes, links }: { by: Record<string, StatusCounts>; scopes: string[]; links?: StatusLinks }) {
  const tot = sumStatus(scopes.map((s) => by[s] ?? { done: 0, inprogress: 0, todo: 0 }));
  const n = nOf(tot);
  if (!n) return <p className="muted small">No in-scope issues in the sprint.</p>;
  return (
    <div className="sr-st">
      <div className="sr-st-tiles">
        <div className="sr-st-tile"><span className="sr-st-l">Total</span><span className="sr-st-v"><Count n={n} href={links?.total.all} what="every in-scope sprint issue" /></span><span className="muted small">sprint issues</span></div>
        {STATUSES.map((s) => (
          <div key={s.c} className="sr-st-tile" data-copy-line>
            <span className="sr-st-l"><i className={'sw ' + s.sw} aria-hidden="true" /> {s.label}</span>
            <span className="sr-st-v"><Count n={tot[s.c]} href={links?.total[s.c]} what={`the ${s.label.toLowerCase()} issues`} /></span><span className="muted small">{share(tot[s.c], n)} of the sprint</span>
          </div>
        ))}
      </div>
      <StatusBar x={tot} wide />
      {scopes.length > 1 && (
        <table className="list sr-table sr-st-scopes">
          <thead><tr><th>Scope</th>{STATUSES.map((s) => <th key={s.c} className="num">{s.label}</th>)}<th className="num">Total</th><th className="num">Done</th><th /></tr></thead>
          <tbody>{scopes.map((sc) => { const x = by[sc] ?? { done: 0, inprogress: 0, todo: 0 }; return (
            <tr key={sc}><td><b>{sc}</b></td>{STATUSES.map((s) => <td key={s.c} className="num"><Count n={x[s.c]} href={links?.byScope[sc]?.[s.c]} what={`${sc}'s ${s.label.toLowerCase()} issues`} /></td>)}<td className="num"><Count n={nOf(x)} href={links?.byScope[sc]?.all} what={`every ${sc} sprint issue`} /></td><td className="num">{share(x.done, nOf(x))}</td><td className="sr-proj-bar"><StatusBar x={x} /></td></tr>
          ); })}</tbody>
        </table>
      )}
    </div>
  );
}

// ---- the whole report on the clipboard, links kept (Confluence / Docs / Slack) ----
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
function reportClip(r: SprintReport, marks: Marks, changes: SrChange[] | null, site: string | null): { text: string; html: string } {
  const cellH = (c: SrCell) => (c.value === null ? 'N/A' : c.link ? `<a href="${esc(c.link)}">${c.value}${c.incomplete ? '+' : ''}</a>` : String(c.value));
  const cellT = (c: SrCell) => (c.value === null ? 'N/A' : c.link ? `[${c.value}${c.incomplete ? '+' : ''}](${c.link})` : String(c.value));
  const s = r.sprint;
  const SCOPES = r.scopes;
  const h: string[] = [], t: string[] = [];
  h.push(`<h3>Sprint Info</h3><ul><li>Team: ${esc(r.teamLabel)}</li><li>Sprint: ${esc(fullName(s))}</li><li>Sprint ID: ${idsOf(s)}</li><li>Start date: ${s.start}</li><li>End date: ${s.end}</li><li>Days passed: ${esc(daysLine(r))}</li></ul>`);
  t.push('## Sprint Info', `- Team: ${r.teamLabel}`, `- Sprint: ${fullName(s)}`, `- Sprint ID: ${idsOf(s)}`, `- Start date: ${s.start}`, `- End date: ${s.end}`, `- Days passed: ${daysLine(r)}`, '');
  h.push('<h3>Metrics</h3><table><tr><th>Metric</th>' + SCOPES.map((x) => `<th>${x}</th>`).join('') + '<th>TOTAL</th></tr>');
  t.push('## Metrics', `| Metric | ${SCOPES.join(' | ')} | TOTAL |`, `|---|${SCOPES.map(() => '---|').join('')}---|`);
  for (const m of r.metrics) {
    const label = (m.sub ? '↳ ' : '') + m.label;
    h.push(`<tr><td>${esc(label)}</td>${SCOPES.map((x) => `<td>${cellH(m.cells[x])}</td>`).join('')}<td>${cellH(m.total)}</td></tr>`);
    t.push(`| ${label} | ${SCOPES.map((x) => cellT(m.cells[x])).join(' | ')} | ${cellT(m.total)} |`);
  }
  const extra: [string, string][] = [
    ['Sprint goal achieved', marks.goal + (r.goal ? ` (goal: ${r.goal})` : '')],
    ['Demo', (marks.demo ?? 'N/A') + (r.demo.done.length ? ` (candidates: ${r.demo.done.map((d) => d.key).join(', ')})` : '')],
    ['Epic Plan burn down', 'N/A'], ['Epic Plan Remaining', 'N/A'],
  ];
  for (const [k, v] of extra) { h.push(`<tr><td>${esc(k)}</td><td colspan="${SCOPES.length + 1}">${esc(v)}</td></tr>`); t.push(`| ${k} | ${v} |${' |'.repeat(SCOPES.length)}`); }
  h.push('</table>');
  if (r.statusByScope) {
    const by = r.statusByScope, tot = sumStatus(SCOPES.map((x) => by[x]));
    if (nOf(tot)) {
      const L = r.statusLinks;
      const rows = [...(SCOPES.length > 1 ? SCOPES.map((x) => [x, by[x], L?.byScope[x]] as const) : []), ['Total', tot, L?.total] as const];
      const partsH = (x: StatusCounts, l?: Record<string, string>) => [...STATUSES.map((s) => `${l ? `<a href="${esc(l[s.c])}">${x[s.c]}</a>` : x[s.c]} ${s.label.toLowerCase()}`), `(${l ? `<a href="${esc(l.all)}">${nOf(x)}</a>` : nOf(x)})`].join(' · ').replace(' · (', ' (');
      const partsT = (x: StatusCounts, l?: Record<string, string>) => [...STATUSES.map((s) => `${l ? `[${x[s.c]}](${l[s.c]})` : x[s.c]} ${s.label.toLowerCase()}`), `(${l ? `[${nOf(x)}](${l.all})` : nOf(x)})`].join(' · ').replace(' · (', ' (');
      h.push('<h3>Sprint issues by status</h3><ul>' + rows.map(([k, x, l]) => `<li><b>${esc(k)}</b>: ${partsH(x, l)} — ${share(x.done, nOf(x))} done</li>`).join('') + '</ul>');
      t.push('', '## Sprint issues by status', ...rows.map(([k, x, l]) => `- **${k}**: ${partsT(x, l)} — ${share(x.done, nOf(x))} done`));
    }
  }
  if (r.snyk.some((x) => x.severity)) {
    h.push('<h3>SNYK – Critical &amp; High</h3><ul>' + r.snyk.filter((x) => x.severity).map((x) => `<li><a href="${esc(browse(site, x.key))}">${x.key}</a> (${x.scope}) — ${x.severity}, ${x.score !== null ? `CVSS ${x.score}` : 'Snyk severity line'}</li>`).join('') + '</ul>');
    t.push('', '## SNYK – Critical & High', ...r.snyk.filter((x) => x.severity).map((x) => `- ${x.key} (${x.scope}) — ${x.severity}, ${x.score !== null ? `CVSS ${x.score}` : 'Snyk severity line'}`));
  }
  if (r.inflowChecks.length) {
    const line = (c: SprintReport['inflowChecks'][number]) => `${c.scope} ${c.snyk} + ${c.zendesk} + ${c.other} = ${c.snyk + c.zendesk + c.other} of ${c.total} ${c.ok ? '✓' : '✗'}${c.overlap.length ? ` (${c.overlap.length} in both SNYK and Zendesk)` : ''}`;
    h.push('<h3>Inflow check</h3><p><b>' + esc(r.inflowChecks.map(line).join(' · ')) + '</b></p>');
    t.push('', '## Inflow check', `**${r.inflowChecks.map(line).join(' · ')}**`);
  }
  const cap = r.capacity;
  if (cap) {
    const d = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
    const p = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
    const tt = cap.total;
    const sumLine = `Leave ${d(tt.leave)} d of ${d(tt.working)} working days (${p(tt.leavePct)}) · capacity ${d(tt.available)} d · burned ${d(tt.done)} d (${p(tt.burnedPct)} of capacity) · committed ${d(tt.committed)} d`;
    const health = `${cap.health.label} — ${cap.health.reason} · ${d(cap.sprintDays - cap.daysLeft)} working days passed, ${d(cap.daysLeft)} of ${d(cap.sprintDays)} left`;
    const proj = cap.byProject.map((x) => `${x.project}: ${x.inprogress} in progress, ${x.todo} open, ${x.done} done`).join(' · ');
    const capLine = `Total capacity ${d(tt.available)} d (focused: ${p(cap.focus)} of ${d(tt.present)} days at work) · already burned ${d(tt.done)} d (${p(tt.burnedPct)}) · remaining ${d(tt.capacityLeft)} d · work left ${d(tt.remaining + cap.unassigned.committed - cap.unassigned.done)} d`;
    h.push('<h3>Sprint health</h3><p><b>' + esc(health) + '</b></p><h3>Tickets by project</h3><p>' + esc(proj) + '</p><h3>Total capacity — remaining vs already burned</h3><p>' + esc(capLine) + '</p>');
    t.push('', '## Sprint health', `**${health}**`, '', '## Tickets by project', proj, '', '## Total capacity — remaining vs already burned', capLine);
    h.push('<h3>Total leave vs total capacity burn</h3><p>' + esc(sumLine) + '</p>');
    h.push('<h3>Leave per individual vs capacity burn</h3><table><tr><th>Person</th><th>Leave</th><th>Capacity</th><th>Burned</th><th>Burned %</th><th>Committed</th></tr>'
      + cap.people.map((x) => `<tr><td>${esc(x.name)} (${esc(x.health.label)})</td><td>${x.matched ? d(x.leave) + ' d' : 'unknown'}</td><td>${d(x.available)} d</td><td>${d(x.done)} d</td><td>${p(x.burnedPct)}</td><td>${d(x.committed)} d</td></tr>`).join('') + '</table>');
    t.push('', '## Total leave vs total capacity burn', sumLine, '', '## Leave per individual vs capacity burn', '| Person | Leave | Capacity | Burned | Burned % | Committed |', '|---|---|---|---|---|---|',
      ...cap.people.map((x) => `| ${x.name} (${x.health.label}) | ${x.matched ? d(x.leave) + ' d' : 'unknown'} | ${d(x.available)} d | ${d(x.done)} d | ${p(x.burnedPct)} | ${d(x.committed)} d |`));
  }
  if (r.due) {
    const block = (title: string, g: NonNullable<SprintReport['due']>['notSet'], late: boolean) => {
      const items = g.groups.map((x) => `${x.name} (${x.tickets.length}): ${x.tickets.map((t) => t.key + (late ? ` — due ${t.due}, ${t.daysOver} d late` : '')).join(', ')}`);
      h.push(`<h3>${esc(title)} — ${g.count}</h3>` + (items.length ? '<ul>' + g.groups.map((x) => `<li>${esc(x.name)} (${x.tickets.length}): ${x.tickets.map((t) => `<a href="${esc(browse(site, t.key))}">${t.key}</a>${late ? esc(` — due ${t.due}, ${t.daysOver} d late`) : ''}`).join(', ')}</li>`).join('') + '</ul>' : '<p>None.</p>'));
      t.push('', `## ${title} — ${g.count}`, ...(items.length ? items.map((x) => `- ${x}`) : ['None.']));
    };
    block('Due date not set', r.due.notSet, false);
    block('Due date crossed', r.due.overdue, true);
  }
  const notes = noteLines(r, changes);
  h.push('<h3>Notes</h3><ul>' + notes.map((n) => `<li>${esc(n)}</li>`).join('') + '</ul>');
  t.push('', '## Notes', ...notes.map((n) => `- ${n}`));
  return { text: t.join('\n'), html: h.join('') };
}
/** "Day 4 of 10 · 3 working days passed (5 calendar days)" */
function daysLine(r: SprintReport): string {
  const x = r.days, pl = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (r.asOf < r.sprint.start) return `starts in ${pl(Math.round((Date.parse(r.sprint.start) - Date.parse(r.asOf)) / 864e5), 'day')} · ${x.total} working days`;
  if (r.asOf > r.sprint.end) return `ended · all ${x.total} working days passed`;
  return `${x.dayNo ? `Day ${x.dayNo} of ${x.total} · ` : ''}${pl(x.passed, 'working day')} passed (${pl(x.calendarPassed, 'calendar day')}) · ${x.left} left`;
}
function noteLines(r: SprintReport, changes: SrChange[] | null): string[] {
  const out: string[] = [];
  out.push(r.excluded.length ? `Excluded (outside ${scopeList(r)} scope): ${r.excluded.map((e) => `${e.key} — ${e.reason}`).join('; ')}` : `No sprint issues outside the ${r.teamLabel} scope${r.scopes.length === 1 ? '' : 's'}.`);
  out.push(`Unresolved and SNYK counts are as of ${r.asOf}, not the sprint end date (${r.sprint.end}).`);
  out.push(r.midSprint ? `Mid-sprint snapshot: the sprint runs ${r.sprint.start} to ${r.sprint.end}.` : 'Not a mid-sprint snapshot.');
  for (const c of r.inflowChecks) {
    if (c.overlap.length) out.push(`${c.scope} inflow: ${c.overlap.length} bug(s) are both SNYK and Zendesk (${c.overlap.join(', ')}), so the groups sum to ${c.snyk + c.zendesk + c.other} against ${c.total}.`);
    else if (!c.ok) out.push(`${c.scope} inflow groups do not add up to ${c.total}.`);
  }
  if (changes) out.push(...(changes.length ? changes.map((c) => `${c.metric}: ${c.text}`) : ['No changes since the earlier report.']));
  out.push(...r.warnings);
  return out;
}

/** `version` bumps after each Sync: the open report is re-read then */
/** Sprints → Report by individual: one person's sprint, any team or project */
export function SprintPersonBoard() {
  return <div className="cap-wrap rel-board sr-board"><SprintPerson /></div>;
}

export function SprintReportBoard({ version = 0 }: { version?: number }) {
  const [mapping, setMapping] = useState<SprintMappingData | null>(null);
  const [name, setName] = useState<string>(() => load<string>(NAME_KEY, ''));
  const [team, setTeam] = useState<SprintTeam>(() => (TEAMS.find((t) => t.id === load<string>(TEAM_KEY, 'soc'))?.id ?? 'soc'));
  const pickTeam = (t: SprintTeam) => { setTeam(t); save(TEAM_KEY, t); };
  const [typed, setTyped] = useState('');
  const [data, setData] = useState<{ jiraSite: string; fetchedAt: string; report: SprintReport } | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [prev, setPrev] = useState<SrSnapshot | null>(null);
  const [marks, setMarks] = useState<Marks>({ goal: 'N/A', demo: null });
  const [copied, setCopied] = useState<'' | 'ok' | 'err'>('');
  const [openName, setOpenName] = useState<string | null>(null);
  const seq = useRef(0);

  const loadMapping = useCallback(async () => {
    try { const m = await sprintApi.mapping(); setMapping(m); if (m.error) setErr(m.error); }
    catch (e: any) { setErr(String(e?.message ?? e)); }
  }, []);
  const run = useCallback(async (sprint: string, forTeam: SprintTeam = team) => {
    if (!sprint.trim()) return;
    const n = ++seq.current;
    setLoading(true); setErr('');
    try {
      const d = await sprintApi.report(sprint, forTeam);
      if (n !== seq.current) return;
      const r = d.report;
      setData(d); setName(r.sprint.name); save(NAME_KEY, r.sprint.name); setTyped('');
      setTeam(r.sprint.team as SprintTeam); save(TEAM_KEY, r.sprint.team); // an exact name of the other team switches to it
      const m = load<Marks | null>(marksKey(r.sprint.id), null);
      setMarks(m ?? { goal: 'N/A', demo: r.demo.suggested });
      const snap = snapshotOf(r, d.fetchedAt);
      setPrev(snap ? keepSnapshot(r.sprint.id, snap) : null);
    } catch (e: any) { if (n === seq.current) { setData(null); setErr(String(e?.message ?? e)); } }
    finally { if (n === seq.current) setLoading(false); }
  }, [team]);

  useEffect(() => { void loadMapping(); if (name) void run(name); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const synced = useRef(version);
  useEffect(() => {
    if (synced.current === version) return;
    synced.current = version;
    void loadMapping(); if (data) void run(data.report.sprint.name);
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  const r = data?.report ?? null;
  const site = data?.jiraSite ?? mapping?.jiraSite ?? null;
  const changes = useMemo(() => (r && prev ? changesSince(prev, r) : null), [r, prev]);
  const setMark = (m: Partial<Marks>) => { if (!r) return; const x = { ...marks, ...m }; setMarks(x); save(marksKey(r.sprint.id), x); };
  const copyAll = async () => {
    if (!r) return;
    const { text, html } = reportClip(r, marks, changes, site);
    try {
      try { await tiny.clipboard.write({ text, html }); }
      catch { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]); }
      setCopied('ok');
    } catch { setCopied('err'); }
    setTimeout(() => setCopied(''), 1500);
  };

  const allSprints = mapping?.sprints ?? [];
  const sprints = allSprints.filter((s) => (s.team ?? 'soc') === team);
  const teamLabel = TEAMS.find((t) => t.id === team)!.label;
  const SCOPES = r?.scopes ?? [];
  const span = SCOPES.length + 1;
  const opts = sprints.map((s) => ({ value: s.name, label: <span>{s.name}{s.alsoNames ? ' + ' + s.alsoNames.join(' + ') : ''} <span className="muted small">{s.start} → {s.end}</span></span> }));
  const metric = (m: SrMetric) => (
    <tr key={m.id} className={m.sub ? 'sr-sub' : undefined}>
      <td>{m.label}</td>
      {SCOPES.map((sc) => <td key={sc} className="num"><Num c={m.cells[sc]} /></td>)}
      <td className="num"><b><Num c={m.total} /></b></td>
    </tr>
  );

  const chips = (
    <span className="seg" role="group" aria-label="Team">{TEAMS.map((t) => (
      <button key={t.id} type="button" className={'chip' + (team === t.id ? ' on' : '')} disabled={loading}
        onClick={() => { if (t.id === team) return; pickTeam(t.id); setData(null); setErr(''); setTyped(''); }}>{t.label}</button>
    ))}</span>
  );

  return (
    <div className="cap-wrap rel-board sr-board">
      <div className="row wrap rel-bar" data-nocopy>
        {chips}
        <Select value={sprints.some((s) => s.name === name) ? name : ''} options={[{ value: '', label: 'Pick a sprint…' }, ...opts]}
          onChange={(v) => { if (v) void run(v); }} className="rel-pick" title={`${teamLabel} sprints on the Sprint Mapping – Webx page`} />
        <form className="row" onSubmit={(e) => { e.preventDefault(); void run(typed); }}>
          <input className="narrow-input" placeholder="or type: Sprint 6" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Sprint name" spellCheck={false} />
          <button type="submit" disabled={!typed.trim() || loading}>Run</button>
        </form>
        <div className="spacer" />
        {r && <button type="button" onClick={() => void run(r.sprint.name)} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>}
        {r && <button type="button" className="primary" onClick={() => void copyAll()} title="The whole report, links kept — pastes as a table into Confluence or Docs">{copied === 'ok' ? '✓ Copied' : copied === 'err' ? 'Copy failed' : '⧉ Copy report'}</button>}
        {mapping && <button type="button" className="link small" onClick={() => open(mapping.pageUrl)}>Sprint Mapping page</button>}
      </div>

      {err && <div className="banner">{err}</div>}

      {!r && !loading && mapping && sprints.length > 0 && (
        <Card title={`${teamLabel} sprints`} note="from Sprint Mapping – Webx">
          <ul className="sr-list">{sprints.map((s) => (
            <li key={s.name}><button type="button" className="link" onClick={() => void run(s.name)}>{s.name}</button> <span className="muted small">ID {idsOf(s)} · {s.start} → {s.end}</span></li>
          ))}</ul>
          <p className="small">{mapping.prompt}</p>
        </Card>
      )}
      {loading && !r && <div className="empty">Running the sprint queries against Jira…</div>}
      {!mapping && !loading && !r && !err && <div className="empty">Reading the sprint list from the Sprint Mapping – Webx page…</div>}
      {mapping && !loading && !r && !err && sprints.length === 0 && <div className="empty">No {teamLabel} sprints on the Sprint Mapping page.</div>}

      {r && (
        <>
          {r.midSprint && <div className="banner">Mid-sprint snapshot — today ({r.asOf}) falls inside the sprint ({r.sprint.start} → {r.sprint.end}).</div>}
          <div className="ov-kpis" data-copy>
            <div className="ov-kpi"><span className="ov-kpi-l">{r.teamLabel} sprint</span><span className="ov-kpi-v sr-name">{r.sprint.name}</span><span className="ov-kpi-s muted">{r.sprint.alsoNames ? <>+ {r.sprint.alsoNames.join(' + ')} · </> : null}ID {idsOf(r.sprint)}</span></div>
            <div className="ov-kpi"><span className="ov-kpi-l">Start date</span><span className="ov-kpi-v">{r.sprint.start}</span><span className="ov-kpi-s muted" title="Working days = weekdays from the start day to yesterday; calendar days since the start day">{daysLine(r)}</span></div>
            <div className="ov-kpi"><span className="ov-kpi-l">End date</span><span className="ov-kpi-v">{r.sprint.end}</span></div>
            <div className="ov-kpi"><span className="ov-kpi-l">As of</span><span className="ov-kpi-v">{r.asOf}</span><span className="ov-kpi-s muted">fetched {fmtAgo(data!.fetchedAt)}{loading ? ' · refreshing…' : ''}</span></div>
          </div>

          <Card title="Metrics" note={`each number opens its query in Jira · TOTAL = ${SCOPES.join(' + ')}`}>
            <div className="rel-scroll">
              <table className="list sr-table">
                <thead><tr><th>Metric</th>{SCOPES.map((s) => <th key={s} className="num">{s}</th>)}<th className="num">TOTAL</th></tr></thead>
                <tbody>
                  {r.metrics.map(metric)}
                  <tr>
                    <td>Sprint goal achieved</td>
                    <td colSpan={span}>
                      <span className="row wrap sr-mark">
                        <span className="seg" data-nocopy>{(['YES', 'NO', 'N/A'] as const).map((g) => <button key={g} type="button" className={'chip' + (marks.goal === g ? ' on' : '')} onClick={() => setMark({ goal: g })}>{g}</button>)}</span>
                        <b className="sr-copyval">{marks.goal}</b>
                        <span className="muted small">{r.goal ? `Jira goal: ${r.goal}` : 'No goal text in Jira — check against completed work.'}</span>
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td>Demo</td>
                    <td colSpan={span}>
                      <span className="row wrap sr-mark">
                        <span className="seg" data-nocopy>{(['Yes', 'No'] as const).map((g) => <button key={g} type="button" className={'chip' + (marks.demo === g ? ' on' : '')} onClick={() => setMark({ demo: g })}>{g}</button>)}</span>
                        <b className="sr-copyval">{marks.demo ?? 'N/A'}</b>
                        <span className="muted small">{r.demo.done.length} completed user-facing candidate{r.demo.done.length === 1 ? '' : 's'}{r.midSprint ? `, ${r.demo.watch.length} in progress to watch` : ''} (below)</span>
                      </span>
                    </td>
                  </tr>
                  <tr><td>Epic Plan burn down</td><td colSpan={span}><span className="muted">N/A — no epic plan points to calculate from</span></td></tr>
                  <tr><td>Epic Plan Remaining</td><td colSpan={span}><span className="muted">N/A — no epic plan points to calculate from</span></td></tr>
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="Leave, capacity & inflow" note={r.capacity ? `${r.capacity.total.people} assignee${r.capacity.total.people === 1 ? '' : 's'} of in-scope sprint tickets` : undefined}>
            <InflowCheck checks={r.inflowChecks} />
            {r.capacity ? <CapacitySection cap={r.capacity} midSprint={r.midSprint} site={site} sprint={r.sprint.name} span={r.sprint} team={r.sprint.team as SprintTeam} today={r.asOf} openName={openName} onOpened={() => setOpenName(null)} />
              : <p className="muted small">Leave and capacity need the sprint issues from Jira and synced BambooHR leave — not available for this run.</p>}
          </Card>

          {r.due && (
            <Card title="Due dates" note={`open in-scope tickets, grouped by assignee · as of ${r.asOf}`}>
              <DueWidgets due={r.due} site={site} onPerson={r.capacity ? (n) => setOpenName(n) : undefined} />
            </Card>
          )}

          {r.statusByScope && (
            <Card title="Sprint issues by status" note={`${r.teamLabel} · in-scope sprint issues, tasks and bugs${r.midSprint ? ' · as of today' : ''} · click a count for its issues in Jira`}>
              <StatusWidget by={r.statusByScope} scopes={SCOPES} links={r.statusLinks} />
            </Card>
          )}

          <Card title="SNYK – Critical & High" note="severity from each open SNYK issue's CVSS score (9.0+ Critical, 7.0–8.9 High)">
            {r.snyk.length === 0 ? <p className="muted small">No open SNYK issues in scope.</p> : (
              <table className="list sr-table">
                <thead><tr><th>Key</th><th>Scope</th><th>Summary</th><th>Priority</th><th className="num">CVSS</th><th>Severity</th></tr></thead>
                <tbody>{r.snyk.map((x) => (
                  <tr key={x.key} className={x.severity ? undefined : 'sr-dim'}>
                    <td><Key k={x.key} site={site} /></td><td>{x.scope}</td><td className="rel-sum">{x.summary}</td><td>{x.priority}</td>
                    <td className="num">{x.score ?? '—'}</td>
                    <td>{x.severity ? `${x.severity}${x.source === 'severity line' ? ' (Snyk line)' : ''}` : x.source === 'none' ? 'Unknown — not counted' : 'Below 7.0 — not counted'}</td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </Card>

          <Card title="Demo candidates" note="completed in-scope work with user-facing value (heuristic — confirm before the demo)">
            {r.demo.done.length === 0 ? <p className="muted small">No completed user-facing items.</p> : (
              <ul className="sr-list">{r.demo.done.map((d) => <li key={d.key}><Key k={d.key} site={site} /> <span className="muted small">{d.scope} · {d.type}</span> {d.summary}</li>)}</ul>
            )}
            {r.midSprint && r.demo.watch.length > 0 && (
              <>
                <h4 className="sr-h4">In progress to watch</h4>
                <ul className="sr-list">{r.demo.watch.map((d) => <li key={d.key}><Key k={d.key} site={site} /> <span className="muted small">{d.scope} · {d.status}</span> {d.summary}</li>)}</ul>
              </>
            )}
          </Card>

          <Card title="Notes" note={prev ? `compared with the run of ${prev.at.slice(0, 10)}` : undefined}>
            <ul className="sr-list">
              {r.excluded.length === 0 ? <li>{noteLines(r, changes)[0]}</li> : (
                <li>Excluded (outside {scopeList(r)} scope, not counted):
                  <ul>{r.excluded.map((e) => <li key={e.key}><Key k={e.key} site={site} /> — {e.reason} <span className="muted small">{e.summary}</span></li>)}</ul>
                </li>
              )}
              {noteLines(r, changes).slice(1).map((n, i) => <li key={i}>{n}</li>)}
              {!prev && <li className="muted">No earlier run of this sprint on this Mac to compare against yet: changes in priority or labels show here from the next day's run.</li>}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
