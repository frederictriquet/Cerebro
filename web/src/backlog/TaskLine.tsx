import type { EpicRun } from '../../../shared/backlog.ts';
import type { Task } from '../../../shared/types.ts';
import { useConflictWork } from '../integrations/useConflictWork.ts';
import { useStore } from '../store.tsx';
import { CommandRunTracker } from './CommandRunView.tsx';
import { useBacklog } from './context.ts';
import { TaskDelegation } from './Delegation.tsx';
import { GutterCell } from './DepGutter.tsx';
import { DuePill } from './DueControl.tsx';
import type { Gutter } from './gutter.ts';
import { executionLabel, taskState } from './task-state.ts';
import { projectThreshold, rowStatus, triageCell } from './triage-cell.ts';
import { taskCode, taskTitle } from './tasks.ts';
import { Blockers } from './TaskRelations.tsx';
import { TaskSessionLink } from './TaskSessionLink.tsx';
import { TriageMark } from './TriageMark.tsx';
import './backlog.css';

// [SPEC-UI-6] [SPEC-DP-3] One task in the list, a row of its table: its part of the dependency gutter, its code, its
// title with what holds it back, its status and verdict, its due date, how it runs and the button that starts it. Everything else
// (text, dependencies, due date, epic, claim, delegation, closing, deleting) is in the inspector of the selected line.
// [SPEC-UI-15] The row is one line high: the title and what comes with it (epic, session, delegation, what it waits for)
// share the line of the cell, cut to the width that is left, the whole text in the tooltips. The button shows when the
// row is pointed at, has the focus or is selected (stylesheet); it stays in the row, so the keyboard reaches it.
export function TaskLine({
  task,
  index,
  run = null,
  epicTitle,
  gutter,
  selected,
  onSelect,
}: {
  task: Task;
  // Rank in the processing order of its epic.
  index?: number;
  // The last execution of its epic, for the « Exécution » column.
  run?: EpicRun | null;
  // The epic of the task, named when the list does not group the tasks under it.
  epicTitle?: string;
  // The dependency lanes of the table: this row draws its part.
  gutter: Gutter;
  selected: boolean;
  onSelect: () => void;
}) {
  const { sessions, tasks, projects } = useStore();
  const { launching, commandActive, setCommandActive, startTask } = useBacklog();
  const state = taskState(task, {
    sessions,
    tasks,
    launching,
    commandActive: commandActive.has(task.id),
    conflicts: useConflictWork(task.id),
  });
  const blocked = state.blockers.length > 0 && task.status !== 'done';
  const status = rowStatus(
    task,
    state.pill,
    triageCell(task, projectThreshold(projects, task.projectId), state.blockers),
  );
  return (
    <tr className={`task-line ${task.status}${selected ? ' selected' : ''}`} data-id={task.id}>
      <GutterCell gutter={gutter} row={task.id} />
      <td className="task-code">{taskCode(task)}</td>
      <td className="task-cell">
        <div className="task-line-main">
          <button
            type="button"
            className="task-line-title"
            title={taskTitle(task.text)}
            aria-current={selected ? 'true' : undefined}
            onClick={onSelect}
          >
            {index !== undefined ? <span className="task-index">{index}.</span> : null}
            <span>{taskTitle(task.text)}</span>
          </button>
          <div className="task-line-meta">
            {epicTitle !== undefined ? (
              <span className="pill task-status epic-tag" title={`Epic : ${epicTitle}`}>
                {epicTitle}
              </span>
            ) : null}
            {state.session ? <TaskSessionLink session={state.session} /> : null}
            <TaskDelegation task={task} />
            {blocked ? <Blockers blockers={state.blockers} projectId={task.projectId} titled /> : null}
          </div>
        </div>
      </td>
      <td className="task-triage">
        <span className={`triage-text triage-${status.tone}`} title={status.title}>
          <TriageMark tone={status.tone} />
          {status.text}
        </span>
      </td>
      <td className="task-due">
        <DuePill dueDate={task.dueDate} done={task.status === 'done'} compact />
      </td>
      <td className="task-execution">{executionLabel(task, run)}</td>
      <td className="task-actions">
        {state.start ? (
          <button
            type="button"
            className={`btn primary start-icon${launching.has(task.id) ? ' busy' : ''}`}
            onClick={() => startTask(task)}
            disabled={state.start.disabled}
            title={state.start.title ?? state.start.label}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7 4.5v15l12-7.5z" />
            </svg>
            <span className="sr-only">{state.start.label}</span>
          </button>
        ) : null}
        {task.execution?.type === 'command' ? (
          <CommandRunTracker task={task} onActive={(active) => setCommandActive(task.id, active)} />
        ) : null}
      </td>
    </tr>
  );
}
