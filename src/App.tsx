import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.ts';
import { TOAST_EVENT } from './approve.ts';
import { FilterBar } from './components/FilterBar.tsx';
import { SummaryCards } from './components/SummaryCards.tsx';
import { fmtAgo, fmtRange } from './format.ts';
import { applyFilters, getState, openQpSection, openRelTab, readHash, setFilters, setState, useUi, type QpSection, type RelTab, type View } from './state/filters.ts';
import type { CalendarData, CapacityPeriod, Dashboard, LeaveRecord, Lookups, SavedView, Status, Summary } from './types.ts';
import { CalendarView } from './views/Calendar.tsx';
import { DashboardView } from './views/Dashboard.tsx';
import { MyLeavesView } from './views/MyLeaves.tsx';
import { LongLeaveView } from './views/LongLeave.tsx';
import { CapacityView } from './views/Capacity.tsx';
import { ListView } from './views/List.tsx';
import { ResourcesPanel } from './views/Resources.tsx';
import { SettingsSheet } from './views/Settings.tsx';
import { SetupView } from './views/Setup.tsx';
import { PeopleView } from './views/People.tsx';
import { QuarterPlanView } from './views/QuarterPlan.tsx';
import { OverviewView } from './views/Overview.tsx';
import { ProjectHealthView } from './views/ProjectHealth.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { ReleaseBoard } from './views/Release.tsx';
import { BugHeatmapBoard } from './views/BugHeatmap.tsx';
import { SprintPersonBoard, SprintReportBoard } from './views/SprintReport.tsx';
import { syncSummary } from './state/sync.ts';
import { TalentBoard } from './views/Talent.tsx';
import { useBoardEnabled } from './state/boards.ts';
import { TeamHeader } from './components/TeamHeader.tsx';
import { SideNav, useNavState, whereAmI, type ViewGroup } from './components/SideNav.tsx';
import { TeamColorProvider } from './components/TeamColor.tsx';
import { useTray } from './state/tray.ts';
import { nextTheme, setTheme, THEMES, useTheme } from './state/theme.ts';
import { MonthRangePicker } from './components/MonthRange.tsx';
import { monthDays, ym } from './months.ts';

/** the boards, in two groups: leave (BambooHR) and projects (Jira + leave) */
const VIEW_GROUPS: ViewGroup[] = [
  { title: 'Leave', views: [{ id: 'dashboard', label: 'Dashboard' }, { id: 'myleaves', label: 'My Leaves' }, { id: 'longleave', label: 'Long leave' }, { id: 'calendar', label: 'Calendar' }, { id: 'list', label: 'List' }, { id: 'capacity', label: 'Capacity' }] },
  { title: 'Projects', views: [{ id: 'overview', label: 'Overview' }, { id: 'projects', label: 'Projects' }, { id: 'people', label: 'People' }, { id: 'quarter', label: 'Quarter plan', subs: [{ id: 'fit', label: 'Project fit' }, { id: 'who', label: 'Who works on what' }, { id: 'people', label: 'Individual details' }, { id: 'changes', label: 'Estimate changes' }] }] },
  { title: 'Releases', views: [
    { id: 'release', label: 'Readiness', subs: [{ id: 'releases', label: 'Releases' }, { id: 'capacity', label: 'Capacity' }, { id: 'bugs', label: 'Bugs' }] },
    { id: 'bugs', label: 'Bug heatmap' },
  ] },
  { title: 'Sprints', views: [{ id: 'sprint', label: 'Report by team' }, { id: 'sprintperson', label: 'Report by individual' }] },
  { title: 'Talent', views: [{ id: 'talent', label: 'Talent Grid' }] },
];

/** native menu shortcuts (⌘0–⌘9) and the longer names some boards use there */
const VIEW_KEYS: Partial<Record<View, string>> = { dashboard: '0', calendar: '1', list: '2', capacity: '3', projects: '4', people: '5', overview: '6', release: '7', talent: '8', longleave: '9' };
const VIEW_MENU_LABEL: Partial<Record<View, string>> = { longleave: 'Long Leave', release: 'Release Readiness', quarter: 'Quarter Plan', bugs: 'Bug Heatmap', sprint: 'Sprint Report by Team', sprintperson: 'Sprint Report by Individual' };

export default function App() {
  const ui = useUi();
  // the Talent Grid (9-box) is opt-in: Settings → Boards
  const talentOn = useBoardEnabled('talent');
  const groups = useMemo(() => (talentOn ? VIEW_GROUPS : VIEW_GROUPS.filter((g) => !g.views.some((v) => v.id === 'talent'))), [talentOn]);
  useEffect(() => { if (!talentOn && ui.view === 'talent') setState({ view: 'dashboard' }); }, [talentOn, ui.view]);
  const theme = useTheme();
  const themeInfo = THEMES.find((t) => t.id === theme)!;
  const [status, setStatus] = useState<Status | null>(null);
  const [lookups, setLookups] = useState<Lookups | null>(null);
  const [views, setViews] = useState<SavedView[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [cal, setCal] = useState<CalendarData | null>(null);
  const [rows, setRows] = useState<LeaveRecord[] | null>(null);
  const [cap, setCap] = useState<CapacityPeriod[] | null>(null);
  const [offTrack, setOffTrack] = useState(0);
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [mine, setMine] = useState<Dashboard | null>(null); // My Leaves: the key owner's own
  const nav = useNavState();
  const toggleNav = nav.toggle;
  const [sideCollapsed, setSideCollapsed] = useState(() => {
    try { return localStorage.getItem('sideCollapsed') === '1'; } catch { return false; }
  });
  const toggleSide = useCallback(() => setSideCollapsed((c) => {
    try { localStorage.setItem('sideCollapsed', c ? '0' : '1'); } catch { /* private mode */ }
    return !c;
  }), []);
  const [sheet, setSheet] = useState<'' | 'settings' | 'resources' | 'addteam'>('');
  const [toast, setToast] = useState<{ text: string; path?: string } | null>(null);
  const [, tick] = useState(0);
  const [dataVersion, setDataVersion] = useState(0);
  const hashRead = useRef(false);
  const seq = useRef(0);
  const wasSyncing = useRef(false);

  const refreshStatus = useCallback(async () => {
    const s = await api.getStatus();
    // a sync just finished: everything on screen may have changed
    if (wasSyncing.current && !s.syncing) setDataVersion((v) => v + 1);
    wasSyncing.current = s.syncing;
    setStatus(s);
    return s;
  }, []);

  const refreshLookups = useCallback(async () => {
    const [l, v] = await Promise.all([api.getLookups(), api.listViews()]);
    setLookups(l);
    setViews(v);
    if (!hashRead.current) {
      hashRead.current = true;
      if (!readHash(l.today, l.sprints)) applyFilters({}, l.today, l.sprints);
    }
  }, []);

  // ---- teams: each has its own key + cache; switching reloads everything ----
  const afterTeamChange = useCallback(async () => {
    setLookups(null); setSummary(null); setDash(null); setCal(null); setRows(null); setCap(null); setViews([]);
    hashRead.current = false; // the new team starts from its default filters
    const s = await refreshStatus();
    if (s.configured) await refreshLookups();
    setDataVersion((v) => v + 1);
  }, [refreshStatus, refreshLookups]);

  /** rename any team in place (the header title); false = keep editing */
  const renameTeamTo = useCallback(async (id: string, name: string) => {
    try {
      await api.renameTeam(name, id);
      await refreshStatus();
      return true;
    } catch (e: any) {
      setToast({ text: String(e?.message ?? e).replace(/^Error:\s*/, '') });
      return false;
    }
  }, [refreshStatus]);

  const renameTeam = useCallback(async () => {
    if (!status) return;
    const name = await tiny.dialog.prompt('Rename this team', { default: status.team.name, ok: 'Rename', cancel: 'Cancel' });
    if (name?.trim() && name.trim() !== status.team.name) await renameTeamTo(status.team.id, name.trim());
  }, [status, renameTeamTo]);

  /** view one team, or several combined */
  const selectTeams = useCallback(async (ids: string[]) => {
    try { await api.selectTeams(ids); } catch (e: any) { setToast({ text: 'Could not switch team: ' + String(e?.message ?? e) }); return; }
    await afterTeamChange();
    const st = await api.getStatus();
    const names = st.teams.filter((t) => st.selected.includes(t.id)).map((t) => t.name);
    setToast({ text: `Viewing ${names.join(' + ')}` });
  }, [afterTeamChange]);

  const switchTeam = useCallback(async (id: string) => {
    if (id === '__add') { setSheet('addteam'); return; }
    if (id === '__rename') { void renameTeam(); return; }
    if (id === '__all') { void selectTeams((status?.teams ?? []).map((t) => t.id)); return; }
    void selectTeams([id]);
  }, [status?.teams, renameTeam, selectTeams]);

  // boot + backend pushes
  useEffect(() => {
    void refreshStatus().then((s) => { if (s.configured) void refreshLookups(); });
    const offs = [
      tiny.api.on('status-changed', () => { void refreshStatus(); }),
      tiny.api.on('data-changed', () => setDataVersion((v) => v + 1)),
      tiny.api.on('views-changed', () => { void api.listViews().then(setViews); }),
    ];
    const t = setInterval(() => tick((n) => n + 1), 30_000); // keeps "synced N min ago" honest
    return () => { offs.forEach((o) => o()); clearInterval(t); };
  }, [refreshStatus, refreshLookups]);

  useEffect(() => {
    if (status?.configured && dataVersion) void refreshLookups();
  }, [dataVersion, status?.configured, refreshLookups]);

  // data for the current view
  useEffect(() => {
    if (!status?.configured || !lookups) return;
    const n = ++seq.current;
    const f = ui.filters;
    const ok = () => n === seq.current;
    if (ui.view === 'dashboard') { void api.getDashboard(f).then((d) => ok() && setDash(d)); return; }
    if (ui.view === 'myleaves') { void api.getDashboard(f, true).then((d) => ok() && setMine(d)); return; }
    if (ui.view === 'longleave' || ui.view === 'projects' || ui.view === 'people' || ui.view === 'overview' || ui.view === 'release' || ui.view === 'talent' || ui.view === 'quarter' || ui.view === 'bugs' || ui.view === 'sprint' || ui.view === 'sprintperson') return; // these views fetch their own data
    void api.getSummary(f).then((s) => ok() && setSummary(s));
    if (ui.view === 'calendar') void api.getCalendar(f).then((d) => ok() && setCal(d));
    if (ui.view === 'list') void (ui.listMode === 'drafts' ? api.getDrafts(f, ui.sort) : api.getLeave(f, ui.sort)).then((d) => ok() && setRows(d));
    if (ui.view === 'capacity') {
      void api.getCapacity(f, f.preset.startsWith('sprint:') ? f.preset.slice(7) : null, f.preset === 'months').then((d) => ok() && setCap(d));
    }
  }, [ui.filters, ui.view, ui.sort, ui.listMode, status?.configured, lookups, dataVersion]);

  // ---- actions ------------------------------------------------------------------
  const syncNow = useCallback(async () => {
    try { await api.syncNow(); } finally { await refreshStatus(); setDataVersion((v) => v + 1); }
  }, [refreshStatus]);

  // menu bar item: people out today + quick actions
  useTray(status, dataVersion, { sync: () => void syncNow(), settings: () => setSheet('settings') }, groups);

  const doExport = useCallback(async (kind: 'csv' | 'xlsx') => {
    const { filters, sort } = getState();
    const path = await tiny.dialog.saveFile({ types: [kind], name: `leave-${filters.from}-to-${filters.to}` });
    if (!path) return;
    try {
      const r = kind === 'csv' ? await api.exportCsv(filters, sort, path) : await api.exportXlsx(filters, sort, path);
      setToast({ text: `Exported ${r.rows} row${r.rows === 1 ? '' : 's'}`, path: r.path });
    } catch (e: any) { setToast({ text: 'Export failed: ' + String(e?.message ?? e) }); }
  }, []);

  const saveView = useCallback(async () => {
    const name = await tiny.dialog.prompt('Save the current filters as a view', { default: '', ok: 'Save', cancel: 'Cancel' });
    if (!name?.trim()) return;
    setViews(await api.saveView(name.trim(), getState().filters));
    setToast({ text: `Saved view “${name.trim()}”` });
  }, []);

  const deleteView = useCallback(async (name: string) => {
    if (await tiny.dialog.confirm(`Delete the saved view “${name}”?`, { ok: 'Delete', cancel: 'Cancel' })) setViews(await api.deleteView(name));
  }, []);

  const openView = useCallback((name: string) => {
    const v = views.find((x) => x.name === name);
    if (v && lookups) applyFilters(v.filters, lookups.today, lookups.sprints);
  }, [views, lookups]);

  // ---- native menu ---------------------------------------------------------------
  useEffect(() => {
    const configured = !!status?.configured;
    tiny.menu.set([
      { role: 'app', items: [{ id: 'settings', label: 'Settings…', key: ',', enabled: configured }] },
      { title: 'File', items: [
        { id: 'sync', label: 'Sync Now', key: 'r', enabled: configured },
        { separator: true },
        { id: 'export-csv', label: 'Export CSV…', key: 'e', enabled: configured },
        { id: 'export-xlsx', label: 'Export Excel…', key: 'E', enabled: configured },
      ] },
      { role: 'edit' },
      // every board in one menu, a heading per category (like the sidebar)
      { title: 'Boards', items: groups.flatMap((g, gi) => [
        ...(gi ? [{ separator: true }] : []),
        { id: 'group:' + g.title, label: g.title, enabled: false },
        ...g.views.flatMap((v) => [
          { id: 'view:' + v.id, label: `  ${VIEW_MENU_LABEL[v.id] ?? v.label}${ui.view === v.id && !v.subs ? '  ✓' : ''}`, key: VIEW_KEYS[v.id], enabled: configured },
          // a board's parts, one step further in (Release Readiness › Releases, Capacity, Bugs)
          ...(v.subs ?? []).map((x) => ({ id: `view:${v.id}:${x.id}`, label: `      ${x.label}${ui.view === v.id && ui.relTab === x.id ? '  ✓' : ''}`, enabled: configured })),
        ]),
      ]) },
      { title: 'View', items: [
        { id: 'group:appearance', label: 'Appearance', enabled: false },
        ...THEMES.map((t) => ({ id: 'theme:' + t.id, label: `  ${t.label}${theme === t.id ? '  ✓' : ''}` })),
        { separator: true },
        { id: 'toggle-nav', label: 'Toggle Board List', key: 'B', enabled: configured },
        { id: 'toggle-filters', label: 'Toggle Filters', key: 'b', enabled: configured },
        { id: 'resources', label: 'Resources', key: 'R' },
      ] },
      { title: 'Team', items: [
        ...(status?.teams ?? []).map((t) => ({ id: 'team:' + t.id, label: t.name + (status?.selected.includes(t.id) ? '  ✓' : '') })),
        ...((status?.teams.length ?? 0) > 1 ? [{ id: 'team:__all', label: 'View All Teams' }] : []),
        { separator: true },
        { id: 'team:__rename', label: 'Rename Team…' },
        { id: 'team:__add', label: 'Add Team…' },
      ] },
      { title: 'Saved Views', items: [
        { id: 'save-view', label: 'Save Current View…', key: 's', enabled: configured },
        ...(views.length ? [{ separator: true }, ...views.map((v) => ({ id: 'saved:' + v.name, label: v.name, enabled: configured }))] : []),
      ] },
    ]);
  }, [views, status?.configured, status?.teams, status?.selected, theme, ui.view, ui.relTab, groups]);

  useEffect(() => {
    const off = tiny.menu.on((id: string) => {
      if (id === 'sync') void syncNow();
      else if (id === 'export-csv') void doExport('csv');
      else if (id === 'export-xlsx') void doExport('xlsx');
      else if (id === 'settings') setSheet('settings');
      else if (id === 'resources') setSheet((s) => (s === 'resources' ? '' : 'resources'));
      else if (id === 'save-view') void saveView();
      else if (id === 'toggle-filters') toggleSide();
      else if (id === 'toggle-nav') toggleNav();
      else if (id.startsWith('view:release:')) openRelTab(id.slice(13) as RelTab);
      else if (id.startsWith('view:')) setState({ view: id.slice(5) as View });
      else if (id.startsWith('theme:')) setTheme(id.slice(6) as 'system' | 'light' | 'dark');
      else if (id.startsWith('saved:')) openView(id.slice(6));
      else if (id.startsWith('team:')) void switchTeam(id.slice(5));
    });
    return () => { if (typeof off === 'function') off(); };
  }, [syncNow, doExport, saveView, openView, toggleSide, toggleNav, switchTeam]);

  useEffect(() => {
    const on = (e: Event) => setToast({ text: String((e as CustomEvent).detail) });
    window.addEventListener(TOAST_EVENT, on);
    return () => window.removeEventListener(TOAST_EVENT, on);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  // ---- render --------------------------------------------------------------------
  if (!status) return <div className="empty">Starting…</div>;
  const addTeamSheet = sheet === 'addteam' && (
    <SetupView usedColors={status?.teams.map((t) => t.color) ?? []} onCancel={() => setSheet('')} onDone={async () => { setSheet(''); await afterTeamChange(); setToast({ text: 'Team added' }); }} />
  );
  if (!status.configured) {
    return (
      <>
        {status.teams.length > 1 && (
          <div className="setup-teams">
            <TeamHeader teams={status.teams} selected={status.selected} onSelect={selectTeams} onRename={renameTeamTo} onAdd={() => setSheet('addteam')}
            onColor={async (id, c) => { try { await api.setTeamColor(id, c); await refreshStatus(); } catch (e: any) { setToast({ text: String(e?.message ?? e) }); } }} />
          </div>
        )}
        <SetupView key={status.team.id} teamName={status.team.name} teamColor={status.team.color} onDone={afterTeamChange} />
        {addTeamSheet}
        {sheet === 'resources' && <ResourcesPanel onClose={() => setSheet('')} />}
      </>
    );
  }

  const f = ui.filters;
  const sync = syncSummary(status);
  return (
    <TeamColorProvider teams={status.teams}>
    <div className="app">
      <header className="top">
        <div className="brand-stack">
          <TeamHeader teams={status.teams} selected={status.selected} onSelect={selectTeams} onRename={renameTeamTo} onAdd={() => setSheet('addteam')}
            onColor={async (id, c) => { try { await api.setTeamColor(id, c); await refreshStatus(); } catch (e: any) { setToast({ text: String(e?.message ?? e) }); } }} />
          {status.demo && <span className="tag demo">demo data</span>}
        </div>
        {(() => {
          const at = whereAmI(groups, ui.view, ui.view === 'release' ? ui.relTab : undefined);
          return (
            <div className="where">
              {at && <span className="where-t"><span className="muted">{at.group} ›</span> <b>{at.label}</b></span>}
            </div>
          );
        })()}
        <span className={'sync-state small' + (status.lastError || status.jira.errors.length ? ' warn-text' : ' muted')} title={sync.lines.join('\n')}>
          {sync.label}
        </span>
        <button type="button" className={'top-act sync-btn' + (status.syncing ? ' syncing' : '')} onClick={syncNow} disabled={status.syncing} aria-label={status.syncing ? 'Syncing BambooHR and Jira' : 'Sync BambooHR and Jira'} aria-busy={status.syncing}
          title={`Sync BambooHR leave and Jira projects (⌘R)\n${sync.lines.join('\n')}`}><span className="sync-icon" aria-hidden="true">⟳</span><span className="lbl"> {status.syncing ? 'Syncing' : 'Sync'}</span></button>
        <button type="button" className="top-act" onClick={() => doExport('csv')} title="Export CSV (⌘E) · Excel: ⌘⇧E" aria-label="Export"><span aria-hidden="true">⤓</span><span className="lbl"> Export</span></button>
        <button type="button" className="top-act" onClick={() => setTheme(nextTheme(theme))}
          title={`Appearance: ${themeInfo.label} — click for ${THEMES.find((t) => t.id === nextTheme(theme))!.label}`} aria-label={`Appearance: ${themeInfo.label}`}>
          <span aria-hidden="true">{themeInfo.icon}</span><span className="lbl"> {themeInfo.label}</span></button>
        <button type="button" className="top-act" onClick={() => setSheet('settings')} title="Settings (⌘,)" aria-label="Settings"><span aria-hidden="true">⚙</span><span className="lbl"> Settings</span></button>
        <button type="button" className={'icon-btn' + (sideCollapsed ? '' : ' on')} onClick={toggleSide}
          title={(sideCollapsed ? 'Show' : 'Hide') + ' filters (⌘B)'} aria-label="Toggle filters"><span aria-hidden="true">⫶</span><span className="lbl"> Filters</span></button>
      </header>

      <SyncErrorPopup bamboo={status.syncing ? null : status.lastError} jira={status.syncing ? [] : status.jira.errors}
        lastGood={status.lastSyncAt} onRetry={syncNow} onSettings={() => setSheet('settings')} />
      {status.lastError && (
        <div className="banner">
          Sync failed: {status.lastError}. Showing cached data from {status.lastSyncAt ? `the last good sync, ${fmtAgo(status.lastSyncAt)}` : 'no successful sync yet'}.
          <button type="button" className="link" onClick={syncNow}>Retry</button>
        </div>
      )}
      {status.jira.errors.length > 0 && !status.syncing && (
        <div className="banner">
          Jira: {status.jira.errors.length === 1 ? status.jira.errors[0] : `${status.jira.errors.length} projects could not be pulled — ${status.jira.errors.join(' · ')}`}.
          Showing their last pulled data.
          <button type="button" className="link" onClick={syncNow}>Retry</button>
        </div>
      )}

      <div className="body">
        <SideNav groups={groups} view={ui.view} sub={ui.view === 'release' ? ui.relTab : ui.view === 'quarter' ? ui.qpSec ?? undefined : undefined} nav={nav} keys={VIEW_KEYS}
          onPick={(v, sub) => (v === 'release' && sub ? openRelTab(sub as RelTab) : v === 'quarter' && sub ? openQpSection(sub as QpSection) : setState({ view: v, ...(v === 'quarter' ? { qpSec: null } : {}) }))}
          badge={(id) => id === 'projects' && offTrack > 0 ? <span className="band red tab-count" title="Projects off track">{offTrack}</span> : null} />
        <div className="content">
          {ui.view !== 'dashboard' && ui.view !== 'myleaves' && ui.view !== 'longleave' && ui.view !== 'projects' && ui.view !== 'people' && ui.view !== 'overview' && ui.view !== 'release' && ui.view !== 'talent' && ui.view !== 'quarter' && ui.view !== 'bugs' && ui.view !== 'sprint' && ui.view !== 'sprintperson' && <SummaryCards s={summary} range={fmtRange(f.from, f.to)}
            rangeSlot={(ui.view === 'list' || ui.view === 'capacity') && lookups ? (
              <MonthRangePicker today={lookups.today}
                years={[0, 1, 2].map((i) => Number(lookups.today.slice(0, 4)) - 1 + i)}
                value={{ from: ym(f.from), to: ym(f.to) }}
                custom={f.preset !== 'months' && !(f.from.endsWith('-01') && monthDays({ from: ym(f.to), to: ym(f.to) }).to === f.to)}
                onChange={(r) => setFilters({ preset: 'months', ...monthDays(r) })} />
            ) : undefined}
            rangeNote={ui.view === 'capacity' ? (f.preset === 'months' ? 'Capacity shown per month' : `${fmtRange(f.from, f.to)} · per sprint`)
              : f.preset === 'months' ? undefined : fmtRange(f.from, f.to)} />}
          <main className="main">
            <ErrorBoundary view={ui.view}>
            {ui.view === 'dashboard' && <DashboardView data={dash} typeOrder={lookups?.types.map((t) => t.name) ?? []}
              filters={f} version={dataVersion} />}
            {ui.view === 'myleaves' && <MyLeavesView data={mine} typeOrder={lookups?.types.map((t) => t.name) ?? []}
              filters={f} version={dataVersion} />}
            {ui.view === 'longleave' && (
              <LongLeaveView filters={f} version={dataVersion} typeOrder={lookups?.types.map((t) => t.name) ?? []} />
            )}
            {ui.view === 'calendar' && <CalendarView data={cal} today={lookups?.today ?? ''} />}
            {ui.view === 'list' && <ListView rows={rows} sprints={lookups?.sprints} today={lookups?.today} />}
            {ui.view === 'capacity' && <CapacityView periods={cap} filters={f} version={dataVersion} />}
            {ui.view === 'projects' && <ProjectHealthView version={dataVersion} onRed={setOffTrack} />}
            {ui.view === 'people' && <PeopleView version={dataVersion} />}
            {ui.view === 'quarter' && <QuarterPlanView version={dataVersion} />}
            {ui.view === 'release' && <ReleaseBoard version={dataVersion} />}
            {ui.view === 'bugs' && <BugHeatmapBoard version={dataVersion} />}
            {ui.view === 'sprint' && <SprintReportBoard version={dataVersion} />}
            {ui.view === 'sprintperson' && <SprintPersonBoard />}
            {ui.view === 'talent' && talentOn && <TalentBoard version={dataVersion} />}
            {ui.view === 'overview' && <OverviewView version={dataVersion} onOpenProject={() => setState({ view: 'projects' })} />}
            </ErrorBoundary>
          </main>
        </div>
        {lookups && ui.view !== 'myleaves' && ui.view !== 'projects' && ui.view !== 'people' && ui.view !== 'overview' && ui.view !== 'release' && ui.view !== 'talent' && ui.view !== 'quarter' && ui.view !== 'bugs' && ui.view !== 'sprint' && ui.view !== 'sprintperson' && (
          <FilterBar lookups={lookups} views={views} onSaveView={saveView} onDeleteView={deleteView}
            dashboard={ui.view === 'dashboard' || ui.view === 'longleave'} collapsed={sideCollapsed} onToggle={toggleSide} />
        )}
      </div>

      {toast && (
        <div className="toast">
          {toast.text}
          {toast.path && <button type="button" className="link" onClick={() => tiny.app.shell.reveal(toast.path!)}>Show in Finder</button>}
        </div>
      )}
      {sheet === 'settings' && (
        <SettingsSheet key={status.teams.map((t) => t.id + t.name).join()} teams={status.teams} onClose={() => setSheet('')}
          onSignedOut={async () => { setSheet(''); await afterTeamChange(); }} />
      )}
      {sheet === 'resources' && <ResourcesPanel onClose={() => setSheet('')} />}
      {addTeamSheet}
    </div>
    </TeamColorProvider>
  );
}

/** a sync problem (BambooHR or Jira) as a popup — once per distinct error, so
 *  the 15-minute background sync doesn't nag; the banner stays as the reminder */
function SyncErrorPopup({ bamboo, jira, lastGood, onRetry, onSettings }: {
  bamboo: string | null; jira: string[]; lastGood: string | null; onRetry: () => void; onSettings: () => void;
}) {
  const key = JSON.stringify([bamboo, jira]);
  const [seen, setSeen] = useState<string | null>(null);
  const open = (!!bamboo || jira.length > 0) && seen !== key;
  const close = () => setSeen(key);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSeen(key); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, key]);
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="sheet sync-err" role="alertdialog" aria-modal="true" aria-labelledby="sync-err-title">
        <div className="sheet-head"><h2 id="sync-err-title"><span aria-hidden="true">⚠</span> Sync problem</h2></div>
        {bamboo && (
          <section>
            <h3>BambooHR</h3>
            <ul className="sync-err-list">{bamboo.split(' · ').map((m) => <li key={m}>{m}</li>)}</ul>
            <p className="muted small">Showing leave from {lastGood ? `the last good sync, ${fmtAgo(lastGood)}` : 'no successful sync yet'}.</p>
          </section>
        )}
        {jira.length > 0 && (
          <section>
            <h3>Jira</h3>
            <ul className="sync-err-list">{jira.map((m) => <li key={m}>{m}</li>)}</ul>
            <p className="muted small">Showing the last pulled Jira data for these.</p>
          </section>
        )}
        <div className="sync-err-act">
          <button type="button" className="primary" onClick={() => { close(); onRetry(); }} autoFocus>Retry sync</button>
          <button type="button" onClick={() => { close(); onSettings(); }}>Open Settings</button>
          <button type="button" className="link" onClick={close}>Dismiss</button>
        </div>
      </div>
    </div>
  );
}
