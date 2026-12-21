import type { GlobalEpic, GlobalTask } from '../../../shared/backlog.ts';
import type { Epic, Task } from '../../../shared/types.ts';
import { byDueDate } from './due.ts';
import { dependencyOrder } from './tasks.ts';

// [SPEC-UI-6] What the list of the Tâches space shows: the epics as groups, then the tasks without epic, and which
// of them the inspector is on.

export type Selection = { kind: 'task'; id: string } | { kind: 'epic'; id: string };

/** What the selection needs of a list, whether it is the one of a project or the global one. */
interface Listed {
  groups: readonly { epic: { id: string }; shown: readonly { id: string }[] }[];
  loose: readonly { id: string }[];
}

export interface EpicGroup {
  epic: Epic;
  /** Every task of the epic, finished ones included. */
  members: Task[];
  /** The tasks still to do, in the order the server runs them: the rank of a task is its place here, from 1. */
  open: Task[];
  /** The tasks listed under the header with the current filter, by due date. */
  shown: Task[];
  /** How many members are finished. */
  done: number;
}

export interface BacklogList {
  groups: EpicGroup[];
  /** The tasks that belong to no epic of the project, by due date. */
  loose: Task[];
  /** Open and finished tasks of the whole project, whatever the filter. */
  open: number;
  done: number;
}

/**
 * The list for a filter: `showDone` false hides finished tasks and an epic whose tasks are all finished, which goes
 * with the finished ones. An epic without a task stays, so that tasks can be put into it.
 */
export function backlogList(tasks: readonly Task[], epics: readonly Epic[], showDone: boolean): BacklogList {
  const epicIds = new Set(epics.map((epic) => epic.id));
  const visible = (task: Task): boolean => showDone || task.status !== 'done';
  const groups = epics
    .map((epic): EpicGroup => {
      const members = tasks.filter((task) => task.epicId === epic.id);
      const open = dependencyOrder(members).filter((task) => task.status !== 'done');
      return {
        epic,
        members,
        open,
        shown: members.filter(visible).sort(byDueDate),
        done: members.length - open.length,
      };
    })
    .filter((group) => showDone || group.members.length === 0 || group.open.length > 0)
    .sort((a, b) => byDueDate(a.epic, b.epic));
  const loose = tasks
    .filter((task) => (task.epicId === null || !epicIds.has(task.epicId)) && visible(task))
    .sort(byDueDate);
  const done = tasks.filter((task) => task.status === 'done').length;
  return { groups, loose, open: tasks.length - done, done };
}

/** The first row of the list: the first epic, else the first task without epic. */
export function firstSelection(list: Listed): Selection | null {
  const group = list.groups[0];
  if (group !== undefined) return { kind: 'epic', id: group.epic.id };
  const task = list.loose[0];
  return task === undefined ? null : { kind: 'task', id: task.id };
}

/**
 * [SPEC-UI-11] What « open » on a task of the palette does in the project that holds it: the selection on that task,
 * and the filter on « Toutes » when the task is finished and the default list would hide it. Null: another project's.
 */
export function focusTask(
  tasks: readonly Pick<Task, 'id' | 'status'>[],
  taskId: string,
): { selection: Selection; showDone: boolean } | null {
  const task = tasks.find((candidate) => candidate.id === taskId);
  if (task === undefined) return null;
  return { selection: { kind: 'task', id: task.id }, showDone: task.status === 'done' };
}

/** [SPEC-UI-11] « Open » on a task of the global backlog in the palette: the selection on that task, null when it is not listed. */
export function focusGlobalTask(tasks: readonly Pick<GlobalTask, 'id'>[], taskId: string): Selection | null {
  return tasks.some((task) => task.id === taskId) ? { kind: 'task', id: taskId } : null;
}

function isListed(list: Listed, selection: Selection): boolean {
  if (selection.kind === 'epic') return list.groups.some((group) => group.epic.id === selection.id);
  return (
    list.loose.some((task) => task.id === selection.id) ||
    list.groups.some((group) => group.shown.some((task) => task.id === selection.id))
  );
}

/** The selection while its row is still in the list, else the first row: the inspector is never left on a gone item. */
export function pickSelection(list: Listed, selection: Selection | null): Selection | null {
  return selection !== null && isListed(list, selection) ? selection : firstSelection(list);
}

export interface GlobalGroup {
  epic: GlobalEpic;
  /** Its tasks, by due date. */
  shown: GlobalTask[];
}

export interface GlobalList {
  groups: GlobalGroup[];
  /** The tasks that belong to no epic of the global backlog, by due date. */
  loose: GlobalTask[];
  /** Every task waiting for a dispatch. */
  total: number;
}

/**
 * The list of the global backlog: its epics as groups, then the tasks without epic, each by due date. Nothing is
 * finished or hidden here: an item leaves the list when it is dispatched or deleted.
 */
export function globalBacklogList(tasks: readonly GlobalTask[], epics: readonly GlobalEpic[]): GlobalList {
  const epicIds = new Set(epics.map((epic) => epic.id));
  return {
    groups: [...epics]
      .sort(byDueDate)
      .map((epic) => ({ epic, shown: tasks.filter((task) => task.epicId === epic.id).sort(byDueDate) })),
    loose: tasks.filter((task) => task.epicId === null || !epicIds.has(task.epicId)).sort(byDueDate),
    total: tasks.length,
  };
}
