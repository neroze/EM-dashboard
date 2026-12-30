// Jira Cloud REST client (read-only). Basic auth with account email + API
// token (id.atlassian.com → Security → API tokens). Never logs the token or
// response bodies — errors carry status + path only.
import { EPIC_FIELDS, mapEpic, mapTicket, nameWords, sameName, TICKET_FIELDS, type Assignee } from './mappers.ts';
import type { ProjectEpic, Ticket } from '../domain/projectHealth.ts';
import { BUG_FIELDS, BURN_FIELDS, COMPANION_FIELDS, mapBurnTask, mapCompanion, mapQuarterBug, mapOutside, mapRecentBug, RECENT_BUG_FIELDS, mapReleaseEpic, mapReleaseTask, OUTSIDE_FIELDS, RELEASE_EPIC_FIELDS, RELEASE_TASK_FIELDS } from './releaseMappers.ts';
import { jiraTime, type SprintChange } from '../domain/sprintScope.ts';
import { BUG_LIMIT, companionJql, COMPANION_LIMIT, type CompanionTicket, EPIC_KEY_HINT, quarterBugJql, recentCustomerBugJql, type RecentBug, RELEASE_EPIC_KEY, RELEASE_PRODUCTS, releaseEpicJql, RELEASE_EPIC_LIMIT, RELEASE_TASK_LIMIT, type BurnTask, type OutsideTicket, type QuarterBug, type ReleaseEpic, type ReleaseTask } from '../domain/release.ts';
import { today } from '../domain/dates.ts';

export class JiraError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function b64(s: string) {
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function createJira(site: string, email: string, token: string, timeoutMs = 30_000) {
  const base = `https://${site}/rest/api/3/`;
  const auth = 'Basic ' + b64(`${email}:${token}`);

  async function request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
    let delay = 1000;
    for (let attempt = 1; ; attempt++) {
      // one timer per attempt, armed until the BODY is read (a connection that dies
      // mid-download while the Mac sleeps must abort, not hang the sync forever)
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
      let res: Response;
      try {
        res = await fetch(path.startsWith('https://') ? path : base + path, {
          method,
          headers: { Authorization: auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: ctl.signal,
        });
      } catch (e: any) {
        if (attempt < 4) { await sleep(delay); delay *= 2; continue; }
        throw new JiraError(`Could not reach Jira (${e?.name === 'AbortError' ? 'timed out' : 'unreachable'}).`, 0);
      }
      if ((res.status === 429 || res.status === 503) && attempt < 4) {
        const ra = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60_000) : delay);
        delay *= 2;
        continue;
      }
      if (!res.ok) {
        const hint = res.status === 401 ? ' — check the email and API token'
          : res.status === 403 ? ' — your Jira account lacks access'
          : res.status === 404 ? ' — not found (check the key and site)'
          : res.status === 410 ? ' — Atlassian has retired this API endpoint' : '';
        throw new JiraError(`Jira ${res.status} on ${path.split('?')[0]}${hint}`, res.status);
      }
      let text: string;
      try { text = await res.text(); }
      catch (e: any) {
        if (attempt < 4) { await sleep(delay); delay *= 2; continue; }
        throw new JiraError(`Lost the connection to Jira (${e?.name === 'AbortError' ? 'timed out' : 'connection lost'}).`, 0);
      }
      return text ? JSON.parse(text) : null;
      } finally { clearTimeout(timer); }
    }
  }

  /** every issue for a JQL query (paged) */
  async function search(jql: string, fields: string[], cap = 2000): Promise<any[]> {
    const out: any[] = [];
    let nextPageToken: string | undefined;
    while (out.length < cap) {
      const r = await request('POST', 'search/jql', { jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) });
      out.push(...(r?.issues ?? []));
      nextPageToken = r?.nextPageToken;
      if (!nextPageToken || r?.isLast) break;
    }
    return out;
  }

  /** one page of up to `max` issues, and whether Jira has more */
  async function page(jql: string, fields: string[], max: number): Promise<{ issues: any[]; more: boolean }> {
    const issues: any[] = [];
    let nextPageToken: string | undefined;
    for (;;) {
      const r = await request('POST', 'search/jql', { jql, fields, maxResults: Math.min(100, max - issues.length), ...(nextPageToken ? { nextPageToken } : {}) });
      issues.push(...(r?.issues ?? []));
      nextPageToken = r?.nextPageToken;
      const more = !!nextPageToken && !r?.isLast;
      if (!more || issues.length >= max || !(r?.issues ?? []).length) return { issues: issues.slice(0, max), more: more || issues.length > max };
    }
  }

  let sprintField: string | null | undefined;
  /** the Sprint custom field's id differs per site */
  async function sprintFieldId(): Promise<string | null> {
    if (sprintField !== undefined) return sprintField;
    const list: any[] = (await request('GET', 'field')) ?? [];
    sprintField = list.find((f) => f?.schema?.custom === 'com.pyxis.greenhopper.jira:gh-sprint')?.id ?? null;
    return sprintField ?? null;
  }

  return {
    /** the token's account — used to check credentials */
    myself: () => request('GET', 'myself'),

    /** every Jira project this account can browse (paged) */
    async listProjects(): Promise<{ key: string; name: string }[]> {
      const out: { key: string; name: string }[] = [];
      for (let at = 0; at < 5000; at += 100) {
        const r = await request('GET', `project/search?startAt=${at}&maxResults=100&orderBy=key`);
        for (const p of r?.values ?? []) if (typeof p?.key === 'string') out.push({ key: p.key, name: String(p.name ?? p.key).slice(0, 120) });
        if (r?.isLast !== false || !(r?.values ?? []).length) break;
      }
      return out;
    },

    /** the site's fields (custom field ids differ per site: names are resolved against this) */
    async listFields(): Promise<{ id: string; name: string; custom: boolean; clauseNames: string[] }[]> {
      const list: any[] = (await request('GET', 'field')) ?? [];
      return list.filter((f) => typeof f?.id === 'string').map((f) => ({ id: f.id, name: String(f.name ?? f.id), custom: !!f.custom, clauseNames: Array.isArray(f.clauseNames) ? f.clauseNames.map(String) : [] }));
    },

    /** up to `max` raw issues for a JQL, and whether Jira had more */
    searchPage: (jql: string, fields: string[], max: number) => page(jql, fields, max),

    /** a sprint's goal and state from the Agile API (numeric id only) — null when Jira won't say */
    async sprintGoal(id: string): Promise<{ goal: string | null; state: string | null } | null> {
      if (!/^\d{1,9}$/.test(id)) return null;
      try {
        const r = await request('GET', `https://${site}/rest/agile/1.0/sprint/${id}`);
        return { goal: typeof r?.goal === 'string' && r.goal.trim() ? r.goal.trim() : null, state: typeof r?.state === 'string' ? r.state : null };
      } catch (e) {
        if (e instanceof JiraError && e.status !== 0 && e.status !== 401) return null; // no board access / unknown sprint: the goal is optional
        throw e;
      }
    },

    /** a board's sprints from the Agile API (every state, paged): id, name, start and end as Jira has them */
    async boardSprints(board: number): Promise<{ id: string; name: string; start: string | null; end: string | null }[]> {
      const out: { id: string; name: string; start: string | null; end: string | null }[] = [];
      for (let at = 0; at < 1000;) {
        const r = await request('GET', `https://${site}/rest/agile/1.0/board/${board}/sprint?startAt=${at}&maxResults=50`);
        const vals: any[] = Array.isArray(r?.values) ? r.values : [];
        for (const v of vals) {
          if (v?.id === undefined || typeof v?.name !== 'string') continue;
          out.push({ id: String(v.id), name: v.name, start: typeof v.startDate === 'string' ? v.startDate : null, end: typeof v.endDate === 'string' ? v.endDate : null });
        }
        if (r?.isLast !== false || !vals.length) break;
        at += vals.length;
      }
      return out;
    },

    /** each ticket's Sprint-field history and created date: what sprint scope
     *  is built from. Bulk changelog (one call per 1000 issues, Sprint field
     *  only); if the site lacks it, one call per issue. */
    async sprintHistory(keys: string[]): Promise<{ history: Record<string, SprintChange[]>; created: Record<string, string> }> {
      const sf = await sprintFieldId();
      const history: Record<string, SprintChange[]> = {}, created: Record<string, string> = {};
      if (!keys.length || !sf) return { history, created };
      const idToKey = new Map<string, string>();
      for (let i = 0; i < keys.length; i += 100) {
        for (const r of await search(`key in (${keys.slice(i, i + 100).join(', ')})`, ['created'])) {
          idToKey.set(String(r.id), r.key);
          const c = jiraTime(r.fields?.created);
          if (c) created[r.key] = c;
          history[r.key] = [];
        }
      }
      const split = (ids: unknown, names: unknown) => {
        const ns = String(names ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        const is = String(ids ?? '').split(',').map((s) => s.trim());
        return ns.map((name, i) => ({ id: is[i] || null, name }));
      };
      const take = (key: string, histories: any[]) => {
        for (const h of histories ?? []) {
          for (const it of h.items ?? []) {
            if (it.fieldId !== sf && String(it.field).toLowerCase() !== 'sprint') continue;
            const at = jiraTime(h.created); // epoch ms from the bulk endpoint, ISO from the per-issue one
            if (!at) continue;
            (history[key] ??= []).push({ at, from: split(it.from, it.fromString), to: split(it.to, it.toString) });
          }
        }
      };
      try {
        for (let i = 0; i < keys.length; i += 1000) {
          let nextPageToken: string | undefined;
          do {
            const r = await request('POST', 'changelog/bulkfetch', { issueIdsOrKeys: keys.slice(i, i + 1000), fieldIds: [sf], maxResults: 1000, ...(nextPageToken ? { nextPageToken } : {}) });
            for (const l of r?.issueChangeLogs ?? []) { const k = idToKey.get(String(l.issueId)); if (k) take(k, l.changeHistories); }
            nextPageToken = r?.nextPageToken;
          } while (nextPageToken);
        }
      } catch (e) {
        if (!(e instanceof JiraError) || ![400, 404, 405].includes(e.status)) throw e;
        for (const k of keys) {
          for (let at = 0; ; at += 100) {
            const r = await request('GET', `issue/${encodeURIComponent(k)}/changelog?startAt=${at}&maxResults=100`);
            take(k, r?.values ?? []);
            if (r?.isLast !== false || !(r?.values ?? []).length) break;
          }
        }
      }
      return { history, created };
    },

    /** why `key` came back 404: Jira answers 404 (not 403) for anything the
     *  account may not see, so ask in turn — does Jira accept the token, can
     *  this account browse the key's project — and say which one failed. */
    async explain404(key: string): Promise<string> {
      const project = key.split('-')[0];
      try { await request('GET', 'myself'); }
      catch (e) {
        if (e instanceof JiraError && (e.status === 401 || e.status === 403)) return 'Jira rejected the email + API token in Settings (wrong email for this token, or the token was revoked)';
        return e instanceof JiraError ? e.message : 'Could not reach Jira.';
      }
      let canBrowse: boolean | null = null;
      try {
        const r = await request('GET', `mypermissions?projectKey=${encodeURIComponent(project)}&permissions=BROWSE_PROJECTS`);
        canBrowse = !!r?.permissions?.BROWSE_PROJECTS?.havePermission;
      } catch (e) {
        if (e instanceof JiraError && e.status === 404) canBrowse = false; // the project itself is invisible to this account
        else return e instanceof JiraError ? e.message : 'Could not reach Jira.';
      }
      if (!canBrowse) return `the Jira account in Settings can sign in but cannot browse project ${project} — ask a Jira admin to restore its access (project role or group), or use an account that has it`;
      return `${key} is not visible: it was deleted or moved to another key, or an issue security level hides it from this account`;
    },

    /** a Confluence page on the same Atlassian site, rendered as HTML (body.view: date chips are
     *  <time datetime>, status macros plain text). Read-only; the same email + API token as Jira. */
    async confluencePage(id: string): Promise<{ id: string; title: string; html: string; version: number | null; url: string }> {
      if (!/^\d{1,15}$/.test(id)) throw new JiraError('A Confluence page id is digits only.', 400);
      let r: any;
      // v2 pages API: the v1 /wiki/rest/api/content endpoint is retired on Atlassian Cloud (410 Gone)
      try { r = await request('GET', `https://${site}/wiki/api/v2/pages/${id}?body-format=view`); }
      catch (e) {
        if (e instanceof JiraError && (e.status === 401 || e.status === 403 || e.status === 404))
          throw new JiraError(`Confluence ${e.status}: the Jira account in Settings cannot read page ${id}${e.status === 401 ? ' (check the email and API token)' : ' (it needs view access to the page)'}.`, e.status);
        throw e;
      }
      const html = r?.body?.view?.value;
      if (typeof html !== 'string') throw new JiraError(`Confluence returned no body for page ${id}.`, 502);
      const webui = typeof r?._links?.webui === 'string' ? r._links.webui : `/pages/${id}`;
      return { id, title: String(r?.title ?? ''), html, version: typeof r?.version?.number === 'number' ? r.version.number : null, url: `https://${site}/wiki${webui}` };
    },

    /** a read from the Confluence v2 API on the same site (`path` after /wiki/api/v2/, or a `_links.next`
     *  path starting /wiki/), same email + API token. 401/403/404 say which content the account can't read. */
    async wiki(path: string): Promise<any> {
      const url = path.startsWith('/wiki/') ? `https://${site}${path}` : `https://${site}/wiki/api/v2/${path}`;
      try { return await request('GET', url); }
      catch (e) {
        if (e instanceof JiraError && (e.status === 401 || e.status === 403 || e.status === 404))
          throw new JiraError(`Confluence ${e.status} on ${url.replace(/^https:\/\/[^/]+/, '').split('?')[0]}${e.status === 401 ? ' (check the email and API token)' : ' (the Jira account in Settings needs view access to it)'}.`, e.status);
        throw e;
      }
    },

    /** this quarter's release epics (newest 30) in one product line's project (a RELEASE_PRODUCTS key, never user text) */
    async releaseEpics(project: string): Promise<ReleaseEpic[]> {
      if (!RELEASE_PRODUCTS.some((p) => p.project === project)) throw new JiraError(`${project} is not a release product's project.`, 400);
      const { issues } = await page(releaseEpicJql(project, today()), RELEASE_EPIC_FIELDS, RELEASE_EPIC_LIMIT);
      return issues.map(mapReleaseEpic).filter((e): e is ReleaseEpic => !!e);
    },

    /** time fields of every child of some release epics (keys checked; 40 per query, at most `max` tasks in all) */
    async releaseBurnTasks(epicKeys: string[], max = 3000): Promise<{ tasks: BurnTask[]; incomplete: boolean }> {
      const keys = epicKeys.filter((k) => RELEASE_EPIC_KEY.test(k));
      const tasks: BurnTask[] = [];
      let incomplete = false;
      for (let i = 0; i < keys.length; i += 40) {
        const left = max - tasks.length;
        if (left <= 0) { incomplete = true; break; }
        const { issues, more } = await page(`parent in (${keys.slice(i, i + 40).join(',')}) ORDER BY key ASC`, BURN_FIELDS, left);
        incomplete ||= more;
        for (const raw of issues) { const t = mapBurnTask(raw); if (t) tasks.push(t); }
      }
      return { tasks, incomplete };
    },

    /** bugs created this quarter in one product line's project */
    async quarterBugs(project: string, max = BUG_LIMIT): Promise<{ bugs: QuarterBug[]; incomplete: boolean }> {
      const { issues, more } = await page(quarterBugJql(project, today()), BUG_FIELDS, max);
      return { bugs: issues.map(mapQuarterBug).filter((b): b is QuarterBug => !!b), incomplete: more };
    },

    /** the epic itself and its children (at most 100; `incomplete` when there are more) */
    async releaseTasks(epicKey: string): Promise<{ epic: ReleaseEpic; tasks: ReleaseTask[]; incomplete: boolean }> {
      if (!RELEASE_EPIC_KEY.test(epicKey)) throw new JiraError(EPIC_KEY_HINT, 400);
      const epic = mapReleaseEpic(await request('GET', `issue/${epicKey}?fields=${RELEASE_EPIC_FIELDS.join(',')}`));
      if (!epic) throw new JiraError(`Jira returned nothing for ${epicKey}.`, 404);
      const { issues, more } = await page(`parent = ${epicKey} ORDER BY key ASC`, RELEASE_TASK_FIELDS, RELEASE_TASK_LIMIT);
      return { epic, tasks: issues.map(mapReleaseTask).filter((t): t is ReleaseTask => !!t), incomplete: more };
    },

    /** customer-reported bugs created in the last `days` days in one release project (newest `max`) */
    async recentCustomerBugs(project: string, days: number, max = 100): Promise<{ bugs: RecentBug[]; incomplete: boolean; jql: string }> {
      const jql = recentCustomerBugJql(project, days);
      const { issues, more } = await page(jql, RECENT_BUG_FIELDS, max);
      return { bugs: issues.map(mapRecentBug).filter((b): b is RecentBug => !!b), incomplete: more, jql: jql.replace(/ ORDER BY .*$/, '') };
    },

    /** a companion project's open tickets and those done since `since` (it keeps no fix versions) */
    async companionTickets(project: string, since: string, max = COMPANION_LIMIT): Promise<{ tickets: CompanionTicket[]; incomplete: boolean; jql: string }> {
      const jql = companionJql(project, since);
      const { issues, more } = await page(jql, COMPANION_FIELDS, max);
      return { tickets: issues.map(mapCompanion).filter((t): t is CompanionTicket => !!t), incomplete: more, jql: jql.replace(/ ORDER BY .*$/, '') };
    },

    /** decision 5: issues in the release's fix version that are not children of the epic */
    async outsideEpic(versionId: string, epicKey: string, max = 200): Promise<{ tickets: OutsideTicket[]; incomplete: boolean }> {
      if (!/^\d{1,12}$/.test(versionId) || !RELEASE_EPIC_KEY.test(epicKey)) return { tickets: [], incomplete: false };
      const { issues, more } = await page(`fixVersion = ${versionId} AND key != ${epicKey} AND (parent is EMPTY OR parent != ${epicKey}) ORDER BY key ASC`, OUTSIDE_FIELDS, max);
      return { tickets: issues.map(mapOutside).filter((t): t is OutsideTicket => !!t), incomplete: more };
    },

    /** display names for account ids (Jira's bulk user lookup, 90 a request); unknown ids are left out */
    async userNames(ids: string[]): Promise<Map<string, string>> {
      const out = new Map<string, string>();
      const list = [...new Set(ids.filter((x) => /^[\w:-]{10,128}$/.test(x)))];
      for (let i = 0; i < list.length; i += 90) {
        const qs = list.slice(i, i + 90).map((a) => `accountId=${encodeURIComponent(a)}`).join('&');
        const r = await request('GET', `user/bulk?${qs}&maxResults=90`);
        for (const u of Array.isArray(r?.values) ? r.values : []) if (u?.accountId && u.displayName) out.set(String(u.accountId), String(u.displayName));
      }
      return out;
    },

    /** one account's display name (null: Jira has none for it) */
    async userName(accountId: string): Promise<string | null> {
      const r = await request('GET', `user?accountId=${encodeURIComponent(accountId)}`);
      return r?.displayName ? String(r.displayName) : null;
    },

    /** people by name for a picker: active Atlassian accounts, display name and account id only */
    async searchUsers(query: string, max = 10): Promise<{ accountId: string; name: string }[]> {
      const q = query.trim().slice(0, 80);
      if (q.length < 2) return [];
      const r = await request('GET', `user/search?query=${encodeURIComponent(q)}&maxResults=${Math.min(50, max * 2)}`);
      return (Array.isArray(r) ? r : []).filter((u: any) => u?.accountId && u.accountType === 'atlassian' && u.active !== false)
        .slice(0, max).map((u: any) => ({ accountId: String(u.accountId), name: String(u.displayName ?? 'Unnamed') }));
    },

    /** a person's Jira account: by work email, else by name (Jira's email can
     *  differ from BambooHR's, or be hidden) — null when there's no single match */
    async findAccount(email: string | null, name: string): Promise<string | null> {
      const users = async (q: string) => {
        const r = await request('GET', `user/search?query=${encodeURIComponent(q)}&maxResults=20`);
        return (Array.isArray(r) ? r : []).filter((u: any) => u?.accountId && u.accountType === 'atlassian' && u.active !== false);
      };
      if (email) {
        const us = await users(email);
        const exact = us.find((u: any) => typeof u.emailAddress === 'string' && u.emailAddress.toLowerCase() === email.toLowerCase());
        if (exact) return String(exact.accountId);
        if (us.length === 1) return String(us[0].accountId);
      }
      // by name: every word of the shorter name in the longer ("A B" ↔ "A M B"), and only one such user
      const mine = nameWords(name);
      if (!mine.length) return null;
      const queries = [name, `${mine[0]} ${mine[mine.length - 1]}`, ...(email ? [email.split('@')[0].replace(/[._-]+/g, ' ')] : [])];
      for (const q of [...new Set(queries)]) {
        const hits = (await users(q)).filter((u: any) => sameName(name, String(u.displayName ?? '')));
        if (hits.length === 1) return String(hits[0].accountId);
        if (hits.length > 1) return null; // ambiguous: link by hand
      }
      return null;
    },

    /** who holds tickets in open / upcoming sprints of these Jira projects,
     *  other than `except` — finds team members the account lookup missed */
    async sprintAssignees(projects: string[], except: string[]): Promise<Assignee[]> {
      if (!projects.length) return [];
      const keys = projects.map((p) => `"${p.replace(/"/g, '')}"`).join(', ');
      const not = except.length ? ` AND assignee not in (${except.map((a) => `"${a.replace(/"/g, '')}"`).join(', ')})` : '';
      const out = new Map<string, Assignee>();
      for (const r of await search(`project in (${keys}) AND (sprint in openSprints() OR sprint in futureSprints()) AND assignee is not EMPTY${not}`, ['assignee'], 5000)) {
        const a = r?.fields?.assignee;
        if (a?.accountId && !out.has(a.accountId)) out.set(String(a.accountId), { accountId: String(a.accountId), name: a.displayName ? String(a.displayName) : null, email: a.emailAddress ? String(a.emailAddress) : null });
      }
      return [...out.values()];
    },

    /** every ticket assigned to these accounts in an open or upcoming sprint
     *  (plus those finished in sprints closed in the last 180 days),
     *  in any project: the sprint view regardless of what the Projects board
     *  tracks. Grouped under their epic; a sub-task under its story's epic; no
     *  epic → under the Jira project's key ("no epic"). */
    async sprintWork(accountIds: string[]): Promise<{ tickets: Ticket[]; epics: ProjectEpic[]; assignees: Assignee[] }> {
      const sf = await sprintFieldId();
      if (!sf || !accountIds.length) return { tickets: [], epics: [], assignees: [] };
      const raw: any[] = [];
      for (let i = 0; i < accountIds.length; i += 40) {
        const ids = accountIds.slice(i, i + 40).map((a) => `"${a.replace(/"/g, '')}"`).join(', ');
        // open + upcoming sprints, and what was finished in sprints closed this half-year (the trend's past)
        raw.push(...await search(`assignee in (${ids}) AND (sprint in openSprints() OR sprint in futureSprints() OR (sprint in closedSprints() AND resolved >= -180d)) ORDER BY rank`, [...TICKET_FIELDS, sf], 5000));
      }
      const assignees = new Map<string, Assignee>();
      const tickets: Ticket[] = [];
      for (const r of raw) {
        const t = mapTicket(r, tickets.length, sf);
        if (!t) continue;
        const { assignee, ...ticket } = t;
        if (assignee) assignees.set(assignee.accountId, assignee);
        tickets.push(ticket);
      }
      // the parents: epics, or (for sub-tasks) stories whose own parent is the epic
      const info = new Map<string, any>();
      const fetch = async (keys: string[]) => {
        const need = [...new Set(keys)].filter((k) => k && !info.has(k));
        for (let i = 0; i < need.length; i += 100) {
          for (const r of await search(`key in (${need.slice(i, i + 100).join(', ')})`, [...EPIC_FIELDS, 'issuetype', 'parent'], 1000)) info.set(r.key, r);
        }
      };
      await fetch(tickets.map((t) => t.epicKey));
      const isEpic = (r: any) => r?.fields?.issuetype?.hierarchyLevel === 1 || /epic/i.test(String(r?.fields?.issuetype?.name ?? ''));
      for (const t of tickets) {
        const par = info.get(t.epicKey);
        if (par && !isEpic(par)) { t.parentKey = t.epicKey; t.epicKey = String(par.fields?.parent?.key ?? ''); t.subtask = true; }
      }
      await fetch(tickets.map((t) => t.epicKey));
      const epics = new Map<string, ProjectEpic>();
      for (const t of tickets) {
        const e = t.epicKey ? info.get(t.epicKey) : null;
        if (e && isEpic(e)) { if (!epics.has(t.epicKey)) epics.set(t.epicKey, mapEpic(e)!); continue; }
        const proj = t.key.split('-')[0];
        t.epicKey = proj; // no epic: grouped under the Jira project (its key opens the project)
        if (!epics.has(proj)) epics.set(proj, { key: proj, summary: `No epic (${proj})`, status: '', done: false, dueDate: null, estimateDays: null, quarters: [] });
      }
      return { tickets, epics: [...epics.values()], assignees: [...assignees.values()] };
    },

    /** one epic with its own original estimate (quarter planning); throws on a key that isn't an epic */
    async epic(key: string): Promise<ProjectEpic> {
      const raw = await request('GET', `issue/${encodeURIComponent(key)}?fields=${[...new Set([...EPIC_FIELDS, 'issuetype'])].join(',')}`);
      const type = raw?.fields?.issuetype;
      if (!(type?.hierarchyLevel === 1 || /epic/i.test(String(type?.name ?? '')))) throw new JiraError(`${key} is a ${type?.name ?? 'issue'}, not an epic.`, 400);
      const e = mapEpic(raw);
      if (!e) throw new JiraError(`Jira returned nothing for ${key}.`, 404);
      return e;
    },

    /** what a project tracks, by `track`:
     *   'idea' — the epics linked to (or under) the key, and their tickets
     *   'epic' — the key's own tickets; with none, the key itself is the one ticket
     *   'auto' — Idea → 'idea'; Epic → its own tickets, else its linked epics
     *            (an epic used as an umbrella); Task/Story/Bug → itself */
    async project(key: string, track: ProjectTrack = 'auto'): Promise<ProjectSnapshot> {
      const idea = await request('GET', `issue/${encodeURIComponent(key)}?fields=${[...new Set([...EPIC_FIELDS, 'issuetype'])].join(',')}`);
      const type = idea?.fields?.issuetype;
      const typeName = String(type?.name ?? '');
      const isEpicType = type?.hierarchyLevel === 1 || /epic/i.test(typeName);
      const linkedEpics = async () => (await search(`issuetype = Epic AND (issue in linkedIssues("${key}") OR parent = ${key}) ORDER BY rank`, EPIC_FIELDS))
        .map(mapEpic).filter((e): e is ProjectEpic => !!e);
      const hasChildren = async () => (await search(`parent = ${key} AND issuetype != Epic`, ['summary'], 1)).length > 0;
      let mode: 'idea' | 'epic' = track === 'idea' ? 'idea' : track === 'epic' ? 'epic'
        : /idea/i.test(typeName) ? 'idea' : 'epic';
      let epics: ProjectEpic[] = [];
      if (mode === 'idea') epics = await linkedEpics();
      else if (track === 'auto' && isEpicType && !(await hasChildren())) {
        epics = await linkedEpics();     // an umbrella epic (COS-3815): its linked epics carry the work
        if (epics.length) mode = 'idea';
      }
      if (mode === 'epic' || !epics.length) epics = [mapEpic(idea)!];
      const sf = await sprintFieldId();
      const tickets: ProjectSnapshot['tickets'] = [];
      const assignees = new Map<string, Assignee>();
      const fields = sf ? [...TICKET_FIELDS, sf] : TICKET_FIELDS;
      const add = (r: any, epicOf?: Map<string, string>) => {
        const t = mapTicket(r, tickets.length, sf);
        if (!t) return;
        const { assignee, ...ticket } = t;
        if (epicOf) { ticket.parentKey = ticket.epicKey; ticket.epicKey = epicOf.get(ticket.epicKey) ?? ''; ticket.subtask = true; } // sub-task → its story's epic
        if (!ticket.epicKey) return;
        if (assignee) assignees.set(assignee.accountId, assignee);
        tickets.push(ticket);
      };
      // the epics' children (closed ones too: Delivered and the change table need them)
      for (let i = 0; i < epics.length; i += 40) {
        const keys = epics.slice(i, i + 40).map((e) => e.key).join(', ');
        for (const r of await search(`parent in (${keys}) ORDER BY rank`, fields)) add(r);
      }
      // nothing under the key (a task, or an empty epic tracked on its own): the
      // key itself is the work, so its own estimate and time drive the numbers
      if (!tickets.length && epics.length === 1 && epics[0].key === key) {
        for (const r of await search(`key = ${key}`, fields, 1)) { r.fields = { ...r.fields, parent: { key } }; add(r); }
      }
      // their sub-tasks, which inherit the story's epic
      const storyEpic = new Map(tickets.map((t) => [t.key, t.epicKey]));
      const stories = [...storyEpic.keys()];
      for (let i = 0; i < stories.length; i += 100) {
        for (const r of await search(`parent in (${stories.slice(i, i + 100).join(', ')}) ORDER BY rank`, fields, 5000)) add(r, storyEpic);
      }
      return {
        key, tracked: mode, issueType: typeName, summary: String(idea?.fields?.summary ?? ''), status: String(idea?.fields?.status?.name ?? ''),
        dueDate: typeof idea?.fields?.duedate === 'string' ? idea.fields.duedate : null,
        estimateDays: mapEpic(idea)?.estimateDays ?? null, // the project's high-level original estimate: the baseline
        fetchedAt: new Date().toISOString(), epics, tickets, assignees: [...assignees.values()],
      };
    },
  };
}

/** what a project pulls from Jira — see project() */
export type ProjectTrack = 'auto' | 'idea' | 'epic';

export interface ProjectSnapshot {
  key: string; summary: string; status: string; dueDate: string | null; fetchedAt: string;
  /** how it was pulled: the key's linked epics, or the key's own tickets (absent on older snapshots) */
  tracked?: 'idea' | 'epic'; issueType?: string;
  /** original estimate on the project's own issue (absent on older snapshots) */
  estimateDays?: number | null;
  epics: ProjectEpic[]; tickets: Ticket[]; assignees: Assignee[];
}
