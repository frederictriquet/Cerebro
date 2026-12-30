import type { ReactNode } from 'react';
import { subtaskLabel, type TaskQuestion, type TaskSubtask } from '../../../shared/analysis.ts';
import { SUBTASK_STATUS_LABELS, waitsFor } from './decision-model.ts';
import { formatConfidence } from './triage-cell.ts';
import './backlog.css';

// [SPEC-PL-1] [SPEC-PL-10] The sub-tasks of the analysis: their name (`c2d8·2`), title, status, confidence, and what
// each waits for; the detail and the criterion that ends it open under the title.
export function DecisionSubtasks({
  subtasks,
  questions,
  threshold,
  results = false,
  aside = null,
}: {
  subtasks: readonly TaskSubtask[];
  questions: readonly TaskQuestion[];
  threshold: number | null;
  /** The result each must reach is read without opening it: what the owner decides on, on the Pipeline. */
  results?: boolean;
  /** Gestures beside the title. */
  aside?: ReactNode;
}) {
  if (subtasks.length === 0) return null;
  const order = subtasks.map((subtask) => subtask.id);
  return (
    <section className="insp-sec" aria-label="Sous-tâches">
      <h3 className="sec">
        Sous-tâches <span className="r">{subtasks.length}</span>
        {aside}
      </h3>
      <ol className="decision-subtasks">
        {subtasks.map((subtask) => {
          const waits =
            subtask.status === 'done' || subtask.status === 'cancelled' ? [] : waitsFor(subtask, subtasks, questions);
          const under = subtask.confidence !== null && threshold !== null && subtask.confidence < threshold;
          return (
            <li key={subtask.id} className={`decision-subtask ${subtask.status}`}>
              <details>
                <summary>
                  <span className="decision-subtask-name">{subtaskLabel(subtask.taskId, order, subtask.id)}</span>
                  <span className="decision-subtask-title">{subtask.title}</span>
                  <span className={`pill task-status ${subtask.status === 'in_progress' ? 'started' : subtask.status}`}>
                    {SUBTASK_STATUS_LABELS[subtask.status]}
                  </span>
                  {subtask.confidence === null ? null : (
                    <span
                      className={under ? 'decision-confidence under' : 'decision-confidence'}
                      title={under ? 'Sous le seuil du projet' : undefined}
                    >
                      {formatConfidence(subtask.confidence)}
                    </span>
                  )}
                </summary>
                {subtask.detail === '' ? null : <p>{subtask.detail}</p>}
                {subtask.doneCriterion === '' || results ? null : (
                  <p className="meta">Terminée quand : {subtask.doneCriterion}</p>
                )}
              </details>
              {results && subtask.doneCriterion !== '' ? (
                <p className="meta decision-result">Terminée quand : {subtask.doneCriterion}</p>
              ) : null}
              {waits.length === 0 ? null : <p className="meta decision-waits">Attend {waits.join(', ')}</p>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
