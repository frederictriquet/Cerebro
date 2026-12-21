import { startOfDay } from '../home/model.ts';

// [SPEC-AG-6] The period that the Agenda screen shows: a day, or the week from Monday to Sunday, in local days. Every
// bound is a local midnight built from the calendar, never from multiples of 24 hours: a day is 23 or 25 hours long when
// the clock changes.

export type AgendaMode = 'day' | 'week';

export interface Period {
  mode: AgendaMode;
  /** The local midnight that opens the period. */
  from: number;
  /** The local midnight that ends it, excluded. */
  to: number;
  /** The local midnight of each day of the period. */
  days: number[];
}

const DAY_MS = 86_400_000;

/** The local midnight `count` calendar days after the local midnight `day`. */
export function addDays(day: number, count: number): number {
  const date = new Date(day);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count).getTime();
}

/** The Monday of the week of `at`, at local midnight. */
export function startOfWeek(at: number): number {
  const date = new Date(at);
  const sinceMonday = (date.getDay() + 6) % 7;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - sinceMonday).getTime();
}

/** The number of the week of `at` (ISO 8601: the week of the first Thursday of the year is the first). */
export function isoWeek(at: number): number {
  const thursday = addDays(startOfWeek(at), 3);
  const newYear = new Date(new Date(thursday).getFullYear(), 0, 1).getTime();
  return Math.floor(Math.round((thursday - newYear) / DAY_MS) / 7) + 1;
}

/** The period of `mode` that holds the day of `anchor`. */
export function periodOf(mode: AgendaMode, anchor: number): Period {
  const from = mode === 'day' ? startOfDay(anchor) : startOfWeek(anchor);
  const count = mode === 'day' ? 1 : 7;
  return {
    mode,
    from,
    to: addDays(from, count),
    days: Array.from({ length: count }, (_, index) => addDays(from, index)),
  };
}

/** The anchor one period before (-1) or after (1) the one of `anchor`: a local midnight, whatever the time of `anchor`. */
export function shiftAnchor(mode: AgendaMode, anchor: number, direction: -1 | 1): number {
  return addDays(anchor, (mode === 'day' ? 1 : 7) * direction);
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const monthName = (day: number): string => new Date(day).toLocaleDateString('fr-FR', { month: 'long' });
const dayNumber = (day: number): string => (new Date(day).getDate() === 1 ? '1er' : String(new Date(day).getDate()));

/** « Lun. », « Sam. »: the short weekday that heads a column. */
export function weekdayShort(day: number): string {
  return capitalize(new Date(day).toLocaleDateString('fr-FR', { weekday: 'short' }));
}

/** « 14 – 20 décembre 2026 », « 28 décembre 2026 – 3 janvier 2027 », « lundi 21 décembre 2026 ». */
export function periodTitle(period: Period): string {
  const first = period.from;
  if (period.mode === 'day') {
    const weekday = new Date(first).toLocaleDateString('fr-FR', { weekday: 'long' });
    return `${weekday} ${dayNumber(first)} ${monthName(first)} ${new Date(first).getFullYear()}`;
  }
  const last = period.days[period.days.length - 1]!;
  const [yearA, yearB] = [new Date(first).getFullYear(), new Date(last).getFullYear()];
  if (yearA !== yearB)
    return `${dayNumber(first)} ${monthName(first)} ${yearA} – ${dayNumber(last)} ${monthName(last)} ${yearB}`;
  if (monthName(first) !== monthName(last))
    return `${dayNumber(first)} ${monthName(first)} – ${dayNumber(last)} ${monthName(last)} ${yearB}`;
  return `${dayNumber(first)} – ${dayNumber(last)} ${monthName(last)} ${yearB}`;
}

/** « semaine 51 »: the week of the period (of its first day for a week). */
export function periodWeek(period: Period): string {
  return `semaine ${isoWeek(period.from)}`;
}
