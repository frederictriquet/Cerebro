import { useEffect, useState } from 'react';
import { parseLaunchPreview, type LaunchPreview as Preview } from '../../../shared/launch-message.ts';
import { apiParsed, apiPath } from '../api.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import './carte.css';

// [SPEC-PL-7] [SPEC-DP-4] « Message de lancement »: the text the session of the next sub-task of the task would receive,
// read from the server when the owner opens it (the scheduler composes it with the same code).
export function LaunchPreview({ taskId }: { taskId: string }) {
  const { pipelineVersion } = useStore();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ preview: Preview | null; error: string | null }>({ preview: null, error: null });
  useEffect(() => {
    if (!open) return;
    let live = true;
    apiParsed(apiPath`/api/tasks/${taskId}/launch-message`, parseLaunchPreview).then(
      (preview) => {
        if (live) setState({ preview, error: null });
      },
      (cause: unknown) => {
        if (live) setState({ preview: null, error: errorMessage(cause, 'Lecture du message impossible') });
      },
    );
    return () => {
      live = false;
    };
  }, [open, taskId, pipelineVersion]);
  const { preview, error } = state;
  return (
    <section className="task-relations launch-preview" aria-label="Message de lancement">
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="task-relations-head">Message de lancement</summary>
        {error === null ? null : (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {preview === null || error !== null ? null : preview.message === null ? (
          <p className="meta">Aucune sous-tâche à lancer : la tâche n’est pas analysée, ou tout est fait.</p>
        ) : (
          <>
            {preview.subtask === null ? null : (
              <p className="meta">
                Sous-tâche {preview.subtask.position} : {preview.subtask.title}
              </p>
            )}
            <pre className="launch-preview-text">{preview.message}</pre>
          </>
        )}
      </details>
    </section>
  );
}
