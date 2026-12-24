import { useState } from 'react';
import { useAsyncAction, type AsyncAction } from '../async-action.ts';
import { errorMessage, plural, pluralize } from '../format.ts';
import { useStore, type ProjectPatch } from '../store.tsx';
import { useLatest } from '../use-latest.ts';
import { enqueueSave, saveDraft } from './autosave.ts';
import { isSharedValue, type CommonValue } from './global-model.ts';
import type { Project } from '../../../shared/types.ts';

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

export type GlobalProjectPatch = ProjectPatch | ((project: Project) => ProjectPatch);

export interface GlobalSaveFailure {
  name: string;
  message: string;
}

/**
 * [SPEC-UI-9] Formats a partial or total failure across `total` projects so no refused project or server reason is ever
 * swallowed: « N projet(s) sur M enregistré(s) — <Projet> : <message> ».
 */
export function formatGlobalSaveError(total: number, failures: readonly GlobalSaveFailure[]): string | null {
  if (failures.length === 0) return null;
  const saved = total - failures.length;
  const details = failures.map(({ name, message }) => `${name} : ${message}`).join(' ; ');
  return `${plural(saved, 'projet')} sur ${total} ${pluralize(saved, 'enregistré')} — ${details}`;
}

/**
 * [SPEC-UI-9] Saves a global setting immediately across every project of the machine (paused projects included), each
 * through its own `enqueueSave(project.id, …)` queue so per-project updates never overlap. Any refused project stays
 * visible under the control with the count of saved projects, the refused project names and the server's message.
 */
export function useGlobalSave(): AsyncAction<[GlobalProjectPatch]> {
  const { projects, updateProject } = useStore();
  const latestProjects = useLatest(projects);
  return useAsyncAction(
    async (patch: GlobalProjectPatch) => {
      const targets = latestProjects.current;
      if (targets.length === 0) return;
      const results = await Promise.allSettled(
        targets.map((project) =>
          enqueueSave(project.id, () => {
            const current = latestProjects.current.find((item) => item.id === project.id) ?? project;
            const resolved = typeof patch === 'function' ? patch(current) : patch;
            return updateProject(project.id, resolved);
          }),
        ),
      );
      const failures: GlobalSaveFailure[] = [];
      for (let i = 0; i < results.length; i++) {
        const result = results[i];
        if (result.status === 'rejected') {
          failures.push({
            name: targets[i].name,
            message: errorMessage(result.reason, 'Enregistrement impossible'),
          });
        }
      }
      const failure = formatGlobalSaveError(targets.length, failures);
      if (failure !== null) throw new Error(failure);
    },
    { fallback: 'Enregistrement impossible' },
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

/**
 * [SPEC-UI-9] Free-text draft for a global setting whose stored state across projects may be shared (`string`), `MIXED`
 * or `NONE`. When projects disagree (`MIXED`), the field starts empty and leaving it sends nothing until the user has
 * modified the field (`setDraft`). Once the save settles, the field reflects the server state again.
 */
export function useGlobalDraft(stored: CommonValue<string>): {
  draft: string;
  edited: boolean;
  setDraft: (value: string) => void;
  leave: (save: (value: string) => Promise<boolean>) => void;
  settle: (save: (value: string) => Promise<boolean>) => Promise<boolean>;
} {
  const shown = isSharedValue(stored) ? stored : '';
  const [draft, setDraftState] = useState(shown);
  const [edited, setEdited] = useState(false);
  const [seen, setSeen] = useState<CommonValue<string>>(stored);
  const latest = useLatest(stored);
  if (!Object.is(seen, stored)) {
    setSeen(stored);
    setDraftState(shown);
    setEdited(false);
  }
  const setDraft = (value: string): void => {
    setDraftState(value);
    setEdited(true);
  };
  const settle = async (save: (value: string) => Promise<boolean>): Promise<boolean> => {
    if (isSharedValue(stored) ? draft === stored : !edited) {
      setEdited(false);
      return true;
    }
    const saved = await save(draft);
    const current = latest.current;
    setDraftState(isSharedValue(current) ? current : '');
    setEdited(false);
    return saved;
  };
  return { draft, edited, setDraft, leave: (save) => void settle(save), settle };
}
