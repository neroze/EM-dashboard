// Release readiness: how ready one release is, live from Jira. A product line
// (LP, COM, LPSM, COS, EDR) and then one "Release Activity" epic in its project are
// picked at the top; every figure is
// computed over that epic's children (backend/domain/release.ts holds the
// definitions from the Requirements Baseline v1). Fetched on every open,
// epic change and Refresh now — nothing is cached.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type RelProduct, type RelCat, type RelCounts, type RelEpic, type RelGap, type ReleaseData } from '../api.ts';
import { copyList, type Item } from '../copy.ts';
import { fmtAgo, fmtShort } from '../format.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { Select } from '../components/Select.tsx';
import { ReleaseSchedule } from './ReleaseSchedule.tsx';
import { MultiSelect } from '../components/MultiSelect.tsx';
import { Sortable } from '../components/Sortable.tsx';
import { autoLayout, LAYOUT_RESET_EVENT } from '../state/layout.ts';
import { useUi } from '../state/filters.ts';
import { ShotButton } from '../components/ShotButton.tsx';

const PRODUCT_KEY = 'leave-radar.release.product';
const NO_FILTER = { artifact: [] as string[], assignee: [] as string[], status: [] as string[] };
const NOBODY = '__none';
const LAYOUT_ID = 'release.widgets';
/** this board's widget order and widths back to default (other boards keep theirs) */
function resetReleaseLayout() {
  try { for (const sfx of ['', ':sizes', ':cols', ':rows']) localStorage.removeItem('layout:' + LAYOUT_ID + sfx); } catch { /* storage unavailable */ }
  window.dispatchEvent(new Event(LAYOUT_RESET_EVENT));
}
const n1 = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const CAT: Record<RelCat, string> = { done: 'Done', inprogress: 'In progress', scheduled: 'Scheduled', todo: 'To do' };
/** open states first (how the task list groups), Done last */
const CAT_ORDER: RelCat[] = ['inprogress', 'scheduled', 'todo', 'done'];
/** "3 done, 2 in progress, 1 scheduled, 4 to do" — scheduled only when there is any */
const catLine = (c: RelCounts, sep = ', ') => [`${c.done} done`, `${c.inprogress} in progress`, ...(c.scheduled ? [`${c.scheduled} scheduled`] : []), `${c.todo} to do`].join(sep);
const STATE = { complete: 'Complete', inprogress: 'In progress', notstarted: 'Not started', none: 'No tasks' } as const;
const GAPS: { id: RelGap; label: string; conv: number; effect: string }[] = [
  { id: 'noBuildTag', label: 'No [Build-N] tag', conv: 3, effect: 'Counted as Build-1 in builds, tasks by build, artifact latest build' },
  { id: 'noEstimate', label: 'No original estimate', conv: 6, effect: 'Overall estimate, scope added hours' },
  { id: 'noDueDate', label: 'No due date', conv: 8, effect: 'Never counted as overdue' },
  { id: 'noAssignee', label: 'No assignee', conv: 9, effect: 'Shows as Unassigned' },
  { id: 'noFixVersion', label: 'No fix version', conv: 10, effect: 'Not counted toward release date' },
  { id: 'otherFixVersion', label: 'Fix version is not the release', conv: 10, effect: 'Release date may be off' },
];

const todayIso = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local day
/** a release epic in the picker: summary and key, then its Jira status and due date (red once past and not done) */
function EpicOption({ e }: { e: RelEpic }) {
  const late = !!e.dueDate && e.cat !== 'done' && e.dueDate < todayIso();
  const due = e.dueDate ? fmtShort(e.dueDate) + (e.dueDate.slice(0, 4) !== todayIso().slice(0, 4) ? ` ${e.dueDate.slice(0, 4)}` : '') : null;
  return (
    <span className="rel-epic-opt">
      <span className="rel-epic-name">{e.summary} <span className="muted small">{e.key}</span></span>
      <span className={'rel-cat ' + e.cat}>{e.status || CAT[e.cat]}</span>
      <span className={'small ' + (late ? 'warn-text' : 'muted')} title={late ? 'Due date has passed' : undefined}>{due ? `Due ${due}` : 'No due date'}</span>
    </span>
  );
}

/** picker order: in progress, then open (scheduled, to do), then closed; newest first within each (Jira's order) */
const EPIC_RANK: Record<RelCat, number> = { inprogress: 0, scheduled: 1, todo: 1, done: 2 };
const sortEpics = (list: RelEpic[]) => [...list].sort((a, b) => EPIC_RANK[a.cat] - EPIC_RANK[b.cat]);

function readProduct(): string { try { return localStorage.getItem(PRODUCT_KEY) || 'logpoint'; } catch { return 'logpoint'; } }
function keepProduct(id: string) { try { localStorage.setItem(PRODUCT_KEY, id); } catch { /* not remembered */ } }

function JiraKey({ k, site }: { k: string; site: string | null }) {
  if (!site) return <>{k}</>;
  const u = `https://${site}/browse/${encodeURIComponent(k)}`;
  return <a href={u} className="jira-link" title={`Open ${k} in Jira`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void tiny.app.shell.open(u).catch(() => {}); }}>{k}</a>;
}

function Keys({ keys, site, max = 12 }: { keys: string[]; site: string | null; max?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? keys : keys.slice(0, max);
  return (
    <span className="rel-keys">
      {shown.map((k, i) => <span key={k}>{i > 0 && ', '}<JiraKey k={k} site={site} /></span>)}
      {keys.length > max && <button type="button" className="link small" onClick={() => setAll(!all)}>{all ? 'fewer' : `+${keys.length - max} more`}</button>}
    </span>
  );
}

/** done / in progress / scheduled / to do, as one stacked bar */
function Stack({ c, wide }: { c: RelCounts; wide?: boolean }) {
  const w = (x: number) => `${c.total ? (x / c.total) * 100 : 0}%`;
  return (
    <div className={'rel-stack' + (wide ? ' wide' : '')} role="img" aria-label={catLine(c)}
      title={catLine(c, ' · ')}>
      <span className="s-done" style={{ width: w(c.done) }} /><span className="s-prog" style={{ width: w(c.inprogress) }} /><span className="s-sched" style={{ width: w(c.scheduled) }} /><span className="s-todo" style={{ width: w(c.todo) }} />
    </div>
  );
}

function Cat({ c }: { c: RelCat }) { return <span className={'rel-cat ' + c}>{CAT[c]}</span>; }

/** scroll a board widget into view and flash it (widgets carry data-key from Sortable) */
function goToWidget(key: string) {
  const el = document.querySelector<HTMLElement>(`.rel-sort [data-key="${key}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.classList.remove('rel-flash');
  void el.offsetWidth; // restart the animation on a second click
  el.classList.add('rel-flash');
  setTimeout(() => el.classList.remove('rel-flash'), 1800);
}

type CheckRow = NonNullable<ReleaseData['checks']>['security'][number];
/** a release check list: key, type, summary, severity, assignee, status (category + Jira's status name) */
function CheckList({ rows, site, warnOpen, extra, empty }: { rows: CheckRow[]; site: string | null; warnOpen?: boolean; extra?: (t: CheckRow) => React.ReactNode; empty: string }) {
  if (!rows.length) return <p className="muted small">{empty}</p>;
  return (
    <div className="rel-scroll"><table className="ov-mini rel-tbl rel-check">
      <thead><tr><th>Key</th><th>Type</th><th>Summary</th><th>Severity</th>{extra && <th className="num">Zendesk</th>}<th>Assignee</th><th>Status</th><th>Where</th></tr></thead>
      <tbody>{rows.map((t) => (
        <tr key={t.key} className={warnOpen && t.cat !== 'done' ? 'rel-check-warn' : undefined}>
          <td>{warnOpen && t.cat !== 'done' && <span className="rel-check-icon" aria-label="Open" title="Open: not done yet">⚠ </span>}<JiraKey k={t.key} site={site} /></td>
          <td className="small muted">{t.type}</td>
          <td className="rel-sum" title={t.summary}>{t.summary}</td>
          <td className={'small' + (/sev-?[01]/i.test(t.severity ?? '') && t.cat !== 'done' ? ' warn-text' : '')}>{t.severity ?? <span className="muted">—</span>}</td>
          {extra && <td className="num small">{extra(t)}</td>}
          <td className="small">{t.assigneeName ?? <span className="muted">Unassigned</span>}</td>
          <td><Cat c={t.cat} />{t.status && t.status.toLowerCase() !== CAT[t.cat].toLowerCase() && <div className="muted small">{t.status}</div>}</td>
          <td className="small muted">{t.companion ? `${t.companion} sub-project` : t.inEpic ? 'epic task' : 'fix version'}</td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}

type CompanionData = NonNullable<ReleaseData['companions']>[number];
/** a companion project's tickets by status (IM for SIEM: it ships inside the release but keeps no fix versions) */
function CompanionStatus({ c, site }: { c: CompanionData; site: string | null }) {
  // filter: 'open' (default), 'all', or one Jira status name
  const [f, setF] = useState<string>('open');
  const rows = c.tickets.filter((t) => f === 'all' ? true : f === 'open' ? t.cat !== 'done' : (t.status || CAT[t.cat]) === f);
  if (c.error) return <p className="warn-text small">Could not read {c.project}: {c.error}</p>;
  return (
    <>
      <div className="rel-comp-bar">
        <div className="seg small-seg wrap" role="group" aria-label={`Filter ${c.project} tickets by status`}>
          <button type="button" className={'chip' + (f === 'open' ? ' on' : '')} onClick={() => setF('open')}>Open <b>{c.open}</b></button>
          {c.byStatus.map((s) => (
            <button key={s.status} type="button" className={'chip' + (f === s.status ? ' on' : '')} onClick={() => setF(s.status)} title={`${CAT[s.cat]} · ${s.n} ticket${s.n === 1 ? '' : 's'}`}>
              <span className={'rel-comp-dot cat-' + s.cat} aria-hidden="true" />{s.status} <b>{s.n}</b></button>
          ))}
          <button type="button" className={'chip' + (f === 'all' ? ' on' : '')} onClick={() => setF('all')}>All <b>{c.tickets.length}{c.incomplete ? '+' : ''}</b></button>
        </div>
      </div>
      {!rows.length ? <p className="muted small">{f === 'open' ? `No open ${c.project} ticket.` : 'None.'}</p>
        : <div className="rel-scroll rel-comp-scroll"><table className="ov-mini rel-tbl rel-check">
            <thead><tr><th>Key</th><th>Type</th><th>Summary</th><th>Severity</th><th>Assignee</th><th>Sprint</th><th>Status</th></tr></thead>
            <tbody>{rows.map((t) => (
              <tr key={t.key} className={t.cat !== 'done' && (t.security || /sev-?[01]/i.test(t.severity ?? '')) ? 'rel-check-warn' : undefined}>
                <td className="nowrap"><JiraKey k={t.key} site={site} />{t.security && <span className="rel-tag-sec" title="Security = Yes">security</span>}</td>
                <td className="small muted">{t.type}</td>
                <td className="rel-sum" title={t.summary}>{t.summary}</td>
                <td className={'small' + (/sev-?[01]/i.test(t.severity ?? '') && t.cat !== 'done' ? ' warn-text' : '')}>{t.severity ?? <span className="muted">—</span>}</td>
                <td className="small">{t.assigneeName ?? <span className="muted">Unassigned</span>}</td>
                <td className="small muted">{t.sprint ?? '—'}</td>
                <td><Cat c={t.cat} />{t.status && t.status.toLowerCase() !== CAT[t.cat].toLowerCase() && <div className="muted small">{t.status}</div>}
                  {t.cat === 'done' && t.resolved && <div className="muted small">{fmtShort(t.resolved)}</div>}</td>
              </tr>
            ))}</tbody>
          </table></div>}
      {site && <p className="small"><a href="#" className="jira-link" onClick={(e) => { e.preventDefault(); void tiny.app.shell.open(`https://${site}/issues/?jql=${encodeURIComponent(c.jql + ' ORDER BY status ASC, key DESC')}`).catch(() => {}); }}>Open in Jira ›</a>
        <span className="muted"> · highlighted: open with Security = Yes or Sev-0/1</span></p>}
    </>
  );
}

function Section({ title, note, children, className, collapsible, defaultOpen = true }: {
  title: string; note?: React.ReactNode; children: React.ReactNode; className?: string;
  /** the header toggles the body */
  collapsible?: boolean; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const shown = !collapsible || open;
  return (
    <section className={'rel-card' + (className ? ' ' + className : '') + (collapsible ? ' collapsible' : '') + (shown ? '' : ' closed')} data-copy>
      <header className="rel-card-h" onClick={collapsible ? () => setOpen(!open) : undefined} aria-expanded={collapsible ? open : undefined}>
        {collapsible && <span className="caret" aria-hidden="true">{open ? '▾' : '▸'}</span>}
        <h3>{title}</h3>{note && <span className="muted small">{note}</span>}<div className="spacer" /><CopyButton />
      </header>
      {shown && children}
    </section>
  );
}

/** `version` bumps after each Sync: the release is re-read from Jira then */
/** capacity burned on the release, per person; a person opens to their tasks (one at a time) */
function BurnDrawer({ d, site, onClose }: { d: ReleaseData; site: string | null; onClose: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const idOf = (a: { accountId: string | null }) => a.accountId ?? NOBODY;
  const rows = [...d.assignees].sort((a, b) => b.burnedH - a.burnedH || b.total - a.total || a.name.localeCompare(b.name));
  const max = Math.max(0.01, ...rows.map((a) => a.burnedH));
  const share = (h: number) => (d.burn.hours > 0 ? `${Math.round((h / d.burn.hours) * 100)}%` : '—');
  const tasksOf = (id: string) => d.tasks.filter((t) => (t.assigneeId ?? NOBODY) === id).sort((a, b) => b.burnedH - a.burnedH || a.key.localeCompare(b.key));
  return (
    <div className="qp-drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="qp-drawer rel-burn-drawer" role="dialog" aria-label="Capacity burned by person" data-copy>
        <div className="qp-drawer-head">
          <div className="pd-title">
            <h2>Capacity burned</h2>
            <div className="muted small">{d.epic.summary} · <JiraKey k={d.epic.key} site={site} />{d.release.version && <> · {d.release.version.name}</>}</div>
          </div>
          <div className="spacer" />
          <CopyButton />
          <ShotButton within=".qp-drawer" what="this panel" compact />
          <button type="button" className="qp-drawer-x" onClick={onClose} aria-label="Close" title="Close (Esc)">×</button>
        </div>
        <div className="qp-drawer-stats">
          <div><span className="muted small">Burned</span><b>{n1(d.burn.days)} d</b><span className="muted small">{n1(d.burn.hours)} h</span></div>
          <div><span className="muted small">Estimate</span><b>{n1(d.days.estimate)} d</b><span className="muted small">{d.burn.pct === null ? 'no estimates' : `${d.burn.pct}% burned`}</span></div>
          <div><span className="muted small">Logged</span><b>{n1(d.hours.logged / 6)} d</b><span className="muted small">{n1(d.hours.logged)} h</span></div>
          <div><span className="muted small">Tasks done</span><b>{d.counts.done} of {d.counts.total}</b><span className="muted small">{d.burn.people} {d.burn.people === 1 ? 'person' : 'people'} burned time</span></div>
        </div>
        <p className="muted small">Per task, burned is the time logged, or the estimate it has used up when that is more: a done task uses its whole estimate, so work closed without logging still counts. 1 d = 6 h.</p>
        <table className="ov-mini rel-tbl rel-burn-people">
          <thead><tr><th>Person</th><th className="rel-burn-bar-h" /><th className="num">Burned</th><th className="num" title="Share of the release's burned capacity">Share</th><th className="num">Logged</th><th className="num">Estimate</th><th className="num">Tasks</th></tr></thead>
          <tbody>
            {rows.map((a) => {
              const id = idOf(a), isOpen = open === id;
              return [
                <tr key={id} className={'rel-burn-p' + (isOpen ? ' open' : '')} onClick={() => setOpen(isOpen ? null : id)} tabIndex={0} aria-expanded={isOpen}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(isOpen ? null : id); } }}>
                  <td className={a.accountId ? '' : 'muted'}><span className="rel-caret" aria-hidden="true">{isOpen ? '▾' : '▸'}</span> {a.name}</td>
                  <td className="rel-burn-bar-c"><div className="rel-burn-track"><span className="b-log" style={{ width: `${(a.burnedH / max) * 100}%` }} /></div></td>
                  <td className="num"><b>{n1(a.burnedD)} d</b> <span className="muted small">{n1(a.burnedH)} h</span></td>
                  <td className="num">{share(a.burnedH)}</td>
                  <td className="num">{n1(a.loggedH)} h</td>
                  <td className="num">{n1(a.estimateH)} h</td>
                  <td className="num">{a.done}/{a.total}</td>
                </tr>,
                isOpen && (
                  <tr key={id + '-tasks'} className="rel-burn-tasks"><td colSpan={7}>
                    <table className="ov-mini rel-tbl">
                      <thead><tr><th>Task</th><th>Summary</th><th>Status</th><th className="num">Burned</th><th className="num">Logged</th><th className="num">Estimate</th></tr></thead>
                      <tbody>
                        {tasksOf(id).map((t) => (
                          <tr key={t.key}>
                            <td><JiraKey k={t.key} site={site} /></td><td className="rel-sum" title={t.summary}>{t.summary}</td><td><Cat c={t.cat} /></td>
                            <td className="num"><b>{n1(t.burnedH)} h</b></td>
                            <td className="num">{t.spentSec ? `${n1(Math.round(t.spentSec / 360) / 10)} h` : <span className="muted">—</span>}</td>
                            <td className="num">{t.origSec === null ? <span className="muted">none</span> : `${n1(Math.round(t.origSec / 360) / 10)} h`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </td></tr>
                ),
              ];
            })}
            <tr className="rel-total"><td><b>Total</b></td><td />
              <td className="num"><b>{n1(d.burn.days)} d</b> <span className="muted small">{n1(d.burn.hours)} h</span></td><td className="num">100%</td>
              <td className="num">{n1(d.hours.logged)} h</td><td className="num">{n1(d.hours.estimate)} h</td><td className="num">{d.counts.done}/{d.counts.total}</td></tr>
          </tbody>
        </table>
      </aside>
    </div>
  );
}

export function ReleaseBoard({ version = 0 }: { version?: number }) {
  const [product, setProduct] = useState<string>(readProduct);
  const [products, setProducts] = useState<RelProduct[]>([]);
  const [epics, setEpics] = useState<RelEpic[] | null>(null);
  const [site, setSite] = useState<string | null>(null);
  const [epic, setEpic] = useState<string | null>(null);
  const [data, setData] = useState<ReleaseData | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  // task groups the viewer has collapsed; Done starts collapsed
  const [closedGroups, setClosedGroups] = useState<Set<RelCat>>(() => new Set(['done']));
  // Tasks filters: empty = all
  const [tf, setTf] = useState<{ artifact: string[]; assignee: string[]; status: string[] }>(NO_FILTER);
  const [burnOff, setBurnOff] = useState<Set<string>>(() => new Set()); // capacity burned: unticked assignees (new people start ticked)
  const [burnOpen, setBurnOpen] = useState(false); // the capacity-burned detail panel
  const toggleGroup = (c: RelCat) => setClosedGroups((s) => { const x = new Set(s); if (x.has(c)) x.delete(c); else x.add(c); return x; });
  const seq = useRef(0); // only the latest fetch may land (epic switched mid-fetch)
  // picking Releases / Capacity / Bugs (sidebar or menu) leaves an open epic: those parts live on the schedule
  const relNav = useUi().relNav;
  const navSeen = useRef(relNav);
  useEffect(() => {
    if (relNav === navSeen.current) return;
    navSeen.current = relNav;
    seq.current++; setData(null); setLoading(false); setErr(''); setEpic(null);
  }, [relNav]);

  const epicSeq = useRef(0); // only the latest product's epic list may land
  const loadEpics = useCallback(async (prod: string) => {
    const n = ++epicSeq.current;
    try {
      const r = await api.getReleaseEpics(prod);
      if (n !== epicSeq.current) return;
      r.epics = sortEpics(r.epics);
      setProducts(r.products); setSite(r.jiraSite); setEpics(r.epics);
      if (!r.jiraSite) { setErr('Connect Jira in Settings to see release readiness.'); return; }
      const proj = r.products.find((p) => p.id === r.product)?.project ?? '';
      // keep the current epic on a refresh while it belongs to this product (it may have been opened by key); none = the schedule
      setEpic((cur) => (cur && (r.epics.some((e) => e.key === cur) || cur.startsWith(proj + '-')) ? cur : null));
      if (!r.epics.length) setErr(`No release epics in ${proj} this quarter: an Epic named “Release …” or “… Activities” that is due or was created this quarter, or is in progress. Open one by key instead.`);
    } catch (e: any) { if (n === epicSeq.current) { setEpics([]); setErr(String(e?.message ?? e)); } }
  }, []);

  const load = useCallback(async (key: string) => {
    const n = ++seq.current;
    setLoading(true);
    try { const d = await api.getRelease(key); if (n === seq.current) { setData(d); setErr(''); } }
    catch (e: any) { if (n === seq.current) setErr(String(e?.message ?? e)); }
    finally { if (n === seq.current) setLoading(false); }
  }, []);

  useEffect(() => { void loadEpics(product); }, [loadEpics, product]);
  useEffect(() => { if (epic) { setData((d) => (d?.epic.key === epic ? d : null)); void load(epic); } }, [epic, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickProduct = (id: string) => {
    if (id === product) return;
    keepProduct(id); setProduct(id);
    seq.current++; // drop an in-flight release of the old product
    setEpic(null); setEpics(null); setData(null); setErr(''); setLoading(false); setTf(NO_FILTER); setBurnOff(new Set());
  };
  // Sync (header / ⌘R / tray) re-reads the release list and the open release
  const synced = useRef(version);
  useEffect(() => {
    if (synced.current === version) return;
    synced.current = version;
    void loadEpics(product); if (epic) void load(epic);
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  // open any release epic by key (one the quarter list misses): it must be in this product's project
  const [keyIn, setKeyIn] = useState('');
  const proj = products.find((p) => p.id === product)?.project ?? '';
  const keyOk = new RegExp(`^${proj}-\\d{1,7}$`).test(keyIn.trim().toUpperCase());
  const openKey = () => {
    const k = keyIn.trim().toUpperCase();
    if (!proj || !new RegExp(`^${proj}-\\d{1,7}$`).test(k)) { setErr(`An epic key in ${proj || 'this product'} looks like ${proj || 'LP'}-1234.`); return; }
    setErr(''); setKeyIn(''); setTf(NO_FILTER); setBurnOff(new Set()); setEpic(k);
  };
  const setPlanning = async (date: string | null) => {
    if (!epic) return;
    try { await api.setReleasePlanningDate(epic, date); await load(epic); } catch (e: any) { setErr(String(e?.message ?? e)); }
  };

  const picker = (
    <div className="row wrap rel-bar" data-nocopy>
      <span className="small muted">Product</span>
      <Select<string> className="rel-product" value={product} onChange={pickProduct} title="Pick a product line"
        options={(products.length ? products : [{ id: product, name: product, project: '' }]).map((p) => ({ value: p.id, label: <span>{p.name} {p.project && <span className="muted small">{p.project}</span>}</span> }))} />
      <span className="small muted">Release</span>
      {epics === null ? <span className="muted small">Loading…</span> : <Select<string> className="rel-pick" value={epic ?? ''} onChange={(k) => { if (!k) { seq.current++; setData(null); setLoading(false); setErr(''); } setEpic(k || null); setTf(NO_FILTER); setBurnOff(new Set()); }} minWidth={320} title="Pick a release epic"
        display={(() => { const e = epics.find((x) => x.key === epic); return e ? <span>{e.summary} <span className="muted small">{e.key}</span></span>
          : epic ? <span>{data?.epic.key === epic ? data.epic.summary : epic} <span className="muted small">{epic} · opened by key</span></span>
          : <span>Release schedule <span className="muted small">this &amp; next month</span></span>; })()}
        options={[{ value: '', label: <span><b>Release schedule</b> <span className="muted small">all products · this &amp; next month (Confluence)</span></span> },
          ...epics.map((e) => ({ value: e.key, label: <EpicOption e={e} />, group: 'Release epics · this quarter' })),
          ...(epic && !epics.some((e) => e.key === epic) ? [{ value: epic, label: <span>{data?.epic.key === epic ? data.epic.summary : epic} <span className="muted small">{epic}</span></span>, group: 'Opened by key' }] : [])]} />}
      <form className="row rel-key" onSubmit={(e) => { e.preventDefault(); openKey(); }} title={`Open any ${proj || ''} release epic by its key, e.g. one outside this quarter`}>
        <input className="narrow-input" placeholder={`${proj || 'LP'}-1234`} value={keyIn} onChange={(e) => setKeyIn(e.target.value)} aria-label="Release epic key" spellCheck={false} />
        <button type="submit" disabled={!keyOk}>Open</button>
      </form>
      {epic && <button type="button" className="link small" onClick={() => { seq.current++; setData(null); setLoading(false); setErr(''); setEpic(null); }} title="Back to the release schedule">← Schedule</button>}
      {data && <span className="muted small"><JiraKey k={data.epic.key} site={site} /> · {data.epic.status}</span>}
      <div className="spacer" />
      {data && <>
        <button type="button" className="auto-layout" onClick={autoLayout} title="Arrange the widgets to fill this window">Auto layout</button>
        <button type="button" className="link small" onClick={resetReleaseLayout} title="Put the widgets back in their default order and widths">Reset layout</button>
      </>}
      {data && <span className="muted small" title={data.fetchedAt}>Fetched {fmtAgo(data.fetchedAt)}</span>}
      {loading && <span className="muted small">Loading from Jira…</span>}
    </div>
  );

  // no release picked: the schedule of every product's releases, this month and next
  if (!epic) return <div className="cap-wrap rel-board">{picker}{err && <div className="banner">{err}</div>}<ReleaseSchedule version={version} /></div>;
  if (!data) return <div className="cap-wrap rel-board">{picker}<div className="empty">{err || 'Loading the release from Jira…'}</div></div>;

  const d = data, c = d.counts;
  const filtering = !!(tf.artifact.length || tf.assignee.length || tf.status.length);
  const shownTasks = d.tasks.filter((t) => (!tf.artifact.length || tf.artifact.includes(t.artifact))
    && (!tf.assignee.length || tf.assignee.includes(t.assigneeId ?? NOBODY))
    && (!tf.status.length || tf.status.includes(t.status)));
  const filtered = shownTasks.length;
  const ck = d.checks ?? null;
  const relLine = d.release.date
    ? `${fmtShort(d.release.date)} (${d.release.version!.name}) · ${d.release.daysTo! >= 0 ? `in ${d.release.daysTo} days` : `${-d.release.daysTo!} days ago`}`
    : 'no dated fix version';
  const headline: Item[] = [
    { text: `${d.epic.summary} (${d.epic.key})` },
    { text: `${d.pctDone ?? 0}% done: ${c.done} of ${c.total} tasks done, ${c.inprogress} in progress, ${c.scheduled} scheduled, ${c.todo} to do` },
    { text: `Remaining ${n1(d.hours.remaining)} h (${n1(d.days.remaining)} d) · ${d.overdue.length} overdue` },
    { text: `Capacity burned ${n1(d.burn.days)} d (${n1(d.burn.hours)} h)${d.burn.pct === null ? '' : `, ${d.burn.pct}% of the estimate`}` },
    { text: `Release date ${relLine}` },
    ...(d.companions ?? []).map((cp) => ({ text: cp.error ? `${cp.name} (${cp.project}): could not read` : `${cp.name} (${cp.project}, sub-project of ${d.epic.key.split('-')[0]}): ${cp.open} open (${cp.inProgress} in progress), ${cp.done} done this quarter — ${cp.byStatus.map((x) => `${x.status} ${x.n}`).join(', ')}` })),
    ...(d.checks ? [{ text: `Security issues: ${d.checks.security.length} with Security = Yes, ${d.checks.securityOpen} open` }, { text: `Customer-reported bugs: ${d.checks.customerBugs.length}, ${d.checks.customerOpen} open` }, ...(d.recentBugs && !d.recentBugs.error ? [{ text: `New customer bugs (last ${d.recentBugs.days} days): ${d.recentBugs.bugs.length}, ${d.recentBugs.notInRelease} open not in the release` }] : []), { text: `Missing fix version: ${d.checks.noFixVersion.length} of ${c.total} epic tasks` }] : []),
  ];

  return (
    <div className="cap-wrap rel-board">
      {picker}
      {err && <div className="banner">{err}</div>}
      {burnOpen && <BurnDrawer d={d} site={site} onClose={() => setBurnOpen(false)} />}
      {d.incomplete && <div className="banner">This epic has more than 100 children: only the first 100 are counted, so every figure below is incomplete.</div>}
      {ck && ck.securityOpen > 0 && (
        <button type="button" className="banner rel-sec-banner" role="alert" onClick={() => goToWidget('security')} title="Go to the Security tickets widget">
          ⚠ {ck.securityOpen} open security ticket{ck.securityOpen === 1 ? '' : 's'} (Security = Yes) in this release <span className="rel-sec-go">Show tickets ↓</span>
        </button>
      )}

      <div data-copy data-copy-list={copyList(headline)}>
        <div className="ov-kpis">
          <div className="ov-kpi">
            <span className="ov-kpi-l">Done</span><span className="ov-kpi-v">{d.pctDone === null ? '—' : `${d.pctDone}%`}</span>
            <span className="ov-kpi-s muted">{c.done} of {c.total} tasks</span>
            <Stack c={c} />
          </div>
          <div className="ov-kpi">
            <span className="ov-kpi-l">Remaining</span><span className="ov-kpi-v">{n1(d.hours.remaining)}<small> h</small></span>
            <span className="ov-kpi-s muted" title={`1 d = 6 h · ${d.days.remainingBy ? `most-loaded: ${d.days.remainingBy}` : ''}`}>
              {n1(d.days.remaining)} d of work · ~{n1(d.days.remainingDuration)} d elapsed</span>
          </div>
          <button type="button" className="ov-kpi rel-kpi-btn" onClick={() => setBurnOpen(true)} title="Capacity burned by each person — open the detail">
            <span className="ov-kpi-l">Capacity burned <span className="rel-kpi-more">by person ›</span></span>
            <span className="ov-kpi-v">{n1(d.burn.days)}<small> d</small></span>
            <span className="ov-kpi-s muted" title="Per task: the time logged, or the estimate it has used up when that is more (a done task uses its whole estimate) · 1 d = 6 h">
              {n1(d.burn.hours)} h{d.burn.pct !== null && <> · {d.burn.pct}% of estimate</>} · {d.burn.people} {d.burn.people === 1 ? 'person' : 'people'}</span>
          </button>
          <div className="ov-kpi">
            <span className="ov-kpi-l">Overdue</span>
            <span className={'ov-kpi-v' + (d.overdue.length ? ' warn-text' : '')}>{d.overdue.length}</span>
            <span className="ov-kpi-s muted">open tasks past their due date</span>
          </div>
          {ck && <button type="button" className={'ov-kpi rel-kpi-btn' + (ck.securityOpen ? ' rel-kpi-warn' : '')} onClick={() => goToWidget('security')}
            title="Tickets with Security = Yes in the release (epic tasks, fix version tickets and sub-projects such as IM) — go to the list">
            <span className="ov-kpi-l">Security issues <span className="rel-kpi-more">list ›</span></span>
            <span className={'ov-kpi-v' + (ck.securityOpen ? ' warn-text' : '')}>{ck.securityOpen ? <>⚠ {ck.securityOpen}</> : ck.security.length}</span>
            <span className="ov-kpi-s muted">{ck.securityOpen ? `open of ${ck.security.length} with Security = Yes` : ck.security.length ? 'all done · Security = Yes' : 'none with Security = Yes'}</span>
          </button>}
          {ck && <button type="button" className={'ov-kpi rel-kpi-btn' + (ck.customerOpen ? ' rel-kpi-warn' : '')} onClick={() => goToWidget('customerBugs')}
            title="Bugs in the release with a linked Zendesk ticket (epic tasks, fix version tickets and sub-projects such as IM) — go to the list">
            <span className="ov-kpi-l">Customer bugs <span className="rel-kpi-more">list ›</span></span>
            <span className={'ov-kpi-v' + (ck.customerOpen ? ' warn-text' : '')}>{ck.customerOpen || ck.customerBugs.length}</span>
            <span className="ov-kpi-s muted">{ck.customerOpen ? `open of ${ck.customerBugs.length} customer-reported` : ck.customerBugs.length ? 'all done · customer-reported' : 'none customer-reported'}</span>
          </button>}
          {d.recentBugs && (() => { const rb = d.recentBugs!; return (
            <button type="button" className={'ov-kpi rel-kpi-btn' + (rb.notInRelease ? ' rel-kpi-warn' : '')} onClick={() => goToWidget('recentBugs')}
              title={`Customer-reported bugs created in ${rb.project} in the last ${rb.days} days, any fix version — go to the list`}>
              <span className="ov-kpi-l">New customer bugs <span className="rel-kpi-more">list ›</span></span>
              <span className={'ov-kpi-v' + (rb.error ? ' muted' : rb.notInRelease ? ' warn-text' : '')}>{rb.error ? '—' : `${rb.bugs.length}${rb.incomplete ? '+' : ''}`}</span>
              <span className={'ov-kpi-s' + (rb.notInRelease ? ' warn-text' : ' muted')}>{rb.error ? 'could not read from Jira'
                : `last ${rb.days} days · ${rb.notInRelease ? `${rb.notInRelease} open not in release` : rb.open ? `${rb.open} open, all in release` : rb.bugs.length ? 'all done' : 'none'}`}</span>
            </button>); })()}
          {(d.companions ?? []).map((cp) => (
            <button key={cp.project} type="button" className={'ov-kpi rel-kpi-btn' + (cp.error ? '' : cp.securityOpen ? ' rel-kpi-warn' : '')} onClick={() => goToWidget('companion-' + cp.project)}
              title={`${cp.name} (${cp.project}) is a sub-project of ${d.epic.key.split('-')[0]}, released with it; it keeps no fix versions, so this is its open tickets and those done since ${cp.since} — go to the list`}>
              <span className="ov-kpi-l">{cp.name} <span className="rel-kpi-more">{cp.project} sub-project ›</span></span>
              <span className={'ov-kpi-v' + (cp.error ? ' muted' : '')}>{cp.error ? '—' : `${cp.open}${cp.incomplete ? '+' : ''}`}</span>
              <span className={'ov-kpi-s' + (cp.securityOpen ? ' warn-text' : ' muted')}>{cp.error ? 'could not read from Jira'
                : `open · ${cp.inProgress} in progress · ${cp.done} done this quarter${cp.securityOpen ? ` · ⚠ ${cp.securityOpen} security` : ''}`}</span>
            </button>
          ))}
          {ck && <button type="button" className={'ov-kpi rel-kpi-btn' + (ck.noFixVersion.length ? ' rel-kpi-warn' : '')} onClick={() => goToWidget('noFix')}
            title="Release epic tasks with no fix version: not counted toward the release date — go to the list">
            <span className="ov-kpi-l">Missing fix version <span className="rel-kpi-more">list ›</span></span>
            <span className={'ov-kpi-v' + (ck.noFixVersion.length ? ' warn-text' : '')}>{ck.noFixVersion.length}</span>
            <span className="ov-kpi-s muted">{ck.noFixVersion.length ? `of ${c.total} epic tasks · ${ck.noFixVersion.filter((t) => t.cat !== 'done').length} open` : 'every epic task has one'}</span>
          </button>}
          <div className="ov-kpi">
            <span className="ov-kpi-l">Release date</span>
            {d.release.date ? <>
              <span className={'ov-kpi-v' + (d.release.daysTo! < 0 && c.done < c.total ? ' warn-text' : '')}>{fmtShort(d.release.date)}</span>
              <span className="ov-kpi-s muted">{d.release.version!.name} · {d.release.daysTo! >= 0 ? `in ${d.release.daysTo} days` : `${-d.release.daysTo!} days ago`}</span>
            </> : <><span className="ov-kpi-v muted">—</span><span className="ov-kpi-s muted">no task has a dated fix version</span></>}
          </div>
        </div>
        <div className="row rel-copy-row" data-nocopy><CopyButton title="Copy the headline as a bullet list" /></div>
      </div>

      {/* above the grid: its widgets are absolutely placed, so anything after it can land among them */}
      <p className="muted small rel-source">Live from Jira: the release epic’s children only (one level). Build numbers and artifacts are read from task summaries. Estimates in hours; days at 6 h a day.</p>
      <Sortable grid units maxCols={4} minCol={280} id={LAYOUT_ID} className="rel-sort" label="widget" items={[
        { key: 'progress', span: 1, node: (
          <Section title="Progress" note={`${c.total} tasks`}>
            <Stack c={c} wide />
            <div className="rel-scroll"><table className="ov-mini rel-tbl"><tbody>
              <tr><td><span className="rel-sw s-done" /> Done</td><td className="num">{c.done}</td></tr>
              <tr><td><span className="rel-sw s-prog" /> In progress</td><td className="num">{c.inprogress}</td></tr>
              <tr><td><span className="rel-sw s-sched" /> Scheduled</td><td className="num">{c.scheduled}</td></tr>
              <tr><td><span className="rel-sw s-todo" /> To do</td><td className="num">{c.todo}</td></tr>
              <tr><td><b>Total</b></td><td className="num"><b>{c.total}</b></td></tr>
            </tbody></table></div>
          </Section>
        ) },
        { key: 'estimate', span: 1, node: (
          <Section title="Overall estimate" note="1 d = 6 h">
            <div className="rel-scroll"><table className="ov-mini rel-tbl"><tbody>
              <tr><td>Estimate</td><td className="num">{n1(d.hours.estimate)} h</td><td className="num muted">{n1(d.days.estimate)} d</td></tr>
              <tr><td>Logged</td><td className="num">{n1(d.hours.logged)} h</td><td className="num muted">{n1(d.hours.logged / 6)} d</td></tr>
              <tr><td>Remaining <span className="muted small">(open tasks)</span></td><td className="num">{n1(d.hours.remaining)} h</td><td className="num muted">{n1(d.days.remaining)} d</td></tr>
              <tr><td title="People work in parallel: the duration follows the most-loaded assignee, not the sum">Duration <span className="muted small">most-loaded person</span></td>
                <td className="num">{n1(d.days.duration)} d</td><td className="num muted small">{d.days.durationBy ?? ''}</td></tr>
              <tr><td>Remaining duration</td><td className="num">{n1(d.days.remainingDuration)} d</td><td className="num muted small">{d.days.remainingBy ?? ''}</td></tr>
              <tr><td>Tasks without estimate</td><td className={'num' + (d.hours.withoutEstimate ? ' warn-text' : '')}>{d.hours.withoutEstimate}</td><td /></tr>
            </tbody></table></div>
          </Section>
        ) },
        { key: 'artifacts', span: 1, node: (
          <Section title="Artifact build status" note="artifact from words in the summary; first matching rule wins">
            <div className="rel-arts">
              {d.artifacts.filter((a) => a.state !== 'none' || a.artifact !== 'Other release tasks').map((a) => (
                <div key={a.artifact} className={'rel-art st-' + a.state}>
                  <div className="rel-art-h"><b>{a.artifact}</b><span className={'rel-state st-' + a.state}>{STATE[a.state]}</span></div>
                  {a.counts.total > 0 ? <>
                    <Stack c={a.counts} />
                    <div className="small">{a.counts.done}/{a.counts.total} done{a.counts.inprogress ? ` · ${a.counts.inprogress} in progress` : ''}{a.counts.scheduled ? ` · ${a.counts.scheduled} scheduled` : ''}</div>
                    <div className="small muted">{a.latestBuild === null ? 'No build yet' : `Latest build: Build-${a.latestBuild}`}</div>
                  </> : <div className="small muted">none yet</div>}
                </div>
              ))}
            </div>
          </Section>
        ) },
        { key: 'builds', span: 1, node: (
          <Section title="Builds triggered" note="highest [Build-N] in a summary; no tag counts as Build-1">
            <div className="rel-big"><b>{d.builds.triggered ?? '—'}</b> {d.builds.triggered !== null && <span className="muted">builds</span>}</div>
            {d.builds.rows.length > 0 ? (
              <div className="rel-scroll"><table className="ov-mini rel-tbl">
                <thead><tr><th>Build</th><th className="num">Tasks</th><th className="num">Done</th><th>Artifacts</th></tr></thead>
                <tbody>
                  {d.builds.rows.map((b) => (
                    <tr key={b.build}><td title={b.keys.join(', ')}>Build-{b.build}</td><td className="num">{b.tasks}</td>
                      <td className="num">{b.done}<span className="muted">/{b.tasks}</span></td><td className="small">{b.artifacts.join(', ')}</td></tr>
                  ))}
                </tbody>
              </table></div>
            ) : <p className="muted small">No task carries a [Build-N] tag.</p>}
            {d.builds.untagged.length > 0 && <p className="muted small">{d.builds.untagged.length} without a build tag, counted as Build-1: <Keys keys={d.builds.untagged} site={site} max={6} /></p>}
          </Section>
        ) },
        { key: 'scope', span: 4, node: (
          <Section title="Scope added" note={d.planning.day ? `after planning day ${fmtShort(d.planning.day)}` : 'no planning day'}>
            <div className="rel-big"><b>{d.scopeAdded.tasks}</b> {d.scopeAdded.tasks === 1 ? 'task' : 'tasks'} <span className="muted">· {n1(d.scopeAdded.hours)} h ({n1(d.scopeAdded.days)} d)</span></div>
            <div className="row wrap small" data-nocopy>
              <label className="muted" htmlFor="rel-plan">Planning date</label>
              <input id="rel-plan" type="date" value={d.planning.manual ?? ''} onChange={(e) => void setPlanning(e.target.value || null)} />
              {d.planning.manual ? <button type="button" className="link" onClick={() => void setPlanning(null)}>Use inferred ({d.planning.inferred ? fmtShort(d.planning.inferred) : '—'})</button>
                : <span className="muted">inferred: {d.planning.inferred ? fmtShort(d.planning.inferred) : '—'} (the day most tasks were created)</span>}
            </div>
            {d.scopeAdded.rows.length > 0 && (
              <div className="rel-scroll"><table className="ov-mini rel-tbl"><tbody>
                {d.scopeAdded.rows.map((r) => (
                  <tr key={r.key}><td><JiraKey k={r.key} site={site} /></td><td className="rel-sum" title={r.summary}>{r.summary}</td>
                    <td className="muted small">{fmtShort(r.created)}</td><td className="num">{r.estimateH === null ? <span className="muted">—</span> : `${n1(r.estimateH)} h`}</td></tr>
                ))}
              </tbody></table></div>
            )}
          </Section>
        ) },
        { key: 'assignees', span: 2, node: (
          <Section title="Progress by assignee">
            <div className="rel-scroll"><table className="ov-mini rel-tbl">
              <thead><tr><th>Assignee</th><th /><th className="num">Done</th><th className="num">In prog.</th><th className="num">Sched.</th><th className="num">To do</th><th className="num" title="Remaining estimate of open tasks">Left</th></tr></thead>
              <tbody>
                {d.assignees.map((a) => (
                  <tr key={a.accountId ?? '-'}><td className={a.accountId ? '' : 'muted'}>{a.name}</td><td className="rel-bar-cell"><Stack c={a} /></td>
                    <td className="num">{a.done}</td><td className="num">{a.inprogress}</td><td className="num">{a.scheduled}</td><td className="num">{a.todo}</td>
                    <td className="num">{n1(a.remainingH)} h <span className="muted small">{n1(a.remainingD)} d</span></td></tr>
                ))}
              </tbody>
            </table></div>
          </Section>
        ) },
        { key: 'overdue', span: 2, node: (
          <Section title="Overdue" note="open tasks whose due date is before today">
            {d.overdue.length ? (
              <div className="rel-scroll"><table className="ov-mini rel-tbl"><tbody>
                {d.overdue.map((t) => (
                  <tr key={t.key}><td><JiraKey k={t.key} site={site} /></td><td className="rel-sum" title={t.summary}>{t.summary}</td>
                    <td className="small">{t.assigneeName ?? <span className="muted">Unassigned</span>}</td>
                    <td className="num warn-text small">{fmtShort(t.dueDate)} · {t.daysLate} d late</td></tr>
                ))}
              </tbody></table></div>
            ) : <p className="muted small">Nothing overdue.</p>}
          </Section>
        ) },
        { key: 'burn', span: 4, node: (
          <Section title="Capacity burned by assignee" note="hours logged against each person’s original estimate · 1 d = 6 h">
            {(() => {
              const idOf = (a: { accountId: string | null }) => a.accountId ?? NOBODY;
              const rows = [...d.assignees].sort((a, b) => b.loggedH - a.loggedH || b.estimateH - a.estimateH);
              const picked = rows.filter((a) => !burnOff.has(idOf(a)));
              const allOn = picked.length === rows.length, noneOn = picked.length === 0;
              const toggle = (id: string) => setBurnOff((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });
              const tot = picked.reduce((t, a) => ({ est: t.est + a.estimateH, log: t.log + a.loggedH, rem: t.rem + a.remainingH }), { est: 0, log: 0, rem: 0 });
              const scale = Math.max(0.01, ...rows.map((a) => Math.max(a.estimateH, a.loggedH + a.remainingH)));
              const pctOf = (x: number, of: number) => (of > 0 ? `${Math.round((x / of) * 100)}%` : '—');
              const delta = (log: number, rem: number, est: number) => {
                const x = Math.round((log + rem - est) * 10) / 10;
                return est <= 0 ? <span className="muted">no estimate</span>
                  : Math.abs(x) < 0.05 ? <span className="muted">on estimate</span>
                  : <span className={x > 0 ? 'warn-text' : 'ok-text'}>{x > 0 ? '+' : '−'}{n1(Math.abs(x))} h</span>;
              };
              return (
                <div className="rel-scroll"><table className="ov-mini rel-tbl rel-burn">
                  <thead><tr>
                    <th className="rel-chk" data-nocopy><input type="checkbox" aria-label="Include everyone" checked={allOn}
                      ref={(el) => { if (el) el.indeterminate = !allOn && !noneOn; }}
                      onChange={() => setBurnOff(allOn ? new Set(rows.map(idOf)) : new Set())} /></th>
                    <th>Assignee</th><th className="rel-burn-bar-h" /><th className="num">Logged</th><th className="num">Estimate</th><th className="num" title="Logged ÷ original estimate">Burned</th><th className="num" title="Remaining estimate on open tasks">Remaining</th>
                    <th className="num" title="Logged + remaining, compared with the original estimate">Forecast vs est.</th></tr></thead>
                  <tbody>
                    {rows.map((a) => {
                      const on = !burnOff.has(idOf(a));
                      return (
                      <tr key={idOf(a)} className={on ? '' : 'rel-off'} data-nocopy={on ? undefined : true}>
                        <td className="rel-chk"><input type="checkbox" checked={on} onChange={() => toggle(idOf(a))} aria-label={`Include ${a.name}`} /></td>
                        <td className={a.accountId ? '' : 'muted'}><label className="rel-chk-name" onClick={() => toggle(idOf(a))}>{a.name}</label></td>
                        <td className="rel-burn-bar-c">
                          <div className="rel-burn-track" role="img" aria-label={`${n1(a.loggedH)} h logged, ${n1(a.remainingH)} h remaining, ${n1(a.estimateH)} h estimated`}
                            title={`Logged ${n1(a.loggedH)} h · remaining ${n1(a.remainingH)} h · estimate ${n1(a.estimateH)} h (tick)`}>
                            <span className={'b-log' + (a.estimateH > 0 && a.loggedH > a.estimateH ? ' over' : '')} style={{ width: `${(a.loggedH / scale) * 100}%` }} />
                            <span className="b-rem" style={{ width: `${(a.remainingH / scale) * 100}%` }} />
                            {a.estimateH > 0 && <span className="b-tick" style={{ left: `${Math.min(100, (a.estimateH / scale) * 100)}%` }} />}
                          </div>
                        </td>
                        <td className="num">{n1(a.loggedH)} h <span className="muted small">{n1(a.loggedD)} d</span></td>
                        <td className="num">{n1(a.estimateH)} h <span className="muted small">{n1(a.estimateD)} d</span></td>
                        <td className={'num' + (a.estimateH > 0 && a.loggedH > a.estimateH ? ' warn-text' : '')}>{pctOf(a.loggedH, a.estimateH)}</td>
                        <td className="num">{n1(a.remainingH)} h</td>
                        <td className="num small">{delta(a.loggedH, a.remainingH, a.estimateH)}</td>
                      </tr>
                      );
                    })}
                    <tr className="rel-total">
                      <td data-nocopy /><td><b>{allOn ? 'Total' : `Selected (${picked.length} of ${rows.length})`}</b></td><td />
                      <td className="num"><b>{n1(tot.log)} h</b> <span className="muted small">{n1(tot.log / 6)} d</span></td>
                      <td className="num"><b>{n1(tot.est)} h</b> <span className="muted small">{n1(tot.est / 6)} d</span></td>
                      <td className="num"><b>{pctOf(tot.log, tot.est)}</b></td>
                      <td className="num"><b>{n1(tot.rem)} h</b></td>
                      <td className="num small">{delta(tot.log, tot.rem, tot.est)}</td>
                    </tr>
                  </tbody>
                </table></div>
              );
            })()}
            <div className="row wrap small muted rel-legend" data-nocopy>
              <span><span className="rel-sw b-log" /> logged</span><span><span className="rel-sw b-rem" /> remaining</span><span><span className="rel-sw b-tick-sw" /> original estimate</span>
              <span><span className="rel-sw b-log over" /> logged beyond estimate</span>
            </div>
          </Section>
        ) },
        ...(ck ? [
        ...(d.companions ?? []).map((cp) => ({ key: 'companion-' + cp.project, span: 4, node: (
          <Section title={`${cp.name} (${cp.project}) — ticket status`}
            note={`sub-project of ${d.epic.key.split('-')[0]}, released with it · no fix versions, so open tickets + those done since ${fmtShort(cp.since)}${cp.error ? '' : ` · ${cp.open} open · ${cp.inProgress} in progress · ${cp.done} done${cp.bugsOpen ? ` · ${cp.bugsOpen} open bug${cp.bugsOpen === 1 ? '' : 's'}` : ''}${cp.incomplete ? ` · first ${cp.tickets.length}` : ''}`}`}>
            <CompanionStatus c={cp} site={site} />
          </Section>
        ) })),
        { key: 'security', span: 4, node: (
          <Section title="Security tickets" note={`Security = Yes · ${ck.security.length} in the release${ck.securityOpen ? ` · ${ck.securityOpen} open` : ' · all done'} · epic tasks + fix version ${d.outside.version ?? '(unknown)'}`}>
            {ck.securityOpen > 0 && <p className="warn-text small"><b>⚠ {ck.securityOpen} still open.</b> Security fixes should be done and verified before the release ships.</p>}
            <CheckList rows={ck.security} site={site} warnOpen empty="No ticket in this release has Security = Yes." />
          </Section>
        ) },
        { key: 'customerBugs', span: 4, node: (
          <Section title="Customer-reported bugs" note={`bugs with a linked Zendesk ticket · ${ck.customerBugs.length} in the release${ck.customerOpen ? ` · ${ck.customerOpen} open` : ''}`}>
            <CheckList rows={ck.customerBugs} site={site} warnOpen extra={(t) => t.zendesk} empty="No customer-reported bug in this release." />
          </Section>
        ) },
        ...(d.recentBugs ? [{ key: 'recentBugs', span: 4, node: (() => { const rb = d.recentBugs!; return (
          <Section title={`New customer-reported bugs — last ${rb.days} days`}
            note={`${rb.project} · bugs with a linked Zendesk ticket created in the last ${rb.days} days, any fix version · ${rb.bugs.length}${rb.incomplete ? '+ (newest 100)' : ''}${rb.open ? ` · ${rb.open} open` : ''}${rb.notInRelease ? ` · ${rb.notInRelease} open not in ${d.outside.version ?? 'this release'}` : ''}`}>
            {rb.error ? <p className="warn-text small">Could not read them: {rb.error}</p>
              : !rb.bugs.length ? <p className="muted small">No customer-reported bug created in {rb.project} in the last {rb.days} days.</p>
              : <div className="rel-scroll"><table className="ov-mini rel-tbl rel-check">
                  <thead><tr><th>Created</th><th>Key</th><th>Summary</th><th>Severity</th><th className="num">Zendesk</th><th>Fix version</th><th>Assignee</th><th>Status</th></tr></thead>
                  <tbody>{rb.bugs.map((t) => (
                    <tr key={t.key} className={t.cat !== 'done' && !t.inRelease ? 'rel-check-warn' : undefined}>
                      <td className="small nowrap">{t.created ? fmtShort(t.created.slice(0, 10)) : '—'}</td>
                      <td><JiraKey k={t.key} site={site} />{t.security && <span className="rel-tag-sec" title="Security = Yes">security</span>}</td>
                      <td className="rel-sum" title={t.summary}>{t.summary}</td>
                      <td className={'small' + (/sev-?[01]/i.test(t.severity ?? '') && t.cat !== 'done' ? ' warn-text' : '')}>{t.severity ?? <span className="muted">—</span>}</td>
                      <td className="num small">{t.zendesk}</td>
                      <td className="small">{t.inRelease === null ? <span className="muted" title={`${t.companion} is a sub-project of ${d.epic.key.split('-')[0]}, released with it; it has no fix versions`}>{t.companion} sub-project</span>
                        : t.inRelease ? <span className="rel-tag-in" title={`In this release's fix version ${d.outside.version}`}>✓ {d.outside.version}</span>
                        : t.fixVersions.length ? <span title="Fix version is another release">{t.fixVersions.join(', ')}</span>
                        : <span className={t.cat !== 'done' ? 'warn-text' : 'muted'}>none</span>}</td>
                      <td className="small">{t.assigneeName ?? <span className="muted">Unassigned</span>}</td>
                      <td><Cat c={t.cat} />{t.status && t.status.toLowerCase() !== CAT[t.cat].toLowerCase() && <div className="muted small">{t.status}</div>}</td>
                    </tr>
                  ))}</tbody>
                </table></div>}
            {site && <p className="small"><a href="#" className="jira-link" onClick={(e) => { e.preventDefault(); void tiny.app.shell.open(`https://${site}/issues/?jql=${encodeURIComponent(rb.jql + ' ORDER BY created DESC')}`).catch(() => {}); }}>Open this list in Jira ›</a>
              <span className="muted"> · highlighted: open and not in this release’s fix version</span></p>}
          </Section>
        ); })() }] : []),
        { key: 'noFix', span: 4, node: (
          <Section title="Missing fix version" note={`release epic tasks with no fix version · ${ck.noFixVersion.length} of ${c.total} · not counted toward the release date`}>
            <CheckList rows={ck.noFixVersion} site={site} empty="Every task in the epic has a fix version." />
          </Section>
        ) },
        ] : []),
        { key: 'outside', span: 4, node: (
          <Section title="Outside the epic" collapsible
            note={d.outside.version
              ? `fix version ${d.outside.version} · ${d.outside.counts.total} issues: ${catLine(d.outside.counts)}${d.outside.incomplete ? ' (first 200)' : ''}`
              : 'needs a dated fix version on the tasks'}>
            {d.outside.version ? <>
              <div className="row wrap small rel-out-counts">
                <span><b>{d.outside.counts.total}</b> issues</span>
                <span><span className="rel-sw s-done" /> {d.outside.counts.done} done</span>
                <span><span className="rel-sw s-prog" /> {d.outside.counts.inprogress} in progress</span>
                {d.outside.counts.scheduled > 0 && <span><span className="rel-sw s-sched" /> {d.outside.counts.scheduled} scheduled</span>}
                <span><span className="rel-sw s-todo" /> {d.outside.counts.todo} to do</span>
                {d.outside.incomplete && <span className="warn-text">first 200 only</span>}
              </div>
              {d.outside.tickets.length > 0 && (
                <div className="rel-scroll"><table className="ov-mini rel-tbl"><tbody>
                  {d.outside.tickets.map((t) => (
                    <tr key={t.key}><td><JiraKey k={t.key} site={site} /></td><td className="small muted">{t.type}</td><td className="rel-sum" title={t.summary}>{t.summary}</td>
                      <td className="small">{t.assigneeName ?? <span className="muted">Unassigned</span>}</td><td><Cat c={t.cat} /></td></tr>
                  ))}
                </tbody></table></div>
              )}
            </> : <p className="muted small">No task in the epic has a fix version with a release date, so the release’s version is unknown.</p>}
          </Section>
        ) },
        { key: 'conventions', span: 4, node: (
          <Section title="Jira conventions" note="tickets that skew the figures above">
            <div className="rel-scroll"><table className="ov-mini rel-tbl">
              <thead><tr><th>#</th><th>Gap</th><th className="num">Tasks</th><th>Tickets</th><th>Effect</th></tr></thead>
              <tbody>
                {GAPS.map((g) => {
                  const keys = d.gaps[g.id];
                  return (
                    <tr key={g.id} className={keys.length ? '' : 'muted'}><td className="muted">{g.conv}</td><td>{g.label}</td>
                      <td className={'num' + (keys.length ? ' warn-text' : '')}>{keys.length}</td>
                      <td className="small">{keys.length ? <Keys keys={keys} site={site} max={8} /> : '—'}</td><td className="small muted">{g.effect}</td></tr>
                  );
                })}
              </tbody>
            </table></div>
          </Section>
        ) },
        { key: 'tasks', span: 4, node: (
          <Section title="Tasks" note={`${c.inprogress} in progress · ${c.scheduled ? `${c.scheduled} scheduled · ` : ''}${c.todo} to do · ${c.done} done`}>
            <div className="row wrap rel-filters" data-nocopy>
              <MultiSelect label="Artifact" value={tf.artifact} onChange={(artifact) => setTf({ ...tf, artifact })}
                options={d.artifacts.filter((a) => a.counts.total > 0).map((a) => ({ value: a.artifact, label: a.artifact, hint: String(a.counts.total) }))} />
              <MultiSelect label="Assignee" search value={tf.assignee} onChange={(assignee) => setTf({ ...tf, assignee })}
                options={d.assignees.map((a) => ({ value: a.accountId ?? NOBODY, label: a.name, hint: String(a.total) }))} />
              <MultiSelect label="Status" value={tf.status} onChange={(status) => {
                  setTf({ ...tf, status });
                  // picking statuses opens their groups (Done too); clearing goes back to Done collapsed
                  setClosedGroups(new Set(status.length ? [] : ['done']));
                }}
                options={CAT_ORDER.flatMap((cat) => [...new Set(d.tasks.filter((t) => t.cat === cat).map((t) => t.status))].sort()
                  .map((st) => ({ value: st, label: st, group: CAT[cat], hint: String(d.tasks.filter((t) => t.status === st).length) })))} />
              {filtered < c.total && <>
                <span className="muted small">{filtered} of {c.total} tasks</span>
                <button type="button" className="link small" onClick={() => { setTf(NO_FILTER); setClosedGroups(new Set(['done'])); }}>Clear filters</button>
              </>}
            </div>
            <div className="rel-scroll"><table className="ov-mini rel-tbl rel-tasks">
              <thead><tr><th>Key</th><th>Summary</th><th>Artifact</th><th>Build</th><th>Assignee</th><th>Due</th><th className="num">Est.</th><th className="num">Left</th><th>State</th></tr></thead>
              {CAT_ORDER.map((cat) => {
                const rows = shownTasks.filter((t) => t.cat === cat);
                if (filtering && !rows.length) return null;
                const open = !closedGroups.has(cat);
                return (
                  <tbody key={cat}>
                    <tr className="rel-group" onClick={() => toggleGroup(cat)} aria-expanded={open}>
                      <td colSpan={9}><span className="caret" aria-hidden="true">{open ? '▾' : '▸'}</span> <span className={'rel-cat ' + cat}>{CAT[cat]}</span> <span className="muted small">{rows.length}</span></td>
                    </tr>
                    {open && rows.map((t) => (
                      <tr key={t.key}><td><JiraKey k={t.key} site={site} /></td><td className="rel-sum" title={t.summary}>{t.summary}</td>
                        <td className="small">{t.artifact}</td><td className="small">{t.buildDefault ? <span className="muted" title="No [Build-N] tag in the summary: counted as Build-1">1</span> : t.builds.join(', ')}</td>
                        <td className="small">{t.assigneeName ?? <span className="muted">Unassigned</span>}</td>
                        <td className={'small' + (t.cat !== 'done' && t.dueDate && t.dueDate < d.today ? ' warn-text' : '')}>{t.dueDate ? fmtShort(t.dueDate) : <span className="muted">—</span>}</td>
                        <td className="num small">{t.origSec === null ? <span className="muted">—</span> : `${n1(t.origSec / 3600)} h`}</td>
                        <td className="num small">{t.cat === 'done' ? <span className="muted">—</span> : `${n1((t.remSec ?? 0) / 3600)} h`}</td>
                        <td><Cat c={t.cat} />{t.status && t.status.toLowerCase() !== CAT[t.cat].toLowerCase() && <div className="muted small">{t.status}</div>}</td></tr>
                    ))}
                    {open && !rows.length && <tr><td colSpan={9} className="muted small">None.</td></tr>}
                  </tbody>
                );
              })}
              {filtering && !filtered && <tbody><tr><td colSpan={9} className="muted small">No task matches these filters.</td></tr></tbody>}
            </table></div>
          </Section>
        ) },
      ]} />
    </div>
  );
}
