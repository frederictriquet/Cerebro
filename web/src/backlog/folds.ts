import { useCallback, useState } from 'react';
import { readFlag, writeFlag } from '../storage.ts';

/** Where this browser keeps that an epic is folded. */
export const foldKey = (epicId: string): string => `cerebro.epicCollapsed.${epicId}`;

/**
 * [SPEC-UI-6] [SPEC-DP-3] Which epics of a list are folded, kept by this browser per epic. The list holds it, not each
 * epic: the gutter needs to know which rows the table shows, and a hook cannot be called once per epic. An epic that
 * was not folded or unfolded since the page opened is read from storage; without storage it still works, without
 * persistence.
 */
export function useEpicFolds(): {
  isFolded: (epicId: string) => boolean;
  setFolded: (epicId: string, folded: boolean) => void;
} {
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const isFolded = (epicId: string): boolean => changes.get(epicId) ?? readFlag(foldKey(epicId), false);
  // Stable: an effect that unfolds an epic must not run again when the user folds it.
  const setFolded = useCallback((epicId: string, folded: boolean): void => {
    setChanges((previous) => new Map(previous).set(epicId, folded));
    writeFlag(foldKey(epicId), folded);
  }, []);
  return { isFolded, setFolded };
}
