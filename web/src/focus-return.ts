// [SPEC-UI-1] Where the focus goes when a window closes: back to the control that opened it, and failing that to the
// main content. Without this the focus is lost on the page body when the window that held it is removed.

/** What `focusTarget` reads of the page and of the window that closes. */
export interface FocusFacts<E> {
  /** The element that has the focus now (null, or the body, when nothing has). */
  active: E | null;
  body: E;
  /** The control that had the focus when the window opened, if it was a real one. */
  opener: E | null;
  openerUsable: boolean;
  /** The window that closes holds the focus (or the element that has it is already removed). */
  activeInClosing: boolean;
  activeConnected: boolean;
  main: E | null;
}

/** The element that takes the focus, or null when the focus is where the person put it. */
export function focusTarget<E>(facts: FocusFacts<E>): E | null {
  const lost = facts.active === null || facts.active === facts.body || facts.activeInClosing || !facts.activeConnected;
  if (!lost) return null;
  if (facts.opener !== null && facts.openerUsable) return facts.opener;
  return facts.main;
}

/** The control that has the focus now, to give it back later; null when the focus is on nothing in particular. */
export function currentOpener(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

/** The first control of `root`: the trigger of a floating panel, once the panel is gone. */
export const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * Called once a window is closed (`closing`, still in the page or not): puts the focus back on `opener`, or on the main
 * content when the opener is gone or cannot take it, and leaves it alone when it was moved on purpose meanwhile.
 */
export function returnFocus(opener: HTMLElement | null, closing: Element | null): void {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const target = focusTarget<HTMLElement>({
    active,
    body: document.body,
    opener,
    openerUsable: opener !== null && opener.isConnected,
    activeInClosing: active !== null && closing !== null && closing.contains(active),
    activeConnected: active !== null && active.isConnected,
    main: document.querySelector<HTMLElement>('main'),
  });
  if (target === null) return;
  target.focus({ preventScroll: true });
  if (target !== opener || document.activeElement !== target) {
    // The opener refused the focus (disabled, hidden): the main content takes it.
    if (document.activeElement === null || document.activeElement === document.body) {
      document.querySelector<HTMLElement>('main')?.focus({ preventScroll: true });
    }
  }
}
