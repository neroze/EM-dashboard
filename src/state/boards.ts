// Optional boards: off until the viewer turns them on in Settings → Boards.
// Per viewer (localStorage), applied at once: the nav, the native menus, the
// tray's Go To and ⌘-shortcuts all follow. Turning a board off keeps its data
// (e.g. <data>/talent.json); it is only hidden.
import { useEffect, useState } from 'react';

export type OptionalBoard = 'talent';
const KEY = (b: OptionalBoard) => `leave-radar.board.${b}`;
const EVENT = 'leave-radar:boards';

export function boardEnabled(b: OptionalBoard): boolean {
  try { return localStorage.getItem(KEY(b)) === '1'; } catch { return false; }
}

export function setBoardEnabled(b: OptionalBoard, on: boolean) {
  try { if (on) localStorage.setItem(KEY(b), '1'); else localStorage.removeItem(KEY(b)); } catch { /* not remembered */ }
  window.dispatchEvent(new Event(EVENT));
}

export function useBoardEnabled(b: OptionalBoard): boolean {
  const [on, set] = useState(() => boardEnabled(b));
  useEffect(() => {
    const f = () => set(boardEnabled(b));
    window.addEventListener(EVENT, f);
    return () => window.removeEventListener(EVENT, f);
  }, [b]);
  return on;
}
