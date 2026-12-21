import { useState } from 'react';
import type { GlobalEpic, GlobalTask } from '../../../shared/backlog.ts';
import { deleteGlobalEpic, deleteGlobalTask, updateGlobalEpic, updateGlobalTask } from '../api.ts';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { plural } from '../format.ts';
import { DispatchButton } from './DispatchButton.tsx';
import { DueControl, DuePill } from './DueControl.tsx';
import { EpicChoice } from './EpicChoice.tsx';
import { EpicForm } from './EpicForm.tsx';
import { useGlobalBacklog } from './global-context.ts';
import { taskTitle } from './tasks.ts';
import './backlog.css';

// [SPEC-UI-6] Everything a task of the global backlog offers, for the line selected in the list: « Dispatcher »,
// deleting, its text and its edition, its due date and its epic.
// Mounted with the id of the task as key: the edition in progress does not follow a change of selection.
export function GlobalTaskInspector({ task }: { task: GlobalTask }) {
  const { epics, act, reload, reportError } = useGlobalBacklog();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.text);
  const save = (): void => {
    if (draft.trim() === '') return;
    act(async () => {
      await updateGlobalTask(task.id, { text: draft });
      setEditing(false);
    }, 'Modification impossible');
  };
  return (
    <>
      <div className="space-inspector-head">
        <strong>{taskTitle(task.text)}</strong>
        <DuePill dueDate={task.dueDate} done={false} />
      </div>
      <div className="row-actions inspector-actions">
        <DispatchButton kind="tasks" id={task.id} label="Dispatcher" />
        <DelayedActionButton onAction={() => act(() => deleteGlobalTask(task.id), 'Suppression impossible')}>
          Supprimer
        </DelayedActionButton>
      </div>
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
            <DueControl
              dueDate={task.dueDate}
              onChange={(dueDate) => updateGlobalTask(task.id, { dueDate }).then(reload)}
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
                    act(
                      () => updateGlobalTask(task.id, { epicId: id === '' ? null : id }),
                      "Changement d'epic impossible",
                    )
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
            </div>
          </>
        )}
      </div>
    </>
  );
}

// [SPEC-UI-6] What an epic of the global backlog offers besides the buttons of its header in the list: « Dispatcher
// l'epic », its edition and deletion, its description and its due date. Mounted with the id of the epic as key.
export function GlobalEpicInspector({ epic, taskCount }: { epic: GlobalEpic; taskCount: number }) {
  const { act, reload, reportError } = useGlobalBacklog();
  const [editing, setEditing] = useState(false);
  return (
    <>
      <div className="space-inspector-head">
        <span className="epic-badge">Epic</span>
        <strong>{epic.title}</strong>
        <span className="pill task-status">{plural(taskCount, 'tâche')}</span>
        <DuePill dueDate={epic.dueDate} done={false} />
      </div>
      <div className="row-actions inspector-actions">
        <DispatchButton
          kind="epics"
          id={epic.id}
          label="Dispatcher l'epic"
          hint="Déplace l'epic et ses tâches dans le projet"
        />
        <button type="button" className="btn" onClick={() => setEditing((v) => !v)}>
          Éditer
        </button>
        <DelayedActionButton onAction={() => act(() => deleteGlobalEpic(epic.id), 'Suppression impossible')}>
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
            await updateGlobalEpic(epic.id, { title, description, dueDate });
            setEditing(false);
            await reload();
          }}
        />
      ) : epic.description !== '' ? (
        <p className="epic-description">{epic.description}</p>
      ) : null}
      <DueControl
        dueDate={epic.dueDate}
        onChange={(dueDate) => updateGlobalEpic(epic.id, { dueDate }).then(reload)}
        onError={reportError}
      />
    </>
  );
}
