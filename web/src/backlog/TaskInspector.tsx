import { useState } from 'react';
import type { Task } from '../../../shared/types.ts';
import { ClaimToSessionButton } from '../ClaimControls.tsx';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { errorMessage, sessionTitle } from '../format.ts';
import { PickerField } from '../PickerField.tsx';
import { href } from '../route.ts';
import { useStore } from '../store.tsx';
import { CommandRunView } from './CommandRunView.tsx';
import { useBacklog } from './context.ts';
import { DelegateButton, TaskDelegation } from './Delegation.tsx';
import { DueControl, DuePill } from './DueControl.tsx';
import { EpicChoice } from './EpicChoice.tsx';
import { taskPickerItems } from './pickers.ts';
import { taskState } from './task-state.ts';
import { taskLabel, taskTitle } from './tasks.ts';
import { TaskSessionLink } from './TaskSessionLink.tsx';
import './backlog.css';

// [SPEC-UI-6] Everything a task offers, for the line selected in the list: start, delegate, claim, close or reopen,
// delete, its command, its text and its edition, its dependencies, due date and epic, and the session it came from.
// Mounted with the id of the task as key: the edition in progress does not follow a change of selection.
export function TaskInspector({ task }: { task: Task }) {
  const { sessions, tasks, updateTask, deleteTask } = useStore();
  const { projectId, projectTasks, epics, launching, commandActive, startTask, reportError } = useBacklog();
  const state = taskState(task, {
    sessions,
    tasks,
    projectTasks,
    launching,
    commandActive: commandActive.has(task.id),
  });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.text);

  const run = (fn: () => Promise<unknown>, fallback: string): void => {
    void fn().catch((err: unknown) => reportError(errorMessage(err, fallback)));
  };
  const setDependencies = (dependsOn: string[]): void => {
    run(() => updateTask(task.id, { dependsOn }), 'Modification des dépendances impossible');
  };
  const save = (): void => {
    if (draft.trim() === '') return;
    run(async () => {
      await updateTask(task.id, { text: draft });
      setEditing(false);
    }, 'Modification impossible');
  };

  return (
    <>
      <div className="space-inspector-head">
        <strong>{taskTitle(task.text)}</strong>
        <span className={`pill task-status ${state.pill.className}`}>{state.pill.label}</span>
        {state.session ? <TaskSessionLink session={state.session} /> : null}
        <DuePill dueDate={task.dueDate} done={task.status === 'done'} />
        <TaskDelegation task={task} />
      </div>
      {state.blockers.length > 0 && task.status !== 'done' ? (
        <p className="task-blockers">Attend : {state.blockers.map((t) => taskLabel(t, 60)).join(' · ')}</p>
      ) : null}
      <div className="row-actions inspector-actions">
        {state.start ? (
          <button
            type="button"
            className="btn primary"
            onClick={() => startTask(task)}
            disabled={state.start.disabled}
            title={state.start.title}
          >
            {state.start.label}
          </button>
        ) : null}
        {state.canDelegate ? (
          <DelegateButton kind="tasks" id={task.id} projectId={projectId} onError={reportError} />
        ) : null}
        {state.canClaim ? <ClaimToSessionButton task={task} onError={reportError} /> : null}
        <button
          type="button"
          className="btn"
          onClick={() =>
            run(
              () => updateTask(task.id, { status: task.status === 'done' ? 'todo' : 'done' }),
              'Modification impossible',
            )
          }
        >
          {task.status === 'done' ? 'Rouvrir' : 'Marquer terminée'}
        </button>
        <DelayedActionButton onAction={() => run(() => deleteTask(task.id), 'Suppression impossible')}>
          Supprimer
        </DelayedActionButton>
      </div>
      {task.execution?.type === 'command' ? <CommandRunView task={task} /> : null}
      <div className="task-detail">
        {editing ? (
          <>
            <textarea rows={10} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
            <div className="row-actions">
              <button type="button" className="btn primary" disabled={draft.trim() === ''} onClick={save}>
                Enregistrer
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setDraft(task.text);
                  setEditing(false);
                }}
              >
                Annuler
              </button>
            </div>
          </>
        ) : (
          <>
            <pre className="task-text">{task.text}</pre>
            <div className="task-deps">
              <span className="meta">Dépend de :</span>
              {state.dependencies.length === 0 ? <span className="meta">aucune tâche</span> : null}
              {state.dependencies.map((dep) => (
                <span key={dep.id} className={`task-dep ${dep.status}`}>
                  {taskLabel(dep, 60)}
                  <button
                    type="button"
                    className="task-dep-remove"
                    aria-label="Retirer la dépendance"
                    onClick={() => setDependencies(task.dependsOn.filter((id) => id !== dep.id))}
                  >
                    ×
                  </button>
                </span>
              ))}
              {state.candidates.length > 0 ? (
                <PickerField
                  label="Ajouter une dépendance…"
                  items={taskPickerItems(state.candidates)}
                  placeholder="Rechercher une tâche…"
                  onPick={(item) => setDependencies([...task.dependsOn, item.id])}
                />
              ) : null}
            </div>
            <DueControl
              dueDate={task.dueDate}
              onChange={(dueDate) => updateTask(task.id, { dueDate })}
              onError={reportError}
            />
            {epics.length > 0 ? (
              <div className="task-deps">
                <span className="meta">Epic :</span>
                <EpicChoice
                  epics={epics}
                  value={task.epicId ?? ''}
                  maxTitle={80}
                  onChange={(id) =>
                    run(() => updateTask(task.id, { epicId: id === '' ? null : id }), "Changement d'epic impossible")
                  }
                />
              </div>
            ) : null}
            <div className="row-actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setDraft(task.text);
                  setEditing(true);
                }}
              >
                Éditer
              </button>
              {state.source ? (
                <a className="meta" href={href(`#/s/${state.source.id}`)}>
                  Issue de « {sessionTitle(state.source.title)} »
                </a>
              ) : null}
            </div>
          </>
        )}
      </div>
    </>
  );
}
