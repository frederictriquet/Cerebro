import { createContext, useContext } from 'react';
import type { PendingIntegration, WorktreeView } from '../../../shared/worktrees.ts';

// [SPEC-PL-7] What every screen reads of the integrations that wait; `IntegrationsProvider` fills it.

export interface IntegrationsState {
  pending: readonly PendingIntegration[];
  /** Why the last reading failed; the last good one stays shown. */
  error: string | null;
  refresh: () => Promise<void>;
  /** Opens the commit window on the folder of the project of the copy, or on the copy itself. */
  commit: (view: WorktreeView, scope: 'project' | 'copy') => void;
  /** Opens the removal of the content copied from the project when the copy was made. */
  removeStarting: (view: WorktreeView) => void;
}

// The phone has no provider: it does not read the copies.
export const IntegrationsContext = createContext<IntegrationsState>({
  pending: [],
  error: null,
  refresh: async () => {},
  commit: () => {},
  removeStarting: () => {},
});

export function useIntegrations(): IntegrationsState {
  return useContext(IntegrationsContext);
}
