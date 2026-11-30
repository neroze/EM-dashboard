// The one Sync: BambooHR leave and every Jira project, refreshed together from
// the header button (⌘R), the tray's Sync Now, or a sync-failure banner's Retry.
// This turns the two sources' state into the words shown for it.
import { fmtAgo } from '../format.ts';
import type { Status } from '../types.ts';

export function syncSummary(s: Status) {
  const j = s.jira;
  const jiraOn = j.configured && j.projects > 0;
  const busy = s.bambooSyncing && j.syncing ? 'Syncing BambooHR + Jira…'
    : s.bambooSyncing ? 'Syncing BambooHR…' : j.syncing ? 'Syncing Jira projects…' : null;
  // the headline is the staler of the two sources
  const oldest = jiraOn && (!j.lastSyncAt || (s.lastSyncAt && j.lastSyncAt < s.lastSyncAt)) ? j.lastSyncAt : s.lastSyncAt;
  const leave = `BambooHR leave: ${s.lastSyncAt ? `synced ${fmtAgo(s.lastSyncAt)}` : 'not synced yet'}`;
  const jira = !j.configured ? 'Jira: not connected (Settings)'
    : !j.projects ? 'Jira: no projects yet'
      : `Jira projects (${j.projects}): ${j.lastSyncAt ? `pulled ${fmtAgo(j.lastSyncAt)}` : 'not all pulled yet'}${j.errors.length ? ` · ${j.errors.length} failed` : ''}`;
  return {
    busy,
    label: busy ?? `Synced ${fmtAgo(oldest)}`,
    /** one line per source */
    lines: [leave, jira],
  };
}
