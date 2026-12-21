import { startOfDay } from '../home/model.ts';

// [SPEC-AG-6] The period that the Agenda screen shows: a day, the week from Monday to Sunday (the list shows the same
// week), or the month in whole weeks, in local days. Every bound is a local midnight built from the calendar, never from
// multiples of 24 hours: a day is 23 or 25 hours long when the clock changes.

export type AgendaMode = 'day' | 'week' | 'month' | 'list';

export interface Period {
  mode: AgendaMode;
  /** The local midnight of the day the screen is on: the month of a month period is its month. */
  anchor: number;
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

/** The first day of the month of `at`, at local midnight. */
export function startOfMonth(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), 1).getTime();
}

/** The local midnight `count` months after the day of `at`: the same day of the month, or the last one of a shorter month. */
export function addMonths(at: number, count: number): number {
  const date = new Date(at);
  const month = new Date(date.getFullYear(), date.getMonth() + count, 1);
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  return new Date(month.getFullYear(), month.getMonth(), Math.min(date.getDate(), last)).getTime();
}

/** Both days are in the same month of the same year. */
export function sameMonth(a: number, b: number): boolean {
  return startOfMonth(a) === startOfMonth(b);
}

/** The number of the week of `at` (ISO 8601: the week of the first Thursday of the year is the first). */
export function isoWeek(at: number): number {
  const thursday = addDays(startOfWeek(at), 3);
  const newYear = new Date(new Date(thursday).getFullYear(), 0, 1).getTime();
  return Math.floor(Math.round((thursday - newYear) / DAY_MS) / 7) + 1;
}

/** The first day and the day after the last of the period of `mode` that holds the local midnight `day`. */
function bounds(mode: AgendaMode, day: number): { from: number; to: number } {
  if (mode === 'day') return { from: day, to: addDays(day, 1) };
  if (mode === 'month') {
    const last = addDays(addMonths(startOfMonth(day), 1), -1);
    return { from: startOfWeek(startOfMonth(day)), to: addDays(startOfWeek(last), 7) };
  }
  const from = startOfWeek(day);
  return { from, to: addDays(from, 7) };
}

/** The period of `mode` that holds the day of `anchor`. */
export function periodOf(mode: AgendaMode, anchor: number): Period {
  const day = startOfDay(anchor);
  const { from, to } = bounds(mode, day);
  const days: number[] = [];
  for (let at = from; at < to; at = addDays(at, 1)) days.push(at);
  return { mode, anchor: day, from, to, days };
}

/** The anchor one period before (-1) or after (1) the one of `anchor`: a local midnight, whatever the time of `anchor`. */
export function shiftAnchor(mode: AgendaMode, anchor: number, direction: -1 | 1): number {
  if (mode === 'month') return addMonths(anchor, direction);
  return addDays(anchor, (mode === 'day' ? 1 : 7) * direction);
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const monthName = (day: number): string => new Date(day).toLocaleDateString('fr-FR', { month: 'long' });
const dayNumber = (day: number): string => (new Date(day).getDate() === 1 ? '1er' : String(new Date(day).getDate()));

/** « Lun. », « Sam. »: the short weekday that heads a column. */
export function weekdayShort(day: number): string {
  return capitalize(new Date(day).toLocaleDateString('fr-FR', { weekday: 'short' }));
}

/** « 14 – 20 décembre 2026 », « 28 décembre 2026 – 3 janvier 2027 », « lundi 21 décembre 2026 », « décembre 2026 ». */
export function periodTitle(period: Period): string {
  const first = period.from;
  if (period.mode === 'day') {
    const weekday = new Date(first).toLocaleDateString('fr-FR', { weekday: 'long' });
    return `${weekday} ${dayNumber(first)} ${monthName(first)} ${new Date(first).getFullYear()}`;
  }
  if (period.mode === 'month') return `${monthName(period.anchor)} ${new Date(period.anchor).getFullYear()}`;
  const last = period.days[period.days.length - 1]!;
  const [yearA, yearB] = [new Date(first).getFullYear(), new Date(last).getFullYear()];
  if (yearA !== yearB)
    return `${dayNumber(first)} ${monthName(first)} ${yearA} – ${dayNumber(last)} ${monthName(last)} ${yearB}`;
  if (monthName(first) !== monthName(last))
    return `${dayNumber(first)} ${monthName(first)} – ${dayNumber(last)} ${monthName(last)} ${yearB}`;
  return `${dayNumber(first)} – ${dayNumber(last)} ${monthName(last)} ${yearB}`;
}

/** « semaine 51 »: the week of the period (of its first day for a week); null for a month, which holds several. */
export function periodWeek(period: Period): string | null {
  return period.mode === 'month' ? null : `semaine ${isoWeek(period.from)}`;
}

/** « décembre 2026 »: the month that holds `at`, for the head of the mini-calendar. */
export function monthTitle(at: number): string {
  return `${capitalize(monthName(at))} ${new Date(at).getFullYear()}`;
}
