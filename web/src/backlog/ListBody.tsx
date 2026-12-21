import type { EpicRun } from '../../../shared/backlog.ts';
import type { Epic, Task } from '../../../shared/types.ts';
import { EpicGroup } from './EpicGroup.tsx';
import { LIST_STATUS_LABEL } from './ListFilters.tsx';
import type { BacklogList, Grouping, Selection } from './list-model.ts';
import { TaskLine } from './TaskLine.tsx';
import { TASK_TABLE_COLUMNS } from './TaskTable.tsx';
import './backlog.css';

// [SPEC-DP-3] The `tbody` of the Liste for a grouping: one per epic with its header row and its tasks in the order the
// server runs them, one per status, or a single flat one. Outside an epic header a task names its epic: the lines of
// an epic have it above them, the tasks without epic have none to name.
export function ListBody({
  list,
  grouping,
  epics,
  runs,
  selection,
  onSelect,
}: {
  list: BacklogList;
  grouping: Grouping;
  epics: readonly Epic[];
  // The last run of each epic, for the « Exécution » column.
  runs: ReadonlyMap<string, EpicRun | null>;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
}) {
  const line = (task: Task) => (
    <TaskLine
      key={task.id}
      task={task}
      run={task.epicId === null ? null : (runs.get(task.epicId) ?? null)}
      epicTitle={epics.find((epic) => epic.id === task.epicId)?.title}
      selected={selection?.kind === 'task' && selection.id === task.id}
      onSelect={() => onSelect({ kind: 'task', id: task.id })}
    />
  );
  if (grouping === 'status') {
    return (
      <>
        {list.sections.map((section) => (
          <tbody key={section.status} className="status-group">
            <tr className="group-head">
              <th colSpan={TASK_TABLE_COLUMNS} scope="colgroup">
                {LIST_STATUS_LABEL[section.status]} · {section.tasks.length}
              </th>
            </tr>
            {section.tasks.map(line)}
          </tbody>
        ))}
      </>
    );
  }
  if (grouping === 'none') return <tbody className="flat-group">{list.loose.map(line)}</tbody>;
  return (
    <>
      {list.groups.map((group) => (
        <EpicGroup
          key={group.epic.id}
          group={group}
          run={runs.get(group.epic.id) ?? null}
          selection={selection}
          onSelect={onSelect}
        />
      ))}
      {list.loose.length > 0 ? (
        <tbody className="loose-group">
          {list.groups.length > 0 ? (
            <tr className="group-head">
              <th colSpan={TASK_TABLE_COLUMNS} scope="colgroup">
                Sans epic
              </th>
            </tr>
          ) : null}
          {list.loose.map(line)}
        </tbody>
      ) : null}
    </>
  );
}
