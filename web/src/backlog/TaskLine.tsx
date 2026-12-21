import type { EpicRun } from '../../../shared/backlog.ts';
import type { Task } from '../../../shared/types.ts';
import { useStore } from '../store.tsx';
import { CommandRunTracker } from './CommandRunView.tsx';
import { useBacklog } from './context.ts';
import { TaskDelegation } from './Delegation.tsx';
import { DuePill } from './DueControl.tsx';
import { executionLabel, taskState } from './task-state.ts';
import { taskCode, taskTitle } from './tasks.ts';
import { Blockers } from './TaskRelations.tsx';
import { TaskSessionLink } from './TaskSessionLink.tsx';
import './backlog.css';

// [SPEC-UI-6] [SPEC-DP-3] One task in the list, a row of its table: its code, its title with what holds it back, its
// status, its due date, how it runs and the button that starts it. Everything else (text, dependencies, due date,
// epic, claim, delegation, closing, deleting) is in the inspector of the selected line.
export function TaskLine({
  task,
  index,
  run = null,
  epicTitle,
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
  selected: boolean;
  onSelect: () => void;
}) {
  const { sessions, tasks } = useStore();
  const { launching, commandActive, setCommandActive, startTask } = useBacklog();
  const state = taskState(task, {
    sessions,
    tasks,
    launching,
    commandActive: commandActive.has(task.id),
  });
  const blocked = state.blockers.length > 0 && task.status !== 'done';
  return (
    <tr className={`task-line ${task.status}${selected ? ' selected' : ''}`} data-id={task.id}>
      <td className="task-code">{taskCode(task)}</td>
      <td className="task-cell">
        <button
          type="button"
          className="task-line-title"
          aria-current={selected ? 'true' : undefined}
          onClick={onSelect}
        >
          {index !== undefined ? <span className="task-index">{index}.</span> : null}
          <span>{taskTitle(task.text)}</span>
        </button>
        <div className="task-line-meta">
          {epicTitle !== undefined ? (
            <span className="pill task-status epic-tag" title="Epic">
              {epicTitle}
            </span>
          ) : null}
          {state.session ? <TaskSessionLink session={state.session} /> : null}
          <TaskDelegation task={task} />
          {blocked ? (
            <span className="task-blockers">
              <Blockers blockers={state.blockers} projectId={task.projectId} />
            </span>
          ) : null}
        </div>
      </td>
      <td className="task-state">
        <span className={`pill task-status ${state.pill.className}`}>{state.pill.label}</span>
      </td>
      <td className="task-due">
        <DuePill dueDate={task.dueDate} done={task.status === 'done'} compact />
      </td>
      <td className="task-execution">{executionLabel(task, run)}</td>
      <td className="task-actions">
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
        {task.execution?.type === 'command' ? (
          <CommandRunTracker task={task} onActive={(active) => setCommandActive(task.id, active)} />
        ) : null}
      </td>
    </tr>
  );
}
