import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { WorktreeInventory, WorktreeView } from '../../../shared/worktrees.ts';
import { apiBase } from '../api.ts';
import { copiesToIntegrate } from '../git/copies.ts';
import { GLOBAL_INVENTORY_PATH } from './inventory-cache.ts';
import { useWorktreeInventory } from './useWorktreeInventory.ts';

// [SPEC-UI-1] [SPEC-UI-4] The copies to integrate of the machine, read once for the whole frame: the badge of the Git
// item of the rail, the indicator of the home and the rows of its panel « Git et pipelines » all count the same list.

interface CopiesState {
  inventory: WorktreeInventory | null;
  /** Why the last reading failed; the copies of the last good reading stay available meanwhile. */
  error: string | null;
  refresh: () => Promise<void>;
}

const CopiesContext = createContext<CopiesState | null>(null);

/**
 * Polls the inventory of every copy every 30 seconds while the page is visible (`useWorktreeInventory`), whatever the
 * space shown. The Git space refreshes it after each action on a copy, so the numbers follow at once.
 */
export function CopiesToIntegrateProvider({ children }: { children: ReactNode }) {
  const { inventory, loadError, refresh } = useWorktreeInventory(GLOBAL_INVENTORY_PATH, apiBase());
  const value = useMemo(() => ({ inventory, error: loadError, refresh }), [inventory, loadError, refresh]);
  return <CopiesContext.Provider value={value}>{children}</CopiesContext.Provider>;
}

function useCopiesState(): CopiesState {
  const state = useContext(CopiesContext);
  if (state === null) throw new Error('useCopiesToIntegrate hors du CopiesToIntegrateProvider');
  return state;
}

/** The copies to integrate within the scope (a project, or every project for `null`), and the failure to read them. */
export function useCopiesToIntegrate(projectId: string | null): { copies: WorktreeView[]; error: string | null } {
  const { inventory, error } = useCopiesState();
  const copies = useMemo(
    () => (inventory === null ? [] : copiesToIntegrate(inventory.worktrees, projectId)),
    [inventory, projectId],
  );
  return { copies, error };
}

/** Reads the inventory again now: for the Git space, after an action that changes what is left to integrate. */
export function useRefreshCopiesToIntegrate(): () => Promise<void> {
  return useCopiesState().refresh;
}
