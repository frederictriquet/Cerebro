// [SPEC-UI-11] Keys of the field of the palette: ↑ ↓ choose, Entrée opens, Tab filters, ⌘K closes it again. Échap is
// the window's own (the native dialog closes on it); ⌘+Entrée opens « Nouvelle session » with the text, as the mockup
// shows on that action, and never launches.

export type PaletteKey =
  | { kind: 'move'; to: number }
  | { kind: 'open' }
  | { kind: 'new-session' }
  | { kind: 'filter'; backwards: boolean }
  | { kind: 'close' };

export interface PaletteKeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

/**
 * What a key does in the field, given the highlighted row (`active`) and how many rows there are. Null: the key is
 * the field's own (typing, arrows inside the text). The arrows stop at the first and last rows: going up from the
 * first one never lands on the last, which is an action that writes.
 */
export function paletteKey(event: PaletteKeyEvent, state: { active: number; count: number }): PaletteKey | null {
  if (event.isComposing === true) return null;
  const modifier = event.metaKey || event.ctrlKey;
  if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') return { kind: 'close' };
  if (event.key === 'Tab') {
    return modifier || event.altKey ? null : { kind: 'filter', backwards: event.shiftKey };
  }
  if (event.key === 'Enter') {
    if (event.altKey) return null;
    if (modifier) return { kind: 'new-session' };
    return state.count > 0 ? { kind: 'open' } : null;
  }
  if (modifier || event.altKey || event.shiftKey) return null;
  if (event.key === 'ArrowDown' && state.count > 0)
    return { kind: 'move', to: Math.min(state.count - 1, state.active + 1) };
  if (event.key === 'ArrowUp' && state.count > 0) return { kind: 'move', to: Math.max(0, state.active - 1) };
  return null;
}
