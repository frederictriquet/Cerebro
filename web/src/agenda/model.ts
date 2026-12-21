import type { CalendarEvent } from '../../../shared/machine.ts';
import { ALERT_BEFORE_MS, alertKey, clock } from '../calendar.ts';
import { formatDuration } from '../format.ts';
import { agendaPlan, eventPhase, startOfDay } from '../home/model.ts';

// [SPEC-UI-7] [SPEC-AG-6] What the Agenda space shows before the planner of the lot 6: the meetings that the machine
// reads from its calendar, over the next 48 hours (`PLAN_AHEAD_MS`; the machine reads further), in read-only.

const DAY_MS = 86_400_000;

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export interface MeetingDay {
  /** Stable across readings: `today`, or the label of the day. */
  key: string;
  /** « Aujourd’hui », « Demain », « Jeudi 24 décembre ». */
  label: string;
  events: CalendarEvent[];
}

/**
 * The meetings not ended yet, day by day: today first, even without a meeting, then each following day that has one.
 * A meeting in progress belongs to today.
 */
export function meetingDays(events: readonly CalendarEvent[], now: number): MeetingDay[] {
  const plan = agendaPlan(events, now);
  return [
    { key: 'today', label: 'Aujourd’hui', events: plan.today },
    ...plan.following.map((day) => ({ key: day.label, label: capitalize(day.label), events: day.events })),
  ];
}

/** The meeting that the inspector shows: the one picked if it is still listed, else the first one. */
export function pickMeeting(days: readonly MeetingDay[], key: string | null): CalendarEvent | null {
  const events = days.flatMap((day) => day.events);
  return events.find((event) => alertKey(event) === key) ?? events[0] ?? null;
}

/** Whether the meeting `key` is listed: « open » on a meeting of the palette waits for the reading that lists it. */
export function hasMeeting(days: readonly MeetingDay[], key: string): boolean {
  return days.some((day) => day.events.some((event) => alertKey(event) === key));
}

/** « Aujourd’hui », « Demain », « Hier » or the long date of the day of `at`, seen from `now`. */
export function dayName(at: number, now: number): string {
  // Rounded: a day is 23 or 25 hours long when the clock changes.
  const offset = Math.round((startOfDay(at) - startOfDay(now)) / DAY_MS);
  if (offset === 0) return 'Aujourd’hui';
  if (offset === 1) return 'Demain';
  if (offset === -1) return 'Hier';
  return capitalize(new Date(at).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }));
}

export interface MeetingFacts {
  title: string;
  day: string;
  /** « 15:00–16:00 ». */
  hours: string;
  duration: string;
  /** « en cours », or the countdown within the hour. */
  phase: ReturnType<typeof eventPhase>;
  /** « 14:55 (5 min avant) », the lead being the one of the machine, for a meeting that has not started; null once it has. */
  reminder: string | null;
}

/** What the inspector says of a meeting: when, how long, the reminder that the top bar will give `leadMs` before it. */
export function meetingFacts(event: CalendarEvent, now: number, leadMs: number = ALERT_BEFORE_MS): MeetingFacts {
  return {
    title: event.title,
    day: dayName(event.start, now),
    hours: `${clock(event.start)}–${clock(event.end)}`,
    duration: formatDuration(event.end - event.start),
    phase: eventPhase(event, now),
    reminder: event.start > now ? `${clock(event.start - leadMs)} (${leadMs / 60_000} min avant)` : null,
  };
}
