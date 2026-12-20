import { CALENDAR_WINDOW_AFTER_MS, type CalendarEvent } from '../../shared/machine.ts';

// [SPEC: Calendrier Outlook > Widget] What the « Agenda » widget shows at `now`.

export const ALERT_BEFORE_MS = 5 * 60_000;

export interface AgendaView {
  /** Started, not ended. */
  current: CalendarEvent[];
  /** The first upcoming start, with every event starting at that same instant. */
  next: CalendarEvent[];
  /** The next start is at most 5 minutes away. */
  alert: boolean;
  /** Upcoming new events (keys in `fresh`) not already in `next`, shown until acknowledged. */
  later: CalendarEvent[];
}

export function agendaView(events: CalendarEvent[], now: number, fresh: ReadonlySet<string> = new Set()): AgendaView {
  const current = events.filter((event) => event.start <= now && event.end > now);
  const upcoming = events.filter((event) => event.start > now);
  const first = upcoming.reduce<number | null>(
    (min, event) => (min === null || event.start < min ? event.start : min),
    null,
  );
  const next = first === null ? [] : upcoming.filter((event) => event.start === first);
  const later = upcoming.filter((event) => event.start !== first && fresh.has(alertKey(event)));
  return { current, next, alert: first !== null && first - now <= ALERT_BEFORE_MS, later };
}

/** Key of one occurrence, for signalling it once. */
export function alertKey(event: CalendarEvent): string {
  return `${event.start}|${event.title}`;
}

/** Events whose alert window [start − 5 min, start) contains `now` and not yet signalled. */
export function dueAlerts(events: CalendarEvent[], now: number, signalled: ReadonlySet<string>): CalendarEvent[] {
  return events.filter(
    (event) => event.start > now && event.start - now <= ALERT_BEFORE_MS && !signalled.has(alertKey(event)),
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
 * Updates the state with a read made at `fetchedAt`. An unknown event is new only if it starts
 * before the previous window end: otherwise it is just entering the sliding 48 h window.
 * Without a previous state, every event is known and none is new. A known event missing from
 * this read is kept until its start, so that it does not blink again if a later read has it back.
 */
export function trackNewEvents(state: AgendaSeen | null, events: CalendarEvent[], fetchedAt: number): AgendaSeen {
  const horizon = fetchedAt + CALENDAR_WINDOW_AFTER_MS;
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

/** « 15:00–16:00 », preceded by the short weekday when the event is not today. */
export function eventHours(event: CalendarEvent, now: number): string {
  const hours = `${clock(event.start)}–${clock(event.end)}`;
  return sameDay(event.start, now)
    ? hours
    : `${new Date(event.start).toLocaleDateString('fr-FR', { weekday: 'short' })} ${hours}`;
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
