// A draggable divider between two grid columns. The left column's share (%) is
// kept in localStorage under `storeKey` and handed back as a CSS variable
// (`--split`), which the grid's template uses, so a narrow-window media query
// can still stack the columns. Drag it, or focus it and use ← / → (Shift: bigger
// steps), Home / End for the limits; double-click puts it back.
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { useSplit } from '../state/split.ts';

export function SplitGutter({ split, label }: { split: ReturnType<typeof useSplit>; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const at = (e: PointerEvent) => {
    const grid = ref.current?.parentElement;
    if (!grid) return;
    const r = grid.getBoundingClientRect();
    if (r.width > 0) split.setPct(((e.clientX - r.left) / r.width) * 100);
  };
  const key = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 2;
    const next = e.key === 'ArrowLeft' ? split.pct - step : e.key === 'ArrowRight' ? split.pct + step
      : e.key === 'Home' ? split.min : e.key === 'End' ? split.max : null;
    if (next === null) return;
    e.preventDefault();
    split.setPct(next);
  };
  return (
    <div ref={ref} className={'split-gutter' + (drag ? ' dragging' : '')} role="separator" aria-orientation="vertical" tabIndex={0} data-noshot
      aria-label={label} aria-valuenow={Math.round(split.pct)} aria-valuemin={split.min} aria-valuemax={split.max}
      title="Drag to resize · double-click to reset"
      onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); setDrag(true); }}
      onPointerMove={(e) => { if (drag) at(e); }}
      onPointerUp={(e) => { e.currentTarget.releasePointerCapture(e.pointerId); setDrag(false); }}
      onPointerCancel={() => setDrag(false)}
      onDoubleClick={split.reset} onKeyDown={key}>
      <span aria-hidden="true" />
    </div>
  );
}
