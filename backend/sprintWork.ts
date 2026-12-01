// Sprint work: every ticket assigned to the team in an open or upcoming Jira
// sprint, in any project — so the People board shows a person's real sprint
// load even where the Projects board tracks none of their tickets. Pulled with
// each Sync (and hourly in the background); kept in the settings table, a
// cache rebuilt from Jira (losing it costs one pull).
import * as repo from './db/repo.ts';
import type { ProjectEpic, Ticket } from './domain/projectHealth.ts';
import type { Assignee } from './jira/mappers.ts';

/** the pseudo project the untracked tickets sit under on the People board */
export const SPRINT_WORK_ID = '__sprint';
export const SPRINT_WORK_NAME = 'Not in a project';

export interface SprintWork {
  fetchedAt: string;
  tickets: Ticket[]; epics: ProjectEpic[]; assignees: Assignee[];
  /** Jira account → BambooHR id, from the email lookup */
  people: Record<string, string>;
  /** team members no Jira account was found for */
  unmatched: number;
  /** their BambooHR ids (absent on older pulls) */
  missing?: string[];
  error: string | null;
}

let cache: SprintWork | null | undefined;
export function sprintWork(): SprintWork | null {
  if (cache === undefined) cache = repo.getSetting<SprintWork | null>('sprintWork', null);
  return cache;
}
export function setSprintWork(w: SprintWork | null) { cache = w; repo.setSetting('sprintWork', w); }

/** email → Jira account (null = looked up, none found), with when it was looked up */
type Accounts = Record<string, { id: string | null; at: string; v?: number }>;
export const accounts = () => repo.getSetting<Accounts>('jiraAccounts', {});
export const setAccounts = (a: Accounts) => repo.setSetting('jiraAccounts', a);
