// This viewer's remembered Projects-board state (localStorage), wiping a
// removed project's share of it, and the add/edit project dialog's helpers.
import { api, type ProjectInput } from '../api.ts';

export const PROJECT_OPEN_KEY = 'leave-radar.projects.open';       // the one expanded card (accordion)
export const BURN_OFF_KEY = 'leave-radar.projects.burnbar.off';    // project ids left out of the side bar

/** a removed project leaves nothing behind in this viewer's storage */
export function forgetProjectUi(id: string) {
  try {
    if (JSON.parse(localStorage.getItem(PROJECT_OPEN_KEY) ?? 'null') === id) localStorage.removeItem(PROJECT_OPEN_KEY);
    const off = JSON.parse(localStorage.getItem(BURN_OFF_KEY) ?? '[]');
    if (Array.isArray(off)) localStorage.setItem(BURN_OFF_KEY, JSON.stringify(off.filter((x) => x !== id)));
  } catch { /* storage unavailable: nothing kept */ }
}

/** a blank project starting today, for the add dialog */
export const newProject = (): ProjectInput => ({ key: '', name: '', startDate: new Date().toISOString().slice(0, 10), deadline: '' });

/** save what the editor returns (its display-only fields stripped); the backend pulls it from Jira */
export function saveProjectInput(v: ProjectInput) {
  const { linkedEpics: _l, tracked: _t, issueType: _i, ...input } = v;
  return api.saveProject(input);
}
