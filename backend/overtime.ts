// Overtime from HR's Confluence databases — the fetching half (domain/overtime.ts holds the
// rules). Finds each year's month databases under the year page, reads their rows through the
// Confluence v2 databases API (experimental on Atlassian's side), with the same email + API token
// as Jira. Kept in memory for a few minutes so flipping between people doesn't re-read HR's
// pages; never written to disk.
import { createJira, JiraError } from './jira/client.ts';
import { otEntryOf, otMonthsFor, otPeriod, OT_SPACE_ID, OT_YEAR_PAGES, OT_YEAR_TITLE, projectOvertime, type OtEntry, type OtSource, type ProjectOtData, type ProjectOtQuery } from './domain/overtime.ts';

type Jira = ReturnType<typeof createJira>;
const TTL = 10 * 60_000;
const MAX_PAGES = 40;

interface MonthDb { id: string; title: string; month: string; from: string; to: string }
const years = new Map<number, { at: number; dbs: MonthDb[] }>();
const rows = new Map<string, { at: number; entries: OtEntry[] }>();
const fresh = (at: number) => Date.now() - at < TTL;
const msg = (e: unknown) => (e instanceof JiraError || e instanceof Error ? e.message : String(e));

/** every result of a v2 list, following _links.next */
async function all(jira: Jira, path: string): Promise<any[]> {
  const out: any[] = [];
  let next: string | null = path;
  for (let n = 0; next && n < MAX_PAGES; n++) {
    const r: any = await jira.wiki(next);
    out.push(...(Array.isArray(r?.results) ? r.results : []));
    const l = r?._links?.next;
    next = typeof l === 'string' && l.startsWith('/wiki/') ? l : null;
  }
  return out;
}

async function yearPage(jira: Jira, y: number): Promise<string | null> {
  if (OT_YEAR_PAGES[y]) return OT_YEAR_PAGES[y];
  const r = await jira.wiki(`pages?space-id=${OT_SPACE_ID}&title=${encodeURIComponent(OT_YEAR_TITLE(y))}&limit=5`);
  const id = (Array.isArray(r?.results) ? r.results : []).find((p: any) => /^\d+$/.test(String(p?.id ?? '')))?.id;
  return id ? String(id) : null;
}

/** a year's "Overtime Record (…)" databases, each with its pay period (from the month page's title) */
async function yearDbs(jira: Jira, y: number): Promise<MonthDb[]> {
  const hit = years.get(y);
  if (hit && fresh(hit.at)) return hit.dbs;
  const root = await yearPage(jira, y);
  if (!root) { years.set(y, { at: Date.now(), dbs: [] }); return []; }
  const tree = await all(jira, `pages/${root}/descendants?depth=2&limit=250`);
  const titles = new Map(tree.map((x) => [String(x?.id), String(x?.title ?? '')]));
  const dbs: MonthDb[] = [];
  for (const x of tree) {
    const title = String(x?.title ?? '');
    if (x?.type !== 'database' || !/^\s*over\s*time\s+record/i.test(title)) continue;
    const p = otPeriod(titles.get(String(x?.parentId)) ?? '') ?? otPeriod(title);
    if (p) dbs.push({ id: String(x.id), title, ...p });
  }
  years.set(y, { at: Date.now(), dbs });
  return dbs;
}

interface Field { id: string; name: string; options: Map<string, string> }
/** a cell as text, whatever shape the API gives the field type (text, number, date, user, select) */
function cellText(v: any, f?: Field): string {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return v.map((x) => cellText(x, f)).filter(Boolean).join(', ');
  if (typeof v.plain === 'string') return v.plain;
  // a user: its id, and its name when the API gives one (the entry keeps both)
  if (typeof v.accountId === 'string') { const nm = v.displayName ?? v.publicName ?? v.name; return typeof nm === 'string' && nm.trim() ? `${v.accountId} ${nm.trim()}` : v.accountId; }
  if (Array.isArray(v.accountIds)) return v.accountIds.map(String).join(', ');
  if (typeof v.label === 'string') return v.label;
  if (typeof v.id === 'string' && f?.options.has(v.id)) return f.options.get(v.id)!;
  if ('value' in v) return cellText(v.value, f);
  if (Array.isArray(v.users)) return cellText(v.users, f);
  return typeof v.id === 'string' ? v.id : '';
}

async function dbEntries(jira: Jira, id: string): Promise<OtEntry[]> {
  const hit = rows.get(id);
  if (hit && fresh(hit.at)) return hit.entries;
  const fields: Field[] = (await all(jira, `databases/${id}/fields?limit=250`)).map((f) => ({
    id: String(f?.id ?? ''), name: String(f?.name ?? ''),
    options: new Map((Array.isArray(f?.settings?.options) ? f.settings.options : []).map((o: any) => [String(o?.id), String(o?.label ?? o?.name ?? '')])),
  }));
  const byId = new Map(fields.map((f) => [f.id, f]));
  const entries: OtEntry[] = [];
  for (const r of await all(jira, `databases/${id}/entries?limit=250`)) {
    const row: Record<string, string> = {};
    for (const [fid, v] of Object.entries(r?.values ?? {})) { const f = byId.get(fid); if (f) row[f.name] = cellText(v, f); }
    const e = otEntryOf(row);
    if (e) entries.push(e);
  }
  rows.set(id, { at: Date.now(), entries });
  return entries;
}

/** OT dated from..to, from every month database that can hold it */
export async function overtimeFor(jira: Jira, site: string, from: string, to: string): Promise<OtSource> {
  const errors: string[] = [];
  const dbs: MonthDb[] = [];
  for (let y = +from.slice(0, 4); y <= +to.slice(0, 4) + 1; y++) {
    try { dbs.push(...(await yearDbs(jira, y))); }
    catch (e) { if (y <= +to.slice(0, 4)) errors.push(`${OT_YEAR_TITLE(y)}: ${msg(e)}`); } // next year's page may not exist yet
  }
  const need = otMonthsFor(dbs, from, to);
  const got = await Promise.all(need.map(async (d) => {
    try { return await dbEntries(jira, d.id); } catch (e) { errors.push(`${d.title}: ${msg(e)}`); return []; }
  }));
  if (!dbs.length && !errors.length) errors.push(`No Overtime Record databases found for ${from.slice(0, 4)}.`);
  return {
    entries: got.flat().filter((e) => e.date >= from && e.date <= to),
    links: need.map((d) => ({ title: d.title, url: `https://${site}/wiki/spaces/HREMEA/database/${d.id}` })),
    error: errors.length ? `Overtime could not be fully read — ${errors.slice(0, 3).join('; ')}${errors.length > 3 ? ` (+${errors.length - 3} more)` : ''}` : null,
  };
}

/** each project's OT: one read of HR's databases over every project's window */
export async function projectsOvertime(jira: Jira, site: string, qs: ProjectOtQuery[]): Promise<ProjectOtData> {
  const ok = qs.filter((q) => /^\d{4}-\d{2}-\d{2}$/.test(q.from) && /^\d{4}-\d{2}-\d{2}$/.test(q.to) && q.from <= q.to);
  if (!ok.length) return { projects: [], links: [], error: null };
  const from = ok.reduce((a, q) => (q.from < a ? q.from : a), ok[0].from), to = ok.reduce((a, q) => (q.to > a ? q.to : a), ok[0].to);
  const src = await overtimeFor(jira, site, from, to);
  // names for the people who logged it: the Name of Employee cell's own name, else Jira (bulk, then one by one);
  // a failed lookup leaves them unnamed (and says why), never the overtime unread
  const names = new Map<string, string>();
  for (const e of src.entries) if (e.personName && !names.has(e.person)) names.set(e.person, e.personName);
  const missing = [...new Set(src.entries.map((e) => e.person))].filter((a) => !names.has(a));
  let nameErr: string | null = null;
  if (missing.length) {
    try { for (const [a, nm] of await jira.userNames(missing)) names.set(a, nm); }
    catch (e) { nameErr = msg(e); }
    const still = missing.filter((a) => !names.has(a)).slice(0, 60);
    for (let i = 0; i < still.length; i += 5) {
      await Promise.all(still.slice(i, i + 5).map(async (a) => {
        try { const nm = await jira.userName(a); if (nm) names.set(a, nm); }
        catch (e) { nameErr ??= msg(e); }
      }));
    }
  }
  const unnamed = missing.filter((a) => !names.has(a)).length;
  const errors = [src.error, unnamed ? `${unnamed} ${unnamed === 1 ? 'person' : 'people'} could not be named from Jira${nameErr ? ` (${nameErr})` : ''}` : null].filter(Boolean);
  return { projects: ok.map((q) => projectOvertime(src.entries, q, (a) => names.get(a) ?? null)), links: src.links, error: errors.length ? errors.join(' · ') : null };
}
