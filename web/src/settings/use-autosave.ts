import { useState } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { useStore, type ProjectPatch } from '../store.tsx';
import { useLatest } from '../use-latest.ts';
import { enqueueSave, saveDraft } from './autosave.ts';

/**
 * [SPEC-UI-9] An action on a project that goes through the project's queue, whatever route it takes: the answers reach
 * the store in the order the changes were made. `busy` disables the control while it runs, and `error` is shown next
 * to it. Each control owns its hook, so an error never lands on a neighbour.
 */
export function useProjectAction<A extends unknown[]>(
  projectId: string,
  action: (...args: A) => Promise<unknown>,
  fallback: string,
) {
  return useAsyncAction((...args: A) => enqueueSave(projectId, () => action(...args)), { fallback });
}

/** Save of one control of a project card: a partial update of the project. */
export function useProjectSave(projectId: string) {
  const { updateProject } = useStore();
  return useProjectAction(
    projectId,
    (patch: ProjectPatch) => updateProject(projectId, patch),
    'Enregistrement impossible',
  );
}

/**
 * Text typed in a free field. It follows the stored value: a new stored value replaces the draft, and so does the end
 * of a save, successful or not (`leave`). `settle` is `leave` for whoever waits for the outcome: true when the text is
 * the server's, or was saved.
 */
export function useDraft(stored: string): {
  draft: string;
  setDraft: (value: string) => void;
  leave: (save: (value: string) => Promise<boolean>) => void;
  settle: (save: (value: string) => Promise<boolean>) => Promise<boolean>;
} {
  const [draft, setDraft] = useState(stored);
  const [seen, setSeen] = useState(stored);
  const latest = useLatest(stored);
  if (seen !== stored) {
    setSeen(stored);
    setDraft(stored);
  }
  const settle = (save: (value: string) => Promise<boolean>): Promise<boolean> =>
    saveDraft(draft, stored, save, () => setDraft(latest.current));
  return { draft, setDraft, leave: (save) => void settle(save), settle };
}
