import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

/**
 * Trigger and floating panel of the frame ([SPEC-UI-1]). The panel is mounted only while open, closes on Escape and on
 * a click outside, and opens above its trigger in the status bar.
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

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onMouseDown = (event: MouseEvent): void => {
      if (event.target instanceof Node && wrap.current !== null && !wrap.current.contains(event.target)) setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [open]);

  return (
    <div ref={wrap} className={`popover${className === '' ? '' : ` ${className}`}`}>
      {trigger({ open, toggle: () => setOpen((value) => !value), panelId })}
      {open ? (
        <div id={panelId} className={`popover-panel ${placement} ${align}`} role="dialog" aria-label={label}>
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}
