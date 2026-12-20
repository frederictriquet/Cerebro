import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

/** [SPEC-UI-5] The side panels of the session view that leave the grid in a narrow window and open over the terminal. */
export type Drawer = 'list' | 'inspector';

/** The widths under which a panel leaves the grid: the media queries of session-view.css, which a test keeps equal. */
export const DRAWER_QUERY: Readonly<Record<Drawer, string>> = {
  list: '(max-width: 1200px)',
  inspector: '(max-width: 800px)',
};

/** The drawer to show: the one asked for, when its panel is out of the grid at this width. */
export function visibleDrawer(asked: Drawer | null, narrow: Readonly<Record<Drawer, boolean>>): Drawer | null {
  return asked !== null && narrow[asked] ? asked : null;
}

function useMatches(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', notify);
      return () => list.removeEventListener('change', notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

const FIRST_FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';
const PANEL: Readonly<Record<Drawer, string>> = { list: '.session-list', inspector: '.inspector' };

/**
 * [SPEC-UI-5] The state of the drawers of one session screen. Only one is open; it closes on Escape (before the
 * terminal sees the key: this Escape does not leave the session), on a click outside of it, when `resetKey` changes
 * (another session was opened from the list) and when the window is wide enough for its panel to be in the grid again.
 * The focus moves into the drawer and comes back to its button.
 */
export function useDrawers(resetKey: string): {
  open: Drawer | null;
  screen: RefObject<HTMLDivElement | null>;
  toggle: (which: Drawer) => void;
  close: () => void;
} {
  const [asked, setAsked] = useState<Drawer | null>(null);
  const list = useMatches(DRAWER_QUERY.list);
  const inspector = useMatches(DRAWER_QUERY.inspector);
  const open = visibleDrawer(asked, { list, inspector });
  const screen = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => setAsked(null), [resetKey]);
  // The panel is back in the grid: the request is over, so a window narrowed again does not reopen the drawer.
  useEffect(() => {
    if (asked !== null && open === null) setAsked(null);
  }, [asked, open]);

  const close = useCallback((): void => {
    setAsked(null);
    opener.current?.focus();
  }, []);
  const toggle = useCallback((which: Drawer): void => {
    if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
    setAsked((current) => (current === which ? null : which));
  }, []);

  useEffect(() => {
    if (open === null) return undefined;
    screen.current?.querySelector<HTMLElement>(`${PANEL[open]} :is(${FIRST_FOCUSABLE})`)?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, close]);

  return { open, screen, toggle, close };
}
