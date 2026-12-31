// A camera button that copies a screenshot of its widget to the clipboard (see
// snapshot.ts). The widget is the element with id `target`, else the nearest
// ancestor matching `within`: a [data-copy] widget, a side panel, a Quarter plan
// section. The button (and the Copy button beside it) are left out of the picture.
import { useEffect, useState, type MouseEvent } from 'react';
import { copyScreenshot } from '../snapshot.ts';

export const SHOT_WITHIN = '[data-copy], .qp-drawer, .qp-section, .sheet';

export function ShotButton({ target, within = SHOT_WITHIN, what = 'this widget', compact = false }: {
  target?: string; within?: string; what?: string;
  /** icon only, sized like the ⧉ Copy button (for widget headers) */
  compact?: boolean;
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'fail'>('idle');
  const [why, setWhy] = useState('');
  useEffect(() => {
    if (state !== 'done' && state !== 'fail') return;
    const t = setTimeout(() => setState('idle'), state === 'done' ? 2200 : 4000);
    return () => clearTimeout(t);
  }, [state]);
  const shoot = async (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation(); // these sit in clickable headers
    const el = (target ? document.getElementById(target) : e.currentTarget.closest(within)) as HTMLElement | null;
    if (!el) return;
    setState('busy');
    try { await copyScreenshot(el); setState('done'); }
    catch (err: any) { setWhy(String(err?.message ?? err)); setState('fail'); }
  };
  const label = state === 'busy' ? 'Copying…' : state === 'done' ? 'Copied — paste it anywhere' : state === 'fail' ? 'Couldn’t copy' : '';
  const tip = state === 'fail' ? `Couldn’t copy the screenshot: ${why}` : state === 'done' ? 'Screenshot copied — paste it anywhere' : `Copy a screenshot of ${what} to the clipboard`;
  return (
    <span className={'shot-wrap' + (compact ? ' compact' : '')} data-noshot>
      <button type="button" className={'shot-btn' + (state === 'done' ? ' done' : state === 'fail' ? ' fail' : '')} onClick={(e) => void shoot(e)}
        disabled={state === 'busy'} title={tip} aria-label={`Copy a screenshot of ${what}`}>
        {state === 'done'
          ? <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          : <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2.5 5.2c0-.7.5-1.2 1.2-1.2h1.6l1-1.5h3.4l1 1.5h1.6c.7 0 1.2.5 1.2 1.2v6.6c0 .7-.5 1.2-1.2 1.2H3.7c-.7 0-1.2-.5-1.2-1.2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /><circle cx="8" cy="8.4" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>}
      </button>
      {!compact && label && <span className={'small ' + (state === 'fail' ? 'warn-text' : 'muted')} role="status">{label}</span>}
      {compact && label && <span className="sr-only" role="status">{label}</span>}
    </span>
  );
}
