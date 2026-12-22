import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAgenda } from '../server/agenda.ts';
import { CalendarFeed, expandCalendar } from '../server/calendar.ts';
import { parseAgenda } from '../shared/agenda.ts';
import { isSpan, parseCalendarStatus, SPAN_MIN_MS, splitEvents } from '../shared/machine.ts';
import { agendaView, chipSummary, dueAlerts } from '../web/src/calendar.ts';
import { meetingInProgress, rememberMeetings } from '../web/src/meeting-state.ts';

// [SPEC-AG-1] An event of 24 hours or more (a leave, a trip) is a span, not a meeting; Outlook keeps a cancelled
// meeting in the feed, with « Canceled: » in front of its title and no STATUS:CANCELLED.
process.env.TZ = 'Europe/Paris';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-22T09:00:00Z');
const FROM = Date.parse('2026-12-14T00:00:00Z');
const TO = Date.parse('2027-01-20T00:00:00Z');
const at = (iso) => Date.parse(iso);

const vevent = (lines) => ['BEGIN:VEVENT', ...lines, 'DTSTAMP:20261101T000000Z', 'END:VEVENT'];
const ics = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flat(), 'END:VCALENDAR', ''].join('\r\n');
const timed = (uid, summary, start, end, extra = []) =>
  vevent([`UID:${uid}`, `SUMMARY:${summary}`, `DTSTART:${start}`, `DTEND:${end}`, ...extra]);

// Monday 21 December 06:30 to Thursday 31 December 20:30 (Paris), the shape of an absence in Outlook.
const ABSENCE = timed('absence', 'Congés', '20261221T053000Z', '20261231T193000Z');
const POINT = timed('point', 'Point équipe', '20261222T100000Z', '20261222T103000Z');

async function feedOf(text) {
  const feed = new CalendarFeed('https://calendar.example/owa/secret/calendar.ics', {
    fetch: async () => new Response(text),
    now: () => NOW,
  });
  await feed.refresh();
  return feed;
}

test('24 hours is a span, a minute less is a meeting', () => {
  assert.equal(SPAN_MIN_MS, 24 * HOUR);
  const start = at('2026-12-22T08:00:00Z');
  assert.equal(isSpan({ start, end: start + 24 * HOUR }), true);
  assert.equal(isSpan({ start, end: start + 24 * HOUR - 1 }), false);
  assert.equal(isSpan({ start, end: start + 10 * 24 * HOUR }), true);
  assert.equal(isSpan({ start, end: start + 30 * 60_000 }), false);
  const events = [
    { title: 'a', start, end: start + HOUR },
    { title: 'b', start, end: start + 25 * HOUR },
  ];
  assert.deepEqual(
    splitEvents(events).meetings.map((event) => event.title),
    ['a'],
  );
  assert.deepEqual(
    splitEvents(events).spans.map((event) => event.title),
    ['b'],
  );
});

test('the feed gives the meetings in `events` and the spans in `spans`, for the status and for a period', async () => {
  const day = timed('day', 'Journée longue', '20261222T080000Z', '20261223T075900Z');
  const exactly = timed('exactly', 'Exactement 24 h', '20261222T080000Z', '20261223T080000Z');
  const feed = await feedOf(ics(POINT, ABSENCE, day, exactly));
  const status = feed.status();
  assert.deepEqual(
    status.events.map((event) => event.title),
    ['Point équipe', 'Journée longue'].sort(
      (a, b) => status.events.find((e) => e.title === a).start - status.events.find((e) => e.title === b).start,
    ),
  );
  assert.deepEqual(
    status.spans.map((event) => event.title),
    ['Congés', 'Exactement 24 h'],
  );
  const period = feed.between(at('2026-12-21T00:00:00Z'), at('2026-12-28T00:00:00Z'));
  assert.equal(
    period.events.some((event) => event.title === 'Congés'),
    false,
  );
  assert.deepEqual(
    period.spans.map((event) => event.title),
    ['Congés', 'Exactement 24 h'],
  );
  // The whole feed still holds them: expandCalendar itself does not choose.
  assert.equal(expandCalendar(ics(ABSENCE), FROM, TO).length, 1);
});

test('the agenda of a period lists the spans apart from the meetings', async () => {
  const feed = await feedOf(ics(POINT, ABSENCE));
  const view = buildAgenda({
    from: at('2026-12-21T00:00:00Z'),
    to: at('2026-12-28T00:00:00Z'),
    calendar: feed.between(at('2026-12-21T00:00:00Z'), at('2026-12-28T00:00:00Z')),
    items: [],
    runs: [],
    labelOf: () => '',
    todos: [],
  });
  assert.deepEqual(
    view.meetings.map((event) => event.title),
    ['Point équipe'],
  );
  assert.deepEqual(
    view.spans.map((event) => event.title),
    ['Congés'],
  );
  const parsed = parseAgenda(JSON.parse(JSON.stringify(view)));
  assert.deepEqual(parsed.spans, view.spans);
});

test('a machine from before the rule sends its spans among the meetings: the interface takes them out', () => {
  const start = at('2026-12-21T05:30:00Z');
  const span = { title: 'Congés', start, end: at('2026-12-31T19:30:00Z') };
  const point = { title: 'Point équipe', start: at('2026-12-22T10:00:00Z'), end: at('2026-12-22T10:30:00Z') };
  const status = parseCalendarStatus({ enabled: true, events: [span, point], fetchedAt: NOW, error: null });
  assert.deepEqual(status.events, [point]);
  assert.deepEqual(status.spans, [span]);
  const view = parseAgenda({
    from: start,
    to: start + 7 * 24 * HOUR,
    calendar: { enabled: true, error: null, fetchedAt: NOW, windowFrom: FROM, windowTo: TO },
    meetings: [span, point],
    items: [],
    occurrences: [],
    truncated: [],
    todos: [],
  });
  assert.deepEqual(view.meetings, [point]);
  assert.deepEqual(view.spans, [span]);
  // A machine that sends both: they are merged, in order.
  const both = parseCalendarStatus({
    enabled: true,
    events: [span],
    spans: [{ ...span, title: 'Plus tard', start: span.start + 2 * 24 * HOUR }],
    fetchedAt: NOW,
    error: null,
  });
  assert.deepEqual(
    both.spans.map((event) => event.title),
    ['Congés', 'Plus tard'],
    'in the order of the start, whichever list they came in',
  );
});

test('the chip counts no span: not as the next meeting, not as the one in progress', () => {
  const span = { title: 'Congés', start: at('2026-12-21T05:30:00Z'), end: at('2026-12-31T19:30:00Z') };
  assert.equal(chipSummary(agendaView([span], NOW), NOW), null);
  assert.deepEqual(agendaView([span], NOW).current, []);
  const point = { title: 'Point équipe', start: at('2026-12-22T10:00:00Z'), end: at('2026-12-22T10:30:00Z') };
  const view = agendaView([span, point], NOW);
  assert.deepEqual(view.current, []);
  assert.deepEqual(view.next, [point]);
  assert.equal(chipSummary(view, NOW).title, 'Point équipe');
  // Even one that starts in the next minutes has no alert.
  const soon = { title: 'Voyage', start: NOW + 2 * 60_000, end: NOW + 3 * 24 * HOUR };
  assert.equal(agendaView([soon], NOW).alert, false);
  assert.deepEqual(dueAlerts([soon], NOW, new Set()), []);
  assert.deepEqual(dueAlerts([{ ...soon, end: soon.start + HOUR }], NOW, new Set()).length, 1);
});

test('the silence during meetings does not hold for ten days of leave', () => {
  const span = { title: 'Congés', start: at('2026-12-21T05:30:00Z'), end: at('2026-12-31T19:30:00Z') };
  rememberMeetings([span]);
  assert.equal(meetingInProgress(NOW), false);
  rememberMeetings([span, { title: 'Point', start: NOW - 60_000, end: NOW + 60_000 }]);
  assert.equal(meetingInProgress(NOW), true, 'a meeting does');
  rememberMeetings([]);
});

// [SPEC-AG-1] Outlook: « Canceled: » (English), « Annulé : » (French, with a space before the colon).
test('a meeting whose title Outlook prefixed as cancelled is not in the feed, with or without STATUS', () => {
  const cases = [
    ['Canceled: Revue', true],
    ['Cancelled: Revue', true],
    ['Annulé : Revue', true],
    ['Annulé: Revue', true],
    ['Annulé\u00a0: Revue', true],
    ['CANCELED: Revue', true],
    ['  annulé : Revue', true],
    // Not a prefix of Outlook: a meeting that has the word in its name stays.
    ['Annulé', false],
    ['Revue Canceled: budget', false],
    ['Cancellation policy', false],
    ['Canceling the budget', false],
    ['Annulation des vols', false],
  ];
  const text = ics(
    ...cases.map(([title], index) =>
      timed(
        `c${index}`,
        title,
        `2026122${index % 8 < 3 ? 2 : 3}T1${index % 6}0000Z`,
        `2026122${index % 8 < 3 ? 2 : 3}T1${index % 6}3000Z`,
      ),
    ),
  );
  const kept = expandCalendar(text, FROM, TO).map((event) => event.title);
  for (const [title, cancelled] of cases) assert.equal(kept.includes(title.trim()), !cancelled, title);
});

test('a cancelled occurrence and a cancelled series are left out, whichever way Outlook says it', () => {
  const series = vevent([
    'UID:weekly',
    'SUMMARY:Point hebdo',
    'DTSTART:20261222T100000Z',
    'DTEND:20261222T103000Z',
    'RRULE:FREQ=WEEKLY;COUNT=3',
  ]);
  const cancelledOccurrence = vevent([
    'UID:weekly',
    'RECURRENCE-ID:20261229T100000Z',
    'SUMMARY:Canceled: Point hebdo',
    'DTSTART:20261229T100000Z',
    'DTEND:20261229T103000Z',
  ]);
  const events = expandCalendar(ics(series, cancelledOccurrence), FROM, TO);
  assert.deepEqual(
    events.map((event) => new Date(event.start).toISOString()),
    ['2026-12-22T10:00:00.000Z', '2027-01-05T10:00:00.000Z'],
    'the 29th is neither the series nor the cancelled exception',
  );
  const cancelledSeries = vevent([
    'UID:gone',
    'SUMMARY:Annulé : Point mensuel',
    'DTSTART:20261223T100000Z',
    'DTEND:20261223T103000Z',
    'RRULE:FREQ=DAILY;COUNT=3',
  ]);
  assert.deepEqual(expandCalendar(ics(cancelledSeries), FROM, TO), []);
});

test('a title cancelled by its prefix is neither the next meeting nor announced: it is not in the status', async () => {
  const text = ics(
    timed('cancelled', 'Canceled: Revue', '20261222T093000Z', '20261222T100000Z'),
    timed('kept', 'Point équipe', '20261222T100000Z', '20261222T103000Z'),
  );
  const feed = await feedOf(text);
  assert.deepEqual(
    feed.status().events.map((event) => event.title),
    ['Point équipe'],
  );
  assert.deepEqual(
    feed.between(at('2026-12-22T00:00:00Z'), at('2026-12-23T00:00:00Z')).events.map((event) => event.title),
    ['Point équipe'],
  );
});
