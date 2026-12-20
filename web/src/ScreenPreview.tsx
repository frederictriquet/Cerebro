import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.ts';
import { parseScreenLines } from '../../shared/types.ts';
import { errorMessage } from './format.ts';

const POPOVER_WIDTH = 440;
// Pause before the screen opens, so that crossing the list with the pointer does not fetch every screen.
const HOVER_DELAY_MS = 350;

/**
 * [SPEC-UI-5] The last lines of the terminal of a waiting session, shown while the pointer stays on its row or the
 * focus is in it. `handlers` go on the element that holds the row, `anchorRef` on the one the window opens under.
 */
export function useHoverPreview(
  sessionId: string,
  enabled: boolean,
): {
  anchorRef: RefObject<HTMLTableCellElement | null>;
  handlers: { onMouseEnter?: () => void; onMouseLeave?: () => void; onFocus?: () => void; onBlur?: () => void };
  popover: ReactNode;
} {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLTableCellElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const cancel = useCallback((): void => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  const hide = useCallback((): void => {
    cancel();
    setOpen(false);
  }, [cancel]);
  const showAfterDelay = useCallback((): void => {
    cancel();
    timer.current = window.setTimeout(() => setOpen(true), HOVER_DELAY_MS);
  }, [cancel]);
  const showNow = useCallback((): void => {
    cancel();
    setOpen(true);
  }, [cancel]);
  useEffect(() => cancel, [cancel]);
  // The session stopped waiting (or went away) while its window was open.
  useEffect(() => {
    if (!enabled) hide();
  }, [enabled, hide]);
  return {
    anchorRef,
    handlers: enabled ? { onMouseEnter: showAfterDelay, onMouseLeave: hide, onFocus: showNow, onBlur: hide } : {},
    popover: enabled && open ? <ScreenPopover sessionId={sessionId} anchorRef={anchorRef} /> : null,
  };
}

function tailLines(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && lines[end - 1]?.trim() === '') end -= 1;
  return lines.slice(Math.max(0, end - 8), end);
}

function ScreenPopover({ sessionId, anchorRef }: { sessionId: string; anchorRef: RefObject<HTMLElement | null> }) {
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const raw = await api(`/api/sessions/${sessionId}/screen`);
        const parsed = parseScreenLines(raw);
        if (cancelled) return;
        if (!parsed) {
          setError('Aperçu indisponible');
          return;
        }
        setError(null);
        setLines(tailLines(parsed));
      } catch (err) {
        if (cancelled) return;
        setError(errorMessage(err, 'Aperçu indisponible'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const place = (): void => {
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(POPOVER_WIDTH, window.innerWidth - 16);
      let left = rect.left;
      if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
      let top = rect.bottom + 4;
      if (top + 160 > window.innerHeight - 8) top = Math.max(8, rect.top - 164);
      setPos({ top, left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchorRef]);

  let body = '…';
  if (error !== null) body = error;
  else if (lines !== null) body = lines.length === 0 ? '(vide)' : lines.join('\n');

  return createPortal(
    <pre className="screen-popover" style={{ top: pos.top, left: pos.left }}>
      {body}
    </pre>,
    document.body,
  );
}
