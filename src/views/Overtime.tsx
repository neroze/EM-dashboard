// Overtime from HR's Confluence records (Overtime Record <year> → month → database), for the
// individual sprint report and its quarter view. Facts only: hours, type, approval state.
// Rules: backend/domain/overtime.ts.
import type { OtSummary, PersonOvertime, QuarterOvertime } from '../../backend/domain/overtime.ts';
import { Key, Section } from './SprintCapacity.tsx';

const h = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} h`;
const hhmm = (x: number | null) => (x === null ? '' : `${String(Math.floor(x / 100)).padStart(2, '0')}:${String(x % 100).padStart(2, '0')}`);
const fmt = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const open = (u: string) => { void tiny.app.shell.open(u).catch(() => {}); };

function Links({ links }: { links: PersonOvertime['links'] }) {
  if (!links.length) return null;
  return (
    <span className="small muted ot-links" data-nocopy>
      Source: {links.map((l, i) => <span key={l.url}>{i > 0 && ' · '}<a href={l.url} className="jira-link" onClick={(e) => { e.preventDefault(); open(l.url); }}>{l.title}</a></span>)}
    </span>
  );
}

/** one line of totals: hours, entries, days, approved vs awaiting approval, by type */
export function otLine(s: OtSummary): string {
  if (!s.entries) return 'none logged';
  return `${h(s.hours)} · ${s.entries} entr${s.entries === 1 ? 'y' : 'ies'} on ${s.days} day${s.days === 1 ? '' : 's'}`
    + (s.pending ? ` · ${h(s.approved)} approved, ${h(s.pending)} awaiting approval` : ' · all approved')
    + (s.byType.length ? ` · ${s.byType.map((t) => `${t.type} ${h(t.hours)}`).join(', ')}` : '');
}

export function OtEntries({ s, site, sprintOf }: { s: OtSummary; site: string | null; sprintOf?: (date: string) => string | null }) {
  return (
    <div className="rel-scroll"><table className="ov-mini rel-tbl ot-tbl">
      <thead><tr><th>Date</th>{sprintOf && <th>Sprint</th>}<th>Task</th><th>Type</th><th>Time</th><th className="num">Hours</th><th>Approval</th></tr></thead>
      <tbody>
        {s.lines.map((l, i) => (
          <tr key={i}>
            <td className="nowrap small">{fmt(l.date)}</td>
            {sprintOf && <td className="small muted nowrap">{sprintOf(l.date) ?? '—'}</td>}
            <td className="sq-sum" title={l.task}>
              {l.keys.length > 0 && <span className="ot-keys">{l.keys.map((k) => <Key key={k} k={k} site={site} />)}</span>}
              {!(l.keys.length === 1 && l.task === l.keys[0]) && <span>{l.task}</span>}
            </td>
            <td className="small">{l.type}</td>
            <td className="small muted nowrap">{l.start !== null && l.end !== null ? `${hhmm(l.start)}–${hhmm(l.end)}` : '—'}</td>
            <td className={'num' + (l.hours < 0 ? ' warn-text' : '')} title={l.hours < 0 ? 'An adjustment (negative hours)' : undefined}><b>{h(l.hours)}</b></td>
            <td className="small nowrap">{l.approved ? 'approved' : <span className="warn-text">awaiting</span>}</td>
          </tr>
        ))}
        <tr className="rel-total"><td colSpan={sprintOf ? 5 : 4}><b>Total</b></td><td className="num"><b>{h(s.hours)}</b></td><td className="small muted">{s.pending ? `${h(s.pending)} awaiting` : 'all approved'}</td></tr>
      </tbody>
    </table></div>
  );
}

/** the individual sprint report: OT dated inside the current sprint */
export function SprintOvertime({ ot, name, site }: { ot: PersonOvertime; name: string; site: string | null }) {
  const s = ot.sprint;
  return (
    <Section title="Overtime in this sprint" note={<>HR's Overtime Record (Confluence) · by OT date · <Links links={ot.links} /></>}>
      {ot.error && <p className="warn-text small">{ot.error}</p>}
      {s && s.entries > 0 ? <>
        <p className="small"><b>{otLine(s)}</b></p>
        <OtEntries s={s} site={site} />
      </> : !ot.error && <p className="muted small">No overtime logged by {name} with a date in this sprint.</p>}
    </Section>
  );
}

/** the quarter view: OT per sprint (rows add up to the total) and every entry */
export function QuarterOvertimeSection({ ot, sprints, name, site }: {
  ot: QuarterOvertime; name: string; site: string | null;
  sprints: { label: string; sprint: string; start: string; end: string; current: boolean; ot: OtSummary | null }[];
}) {
  const sprintOf = (d: string) => sprints.find((s) => d >= s.start && d <= s.end)?.label ?? null;
  const t = ot.total;
  return (
    <Section title="Overtime" note={<>HR's Overtime Record (Confluence) · by OT date, whichever month it was logged in · <Links links={ot.links} /></>}>
      {ot.error && <p className="warn-text small">{ot.error}</p>}
      {t.entries === 0 && ot.outside.entries === 0 ? (!ot.error && <p className="muted small">No overtime logged by {name} in this quarter's sprints.</p>) : <>
        <div className="rel-scroll"><table className="ov-mini rel-tbl ot-sprints">
          <thead><tr><th>Sprint</th><th className="num">Hours</th><th className="num">Entries</th><th className="num">Days</th><th className="num">Approved</th><th className="num">Awaiting</th><th>By type</th></tr></thead>
          <tbody>
            {sprints.map((s) => {
              const o = s.ot;
              return (
                <tr key={s.sprint}>
                  <td title={s.sprint}><b>{s.label}</b>{s.current && <span className="muted small"> · in progress</span>}</td>
                  <td className="num"><b>{o?.entries ? h(o.hours) : <span className="muted">—</span>}</b></td>
                  <td className="num">{o?.entries || <span className="muted">—</span>}</td>
                  <td className="num">{o?.days || <span className="muted">—</span>}</td>
                  <td className="num">{o?.entries ? h(o.approved) : ''}</td>
                  <td className={'num' + (o?.pending ? ' warn-text' : '')}>{o?.pending ? h(o.pending) : ''}</td>
                  <td className="small muted">{o?.byType.map((x) => `${x.type} ${h(x.hours)}`).join(', ')}</td>
                </tr>
              );
            })}
            <tr className="rel-total"><td><b>Quarter</b></td><td className="num"><b>{h(t.hours)}</b></td><td className="num">{t.entries}</td><td className="num">{t.days}</td>
              <td className="num">{h(t.approved)}</td><td className={'num' + (t.pending ? ' warn-text' : '')}>{t.pending ? h(t.pending) : ''}</td>
              <td className="small muted">{t.byType.map((x) => `${x.type} ${h(x.hours)}`).join(', ')}</td></tr>
          </tbody>
        </table></div>
        {t.entries > 0 && <OtEntries s={t} site={site} sprintOf={sprintOf} />}
        {ot.outside.entries > 0 && <>
          <p className="small"><b>Outside these sprints</b> <span className="muted">(dated in the quarter, between or before the sprints shown; not in the total above)</span>: {otLine(ot.outside)}</p>
          <OtEntries s={ot.outside} site={site} />
        </>}
      </>}
      <p className="small muted">Read live from the month databases under HR's “Overtime Record &lt;year&gt;” pages. An entry counts in the sprint its OT date falls in. “Awaiting” = no one in Approved By yet. Negative hours are HR adjustments.</p>
    </Section>
  );
}
