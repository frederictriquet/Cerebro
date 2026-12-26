import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { FOCUSABLE, returnFocus } from '../focus-return.ts';

/**
 * Trigger and floating panel of the frame ([SPEC-UI-1]). The panel is mounted only while open, closes on Escape, on a
 * click outside and on a second click on its trigger, and opens above its trigger in the status bar. The panel marks that
 * it closes itself on Escape: a drawer under it leaves the key to it. When it closes by Escape, by its trigger or from
 * inside, the focus goes back to the trigger (the main content when the page has lost it): the panel held it, and its
 * removal would leave it on the body.
 */
export function Popover({
  label,
  trigger,
  children,
  placement = 'bottom',
  align = 'right',
  className = '',
}: {
  /** Accessible name of the panel. */
  label: string;
  trigger: (state: { open: boolean; toggle: () => void; panelId: string }) => ReactNode;
  children: (close: () => void) => ReactNode;
  placement?: 'bottom' | 'top';
  align?: 'left' | 'right';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const requestClose = useCallback((): void => setOpen(false), []);
  const giveFocusBack = useRef(false);
  useEffect(() => {
    if (open) {
      giveFocusBack.current = false;
      return;
    }
    if (!giveFocusBack.current) return;
    giveFocusBack.current = false;
    const trigger = wrap.current?.querySelector<HTMLElement>(FOCUSABLE) ?? null;
    returnFocus(trigger, null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      // A modal window opened from the panel takes the key: closing the panel would remove it with what it holds.
      if (wrap.current?.querySelector('dialog[open]')) return;
      giveFocusBack.current = true;
      requestClose();
    };
    const onMouseDown = (event: MouseEvent): void => {
      if (event.target instanceof Node && wrap.current !== null && !wrap.current.contains(event.target)) {
        giveFocusBack.current = false;
        requestClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [open, requestClose]);

  return (
    <div ref={wrap} className={`popover${className === '' ? '' : ` ${className}`}`}>
      {trigger({
        open,
        toggle: () => {
          if (!open) setOpen(true);
          else {
            giveFocusBack.current = true;
            requestClose();
          }
        },
        panelId,
      })}
      {open ? (
        <div
          id={panelId}
          className={`popover-panel ${placement} ${align}`}
          role="dialog"
          aria-label={label}
          data-closes-on-escape=""
        >
          {children(() => {
            giveFocusBack.current = true;
            setOpen(false);
          })}
        </div>
      ) : null}
    </div>
  );
}
