// [SPEC-UI-1] The tip of a label (`Help.tsx`) opens on hover and on keyboard focus, in the top layer of the page (the
// Popover API): neither a column that scrolls nor a window clips it. One set of listeners for the whole page, so the
// markup of a label stays plain: a host with `data-help` and, inside it, its `.help-tip`.

const HOST = '[data-help]';
const OPEN_DELAY_MS = 250;
const CLOSE_DELAY_MS = 120;
const MARGIN = 8;
const GAP = 6;

function hostOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(HOST) : null;
}

function tipOf(host: HTMLElement): HTMLElement | null {
  const tip = host.querySelector(':scope > .help-tip');
  return tip instanceof HTMLElement && typeof tip.showPopover === 'function' ? tip : null;
}

/** Under the label, at its left edge; above it when the bottom of the window is too close; always inside the window. */
function place(host: HTMLElement, tip: HTMLElement): void {
  const anchor = host.getClientRects()[0] ?? host.getBoundingClientRect();
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  const left = Math.max(MARGIN, Math.min(anchor.left, window.innerWidth - width - MARGIN));
  const below = anchor.bottom + GAP;
  const top = below + height + MARGIN <= window.innerHeight ? below : Math.max(MARGIN, anchor.top - GAP - height);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

/** Listens on `doc` until the returned function is called. */
export function installHelpTips(doc: Document = document): () => void {
  let current: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const close = (): void => {
    cancel();
    if (current === null) return;
    const tip = tipOf(current);
    if (tip !== null && tip.matches(':popover-open')) tip.hidePopover();
    current = null;
  };
  const open = (host: HTMLElement): void => {
    cancel();
    if (current === host) return;
    close();
    const tip = tipOf(host);
    if (tip === null) return;
    tip.showPopover();
    place(host, tip);
    current = host;
  };
  const later = (run: () => void, delay: number): void => {
    cancel();
    timer = setTimeout(run, delay);
  };

  const onOver = (event: MouseEvent): void => {
    const host = hostOf(event.target);
    if (host === null) return;
    // Back on its label, or onto its tip across the gap: the close that was waiting is cancelled.
    if (current === host) return cancel();
    if (host.contains(event.relatedTarget as Node | null)) return;
    // Moving from a label to the next one does not wait again.
    later(() => open(host), current === null ? OPEN_DELAY_MS : 0);
  };
  const onOut = (event: MouseEvent): void => {
    const host = hostOf(event.target);
    if (host === null || host.contains(event.relatedTarget as Node | null)) return;
    if (current === host) later(close, CLOSE_DELAY_MS);
    else cancel();
  };
  const onFocusIn = (event: FocusEvent): void => {
    const host = hostOf(event.target);
    if (host !== null) open(host);
  };
  const onFocusOut = (event: FocusEvent): void => {
    const host = hostOf(event.target);
    if (host !== null && !host.contains(event.relatedTarget as Node | null)) close();
  };
  // Escape dismisses the tip first: the window around the label stays open.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || current === null) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  // The pointer left the label that moved from under it: its tip closes. A label that has the keyboard focus can scroll
  // into view after its tip opened (the focus does it): the tip follows it.
  const onScroll = (): void => {
    if (current === null) return;
    const tip = tipOf(current);
    if (tip !== null && current.matches(':focus-within')) place(current, tip);
    else close();
  };

  doc.addEventListener('mouseover', onOver);
  doc.addEventListener('mouseout', onOut);
  doc.addEventListener('focusin', onFocusIn);
  doc.addEventListener('focusout', onFocusOut);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('scroll', onScroll, true);
  return () => {
    close();
    doc.removeEventListener('mouseover', onOver);
    doc.removeEventListener('mouseout', onOut);
    doc.removeEventListener('focusin', onFocusIn);
    doc.removeEventListener('focusout', onFocusOut);
    doc.removeEventListener('keydown', onKeyDown, true);
    doc.removeEventListener('scroll', onScroll, true);
  };
}
