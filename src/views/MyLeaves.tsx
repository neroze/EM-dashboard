// My Leaves: the API key owner's own leave and work-from-home, for fixed
// windows (today, tomorrow, this week, next week, this month), then the
// current quarter and the whole year. Built from the Dashboard's widgets (same
// colours, clash marks, layouts) and its year summary. Filters don't apply:
// it is always just you (the person whose BambooHR key this app uses).
import { fmtDay, fmtMonth, fmtRange } from '../format.ts';
import { Sortable } from '../components/Sortable.tsx';
import type { Dashboard, DashSection, UiFilters } from '../types.ts';
import { clashLookup, DashFrame, PeriodWidget, WeekWidget } from './Dashboard.tsx';
import { currentQuarter, YearSection } from './YearSummary.tsx';

export function MyLeavesView({ data, typeOrder, filters, version }: {
  data: Dashboard | null;
  filters: UiFilters;
  version: number;
  typeOrder: string[];
}) {
  return (
    <DashFrame data={data} typeOrder={typeOrder} approve={false}>
      {(data, color) => (
        <>
          <div className="muted small">Your own requests: the person whose BambooHR key this app uses. Approved and pending.</div>
          <Sortable id="mine.sections" label="section" className="dash-sections" items={[
            { key: 'leave', node: <MySection title="Leave" kind="leave" s={data.leave} d={data} /> },
            { key: 'wfh', node: <MySection title="Work from home" kind="wfh" s={data.wfh} d={data} /> },
            { key: 'quarter', node: <YearSection filters={filters} version={version} color={color} mine
              title="Quarter summary" quarters={[currentQuarter(new Date(data.today + 'T00:00:00'))]} layoutId="mine.quarter" /> },
            { key: 'year', node: <YearSection filters={filters} version={version} color={color} mine
              title="Yearly summary" layoutId="mine.year" /> },
          ]} />
        </>
      )}
    </DashFrame>
  );
}

function MySection({ title, kind, s, d }: { title: string; kind: 'leave' | 'wfh'; s: DashSection; d: Dashboard }) {
  const k = kind === 'leave' ? 'Leave' : 'WFH';
  const clash = clashLookup(d, kind);
  return (
    <section className={'dash-sec ' + kind}>
      <div className="dash-sec-head">
        <span className="dash-chip">{kind === 'leave' ? '☀︎' : '⌂'}</span>
        <h2>{title}</h2>
      </div>
      <Sortable grid units maxCols={5} minCol={260} id={'mine.' + kind} className="dash-grid" items={[
        { key: 'today', node: <PeriodWidget title={`${k} today`} range={fmtDay(d.today)} p={s.today} statuses={['planned', 'draft', 'denied']} clash={clash} /> },
        { key: 'tomorrow', node: <PeriodWidget title={`${k} tomorrow`} range={fmtDay(d.tomorrow)} p={s.tomorrow} statuses={['planned', 'draft', 'denied']} clash={clash} /> },
        { key: 'week', node: <WeekWidget title={`${k} this week`} p={s.week} today={d.today} clash={clash} /> },
        { key: 'nextWeek', node: <PeriodWidget title={`${k} next week`} range={fmtRange(d.nextWeek.from, d.nextWeek.to)} p={s.nextWeek} statuses={['planned', 'draft']} clash={clash} /> },
        { key: 'month', node: <PeriodWidget title={`${k} this month`} range={fmtMonth(d.month.from)} p={s.month} statuses={['planned', 'draft']} clash={clash} /> },
      ]} />
    </section>
  );
}
