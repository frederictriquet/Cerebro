// [SPEC-UI-11] Keyboard shortcuts of the desktop frame: ⌘K opens the palette, ⌘1 to ⌘9 open the project tabs in the order
// shown, G then A, T, C or G opens Agenda, Tâches as a list, Tâches as a map (Carte) or Git in the current scope. The
// existing shortcuts (⌘+Entrée, Ctrl+V, Échap in the terminal) are not handled here.

/** A space that « G then a letter » reaches: `tasks` and `map` are the two views of the Tâches space. */
export type ShortcutSpace = 'agenda' | 'tasks' | 'map' | 'git';

/** A shortcut takes its key: the browser must not run its own (⌘1 would switch the browser tab). */
export type Shortcut =
  | { kind: 'palette' }
  /** ⌘1 to ⌘9: `index` 0 to 8, the position among the tabs of the projects. */
  | { kind: 'project'; index: number }
  | { kind: 'space'; space: ShortcutSpace };

/** What the shortcuts read of a keyboard event (a real one, or a stand-in in the tests). */
export interface KeyEventLike {
  /** The character typed: it follows the layout of the keyboard (A is where the layout puts it). */
  key: string;
  /** The physical key: `Digit1` to `Digit9` are the same keys on an AZERTY and a QWERTY keyboard. */
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
}

export interface ShortcutContext {
  /** Focus is in a field where one types text, or in the terminal. */
  typing: boolean;
  /** Focus is in the terminal, which owns every key but ⌘K and ⌘1 to ⌘9 (the terminal also counts as `typing`). */
  terminal: boolean;
  /** A modal window is open, the palette included: the page behind it does not take keys. */
  modalOpen: boolean;
  /** G was pressed a moment ago and waits for its letter. */
  armed: boolean;
}

export interface ShortcutResult {
  shortcut: Shortcut | null;
  /** Whether G waits for its letter after this key. */
  armed: boolean;
}

/** How long G waits for its letter. */
export const SEQUENCE_MS = 1500;

const NOTHING = (armed: boolean): ShortcutResult => ({ shortcut: null, armed });

const SEQUENCE_SPACES: Readonly<Record<string, ShortcutSpace>> = { a: 'agenda', t: 'tasks', c: 'map', g: 'git' };

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph']);

/**
 * What a key press does. `armed` in the context says that G was pressed before; the result says whether it still is.
 * The modifier shortcuts need the modifier alone (⌘ or Ctrl, no Alt, no Shift) and work wherever the focus is, text
 * fields and terminal included, except that Ctrl+K and Ctrl+1 to Ctrl+9 stay with the terminal. The sequences stay out of
 * the text fields and the terminal.
 */
export function resolveShortcut(event: KeyEventLike, context: ShortcutContext): ShortcutResult {
  if (event.isComposing === true || event.defaultPrevented === true) return NOTHING(false);
  if (context.modalOpen) return NOTHING(false);

  const modifier = event.metaKey || event.ctrlKey;
  if (modifier && !event.altKey && !event.shiftKey) {
    // Ctrl+K is « kill line » in a shell, and Ctrl+3 to Ctrl+8 are control characters: from the terminal, only ⌘ counts.
    if (context.terminal && !event.metaKey) return NOTHING(false);
    if (event.key.toLowerCase() === 'k') return { shortcut: { kind: 'palette' }, armed: false };
    const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
    if (digit !== undefined) {
      return { shortcut: { kind: 'project', index: Number(digit) - 1 }, armed: false };
    }
    return NOTHING(false);
  }

  if (context.typing) return NOTHING(false);
  if (MODIFIER_KEYS.has(event.key)) return NOTHING(context.armed);
  if (modifier || event.altKey) return NOTHING(false);

  const letter = event.key.toLowerCase();
  if (context.armed) {
    const space = SEQUENCE_SPACES[letter];
    if (space === undefined || event.shiftKey) return NOTHING(false);
    return { shortcut: { kind: 'space', space }, armed: false };
  }
  // Shift+G (end of a document in other tools) is not the start of a sequence, and a held key does not restart one.
  if (letter === 'g' && !event.shiftKey && event.repeat !== true) return NOTHING(true);
  return NOTHING(false);
}

// The inputs that take no text: checkboxes, radio buttons, buttons, sliders, pickers. Any other type takes text.
const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);

// The terminal: xterm keeps focus in a hidden textarea inside its host.
const TERMINAL = '.term-host, .xterm';

/** What the shortcuts read of the element that has the focus. */
interface Target {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

/** Whether one types text in `target`: a text area, a select (which types ahead), a text input, an editable element. */
function takesText(target: Target): boolean {
  if (target.isContentEditable === true) return true;
  switch (target.tagName?.toUpperCase()) {
    case 'TEXTAREA':
    case 'SELECT':
      return true;
    case 'INPUT':
      return !NON_TEXT_INPUTS.has(target.type ?? 'text');
    default:
      return false;
  }
}

/** Where the focus is: in a text field, in the terminal (which counts as a text field). */
export function keyboardContext(target: EventTarget | null): { typing: boolean; terminal: boolean } {
  const element = target as Target | null;
  if (element === null || typeof element.closest !== 'function') return { typing: false, terminal: false };
  const terminal = element.closest(TERMINAL) !== null;
  return { typing: terminal || takesText(element), terminal };
}
