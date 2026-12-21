import { useState } from 'react';
import { useStore } from '../store.tsx';
import { taskTitle } from '../backlog/tasks.ts';
import { DecisionSubtasks } from '../backlog/DecisionSubtasks.tsx';
import { latestResult } from '../backlog/decision-model.ts';
import { projectThreshold } from '../backlog/triage-cell.ts';
import { useTaskDecision } from '../backlog/useTaskDecision.ts';
import { formatDateTime } from '../format.ts';
import { isEditable, SubtasksEditor } from './SubtasksEditor.tsx';

// [SPEC-PL-10] « Découpage » of the task picked on the Pipeline: what the analysis found, the sub-tasks with what each
// waits for, the files it expects to touch, and « Modifier ».
export function SplitPanel({ taskId, onClose }: { taskId: string | null; onClose: () => void }) {
  if (taskId === null)
    return (
      <section className="pipeline-panel" aria-label="Découpage">
        <h3>Découpage</h3>
        <p className="meta">Choisis une carte pour lire le découpage de sa tâche.</p>
      </section>
    );
  return <Split key={taskId} taskId={taskId} onClose={onClose} />;
}

function Split({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const { tasks, projects } = useStore();
  const task = tasks.find((entry) => entry.id === taskId);
  const { decision, error, retry } = useTaskDecision(taskId);
  const [editing, setEditing] = useState(false);
  if (task === undefined)
    return (
      <section className="pipeline-panel" aria-label="Découpage">
        <h3>Découpage</h3>
        <p className="meta">Cette tâche n’existe plus.</p>
      </section>
    );
  const threshold = projectThreshold(projects, task.projectId);
  const explained = decision === null ? null : latestResult(decision.analyses);
  const canEdit = decision !== null && task.status !== 'done' && decision.subtasks.some(isEditable);
  return (
    <section className="pipeline-panel" aria-label="Découpage">
      <h3>
        Découpage <span className="pipeline-count">{taskTitle(task.text)}</span>
      </h3>
      <div className="row-actions">
        {canEdit && !editing ? (
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            Modifier
          </button>
        ) : null}
        <button type="button" className="btn" onClick={onClose}>
          Fermer
        </button>
      </div>
      {task.subtasksEditedAt === null ? null : (
        <p className="meta">
          Découpage modifié à la main le {formatDateTime(task.subtasksEditedAt)} : les analyses suivantes le gardent.
        </p>
      )}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}{' '}
          <button type="button" className="btn" onClick={retry}>
            Réessayer
          </button>
        </p>
      )}
      {decision === null && error === null ? <p className="meta">Lecture de l’analyse…</p> : null}
      {explained?.result == null ? null : (
        <ul className="decision-reasons">
          {explained.result.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      {decision === null ? null : editing ? (
        <SubtasksEditor taskId={taskId} subtasks={decision.subtasks} onClose={() => setEditing(false)} />
      ) : decision.subtasks.length === 0 ? (
        <p className="meta">Aucune sous-tâche : la tâche n’a pas été découpée.</p>
      ) : (
        <DecisionSubtasks subtasks={decision.subtasks} questions={decision.questions} threshold={threshold} />
      )}
      {explained?.result && explained.result.files.length > 0 ? (
        <section className="decision-section" aria-label="Fichiers prévus">
          <h3>Fichiers prévus</h3>
          <ul className="decision-files">
            {explained.result.files.map((file) => (
              <li key={file}>
                <code>{file}</code>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
