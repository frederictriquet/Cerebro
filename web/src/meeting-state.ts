import { isSpan } from '../../shared/machine.ts';
import { readFlag, writeStored } from './storage.ts';

// [SPEC-AG-4] « Silence pendant les réunions Outlook »: while a meeting is in progress this browser plays no beep and
// shows no notification for the sessions; the alerts stay counted everywhere else (bell, tab, rail). The meetings are
// those that the chip of the top bar last read from the machine it looks at.

export const MEETING_SILENCE_KEY = 'cerebro.meetingSilence';

interface Span {
  start: number;
  end: number;
}

let meetings: readonly Span[] = [];

/** What the last reading of the calendar says of the meetings; a machine without a calendar gives an empty list. */
export function rememberMeetings(events: readonly Span[]): void {
  // [SPEC-AG-1] An event of 24 hours or more (a leave, a trip) is not a meeting: it does not silence anything.
  meetings = events.filter((event) => !isSpan(event)).map(({ start, end }) => ({ start, end }));
}

/** A meeting has started and is not over at `now` (its start counts, its end does not). */
export function meetingInProgress(now: number): boolean {
  return meetings.some((meeting) => meeting.start <= now && now < meeting.end);
}

/** The setting of this browser, off by default. */
export function readMeetingSilence(): boolean {
  return readFlag(MEETING_SILENCE_KEY, false);
}

/** Keeps the setting; returns the reason when the browser refuses to keep it. */
export function writeMeetingSilence(on: boolean): string | null {
  return writeStored(MEETING_SILENCE_KEY, on ? '1' : '0');
}

/** The beeps and notifications of the sessions are held back at `now`. */
export function alertsSilenced(now: number = Date.now()): boolean {
  return readMeetingSilence() && meetingInProgress(now);
}
