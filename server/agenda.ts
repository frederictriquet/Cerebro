import { OCCURRENCES_PER_ITEM, virtualOccurrenceId, type AgendaOccurrence, type AgendaView } from '../shared/agenda.ts';
import { taskExcerpt } from '../shared/analysis.ts';
import { occurrencesBetween } from '../shared/recurrence.ts';
import {
  runOverlaps,
  type ItemHistory,
  type LabelledItem,
  type ScheduledItem,
  type ScheduledRun,
} from '../shared/scheduled.ts';
import { DEFAULT_PLANNED_MINUTES, type TodoItem } from '../shared/todos.ts';
import type { CalendarPeriod } from './calendar.ts';
import type { CerebroDatabase } from './db.ts';

// [SPEC-AG-7] The agenda of a period, computed at each read from the items, their stored runs, the meetings and the
// to-do items that are placed in the grid.

/** What the screens call an item: the title of a template, the excerpt of its task, the title of its epic. */
export function itemLabel(db: CerebroDatabase, item: ScheduledItem): string {
  if (item.kind === 'task') {
    const task = item.taskId === null ? null : db.getTask(item.taskId);
    return task === null ? '(tâche supprimée)' : taskExcerpt(task.text);
  }
  if (item.kind === 'epic') {
    const epic = item.epicId === null ? null : db.getEpic(item.epicId);
    return epic === null ? '(epic supprimé)' : epic.title;
  }
  return item.title;
}

/** The project an item works in: its own for a template, that of its task or of its epic otherwise. */
export function itemProject(db: CerebroDatabase, item: ScheduledItem): string | null {
  if (item.projectId !== null) return item.projectId;
  if (item.kind === 'task') return item.taskId === null ? null : (db.getTask(item.taskId)?.projectId ?? null);
  if (item.kind === 'epic') return item.epicId === null ? null : (db.getEpic(item.epicId)?.projectId ?? null);
  return null;
}

/**
 * The times `item` runs in [from, to): those its recurrence gives that are after its last change. An item exists in
 * its present form from `updatedAt` on: what the recurrence would have given before (an item that was just created, or
 * turned back on, or whose hour was changed) never was a run, so it is not listed as one.
 */
export function occurrenceTimes(
  item: ScheduledItem,
  from: number,
  to: number,
  limit: number,
): { times: number[]; truncated: boolean } {
  if (item.problem !== null) return { times: [], truncated: false };
  return occurrencesBetween(item.recurrence, Math.max(from - 1, item.updatedAt), to - 1, limit);
}

/** The recurrence of `item` gives a run at exactly `time`. */
export function givesOccurrence(item: ScheduledItem, time: number): boolean {
  return occurrenceTimes(item, time, time + 1, 1).times.includes(time);
}

export function plannedOverlaps(todo: TodoItem, from: number, to: number): boolean {
  if (todo.plannedAt === null || todo.plannedAt === undefined) return false;
  const minutes = todo.plannedMinutes ?? DEFAULT_PLANNED_MINUTES;
  return todo.plannedAt < to && todo.plannedAt + minutes * 60_000 > from;
}

export interface AgendaSource {
  from: number;
  to: number;
  calendar: CalendarPeriod;
  items: ScheduledItem[];
  /** The stored runs due in the period, those whose occurrence of the recurrence fell in it, and those going on in it. */
  runs: ScheduledRun[];
  /** The clock: a run that goes on ends now. */
  now?: number;
  /** The name an item is shown with: its title, or that of its task or its epic. */
  labelOf: (item: ScheduledItem) => string;
  /** The project an item works in (`itemProject`); without it, the items say nothing about it. */
  projectOf?: (item: ScheduledItem) => string | null;
  /** How the runs of an item that are over went; without it, the items say nothing about their history. */
  historyOf?: (item: ScheduledItem) => ItemHistory;
  todos: TodoItem[];
}

export function buildAgenda(source: AgendaSource): AgendaView {
  const { from, to, calendar, runs } = source;
  const now = source.now ?? Date.now();
  // A time the recurrence gave that has a row is that row, wherever it was moved to.
  const written = new Set<string>();
  for (const run of runs)
    if (run.originalDueAt !== null) written.add(virtualOccurrenceId(run.itemId, run.originalDueAt));

  const occurrences: AgendaOccurrence[] = runs
    .filter((run) => runOverlaps(run, from, to, now))
    .map((run) => ({ ...run, stored: true }));
  const truncated: string[] = [];
  for (const item of source.items) {
    if (!item.enabled) continue;
    const { times, truncated: cut } = occurrenceTimes(item, from, to, OCCURRENCES_PER_ITEM);
    if (cut) truncated.push(item.id);
    for (const time of times) {
      const id = virtualOccurrenceId(item.id, time);
      if (written.has(id)) continue;
      occurrences.push({
        id,
        itemId: item.id,
        dueAt: time,
        originalDueAt: time,
        status: 'pending',
        reason: null,
        sessionId: null,
        taskRunId: null,
        startedAt: null,
        finishedAt: null,
        summary: null,
        stored: false,
      });
    }
  }
  occurrences.sort((a, b) => a.dueAt - b.dueAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const items: LabelledItem[] = source.items.map((item) => ({
    ...item,
    label: source.labelOf(item),
    ...(source.projectOf === undefined ? {} : { ownerProjectId: source.projectOf(item) }),
    ...(source.historyOf === undefined ? {} : { history: source.historyOf(item) }),
  }));
  const todos = source.todos
    .filter((todo) => plannedOverlaps(todo, from, to))
    .sort((a, b) => a.plannedAt! - b.plannedAt! || a.createdAt - b.createdAt);
  return {
    from,
    to,
    calendar: {
      enabled: calendar.enabled,
      error: calendar.error,
      fetchedAt: calendar.fetchedAt,
      windowFrom: calendar.windowFrom,
      windowTo: calendar.windowTo,
    },
    meetings: calendar.events,
    spans: calendar.spans,
    items,
    occurrences,
    truncated,
    todos,
  };
}
