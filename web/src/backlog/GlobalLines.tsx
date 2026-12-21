import { useEffect } from 'react';
import type { GlobalTask } from '../../../shared/backlog.ts';
import { plural } from '../format.ts';
import { useStoredFlag } from '../storage.ts';
import { DispatchButton } from './DispatchButton.tsx';
import { DuePill } from './DueControl.tsx';
import type { GlobalGroup, Selection } from './list-model.ts';
import { taskTitle } from './tasks.ts';
import './backlog.css';

// [SPEC-UI-6] One task of the global backlog in the list: its title, its due date and « Dispatcher ». The rest (text,
// edition, due date, epic, deletion) is in the inspector of the selected line.
export function GlobalTaskLine({
  task,
  selected,
  onSelect,
}: {
  task: GlobalTask;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <li className={`task-line todo${selected ? ' selected' : ''}`}>
      <button type="button" className="task-line-title" aria-current={selected ? 'true' : undefined} onClick={onSelect}>
        <span>{taskTitle(task.text)}</span>
      </button>
      <div className="task-line-meta">
        <DuePill dueDate={task.dueDate} done={false} />
      </div>
      <DispatchButton kind="tasks" id={task.id} label="Dispatcher" />
    </li>
  );
}

// [SPEC-UI-6] An epic of the global backlog: its header (number of tasks, due date, « Dispatcher l'epic ») and its
// tasks as lines. Its description, edition and deletion are in the inspector when its header is selected.
export function GlobalEpicGroup({
  group,
  selection,
  onSelect,
}: {
  group: GlobalGroup;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
}) {
  const { epic, shown } = group;
  // Collapsed state kept by this browser; without storage it still works, without persistence.
  const [collapsed, setCollapsed] = useStoredFlag(`cerebro.epicCollapsed.${epic.id}`, false);
  // [SPEC-UI-11] The selection moved onto one of its tasks (the palette opened it): its lines show, whatever the epic was
  // left at. Folding it again with the task still selected is the user's choice, and stays.
  const holdsSelection = selection?.kind === 'task' && shown.some((task) => task.id === selection.id);
  useEffect(() => {
    if (holdsSelection) setCollapsed(false);
  }, [holdsSelection, setCollapsed]);
  const selected = selection?.kind === 'epic' && selection.id === epic.id;
  return (
    <li className="epic-group">
      <div className={`epic-line${selected ? ' selected' : ''}`}>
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
          <span className="pill task-status">{plural(shown.length, 'tâche')}</span>
          <DuePill dueDate={epic.dueDate} done={false} />
        </div>
        <div className="epic-line-actions">
          <DispatchButton
            kind="epics"
            id={epic.id}
            label="Dispatcher l'epic"
            hint="Déplace l'epic et ses tâches dans le projet"
          />
        </div>
      </div>
      {collapsed ? null : shown.length === 0 ? (
        <p className="empty-hint">Epic vide : rangez-y des tâches (champ « Epic » d’une tâche ou de la saisie).</p>
      ) : (
        <ul className="task-lines">
          {shown.map((task) => (
            <GlobalTaskLine
              key={task.id}
              task={task}
              selected={selection?.kind === 'task' && selection.id === task.id}
              onSelect={() => onSelect({ kind: 'task', id: task.id })}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
