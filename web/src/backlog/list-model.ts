import type { GlobalEpic, GlobalTask } from '../../../shared/backlog.ts';
import type { Epic, Task } from '../../../shared/types.ts';
import { byDueDate } from './due.ts';
import { dependencyOrder, taskCode, taskTitle } from './tasks.ts';

// [SPEC-UI-6] What the list of the Tâches space shows: the epics as groups, then the tasks without epic, and which
// of them the inspector is on. [SPEC-DP-3] The filters on status and epic and the grouping act here, on pure data.

export type Selection = { kind: 'task'; id: string } | { kind: 'epic'; id: string };

export type TaskStatus = Task['status'];

/** « Epic » filter: every epic and the tasks of none. */
export const ALL_EPICS = '*';
/** « Epic » filter: the tasks that belong to no epic. Any other value is the id of the one epic listed. */
export const NO_EPIC = '-';

/** « Grouper » : under the header of their epic, under their status, or in one flat list. */
export type Grouping = 'epic' | 'status' | 'none';

/** The statuses of a task, in the order the list shows them. */
export const TASK_STATUSES: readonly TaskStatus[] = ['todo', 'started', 'done'];

/** The verdicts of the analysis the « Triage » buttons filter on ([SPEC-PL-1]). */
export type TriageKey = 'autonomous' | 'human' | 'prerequisite';
export const TRIAGE_KEYS: readonly TriageKey[] = ['autonomous', 'human', 'prerequisite'];

/** What the filters and the grouping of the list ask for. */
export interface ListView {
  /** The statuses listed. */
  statuses: ReadonlySet<TaskStatus>;
  /** `ALL_EPICS`, `NO_EPIC` or the id of an epic; an id that is not an epic of the project lists every task. */
  epic: string;
  grouping: Grouping;
  /** The verdicts listed: a task with another verdict (or none, or not open) is not left out by this filter. */
  triage: ReadonlySet<TriageKey>;
  /** The text a task must hold, in its title or its code, whatever the case; empty lists every task. */
  query: string;
}

/** The list a project opens on: the work to do and under way, by epic. Finished tasks are one button away. */
export const OPEN_VIEW: ListView = {
  statuses: new Set<TaskStatus>(['todo', 'started']),
  epic: ALL_EPICS,
  grouping: 'epic',
  triage: new Set<TriageKey>(TRIAGE_KEYS),
  query: '',
};

/** The verdict of an open task that the « Triage » buttons count; null for a finished task, a command or a task without verdict. */
export function triageKey(task: Task): TriageKey | null {
  if (task.status === 'done' || task.execution?.type === 'command') return null;
  const verdict = task.triage?.verdict;
  return verdict === 'autonomous' || verdict === 'human' || verdict === 'prerequisite' ? verdict : null;
}

/** `view` with the verdict `key` listed or not. */
export function toggleTriage(view: ListView, key: TriageKey): ListView {
  const triage = new Set(view.triage);
  if (!triage.delete(key)) triage.add(key);
  return { ...view, triage };
}

/** Whether `task` holds `query` in its title or its code: the « Filtrer… » field. */
export function matchesQuery(task: Task, query: string): boolean {
  const wanted = query.trim().toLowerCase();
  return wanted === '' || taskTitle(task.text).toLowerCase().includes(wanted) || taskCode(task).startsWith(wanted);
}

/** The « Epic » filter in force: an id that is not an epic of the project lists every task. */
export function epicFilter(view: Pick<ListView, 'epic'>, epics: readonly { id: string }[]): string {
  return view.epic === NO_EPIC || epics.some((epic) => epic.id === view.epic) ? view.epic : ALL_EPICS;
}

/** `view` with `status` listed or not. */
export function toggleStatus(view: ListView, status: TaskStatus): ListView {
  const statuses = new Set(view.statuses);
  if (!statuses.delete(status)) statuses.add(status);
  return { ...view, statuses };
}

/** What the selection needs of a list, whether it is the one of a project or the global one. */
interface Listed {
  groups: readonly { epic: { id: string }; shown: readonly { id: string }[] }[];
  loose: readonly { id: string }[];
  sections?: readonly { tasks: readonly { id: string }[] }[];
}

export interface EpicGroup {
  epic: Epic;
  /** Every task of the epic, finished ones included. */
  members: Task[];
  /** The tasks still to do, in the order the server runs them. */
  open: Task[];
  /** The tasks listed under the header with the current filters, in the order the server runs them. */
  shown: Task[];
  /** How many members are finished. */
  done: number;
}

/** « Grouper » by status: the tasks of one status, by due date. */
export interface StatusSection {
  status: TaskStatus;
  tasks: Task[];
}

export interface BacklogList {
  /** Grouped by epic: the epics with their tasks. Empty under any other grouping. */
  groups: EpicGroup[];
  /** Grouped by epic: the tasks that belong to no epic of the project. Flat list: every task. Both by due date. */
  loose: Task[];
  /** Grouped by status: one section per status that has tasks. Empty under any other grouping. */
  sections: StatusSection[];
  /** Open and finished tasks of the whole project, whatever the filters. */
  open: number;
  done: number;
  /** Tasks of the whole project per status, whatever the filters: the counts of the « Statut » buttons. */
  byStatus: Record<TaskStatus, number>;
  /** Open tasks of the whole project per verdict, whatever the filters: the counts of the « Triage » buttons. */
  byTriage: Record<TriageKey, number>;
}

/**
 * The list for a view. An epic whose tasks are all hidden by the status filter goes with them, which hides an epic that
 * is finished while the finished tasks are hidden; an epic without a task stays, so that tasks can be put into it.
 */
export function backlogList(tasks: readonly Task[], epics: readonly Epic[], view: ListView = OPEN_VIEW): BacklogList {
  const epicIds = new Set(epics.map((epic) => epic.id));
  const known = (task: Task): boolean => task.epicId !== null && epicIds.has(task.epicId);
  const chosen = epicFilter(view, epics);
  // The verdict and text filters act on the tasks, whatever their epic or status; a task without verdict is never
  // left out by the verdict buttons.
  const kept = (task: Task): boolean => {
    const key = triageKey(task);
    return (key === null || view.triage.has(key)) && matchesQuery(task, view.query);
  };
  const wanted = (task: Task): boolean =>
    view.statuses.has(task.status) &&
    kept(task) &&
    (chosen === ALL_EPICS || (chosen === NO_EPIC ? !known(task) : task.epicId === chosen));
  const byStatus: Record<TaskStatus, number> = { todo: 0, started: 0, done: 0 };
  const byTriage: Record<TriageKey, number> = { autonomous: 0, human: 0, prerequisite: 0 };
  for (const task of tasks) {
    byStatus[task.status] += 1;
    const key = triageKey(task);
    if (key !== null) byTriage[key] += 1;
  }
  const counts = { open: byStatus.todo + byStatus.started, done: byStatus.done, byStatus, byTriage };
  if (view.grouping === 'status') {
    const sections = TASK_STATUSES.map((status) => ({
      status,
      tasks: tasks.filter((task) => task.status === status && wanted(task)).sort(byDueDate),
    })).filter((section) => section.tasks.length > 0);
    return { groups: [], loose: [], sections, ...counts };
  }
  if (view.grouping === 'none') {
    return { groups: [], loose: tasks.filter(wanted).sort(byDueDate), sections: [], ...counts };
  }
  const groups = epics
    .filter((epic) => chosen === ALL_EPICS || chosen === epic.id)
    .map((epic): EpicGroup => {
      const members = tasks.filter((task) => task.epicId === epic.id);
      const ordered = dependencyOrder(members);
      const open = ordered.filter((task) => task.status !== 'done');
      return {
        epic,
        members,
        open,
        shown: ordered.filter((task) => view.statuses.has(task.status) && kept(task)),
        done: members.length - open.length,
      };
    })
    .filter((group) => group.shown.length > 0 || group.members.length === 0)
    .sort((a, b) => byDueDate(a.epic, b.epic));
  const loose = tasks.filter((task) => !known(task) && wanted(task)).sort(byDueDate);
  return { groups, loose, sections: [], ...counts };
}

/** The epics a list shows a header or a task of: the ones whose last run its « Exécution » column reads. */
export function listedEpicIds(list: BacklogList, epics: readonly { id: string }[]): string[] {
  const known = new Set(epics.map((epic) => epic.id));
  const ids = new Set(list.groups.map((group) => group.epic.id));
  for (const task of [...list.loose, ...list.sections.flatMap((section) => section.tasks)]) {
    if (task.epicId !== null && known.has(task.epicId)) ids.add(task.epicId);
  }
  return [...ids];
}

/**
 * [SPEC-UI-11] The view in which `task` is listed: its status is added to the statuses shown, its verdict to the verdicts
 * listed, the « Epic » filter goes back to every epic when it left the task out and the « Filtrer… » text is cleared when
 * the task does not hold it. The other choices of the user stay.
 */
export function revealTask(view: ListView, task: Task, epics: readonly Epic[]): ListView {
  const known = task.epicId !== null && epics.some((epic) => epic.id === task.epicId);
  const hidden = view.epic !== ALL_EPICS && (view.epic === NO_EPIC ? known : task.epicId !== view.epic);
  const statuses = view.statuses.has(task.status) ? view.statuses : new Set([...view.statuses, task.status]);
  const key = triageKey(task);
  const triage = key === null || view.triage.has(key) ? view.triage : new Set([...view.triage, key]);
  const query = matchesQuery(task, view.query) ? view.query : '';
  if (statuses === view.statuses && triage === view.triage && query === view.query && !hidden) return view;
  return { ...view, statuses, triage, query, epic: hidden ? ALL_EPICS : view.epic };
}

/** The first row of the list: the first epic, else the first task. */
export function firstSelection(list: Listed): Selection | null {
  const group = list.groups[0];
  if (group !== undefined) return { kind: 'epic', id: group.epic.id };
  const task = list.loose[0] ?? list.sections?.[0]?.tasks[0];
  return task === undefined ? null : { kind: 'task', id: task.id };
}

/**
 * [SPEC-UI-11] What « open » on a task of the palette does in the project that holds it: the selection on that task,
 * and the task itself, for the filters that would hide it (`revealTask`). Null: another project's.
 */
export function focusTask(tasks: readonly Task[], taskId: string): { selection: Selection; task: Task } | null {
  const task = tasks.find((candidate) => candidate.id === taskId);
  if (task === undefined) return null;
  return { selection: { kind: 'task', id: task.id }, task };
}

/** [SPEC-UI-11] « Open » on a task of the global backlog in the palette: the selection on that task, null when it is not listed. */
export function focusGlobalTask(tasks: readonly Pick<GlobalTask, 'id'>[], taskId: string): Selection | null {
  return tasks.some((task) => task.id === taskId) ? { kind: 'task', id: taskId } : null;
}

function isListed(list: Listed, selection: Selection): boolean {
  if (selection.kind === 'epic') return list.groups.some((group) => group.epic.id === selection.id);
  return (
    list.loose.some((task) => task.id === selection.id) ||
    list.groups.some((group) => group.shown.some((task) => task.id === selection.id)) ||
    (list.sections ?? []).some((section) => section.tasks.some((task) => task.id === selection.id))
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
