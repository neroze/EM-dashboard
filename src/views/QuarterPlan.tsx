// Quarter plan: does the work estimated for a quarter fit the team's real
// capacity — per project and per person. Planner-made projects with linked
// Jira epics and members at an allocation %; capacity from BambooHR leave
// (approved + pending), estimates from Jira with a manual fallback.
// Rules live in backend/domain/quarterPlan.ts. Leave is shown as days and
// dates only — never the type.
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { ProjectGraph } from '../components/ProjectGraph.tsx';
import { planApi, type EstimateChange, type PersonFit, type PlanFlag, type PlanSettings, type ProjectFit, type QuarterPlanData, type Risk } from '../api.ts';
import { Select } from '../components/Select.tsx';
import { fmtRange, fmtShort, leaveRanges } from '../format.ts';
import { holdPosition, restorePosition } from '../scrollAnchor.ts';
import { TeamTag } from '../components/TeamColor.tsx';
import { useUi } from '../state/filters.ts';
import { ShotButton } from '../components/ShotButton.tsx';

const QUARTER_KEY = 'leave-radar.quarter-plan.quarter';
const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
// a ratio that rounds to 100% but isn't exactly 100% keeps a decimal, so it never reads as 100% beside "Under capacity"
const pct = (x: number | null) => {
  if (x === null) return 'no capacity';
  const v = x * 100;
  return Math.round(v) === 100 && Math.abs(v - 100) > 0.001 ? `${(Math.trunc(v * 10) / 10 === 100 ? v.toFixed(2) : (Math.trunc(v * 10) / 10).toFixed(1))}%` : `${Math.round(v)}%`;
};
const qLabel = (q: string) => { const m = /^(\d{4})-Q([1-4])$/.exec(q); return m ? `Q${m[2]} ${m[1]}` : q; };
// the plan reads from the capacity side: how much of the estimate the capacity covers (= 1 ÷ load)
const RISK_WORD: Record<Risk, string> = { green: 'Covered', amber: 'Nearly covered', red: 'Under capacity' };
/** capacity ÷ estimate, from a load (estimate ÷ capacity): no capacity covers 0%; no work: null */
const coverOf = (load: number | null): number | null => (load === null ? 0 : load <= 0 ? null : 1 / load);
const cov = (load: number | null) => { const c = coverOf(load); return c === null ? '—' : pct(c); };
type FitLike = Pick<ProjectFit, 'risk' | 'load' | 'members' | 'estimateSource' | 'gap'>;
/** the risk's word for a project: no estimate is nothing to measure yet; work but no capacity is a staffing gap, not over-commitment */
const fitWord = (p: FitLike) =>
  p.estimateSource === null ? 'No estimate' : p.load === null ? (p.members.length ? 'No capacity' : 'Unstaffed')
    : p.risk === 'red' ? `Under capacity · ${n(Math.abs(p.gap))} d short` : RISK_WORD[p.risk];
const fitTip = (p: FitLike) =>
  p.estimateSource === null ? 'No estimate yet: link an estimated epic or enter a high-level estimate'
    : p.load === null ? (p.members.length ? 'Has work, but its members have no capacity this quarter' : 'Has work, but no one is assigned: add members')
    : `Capacity covers ${cov(p.load)} of the estimate${p.gap < 0 ? ` — ${n(Math.abs(p.gap))} d still to schedule` : ` — ${n(p.gap)} d to spare`}`;
const FLAG_ICON: Record<PlanFlag['kind'], string> = {
  'over-capacity': '■', unstaffed: '○', 'at-risk': '▲', unestimated: '?', 'over-allocated': '%', 'sprint-dip': '↓', 'estimate-change': 'Δ',
};
const FLAG_WORD: Record<PlanFlag['kind'], string> = {
  'over-capacity': 'Under capacity', unstaffed: 'Unstaffed', 'at-risk': 'Nearly covered', unestimated: 'Unestimated epic', 'over-allocated': 'Over-allocated member',
  'sprint-dip': 'Sprint dip', 'estimate-change': 'Estimate change',
};
function readQuarter(): string | null { try { return localStorage.getItem(QUARTER_KEY); } catch { return null; } }
function keepQuarter(q: string) { try { localStorage.setItem(QUARTER_KEY, q); } catch { /* not remembered */ } }

/** `load` given: the badge shows the coverage it means */
function RiskBadge({ risk, load, word, tip }: { risk: Risk; load?: number | null; word?: string; tip?: string }) {
  return <span className={'band ' + risk} title={tip ?? word ?? RISK_WORD[risk]}>{load !== undefined ? cov(load) : word ?? RISK_WORD[risk]}</span>;
}
function FitBadge({ p, load }: { p: ProjectFit; load?: boolean }) {
  if (p.estimateSource === null) return <span className="band grey" title={fitTip(p)}>{fitWord(p)}</span>;
  return <RiskBadge risk={p.risk} load={load && p.load !== null ? p.load : undefined} word={fitWord(p)} tip={fitTip(p)} />;
}
/** gap and coverage mean nothing without an estimate */
const gapCell = (p: ProjectFit) => (p.estimateSource === null ? <span className="muted">—</span> : <>{p.gap > 0 ? '+' : ''}{n(p.gap)} d</>);
const coverCell = (p: ProjectFit) => (p.estimateSource === null ? <span className="muted" title={fitTip(p)}>—</span> : <span title={fitTip(p)}>{cov(p.load)}</span>);

function JiraKey({ k, site }: { k: string; site: string | null }) {
  if (!site) return <>{k}</>;
  const u = `https://${site}/browse/${encodeURIComponent(k)}`;
  return <a href={u} className="jira-link" title={`Open ${k} in Jira`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void tiny.app.shell.open(u).catch(() => {}); }}>{k}</a>;
}

/** a number that saves on Enter / blur (empty = cleared) */
function NumField({ value, onSave, label, suffix, width = 64, min = 0, max, step = 'any', placeholder }: {
  value: number | null; onSave: (v: number | null) => Promise<unknown> | void; label: string; suffix?: string; width?: number; min?: number; max?: number; step?: string; placeholder?: string;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  useEffect(() => setText(value === null ? '' : String(value)), [value]);
  const commit = (el: HTMLInputElement) => {
    const t = text.trim();
    const v = t === '' ? null : Number(t);
    if (v === value || (v !== null && !Number.isFinite(v))) { setText(value === null ? '' : String(value)); return; }
    holdPosition(el); // the reload re-sorts rows / reflows above: keep this field where it is
    void onSave(v);
  };
  return (
    <span className="qp-num">
      <input type="number" aria-label={label} title={label} style={{ width }} min={min} max={max} step={step} placeholder={placeholder}
        data-anchor={'num:' + label} value={text} onChange={(e) => setText(e.target.value)} onBlur={(e) => commit(e.currentTarget)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); } if (e.key === 'Escape') { setText(value === null ? '' : String(value)); } }} />
      {suffix && <span className="muted small">{suffix}</span>}
    </span>
  );
}

function Card({ value, label, sub, risk }: { value: ReactNode; label: string; sub?: ReactNode; risk?: Risk }) {
  return (
    <div className={'card' + (risk ? ' qp-card-' + risk : '')}>
      <div className="card-n">{value}</div>
      <div className="card-l">{label}</div>
      {sub && <div className="muted small">{sub}</div>}
    </div>
  );
}

function SettingsPanel({ s, onSave }: { s: PlanSettings; onSave: (p: Partial<PlanSettings>) => Promise<void> }) {
  return (
    <div className="qp-settings">
      <label>Working days per sprint <NumField label="Working days per sprint" value={s.daysPerSprint} min={1} max={30} onSave={(v) => onSave({ daysPerSprint: v ?? undefined })} /></label>
      <label>Focus factor <NumField label="Focus factor" value={Math.round(s.focus * 100)} suffix="%" min={5} max={100} onSave={(v) => onSave({ focus: v === null ? undefined : v / 100 })} /></label>
      <label title="Load = estimate ÷ capacity. Green below 90% load = capacity covers over 111% of the estimate">Green below <NumField label="Green below" value={Math.round(s.greenBelow * 100)} suffix="%" onSave={(v) => onSave({ greenBelow: v === null ? undefined : v / 100 })} /></label>
      <label title="Load = estimate ÷ capacity. Red above 100% load = capacity covers less than the estimate">Red above <NumField label="Red above" value={Math.round(s.redAbove * 100)} suffix="%" onSave={(v) => onSave({ redAbove: v === null ? undefined : v / 100 })} /></label>
      <label>Capacity cap per person <NumField label="Capacity cap per person" value={s.capDays} suffix="d" min={1} max={1000} onSave={(v) => onSave({ capDays: v ?? undefined })} /></label>
      <label>Sprint dip over <NumField label="Sprint dip threshold" value={Math.round(s.dipPct * 100)} suffix="%" min={1} max={100} onSave={(v) => onSave({ dipPct: v === null ? undefined : v / 100 })} /></label>
      <span className="muted small">
        {n(s.daysPerSprint)} days × {Math.round(s.focus * 100)}% focus = {n(s.daysPerSprint * s.focus)} focus days a sprint. Sprints per quarter come from the sprint calendar.
        Public holidays are not taken out; leave (approved and pending, not work from home) is.
      </span>
    </div>
  );
}

/** the Project fit table's totals: sums, and coverage / risk over the summed estimate and project capacity */
function FitTotals({ projects, s }: { projects: ProjectFit[]; s: PlanSettings }) {
  const sum = (f: (p: ProjectFit) => number) => Math.round(projects.reduce((a, p) => a + f(p), 0) * 100) / 100;
  const estimate = sum((p) => p.estimate), capacity = sum((p) => p.capacity), gap = Math.round((capacity - estimate) * 100) / 100;
  const epics = sum((p) => p.epicCount), unest = sum((p) => p.unestimated);
  const jira = sum((p) => p.jiraEstimate), manual = sum((p) => p.manualEstimate), high = sum((p) => (p.highLevelInUse ? p.estimate : 0));
  const members = new Set(projects.flatMap((p) => p.members.map((m) => m.personId))).size;
  const load = estimate <= 0 ? 0 : capacity <= 0 ? null : estimate / capacity;
  const risk: Risk = load === null ? 'red' : load < s.greenBelow ? 'green' : load <= s.redAbove ? 'amber' : 'red';
  return (
    <tfoot>
      <tr>
        <td>Total <span className="muted small">{projects.length} projects · {members} member{members === 1 ? '' : 's'}</span></td>
        <td className="num">{epics}{unest > 0 && <span className="warn-text small"> ({unest} unestimated)</span>}</td>
        <td className="num">{n(estimate)} d<div className="muted small">Jira {n(jira)} · Manual {n(manual)}{high > 0 && ` · High-level ${n(high)}`}</div></td>
        <td className="num">{n(capacity)} d</td>
        <td className={'num' + (gap < 0 ? ' warn-text' : '')}>{gap > 0 ? '+' : ''}{n(gap)} d</td>
        <td className="num" title="Total project capacity ÷ total estimate (the summary's overall coverage uses everyone's actual capacity instead)">{cov(load)}</td>
        <td><RiskBadge risk={risk} word={risk === 'red' ? `Under capacity · ${n(Math.abs(gap))} d short` : undefined} /></td>
      </tr>
    </tfoot>
  );
}

// ---- project colours: one per project, kept by the quarter's project order (a filter never repaints one) ----
const PROJECT_HUES = ['#257de0', '#f47230', '#00a888', '#d28e05', '#e24d8b', '#7b4bc4', '#0f9bb5', '#9a6b3f', '#6b8e23', '#5b6b8c'];
const projectColour = (data: QuarterPlanData, id: string) => {
  const i = data.projects.findIndex((p) => p.id === id);
  return i < 0 ? 'var(--muted)' : PROJECT_HUES[i % PROJECT_HUES.length];
};
/** a project's colour swatch, beside its name */
function ProjDot({ c }: { c: string }) {
  return <i className="qp-pdot" style={{ background: c }} aria-hidden="true" />;
}

function ProjectDetail({ p, data, act, onClose }: { p: ProjectFit; data: QuarterPlanData; act: (f: () => Promise<unknown>) => Promise<void>; onClose: () => void }) {
  const [epicKey, setEpicKey] = useState('');
  const [person, setPerson] = useState('');
  const [newPct, setNewPct] = useState('50');
  const [name, setName] = useState(p.name);
  useEffect(() => setName(p.name), [p.name]);
  const onIt = new Set(p.members.map((m) => m.personId));
  const choices = data.roster.filter((r) => !onIt.has(r.id));
  const allocOf = useMemo(() => new Map(data.people.map((x) => [x.id, x.allocPct])), [data.people]);
  const link = () => act(async () => { const r = await planApi.linkEpic(p.id, epicKey); setEpicKey(''); return r; });
  const add = () => act(async () => { await planApi.setMember(p.id, person, Number(newPct)); setPerson(''); });

  return (
    <div className="qp-detail">
      <div className="qp-drawer-head">
        <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Project name" className="qp-name-input"
          onBlur={() => { if (name.trim() && name.trim() !== p.name) void act(() => planApi.saveProject({ id: p.id, name })); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        <ShotButton within=".qp-drawer" what="this panel" compact />
        <button type="button" className="qp-drawer-x" onClick={onClose} aria-label="Close project details" title="Close (Esc)">×</button>
      </div>
      <div className="qp-drawer-stats">
        <div><b>{p.estimateSource === null ? '—' : `${n(p.estimate)} d`}</b><span>Estimate{p.highLevelInUse ? ' (high-level)' : ''}</span></div>
        <div><b>{n(p.capacity)} d</b><span>Capacity</span></div>
        <div><b className={p.gap < 0 && p.estimateSource !== null ? 'warn-text' : undefined}>{gapCell(p)}</b><span>Gap</span></div>
        <div><FitBadge p={p} load /><span>{fitWord(p)}</span></div>
      </div>

      <h4>High-level estimate</h4>
      <div className="row wrap qp-hl">
        <NumField label={`High-level estimate for ${p.name}`} value={p.highLevel} suffix="d" placeholder="days" width={80}
          onSave={(v) => act(() => planApi.setProjectEstimate(p.id, v))} />
        {p.highLevel === null
          ? <span className="muted small">Optional — a rough size for the project before its epics exist. Used until a linked epic has an estimate.</span>
          : p.highLevelInUse
            ? <span className="small"><span className="qp-src manual">In use</span> <span className="muted">until a linked epic has an estimate (Jira or manual).</span></span>
            : <span className="small"><span className="qp-src">Replaced</span> <span className="muted">by the epic estimates ({n(p.epicEstimate)} d, {p.epicEstimate - p.highLevel >= 0 ? '+' : ''}{n(p.epicEstimate - p.highLevel)} d). Kept: it comes back if those epics are unlinked.</span></span>}
      </div>

      <h4>Capacity per sprint</h4>
      <table className="list sub compact">
        <thead><tr><th>Sprint</th><th>Dates</th><th className="num">Capacity</th><th className="num">Lost to leave</th></tr></thead>
        <tbody>
          {p.sprints.map((s, i) => (
            <tr key={s.name} className={s.dip ? 'qp-dip-row' : undefined}>
              <td>{s.name.replace(/^Q\d \d{4} /, '')}</td>
              <td className="small muted">{data.sprints[i] ? fmtRange(data.sprints[i].startDate, data.sprints[i].endDate) : ''}</td>
              <td className={'num' + (s.dip ? ' qp-dip' : '')} title={`${n(s.capacity)} of ${n(s.baseline)} d without leave`}>{n(s.capacity)} d{s.dip && ' ↓'}</td>
              <td className="num">{s.lossPct > 0 ? `${Math.round(s.lossPct * 100)}%` : '–'}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={2}>Quarter</td><td className="num">{n(p.capacity)} d</td><td /></tr></tfoot>
      </table>

      <h4>Epics <span className="muted small">{p.epicCount} · {n(p.epicEstimate)} d estimated{p.unestimated ? ` · ${p.unestimated} unestimated` : ''}</span></h4>
      <table className="list sub compact">
        <thead><tr><th>Epic</th><th>Status</th><th className="num">Estimate</th><th>Source</th><th>Manual estimate</th><th /></tr></thead>
        <tbody>
          {p.epics.map((e) => (
            <tr key={e.key}>
              <td><JiraKey k={e.key} site={data.jiraSite} /> {e.summary || <span className="muted">—</span>}{e.error && <div className="warn-text small">{e.error}</div>}</td>
              <td className="small">{e.status || '—'}</td>
              <td className="num">{e.days === null ? <span className="qp-unest">Unestimated</span> : `${n(e.days)} d`}</td>
              <td>{e.source && <span className={'qp-src ' + e.source}>{e.source === 'jira' ? 'Jira' : 'Manual'}</span>}</td>
              <td>{e.source === 'jira' ? <span className="muted small">Jira estimate in use</span>
                : <NumField label={`Manual estimate for ${e.key}`} value={e.manualDays} suffix="d" placeholder="days" onSave={(v) => act(() => planApi.setManual(e.key, v))} />}</td>
              <td><button type="button" className="link small" onClick={() => void act(() => planApi.unlinkEpic(p.id, e.key))}>Unlink</button></td>
            </tr>
          ))}
          {!p.epics.length && <tr><td colSpan={6} className="muted small">No epics linked yet.</td></tr>}
        </tbody>
      </table>
      <form className="row wrap" data-anchor={"form:link-epic"} onSubmit={(e) => { e.preventDefault(); holdPosition(e.currentTarget); if (epicKey.trim()) void link(); }}>
        <input value={epicKey} onChange={(e) => setEpicKey(e.target.value)} placeholder="Epic key, e.g. LP-1234" aria-label="Epic key to link" />
        <button type="submit" disabled={!epicKey.trim()}>Link epic</button>
      </form>

      <h4>Members <span className="muted small">{n(p.capacity)} d project capacity</span></h4>
      <table className="list sub compact">
        <thead><tr><th>Member</th><th>Allocation</th><th className="num">Project capacity</th><th className="num">Allocation total</th><th /></tr></thead>
        <tbody>
          {p.members.map((m) => {
            const total = allocOf.get(m.personId) ?? m.pct;
            return (
              <tr key={m.personId}>
                <td>{m.name}</td>
                <td><NumField label={`Allocation for ${m.name}`} value={m.pct} suffix="%" min={1} max={100} step="1" onSave={(v) => act(() => planApi.setMember(p.id, m.personId, v))} /></td>
                <td className="num">{n(m.capacity)} d</td>
                <td className={'num' + (total > 100 ? ' warn-text' : '')}>{total}%{total > 100 && ' ⚠'}</td>
                <td><button type="button" className="link small" onClick={() => void act(() => planApi.setMember(p.id, m.personId, null))}>Remove</button></td>
              </tr>
            );
          })}
          {!p.members.length && <tr><td colSpan={5} className="muted small">No members yet.</td></tr>}
        </tbody>
      </table>
      <form className="row wrap" data-anchor={"form:add-member"} onSubmit={(e) => { e.preventDefault(); holdPosition(e.currentTarget); if (person) void add(); }}>
        <PersonSearch key={p.members.length} people={choices} value={person} onChange={setPerson} allocOf={allocOf} />
        <input type="number" min={1} max={100} step={1} value={newPct} onChange={(e) => setNewPct(e.target.value)} aria-label="Allocation %" style={{ width: 64 }} />
        <span className="muted small">%</span>
        <button type="submit" disabled={!person}>Add</button>
      </form>

      <div className="qp-drawer-foot">
        <button type="button" className="danger" onClick={() => { if (confirm(`Remove “${p.name}” from the plan? Its epics, manual estimates and allocations go with it.`)) { onClose(); void act(() => planApi.deleteProject(p.id)); } }}>Remove project</button>
      </div>
    </div>
  );
}

/** a searchable person picker: type part of a name or team; ↑ ↓ Enter, Esc closes */
function PersonSearch({ people, value, onChange, allocOf }: {
  people: { id: string; name: string; team: string }[]; value: string; onChange: (id: string) => void; allocOf: Map<string, number>;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const picked = people.find((p) => p.id === value) ?? null;
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = people.filter((p) => words.every((w) => p.name.toLowerCase().includes(w) || p.team.toLowerCase().includes(w))).slice(0, 50);
  const choose = (id: string) => { onChange(id); setQ(people.find((p) => p.id === id)?.name ?? ''); setOpen(false); };
  return (
    <div className="qp-search">
      <input type="search" value={q} placeholder="Search a team member…" aria-label="Search a team member" role="combobox" aria-expanded={open} aria-autocomplete="list"
        onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); if (value) onChange(''); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, hits.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter' && open && !picked) { e.preventDefault(); if (hits[active]) choose(hits[active].id); }
          else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
        }} />
      {open && !picked && (
        <ul className="qp-search-list" role="listbox">
          {hits.map((p, i) => {
            const a = allocOf.get(p.id) ?? 0;
            return (
              <li key={p.id} role="option" aria-selected={i === active} className={i === active ? 'on' : undefined}
                onMouseDown={(e) => { e.preventDefault(); choose(p.id); }} onMouseEnter={() => setActive(i)}>
                <span>{p.name}</span><span className="muted small">{p.team}</span>
                <span className={'small ' + (a >= 100 ? 'warn-text' : 'muted')}>{a ? `${a}% allocated` : 'free'}</span>
              </li>
            );
          })}
          {!hits.length && <li className="muted small qp-search-none">{people.length ? 'Nobody matches' : 'Everyone is already on this project'}</li>}
        </ul>
      )}
    </div>
  );
}

/** the project's details in a panel on the right; Esc or a click outside closes it */
function ProjectDrawer({ children, onClose, label = 'Project details' }: { children: ReactNode; onClose: () => void; label?: string }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target instanceof HTMLElement && e.target.closest('.qp-search'))) onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="qp-drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="qp-drawer" role="dialog" aria-label={label}>{children}</aside>
    </div>
  );
}

/** a person's details in the side panel: who they are, their capacity at a glance, then their projects and sprints */
function PersonPanel({ x, data, act, onOpenProject, onClose }: {
  x: PersonFit; data: QuarterPlanData; act: (f: () => Promise<unknown>) => Promise<void>; onOpenProject: (id: string) => void; onClose: () => void;
}) {
  return (
    <div className="qp-detail">
      <div className="qp-drawer-head">
        <h2 className="qp-person-name">{x.name}{x.team && <span className="muted small"> · {x.team}</span>}
          {!x.known && <span className="muted small" title="Not in the selected teams: no leave known"> · not in your teams</span>}</h2>
        <ShotButton within=".qp-drawer" what="this panel" compact />
        <button type="button" className="qp-drawer-x" onClick={onClose} aria-label="Close person details" title="Close (Esc)">×</button>
      </div>
      <div className="qp-drawer-stats">
        <div><b>{n(x.actual)} d</b><span>Available{x.leave > 0 ? ` · ${n(x.leave)} d leave` : ''}</span></div>
        <div className="qp-hl-stat"><b className={x.overAllocated ? 'warn-text' : undefined}>{n(x.allocated)} d</b><span>Allocated to {x.projects} project{x.projects === 1 ? '' : 's'}</span></div>
        <div><b className={x.unallocated < 0 ? 'warn-text' : undefined}>{n(x.unallocated)} d</b><span>{x.unallocated < 0 ? 'Over-allocated' : 'Free'}</span></div>
        <div><AllocCell pct={x.allocPct} allocated={x.allocated} available={x.actual} /><span>Allocation</span></div>
      </div>
      <PersonDetail x={x} data={data} act={act} onOpenProject={onOpenProject} />
    </div>
  );
}

function PersonDetail({ x, data, act, onOpenProject }: {
  x: PersonFit; data: QuarterPlanData; act: (f: () => Promise<unknown>) => Promise<void>; onOpenProject: (id: string) => void;
}) {
  const names = new Map(data.projects.map((p) => [p.id, p.name]));
  const fits = new Map(data.projects.map((p) => [p.id, p]));
  const onIt = new Set(x.byProject.map((b) => b.projectId));
  const others = data.projects.filter((p) => !onIt.has(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  const left = Math.max(0, 100 - x.allocPct);
  const [proj, setProj] = useState('');
  const [addPct, setAddPct] = useState(String(left || 10));
  const add = () => act(async () => { await planApi.setMember(proj, x.id, Number(addPct)); setProj(''); });
  return (
    <div className="qp-detail qp-scroll">
      <h4>Projects <span className="muted small">{x.projects} · {x.allocPct}% allocated · {n(x.allocated)} of {n(x.actual)} d</span></h4>
      <table className="list sub compact qp-person-projects">
        <thead><tr><th>Project</th><th>Allocation</th><th className="num">Allocated days</th><th className="num">Share of their capacity</th><th className="num">Project estimate</th><th>Project risk</th></tr></thead>
        <tbody>
          {x.byProject.map((b) => {
            const f = fits.get(b.projectId);
            return (
              <tr key={b.projectId}>
                <td><ProjDot c={projectColour(data, b.projectId)} /><button type="button" className="link" onClick={() => onOpenProject(b.projectId)} title="Open the project's details">{b.name}</button></td>
                <td><NumField label={`${x.name}'s allocation on ${b.name}`} value={b.pct} suffix="%" min={1} max={100} step="1"
                  onSave={(v) => act(() => planApi.setMember(b.projectId, x.id, v))} /></td>
                <td className="num">{n(b.days)} d</td>
                <td className="num">{x.actual > 0 ? `${Math.round((b.days / x.actual) * 100)}%` : '—'}</td>
                <td className="num">{f ? (f.estimateSource === null ? <span className="qp-unest">No estimate</span> : `${n(f.estimate)} d`) : '—'}</td>
                <td>{f && <FitBadge p={f} load />}</td>
              </tr>
            );
          })}
          <tr className="qp-unalloc-row">
            <td><i>Unallocated</i></td>
            <td className={'small' + (x.unallocated < 0 ? ' warn-text' : ' muted')}>{x.allocPct >= 100 ? (x.allocPct > 100 ? `${x.allocPct - 100}% over` : '0%') : `${100 - x.allocPct}%`}</td>
            <td className={'num' + (x.unallocated < 0 ? ' warn-text' : '')}>{n(x.unallocated)} d</td>
            <td className="num">{x.actual > 0 ? `${Math.round((x.unallocated / x.actual) * 100)}%` : '—'}</td>
            <td colSpan={2} className="muted small">{x.unallocated < 0 ? 'more allocated than they have' : 'free for other work'}</td>
          </tr>
        </tbody>
        <tfoot><tr>
          <td>Actual capacity</td>
          <td className={x.overAllocated ? 'warn-text' : undefined}>{x.allocPct}% allocated{x.overAllocated && ' ⚠'}</td>
          <td className="num">{n(x.actual)} d</td>
          <td className="num">{x.actual > 0 ? '100%' : '—'}</td>
          <td colSpan={2} />
        </tr></tfoot>
      </table>

      {data.projects.length > 0 && (
        <form className="row wrap" data-anchor={"form:add-to-project"} onSubmit={(e) => { e.preventDefault(); holdPosition(e.currentTarget); if (proj) void add(); }}>
          {others.length ? <>
            <Select<string> value={proj} minWidth={220} onChange={setProj}
              options={[{ value: '', label: 'Add to a project…' }, ...others.map((p) => ({ value: p.id, label: <>{p.name} <span className="muted small">{p.members.length} member{p.members.length === 1 ? '' : 's'}</span></> }))]} />
            <input type="number" min={1} max={100} step={1} value={addPct} onChange={(e) => setAddPct(e.target.value)} aria-label="Allocation %" style={{ width: 64 }} />
            <span className="muted small">%</span>
            <button type="submit" disabled={!proj || !(Number(addPct) >= 1 && Number(addPct) <= 100)}>Add</button>
            {left > 0 && <span className="muted small">{left}% still free</span>}
            {left === 0 && <span className="warn-text small">already at {x.allocPct}% — adding more over-allocates</span>}
          </> : <span className="muted small">{x.name} is on every project this quarter.</span>}
        </form>
      )}

      <h4>By sprint</h4>
      <table className="list sub compact">
        <thead><tr><th>Sprint</th><th className="num">Leave</th><th>Leave dates</th><th className="num">Capacity</th>
          {x.byProject.map((b) => <th key={b.projectId} className="num">{names.get(b.projectId) ?? b.name}</th>)}</tr></thead>
        <tbody>
          {data.sprints.map((s, i) => {
            const c = x.sprints[i];
            const approved = leaveRanges(c.leaveDates.filter((d) => !d.pending));
            const pending = leaveRanges(c.leaveDates.filter((d) => d.pending));
            return (
              <tr key={s.name}>
                <td>{s.name}<div className="muted small">{fmtRange(s.startDate, s.endDate)}</div></td>
                <td className="num">{c.leave ? n(c.leave) : '–'}{c.pending > 0 && <div className="qp-pending small">{n(c.pending)} pending</div>}</td>
                <td className="small">{approved.join(' · ')}{pending.length > 0 && <>{approved.length > 0 && ' · '}<span className="qp-pending">{pending.join(' · ')} (pending)</span></>}</td>
                <td className="num">{n(c.capacity)}</td>
                {c.byProject.map((b) => <td key={b.projectId} className="num">{n(b.days)}</td>)}
              </tr>
            );
          })}
        </tbody>
        <tfoot><tr><td>Quarter</td><td className="num">{n(x.leave)}</td><td className="small muted">{x.pending > 0 ? `${n(x.pending)} d pending` : ''}</td><td className="num">{n(x.actual)}</td>
          {x.byProject.map((b) => <td key={b.projectId} className="num">{n(b.days)}</td>)}</tr></tfoot>
      </table>
    </div>
  );
}

function ChangeLog({ changes, site, onSeen }: { changes: EstimateChange[]; site: string | null; onSeen: (id: string) => void }) {
  if (!changes.length) return <div className="muted small">No estimate changes yet. Each refresh from Jira logs an epic whose Jira estimate changed, or replaced a manual one.</div>;
  const src = (s: string | null, project?: boolean) => (project ? (s === 'manual' ? 'High-level' : s === 'jira' ? 'Epics' : 'none') : s === 'jira' ? 'Jira' : s === 'manual' ? 'Manual' : 'none');
  return (
    <table className="list sub compact">
      <thead><tr><th>Date</th><th>Epic</th><th>Project</th><th className="num">Old</th><th className="num">New</th><th className="num">Change</th><th>Fit status</th><th /></tr></thead>
      <tbody>
        {changes.map((c) => (
          <tr key={c.id} className={c.statusChanged ? 'qp-changed' : undefined}>
            <td className="small">{fmtShort(c.at.slice(0, 10))}</td>
            <td>{c.kind === 'project' ? <span className="muted small">High-level → epics</span> : <JiraKey k={c.epicKey} site={site} />}</td>
            <td>{c.projectName}</td>
            <td className="num">{c.from === null ? '—' : `${n(c.from)} d`} <span className="muted small">{src(c.fromSource, c.kind === 'project')}</span></td>
            <td className="num">{c.to === null ? '—' : `${n(c.to)} d`} <span className="muted small">{src(c.toSource, c.kind === 'project')}</span></td>
            <td className="num">{c.diff === null ? '—' : `${c.diff > 0 ? '+' : ''}${n(c.diff)} d`}{c.diffPct !== null && <span className="muted small"> ({c.diffPct > 0 ? '+' : ''}{Math.round(c.diffPct * 100)}%)</span>}</td>
            <td>{c.statusChanged && c.riskBefore && c.riskAfter
              ? <><RiskBadge risk={c.riskBefore} /> → <RiskBadge risk={c.riskAfter} /></>
              : <span className="muted small">unchanged</span>}</td>
            <td>{c.statusChanged && !c.seen && <button type="button" className="link small" onClick={() => onSeen(c.id)}>Mark seen</button>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---- sortable tables -------------------------------------------------------------
type SortDir = 'asc' | 'desc';
interface SortState { key: string; dir: SortDir }
type Col<T> = { key: string; label: string; num?: boolean; left?: boolean; value: (x: T) => number | string; title?: string;
  /** a key column: its header and cells are tinted (`qp-hl`) */
  hl?: boolean };
const RISK_RANK: Record<Risk, number> = { green: 0, amber: 1, red: 2 };
/** a load for sorting: no capacity (null) sorts as the highest */
const loadKey = (l: number | null) => (l === null ? Number.MAX_VALUE : l);

/** remembered per table; a click on the same column flips the direction */
function useSort(id: string, initial: SortState) {
  const storeKey = 'leave-radar.quarter-plan.sort.' + id;
  const [sort, setSort] = useState<SortState>(() => {
    try { const v = JSON.parse(localStorage.getItem(storeKey) ?? 'null'); if (v?.key && (v.dir === 'asc' || v.dir === 'desc')) return v; } catch { /* default */ }
    return initial;
  });
  const toggle = (key: string, num: boolean) => setSort((cur) => {
    const next: SortState = cur.key === key ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: num ? 'desc' : 'asc' };
    try { localStorage.setItem(storeKey, JSON.stringify(next)); } catch { /* not remembered */ }
    return next;
  });
  return [sort, toggle] as const;
}
function sorted<T>(rows: T[], cols: Col<T>[], sort: SortState, tie: (x: T) => string): T[] {
  const col = cols.find((c) => c.key === sort.key) ?? cols[0];
  const m = sort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = col.value(a), vb = col.value(b);
    const d = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
    return d * m || tie(a).localeCompare(tie(b));
  });
}
function SortHead<T>({ cols, sort, onSort }: { cols: Col<T>[]; sort: SortState; onSort: (key: string, num: boolean) => void }) {
  return (
    <thead><tr>{cols.map((c) => (
      <th key={c.key} className={[c.num && !c.left ? 'num' : '', c.hl ? 'qp-hl' : ''].filter(Boolean).join(' ') || undefined} title={c.title} onClick={() => onSort(c.key, !!c.num)}
        aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        {c.label}{sort.key === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
      </th>
    ))}</tr></thead>
  );
}
const FIT_COLS: Col<ProjectFit>[] = [
  { key: 'name', label: 'Project', value: (p) => p.name.toLowerCase() },
  { key: 'epics', label: 'Epics', num: true, value: (p) => p.epicCount, title: 'Epics linked to the project (unestimated ones in brackets)' },
  { key: 'estimate', label: 'Total estimate', num: true, value: (p) => (p.estimateSource === null ? -1 : p.estimate), title: "The epics' estimates (Jira, else manual) once any has one; until then the project's high-level estimate" },
  { key: 'capacity', label: 'Project capacity', num: true, value: (p) => p.capacity, title: "Each member's actual capacity this quarter (after leave) × their allocation %" },
  { key: 'gap', label: 'Gap', num: true, value: (p) => (p.estimateSource === null ? Number.MAX_VALUE : p.gap), title: 'Project capacity − total estimate (— with no estimate)' },
  { key: 'coverage', label: 'Coverage', num: true, value: (p) => (p.estimateSource === null ? Number.MAX_VALUE : coverOf(p.load) ?? Number.MAX_VALUE), title: 'Project capacity ÷ total estimate: how much of the work the planned capacity covers' },
  { key: 'risk', label: 'Risk', num: true, left: true, value: (p) => (p.estimateSource === null ? 0.5e6 : RISK_RANK[p.risk] * 1e6 + Math.min(loadKey(p.load), 1e5)) },
];
const PEOPLE_COLS: Col<PersonFit>[] = [
  { key: 'name', label: 'Member', value: (x) => x.name.toLowerCase() },
  { key: 'team', label: 'Team', value: (x) => x.team.toLowerCase() },
  { key: 'projects', label: 'Projects', num: true, value: (x) => x.projects, title: 'How many projects they are on' },
  { key: 'total', label: 'Capacity', num: true, value: (x) => x.total, title: "The quarter's sprint days × focus, before leave" },
  { key: 'leave', label: 'Leave', num: true, value: (x) => x.leave, title: 'Approved + pending leave in the quarter (weekdays)' },
  { key: 'actual', label: 'Available', num: true, value: (x) => x.actual, title: 'Capacity after leave: what their allocations share out' },
  { key: 'alloc', label: 'Allocation', num: true, value: (x) => x.allocPct, title: 'Their allocation % summed over their projects, and the days it takes of what is available. Over 100% = over-allocated' },
  { key: 'allocated', label: 'Allocated', num: true, hl: true, value: (x) => x.allocated, title: 'Days given to projects: available × allocation %, summed' },
  { key: 'unallocated', label: 'Free', num: true, value: (x) => x.unallocated, title: 'Available − allocated: days not on any project (negative = over-allocated)' },
  { key: 'capped', label: 'Capped capacity', num: true, value: (x) => x.capped, title: 'Capacity before leave (sprints × days × focus), at most the per-person cap (Planning settings). Leave is not taken out.' },
  { key: 'unallocatedCapped', label: 'Free (capped)', num: true, value: (x) => x.unallocatedCapped, title: 'Capped capacity − allocated days' },
  { key: 'byProject', label: 'On projects', value: (x) => x.byProject.map((b) => b.name.toLowerCase()).sort().join(' '), title: 'Each project: days · share of their time. Sorts by project name' },
];

/** a person's allocation, in words: over-allocated, fully allocated, or the days still free */
function AllocCell({ pct, allocated, available }: { pct: number; allocated: number; available: number }) {
  const over = pct > 100;
  const free = Math.round((available - allocated) * 10) / 10;
  const word = over ? `over by ${n(Math.abs(free))} d` : pct >= 100 ? 'fully allocated' : `${n(free)} d free`;
  return (
    <div className={'qp-alloc' + (over ? ' over' : pct >= 90 ? ' full' : '')} title={`${pct}% allocated · ${n(allocated)} of ${n(available)} d available`}>
      <b>{pct}%{over && ' ⚠'}</b>
      <span className="qp-alloc-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, pct)}%` }} /></span>
      <span className="small">{word}</span>
    </div>
  );
}

/** the Individual details summary: people, what's available, how much of it is allocated */
function PeopleKpis({ people }: { people: PersonFit[] }) {
  const sum = (f: (x: PersonFit) => number) => Math.round(people.reduce((a, x) => a + f(x), 0) * 10) / 10;
  const avail = sum((x) => x.actual), alloc = sum((x) => x.allocated), leave = sum((x) => x.leave);
  const over = people.filter((x) => x.overAllocated).length, multi = people.filter((x) => x.projects > 1).length;
  const free = Math.round((avail - alloc) * 10) / 10;
  return (
    <div className="qp-graph-kpis">
      <div><b>{people.length}</b><span>{people.length === 1 ? 'person' : 'people'} on projects · {multi} on more than one</span></div>
      <div><b>{n(avail)} d</b><span>available after {n(leave)} d leave</span></div>
      <div><b>{n(alloc)} <small>of</small> {n(avail)} d</b><span>allocated to projects{avail > 0 ? ` · ${Math.round((alloc / avail) * 100)}%` : ''}</span></div>
      <div className={free < 0 ? 'warn' : ''}><b>{n(free)} d</b><span>{free < 0 ? 'over-allocated in total' : 'still free'}</span></div>
      <div className={over ? 'warn' : ''}><b>{over}</b><span>{over === 1 ? 'person' : 'people'} over-allocated</span></div>
    </div>
  );
}

/** Individual details' totals: every day column summed, allocated days per project */
function PeopleTotals({ people }: { people: PersonFit[] }) {
  const sum = (f: (x: PersonFit) => number) => Math.round(people.reduce((a, x) => a + f(x), 0) * 100) / 100;
  const byProject = new Map<string, { name: string; days: number }>();
  for (const x of people) for (const b of x.byProject) {
    const cur = byProject.get(b.projectId) ?? { name: b.name, days: 0 };
    cur.days = Math.round((cur.days + b.days) * 100) / 100;
    byProject.set(b.projectId, cur);
  }
  const pending = sum((x) => x.pending), unallocated = sum((x) => x.unallocated), over = people.filter((x) => x.overAllocated).length;
  return (
    <tfoot>
      <tr>
        <td>Total <span className="muted small">{people.length} member{people.length === 1 ? '' : 's'}</span></td>
        <td /><td />
        <td className="num">{n(sum((x) => x.total))} d</td>
        <td className="num">{n(sum((x) => x.leave))} d{pending > 0 && <div className="qp-pending small">{n(pending)} pending</div>}</td>
        <td className="num">{n(sum((x) => x.actual))} d</td>
        <td className="num">{(() => { const a = sum((x) => x.actual), d = sum((x) => x.allocated); return a > 0 ? <>{Math.round((d / a) * 100)}% of available{over > 0 && <div className="warn-text small">{over} over 100%</div>}</> : ''; })()}</td>
        <td className="num qp-hl"><b>{n(sum((x) => x.allocated))} d</b><div className="muted small">of {n(sum((x) => x.actual))} d</div></td>
        <td className={'num' + (unallocated < 0 ? ' warn-text' : '')}>{n(unallocated)} d</td>
        <td className="num">{n(sum((x) => x.capped))} d</td>
        <td className={'num' + (sum((x) => x.unallocatedCapped) < 0 ? ' warn-text' : '')}>{n(sum((x) => x.unallocatedCapped))} d</td>
        <td className="small">{[...byProject.values()].map((b) => `${b.name} ${n(b.days)} d`).join(' · ')}</td>
      </tr>
    </tfoot>
  );
}

// ---- team scope ------------------------------------------------------------------
const TEAM_KEY = 'leave-radar.quarter-plan.teams';
/** people outside the selected teams (no leave known) are grouped here */
const OTHER_TEAM = 'Other';
function readTeams(): string[] { try { const v = JSON.parse(localStorage.getItem(TEAM_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } }
function keepTeams(v: string[]) { try { localStorage.setItem(TEAM_KEY, JSON.stringify(v)); } catch { /* not remembered */ } }
const teamName = (t: string) => t || OTHER_TEAM;

type Summary = QuarterPlanData['team'];
/** the summary cards over a subset of projects and people (same rules as the backend's team summary) */
function scopeSummary(projects: ProjectFit[], people: PersonFit[], s: PlanSettings): Summary {
  const sum = <T,>(xs: T[], f: (x: T) => number) => Math.round(xs.reduce((a, x) => a + f(x), 0) * 100) / 100;
  const loadOf = (est: number, cap: number) => (est <= 0 ? 0 : cap <= 0 ? null : Math.round((est / cap) * 10000) / 10000);
  const riskOf = (l: number | null): Risk => (l === null ? 'red' : l < s.greenBelow ? 'green' : l <= s.redAbove ? 'amber' : 'red');
  const estimate = sum(projects, (p) => p.estimate), actual = sum(people, (x) => x.actual), projectCapacity = sum(projects, (p) => p.capacity);
  const load = loadOf(estimate, actual), projectLoad = loadOf(estimate, projectCapacity);
  return {
    members: people.length, total: sum(people, (x) => x.total), leave: sum(people, (x) => x.leave), pending: sum(people, (x) => x.pending), actual,
    estimate, jiraEstimate: sum(projects, (p) => p.jiraEstimate), manualEstimate: sum(projects, (p) => p.manualEstimate),
    highLevelEstimate: sum(projects, (p) => (p.highLevelInUse ? p.estimate : 0)),
    unestimated: sum(projects, (p) => p.unestimated), unestimatedProjects: projects.filter((p) => p.estimateSource === null).length,
    load, risk: riskOf(load),
    projects: projects.length, projectCapacity, gap: Math.round((projectCapacity - estimate) * 100) / 100, projectLoad, projectRisk: riskOf(projectLoad),
  };
}

/** All teams, or any mix of teams: a click adds or removes one */
function TeamScope({ teams, value, onChange, counts }: { teams: string[]; value: string[]; onChange: (v: string[]) => void; counts: Map<string, number> }) {
  if (teams.length < 2) return null;
  const toggle = (t: string) => onChange(value.includes(t) ? value.filter((x) => x !== t) : [...value, t]);
  return (
    <div className="row wrap qp-teams">
      <span className="muted small">Teams</span>
      <div className="seg" role="group" aria-label="Teams shown">
        <button type="button" className={'chip' + (value.length ? '' : ' on')} aria-pressed={!value.length} onClick={() => onChange([])}>All teams</button>
        {teams.map((t) => (
          <button key={t} type="button" className={'chip' + (value.includes(t) ? ' on' : '')} aria-pressed={value.includes(t)} onClick={() => toggle(t)}
            title={value.includes(t) ? `Hide ${t}` : `Show ${t}${value.length ? ' too' : ''}`}>
            {t === OTHER_TEAM ? t : <TeamTag name={t} plain />} <span className="muted small">{counts.get(t) ?? 0}</span>
          </button>
        ))}
      </div>
      {value.length > 0 && <span className="muted small">Projects shared with other teams count in full.</span>}
    </div>
  );
}

export function QuarterPlanView({ version }: { version: number }) {
  const [quarter, setQuarter] = useState<string | null>(readQuarter);
  const [data, setData] = useState<QuarterPlanData | null>(null);
  // the sidebar's Quarter plan › section: scroll to it once the plan is on screen (each pick, even the same one)
  const { qpSec, qpNav } = useUi();
  const loaded = !!data;
  useEffect(() => {
    if (!qpSec || !loaded) return;
    const id = requestAnimationFrame(() => document.getElementById('qp-sec-' + qpSec)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    return () => cancelAnimationFrame(id);
  }, [qpSec, qpNav, loaded]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openProject, setOpenProject] = useState<string | null>(null);
  const [openPerson, setOpenPerson] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEst, setNewEst] = useState('');
  const [tick, setTick] = useState(0);
  const [teamSel, setTeamSel] = useState<string[]>(readTeams);
  const pickTeams = (v: string[]) => { setTeamSel(v); keepTeams(v); };
  const [fitSort, onFitSort] = useSort('fit', { key: 'risk', dir: 'desc' });
  useLayoutEffect(() => { restorePosition(); }, [data]);
  const [peopleSort, onPeopleSort] = useSort('people', { key: 'name', dir: 'asc' });

  useEffect(() => {
    let live = true;
    planApi.get(quarter ?? undefined).then((d) => {
      if (!live) return;
      // a remembered quarter that has since ended: back to the one being planned
      if (quarter && quarter < d.current) { setQuarter(d.next); keepQuarter(d.next); return; }
      setData(d); setErr(null); if (!quarter) setQuarter(d.quarter);
    })
      .catch((e) => live && setErr(String(e?.message ?? e)));
    return () => { live = false; };
  }, [quarter, version, tick]);

  /** run a change; its error shows in the banner, a warning in the note line */
  const act = useCallback(async (f: () => Promise<unknown>) => {
    setErr(null); setNote(null);
    try {
      const r = await f() as { warning?: string | null } | undefined;
      if (r && typeof r === 'object' && r.warning) setNote(r.warning);
    } catch (e: any) { setErr(String(e?.message ?? e)); }
    setTick((t) => t + 1);
  }, []);

  const closeDrawer = useCallback(() => setOpenProject(null), []);
  const closePersonDrawer = useCallback(() => setOpenPerson(null), []);
  const pick = (q: string) => { setQuarter(q); keepQuarter(q); setOpenProject(null); setOpenPerson(null); };
  const refresh = async () => {
    setBusy(true); setErr(null); setNote(null);
    try { const r = await planApi.refresh(data?.quarter); if (r.errors.length) setErr(r.errors.join(' · ')); else setNote('Estimates refreshed from Jira.'); }
    catch (e: any) { setErr(String(e?.message ?? e)); }
    setBusy(false); setTick((t) => t + 1);
  };

  if (!data) return <div className="empty">{err || 'Loading the quarter plan…'}</div>;
  const ids = data.quarters.map((q) => q.id);
  const at = ids.indexOf(data.quarter);
  // team scope: people in the chosen teams; projects with at least one of them
  const teamOfPerson = new Map(data.people.map((x) => [x.id, teamName(x.team)]));
  const allTeams = [...new Set([...data.roster.map((r) => teamName(r.team)), ...data.people.map((x) => teamName(x.team))])]
    .sort((a, b) => (a === OTHER_TEAM ? 1 : b === OTHER_TEAM ? -1 : a.localeCompare(b)));
  const sel = teamSel.filter((x) => allTeams.includes(x)); // a team that left the selection is ignored
  const scoped = sel.length > 0;
  const shownPeople = scoped ? data.people.filter((x) => sel.includes(teamName(x.team))) : data.people;
  const teamsOfProject = (p: ProjectFit) => [...new Set(p.members.map((m) => teamOfPerson.get(m.personId) ?? OTHER_TEAM))];
  const shownProjects = scoped ? data.projects.filter((p) => teamsOfProject(p).some((x) => sel.includes(x))) : data.projects;
  const teamCounts = new Map<string, number>();
  for (const x of data.people) teamCounts.set(teamName(x.team), (teamCounts.get(teamName(x.team)) ?? 0) + 1);
  const t = scoped ? scopeSummary(shownProjects, shownPeople, data.settings) : data.team;
  const s0 = data.sprints[0], sN = data.sprints[data.sprints.length - 1];
  const planned = data.sprints.some((s) => s.planned);
  const shownP = new Set(shownProjects.map((p) => p.id)), shownX = new Set(shownPeople.map((x) => x.id));
  const openFlags = data.flags.filter((f) => !scoped || (f.projectId ? shownP.has(f.projectId) : f.personId ? shownX.has(f.personId) : true));
  const openFit = data.projects.find((p) => p.id === openProject) ?? null;
  const openFitPerson = data.people.find((x) => x.id === openPerson) ?? null;

  return (
    <div className="cap-wrap qp">
      <div className="row wrap qp-head">
        <button type="button" className="q-nav" disabled={at <= 0} onClick={() => pick(ids[at - 1])} aria-label="Previous quarter">‹</button>
        <Select<string> value={data.quarter} onChange={pick} minWidth={150}
          options={data.quarters.map((q) => ({ value: q.id, label: <>{qLabel(q.id)}{q.id === data.next && <span className="muted small"> · planning</span>}{q.id === data.current && <span className="muted small"> · current</span>}{q.id < data.current && <span className="muted small"> · past</span>}{q.projects > 0 && <span className="muted small"> · {q.projects} project{q.projects === 1 ? '' : 's'}</span>}</> }))} />
        <button type="button" className="q-nav" disabled={at < 0 || at >= ids.length - 1} onClick={() => pick(ids[at + 1])} aria-label="Next quarter">›</button>
        <span className="muted small">
          {data.sprints.length} sprints{s0 && sN ? ` · ${fmtRange(s0.startDate, sN.endDate)}` : ''}
          {planned && <span className="warn-text" title="This quarter is not in the sprint calendar yet: 2-week sprints are assumed"> · sprints assumed (not in the calendar yet)</span>}
        </span>
        <div className="spacer" />
        <button type="button" onClick={() => void refresh()} disabled={busy || !data.jiraSite} title={data.jiraSite ? 'Read every linked epic’s estimate from Jira again' : 'Connect Jira in Settings'}>
          {busy || data.refreshing ? 'Refreshing…' : 'Refresh from Jira'}</button>
        <button type="button" className={showSettings ? 'primary' : undefined} onClick={() => setShowSettings(!showSettings)}>Planning settings</button>
      </div>
      <TeamScope teams={allTeams} value={sel} onChange={pickTeams} counts={teamCounts} />
      {showSettings && <SettingsPanel s={data.settings} onSave={(p) => act(() => planApi.saveSettings(p))} />}
      {err && <div className="banner">{err}</div>}
      {note && <div className="muted small qp-note">{note}</div>}

      <div className="cards qp-cards">
        <Card value={t.members} label="Members on projects" />
        <Card value={<>{n(t.total)} <small>d</small></>} label="Total capacity" sub={`${data.sprints.length} sprints × ${n(data.settings.daysPerSprint)} d`} />
        <Card value={<>{n(t.leave)} <small>d</small></>} label="Leave" sub={t.pending > 0 ? `${n(t.pending)} d pending` : 'approved + pending'} />
        <Card value={<>{n(t.actual)} <small>d</small></>} label="Actual capacity" sub={`after leave, × ${Math.round(data.settings.focus * 100)}% focus`} />
        <Card value={<>{n(t.estimate)} <small>d</small></>} label="Total estimate"
          sub={<>Jira {n(t.jiraEstimate)} · Manual {n(t.manualEstimate)}{t.highLevelEstimate > 0 && <> · High-level {n(t.highLevelEstimate)}</>}
            {t.unestimated > 0 && <span className="warn-text"> · {t.unestimated} unestimated epic{t.unestimated === 1 ? '' : 's'}</span>}
            {t.unestimatedProjects > 0 && <span className="warn-text"> · {t.unestimatedProjects} project{t.unestimatedProjects === 1 ? '' : 's'} without an estimate</span>}</>} />
        <Card value={<>{n(t.projectCapacity)} <small>d</small></>} label="Project capacity"
          sub={<>allocated across {t.projects} project{t.projects === 1 ? '' : 's'} · {n(Math.round((t.actual - t.projectCapacity) * 100) / 100)} d unallocated</>} />
        <Card value={<>{t.gap > 0 ? '+' : ''}{n(t.gap)} <small>d</small></>} label="Gap (capacity − estimate)" risk={t.projectRisk}
          sub={<>Covers {cov(t.projectLoad)} of the estimate <RiskBadge risk={t.projectRisk} /></>} />
        <Card value={cov(t.load)} label="Overall coverage" risk={t.risk} sub={<>actual capacity ÷ estimate <RiskBadge risk={t.risk} /></>} />
      </div>

      {openFlags.length > 0 && (
        <section className="qp-section" id="qp-sec-flags">
          <h3 className="sec qp-sec-head">Risk flags <span className="muted small">{openFlags.length}</span>
            <ShotButton target="qp-sec-flags" what="Risk flags" compact /></h3>
          <ul className="qp-flags">
            {openFlags.map((f, i) => (
              <li key={i} className={'qp-flag ' + f.kind}>
                <span className="qp-flag-i" aria-hidden="true">{FLAG_ICON[f.kind]}</span>
                <b>{FLAG_WORD[f.kind]}</b> <span>{f.text}</span>
                {f.projectId && <button type="button" className="link small" onClick={() => setOpenProject(f.projectId!)}>open</button>}
                {f.personId && <button type="button" className="link small" onClick={() => setOpenPerson(f.personId!)}>open</button>}
                {f.changeId && <button type="button" className="link small" onClick={() => void act(() => planApi.markSeen(f.changeId!))}>mark seen</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="qp-section" id="qp-sec-fit">
        <h3 className="sec qp-sec-head">Project fit
          <ShotButton target="qp-sec-fit" what="Project fit" compact /></h3>
        <table className="list qp-table">
          <SortHead cols={FIT_COLS} sort={fitSort} onSort={onFitSort} />
          <tbody>
            {sorted(shownProjects, FIT_COLS, fitSort, (p) => p.name).map((p) => (
              <Fragment key={p.id}>
                <tr className={'cap-team' + (openProject === p.id ? ' qp-selected' : '')} onClick={() => setOpenProject(openProject === p.id ? null : p.id)} aria-haspopup="dialog">
                  <td className="qp-pcell" style={{ '--pc': projectColour(data, p.id) } as CSSProperties}><ProjDot c={projectColour(data, p.id)} /><b>{p.name}</b> <span className="muted small">{p.members.length} member{p.members.length === 1 ? '' : 's'}</span>
                    {allTeams.length > 1 && p.members.length > 0 && <div className="qp-proj-teams">{teamsOfProject(p).map((tm) => <span key={tm} className="small">{tm === OTHER_TEAM ? <span className="muted">{tm}</span> : <TeamTag name={tm} plain />}</span>)}</div>}</td>
                  <td className="num">{p.epicCount}{p.unestimated > 0 && <span className="warn-text small"> ({p.unestimated} unestimated)</span>}</td>
                  <td className="num">{p.estimateSource === null ? <span className="qp-unest">No estimate</span> : `${n(p.estimate)} d`}
                    <div className="muted small">{p.highLevelInUse ? 'High-level estimate' : p.estimateSource === 'epics' ? `Jira ${n(p.jiraEstimate)} · Manual ${n(p.manualEstimate)}` : 'add a high-level estimate or epics'}</div></td>
                  <td className="num">{n(p.capacity)} d</td>
                  <td className={'num' + (p.gap < 0 && p.estimateSource !== null ? ' warn-text' : '')}>{gapCell(p)}</td>
                  <td className="num">{coverCell(p)}</td>
                  <td><FitBadge p={p} /></td>
                </tr>
              </Fragment>
            ))}
            {scoped && data.projects.length > 0 && !shownProjects.length && <tr><td colSpan={7} className="muted">No project has a member from the chosen teams.</td></tr>}
            {!data.projects.length && <tr><td colSpan={7} className="muted">No projects planned for {data.label} yet. Add one below, link its Jira epics and assign members.</td></tr>}
          </tbody>
          {shownProjects.length > 0 && <FitTotals projects={shownProjects} s={data.settings} />}
        </table>
        <form className="row wrap" data-anchor={"form:new-project"} onSubmit={(e) => { e.preventDefault(); holdPosition(e.currentTarget); if (newName.trim()) void act(async () => { const r = await planApi.saveProject({ quarter: data.quarter, name: newName });
          if (newEst.trim()) await planApi.setProjectEstimate(r.id, Number(newEst));
          setNewName(''); setNewEst(''); setOpenProject(r.id); }); }}>
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={`New project for ${data.label}`} aria-label="New project name" />
          <input type="number" min={0} step="any" value={newEst} onChange={(e) => setNewEst(e.target.value)} placeholder="High-level estimate" aria-label="High-level estimate in days (optional)" style={{ width: 150 }} />
          <span className="muted small">d (optional)</span>
          <button type="submit" disabled={!newName.trim()}>Add project</button>
        </form>
      </section>

      <section className="qp-section" id="qp-sec-who">
        <h3 className="sec qp-sec-head">Who works on what <span className="muted small">who is on each project, and whether their capacity covers its estimate</span>
          <ShotButton target="qp-sec-who" what="Who works on what" compact /></h3>
        <ProjectGraph people={shownPeople} projects={shownProjects} colourOf={(id) => projectColour(data, id)}
          onProject={(id) => setOpenProject(id)}
          onPerson={(id) => { setOpenProject(null); setOpenPerson(id); }} />
      </section>

      <section className="qp-section" id="qp-sec-people">
        <h3 className="sec qp-sec-head">Individual details <span className="muted small">each person's capacity after leave, and how much of it is allocated to projects</span>
          <ShotButton target="qp-sec-people" what="Individual details" compact /></h3>
        {shownPeople.length > 0 && <PeopleKpis people={shownPeople} />}
        <table className="list qp-table">
          <SortHead cols={PEOPLE_COLS} sort={peopleSort} onSort={onPeopleSort} />
          <tbody>
            {sorted(shownPeople, PEOPLE_COLS, peopleSort, (x) => x.name).map((x) => (
              <Fragment key={x.id}>
                <tr id={'qp-person-' + x.id} className={'cap-team' + (openPerson === x.id ? ' qp-selected' : '')} onClick={() => { setOpenProject(null); setOpenPerson(x.id); }} aria-haspopup="dialog">
                  <td><button type="button" className="link qp-person-link" title={`Open ${x.name}'s details`}
                    onClick={(e) => { e.stopPropagation(); setOpenProject(null); setOpenPerson(x.id); }}>{x.name}</button>
                    {!x.known && <span className="muted small" title="Not in the selected teams: no leave known"> · not in your teams</span>}</td>
                  <td className="small muted">{x.team || '—'}</td>
                  <td className="num"><span className={'qp-count' + (x.projects > 1 ? ' multi' : '')} title={`On ${x.projects} project${x.projects === 1 ? '' : 's'}`}>{x.projects}</span></td>
                  <td className="num">{n(x.total)} d</td>
                  <td className="num">{n(x.leave)} d{x.pending > 0 && <div className="qp-pending small">{n(x.pending)} pending</div>}</td>
                  <td className="num">{n(x.actual)} d</td>
                  <td className="num"><AllocCell pct={x.allocPct} allocated={x.allocated} available={x.actual} /></td>
                  <td className="num qp-hl" title={`${n(x.allocated)} of ${n(x.actual)} d available go to projects`}><b className={x.overAllocated ? 'warn-text' : undefined}>{n(x.allocated)} d</b>
                    <div className="muted small">of {n(x.actual)} d</div></td>
                  <td className={'num' + (x.unallocated < 0 ? ' warn-text' : '')}>{n(x.unallocated)} d</td>
                  <td className="num">{n(x.capped)} d</td>
                  <td className={'num' + (x.unallocatedCapped < 0 ? ' warn-text' : '')}>{n(x.unallocatedCapped)} d</td>
                  <td className="small"><div className="qp-chips">{x.byProject.map((b) => (
                    <button key={b.projectId} type="button" className="qp-chip" style={{ '--pc': projectColour(data, b.projectId) } as CSSProperties} title={`${b.name}: ${b.pct}% of their time · ${n(b.days)} d — open the project`}
                      onClick={(e) => { e.stopPropagation(); setOpenProject(b.projectId); }}>{b.name} <b>{n(b.days)} d</b> <span className="muted">{b.pct}%</span></button>
                  ))}</div></td>
                </tr>
              </Fragment>
            ))}
            {!shownPeople.length && <tr><td colSpan={12} className="muted">{scoped && data.people.length ? 'Nobody from the chosen teams is on a project.' : `Nobody is assigned to a project in ${data.label} yet.`}</td></tr>}
          </tbody>
          {shownPeople.length > 0 && <PeopleTotals people={shownPeople} />}
        </table>
      </section>

      {openFitPerson && !openFit && (
        <ProjectDrawer onClose={closePersonDrawer} label={`${openFitPerson.name}'s details`}>
          <PersonPanel key={openFitPerson.id} x={openFitPerson} data={data} act={act} onClose={closePersonDrawer}
            onOpenProject={(id) => { setOpenPerson(null); setOpenProject(id); }} />
        </ProjectDrawer>
      )}
      {openFit && (
        <ProjectDrawer onClose={closeDrawer}>
          <ProjectDetail key={openFit.id} p={openFit} data={data} act={act} onClose={closeDrawer} />
        </ProjectDrawer>
      )}

      <section className="qp-section" id="qp-sec-changes">
        <h3 className="sec qp-sec-head">Estimate changes
          <ShotButton target="qp-sec-changes" what="Estimate changes" compact /></h3>
        <ChangeLog changes={data.changes} site={data.jiraSite} onSeen={(id) => void act(() => planApi.markSeen(id))} />
      </section>
    </div>
  );
}
