import { DEFAULT_REMINDER_MINUTES } from '../../shared/agenda-reminders.ts';
import {
  isSpan,
  LEGACY_CALENDAR_WINDOW_AFTER_MS,
  type CalendarEvent,
  type CalendarStatus,
} from '../../shared/machine.ts';

// [SPEC: Calendrier Outlook > Widget] What the « Agenda » widget shows at `now`.

/** The lead of the reminders when the machine does not say (an older machine) or nobody chose: 5 minutes. */
export const ALERT_BEFORE_MS = DEFAULT_REMINDER_MINUTES * 60_000;

/** [SPEC-AG-4] The lead of the reminders of a machine in milliseconds: what `GET /api/calendar` says. */
export function reminderLeadMs(status: Pick<CalendarStatus, 'reminderMinutes'> | null): number {
  return (status?.reminderMinutes ?? DEFAULT_REMINDER_MINUTES) * 60_000;
}

export interface AgendaView {
  /** Started, not ended. */
  current: CalendarEvent[];
  /** The first upcoming start, with every event starting at that same instant. */
  next: CalendarEvent[];
  /** The next start is at most the lead of the reminders away (5 minutes unless the machine says otherwise). */
  alert: boolean;
  /** Upcoming new events (keys in `fresh`) not already in `next`, shown until acknowledged. */
  later: CalendarEvent[];
}

export function agendaView(
  all: CalendarEvent[],
  now: number,
  fresh: ReadonlySet<string> = new Set(),
  leadMs: number = ALERT_BEFORE_MS,
): AgendaView {
  // [SPEC-AG-1] The chip and the widget are about meetings: an event of 24 hours or more is not one.
  const events = all.filter((event) => !isSpan(event));
  const current = events.filter((event) => event.start <= now && event.end > now);
  const upcoming = events.filter((event) => event.start > now);
  const first = upcoming.reduce<number | null>(
    (min, event) => (min === null || event.start < min ? event.start : min),
    null,
  );
  const next = first === null ? [] : upcoming.filter((event) => event.start === first);
  const later = upcoming.filter((event) => event.start !== first && fresh.has(alertKey(event)));
  return { current, next, alert: first !== null && first - now <= leadMs, later };
}

/** Key of one occurrence, for signalling it once. */
export function alertKey(event: CalendarEvent): string {
  return `${event.start}|${event.title}`;
}

/** Events whose alert window [start − lead, start) contains `now` and not yet signalled. */
export function dueAlerts(
  events: CalendarEvent[],
  now: number,
  signalled: ReadonlySet<string>,
  leadMs: number = ALERT_BEFORE_MS,
): CalendarEvent[] {
  return events.filter(
    (event) => !isSpan(event) && event.start > now && event.start - now <= leadMs && !signalled.has(alertKey(event)),
  );
}

/** [SPEC: Calendrier Outlook > Widget] What this browser knows of one machine's feed. */
export interface AgendaSeen {
  /** End of the window of the last processed read: an unknown event starting before it is new. */
  horizon: number;
  /** Known events (`alertKey`), acknowledged or present before. */
  seen: string[];
  /** New events not yet acknowledged: they blink. */
  fresh: string[];
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** Stored state, or null when absent or unreadable (the next read then becomes the baseline). */
export function parseAgendaSeen(value: unknown): AgendaSeen | null {
  if (typeof value !== 'object' || value === null) return null;
  const { horizon, seen, fresh } = value as Record<string, unknown>;
  if (typeof horizon !== 'number' || !stringArray(seen) || !stringArray(fresh)) return null;
  return { horizon, seen, fresh };
}

/**
 * Updates the state with a read made at `fetchedAt`, whose window ended at `windowEnd` ([SPEC-AG-1]; a machine that
 * does not send it reads 48 h ahead). An unknown event is new only if it starts before the previous window end:
 * otherwise it is just entering the window. Without a previous state, every event is known and none is new. A known
 * event missing from this read is kept until its start, so that it does not blink again if a later read has it back.
 */
export function trackNewEvents(
  state: AgendaSeen | null,
  events: CalendarEvent[],
  fetchedAt: number,
  windowEnd?: number | null,
): AgendaSeen {
  const horizon = windowEnd ?? fetchedAt + LEGACY_CALENDAR_WINDOW_AFTER_MS;
  const seen = new Set<string>();
  const fresh = new Set<string>();
  const knownSeen = new Set(state?.seen);
  const knownFresh = new Set(state?.fresh);
  for (const event of events) {
    const key = alertKey(event);
    if (knownFresh.has(key)) fresh.add(key);
    else if (state === null || knownSeen.has(key) || event.start >= state.horizon) seen.add(key);
    else fresh.add(key);
  }
  const upcoming = (key: string): boolean =>
    !seen.has(key) && !fresh.has(key) && Number(key.slice(0, key.indexOf('|'))) > fetchedAt;
  for (const key of knownSeen) if (upcoming(key)) seen.add(key);
  for (const key of knownFresh) if (upcoming(key)) fresh.add(key);
  return { horizon: Math.max(state?.horizon ?? horizon, horizon), seen: [...seen], fresh: [...fresh] };
}

/** The user clicked the blinking event. */
export function acknowledgeEvent(state: AgendaSeen, key: string): AgendaSeen {
  return {
    horizon: state.horizon,
    seen: state.seen.includes(key) ? state.seen : [...state.seen, key],
    fresh: state.fresh.filter((item) => item !== key),
  };
}

function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

export function clock(at: number): string {
  return new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

/** Calendar days from the day of `from` to the day of `to` (rounded: a day is 23 or 25 hours long at a clock change). */
function daysBetween(from: number, to: number): number {
  const a = new Date(from);
  const b = new Date(to);
  const day = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return Math.round((day(b) - day(a)) / 86_400_000);
}

/**
 * « 15:00–16:00 », preceded by the short weekday when the event is not today, and by the date when it is a week or more
 * ahead: the week of the machine reaches further than a weekday alone can name ([SPEC-AG-1]).
 */
export function eventHours(event: CalendarEvent, now: number): string {
  const hours = `${clock(event.start)}–${clock(event.end)}`;
  if (sameDay(event.start, now)) return hours;
  const day = new Date(event.start).toLocaleDateString(
    'fr-FR',
    daysBetween(now, event.start) > 6 ? { weekday: 'short', day: 'numeric', month: 'short' } : { weekday: 'short' },
  );
  return `${day} ${hours}`;
}

/** « dans 4 min », « maintenant » under a minute. */
export function countdown(start: number, now: number): string {
  const minutes = Math.ceil((start - now) / 60_000);
  return start - now < 60_000 ? 'maintenant' : `dans ${minutes} min`;
}

/** Within the hour, the chip of the top bar counts down instead of giving the start time. */
const COUNTDOWN_MS = 60 * 60_000;

/** What the chip says: the next meeting and when, else the meeting in progress; null when there is none. */
export function chipSummary(view: AgendaView, now: number): { title: string; when: string } | null {
  const next = view.next[0];
  if (next !== undefined) {
    return {
      title: next.title,
      when: next.start - now <= COUNTDOWN_MS ? countdown(next.start, now) : eventHours(next, now),
    };
  }
  const current = view.current[0];
  return current === undefined ? null : { title: current.title, when: `jusqu'à ${clock(current.end)}` };
}
