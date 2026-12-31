// A resizable split's state: the left column's share (%), remembered per board.
// The divider itself is components/SplitGutter.tsx.
import { useCallback, useState, type CSSProperties } from 'react';

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** the left column's share, remembered; `style` goes on the grid */
export function useSplit(storeKey: string, initial: number, min = 25, max = 75) {
  const [pct, setPctState] = useState<number>(() => {
    try { const v = Number(localStorage.getItem(storeKey)); return v ? clamp(v, min, max) : initial; } catch { return initial; }
  });
  const setPct = useCallback((v: number) => {
    const x = Math.round(clamp(v, min, max) * 10) / 10;
    setPctState(x);
    try { localStorage.setItem(storeKey, String(x)); } catch { /* not remembered */ }
  }, [storeKey, min, max]);
  const style = { '--split': `${pct}%` } as CSSProperties;
  return { pct, setPct, reset: () => setPct(initial), style, min, max };
}

