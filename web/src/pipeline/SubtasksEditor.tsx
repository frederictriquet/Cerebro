import { useState } from 'react';
import type { TaskSubtask } from '../../../shared/analysis.ts';
import { useAsyncAction } from '../async-action.ts';
import { editSubtasks, type SubtaskDraft } from './pipeline-api.ts';

// [SPEC-PL-10] « Modifier »: the sub-tasks still to do, as the owner wants them. Title, detail, end criterion, order,
// addition, withdrawal. What the owner writes is kept: later analyses leave the splitting alone.

const draftOf = (subtask: TaskSubtask): SubtaskDraft => ({
  id: subtask.id,
  title: subtask.title,
  detail: subtask.detail,
  doneCriterion: subtask.doneCriterion,
});

/** Sub-tasks that can still be edited: not started, not finished. */
export const isEditable = (subtask: TaskSubtask): boolean => subtask.status === 'todo' || subtask.status === 'blocked';

export function SubtasksEditor({
  taskId,
  subtasks,
  onClose,
}: {
  taskId: string;
  subtasks: readonly TaskSubtask[];
  onClose: () => void;
}) {
  const [rows, setRows] = useState<SubtaskDraft[]>(() => subtasks.filter(isEditable).map(draftOf));
  const { run, busy, error } = useAsyncAction(
    async () => {
      await editSubtasks(taskId, rows);
      onClose();
    },
    { fallback: 'Enregistrement impossible' },
  );
  const change = (index: number, patch: Partial<SubtaskDraft>): void =>
    setRows((previous) => previous.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  const move = (index: number, by: -1 | 1): void =>
    setRows((previous) => {
      const next = [...previous];
      const target = index + by;
      if (target < 0 || target >= next.length) return previous;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  const kept = subtasks.filter((subtask) => !isEditable(subtask));
  return (
    <form
      className="subtasks-editor"
      aria-label="Modifier le découpage"
      onSubmit={(event) => {
        event.preventDefault();
        void run();
      }}
    >
      {kept.length === 0 ? null : (
        <p className="meta">
          {kept.length === 1
            ? 'Une sous-tâche est déjà partie ou terminée'
            : `${kept.length} sous-tâches sont déjà parties ou terminées`}{' '}
          : elles ne se modifient pas.
        </p>
      )}
      <ol className="subtasks-editor-rows">
        {rows.map((row, index) => (
          <li key={row.id ?? `new-${index}`} className="subtasks-editor-row">
            <input
              aria-label={`Titre de la sous-tâche ${index + 1}`}
              placeholder="Titre"
              value={row.title}
              disabled={busy}
              onChange={(event) => change(index, { title: event.target.value })}
            />
            <textarea
              aria-label={`Détail de la sous-tâche ${index + 1}`}
              placeholder="Détail"
              rows={2}
              value={row.detail}
              disabled={busy}
              onChange={(event) => change(index, { detail: event.target.value })}
            />
            <input
              aria-label={`Critère de fin de la sous-tâche ${index + 1}`}
              placeholder="Terminée quand…"
              value={row.doneCriterion}
              disabled={busy}
              onChange={(event) => change(index, { doneCriterion: event.target.value })}
            />
            <div className="row-actions">
              <button type="button" className="btn" disabled={busy || index === 0} onClick={() => move(index, -1)}>
                Monter
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || index === rows.length - 1}
                onClick={() => move(index, 1)}
              >
                Descendre
              </button>
              <button
                type="button"
                className="btn danger-ghost"
                disabled={busy}
                title="La sous-tâche est annulée à l’enregistrement"
                onClick={() => setRows((previous) => previous.filter((_, at) => at !== index))}
              >
                Retirer
              </button>
            </div>
          </li>
        ))}
      </ol>
      {rows.length === 0 ? <p className="meta">Aucune sous-tâche à faire.</p> : null}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="row-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => setRows((previous) => [...previous, { id: null, title: '', detail: '', doneCriterion: '' }])}
        >
          Ajouter une sous-tâche
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          Enregistrer
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Annuler
        </button>
      </div>
    </form>
  );
}
