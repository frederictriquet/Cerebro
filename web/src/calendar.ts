import type { CalendarEvent } from '../../shared/machine.ts';

// [SPEC: Calendrier Outlook > Widget] What the « Agenda » widget shows at `now`.

export const ALERT_BEFORE_MS = 5 * 60_000;

export interface AgendaView {
  /** Started, not ended. */
  current: CalendarEvent[];
  /** The first upcoming start, with every event starting at that same instant. */
  next: CalendarEvent[];
  /** The next start is at most 5 minutes away. */
  alert: boolean;
}

export function agendaView(events: CalendarEvent[], now: number): AgendaView {
  const current = events.filter((event) => event.start <= now && event.end > now);
  const upcoming = events.filter((event) => event.start > now);
  const first = upcoming.reduce<number | null>(
    (min, event) => (min === null || event.start < min ? event.start : min),
    null,
  );
  const next = first === null ? [] : upcoming.filter((event) => event.start === first);
  return { current, next, alert: first !== null && first - now <= ALERT_BEFORE_MS };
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
