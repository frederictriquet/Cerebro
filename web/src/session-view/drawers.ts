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

/**
 * [SPEC-UI-5] Escape closes the innermost layer first: a drawer leaves the key to a modal window opened over it (the
 * palette, a form) and to an element that closes itself on Escape and says so with `data-closes-on-escape` (the group of
 * statuses of a subtask, a floating panel of the status bar). The next Escape, once that layer is gone, closes the drawer.
 */
export function leavesEscapeToInnerLayer(target: EventTarget | null, modalOpen: boolean): boolean {
  return modalOpen || (target instanceof Element && target.closest('[data-closes-on-escape]') !== null);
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
 * terminal sees the key: this Escape does not leave the session, and after the layers it holds, see
 * `leavesEscapeToInnerLayer`), on a click outside of it, when `resetKey` changes
 * (another session was opened from the list) and when the window is wide enough for its panel to be in the grid again.
 * The focus moves into the drawer and comes back to its button.
 */
export function useDrawers(resetKey: string): {
  open: Drawer | null;
  screen: RefObject<HTMLDivElement | null>;
  toggle: (which: Drawer) => void;
  show: (which: Drawer) => void;
  close: () => void;
  /** The panels that are out of the grid at this width. */
  narrow: Readonly<Record<Drawer, boolean>>;
} {
  const [asked, setAsked] = useState<Drawer | null>(null);
  const list = useMatches(DRAWER_QUERY.list);
  const inspector = useMatches(DRAWER_QUERY.inspector);
  const narrow = { list, inspector };
  const open = visibleDrawer(asked, narrow);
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
  const show = useCallback((which: Drawer): void => {
    if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
    setAsked(which);
  }, []);

  useEffect(() => {
    if (open === null) return undefined;
    screen.current?.querySelector<HTMLElement>(`${PANEL[open]} :is(${FIRST_FOCUSABLE})`)?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      if (leavesEscapeToInnerLayer(event.target, document.querySelector('dialog[open]') !== null)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, close]);

  return { open, screen, toggle, show, close, narrow };
}
