import { MAX_REMINDER_MINUTES } from '../../../shared/agenda-reminders.ts';
import { MAX_SESSION_CAP, type PlanningSettings } from '../../../shared/scheduler.ts';

// [SPEC-PL-11] What the Planification and Planificateur cards read from the fields and write back: whole numbers, a
// percentage, a window of the day. The server checks again; these say what is wrong before anything is sent.

/** A whole number from 0 to `max`, typed as digits only; null for anything else. */
export function parseWhole(text: string, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value <= max ? value : null;
}

/** A percentage from 0 to 100 (« 90 », « 87,5 »); null for anything else. */
/** [SPEC-AG-4] Minutes before a meeting at which it is announced: a whole number from 1 to `MAX_REMINDER_MINUTES`. */
export function parseReminderMinutes(text: string): number | null {
  const value = parseWhole(text, MAX_REMINDER_MINUTES);
  return value !== null && value >= 1 ? value : null;
}

export const REMINDER_MESSAGE = `Un nombre entier de minutes, de 1 à ${MAX_REMINDER_MINUTES}`;

export function parsePercentText(text: string): number | null {
  const trimmed = text.trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d+)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value <= 100 ? value : null;
}

export const formatPercent = (value: number): string => String(value).replace('.', ',');

/** « HH:MM », 00:00 to 23:59. */
export const isClock = (text: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(text);

/** The window offered when the owner leaves « toute la journée »: a working day. */
export const DEFAULT_WINDOW: NonNullable<PlanningSettings['window']> = { start: '09:00', end: '18:00' };

/** Said under the window: what its two hours mean, including the one that crosses midnight. */
export function windowHint(window: PlanningSettings['window']): string {
  if (window === null) return 'Les tâches peuvent partir à toute heure.';
  const crosses = window.start > window.end;
  return `Rien ne part tout seul hors de ${window.start} – ${window.end}${crosses ? ' (la fenêtre passe minuit)' : ''} ; « Lancer » part à toute heure.`;
}

export const WHOLE_NUMBER_MESSAGE = (max: number): string => `Un nombre entier de 0 à ${max}`;
export const SESSION_CAP_MESSAGE = WHOLE_NUMBER_MESSAGE(MAX_SESSION_CAP);
