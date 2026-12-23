// The release capacity widgets' "by assignee" grouping: each assignee re-totalled over just the
// releases a widget shows (one product line, a team's, or all). Pure, so it is tested on its own.
import type { RelAssigneeBurn } from './api.ts';

export interface AssigneeRow {
  name: string; team: string; releases: number; tasks: number; done: number;
  burnedD: number; estimateD: number; remainingD: number; loggedD: number; burnPct: number | null;
}
const NO_ASSIGNEE = 'No assignee';
const r1 = (x: number) => Math.round(x * 10) / 10;

/** assignees with at least one task in a release `keep` accepts (and in `team`, when given), most burned first, "No assignee" last.
 *  Sums are rounded once, after adding; the % is burned ÷ estimate over those releases. */
export function assigneesFor(all: readonly RelAssigneeBurn[], keep: (r: { key: string; project: string }) => boolean, team?: string): AssigneeRow[] {
  return all
    .filter((a) => !team || a.team === team)
    .map((a) => {
      const rel = a.releases.filter(keep);
      const sum = (f: (r: RelAssigneeBurn['releases'][number]) => number) => r1(rel.reduce((n, r) => n + f(r), 0));
      const burnedD = sum((r) => r.burnedD), estimateD = sum((r) => r.estimateD);
      return {
        name: a.name, team: a.team, releases: rel.length, tasks: sum((r) => r.tasks), done: sum((r) => r.done),
        burnedD, estimateD, remainingD: sum((r) => r.remainingD), loggedD: sum((r) => r.loggedD),
        burnPct: estimateD > 0 ? Math.round((burnedD / estimateD) * 100) : null,
      };
    })
    .filter((a) => a.releases > 0)
    .sort((a, b) => Number(a.name === NO_ASSIGNEE) - Number(b.name === NO_ASSIGNEE) || b.burnedD - a.burnedD || a.name.localeCompare(b.name));
}
