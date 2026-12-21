import { createContext, useContext } from 'react';
import type { GlobalEpic } from '../../../shared/backlog.ts';

// [SPEC-UI-6] What the lines, the entry and the inspectors of the global backlog share with the space that shows them.
export interface GlobalScope {
  epics: GlobalEpic[];
  // The project that receives what is dispatched, '' while none is chosen.
  target: string;
  // Runs a change, then reloads the backlog; a refusal goes to the error zone of the space with `fallback` as message.
  act: (fn: () => Promise<unknown>, fallback: string) => void;
  reload: () => Promise<void>;
  // null clears the error shown.
  reportError: (message: string | null) => void;
}

export const GlobalBacklogContext = createContext<GlobalScope | null>(null);

export function useGlobalBacklog(): GlobalScope {
  const scope = useContext(GlobalBacklogContext);
  if (!scope) throw new Error('Backlog global manquant');
  return scope;
}
