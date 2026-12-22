import type { DragEvent } from 'react';
import { MOVABLE_STATUSES, type LabelledItem } from '../../../shared/scheduled.ts';
import type { Task } from '../../../shared/types.ts';
import { triageCell } from '../backlog/triage-cell.ts';
import { DAY_FROM_HOUR, DAY_TO_HOUR, type GridItem } from './grid-model.ts';
import { shortWhen } from './side-model.ts';

// [SPEC-AG-6] Drag and drop on the grid: what is dragged, where a drop puts it, what a drop is refused for, and which
// tasks of the backlog are offered in « Planifiables ». The browser only gives the position of the pointer; this turns
// it into a time of the day.

/** What is carried from a row of the left column, or a block of the grid, to a day of the grid. */
export type DragPayload = { kind: 'task'; id: string } | { kind: 'todo'; id: string } | { kind: 'run'; id: string };

/** The type under which a drag carries its payload: the browser needs some data to start a drag. */
export const DRAG_TYPE = 'application/x-cerebro-agenda';

/**
 * What the sources and the targets of a drag share: what is carried now (a drag does not show its data to the target
 * before the drop), and what each end of a drag does.
 */
export interface DragHandlers {
  active: DragPayload | null;
  start: (payload: DragPayload) => void;
  end: () => void;
  drop: (payload: DragPayload, at: number) => void;
  /** A drop that cannot be made: the screen writes why. */
  refuse: (message: string) => void;
}

/** What makes an element the source of a drag of `payload`: nothing when it carries nothing or the screen takes no drag. */
export function dragAttributes(payload: DragPayload | null, drag: DragHandlers | undefined) {
  if (drag === undefined || payload === null) return {};
  return {
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(payload));
      event.dataTransfer.effectAllowed = 'move';
      drag.start(payload);
    },
    onDragEnd: drag.end,
  };
}

/** The quarter of an hour a drop snaps to. */
export const DROP_STEP_MINUTES = 15;

/**
 * The time of a position in the hours of a day: `fraction` is 0 at the top of the hours of the grid and 1 at the bottom,
 * the time is snapped to the nearest quarter of an hour and kept inside the hours, the last quarter included.
 */
export function dropTime(day: number, fraction: number): number {
  const span = (DAY_TO_HOUR - DAY_FROM_HOUR) * 60;
  // Above the column the time is the first quarter, below it the last one (the last quarter caps what is far below).
  const inside = Math.max(0, Number.isFinite(fraction) ? fraction : 0);
  const snapped = Math.min(
    Math.round((inside * span) / DROP_STEP_MINUTES) * DROP_STEP_MINUTES,
    span - DROP_STEP_MINUTES,
  );
  const minutes = DAY_FROM_HOUR * 60 + snapped;
  const date = new Date(day);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    Math.floor(minutes / 60),
    minutes % 60,
  ).getTime();
}

/** Percent of the hours of the grid at which `at` falls inside the day of `day`: where the line of a drop is drawn. */
export function dropTop(day: number, at: number): number {
  const date = new Date(day);
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), DAY_FROM_HOUR).getTime();
  const end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), DAY_TO_HOUR).getTime();
  return Math.min(100, Math.max(0, ((at - start) / (end - start)) * 100));
}

/** Why a drop of `payload` at `at` is refused, or null. The machine plans what is still to come; a to-do item may go anywhere. */
export function dropProblem(payload: DragPayload, at: number, now: number): string | null {
  if (payload.kind !== 'todo' && at <= now)
    return 'Cette heure est passée : une exécution se pose à une heure à venir.';
  return null;
}

/**
 * What a block of the grid carries when it is dragged: an occurrence that has not started and that has an hour of its
 * own (a « Lancer maintenant » has none), or a to-do item that is not done. A meeting and a session cannot be moved.
 */
export function dragPayloadOf(item: Pick<GridItem, 'source'>): DragPayload | null {
  const { source } = item;
  if (source.kind === 'run')
    return MOVABLE_STATUSES.includes(source.occurrence.status) && source.occurrence.originalDueAt !== null
      ? { kind: 'run', id: source.occurrence.id }
      : null;
  if (source.kind === 'todo') return source.todo.done ? null : { kind: 'todo', id: source.todo.id };
  return null;
}

/** What the screen says of the last drop: a refusal or a failure (`error`), or what was written. */
export interface DropReport {
  error: boolean;
  text: string;
}

/**
 * What the screen says once a drop is written. `validated`: the hour validated the task ([SPEC-PL-4]: an hour posed on
 * a task that an agent will run is its validation; a command takes none).
 */
export function dropNotice(payload: DragPayload, at: number, now: number, validated: boolean): string {
  const when = shortWhen(at, now);
  if (payload.kind === 'run') return `Exécution déplacée : ${when}.`;
  if (payload.kind === 'todo') return `Tâche de la todo-list posée : ${when}.`;
  return validated ? `Tâche planifiée et validée : ${when}.` : `Tâche planifiée : ${when}.`;
}

/** The words the band of the night or of the evening gives to a drop: they list what falls outside the hours. */
export const BAND_REFUSAL = `Les bandes Nuit et Soirée listent ce qui tombe hors de ${DAY_FROM_HOUR} h – ${DAY_TO_HOUR} h : déposer dans la grille.`;

/**
 * A task of the backlog that can be put on the grid: not done, not started, and that the queue starts alone at the hour
 * given: a command, or a task that the analysis found autonomous and that the owner has not taken over ([SPEC-PL-4]).
 * « Planifier… » of the inspector of a task is offered to the same tasks ([SPEC-AG-11]).
 */
export const isPlannableTask = (task: Task): boolean =>
  task.status === 'todo' &&
  task.sessionId === null &&
  (task.execution.type === 'command' || (task.automation === 'auto' && task.triage?.verdict === 'autonomous'));

/** The plannable tasks that are not planned yet: what « Planifiables » offers. */
export function plannableTasks(tasks: readonly Task[], items: readonly Pick<LabelledItem, 'taskId'>[]): Task[] {
  const planned = new Set(items.map((item) => item.taskId));
  return tasks.filter((task) => !planned.has(task.id) && isPlannableTask(task));
}

export interface PlannableRow {
  id: string;
  title: string;
  meta: string;
}

/**
 * A row of « Planifiables »: the first line of the task, then its project and what the analysis says of it, in the
 * words of the Triage column of the backlog (`threshold`: the confidence its project asks for, when known).
 */
export function plannableRow(task: Task, projectName: string | null, threshold: number | null): PlannableRow {
  const title = task.text.trim().split('\n')[0] ?? '';
  const meta = [projectName, triageCell(task, threshold, [])?.text ?? null].filter(
    (part): part is string => part !== null && part !== '',
  );
  return { id: task.id, title: title === '' ? 'Tâche sans texte' : title, meta: meta.join(' · ') };
}
