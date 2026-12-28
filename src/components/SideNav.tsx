// The boards as a sidebar on the left: one labelled section per category
// (Leave, Projects, Releases, Sprints, Talent), each foldable. It replaces the
// row of tabs that crowded the top bar. The top bar shows
// where you are ("Releases › Bugs"), so you never lose your place.
//
// Two widths: the full list, or a slim rail of icons (each with its name and
// shortcut as a tooltip). The button at the foot of the list and ⌘⇧B switch
// between them, and the choice is remembered, as are folded sections. On a
// narrow window the rail stays and the full list opens over the board (» at the foot or ⌘⇧B): picking
// a board, Esc or a click outside closes it again.
//
// Keyboard: ↑ ↓ move between boards and section headings, Home / End jump to
// the first / last; Enter or Space opens a board or folds a section.
import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { View } from '../state/filters.ts';
import { NavIcon } from './navIcons.tsx';

/** a board's parts, listed under it as a sub-menu (Readiness › Releases, Capacity, Bugs) */
export interface SubView { id: string; label: string }
export interface ViewGroup { title: string; views: { id: View; label: string; subs?: SubView[] }[] }

const COLLAPSED_KEY = 'leave-radar.nav.hidden'; // name kept: an older "hidden" sidebar now opens as the rail
const FOLDED_KEY = 'leave-radar.nav.folded';
const NARROW = '(max-width: 820px)';
const read = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v === null ? d : (JSON.parse(v) as T); } catch { return d; } };
const keep = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* not remembered */ } };

function useMedia(q: string): boolean {
  const [on, setOn] = useState(() => typeof matchMedia === 'function' && matchMedia(q).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(q);
    const f = () => setOn(m.matches);
    f();
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [q]);
  return on;
}

export interface NavState {
  /** the full list is showing (in place, or over the board on a narrow window) */
  expanded: boolean;
  /** the full list is floating over the board (narrow window) */
  overlay: boolean;
  toggle: () => void;
  close: () => void;
}

/** full list or icon rail: remembered on wide windows, a temporary overlay on narrow ones */
export function useNavState(): NavState {
  const [collapsed, setCollapsed] = useState(() => read(COLLAPSED_KEY, false));
  const narrow = useMedia(NARROW);
  const [peek, setPeek] = useState(false);
  useEffect(() => { if (!narrow) setPeek(false); }, [narrow]);
  const toggle = useCallback(() => {
    if (narrow) setPeek((p) => !p);
    else setCollapsed((c) => { keep(COLLAPSED_KEY, !c); return !c; });
  }, [narrow]);
  const close = useCallback(() => setPeek(false), []);
  return { expanded: narrow ? peek : !collapsed, overlay: narrow && peek, toggle, close };
}

/** "Releases › Bugs" (or "Releases › Readiness › Capacity") for the top bar */
export function whereAmI(groups: ViewGroup[], view: View, sub?: string): { group: string; label: string } | null {
  for (const g of groups) {
    const v = g.views.find((x) => x.id === view);
    if (!v) continue;
    const s = v.subs?.find((x) => x.id === sub);
    return s ? { group: `${g.title} › ${v.label}`, label: s.label } : { group: g.title, label: v.label };
  }
  return null;
}

/** ↑ ↓ Home End between the sidebar's buttons */
function onArrows(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-nav]')];
  if (!items.length) return;
  e.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
    : e.key === 'ArrowDown' ? (at + 1) % items.length : (at <= 0 ? items.length : at) - 1;
  items[next].focus();
}

export function SideNav({ groups, view, sub, onPick, badge, keys = {}, nav }: {
  groups: ViewGroup[]; view: View;
  /** the part of the current board that's showing, for boards with a sub-menu */
  sub?: string;
  onPick: (v: View, sub?: string) => void;
  /** extra content after a board's label (e.g. a count) */
  badge?: (id: View) => ReactNode;
  /** a board's ⌘ shortcut key, shown beside it */
  keys?: Partial<Record<View, string>>;
  nav: NavState;
}) {
  const [folded, setFolded] = useState<string[]>(() => read(FOLDED_KEY, [] as string[]));
  const fold = (title: string) => setFolded((f) => { const n = f.includes(title) ? f.filter((x) => x !== title) : [...f, title]; keep(FOLDED_KEY, n); return n; });
  const { expanded, overlay, toggle, close } = nav;

  // the overlay closes on Esc
  useEffect(() => {
    if (!overlay) return;
    const f = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', f, true);
    return () => document.removeEventListener('keydown', f, true);
  }, [overlay, close]);

  const pick = (v: View, s?: string) => { onPick(v, s); if (overlay) close(); };
  const hint = (id: View) => (keys[id] ? `⌘${keys[id]}` : '');

  const list = (
    <nav className={'snav' + (expanded ? '' : ' rail') + (overlay ? ' overlay' : '')} aria-label="Boards" onKeyDown={onArrows}>
      <div className="snav-scroll">
        {groups.map((g) => {
          const here = g.views.some((v) => v.id === view);
          const open = !folded.includes(g.title);
          // a folded section still shows the board you're on, so the highlight never disappears
          const shown = open ? g.views : g.views.filter((v) => v.id === view);
          return (
            <section key={g.title} className={'snav-grp' + (here ? ' here' : '')} aria-label={expanded ? undefined : g.title}>
              {expanded && (
                <button type="button" className="snav-h" data-nav aria-expanded={open} onClick={() => fold(g.title)}
                  title={open ? `Fold ${g.title}` : `Show all ${g.views.length} ${g.title} boards`}>
                  <span className="snav-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
                  <span className="snav-h-t">{g.title}</span>
                  {!open && <span className="snav-n" aria-label={`${g.views.length} boards`}>{g.views.length}</span>}
                </button>
              )}
              <ul className="snav-list">
                {(expanded ? shown : g.views).map((v) => {
                  const on = view === v.id;
                  const b = badge?.(v.id);
                  const subs = v.subs ?? [];
                  const subOn = on ? subs.find((x) => x.id === sub) : undefined;
                  // with a sub-menu the highlight goes on the part; the board itself only reads as current
                  const cls = 'snav-item' + (on ? (subOn && expanded ? ' parent-on' : ' on') : '');
                  const tip = expanded ? (hint(v.id) ? `${v.label} (${hint(v.id)})` : undefined)
                    : `${g.title} › ${v.label}${subOn ? ` › ${subOn.label}` : ''}${hint(v.id) ? `  ${hint(v.id)}` : ''}`;
                  return (
                    <li key={v.id}>
                      <button type="button" data-nav className={cls} aria-current={on && !(subOn && expanded) ? 'page' : undefined}
                        onClick={() => pick(v.id)} aria-label={expanded ? undefined : v.label} title={tip}>
                        <NavIcon view={v.id} />
                        {expanded && <span className="snav-label">{v.label}</span>}
                        {b && <span className="snav-badge">{b}</span>}
                        {expanded && hint(v.id) && !b && <kbd className="snav-key" aria-hidden="true">{hint(v.id)}</kbd>}
                      </button>
                      {expanded && subs.length > 0 && (
                        <ul className="snav-subs" aria-label={`${v.label} parts`}>
                          {subs.map((x) => {
                            const here = subOn?.id === x.id;
                            return (
                              <li key={x.id}>
                                <button type="button" data-nav className={'snav-sub' + (here ? ' on' : '')} aria-current={here ? 'page' : undefined}
                                  onClick={() => pick(v.id, x.id)} title={`${v.label} › ${x.label}`}>
                                  <span className="snav-label">{x.label}</span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      <button type="button" className="snav-foot" data-nav onClick={toggle} aria-expanded={expanded}
        title={(overlay ? 'Close the board list' : expanded ? 'Collapse to icons' : 'Show board names') + ' (⌘⇧B)'}>
        <span className="snav-foot-ic" aria-hidden="true">{expanded ? '«' : '»'}</span>
        {expanded && <span className="snav-label">{overlay ? 'Close' : 'Collapse'}</span>}
      </button>
    </nav>
  );

  if (!overlay) return list;
  // narrow window: the rail keeps its place, the full list floats over the board
  return (
    <>
      <div className="snav-spacer" aria-hidden="true" />
      <div className="snav-backdrop" onClick={close} aria-hidden="true" />
      {list}
    </>
  );
}
