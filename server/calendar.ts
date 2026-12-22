import ICAL from 'ical.js';
import { calendarWindow } from '../shared/calendar-window.ts';
import { splitEvents, type CalendarEvent, type CalendarStatus } from '../shared/machine.ts';

// [SPEC: Calendrier Outlook > Lecture] Published Outlook calendar (ICS link), read every 5 minutes.

const REFRESH_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 30_000;
const MAX_OCCURRENCES = 5_000;

function overlaps(start: number, end: number, from: number, to: number): boolean {
  return end > from && start < to;
}

function titleOf(component: ICAL.Component): string {
  const summary = component.getFirstPropertyValue('summary');
  return typeof summary === 'string' && summary.trim() !== '' ? summary.trim() : '(sans titre)';
}

/** [SPEC-AG-1] `LOCATION` of the component; undefined when it has none, so that the key stays out of the event. */
function locationOf(component: ICAL.Component): string | undefined {
  const location = component.getFirstPropertyValue('location');
  return typeof location === 'string' && location.trim() !== '' ? location.trim() : undefined;
}

function calendarEvent(title: string, start: number, end: number, location: string | undefined): CalendarEvent {
  return location === undefined ? { title, start, end } : { title, start, end, location };
}

/**
 * [SPEC-AG-1] Outlook keeps a cancelled meeting in the feed, and says so either in `STATUS` or only in the title,
 * which it prefixes (« Canceled: », « Cancelled: », « Annulé : »). Both count as cancelled.
 */
const CANCELLED_TITLE = /^\s*(?:canceled|cancelled|annulé)\s*:/i;

function cancelled(component: ICAL.Component): boolean {
  const status = component.getFirstPropertyValue('status');
  if (typeof status === 'string' && status.toUpperCase() === 'CANCELLED') return true;
  const summary = component.getFirstPropertyValue('summary');
  return typeof summary === 'string' && CANCELLED_TITLE.test(summary);
}

/**
 * Timed events of `ics` overlapping [from, to), recurring series expanded, sorted by start then end.
 * All-day and cancelled events are left out; only the title, times and place are kept.
 */
export function expandCalendar(ics: string, from: number, to: number): CalendarEvent[] {
  const calendar = new ICAL.Component(ICAL.parse(ics));
  // Outlook names its zones the Windows way ("Romance Standard Time") and ships their definitions:
  // registered first, so that times do not fall back to floating (process-local) time.
  for (const zone of calendar.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(zone);

  const vevents = calendar.getAllSubcomponents('vevent');
  const events: CalendarEvent[] = [];
  const replaced = new Set<string>();
  for (const component of vevents) {
    if (!component.hasProperty('recurrence-id')) continue;
    const event = new ICAL.Event(component);
    replaced.add(`${event.uid}|${event.recurrenceId.toJSDate().getTime()}`);
    // An exception stands on its own dates, whether or not its series is in the feed.
    if (cancelled(component) || event.startDate.isDate) continue;
    const start = event.startDate.toJSDate().getTime();
    const end = event.endDate.toJSDate().getTime();
    if (overlaps(start, end, from, to))
      events.push(calendarEvent(titleOf(component), start, end, locationOf(component)));
  }

  for (const component of vevents) {
    if (component.hasProperty('recurrence-id') || cancelled(component)) continue;
    const event = new ICAL.Event(component);
    if (event.startDate.isDate) continue;
    const title = titleOf(component);
    const location = locationOf(component);
    if (!event.isRecurring()) {
      const start = event.startDate.toJSDate().getTime();
      const end = event.endDate.toJSDate().getTime();
      if (overlaps(start, end, from, to)) events.push(calendarEvent(title, start, end, location));
      continue;
    }
    const duration = event.endDate.toJSDate().getTime() - event.startDate.toJSDate().getTime();
    const iterator = event.iterator();
    for (let count = 0; count < MAX_OCCURRENCES; count++) {
      const occurrence = iterator.next();
      if (!occurrence) break;
      const start = occurrence.toJSDate().getTime();
      if (start >= to) break;
      if (replaced.has(`${event.uid}|${start}`)) continue;
      if (overlaps(start, start + duration, from, to))
        events.push(calendarEvent(title, start, start + duration, location));
    }
  }
  return events.sort((a, b) => a.start - b.start || a.end - b.end);
}

function failure(cause: unknown): string {
  if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) {
    return 'Lecture du calendrier impossible (délai dépassé)';
  }
  // undici puts the network error code on `cause`; its messages never quote the URL, ours neither.
  const inner = cause instanceof Error ? (cause as Error & { cause?: unknown }).cause : undefined;
  const code = (inner as { code?: unknown } | undefined)?.code;
  return `Lecture du calendrier impossible (${typeof code === 'string' ? code : 'erreur réseau'})`;
}

export interface CalendarFeedOptions {
  fetch?: typeof fetch;
  now?: () => number;
  onError?: (message: string) => void;
}

/** What `CalendarFeed.between` answers. */
export interface CalendarPeriod {
  enabled: boolean;
  /** The meetings: events of less than 24 hours. */
  events: CalendarEvent[];
  /** [SPEC-AG-1] The spans: events of 24 hours or more. */
  spans: CalendarEvent[];
  fetchedAt: number | null;
  windowFrom: number | null;
  windowTo: number | null;
  error: string | null;
}

export class CalendarFeed {
  /** Every event of the window of the last read, the ended ones too: `status` serves the others. */
  private events: CalendarEvent[] = [];
  private fetchedAt: number | null = null;
  private windowStart: number | null = null;
  private windowEnd: number | null = null;
  private error: string | null = null;
  private timer: NodeJS.Timeout | undefined;
  private reading: Promise<void> | null = null;

  private readonly url: string | undefined;
  private readonly options: CalendarFeedOptions;

  constructor(url: string | undefined, options: CalendarFeedOptions = {}) {
    this.url = url;
    this.options = options;
  }

  get enabled(): boolean {
    return this.url !== undefined;
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One read at a time: a call during a read waits for it. */
  refresh(): Promise<void> {
    if (this.url === undefined) return Promise.resolve();
    this.reading ??= this.read(this.url).finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  status(): CalendarStatus {
    const now = (this.options.now ?? Date.now)();
    const { meetings, spans } = splitEvents(this.events.filter((event) => event.end > now));
    return {
      enabled: this.enabled,
      events: meetings,
      spans,
      fetchedAt: this.fetchedAt,
      windowEnd: this.windowEnd,
      error: this.error,
    };
  }

  /**
   * [SPEC-AG-7] The meetings that overlap [from, to), the ended ones too, and what the last read covered: a period
   * outside `windowFrom`…`windowTo` has no meeting because the feed was not read that far, not because there is none.
   */
  between(from: number, to: number): CalendarPeriod {
    const { meetings, spans } = splitEvents(this.events.filter((event) => overlaps(event.start, event.end, from, to)));
    return {
      enabled: this.enabled,
      events: meetings,
      spans,
      fetchedAt: this.fetchedAt,
      windowFrom: this.windowStart,
      windowTo: this.windowEnd,
      error: this.error,
    };
  }

  private async read(url: string): Promise<void> {
    const now = (this.options.now ?? Date.now)();
    let text: string;
    try {
      const response = await (this.options.fetch ?? fetch)(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok) return this.fail(`Lecture du calendrier impossible (HTTP ${response.status})`);
      text = await response.text();
    } catch (cause) {
      return this.fail(failure(cause));
    }
    // [SPEC-AG-1] Computed at each read: the window moves with the week and the month.
    const window = calendarWindow(now);
    try {
      this.events = expandCalendar(text, window.from, window.to);
    } catch (cause) {
      return this.fail(
        `Calendrier illisible : ${cause instanceof Error ? cause.message : String(cause)}`.slice(0, 300),
      );
    }
    this.fetchedAt = now;
    this.windowStart = window.from;
    this.windowEnd = window.to;
    this.error = null;
  }

  private fail(message: string): void {
    this.error = message;
    this.options.onError?.(message);
  }
}
