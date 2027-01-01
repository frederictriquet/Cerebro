import { useAsyncAction } from '../async-action.ts';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { useStore } from '../store.tsx';

/** What goes with a task and what stays, said before the click wherever a task is deleted. */
export const DELETE_TASK_HINT =
  'Supprime la tâche, ses sous-tâches et leurs conversations, sauf celle d’un agent encore au travail. La copie de travail reste dans l’inventaire des copies.';

/** [SPEC-UI-3] « Supprimer la tâche » on a row of « À traiter », with five seconds to change one's mind. */
export function DeleteTask({ taskId }: { taskId: string }) {
  const { deleteTask } = useStore();
  const { run, busy, error } = useAsyncAction(deleteTask, { fallback: 'Suppression impossible' });
  return (
    <>
      <DelayedActionButton disabled={busy} title={DELETE_TASK_HINT} onAction={() => void run(taskId)}>
        Supprimer la tâche
      </DelayedActionButton>
      {error === null ? null : (
        <p className="form-error at-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
