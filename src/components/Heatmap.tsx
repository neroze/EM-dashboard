// One heatmap grid for every aggregation the bug board shows (projects,
// versions, components × quarters / months). A cell's shade is its share of
// the largest cell; null = not loaded yet and reads "–", never 0.
// Clicking SELECTS (the board filters the panes beside it; nothing navigates):
// the selected row, column and cell stay highlighted. The ↗ on a hovered cell
// opens exactly that cell's issues in Jira. Cells are buttons for the keyboard.
import type { ReactNode } from 'react';
import type { HeatCell, HeatRow } from '../api.ts';

export interface HeatColumn { id: string; label: string }

/** 0 → no tint; >0 → 12%…88% of the heat colour */
const shade = (v: number, max: number) => (v <= 0 || max <= 0 ? 0 : Math.round(12 + 76 * Math.sqrt(v / max)));

function Cell({ c, max, onClick, openJql, label, total = false, sel = false, inRow = false, inCol = false }: {
  c: HeatCell; max: number; onClick?: () => void; openJql: (jql: string) => void; label: string;
  total?: boolean; sel?: boolean; inRow?: boolean; inCol?: boolean;
}) {
  const cls = (extra: string) => 'hm-cell' + extra + (sel ? ' hm-sel' : '') + (inRow ? ' hm-in-row' : '') + (inCol ? ' hm-in-col' : '');
  if (c.value === null) return <td className={cls(' hm-none')} title="Not loaded yet: this project has not synced (not zero bugs)">–</td>;
  const pct = total ? 0 : shade(c.value, max);
  const style = pct ? { background: `color-mix(in srgb, var(--heat) ${pct}%, var(--panel))`, color: pct > 55 ? '#fff' : undefined } : undefined;
  const can = !!onClick && c.value > 0;
  return (
    <td className={cls((total ? ' hm-total' : '') + (can ? ' hm-click' : '') + (c.value === 0 ? ' hm-zero' : ''))} style={style}
      onClick={can ? onClick : undefined} tabIndex={can ? 0 : undefined} aria-pressed={can ? sel : undefined}
      onKeyDown={can ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick!(); } } : undefined}
      title={`${label}: ${c.value} bug${c.value === 1 ? '' : 's'}${can ? (sel ? ' — click again to clear' : ' — click to select') : ''}`}>
      <span className="hm-n">{c.value}</span>
      {c.jql && c.value > 0 && (
        <button type="button" className="hm-jira" tabIndex={-1} title="Open these bugs in Jira" aria-label={`Open ${label} in Jira`}
          onClick={(e) => { e.stopPropagation(); openJql(c.jql!); }}>↗</button>
      )}
    </td>
  );
}

export function Heatmap({ columns, rows, totals, max, rowHead, showProject, onCell, onRow, onTotal, openJql, empty, selRow = null, selCol = null, selTotal = false, rowBadge, dim = false, compact = false }: {
  columns: HeatColumn[]; rows: HeatRow[]; totals: HeatRow; max: number;
  /** the row header's title ("Project", "Affected version", …) */
  rowHead: string;
  /** rows span several projects: show which one each belongs to */
  showProject: boolean;
  onCell?: (row: HeatRow, col: number) => void;
  onRow?: (row: HeatRow) => void;
  /** a column total (null = the grand total) */
  onTotal?: (col: number | null) => void;
  openJql: (jql: string) => void;
  empty?: string;
  /** the selected row's id and column index (either may be null) */
  selRow?: string | null; selCol?: number | null;
  /** the totals row is what's selected (a column across every row) */
  selTotal?: boolean;
  rowBadge?: (row: HeatRow) => ReactNode;
  /** refreshing: keep the old numbers, faded, rather than blanking */
  dim?: boolean;
  compact?: boolean;
}) {
  const anySel = selRow !== null || selCol !== null;
  return (
    <div className={'hm-scroll' + (dim ? ' hm-dim' : '') + (compact ? ' hm-compact' : '')} aria-busy={dim || undefined}>
      <table className={'hm' + (anySel ? ' hm-has-sel' : '')}>
        <thead>
          <tr>
            {showProject && <th className="hm-proj">Project</th>}
            <th className="hm-rowh">{rowHead}</th>
            {columns.map((c, ci) => <th key={c.id} className={'hm-colh' + (ci === selCol ? ' hm-sel-h' : '')}>{c.label}</th>)}
            <th className="hm-colh hm-total">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => {
            const lead = rows[ri - 1]?.project !== r.project;
            const isRow = r.id === selRow;
            return (
              <tr key={r.id} className={(showProject && lead && ri ? 'hm-split' : '') + (isRow ? ' hm-sel-r' : '')}>
                {showProject && <td className="hm-proj muted small">{lead ? r.projectName : ''}</td>}
                <th scope="row" className={'hm-rowh' + (onRow ? ' hm-click' : '') + (isRow ? ' hm-sel-h' : '')}
                  onClick={onRow ? () => onRow(r) : undefined} tabIndex={onRow ? 0 : undefined}
                  onKeyDown={onRow ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRow(r); } } : undefined}
                  title={onRow ? (isRow && selCol === null ? `Clear ${r.label}` : `Select ${r.label} (all columns)`) : undefined}>
                  <span className="hm-rowh-t">{r.label}</span>{rowBadge?.(r)}{r.note && <span className="muted small"> · {r.note}</span>}
                </th>
                {r.cells.map((c, ci) => (
                  <Cell key={ci} c={c} max={max} label={`${r.label} · ${columns[ci].label}`} openJql={openJql} onClick={onCell ? () => onCell(r, ci) : undefined}
                    sel={isRow && ci === selCol} inRow={isRow && selCol === null} inCol={ci === selCol && (selRow === null || selTotal)} />
                ))}
                <Cell c={r.total} max={max} total label={`${r.label} · total`} openJql={openJql} onClick={onRow ? () => onRow(r) : undefined} sel={isRow && selCol === null} />
              </tr>
            );
          })}
          {!rows.length && <tr><td colSpan={columns.length + (showProject ? 3 : 2)} className="muted small hm-empty">{empty ?? 'No bugs.'}</td></tr>}
        </tbody>
        {rows.length > 1 || totals.total.value === null ? (
          <tfoot>
            <tr>
              {showProject && <td />}
              <th scope="row" className="hm-rowh">{totals.label}</th>
              {totals.cells.map((c, ci) => <Cell key={ci} c={c} max={max} total label={`All · ${columns[ci].label}`} openJql={openJql} onClick={onTotal ? () => onTotal(ci) : undefined} sel={selTotal && ci === selCol} />)}
              <Cell c={totals.total} max={max} total label="All" openJql={openJql} />
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
