import { useEffect } from 'react';
import type { EpicRun } from '../../../shared/backlog.ts';
import { pluralize } from '../format.ts';
import { useStoredFlag } from '../storage.ts';
import { useStore } from '../store.tsx';
import { useBacklog } from './context.ts';
import { DelegateButton, EpicDelegation } from './Delegation.tsx';
import { DuePill } from './DueControl.tsx';
import type { EpicGroup as Group, Selection } from './list-model.ts';
import { epicState } from './task-state.ts';
import { epicPrompt } from './tasks.ts';
import { TaskLine } from './TaskLine.tsx';
import { TaskSessionLink } from './TaskSessionLink.tsx';
import { TASK_TABLE_COLUMNS } from './TaskTable.tsx';
import './backlog.css';

// [SPEC-UI-6] [SPEC-DP-3] An epic in the list: a `tbody` with its header row (progress, session, due date, « Traiter
// l'epic », « Déléguer ») and its tasks as rows. The rest of what an epic does is in the inspector when its header is
// selected.
export function EpicGroup({
  group,
  run,
  selection,
  onSelect,
}: {
  group: Group;
  // The last run of the epic: the header says what it does, the lines say how each task runs.
  run: EpicRun | null;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
}) {
  const { epic, members, shown } = group;
  const { projects, sessions, tasks, epics } = useStore();
  const { projectId, projectTasks, launching, startEpic, reportError } = useBacklog();
  // Collapsed state kept by this browser; without storage it still works, without persistence.
  const [collapsed, setCollapsed] = useStoredFlag(`cerebro.epicCollapsed.${epic.id}`, false);
  // [SPEC-UI-11] The selection moved onto one of its tasks (the palette opened it): its lines show, whatever the epic was
  // left at. Folding it again with the task still selected is the user's choice, and stays.
  const holdsSelection = selection?.kind === 'task' && shown.some((task) => task.id === selection.id);
  useEffect(() => {
    if (holdsSelection) setCollapsed(false);
  }, [holdsSelection, setCollapsed]);
  const workspaceMode = projects.find((p) => p.id === epic.projectId)?.workspaceMode ?? 'isolated';
  const projectName = (id: string): string => projects.find((p) => p.id === id)?.name ?? id;
  const state = epicState(epic, { sessions, tasks, epics, projectTasks, projectName, launching, workspaceMode }, run);
  const selected = selection?.kind === 'epic' && selection.id === epic.id;
  return (
    <tbody className="epic-group">
      <tr className={`epic-line${selected ? ' selected' : ''}`} data-id={epic.id}>
        <td colSpan={TASK_TABLE_COLUMNS}>
          <div className="epic-line-body">
            <button
              type="button"
              className="epic-line-caret"
              aria-expanded={!collapsed}
              aria-label={collapsed ? `Déplier l'epic ${epic.title}` : `Replier l'epic ${epic.title}`}
              onClick={() => setCollapsed(!collapsed)}
            >
              {collapsed ? '▸' : '▾'}
            </button>
            <button
              type="button"
              className="epic-line-title"
              aria-current={selected ? 'true' : undefined}
              onClick={() => onSelect({ kind: 'epic', id: epic.id })}
            >
              <span className="epic-badge">Epic</span>
              <span>{epic.title}</span>
            </button>
            <div className="task-line-meta">
              <span className={`pill task-status ${members.length > 0 && state.open.length === 0 ? 'done' : ''}`}>
                {state.done}/{members.length} {pluralize(state.done, 'terminée')}
              </span>
              <span className="epic-progress" aria-hidden="true">
                <span style={{ width: members.length === 0 ? 0 : `${(state.done / members.length) * 100}%` }} />
              </span>
              {state.activeSession ? <TaskSessionLink session={state.activeSession} /> : null}
              <DuePill dueDate={epic.dueDate} done={members.length > 0 && state.open.length === 0} />
              <EpicDelegation epic={epic} />
            </div>
            <div className="epic-line-actions">
              {state.start ? (
                <button
                  type="button"
                  className="btn primary"
                  disabled={state.start.disabled}
                  title={state.start.title}
                  onClick={() => startEpic(epic, epicPrompt(epic))}
                >
                  {state.start.label}
                </button>
              ) : null}
              {state.canDelegate ? (
                <DelegateButton kind="epics" id={epic.id} projectId={projectId} onError={reportError} />
              ) : null}
            </div>
          </div>
        </td>
      </tr>
      {!state.runHoldsEpic && state.startBlocked ? (
        <tr className="epic-note">
          <td colSpan={TASK_TABLE_COLUMNS}>
            <p className="hint epic-start-reason">{state.startHint}</p>
          </td>
        </tr>
      ) : null}
      {collapsed ? null : shown.length === 0 ? (
        // A finished epic is not listed while the finished tasks are hidden: an empty list means an empty epic.
        <tr className="epic-note">
          <td colSpan={TASK_TABLE_COLUMNS}>
            <p className="empty-hint">Epic vide : rangez-y des tâches (champ « Epic » d’une tâche ou de la saisie).</p>
          </td>
        </tr>
      ) : (
        shown.map((task) => (
          <TaskLine
            key={task.id}
            task={task}
            index={state.position.get(task.id)}
            run={run}
            selected={selection?.kind === 'task' && selection.id === task.id}
            onSelect={() => onSelect({ kind: 'task', id: task.id })}
          />
        ))
      )}
    </tbody>
  );
}
