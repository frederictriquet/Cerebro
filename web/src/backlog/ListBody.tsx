import { useEffect } from 'react';
import type { EpicRun } from '../../../shared/backlog.ts';
import type { Epic, Task } from '../../../shared/types.ts';
import { useStore } from '../store.tsx';
import { useBacklog } from './context.ts';
import { GutterCell } from './DepGutter.tsx';
import { EpicGroup } from './EpicGroup.tsx';
import { useEpicFolds } from './folds.ts';
import { gutter, LOOSE_HEAD, statusHeadKey, tableRows } from './gutter.ts';
import { LIST_STATUS_LABEL } from './ListFilters.tsx';
import type { BacklogList, Grouping, Selection } from './list-model.ts';
import { TaskLine } from './TaskLine.tsx';
import { TASK_TABLE_BODY_SPAN } from './TaskTable.tsx';
import './backlog.css';

// [SPEC-DP-3] The `tbody` of the Liste for a grouping: one per epic with its header row and its tasks in the order the
// server runs them, one per status, or a single flat one. Outside an epic header a task names its epic: the lines of
// an epic have it above them, the tasks without epic have none to name. The list holds which epics are folded, and
// with it the rows the table shows, to draw the dependency gutter ([SPEC-DP-3]) over them.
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
  const { tasks } = useStore();
  const { projectId } = useBacklog();
  const { isFolded, setFolded } = useEpicFolds();
  // [SPEC-UI-11] The selection moved onto a task of an epic (the palette opened it): its lines show, whatever the epic
  // was left at. Folding the epic again with the task still selected is the user's choice, and stays. The other
  // groupings have no epic group, so nothing is unfolded under them.
  const holder =
    selection?.kind === 'task'
      ? list.groups.find((group) => group.shown.some((task) => task.id === selection.id))?.epic.id
      : undefined;
  useEffect(() => {
    if (holder !== undefined) setFolded(holder, false);
  }, [holder, setFolded]);
  const lanes = gutter(tableRows(list, grouping, isFolded), tasks, projectId);
  const line = (task: Task) => (
    <TaskLine
      key={task.id}
      task={task}
      run={task.epicId === null ? null : (runs.get(task.epicId) ?? null)}
      epicTitle={epics.find((epic) => epic.id === task.epicId)?.title}
      gutter={lanes}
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
              <GutterCell gutter={lanes} row={statusHeadKey(section.status)} />
              <th colSpan={TASK_TABLE_BODY_SPAN} scope="colgroup">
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
          collapsed={isFolded(group.epic.id)}
          onCollapse={(folded) => setFolded(group.epic.id, folded)}
          gutter={lanes}
        />
      ))}
      {list.loose.length > 0 ? (
        <tbody className="loose-group">
          {list.groups.length > 0 ? (
            <tr className="group-head">
              <GutterCell gutter={lanes} row={LOOSE_HEAD} />
              <th colSpan={TASK_TABLE_BODY_SPAN} scope="colgroup">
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
