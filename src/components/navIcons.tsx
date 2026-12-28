// One small line icon per board, for the sidebar (full list and icon rail).
// 16×16, stroked in currentColor so they follow the theme and the active state.
import type { ReactNode } from 'react';
import type { View } from '../state/filters.ts';

const PATHS: Record<View, ReactNode> = {
  dashboard: <><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></>,
  myleaves: <><circle cx="8" cy="5.5" r="2.5" /><path d="M3 14c0-2.8 2.2-4.5 5-4.5s5 1.7 5 4.5" /></>,
  longleave: <><rect x="2" y="5" width="12" height="8.5" rx="1.5" /><path d="M6 5V3.5h4V5M2 9h12" /></>,
  calendar: <><rect x="2" y="3" width="12" height="11" rx="1.5" /><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" /></>,
  list: <path d="M6 4h8M6 8h8M6 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01" />,
  capacity: <path d="M3 13.5V9M8 13.5V3M13 13.5V6.5M1.5 13.5h13" />,
  overview: <path d="M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3" />,
  projects: <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3H6l1.5 1.5h5A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12z" />,
  people: <><circle cx="6" cy="5.5" r="2.2" /><path d="M1.5 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4" /><circle cx="11.5" cy="5" r="1.8" /><path d="M12 9.5c1.6.3 2.5 1.6 2.5 3.5" /></>,
  quarter: <><circle cx="8" cy="8" r="6" /><path d="M8 2v6h6" /></>,
  release: <path d="M3.5 14.5V2.5M3.5 3h8.5l-1.8 3 1.8 3H3.5" />,
  bugs: <><rect x="5" y="5" width="6" height="8.5" rx="3" /><path d="M2.5 7.5H5M11 7.5h2.5M2.5 11H5M11 11h2.5M6 3l1 2M10 3L9 5" /></>,
  sprint: <path d="M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z" />,
  sprintperson: <><circle cx="6" cy="5" r="2.3" /><path d="M1.5 13.5c0-2.5 2-4 4.5-4M11 14v-3M14 14V8" /></>,
  talent: <><rect x="2" y="2" width="12" height="12" rx="1.5" /><path d="M6 2v12M10 2v12M2 6h12M2 10h12" /></>,
};

export function NavIcon({ view }: { view: View }) {
  return (
    <svg className="snav-ic" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{PATHS[view]}</svg>
  );
}
