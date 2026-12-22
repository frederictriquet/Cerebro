import assert from 'node:assert/strict';
import { test } from 'node:test';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import * as grid from '../web/src/agenda/grid-model.ts';
import * as period from '../web/src/agenda/period.ts';
import * as notes from '../web/src/agenda/reading-notes.ts';

// [SPEC-AG-6] The periods of the Agenda screen and what its grid draws, from the readings of `GET /api/agenda`:
// the week from Monday, the hours 9 h to 20 h, the bands of the night and of the evening, the lanes of what overlaps.

const at = (month, day, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ''} ${actual} ≠ ${expected}`);
const HOUR = 3_600_000;
const MINUTE = 60_000;

// Monday 21 December 2026, 10:30.
const now = at(12, 21, 10, 30);

const meeting = (title, start, end, location) => ({
  title,
  start,
  end,
  ...(location === undefined ? {} : { location }),
});
const scheduled = (patch = {}) => ({
  id: 'i1',
  kind: 'template',
  projectId: 'p1',
  taskId: null,
  epicId: null,
  title: 'Sauvegarde',
  instructions: '',
  maxMinutes: 45,
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
  problem: null,
  label: 'Sauvegarde',
  ...patch,
});
const run = (patch = {}) => ({
  id: 'r1',
  itemId: 'i1',
  dueAt: at(12, 21, 14),
  originalDueAt: at(12, 21, 14),
  status: 'pending',
  reason: null,
  sessionId: null,
  taskRunId: null,
  startedAt: null,
  finishedAt: null,
  summary: null,
  stored: true,
  ...patch,
});

// ---- Periods

test('a week runs from Monday to the next Monday, a day is one local day', () => {
  const week = period.periodOf('week', at(12, 23, 15));
  assert.equal(week.mode, 'week');
  assert.equal(week.from, at(12, 21));
  assert.equal(week.to, at(12, 28));
  assert.deepEqual(
    week.days,
    [21, 22, 23, 24, 25, 26, 27].map((day) => at(12, day)),
  );
  // Sunday belongs to the week that began on the Monday before, and Monday opens the next one.
  assert.equal(period.periodOf('week', at(12, 27, 23, 59)).from, at(12, 21));
  assert.equal(period.periodOf('week', at(12, 28)).from, at(12, 28));
  assert.equal(period.periodOf('week', at(12, 21)).from, at(12, 21));
  // A week that crosses a month and a year.
  assert.equal(period.periodOf('week', at(1, 1, 12, 0, 2027)).from, at(12, 28));

  const day = period.periodOf('day', at(12, 23, 15));
  assert.equal(day.mode, 'day');
  assert.deepEqual([day.from, day.to, day.days], [at(12, 23), at(12, 24), [at(12, 23)]]);
});

test('the bounds of a period are local midnights: the days that the clocks change are 23 and 25 hours long', () => {
  const spring = period.periodOf('week', at(3, 25, 12));
  assert.equal(spring.from, at(3, 23));
  assert.equal(spring.to, at(3, 30));
  assert.equal(spring.to - spring.from, 7 * 24 * HOUR - HOUR);
  const autumn = period.periodOf('week', at(10, 22, 12));
  assert.equal(autumn.from, at(10, 19));
  assert.equal(autumn.to, at(10, 26));
  assert.equal(autumn.to - autumn.from, 7 * 24 * HOUR + HOUR);
  for (const day of [...spring.days, ...autumn.days]) assert.equal(new Date(day).getHours(), 0);
  assert.equal(period.periodOf('day', at(3, 29, 12)).to - at(3, 29), 23 * HOUR);
  assert.equal(period.periodOf('day', at(10, 25, 12)).to - at(10, 25), 25 * HOUR);
});

test('the arrows move by a day or by a week, from midnight to midnight', () => {
  assert.equal(period.shiftAnchor('week', at(12, 21), 1), at(12, 28));
  assert.equal(period.shiftAnchor('week', at(12, 21), -1), at(12, 14));
  assert.equal(period.shiftAnchor('day', at(12, 21), 1), at(12, 22));
  assert.equal(period.shiftAnchor('day', at(12, 21), -1), at(12, 20));
  // The time of the anchor does not travel with it.
  assert.equal(period.shiftAnchor('day', at(12, 21, 15, 40), 1), at(12, 22));
  assert.equal(period.shiftAnchor('week', at(12, 23, 9), -1), at(12, 16));
  // Across the change of the clocks: 7 × 24 hours later would be 01:00.
  assert.equal(period.shiftAnchor('week', at(3, 23), 1), at(3, 30));
  assert.equal(period.shiftAnchor('week', at(3, 30), -1), at(3, 23));
  assert.equal(period.shiftAnchor('day', at(3, 28), 1), at(3, 29));
  assert.equal(period.shiftAnchor('day', at(3, 29), 1), at(3, 30));
  assert.equal(period.shiftAnchor('day', at(10, 25), 1), at(10, 26));
});

test('the week number is the ISO one: the week of the first Thursday of the year is the first', () => {
  assert.equal(period.isoWeek(at(12, 14)), 51);
  assert.equal(period.isoWeek(at(12, 20, 23, 59)), 51);
  assert.equal(period.isoWeek(at(12, 21)), 52);
  assert.equal(period.isoWeek(at(12, 28)), 53);
  assert.equal(period.isoWeek(at(1, 1, 12, 0, 2027)), 53, 'the 1st of January 2027 is a Friday of the week 53 of 2026');
  assert.equal(period.isoWeek(at(1, 4, 12, 0, 2027)), 1);
  assert.equal(period.isoWeek(at(12, 29, 12, 0, 2025)), 1, 'the Monday 29 December 2025 opens the week 1 of 2026');
  assert.equal(period.isoWeek(at(1, 3, 12, 0, 2021)), 53, 'a Sunday of the week 53 of 2020');
  assert.equal(period.isoWeek(at(12, 30, 12, 0, 2024)), 1);
  assert.equal(period.isoWeek(at(6, 15)), 25);
  assert.equal(period.isoWeek(at(3, 29)), 13, 'the day of the change of the clocks');
  assert.equal(period.periodWeek(period.periodOf('week', at(12, 17))), 'semaine 51');
  assert.equal(period.periodWeek(period.periodOf('day', at(12, 21, 9))), 'semaine 52');
});

test('the title says the days of the period, with the month and the year once when they are the same', () => {
  const title = (mode, day) => period.periodTitle(period.periodOf(mode, day));
  assert.equal(title('week', at(12, 17)), '14 – 20 décembre 2026');
  assert.equal(title('week', at(11, 30)), '30 novembre – 6 décembre 2026');
  assert.equal(title('week', at(12, 30)), '28 décembre 2026 – 3 janvier 2027');
  assert.equal(title('week', at(6, 3)), '1er – 7 juin 2026');
  assert.equal(title('week', at(10, 28)), '26 octobre – 1er novembre 2026');
  assert.equal(title('day', at(12, 21, 15)), 'lundi 21 décembre 2026');
  assert.equal(title('day', at(12, 1, 15)), 'mardi 1er décembre 2026');
  assert.equal(period.weekdayShort(at(12, 14)), 'Lun.');
  assert.equal(period.weekdayShort(at(12, 20)), 'Dim.');
});

// ---- Meetings and runs

test('a meeting is a block of read-only meeting: its hours and its place on the second line', () => {
  const item = grid.meetingItem(meeting('Revue de sprint', at(12, 21, 10), at(12, 21, 11), 'salle Ada'), now);
  assert.deepEqual(item, {
    key: `meeting:${at(12, 21, 10)}|Revue de sprint`,
    title: 'Revue de sprint',
    label: 'Réunion 10:00–11:00 : Revue de sprint · salle Ada',
    at: '10:00',
    start: at(12, 21, 10),
    end: at(12, 21, 11),
    tone: 'meeting',
    meta: '10:00–11:00 · salle Ada',
    past: false,
    source: { kind: 'meeting', event: meeting('Revue de sprint', at(12, 21, 10), at(12, 21, 11), 'salle Ada') },
  });
  // No place, or an empty one: nothing after the hours. A meeting over is past, one that ends now too.
  assert.equal(grid.meetingItem(meeting('Point', at(12, 21, 9), at(12, 21, 9, 30)), now).meta, '09:00–09:30');
  assert.equal(grid.meetingItem(meeting('Point', at(12, 21, 9), at(12, 21, 9, 30), ''), now).meta, '09:00–09:30');
  assert.equal(grid.meetingItem(meeting('Point', at(12, 21, 9), at(12, 21, 9, 30)), now).past, true);
  assert.equal(grid.meetingItem(meeting('Point', at(12, 21, 9, 30), now), now).past, true);
  assert.equal(grid.meetingItem(meeting('Point', at(12, 21, 10), at(12, 21, 10, 31)), now).past, false);
  // A meeting with no length keeps a length that can be clicked.
  const empty = grid.meetingItem(meeting('Rappel', at(12, 21, 11), at(12, 21, 11)), now);
  assert.equal(empty.end, at(12, 21, 11, 15));
});

test('the key of a meeting is the one of the palette, and comes back to its start', () => {
  const event = meeting('Revue | sprint', at(12, 21, 10), at(12, 21, 11));
  assert.equal(grid.meetingKey(event), `meeting:${at(12, 21, 10)}|Revue | sprint`);
  assert.equal(grid.meetingKeyOf('12|Titre'), 'meeting:12|Titre');
  assert.equal(grid.meetingStart(`${at(12, 21, 10)}|Revue | sprint`), at(12, 21, 10));
  for (const bad of ['', '|Titre', '0|Titre', '-5|Titre', '1.5|Titre', 'x|Titre', ' 12|Titre', '12', '12 |Titre'])
    assert.equal(grid.meetingStart(bad), null, bad);
  assert.equal(grid.meetingStart('12|'), 12);
});

test('what a run says on its second line follows its state', () => {
  const state = (patch) => grid.runState(run(patch));
  assert.equal(state({ status: 'pending' }), null);
  assert.equal(state({ status: 'running' }), 'en cours');
  assert.equal(state({ status: 'launching' }), 'lancement');
  assert.equal(state({ status: 'waiting-confirm' }), 'à valider');
  assert.equal(state({ status: 'waiting-place' }), 'attend une place');
  assert.equal(state({ status: 'skipped' }), 'sautée');
  assert.equal(state({ status: 'cancelled' }), 'annulée');
  assert.equal(state({ status: 'succeeded', startedAt: at(12, 21, 14), finishedAt: at(12, 21, 14, 14) }), '14 min ✓');
  assert.equal(state({ status: 'succeeded' }), '✓', 'a run with no recorded times');
  assert.equal(state({ status: 'succeeded', startedAt: at(12, 21, 14) }), '✓', 'a run with its start only');
  assert.equal(state({ status: 'succeeded', finishedAt: at(12, 21, 14, 14) }), '✓', 'a run with its end only');
  assert.equal(state({ status: 'failed' }), 'échouée');
  assert.equal(state({ status: 'failed', reason: '' }), 'échouée');
  assert.equal(state({ status: 'failed', reason: 'Délai dépassé' }), 'échouée · Délai dépassé');
  assert.equal(state({ status: 'missed', reason: 'machine en veille' }), 'non lancée · machine en veille');
  assert.equal(state({ status: 'missed' }), 'non lancée');
});

test('a run waiting is as long as its item lets it run, a run begun is where it ran', () => {
  const waiting = grid.runItem(run(), scheduled(), 'Fournil', now);
  assert.equal(waiting.start, at(12, 21, 14));
  assert.equal(waiting.end, at(12, 21, 14, 45), 'the 45 minutes of the item');
  assert.equal(waiting.tone, 'planned');
  assert.equal(waiting.meta, 'Fournil');
  assert.equal(waiting.past, false);
  assert.equal(waiting.title, 'Sauvegarde');
  assert.equal(waiting.at, '14:00');
  assert.equal(waiting.key, 'run:r1');
  assert.equal(waiting.label, 'Exécution 14:00 : Sauvegarde, en attente');
  assert.equal(waiting.source.kind, 'run');

  // No limit on the item, or no item: the default of 30 minutes.
  assert.equal(grid.runItem(run(), scheduled({ maxMinutes: null }), 'Fournil', now).end, at(12, 21, 14, 30));
  const orphan = grid.runItem(run(), null, null, now);
  assert.equal(orphan.end, at(12, 21, 14, 30));
  assert.equal(orphan.title, 'Élément planifié');
  assert.equal(orphan.meta, '');

  const confirm = grid.runItem(run({ status: 'waiting-confirm' }), scheduled(), 'Fournil', now);
  assert.deepEqual([confirm.tone, confirm.meta, confirm.end], ['validate', 'Fournil · à valider', at(12, 21, 14, 45)]);
  const place = grid.runItem(run({ status: 'waiting-place' }), scheduled(), 'Fournil', now);
  assert.deepEqual([place.tone, place.meta, place.end], ['planned', 'Fournil · attend une place', at(12, 21, 14, 45)]);

  // Running: from its start to now. Launching too.
  const live = grid.runItem(run({ status: 'running', startedAt: at(12, 21, 10) }), scheduled(), 'Fournil', now);
  assert.deepEqual([live.start, live.end, live.tone, live.past], [at(12, 21, 10), now, 'running', false]);
  const launching = grid.runItem(run({ status: 'launching', startedAt: at(12, 21, 10) }), scheduled(), null, now);
  assert.deepEqual([launching.end, launching.tone, launching.past], [now, 'running', false]);

  // Done: where it ran, settled.
  const done = grid.runItem(
    run({ status: 'succeeded', startedAt: at(12, 21, 9, 1), finishedAt: at(12, 21, 9, 41) }),
    scheduled(),
    'Fournil',
    now,
  );
  assert.deepEqual(
    [done.start, done.end, done.tone, done.meta, done.past],
    [at(12, 21, 9, 1), at(12, 21, 9, 41), 'done', 'Fournil · 40 min ✓', true],
  );

  // A run that did not start is a short mark where it was due.
  const missed = grid.runItem(
    run({ status: 'missed', reason: 'machine en veille', dueAt: at(12, 21, 8) }),
    scheduled(),
    'Fournil',
    now,
  );
  assert.deepEqual(
    [missed.start, missed.end, missed.tone, missed.past],
    [at(12, 21, 8), at(12, 21, 8, 15), 'missed', true],
  );
  assert.equal(missed.meta, 'Fournil · non lancée · machine en veille');
  const failed = grid.runItem(
    run({ status: 'failed', reason: 'Délai dépassé', startedAt: at(12, 21, 9), finishedAt: at(12, 21, 9, 5) }),
    scheduled(),
    null,
    now,
  );
  // It failed after 5 minutes: drawn for the quarter of an hour that stays visible.
  assert.deepEqual([failed.tone, failed.meta, failed.end], ['failed', 'échouée · Délai dépassé', at(12, 21, 9, 15)]);
  for (const status of ['skipped', 'cancelled']) {
    const settled = grid.runItem(run({ status }), scheduled(), 'Fournil', now);
    assert.deepEqual([settled.tone, settled.past, settled.end], ['muted', true, at(12, 21, 14, 15)], status);
  }
  // A run whose time is over and that nothing settled is past as well.
  assert.equal(grid.runItem(run({ dueAt: at(12, 21, 8) }), scheduled(), null, now).past, true);
  // The 45 minutes of the item end at 10:30 for a run due at 09:45: over at that very minute, not before.
  assert.equal(grid.runItem(run({ dueAt: at(12, 21, 9, 45) }), scheduled(), null, now).past, true);
  assert.equal(grid.runItem(run({ dueAt: at(12, 21, 9, 46) }), scheduled(), null, now).past, false);
});

test('a run is never shorter than a quarter of an hour on the grid', () => {
  const quick = grid.runItem(
    run({ status: 'succeeded', startedAt: at(12, 21, 9), finishedAt: at(12, 21, 9, 2) }),
    scheduled(),
    null,
    now,
  );
  assert.equal(quick.end, at(12, 21, 9, 15));
  assert.equal(quick.meta, '2 min ✓');
  // Just launched: it has not been running for a minute yet.
  assert.equal(grid.runItem(run({ status: 'running', startedAt: now }), scheduled(), null, now).end, now + 15 * MINUTE);
});

test('the entries of a reading are by start, then by end, with the project of each item', () => {
  const view = {
    from: at(12, 21),
    to: at(12, 28),
    todos: [],
    meetings: [meeting('Revue', at(12, 21, 11), at(12, 21, 12)), meeting('Point', at(12, 21, 9), at(12, 21, 9, 30))],
    items: [scheduled(), scheduled({ id: 'i2', label: 'Nettoyage', projectId: null })],
    occurrences: [
      run({ id: 'r1', dueAt: at(12, 21, 11) }),
      run({ id: 'r2', itemId: 'i2', dueAt: at(12, 21, 9) }),
      run({ id: 'r3', itemId: 'absent', dueAt: at(12, 21, 8) }),
    ],
  };
  const asked = [];
  const items = grid.viewItems(
    view,
    (id) => {
      asked.push(id);
      return id === 'p1' ? 'Fournil' : null;
    },
    now,
  );
  assert.deepEqual(
    items.map((item) => item.key),
    ['run:r3', `meeting:${at(12, 21, 9)}|Point`, 'run:r2', 'run:r1', `meeting:${at(12, 21, 11)}|Revue`],
  );
  // A run waiting keeps its length: Nettoyage is due at 09:00 for 45 minutes, so Point (30 min) ends first.
  assert.deepEqual(
    items.map((item) => item.meta),
    ['', '09:00–09:30', '', 'Fournil', '11:00–12:00'],
  );
  assert.deepEqual(asked.sort(), [null, 'p1'], 'the project is asked for the items that exist');
  assert.equal(items[0].title, 'Élément planifié');
});

test('a machine without planner gives its meetings as the reading of an agenda', () => {
  const week = period.periodOf('week', at(12, 21));
  const events = [
    meeting('Avant', at(12, 20, 22), at(12, 21, 0)),
    meeting('Commencée la veille', at(12, 20, 23), at(12, 21, 1)),
    meeting('Dans la semaine', at(12, 24, 10), at(12, 24, 11)),
    meeting('Finit à minuit', at(12, 27, 23), at(12, 28)),
    meeting('Après', at(12, 28), at(12, 28, 1)),
  ];
  const status = { enabled: true, events, fetchedAt: at(12, 21, 9, 58), error: null, windowEnd: at(1, 5, 0, 0, 2027) };
  assert.deepEqual(grid.calendarOnlyView(status, week), {
    from: week.from,
    to: week.to,
    calendar: {
      enabled: true,
      error: null,
      fetchedAt: at(12, 21, 9, 58),
      windowFrom: null,
      windowTo: at(1, 5, 0, 0, 2027),
    },
    meetings: [events[1], events[2], events[3]],
    spans: [],
    items: [],
    occurrences: [],
    truncated: [],
    todos: [],
  });
  const bare = grid.calendarOnlyView({ enabled: true, events: [], fetchedAt: null, error: 'Flux illisible' }, week);
  assert.deepEqual(bare.calendar, {
    enabled: true,
    error: 'Flux illisible',
    fetchedAt: null,
    windowFrom: null,
    windowTo: null,
  });
  const off = grid.calendarOnlyView({ enabled: false, events, fetchedAt: null, error: null }, week);
  assert.deepEqual([off.calendar.enabled, off.meetings], [false, []]);
});

// ---- The grid

test('entries that overlap share the column in lanes, and those that touch do not', () => {
  const lanes = (spans) => grid.assignLanes(spans.map(([start, end]) => ({ start, end })));
  assert.deepEqual(lanes([]), []);
  assert.deepEqual(lanes([[9, 10]]), [{ lane: 0, lanes: 1 }]);
  assert.deepEqual(
    lanes([
      [9, 10],
      [10, 11],
    ]),
    [
      { lane: 0, lanes: 1 },
      { lane: 0, lanes: 1 },
    ],
  );
  assert.deepEqual(
    lanes([
      [9, 11],
      [10, 12],
    ]),
    [
      { lane: 0, lanes: 2 },
      { lane: 1, lanes: 2 },
    ],
  );
  // A chain: the third follows the first in its lane, and the three share the width of two lanes.
  assert.deepEqual(
    lanes([
      [9, 11],
      [10, 12],
      [11, 13],
    ]),
    [
      { lane: 0, lanes: 2 },
      { lane: 1, lanes: 2 },
      { lane: 0, lanes: 2 },
    ],
  );
  // Three at once, then one alone.
  assert.deepEqual(
    lanes([
      [9, 12],
      [9.5, 10],
      [9.5, 11],
      [14, 15],
    ]),
    [
      { lane: 0, lanes: 3 },
      { lane: 1, lanes: 3 },
      { lane: 2, lanes: 3 },
      { lane: 0, lanes: 1 },
    ],
  );
  // A lane freed inside a cluster is taken again.
  assert.deepEqual(
    lanes([
      [9, 12],
      [9, 10],
      [10, 11],
    ]),
    [
      { lane: 0, lanes: 2 },
      { lane: 1, lanes: 2 },
      { lane: 1, lanes: 2 },
    ],
  );
});

test('an entry that begins when a crowded cluster ends has the whole column again', () => {
  const lanes = (spans) => grid.assignLanes(spans.map(([start, end]) => ({ start, end })));
  assert.deepEqual(
    lanes([
      [9, 11],
      [9, 10],
      [11, 12],
    ]),
    [
      { lane: 0, lanes: 2 },
      { lane: 1, lanes: 2 },
      { lane: 0, lanes: 1 },
    ],
  );
});

const days = (mode = 'week') => period.periodOf(mode, at(12, 21));
const columns = (items, when = now, mode = 'week') => grid.gridDays(days(mode), items, when);

test('each day is a column of the week with its name, its date and what it holds', () => {
  const week = columns([]);
  assert.deepEqual(
    week.map((column) => [column.key, column.weekday, column.date, column.today, column.weekend]),
    [
      ['2026-12-21', 'Lun.', 21, true, false],
      ['2026-12-22', 'Mar.', 22, false, false],
      ['2026-12-23', 'Mer.', 23, false, false],
      ['2026-12-24', 'Jeu.', 24, false, false],
      ['2026-12-25', 'Ven.', 25, false, false],
      ['2026-12-26', 'Sam.', 26, false, true],
      ['2026-12-27', 'Dim.', 27, false, true],
    ],
  );
  assert.deepEqual(
    week.map((column) => [column.day, column.meetings, column.runs, column.blocks.length]),
    [21, 22, 23, 24, 25, 26, 27].map((day) => [at(12, day), 0, 0, 0]),
  );
  const single = columns([], now, 'day');
  assert.deepEqual(
    single.map((column) => column.key),
    ['2026-12-21'],
  );
  // The week before: nothing is today.
  assert.equal(
    grid.gridDays(period.periodOf('week', at(12, 14)), [], now).some((column) => column.today),
    false,
  );
});

test('a meeting sits where its hours are, in percent of the hours of the grid', () => {
  const item = grid.meetingItem(meeting('Revue', at(12, 21, 10), at(12, 21, 11, 30)), now);
  const [monday, tuesday] = columns([item]);
  assert.equal(tuesday.blocks.length, 0);
  assert.equal(monday.meetings, 1);
  assert.equal(monday.runs, 0);
  const [block] = monday.blocks;
  near(block.top, (60 / 660) * 100, 'top: one hour after 9 h');
  near(block.height, (90 / 660) * 100, 'height: an hour and a half');
  assert.deepEqual([block.lane, block.lanes, block.compact], [0, 1, false]);
  assert.equal(block.item, item);
  assert.deepEqual([monday.night, monday.evening], [[], []]);

  // Under 45 minutes there is room for the title only.
  const short = grid.meetingItem(meeting('Point', at(12, 22, 14), at(12, 22, 14, 30)), now);
  assert.equal(columns([short])[1].blocks[0].compact, true);
  const long = grid.meetingItem(meeting('Atelier', at(12, 22, 14), at(12, 22, 14, 45)), now);
  assert.equal(columns([long])[1].blocks[0].compact, false);
});

test('what falls before 9 h or after 20 h goes in the bands, what crosses their line is cut by it', () => {
  const items = [
    grid.runItem(run({ id: 'night', dueAt: at(12, 21, 2) }), scheduled(), null, now),
    grid.meetingItem(meeting('Du soir', at(12, 21, 21), at(12, 21, 22)), now),
    grid.meetingItem(meeting('Tôt', at(12, 21, 8), at(12, 21, 9)), now),
    grid.meetingItem(meeting('Dès 20 h', at(12, 21, 20), at(12, 21, 20, 30)), now),
    grid.meetingItem(meeting('Avant et dans la plage', at(12, 21, 8, 30), at(12, 21, 9, 30)), now),
    grid.meetingItem(meeting('Dans la plage et après', at(12, 21, 19, 30), at(12, 21, 21)), now),
  ].sort((a, b) => a.start - b.start);
  const [monday] = columns(items);
  assert.deepEqual(
    monday.night.map((item) => item.title),
    ['Sauvegarde', 'Tôt'],
  );
  assert.deepEqual(
    monday.evening.map((item) => item.title),
    ['Dès 20 h', 'Du soir'],
  );
  // What is drawn is what counts for the size: an hour-long meeting of which 30 minutes are in the hours is a short block.
  assert.deepEqual(
    monday.blocks.map((block) => [block.item.title, block.top, block.height, block.compact]),
    [
      ['Avant et dans la plage', 0, (30 / 660) * 100, true],
      ['Dans la plage et après', (630 / 660) * 100, (30 / 660) * 100, true],
    ],
  );
  // Each entry counts once in its day, whatever band or block it is in.
  assert.deepEqual([monday.meetings, monday.runs], [5, 1]);
});

test('a meeting over midnight shows on both days, and one that ends at midnight on its own day only', () => {
  const late = grid.meetingItem(meeting('Veillée', at(12, 21, 23), at(12, 22, 1)), now);
  const [monday, tuesday, wednesday] = columns([late]);
  assert.deepEqual([monday.evening.length, monday.meetings], [1, 1]);
  assert.deepEqual([tuesday.night.length, tuesday.meetings], [1, 1]);
  assert.deepEqual([wednesday.night.length, wednesday.meetings], [0, 0]);
  const midnight = grid.meetingItem(meeting('Jusqu’à minuit', at(12, 21, 23), at(12, 22)), now);
  const [first, second] = columns([midnight]);
  assert.deepEqual([first.evening.length, second.night.length, second.meetings], [1, 0, 0]);
  // One that begins at midnight belongs to the new day only.
  const dawn = grid.meetingItem(meeting('Dès minuit', at(12, 22), at(12, 22, 1)), now);
  const [before, after] = columns([dawn]);
  assert.deepEqual([before.night.length, before.evening.length, before.meetings], [0, 0, 0]);
  assert.deepEqual([after.night.length, after.meetings], [1, 1]);
});

test('a run that overlaps a meeting shares the column with it', () => {
  const items = grid.viewItems(
    {
      from: at(12, 21),
      to: at(12, 28),
      todos: [],
      meetings: [meeting('Revue', at(12, 21, 10), at(12, 21, 11))],
      items: [scheduled({ maxMinutes: 30 })],
      occurrences: [run({ id: 'a', dueAt: at(12, 21, 10) }), run({ id: 'b', dueAt: at(12, 21, 10, 45) })],
    },
    () => null,
    now,
  );
  const [monday] = columns(items);
  assert.deepEqual(
    monday.blocks.map((block) => [block.item.key.slice(0, 5), block.lane, block.lanes]),
    [
      ['run:a', 0, 2],
      ['meeti', 1, 2],
      ['run:b', 0, 2],
    ],
  );
});

test('today is the day of the date, not any day that has the same number', () => {
  const [november, december] = grid.gridDays({ days: [at(11, 21), at(12, 21)] }, [], now);
  assert.deepEqual([november.today, december.today], [false, true]);
});

test('the line of now falls in the column of today, within the hours of the grid only', () => {
  const nowTop = (when) => columns([], when).map((column) => column.nowTop);
  const at1030 = nowTop(at(12, 21, 10, 30));
  near(at1030[0], (90 / 660) * 100);
  assert.deepEqual(at1030.slice(1), [null, null, null, null, null, null]);
  assert.equal(nowTop(at(12, 21, 9))[0], 0, 'at 9 h the line is at the top');
  assert.equal(nowTop(at(12, 21, 8, 59))[0], null);
  near(nowTop(at(12, 21, 19, 59))[0], (659 / 660) * 100);
  assert.equal(nowTop(at(12, 21, 20))[0], null, '20 h is the end of the grid');
  assert.equal(nowTop(at(12, 22, 12))[0], null, 'tomorrow noon: today is not in this column');
  near(nowTop(at(12, 22, 12))[1], (180 / 660) * 100);
});

test('the hours of the grid are local hours on the days that the clocks change', () => {
  // Sunday 29 March 2026 has 23 hours: 10:00 is one hour after 9 h on the wall clock, not on the stopwatch.
  const spring = grid.meetingItem(meeting('Dimanche', at(3, 29, 10), at(3, 29, 11)), at(3, 23));
  const [sunday] = grid.gridDays(period.periodOf('day', at(3, 29)), [spring], at(3, 23)).slice(-1);
  near(sunday.blocks[0].top, (60 / 660) * 100);
  near(sunday.blocks[0].height, (60 / 660) * 100);
  // Sunday 25 October 2026 has 25 hours.
  const autumn = grid.meetingItem(meeting('Dimanche', at(10, 25, 10), at(10, 25, 11)), at(10, 20));
  const [october] = grid.gridDays(period.periodOf('day', at(10, 25)), [autumn], at(10, 20));
  near(october.blocks[0].top, (60 / 660) * 100);
  // The night of the 25-hour day holds an extra hour.
  const early = grid.runItem(run({ id: 'x', dueAt: at(10, 25, 3) }), scheduled(), null, at(10, 20));
  assert.equal(grid.gridDays(period.periodOf('day', at(10, 25)), [early], at(10, 20))[0].night.length, 1);
});

test('the widths of the columns, the counts under the day and the hour marks', () => {
  assert.equal(
    grid.gridColumns(columns([])),
    '3.4rem minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 0.55fr) minmax(0, 0.55fr)',
  );
  assert.equal(grid.gridColumns(columns([], now, 'day')), '3.4rem minmax(0, 1fr)');
  // A day of the week-end alone is not narrowed.
  const saturday = grid.gridDays(period.periodOf('day', at(12, 26)), [], now);
  assert.equal(grid.gridColumns(saturday), '3.4rem minmax(0, 1fr)');

  assert.equal(grid.dayCounts({ meetings: 0, runs: 0, todos: 0 }), '');
  assert.equal(grid.dayCounts({ meetings: 2, runs: 0, todos: 0 }), '2 réu.');
  assert.equal(grid.dayCounts({ meetings: 0, runs: 7, todos: 0 }), '7 exéc.');
  assert.equal(grid.dayCounts({ meetings: 0, runs: 0, todos: 1 }), '1 à faire');
  assert.equal(grid.dayCounts({ meetings: 2, runs: 7, todos: 0 }), '2 réu. · 7 exéc.');
  assert.equal(grid.dayCounts({ meetings: 2, runs: 7, todos: 3 }), '2 réu. · 7 exéc. · 3 à faire');
  assert.deepEqual(grid.dayCountParts({ meetings: 2, runs: 0, todos: 3 }), ['2 réu.', '3 à faire']);
  assert.deepEqual(grid.dayCountParts({ meetings: 0, runs: 0, todos: 0 }), []);

  const marks = grid.hourMarks();
  assert.deepEqual(
    marks.map((mark) => mark.hour),
    [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
  );
  assert.equal(marks[0].top, 0);
  near(marks[10].top, (600 / 660) * 100);
  assert.equal(grid.DAY_FROM_HOUR, 9);
  assert.equal(grid.DAY_TO_HOUR, 20);
});

// ---- The inspector of a run

test('what the inspector says of a run: when it is due, how it went, where it was moved from', () => {
  const done = run({
    status: 'succeeded',
    dueAt: at(12, 21, 9),
    originalDueAt: at(12, 20, 9),
    startedAt: at(12, 21, 9, 1),
    finishedAt: at(12, 21, 9, 15),
    sessionId: 's1',
    summary: 'Tout est sauvegardé',
    reason: '',
  });
  assert.deepEqual(grid.runFacts(done, scheduled(), 'Fournil', now), {
    title: 'Sauvegarde',
    kind: 'Modèle récurrent',
    project: 'Fournil',
    status: 'réussie',
    due: 'Aujourd’hui 09:00',
    movedFrom: 'Hier 09:00',
    started: 'Aujourd’hui 09:01',
    finished: 'Aujourd’hui 09:15',
    duration: '14 min',
    reason: null,
    summary: 'Tout est sauvegardé',
    sessionId: 's1',
    problem: null,
  });
  // A run that was not moved, or that was launched by hand, says nothing of an origin.
  assert.equal(grid.runFacts(run(), scheduled(), null, now).movedFrom, null);
  assert.equal(grid.runFacts(run({ originalDueAt: null }), scheduled(), null, now).movedFrom, null);
  const waiting = grid.runFacts(
    run({ status: 'waiting-confirm', dueAt: at(12, 24, 9) }),
    scheduled({ kind: 'task' }),
    null,
    now,
  );
  assert.deepEqual(
    [waiting.kind, waiting.status, waiting.due, waiting.started, waiting.finished, waiting.duration, waiting.sessionId],
    ['Tâche planifiée', 'en attente de confirmation', 'Jeudi 24 décembre 09:00', null, null, null, null],
  );
  assert.equal(grid.runFacts(run(), scheduled({ kind: 'epic' }), null, now).kind, 'Epic planifié');
  const failed = grid.runFacts(run({ status: 'failed', reason: 'Délai dépassé', summary: '' }), scheduled(), null, now);
  assert.deepEqual([failed.reason, failed.summary], ['Délai dépassé', null], 'an empty summary is none');
  // A run that is going on has begun and not ended: no end, no duration.
  const going = grid.runFacts(run({ status: 'running', startedAt: at(12, 21, 10) }), scheduled(), null, now);
  assert.deepEqual([going.started, going.finished, going.duration], ['Aujourd’hui 10:00', null, null]);
  // An item that is gone, or that no version reads.
  const orphan = grid.runFacts(run(), null, null, now);
  assert.deepEqual([orphan.title, orphan.kind, orphan.problem], ['Élément planifié', null, null]);
  assert.equal(
    grid.runFacts(run(), scheduled({ problem: 'récurrence illisible' }), null, now).problem,
    'récurrence illisible',
  );
});

// ---- What the screen says of its reading

const reading = (view, patch = {}) => ({ view, planningUnavailable: false, failure: null, ...patch });
const calendarOf = (patch = {}) => ({
  enabled: true,
  error: null,
  fetchedAt: at(12, 21, 9, 58),
  windowFrom: at(12, 1),
  windowTo: at(1, 4, 0, 0, 2027),
  ...patch,
});
const viewOf = (calendar, patch = {}) => ({
  from: 0,
  to: 0,
  calendar,
  meetings: [],
  items: [],
  occurrences: [],
  truncated: [],
  todos: [],
  ...patch,
});
const week = () => period.periodOf('week', at(12, 21));

test('a reading that is fine says nothing; one that is not says why, and what is still shown', () => {
  assert.deepEqual(notes.readingNotes(reading(viewOf(calendarOf())), week()), []);
  assert.deepEqual(notes.readingNotes(reading(null), week()), []);

  const shown = viewOf(calendarOf(), { meetings: [meeting('Revue', at(12, 21, 10), at(12, 21, 11))] });
  assert.deepEqual(notes.readingNotes(reading(shown, { failure: 'Délai dépassé' }), week()), [
    {
      error: true,
      text: 'Lecture de l’agenda impossible : Délai dépassé',
      detail: 'Ce que la grille montre est la dernière lecture réussie.',
    },
  ]);
  // Nothing to keep: the note does not claim that something is shown.
  assert.deepEqual(notes.readingNotes(reading(viewOf(calendarOf()), { failure: 'Délai dépassé' }), week()), [
    { error: true, text: 'Lecture de l’agenda impossible : Délai dépassé' },
  ]);
  const runsOnly = viewOf(calendarOf(), { occurrences: [run()] });
  assert.equal(notes.readingNotes(reading(runsOnly, { failure: 'x' }), week())[0].detail?.length > 0, true);
  assert.deepEqual(notes.readingNotes(reading(null, { failure: 'Connexion refusée' }), week()), [
    { error: true, text: 'Lecture de l’agenda impossible : Connexion refusée' },
  ]);

  // The feed of the machine failed: its meetings are those of the last good read.
  const feed = viewOf(calendarOf({ error: 'Flux illisible' }), {
    meetings: [meeting('Revue', at(12, 21, 10), at(12, 21, 11))],
  });
  assert.deepEqual(notes.readingNotes(reading(feed), week()), [
    {
      error: true,
      text: 'Lecture du calendrier Outlook impossible : Flux illisible',
      detail: 'Les réunions affichées sont celles de la dernière lecture réussie, à 09:58.',
    },
  ]);
  assert.deepEqual(notes.readingNotes(reading(viewOf(calendarOf({ error: 'Flux illisible' }))), week()), [
    { error: true, text: 'Lecture du calendrier Outlook impossible : Flux illisible' },
  ]);
  assert.deepEqual(
    notes.readingNotes(
      reading(viewOf(calendarOf({ error: 'Flux illisible', fetchedAt: null }), { meetings: feed.meetings })),
      week(),
    ),
    [{ error: true, text: 'Lecture du calendrier Outlook impossible : Flux illisible' }],
  );
  // The reading that failed after the machine reported its own error is the news: the older error is not said.
  assert.deepEqual(
    notes.readingNotes(reading(feed, { failure: 'Délai dépassé' }), week()).map((note) => note.text),
    ['Lecture de l’agenda impossible : Délai dépassé'],
  );
});

test('the screen says when there is no calendar, no planner, or too many occurrences', () => {
  assert.deepEqual(notes.readingNotes(reading(viewOf(calendarOf({ enabled: false, fetchedAt: null }))), week()), [
    { error: false, text: 'Aucun agenda Outlook n’est configuré sur cette machine (CEREBRO_CALENDAR_ICS_URL).' },
  ]);
  assert.deepEqual(notes.readingNotes(reading(viewOf(calendarOf({ fetchedAt: null }))), week()), [
    { error: false, text: 'L’agenda Outlook de la machine n’a pas encore été lu.' },
  ]);
  const planner = notes.readingNotes(reading(viewOf(calendarOf()), { planningUnavailable: true }), week());
  assert.deepEqual(planner, [
    { error: false, text: 'Planification indisponible sur cette machine : seules les réunions s’affichent.' },
  ]);
  assert.deepEqual(
    notes.readingNotes(reading(viewOf(calendarOf(), { truncated: ['i1'] })), week()).map((note) => note.text),
    ['1 élément a plus de 500 exécutions sur la période : les suivantes ne s’affichent pas.'],
  );
  assert.deepEqual(
    notes
      .readingNotes(reading(viewOf(calendarOf(), { truncated: ['i1', 'i2', 'i3'] })), week())
      .map((note) => note.text),
    ['3 éléments ont plus de 500 exécutions sur la période : les suivantes ne s’affichent pas.'],
  );
});

test('a period beyond the window of the read is told: no meeting there does not mean none exists', () => {
  const view = (patch) => viewOf(calendarOf(patch));
  const said = (calendar, mode, day) => notes.windowNote(calendar, period.periodOf(mode, day));
  assert.equal(said(calendarOf(), 'week', at(12, 21)), null);
  // The window ends on 4 January 2027 (excluded): the week of 4 January is out, the one before is in.
  assert.equal(said(calendarOf(), 'week', at(12, 30)), null);
  assert.equal(
    said(calendarOf(), 'week', at(1, 4, 0, 0, 2027)),
    'Les réunions ne sont lues que du 1 décembre 2026 au 3 janvier 2027 : hors de cette plage, la grille n’en montre aucune.',
  );
  assert.equal(
    said(calendarOf(), 'week', at(11, 25)),
    'Les réunions ne sont lues que du 1 décembre 2026 au 3 janvier 2027 : hors de cette plage, la grille n’en montre aucune.',
  );
  assert.equal(said(calendarOf(), 'day', at(12, 1)), null, 'the first day of the window');
  assert.equal(said(calendarOf(), 'day', at(11, 30)) === null, false, 'the day before it');
  assert.equal(said(calendarOf(), 'day', at(1, 3, 12, 0, 2027)), null, 'the last day of the window');
  assert.equal(said(calendarOf(), 'day', at(1, 4, 12, 0, 2027)) === null, false, 'the day after it');
  // A machine that gives one bound only: the other side is open.
  assert.equal(
    said(calendarOf({ windowFrom: null }), 'week', at(2, 1, 0, 0, 2027)),
    'Les réunions ne sont lues que jusqu’au 3 janvier 2027 : hors de cette plage, la grille n’en montre aucune.',
  );
  assert.equal(said(calendarOf({ windowFrom: null }), 'week', at(11, 2)), null);
  assert.equal(
    said(calendarOf({ windowTo: null }), 'week', at(11, 2)),
    'Les réunions ne sont lues que depuis le 1 décembre 2026 : hors de cette plage, la grille n’en montre aucune.',
  );
  assert.equal(said(calendarOf({ windowTo: null }), 'week', at(2, 1, 0, 0, 2027)), null);
  assert.equal(said(calendarOf({ windowFrom: null, windowTo: null }), 'week', at(2, 1, 0, 0, 2027)), null);
  // The note comes with the others, and only for a calendar that is read.
  assert.deepEqual(
    notes.readingNotes(reading(view({})), period.periodOf('week', at(2, 1, 0, 0, 2027))).map((note) => note.error),
    [false],
  );
  assert.deepEqual(
    notes
      .readingNotes(reading(view({ enabled: false })), period.periodOf('week', at(2, 1, 0, 0, 2027)))
      .map((note) => note.text),
    ['Aucun agenda Outlook n’est configuré sur cette machine (CEREBRO_CALENDAR_ICS_URL).'],
  );
});

// ---- The month and the list [SPEC-AG-6]

const todo = (patch = {}) => ({
  id: 't1',
  text: 'Appeler le fournisseur',
  done: false,
  createdAt: 0,
  updatedAt: 0,
  plannedAt: at(12, 21, 14),
  plannedMinutes: 30,
  ...patch,
});
const session = (patch = {}) => ({
  id: 's1',
  projectId: 'p1',
  agent: 'claude',
  model: null,
  title: 'Corriger le bug',
  status: 'idle',
  createdAt: at(12, 21, 9),
  updatedAt: at(12, 21, 11),
  epic: null,
  ...patch,
});
const keysOf = (items) => items.map((item) => item.key);

test('a month is its whole weeks, from the Monday before its first day to the Sunday after its last', () => {
  const december = period.periodOf('month', at(12, 21, 15));
  assert.equal(december.mode, 'month');
  assert.equal(december.anchor, at(12, 21));
  assert.deepEqual([december.from, december.to, december.days.length], [at(11, 30), at(1, 4, 0, 0, 2027), 35]);
  assert.deepEqual([december.days[0], december.days[34]], [at(11, 30), at(1, 3, 0, 0, 2027)]);
  // February 2027 begins on a Monday and ends on a Sunday: four weeks, no day of another month.
  const february = period.periodOf('month', at(2, 10, 0, 0, 2027));
  assert.deepEqual(
    [february.from, february.to, february.days.length],
    [at(2, 1, 0, 0, 2027), at(3, 1, 0, 0, 2027), 28],
  );
  // August 2026 begins on a Saturday and ends on a Monday: six weeks.
  const august = period.periodOf('month', at(8, 15));
  assert.deepEqual([august.from, august.to, august.days.length], [at(7, 27), at(9, 7), 42]);
  // The clocks go back in October: every day is still a local midnight.
  const october = period.periodOf('month', at(10, 25));
  assert.deepEqual([october.from, october.to, october.days.length], [at(9, 28), at(11, 2), 35]);
  assert.ok(october.days.every((day) => new Date(day).getHours() === 0));
  // A month fits what one reading answers.
  assert.ok(august.days.length <= 62);
  // The list is the week.
  const list = period.periodOf('list', at(12, 23));
  assert.deepEqual([list.mode, list.from, list.to, list.days.length], ['list', at(12, 21), at(12, 28), 7]);
});

test('the arrows move a month on the same day, or on the last day of a shorter month', () => {
  assert.equal(period.shiftAnchor('month', at(12, 21), 1), at(1, 21, 0, 0, 2027));
  assert.equal(period.shiftAnchor('month', at(12, 21), -1), at(11, 21));
  assert.equal(period.shiftAnchor('month', at(1, 31), 1), at(2, 28));
  assert.equal(period.shiftAnchor('month', at(3, 31), -1), at(2, 28));
  assert.equal(period.shiftAnchor('month', at(1, 31, 0, 0, 2028), 1), at(2, 29, 0, 0, 2028));
  assert.equal(period.shiftAnchor('month', at(1, 15, 9), -1), at(12, 15, 0, 0, 2025));
  assert.equal(period.shiftAnchor('list', at(12, 21), 1), at(12, 28));
  assert.equal(period.shiftAnchor('list', at(12, 21), -1), at(12, 14));
  assert.equal(period.addMonths(at(12, 21, 15), 2), at(2, 21, 0, 0, 2027));
  assert.equal(period.addMonths(at(12, 21), 0), at(12, 21));
  assert.equal(period.startOfMonth(at(12, 21, 15)), at(12, 1));
  assert.ok(period.sameMonth(at(12, 1), at(12, 31, 23)));
  assert.ok(!period.sameMonth(at(12, 31), at(1, 1, 0, 0, 2027)));
  assert.ok(!period.sameMonth(at(12, 21), at(12, 21, 0, 0, 2025)), 'the same month of another year is not the month');
});

test('the month has a title and no week number; the list has those of its week', () => {
  const month = period.periodOf('month', at(12, 21));
  assert.equal(period.periodTitle(month), 'décembre 2026');
  assert.equal(period.periodWeek(month), null);
  // The title is the month of the day, not the one of the first day of the grid (30 November).
  assert.equal(period.periodTitle(period.periodOf('month', at(12, 2))), 'décembre 2026');
  assert.equal(period.periodTitle(period.periodOf('month', at(1, 31, 0, 0, 2027))), 'janvier 2027');
  assert.equal(period.monthTitle(at(1, 15, 0, 0, 2027)), 'Janvier 2027');
  const list = period.periodOf('list', at(12, 17));
  assert.equal(period.periodTitle(list), '14 – 20 décembre 2026');
  assert.equal(period.periodWeek(list), 'semaine 51');
});

test('a placed to-do item lasts what it was given, a quarter of an hour at least, and fades once done or over', () => {
  const item = grid.todoItem(todo(), now);
  assert.deepEqual(
    [item.key, item.title, item.tone, item.at, item.start, item.end],
    ['todo:t1', 'Appeler le fournisseur', 'todo', '14:00', at(12, 21, 14), at(12, 21, 14, 30)],
  );
  assert.equal(item.label, 'À faire 14:00–14:30 : Appeler le fournisseur');
  assert.equal(item.meta, '14:00–14:30');
  assert.equal(item.source.kind, 'todo');
  assert.equal(item.past, false);
  assert.equal(grid.todoKey({ id: 'x' }), 'todo:x');
  // No length given: the default of the machine, 30 minutes.
  assert.equal(grid.todoItem(todo({ plannedMinutes: null }), now).end, at(12, 21, 14, 30));
  // Five minutes are drawn as a quarter of an hour and said as five.
  const short = grid.todoItem(todo({ plannedMinutes: 5 }), now);
  assert.deepEqual([short.end, short.meta], [at(12, 21, 14, 15), '14:00–14:05']);
  // Done: faded, with a tick.
  const done = grid.todoItem(todo({ done: true }), now);
  assert.deepEqual(
    [done.past, done.meta, done.label],
    [true, '14:00–14:30 ✓', 'À faire 14:00–14:30 : Appeler le fournisseur, fait'],
  );
  // Over without being done: faded too; still going on: not.
  assert.equal(grid.todoItem(todo({ plannedAt: at(12, 21, 9) }), now).past, true);
  assert.equal(grid.todoItem(todo({ plannedAt: at(12, 21, 10, 10) }), now).past, false);
  assert.equal(grid.todoItem(todo({ plannedAt: at(12, 21, 10) }), now).past, true, 'it ends at the minute of now');
  assert.equal(grid.isPlaced(todo()), true);
  assert.equal(grid.isPlaced(todo({ plannedAt: null })), false);
  const old = todo();
  delete old.plannedAt;
  assert.equal(grid.isPlaced(old), false, 'a machine older than lot 6 sends no placement');
});

test('a session of no item runs from its start to its last activity, and is over once it has exited', () => {
  const item = grid.sessionItem(session(), 'Fournil');
  assert.deepEqual(
    [item.key, item.title, item.tone, item.at, item.start, item.end],
    ['session:s1', 'Corriger le bug', 'session', '09:00', at(12, 21, 9), at(12, 21, 11)],
  );
  assert.equal(item.label, 'Session 09:00–11:00 : Corriger le bug, inactif');
  assert.equal(item.meta, 'Fournil · claude · inactif');
  assert.equal(item.source.kind, 'session');
  assert.equal(grid.sessionKey({ id: 'x' }), 'session:x');
  assert.equal(grid.sessionItem(session(), null).meta, 'claude · inactif');
  assert.equal(grid.sessionItem(session({ status: 'exited' }), null).past, true);
  for (const status of ['starting', 'running', 'waiting', 'idle'])
    assert.equal(grid.sessionItem(session({ status }), null).past, false, status);
  // Just begun: a quarter of an hour is drawn.
  const begun = grid.sessionItem(session({ createdAt: at(12, 21, 10), updatedAt: at(12, 21, 10) }), null);
  assert.equal(begun.end, at(12, 21, 10, 15));
  assert.equal(grid.sessionItem(session({ title: '   ' }), null).title, 'Session sans titre');
});

test('the reading holds the placed to-do items and the sessions that no run started, those of the period', () => {
  const view = {
    from: at(12, 21),
    to: at(12, 28),
    meetings: [],
    items: [scheduled()],
    occurrences: [run({ id: 'r1', sessionId: 's-run', dueAt: at(12, 21, 11) })],
    todos: [
      todo(),
      todo({ id: 't2', plannedAt: null, plannedMinutes: null }),
      todo({ id: 't3', plannedAt: undefined }),
    ],
  };
  const sessions = [
    session({ id: 's-run' }),
    session({ id: 's-in', createdAt: at(12, 22, 9), updatedAt: at(12, 22, 10) }),
    session({ id: 's-before', createdAt: at(12, 19, 9), updatedAt: at(12, 20, 10) }),
    session({ id: 's-over', createdAt: at(12, 20, 9), updatedAt: at(12, 22, 10) }),
    session({ id: 's-after', createdAt: at(12, 28), updatedAt: at(12, 28, 2) }),
    session({ id: 's-touch', createdAt: at(12, 20, 22), updatedAt: at(12, 21) }),
    session({ id: 's-edge', createdAt: at(12, 27, 23, 59), updatedAt: at(12, 27, 23, 59) }),
    // Over before the period, but drawn a quarter of an hour at least: it still reaches into the period.
    session({ id: 's-short', createdAt: at(12, 20, 23, 55), updatedAt: at(12, 20, 23, 56) }),
  ];
  const asked = [];
  const items = grid.viewItems(
    view,
    (id) => {
      asked.push(id);
      return 'Fournil';
    },
    now,
    sessions,
  );
  assert.deepEqual(keysOf(items), [
    'session:s-over',
    'session:s-short',
    'run:r1',
    'todo:t1',
    'session:s-in',
    'session:s-edge',
  ]);
  assert.equal(items[0].meta, 'Fournil · claude · inactif', 'a session says its project');
  assert.ok(asked.includes('p1'), 'the project of a session is asked for');
  // Without sessions: what the reading holds.
  assert.deepEqual(keysOf(grid.viewItems(view, () => null, now)), ['run:r1', 'todo:t1']);
});

test('each entry belongs to one filter, and « Passées » hides what is over', () => {
  const daily = { kind: 'daily', time: '09:00', end: null };
  const once = { kind: 'once', at: at(12, 21, 14) };
  const recurring = grid.runItem(run({ id: 'a' }), scheduled({ recurrence: daily }), null, now);
  const single = grid.runItem(run({ id: 'b' }), scheduled({ recurrence: once }), null, now);
  const orphan = grid.runItem(run({ id: 'c', itemId: 'x' }), null, null, now);
  const broken = grid.runItem(run({ id: 'd' }), scheduled({ recurrence: null, problem: 'illisible' }), null, now);
  const over = grid.runItem(run({ id: 'e', status: 'succeeded' }), scheduled({ recurrence: daily }), null, now);
  const talk = grid.meetingItem(meeting('Revue', at(12, 21, 10), at(12, 21, 11)), now);
  const chore = grid.todoItem(todo(), now);
  const live = grid.sessionItem(session(), null);
  assert.deepEqual([recurring, single, orphan, broken, talk, chore, live].map(grid.filterOf), [
    'recurring',
    'once',
    'once',
    'once',
    'meetings',
    'once',
    'unplanned',
  ]);
  assert.deepEqual(
    grid.FILTER_OPTIONS.map((option) => [option.value, option.label]),
    [
      ['meetings', 'Réunions Outlook'],
      ['recurring', 'Récurrentes'],
      ['once', 'Ponctuelles'],
      ['unplanned', 'Non planifiées'],
      ['past', 'Passées'],
    ],
  );
  assert.ok(grid.FILTER_OPTIONS.every((option) => option.title.length > 10));
  assert.deepEqual([...grid.ALL_FILTERS], ['meetings', 'recurring', 'once', 'unplanned', 'past']);

  const items = [recurring, single, over, talk, chore, live];
  assert.deepEqual(keysOf(grid.filterItems(items, grid.ALL_FILTERS)), keysOf(items));
  assert.deepEqual(keysOf(grid.filterItems(items, new Set(['recurring', 'past']))), [recurring.key, over.key]);
  assert.deepEqual(keysOf(grid.filterItems(items, new Set(['meetings']))), [talk.key]);
  assert.deepEqual(keysOf(grid.filterItems(items, new Set(['once', 'unplanned']))), [single.key, chore.key, live.key]);
  // « Passées » off: what is over goes, whatever its kind.
  assert.deepEqual(keysOf(grid.filterItems(items, new Set(['meetings', 'recurring', 'once', 'unplanned']))), [
    recurring.key,
    single.key,
    talk.key,
    chore.key,
    live.key,
  ]);
  assert.deepEqual(grid.filterItems(items, new Set()), []);
  assert.deepEqual(grid.filterItems(items, new Set(['past'])), []);
  // [SPEC-AG-6] The chips of the bar say how many entries each filter would show: past ones included, whatever is on.
  assert.deepEqual(grid.filterCounts(items), { meetings: 1, recurring: 2, once: 2, unplanned: 1 });
  assert.deepEqual(grid.filterCounts([]), { meetings: 0, recurring: 0, once: 0, unplanned: 0 });
});

test('the sessions take a strip of their own beside the blocks, and the to-do items are counted apart', () => {
  const items = [
    grid.sessionItem(session({ id: 'a', createdAt: at(12, 21, 9), updatedAt: at(12, 21, 12) }), null),
    grid.meetingItem(meeting('Revue', at(12, 21, 10), at(12, 21, 11)), now),
    grid.sessionItem(session({ id: 'b', createdAt: at(12, 21, 10), updatedAt: at(12, 21, 11) }), null),
    grid.todoItem(todo({ plannedAt: at(12, 21, 10, 15) }), now),
  ];
  const [monday, tuesday] = columns(items);
  assert.deepEqual([monday.meetings, monday.runs, monday.todos, monday.sided], [1, 2, 1, true]);
  assert.deepEqual([tuesday.meetings, tuesday.runs, tuesday.todos, tuesday.sided], [0, 0, 0, false]);
  const laneOf = (prefix) => {
    const block = monday.blocks.find((candidate) => candidate.item.key.startsWith(prefix));
    return [block.side, block.lane, block.lanes];
  };
  assert.deepEqual(laneOf('session:a'), [true, 0, 2]);
  assert.deepEqual(laneOf('session:b'), [true, 1, 2]);
  assert.deepEqual(laneOf('meeting:'), [false, 0, 2]);
  assert.deepEqual(laneOf('todo:'), [false, 1, 2]);
  assert.equal(monday.blocks.length, 4);
  // A column without a session has none to leave room for.
  const quiet = columns([grid.meetingItem(meeting('Revue', at(12, 22, 10), at(12, 22, 11)), now)])[1];
  assert.deepEqual([quiet.sided, quiet.blocks[0].side], [false, false]);
  // A session that only runs in the night is a chip, and is counted.
  const late = columns([grid.sessionItem(session({ createdAt: at(12, 22, 1), updatedAt: at(12, 22, 3) }), null)])[1];
  assert.deepEqual([late.night.length, late.blocks.length, late.sided, late.runs], [1, 0, false, 1]);
});

test('a block sits in its lane among those that share its area, the strip of the sessions at the right', () => {
  assert.equal(grid.SIDE_PERCENT, 20);
  assert.deepEqual(grid.blockBox({ lane: 0, lanes: 1, side: false }, false), { left: 0, width: 100 });
  assert.deepEqual(grid.blockBox({ lane: 1, lanes: 2, side: false }, false), { left: 50, width: 50 });
  assert.deepEqual(grid.blockBox({ lane: 0, lanes: 1, side: false }, true), { left: 0, width: 80 });
  assert.deepEqual(grid.blockBox({ lane: 1, lanes: 2, side: false }, true), { left: 40, width: 40 });
  assert.deepEqual(grid.blockBox({ lane: 0, lanes: 1, side: true }, true), { left: 80, width: 20 });
  assert.deepEqual(grid.blockBox({ lane: 1, lanes: 2, side: true }, true), { left: 90, width: 10 });
});

test('the list groups the entries by day in time order, and leaves out the days that hold none', () => {
  const week = period.periodOf('week', at(12, 21));
  const items = [
    grid.sessionItem(session({ id: 'old', createdAt: at(12, 19, 10), updatedAt: at(12, 21, 10) }), null),
    grid.meetingItem(meeting('Revue', at(12, 21, 9), at(12, 21, 10)), now),
    grid.todoItem(todo({ plannedAt: at(12, 23, 14) }), now),
    grid.meetingItem(meeting('Tard', at(12, 27, 23), at(12, 28, 1)), now),
  ];
  const days = grid.listDays(week, items, now);
  assert.deepEqual(
    days.map((day) => [day.key, day.title, day.today, day.items.map((item) => item.title)]),
    [
      ['2026-12-21', 'Lundi 21 décembre', true, ['Corriger le bug', 'Revue']],
      ['2026-12-23', 'Mercredi 23 décembre', false, ['Appeler le fournisseur']],
      ['2026-12-27', 'Dimanche 27 décembre', false, ['Tard']],
    ],
  );
  assert.deepEqual(
    days.map((day) => day.day),
    [at(12, 21), at(12, 23), at(12, 27)],
  );
  assert.deepEqual(grid.listDays(week, [], now), []);
  assert.equal(grid.dayTitle(at(12, 24)), 'Jeudi 24 décembre');
  // Another day is today: nothing is marked.
  assert.ok(grid.listDays(week, items, at(12, 30)).every((day) => !day.today));
});

test('what the inspector says of a placed to-do item and of a session', () => {
  assert.deepEqual(grid.todoFacts(todo(), now), {
    text: 'Appeler le fournisseur',
    day: 'Aujourd’hui',
    hours: '14:00–14:30',
    duration: '30 min',
    state: 'À faire',
  });
  assert.deepEqual(grid.todoFacts(todo({ done: true, plannedMinutes: 90, plannedAt: at(12, 22, 9) }), now), {
    text: 'Appeler le fournisseur',
    day: 'Demain',
    hours: '09:00–10:30',
    duration: '1 h 30',
    state: 'Fait',
  });
  assert.equal(grid.todoFacts(todo({ plannedMinutes: null }), now).duration, '30 min');

  assert.deepEqual(
    grid.sessionFacts(
      session({ model: 'sonnet', epic: { id: 'e1', title: 'Refonte du four' }, updatedAt: at(12, 21, 10, 15) }),
      'Fournil',
      now,
    ),
    {
      title: 'Corriger le bug',
      project: 'Fournil',
      agent: 'claude',
      model: 'sonnet',
      state: 'Inactif',
      epic: 'Refonte du four',
      started: 'Aujourd’hui 09:00',
      lastActivity: 'Aujourd’hui 10:15',
      duration: '1 h 15',
      id: 's1',
    },
  );
  const bare = grid.sessionFacts(session({ title: '', status: 'exited', updatedAt: at(12, 20, 9) }), null, now);
  assert.deepEqual(
    [bare.title, bare.project, bare.model, bare.epic, bare.state, bare.duration],
    ['Session sans titre', null, null, null, 'Terminé', '0 min'],
  );
});

test('[SPEC-AG-6] the session of a run that went on past midnight is that run on the next day, not « non planifiée »', () => {
  const left = at(12, 21, 23, 50);
  const night = run({
    id: 'r-night',
    dueAt: left,
    originalDueAt: left,
    status: 'running',
    sessionId: 's-night',
    startedAt: left,
  });
  const view = {
    from: at(12, 22),
    to: at(12, 23),
    meetings: [],
    items: [scheduled()],
    occurrences: [night],
    todos: [],
  };
  const sessions = [session({ id: 's-night', createdAt: left, updatedAt: at(12, 22, 0, 40) })];
  assert.deepEqual(keysOf(grid.viewItems(view, () => null, at(12, 22, 1), sessions)), ['run:r-night']);
  // Without the run in the reading, the session would be listed alone, as it was before.
  assert.deepEqual(keysOf(grid.viewItems({ ...view, occurrences: [] }, () => null, at(12, 22, 1), sessions)), [
    'session:s-night',
  ]);
});

test('[SPEC-AG-6] the run of a task or an epic names the project of that task or epic on the grid', () => {
  const view = {
    from: at(12, 21),
    to: at(12, 28),
    meetings: [],
    items: [
      scheduled({ id: 'task', kind: 'task', projectId: null, ownerProjectId: 'p1' }),
      scheduled({ id: 'old', kind: 'task', projectId: 'p1' }),
      scheduled({ id: 'free', kind: 'template', projectId: null }),
    ],
    occurrences: [
      run({ id: 'r1', itemId: 'task', dueAt: at(12, 21, 10), originalDueAt: at(12, 21, 10) }),
      run({ id: 'r2', itemId: 'old', dueAt: at(12, 21, 11), originalDueAt: at(12, 21, 11) }),
      run({ id: 'r3', itemId: 'free', dueAt: at(12, 21, 12), originalDueAt: at(12, 21, 12) }),
    ],
    todos: [],
  };
  const metas = grid.viewItems(view, (id) => (id === 'p1' ? 'Fournil' : null), at(12, 21, 8)).map((item) => item.meta);
  assert.deepEqual(
    metas.map((meta) => meta.startsWith('Fournil')),
    [true, true, false],
  );
});
