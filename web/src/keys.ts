import type { KeyboardEvent } from 'react';

// Raccourci de validation des champs multi-lignes : Ctrl+Entrée, ou Cmd+Entrée sur Mac
// (Ctrl+Entrée y est souvent intercepté par le système ou le navigateur). [SPEC UI web › Vue projet]
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export const SUBMIT_HINT = IS_MAC ? '⌘+Entrée' : 'Ctrl+Entrée';

// [SPEC-UI-11] The modifier of the shortcuts of the frame (⌘K, ⌘1 to ⌘9), as the platform writes it.
export const MODIFIER_HINT = IS_MAC ? '⌘' : 'Ctrl+';
export const PALETTE_HINT = `${MODIFIER_HINT}K`;

export function isSubmitShortcut(e: KeyboardEvent): boolean {
  return e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing;
}
