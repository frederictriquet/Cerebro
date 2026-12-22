import { useState } from 'react';
import type { Epic } from '../../../shared/types.ts';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { EpicReviewActions } from '../EpicReviewActions.tsx';
import { RUN_ACTIVE, useEpicRun } from '../epic-runs.ts';
import { errorMessage, pluralize } from '../format.ts';
import { useStore } from '../store.tsx';
import { useBacklog } from './context.ts';
import { EpicDelegation } from './Delegation.tsx';
import { DueControl, DuePill } from './DueControl.tsx';
import { EntrustEpic } from './EntrustEpic.tsx';
import { EpicForm } from './EpicForm.tsx';
import { EpicRunPanel } from './EpicRunPanel.tsx';
import { epicState } from './task-state.ts';
import { taskLabel } from './tasks.ts';
import { TaskSessionLink } from './TaskSessionLink.tsx';
import './backlog.css';

// [SPEC-UI-6] What an epic offers besides the buttons of its header in the list: its description and edition, its due
// date, its review actions, its run (scheduler, validation, resume, stop) and its deletion.
// Mounted with the id of the epic as key.
export function EpicInspector({ epic, onClose }: { epic: Epic; onClose?: () => void }) {
  const { projects, sessions, tasks, epics: allEpics, updateEpic, deleteEpic } = useStore();
  const { projectTasks, launching, reportError } = useBacklog();
  const { run, refresh: refreshRun } = useEpicRun(epic.id);
  const [editing, setEditing] = useState(false);
  const workspaceMode = projects.find((p) => p.id === epic.projectId)?.workspaceMode ?? 'isolated';
  const projectName = (id: string): string => projects.find((p) => p.id === id)?.name ?? id;
  const state = epicState(
    epic,
    { sessions, tasks, epics: allEpics, projectTasks, projectName, launching, workspaceMode },
    run,
  );
  const byId = new Map(projectTasks.map((task) => [task.id, task]));
  const labelOf = (id: string): string => {
    const task = byId.get(id);
    return task ? taskLabel(task, 80) : id;
  };
  return (
    <>
      <div className="space-inspector-head">
        <span className="epic-badge">Epic</span>
        <strong>{epic.title}</strong>
        <span className={`pill task-status ${state.members.length > 0 && state.open.length === 0 ? 'done' : ''}`}>
          {state.done}/{state.members.length} {pluralize(state.done, 'terminée')}
        </span>
        {state.activeSession ? <TaskSessionLink session={state.activeSession} /> : null}
        <DuePill dueDate={epic.dueDate} done={state.members.length > 0 && state.open.length === 0} />
        <EpicDelegation epic={epic} />
        {onClose ? (
          <button
            type="button"
            className="ib insp-close"
            aria-label="Fermer l’inspecteur"
            title="Fermer l’inspecteur"
            onClick={onClose}
          >
            ×
          </button>
        ) : null}
      </div>
      <div className="row-actions inspector-actions">
        <EpicReviewActions epic={epic} run={run} onError={reportError} />
        {run !== null && RUN_ACTIVE.includes(run.status) ? null : <EntrustEpic epic={epic} />}
        <button type="button" className="btn" onClick={() => setEditing((v) => !v)}>
          Éditer
        </button>
        <DelayedActionButton
          onAction={() =>
            void deleteEpic(epic.id).catch((err: unknown) => reportError(errorMessage(err, 'Suppression impossible')))
          }
        >
          Supprimer l'epic
        </DelayedActionButton>
      </div>
      {editing ? (
        <EpicForm
          initialTitle={epic.title}
          initialDescription={epic.description}
          initialDueDate={epic.dueDate}
          withDueDate
          submitLabel="Enregistrer"
          onCancel={() => setEditing(false)}
          onSubmit={async (title, description, dueDate) => {
            await updateEpic(epic.id, { title, description, dueDate });
            setEditing(false);
          }}
        />
      ) : epic.description !== '' ? (
        <p className="epic-description">{epic.description}</p>
      ) : null}
      <DueControl
        dueDate={epic.dueDate}
        onChange={(dueDate) => updateEpic(epic.id, { dueDate })}
        onError={reportError}
      />
      {run ? <EpicRunPanel run={run} labelOf={labelOf} onChanged={refreshRun} /> : null}
    </>
  );
}
