// [SPEC-AG-1] The span of the published calendar that a read keeps. The server expands the feed over it and the
// interface reasons about it, so both take it from here. Days are local days of the process that calls (the machine's
// zone on the server): every bound is built from calendar fields, never from a multiple of 24 hours, so that a week
// with a clock change still starts and ends at midnight.

export interface CalendarWindow {
  /** Start of the window (epoch ms, included). */
  from: number;
  /** End of the window (epoch ms, excluded): midnight after its last day. */
  to: number;
}

/** Monday 00:00 of the week holding `at` (weeks start on Monday). */
export function startOfWeek(at: number): number {
  const day = new Date(at);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - ((day.getDay() + 6) % 7)).getTime();
}

/**
 * From the earlier of the Monday of the current week and the 1st of the month, to the later of the end of the next week
 * and the end of the month. On a Thursday the week view still shows Monday to Wednesday, and the next week is whole.
 */
export function calendarWindow(now: number): CalendarWindow {
  const today = new Date(now);
  const monday = new Date(startOfWeek(now));
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
  const nextWeekEnd = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 14).getTime();
  const monthEnd = new Date(today.getFullYear(), today.getMonth() + 1, 1).getTime();
  return { from: Math.min(monday.getTime(), monthStart), to: Math.max(nextWeekEnd, monthEnd) };
}
