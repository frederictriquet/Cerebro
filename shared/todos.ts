import { array, boolean, nullable, number, object, optional, parser, string } from './parse.ts';

/** Personal checklist for the displayed machine, independent of project backlogs. */
export interface TodoItem {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
  updatedAt: number;
  /** [SPEC-AG-6] Where the item sits in the agenda grid: its start; null while it is not placed, missing on a machine older than lot 6. */
  plannedAt?: number | null;
  /** Its length in minutes: set whenever `plannedAt` is. */
  plannedMinutes?: number | null;
}

export const TODO_TEXT_MAX = 500;
export const PLANNED_MINUTES_MAX = 24 * 60;
/** The length an item gets when it is placed without one. */
export const DEFAULT_PLANNED_MINUTES = 30;

/**
 * The placement a client asks for ([SPEC-AG-7]): a start, in milliseconds, or null to take the item off the grid, and a
 * length in minutes. Only the keys that were given come back.
 */
export function todoPlan(
  body: Record<string, unknown>,
): { plannedAt?: number | null; plannedMinutes?: number | null } | { error: string } {
  const plan: { plannedAt?: number | null; plannedMinutes?: number | null } = {};
  if (body.plannedAt !== undefined) {
    const at = body.plannedAt;
    if (at !== null && (typeof at !== 'number' || !Number.isInteger(at) || at < 0))
      return { error: 'plannedAt : un instant en millisecondes ou null attendu' };
    plan.plannedAt = at;
  }
  if (body.plannedMinutes !== undefined) {
    const minutes = body.plannedMinutes;
    if (
      minutes !== null &&
      (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > PLANNED_MINUTES_MAX)
    )
      return { error: `plannedMinutes : un nombre entier de minutes entre 1 et ${PLANNED_MINUTES_MAX}, ou null` };
    plan.plannedMinutes = minutes;
  }
  if (plan.plannedAt === null && typeof plan.plannedMinutes === 'number')
    return { error: 'plannedMinutes : une durée ne va pas sans heure de début' };
  return plan;
}

export function todoText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length > 0 && text.length <= TODO_TEXT_MAX ? text : null;
}

export const todoSchema = object<TodoItem>({
  id: string,
  text: string,
  done: boolean,
  createdAt: number,
  updatedAt: number,
  plannedAt: optional(nullable(number)),
  plannedMinutes: optional(nullable(number)),
});
export const parseTodoItem = parser(todoSchema);
export const parseTodoList = parser(array(todoSchema));
