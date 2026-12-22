import assert from 'node:assert/strict';
import { test } from 'node:test';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import * as grid from '../web/src/agenda/grid-model.ts';
import * as period from '../web/src/agenda/period.ts';
import * as side from '../web/src/agenda/side-model.ts';

// [SPEC-AG-6] What the left column of the Agenda screen says: the mini-calendar, the Outlook feed, the recurring models,
// what comes next, what was not launched and the to-do list. All of it comes from the readings, by plain functions.

const at = (month, day, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
// Monday 21 December 2026, 10:30.
const now = at(12, 21, 10, 30);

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
  recurrence: { kind: 'daily', time: '09:00', end: null },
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
const meeting = (title, start, end) => ({ title, start, end });
const runItem = (patch, item = scheduled(), project = 'Fournil') => grid.runItem(run(patch), item, project, now);
const todo = (patch = {}) => ({
  id: 't1',
  text: 'Appeler le fournisseur',
  done: false,
  createdAt: 0,
  updatedAt: 0,
  plannedAt: null,
  plannedMinutes: null,
  ...patch,
});

test('the left column reads the last week and the next three days, whatever the screen shows', () => {
  assert.deepEqual(side.contextPeriod(now), { from: at(12, 14), to: at(12, 24) });
  assert.deepEqual(side.contextPeriod(at(12, 21, 23, 59)), { from: at(12, 14), to: at(12, 24) });
  // Across the change of the clocks the bounds stay local midnights.
  assert.deepEqual(side.contextPeriod(at(3, 30, 12)), { from: at(3, 23), to: at(4, 2) });
  assert.deepEqual([side.MISSED_DAYS, side.UPCOMING_DAYS, side.UPCOMING_LIMIT], [7, 3, 8]);
});

test('the mini-calendar is the month in whole weeks, with today and the period of the screen marked', () => {
  const week = period.periodOf('week', at(12, 23));
  const month = side.miniMonth(at(12, 15), week, now);
  assert.equal(month.title, 'Décembre 2026');
  assert.deepEqual(month.weekdays, ['L', 'M', 'M', 'J', 'V', 'S', 'D']);
  assert.equal(month.days.length, 35);
  assert.deepEqual([month.days[0].day, month.days[0].date, month.days[34].day], [at(11, 30), 30, at(1, 3, 0, 0, 2027)]);
  const flags = (day) => {
    const cell = month.days.find((candidate) => candidate.day === day);
    return [cell.inMonth, cell.today, cell.inPeriod];
  };
  assert.deepEqual(flags(at(11, 30)), [false, false, false]);
  assert.deepEqual(flags(at(12, 1)), [true, false, false]);
  assert.deepEqual(flags(at(12, 20)), [true, false, false]);
  assert.deepEqual(flags(at(12, 21)), [true, true, true]);
  assert.deepEqual(flags(at(12, 27)), [true, false, true]);
  assert.deepEqual(flags(at(12, 28)), [true, false, false]);
  assert.deepEqual(flags(at(1, 3, 0, 0, 2027)), [false, false, false]);
  // Another month, browsed from the arrows: today is not in it, the week of the screen is only where it falls.
  const january = side.miniMonth(at(1, 10, 0, 0, 2027), week, now);
  assert.equal(january.title, 'Janvier 2027');
  assert.ok(january.days.every((day) => !day.today));
  assert.deepEqual(
    january.days.filter((day) => day.inPeriod),
    [],
    'the week of 21 December does not reach the grid of January',
  );
  // Today is the day of the date, not any day that has the same number.
  const other = side.miniMonth(at(11, 15), week, at(12, 21, 9));
  assert.ok(other.days.every((day) => !day.today));
  // The day of the screen alone.
  const day = side.miniMonth(at(12, 15), period.periodOf('day', at(12, 9)), now);
  assert.deepEqual(
    day.days.filter((cell) => cell.inPeriod).map((cell) => cell.date),
    [9],
  );
});

test('a recurrence is said in words, with its end', () => {
  assert.equal(side.recurrenceLabel(null), 'Illisible');
  assert.equal(side.recurrenceLabel({ kind: 'once', at: at(12, 24, 14, 30) }), 'Une fois, le 24/12/2026 à 14:30');
  assert.equal(side.recurrenceLabel({ kind: 'daily', time: '09:00', end: null }), 'Tous les jours à 09:00');
  assert.equal(
    side.recurrenceLabel({ kind: 'daily', time: '09:00', end: '2026-12-31' }),
    'Tous les jours à 09:00, jusqu’au 31/12/2026',
  );
  assert.equal(side.recurrenceLabel({ kind: 'weekdays', time: '11:30', end: null }), 'Jours ouvrés à 11:30');
  assert.equal(
    side.recurrenceLabel({ kind: 'weekly', time: '14:00', days: [1, 3], end: null }),
    'Chaque lun., mer. à 14:00',
  );
  assert.equal(
    side.recurrenceLabel({ kind: 'weekly', time: '08:15', days: [5, 6, 7], end: '2027-01-15' }),
    'Chaque ven., sam., dim. à 08:15, jusqu’au 15/01/2027',
  );
  assert.equal(side.recurrenceLabel({ kind: 'cron', expression: '*/5 * * * *', end: null }), 'Cron */5 * * * *');
  assert.equal(
    side.recurrenceLabel({ kind: 'cron', expression: '0 9 * * 1', end: '2026-12-31' }),
    'Cron 0 9 * * 1, jusqu’au 31/12/2026',
  );
});

test('the Outlook feed says how it stands: not read, not set, failing, not read yet, read', () => {
  assert.deepEqual(side.feedState(null), { text: 'lecture…', problem: false, title: null });
  const calendar = (patch) => ({
    enabled: true,
    error: null,
    fetchedAt: at(12, 21, 9, 58),
    windowFrom: 0,
    windowTo: 1,
    ...patch,
  });
  assert.deepEqual(side.feedState(calendar({})), { text: 'lu à 09:58', problem: false, title: null });
  assert.deepEqual(side.feedState(calendar({ fetchedAt: null })), {
    text: 'pas encore lu',
    problem: false,
    title: null,
  });
  assert.deepEqual(side.feedState(calendar({ error: 'HTTP 503' })), {
    text: 'lecture impossible',
    problem: true,
    title: 'HTTP 503',
  });
  const off = side.feedState(calendar({ enabled: false, fetchedAt: null, error: 'ignoré' }));
  assert.deepEqual([off.text, off.problem], ['non configuré', false]);
  assert.match(off.title, /Aucune adresse d’agenda publié/);
});

test('the recurring models are listed by title, with when they run and what is wrong with them', () => {
  const rows = side.templateRows([
    scheduled({ id: 'b', label: 'Revue des PR', recurrence: { kind: 'weekdays', time: '11:30', end: null } }),
    scheduled({ id: 'c', kind: 'task', label: 'Une tâche planifiée' }),
    scheduled({ id: 'a', label: 'Archiver', enabled: false }),
    scheduled({ id: 'd', kind: 'epic', label: 'Un epic planifié' }),
    scheduled({ id: 'e', label: 'élan', recurrence: null, problem: 'recurrence : illisible' }),
  ]);
  assert.deepEqual(rows, [
    { id: 'a', title: 'Archiver', when: 'Tous les jours à 09:00', enabled: false, problem: null },
    { id: 'e', title: 'élan', when: 'Illisible', enabled: true, problem: 'recurrence : illisible' },
    { id: 'b', title: 'Revue des PR', when: 'Jours ouvrés à 11:30', enabled: true, problem: null },
  ]);
  assert.deepEqual(side.templateRows([]), []);
});

test('a time is said short: the hour today, then the day', () => {
  assert.equal(side.shortWhen(at(12, 21, 14), now), '14:00');
  assert.equal(side.shortWhen(at(12, 21, 0, 5), now), '00:05');
  assert.equal(side.shortWhen(at(12, 22, 9), now), 'Dem. 09:00');
  assert.equal(side.shortWhen(at(12, 20, 23, 30), now), 'Hier 23:30');
  assert.equal(side.shortWhen(at(12, 23, 9), now), 'Mer. 23 09:00');
  assert.equal(side.shortWhen(at(12, 19, 9), now), 'Sam. 19 09:00');
  assert.equal(side.shortWhen(at(1, 4, 8, 15, 2027), now), 'Lun. 4 08:15');
  // Across the night the clocks go forward, the next day is still tomorrow.
  assert.equal(side.shortWhen(at(3, 29, 12), at(3, 28, 12)), 'Dem. 12:00');
  assert.equal(side.shortWhen(at(3, 30, 12), at(3, 29, 12)), 'Dem. 12:00');
});

test('what comes next: the entries that have not started, the next ones first, eight at most, no session', () => {
  const upcoming = [
    grid.meetingItem(meeting('Déjà commencée', at(12, 21, 10), at(12, 21, 12)), now),
    runItem({ id: 'running', status: 'running', startedAt: at(12, 21, 10), dueAt: at(12, 21, 10) }),
    runItem({ id: 'now', dueAt: now }),
    grid.todoItem(todo({ plannedAt: at(12, 21, 13), plannedMinutes: 30, done: true }), now),
    runItem({ id: 'soon', dueAt: at(12, 21, 14) }),
    grid.sessionItem(
      {
        id: 's',
        projectId: 'p1',
        agent: 'claude',
        model: null,
        title: 'S',
        status: 'running',
        createdAt: at(12, 21, 15),
        updatedAt: at(12, 21, 16),
        epic: null,
      },
      null,
    ),
    grid.meetingItem(meeting('Demain', at(12, 22, 9), at(12, 22, 10)), now),
    grid.todoItem(todo({ plannedAt: at(12, 22, 11), plannedMinutes: 60 }), now),
  ];
  const rows = side.upcomingRows(upcoming, now);
  assert.deepEqual(
    rows.map((row) => row.key),
    ['run:now', 'run:soon', `meeting:${at(12, 22, 9)}|Demain`, 'todo:t1'],
  );
  assert.deepEqual(rows[1], {
    key: 'run:soon',
    at: at(12, 21, 14),
    when: '14:00',
    title: 'Sauvegarde',
    meta: 'Fournil',
    tone: 'planned',
    itemId: 'i1',
  });
  assert.deepEqual([rows[2].when, rows[2].tone, rows[3].when], ['Dem. 09:00', 'meeting', 'Dem. 11:00']);
  assert.deepEqual([rows[2].itemId, rows[3].itemId], [null, null], 'a meeting or a to-do item has no item to run');
  const many = Array.from({ length: 12 }, (_, index) =>
    grid.meetingItem(
      meeting(`Réunion ${index}`, at(12, 22, 9 + (index % 10), index), at(12, 22, 10 + (index % 10))),
      now,
    ),
  ).sort((a, b) => a.start - b.start);
  assert.equal(side.upcomingRows(many, now).length, 8);
  assert.deepEqual(
    side.upcomingRows(many, now).map((row) => row.key),
    many.slice(0, 8).map((item) => item.key),
  );
  assert.deepEqual(side.upcomingRows([], now), []);
});

test('what was not launched: the runs of the last week that missed their time, the latest first', () => {
  const missed = (id, due, patch = {}) =>
    runItem({ id, dueAt: due, status: 'missed', reason: 'machine en veille', ...patch });
  const items = [
    missed('old', at(12, 13, 23, 59)),
    missed('edge', at(12, 14)),
    missed('mid', at(12, 18, 9)),
    runItem({ id: 'failed', dueAt: at(12, 19, 9), status: 'failed' }),
    grid.meetingItem(meeting('Revue', at(12, 20, 9), at(12, 20, 10)), now),
    missed('late', at(12, 21, 9, 30)),
    missed('later', at(12, 21, 11)),
  ].sort((a, b) => a.start - b.start);
  const rows = side.missedRows(items, now);
  assert.deepEqual(
    rows.map((row) => row.key),
    ['run:late', 'run:mid', 'run:edge'],
  );
  assert.deepEqual(rows[0], {
    key: 'run:late',
    at: at(12, 21, 9, 30),
    when: '09:30',
    title: 'Sauvegarde',
    meta: 'Fournil · non lancée · machine en veille',
    tone: 'missed',
    itemId: 'i1',
  });
  assert.equal(rows[1].when, 'Ven. 18 09:00');
  assert.deepEqual(side.missedRows([], now), []);
});

test('the to-do list gives what is left first, then what is done, with the place of what was placed', () => {
  const rows = side.todoRows(
    [
      todo({ id: 'a', text: 'Fait', done: true }),
      todo({ id: 'b', text: 'Aujourd’hui', plannedAt: at(12, 21, 14), plannedMinutes: 30 }),
      todo({ id: 'c', text: 'Sans durée', plannedAt: at(12, 22, 9) }),
      todo({ id: 'd', text: 'Libre' }),
      todo({ id: 'e', text: 'Fait et placé', done: true, plannedAt: at(12, 20, 9), plannedMinutes: 90 }),
      { id: 'f', text: 'Machine ancienne', done: false, createdAt: 0, updatedAt: 0 },
    ],
    now,
  );
  assert.deepEqual(rows, [
    { id: 'b', text: 'Aujourd’hui', done: false, placed: '14:00 · 30 min', at: at(12, 21, 14) },
    { id: 'c', text: 'Sans durée', done: false, placed: 'Dem. 09:00', at: at(12, 22, 9) },
    { id: 'd', text: 'Libre', done: false, placed: null, at: null },
    { id: 'f', text: 'Machine ancienne', done: false, placed: null, at: null },
    { id: 'a', text: 'Fait', done: true, placed: null, at: null },
    { id: 'e', text: 'Fait et placé', done: true, placed: 'Hier 09:00 · 1 h 30', at: at(12, 20, 9) },
  ]);
  assert.deepEqual(side.todoRows([], now), []);
});
