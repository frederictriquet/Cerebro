// [SPEC-AG-7] What `GET /api/agenda?from=&to=` answers: the meetings, the scheduled items, their runs and the to-do items
// that are placed in a period. The server builds it (server/agenda.ts); the interface reads it with `parseAgenda`.
import type { CalendarEvent } from './machine.ts';
import { calendarEventSchema } from './machine.ts';
import { array, boolean, nullable, number, object, parser, schema, string, type Parser } from './parse.ts';
import { parseLabelledItem, scheduledRunShape, type LabelledItem, type ScheduledRun } from './scheduled.ts';
import { todoSchema, type TodoItem } from './todos.ts';

/** The longest period one call answers, in days: two months of a grid. */
export const AGENDA_MAX_DAYS = 62;
/** The longest span in milliseconds: 62 local days always fit, whatever clock changes they hold. */
export const AGENDA_MAX_SPAN_MS = AGENDA_MAX_DAYS * 86_400_000 + 2 * 3_600_000;
/** A recurrence gives at most that many occurrences of one item in a period (a cron line every minute would give 90 000). */
export const OCCURRENCES_PER_ITEM = 500;

export interface AgendaCalendar {
  /** An address of a published calendar is set on this machine. */
  enabled: boolean;
  /** The last read failed: the meetings are those of the last one that succeeded. */
  error: string | null;
  fetchedAt: number | null;
  /** The meetings are known from `windowFrom` to `windowTo` (excluded); null before the first read. */
  windowFrom: number | null;
  windowTo: number | null;
}

/**
 * One time a scheduled item runs, or ran. `stored` is false for a time the recurrence gives and no row records yet: its
 * `id` is `<item id>@<time>` and it is always `pending`. The first change of such an occurrence writes the row.
 */
export type AgendaOccurrence = ScheduledRun & { stored: boolean };

export interface AgendaView {
  from: number;
  to: number;
  calendar: AgendaCalendar;
  /** The meetings that overlap the period, the ended ones too, by start then end. */
  meetings: CalendarEvent[];
  /** Every item of the machine, so that an occurrence can be named; those that never come due are included. */
  items: LabelledItem[];
  /** By time; a run that was moved is where it was moved to. */
  occurrences: AgendaOccurrence[];
  /** Ids of the items whose occurrences were cut at `OCCURRENCES_PER_ITEM`. */
  truncated: string[];
  /** The to-do items that are placed in the period. */
  todos: TodoItem[];
}

/** The id of an occurrence that has no row: its item and the time the recurrence gave. */
export function virtualOccurrenceId(itemId: string, originalDueAt: number): string {
  return `${itemId}@${originalDueAt}`;
}

/** The item and the time of a virtual occurrence id, or null when the id is not of that form. */
export function parseVirtualOccurrenceId(id: string): { itemId: string; originalDueAt: number } | null {
  const match = /^([\w-]+)@(\d{1,16})$/.exec(id);
  if (match === null) return null;
  return { itemId: match[1]!, originalDueAt: Number(match[2]) };
}

const occurrenceSchema = object<AgendaOccurrence>({ ...scheduledRunShape, stored: boolean });

const itemSchema = schema<LabelledItem>(parseLabelledItem);

export const parseAgenda: Parser<AgendaView> = parser(
  object<AgendaView>({
    from: number,
    to: number,
    calendar: object<AgendaCalendar>({
      enabled: boolean,
      error: nullable(string),
      fetchedAt: nullable(number),
      windowFrom: nullable(number),
      windowTo: nullable(number),
    }),
    meetings: array(calendarEventSchema),
    items: array(itemSchema),
    occurrences: array(occurrenceSchema),
    truncated: array(string),
    todos: array(todoSchema),
  }),
);
