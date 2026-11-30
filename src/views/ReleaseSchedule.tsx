// The Release board's landing view, before any release epic is picked: every
// Guardsix release scheduled this month and next, grouped by product, read
// live from the "Guardsix Release Schedule" Confluence page on every open,
// Refresh and Sync. Read-only; nothing is stored. All page values are
// rendered as text (React), never as HTML.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { copyList, type Item } from '../copy.ts';
import { fmtAgo, fmtRange, sprintName } from '../format.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { Select } from '../components/Select.tsx';
import { byProduct, currentSprint, isShipped, monthTotals, monthWindow, parseSchedule, releasesBetween, statusTone, upcoming, type ScheduleRow, type Which } from '../releaseSchedule.ts';
import type { SprintInfo } from '../types.ts';

type View = 'both' | Which;
interface Loaded { rows: ScheduleRow[]; url: string; title: string; fetchedAt: string }

const monFmt = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
/** "2026-12" → "December 2026" */
const monthName = (ym: string) => monFmt.format(new Date(`${ym}-01T00:00:00Z`));
/** "2026-12-07" → "Mon Dec 7" (UTC, so no viewer sees the day before) */
const dayName = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? dayFmt.format(new Date(`${d}T00:00:00Z`)).replace(',', '') : d);
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const PRODUCT_KEY = 'leave-radar.schedule.product';
const away = (d: number) => (d === 0 ? 'today' : d === 1 ? 'tomorrow' : d === -1 ? 'yesterday' : d > 0 ? `in ${d} days` : `${-d} days ago`);

/** every product's releases dated inside the current sprint (the team's sprint calendar) */
function SprintWidget({ rows, sprints, today, product }: { rows: ScheduleRow[] | null; sprints: SprintInfo[] | null; today: string; product: string }) {
  const s = sprints ? currentSprint(sprints, today) : null;
  const head = (sub: React.ReactNode) => (
    <div className="rs-card-head"><b>{s && s.startDate > today ? 'Next sprint' : 'This sprint'}{s ? ` · ${sprintName(s.name)}` : ''}</b><div className="muted small">{sub}</div></div>
  );
  if (!sprints || !rows) return <div className="rs-card rs-sprint">{head('\u00a0')}<span className="rs-skel" style={{ width: '80%' }} /><span className="rs-skel" style={{ width: '65%' }} /></div>;
  if (!s) return <div className="rs-card rs-sprint">{head('No sprint in the calendar covers today — add sprints in sprints.json.')}</div>;
  const list = releasesBetween(rows, s.startDate, s.endDate, today);
  const shipped = list.filter((r) => isShipped(r.status)).length;
  const coming = list.filter((r) => !isShipped(r.status) && r.daysAway >= 0);
  return (
    <div className="rs-card rs-sprint" data-copy-line>
      {head(<>{fmtRange(s.startDate, s.endDate)} · {plural(list.length, 'release')} · {shipped} released · {coming.length} coming{list.length - shipped - coming.length > 0 ? ` · ${list.length - shipped - coming.length} past date, not released` : ''}</>)}
      {!list.length ? <p className="muted small">{product ? `No ${product} release` : 'No release'} on the Confluence page is dated inside this sprint.</p> : (
        <div className="rs-scroll">
          <table className="list sub rs-table">
            <thead><tr><th>Date</th>{!product && <th>Product</th>}<th>Cloud / On-prem</th><th>Version</th><th>Status</th></tr></thead>
            <tbody>
              {list.map((r) => {
                const late = !isShipped(r.status) && r.daysAway < 0;
                return (
                  <tr key={r.row} className={isShipped(r.status) ? 'muted' : ''}>
                    <td className="nowrap">{dayName(r.release_date)} <span className={'small ' + (late ? 'warn-text' : 'muted')}>· {away(r.daysAway)}</span></td>
                    {!product && <td><b>{r.product}</b></td>}
                    <td>{r.deployment || <span className="muted">—</span>}</td>
                    <td>{r.version}</td>
                    <td><span className={'rs-pill ' + statusTone(r.status)}>{r.status.toUpperCase()}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ReleaseSchedule({ version = 0 }: { version?: number }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [err, setErr] = useState('');
  const [noJira, setNoJira] = useState(false);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<View>('both');
  // one product ('' = all), remembered per viewer
  const [prod, setProdState] = useState<string>(() => { try { return localStorage.getItem(PRODUCT_KEY) ?? ''; } catch { return ''; } });
  const setProd = (v: string) => { setProdState(v); try { localStorage.setItem(PRODUCT_KEY, v); } catch { /* not remembered */ } };
  const seq = useRef(0);
  const [cal, setCal] = useState<{ sprints: SprintInfo[]; today: string } | null>(null);
  useEffect(() => { api.getLookups().then((l) => setCal({ sprints: l.sprints, today: l.today })).catch(() => setCal({ sprints: [], today: new Date().toLocaleDateString('en-CA') })); }, [version]);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    try {
      const r = await api.getReleaseSchedule();
      if (n !== seq.current) return;
      if (!r.jiraSite || !r.page) { setNoJira(true); setData(null); setErr(''); return; }
      setNoJira(false);
      setData({ rows: parseSchedule(r.page.html), url: r.page.url, title: r.page.title, fetchedAt: r.fetchedAt });
      setErr('');
    } catch (e: any) { if (n === seq.current) setErr(String(e?.message ?? e)); }
    finally { if (n === seq.current) setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load, version]);

  const win = monthWindow();
  const today = cal?.today ?? new Date().toLocaleDateString('en-CA');
  // products to pick from: those with a release from this month's (or the sprint's) start on
  const sp = cal ? currentSprint(cal.sprints, today) : null;
  const since = sp && sp.startDate < `${win.this}-01` ? sp.startDate : `${win.this}-01`;
  const products = data ? [...new Set(data.rows.filter((r) => r.release_date >= since).map((r) => r.product))].sort((a, b) => a.localeCompare(b)) : [];
  if (prod && data && !products.includes(prod)) products.unshift(prod); // keep a remembered pick listed even with nothing coming
  const rows = data ? (prod ? data.rows.filter((r) => r.product === prod) : data.rows) : null;
  const up = rows ? upcoming(rows, win) : [];
  const totals = monthTotals(up, win);
  const [tThis, tNext] = totals;
  const inView = view === 'both' ? up : up.filter((r) => r.which === view);
  const groups = byProduct(inView);

  const bar = (
    <div className="row wrap rs-head">
      <h2 className="rs-title">Release schedule: this month and next</h2>
      <div className="spacer" />
      {data && <>
        <span className="small muted">Product</span>
        <Select<string> className="rs-product" value={prod} onChange={setProd} title="Show one product's releases" minWidth={220}
          options={[{ value: '', label: <b>All products</b> }, ...products.map((p) => ({ value: p, label: p, group: 'Products' }))]} />
      </>}
      {data && <span className="muted small" title={data.fetchedAt}>Read {fmtAgo(data.fetchedAt)} from <a href={data.url} className="jira-link" onClick={(e) => { e.preventDefault(); void tiny.app.shell.open(data.url).catch(() => {}); }}>Confluence</a></span>}
      {data && <CopyButton title="Copy the release schedule as a bullet list" />}
      <button type="button" onClick={() => void load()} disabled={loading}>{loading ? 'Refreshing…' : '⟳ Refresh'}</button>
    </div>
  );

  if (noJira) return <section className="rs">{bar}<div className="empty">Connect Jira in Settings: the release schedule is read from Confluence with the same Atlassian account.</div></section>;

  const summary = data && `${prod ? `${prod}: ` : ''}${plural(tThis.releases, 'release')} ${tThis.releases === 1 ? 'is' : 'are'} scheduled in ${monthName(tThis.month)}, ${tThis.shipped} of them already released, and ${tNext.releases} ${tNext.releases === 1 ? 'is' : 'are'} planned for ${monthName(tNext.month)}.`;
  const bullets: Item[] = data ? [
    { text: summary! },
    ...(() => {
      const t = cal?.today ?? '', sp = cal ? currentSprint(cal.sprints, t) : null;
      if (!sp) return [];
      const l = releasesBetween(rows!, sp.startDate, sp.endDate, t);
      return [{ text: `${sprintName(sp.name)} (${fmtRange(sp.startDate, sp.endDate)}): ${plural(l.length, 'release')}`, kids: l.map((r) => ({ text: `${dayName(r.release_date)} · ${r.product} · ${r.version} · ${r.deployment || '—'} · ${r.status.toUpperCase()}` })) }];
    })(),
    ...groups.map((g) => ({ text: g.product, kids: g.rows.map((r) => ({ text: `${dayName(r.release_date)} · ${r.version} · ${r.deployment || '—'} · ${r.sprint} · ${r.status.toUpperCase()}` })) })),
  ] : [];

  return (
    <section className={'rs' + (loading && data ? ' rs-refreshing' : '')} data-copy data-copy-list={copyList(bullets)}>
      {bar}
      {err && <div className="banner">The release schedule couldn’t be loaded from Confluence. <span className="muted small">{err}</span></div>}
      <p className="rs-summary">{summary ?? (err ? '' : <span className="rs-skel" style={{ width: '60%' }} />)}</p>

      <div className="rs-months">
        {totals.map((t) => (
          <div key={t.which} className="rs-month">
            <span className="rs-month-l">{t.which === 'this' ? 'This month' : 'Next month'} · {monthName(t.month)}</span>
            <span className="rs-month-v">{data ? t.releases : <span className="rs-skel" style={{ width: '2ch', height: '1em' }} />}</span>
            <span className="rs-month-s muted">{data ? `${t.shipped} released · ${t.to_ship} still to ship` : ' '}</span>
          </div>
        ))}
      </div>

      {!err && <SprintWidget rows={rows} sprints={cal?.sprints ?? null} today={today} product={prod} />}

      <div className="row wrap rs-bar">
        <h3 className="sec">Releases by product</h3>
        <div className="spacer" />
        <span className="small muted">Show</span>
        <Select<View> value={view} onChange={setView} title="Which months to show"
          options={[{ value: 'both', label: 'Both months' }, { value: 'this', label: `This month only · ${monthName(win.this)}` }, { value: 'next', label: `Next month only · ${monthName(win.next)}` }]} />
      </div>
      <p className="muted small">Grouped by product name as written on Confluence. A rescheduled release shows its newest date (struck-through dates and versions are ignored). “No sprint set” = the Sprint cell is empty on the page.</p>

      {!data ? (err ? null : <div className="rs-products">{[0, 1, 2].map((i) => <div key={i} className="rs-card"><span className="rs-skel" style={{ width: '40%' }} /><span className="rs-skel" style={{ width: '90%' }} /><span className="rs-skel" style={{ width: '75%' }} /></div>)}</div>)
        : !groups.length ? <div className="empty">{prod ? `${prod} has no release scheduled in this period on the Confluence page.` : 'No releases are scheduled in this period on the Confluence page.'}</div>
          : (
            <div className="rs-products">
              {groups.map((g) => (
                <div key={g.product} className="rs-card" data-copy-line>
                  <div className="rs-card-head">
                    <b>{g.product}</b>
                    <div className="muted small">{plural(g.rows.length, 'release')} · {dayName(g.rows[0].release_date)}{g.rows.length > 1 && g.rows[g.rows.length - 1].release_date !== g.rows[0].release_date ? ` – ${dayName(g.rows[g.rows.length - 1].release_date)}` : ''}</div>
                  </div>
                  <div className="rs-scroll">
                    <table className="list sub rs-table">
                      <thead><tr><th>Date</th><th>Sprint</th><th>Cloud / On-prem</th><th>Version</th><th>Status</th></tr></thead>
                      <tbody>
                        {g.rows.map((r) => (
                          <tr key={r.row}>
                            <td className="nowrap">{dayName(r.release_date)}</td>
                            <td className={r.sprint === 'No sprint set' ? 'muted' : ''}>{r.sprint}</td>
                            <td>{r.deployment || <span className="muted">—</span>}</td>
                            <td>{r.version}</td>
                            <td><span className={'rs-pill ' + statusTone(r.status)}>{r.status.toUpperCase()}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
      <p className="muted small">Live from Confluence{data?.title ? ` (“${data.title}”)` : ''} on every open, Refresh and Sync; read-only, nothing stored. Dates must be Confluence date chips; a date typed as text, “TBD” or an empty date never appears.</p>
    </section>
  );
}
