import type { Task } from '../../../shared/types.ts';
import { useStore } from '../store.tsx';
import { CommandRunTracker } from './CommandRunView.tsx';
import { useBacklog } from './context.ts';
import { TaskDelegation } from './Delegation.tsx';
import { DuePill } from './DueControl.tsx';
import { taskState } from './task-state.ts';
import { taskTitle } from './tasks.ts';
import { Blockers } from './TaskRelations.tsx';
import { TaskSessionLink } from './TaskSessionLink.tsx';
import './backlog.css';

// [SPEC-UI-6] One task in the list: its title, where it stands and the button that starts it. Everything else
// (text, dependencies, due date, epic, claim, delegation, closing, deleting) is in the inspector of the selected line.
export function TaskLine({
  task,
  index,
  selected,
  onSelect,
}: {
  task: Task;
  // Rank in the processing order of its epic.
  index?: number;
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
  return (
    <li className={`task-line ${task.status}${selected ? ' selected' : ''}`}>
      <button type="button" className="task-line-title" aria-current={selected ? 'true' : undefined} onClick={onSelect}>
        {index !== undefined ? <span className="task-index">{index}.</span> : null}
        <span>{taskTitle(task.text)}</span>
      </button>
      <div className="task-line-meta">
        <span className={`pill task-status ${state.pill.className}`}>{state.pill.label}</span>
        {state.session ? <TaskSessionLink session={state.session} /> : null}
        <DuePill dueDate={task.dueDate} done={task.status === 'done'} />
        <TaskDelegation task={task} />
        {state.blockers.length > 0 && task.status !== 'done' ? (
          <span className="task-blockers">
            <Blockers blockers={state.blockers} projectId={task.projectId} />
          </span>
        ) : null}
      </div>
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
    </li>
  );
}
