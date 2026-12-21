import { useEffect, useRef, useState } from 'react';
import { useLatest } from '../use-latest.ts';
import { keyboardContext, resolveShortcut, SEQUENCE_MS, type ShortcutSpace } from './shortcuts.ts';

/** What the frame does for each shortcut. A handler that returns false did nothing: the browser then keeps the key. */
export interface ShortcutHandlers {
  onPalette: () => void;
  /** ⌘1 to ⌘9: `index` counts from 0; false when there is no such tab. */
  onProject: (index: number) => boolean;
  onSpace: (space: ShortcutSpace) => void;
}

/**
 * [SPEC-UI-11] Installs the shortcuts of the frame on the window. `armed` is true during the moment that G waits for
 * its letter: the frame shows a hint meanwhile, which is also the only sign that G was taken.
 */
export function useShortcuts(handlers: ShortcutHandlers): { armed: boolean } {
  const latest = useLatest(handlers);
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);

  useEffect(() => {
    let timer: number | undefined;
    const arm = (next: boolean): void => {
      armedRef.current = next;
      window.clearTimeout(timer);
      if (next) {
        timer = window.setTimeout(() => {
          armedRef.current = false;
          setArmed(false);
        }, SEQUENCE_MS);
      }
      setArmed(next);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      const { typing, terminal } = keyboardContext(event.target);
      const result = resolveShortcut(event, {
        typing,
        terminal,
        modalOpen: document.querySelector('dialog[open]') !== null,
        armed: armedRef.current,
      });
      if (result.armed !== armedRef.current) arm(result.armed);
      const { shortcut } = result;
      if (shortcut === null) return;
      let handled = true;
      if (shortcut.kind === 'palette') latest.current.onPalette();
      else if (shortcut.kind === 'project') handled = latest.current.onProject(shortcut.index);
      else latest.current.onSpace(shortcut.space);
      if (handled) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(timer);
    };
  }, [latest]);

  return { armed };
}
