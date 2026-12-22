import assert from 'node:assert/strict';
import { test } from 'node:test';
// The clocks of this zone change on 28 March 2027 at 2 h (a day of 23 hours) and on 31 October 2027 at 3 h (25 hours).
process.env.TZ = 'Europe/Paris';

import { createTree, fakeReact } from './fixtures/component-harness.mjs';

// [SPEC-AG-6] [SPEC-UI-1] « Planificateur : N exécutions restantes aujourd'hui », without the screen: the local day of the
// clock, the runs that still have to start, and the scope of a project. Hours are local.

const at = (month, day, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
const tree = createTree({});
const runs = await tree.load('agenda/runs-today.ts');
const grid = await tree.load('agenda/grid-model.ts');

const item = (id, projectId) => ({ id, projectId });
const run = (id, itemId, dueAt, status = 'pending') => ({ id, itemId, dueAt, status });
const view = (items, occurrences) => ({ items, occurrences });

test('the day of an instant is the local day, from its first millisecond to the first one of the next day', () => {
  const day = runs.dayOf(at(12, 22, 15, 45));
  assert.deepEqual(day, { from: at(12, 22), to: at(12, 23) });
  // The first millisecond of a day and the last one of the day before.
  assert.deepEqual(runs.dayOf(at(12, 22)), { from: at(12, 22), to: at(12, 23) });
  assert.deepEqual(runs.dayOf(at(12, 22) - 1), { from: at(12, 21), to: at(12, 22) });
  // The days where the clocks change are not 24 hours long.
  assert.equal(runs.dayOf(at(3, 28, 12, 0, 2027)).to - runs.dayOf(at(3, 28, 12, 0, 2027)).from, 23 * 3_600_000);
  assert.equal(runs.dayOf(at(10, 31, 12, 0, 2027)).to - runs.dayOf(at(10, 31, 12, 0, 2027)).from, 25 * 3_600_000);
  assert.deepEqual(runs.dayOf(at(3, 28, 12, 0, 2027)), { from: at(3, 28, 0, 0, 2027), to: at(3, 29, 0, 0, 2027) });
});

test('the home reads today and tomorrow, whatever the hour', () => {
  assert.deepEqual(runs.todayAndTomorrow(at(12, 22, 0, 0)), { from: at(12, 22), to: at(12, 24) });
  assert.deepEqual(runs.todayAndTomorrow(at(12, 22, 23, 59)), { from: at(12, 22), to: at(12, 24) });
  assert.deepEqual(runs.todayAndTomorrow(at(12, 31, 10)), { from: at(12, 31), to: at(1, 2, 0, 0, 2027) });
  // Tomorrow of the day before the change of the clocks is a day of 23 hours.
  assert.deepEqual(runs.todayAndTomorrow(at(3, 27, 9, 0, 2027)), {
    from: at(3, 27, 0, 0, 2027),
    to: at(3, 29, 0, 0, 2027),
  });
});

test('only a run that has yet to start counts: waiting for its time, for a confirmation or for a place', () => {
  const now = at(12, 22, 10, 30);
  const statuses = [
    'pending',
    'waiting-confirm',
    'waiting-place',
    'launching',
    'running',
    'succeeded',
    'failed',
    'missed',
    'skipped',
    'cancelled',
  ];
  assert.deepEqual(grid.WAITING_RUN_STATUSES, ['pending', 'waiting-confirm', 'waiting-place']);
  const counted = statuses.filter(
    (status) => runs.remainingToday(view([item('a', null)], [run('r', 'a', at(12, 22, 14), status)]), now) === 1,
  );
  assert.deepEqual(counted, ['pending', 'waiting-confirm', 'waiting-place']);
});

test('a run counts for the day of its time, not for the day it was planned or the one it was due', () => {
  const now = at(12, 22, 10, 30);
  const count = (dueAt) => runs.remainingToday(view([item('a', null)], [run('r', 'a', dueAt)]), now);
  assert.equal(count(at(12, 22, 0, 0)), 1);
  assert.equal(count(at(12, 22, 23, 59)), 1);
  assert.equal(count(at(12, 22) - 1), 0);
  assert.equal(count(at(12, 23, 0, 0)), 0);
  // Already late and not started (suspended machine, no place): it still has to start, and it counts today.
  assert.equal(count(at(12, 22, 8, 0)), 1);
  // A run of tomorrow is read by the home but is not « aujourd'hui ».
  assert.equal(count(at(12, 23, 9, 0)), 0);
});

test('every waiting run of the day counts, those of the same item and those of the others', () => {
  const now = at(12, 22, 6, 0);
  const found = view(
    [item('a', 'potager'), item('b', 'fournil'), item('c', null)],
    [
      run('r1', 'a', at(12, 22, 9)),
      run('r2', 'a', at(12, 22, 13), 'waiting-confirm'),
      run('r3', 'b', at(12, 22, 11)),
      run('r4', 'c', at(12, 22, 12), 'waiting-place'),
      run('r5', 'c', at(12, 22, 12), 'running'),
      run('r6', 'b', at(12, 23, 9)),
    ],
  );
  assert.equal(runs.remainingToday(found, now), 4);
  assert.equal(runs.remainingToday(found, now, null), 4);
});

test('on the home of a project, only the runs of its items count, and an item of no project belongs to none', () => {
  const now = at(12, 22, 6, 0);
  const found = view(
    [item('a', 'potager'), item('b', 'fournil'), item('c', null)],
    [
      run('r1', 'a', at(12, 22, 9)),
      run('r2', 'a', at(12, 22, 13), 'waiting-confirm'),
      run('r3', 'b', at(12, 22, 11)),
      run('r4', 'c', at(12, 22, 12)),
      run('r5', 'a', at(12, 22, 15), 'succeeded'),
      run('r6', 'a', at(12, 23, 9)),
      // An occurrence whose item is not in the view (deleted meanwhile) belongs to no project.
      run('r7', 'gone', at(12, 22, 16)),
    ],
  );
  assert.equal(runs.remainingToday(found, now, 'potager'), 2);
  assert.equal(runs.remainingToday(found, now, 'fournil'), 1);
  assert.equal(runs.remainingToday(found, now, 'absent'), 0);
  assert.equal(runs.remainingToday(found, now), 5);
});

test('nothing to count is zero, and the day of the clock change counts its 23 hours', () => {
  assert.equal(runs.remainingToday(view([], []), at(12, 22, 10)), 0);
  const now = at(3, 28, 1, 30, 2027);
  const found = view(
    [item('a', null)],
    [
      run('r1', 'a', at(3, 28, 0, 0, 2027)),
      run('r2', 'a', at(3, 28, 23, 59, 2027)),
      run('r3', 'a', at(3, 29, 0, 0, 2027)),
    ],
  );
  assert.equal(runs.remainingToday(found, now), 2);
});

const NOW = at(12, 22, 10, 30);
const periods = [];
let reading = { view: null, planningUnavailable: false, failure: null };
const { useTodayAgenda } = await createTree(
  {
    'polling.tsx': { useNow: () => NOW },
    'agenda/useAgendaReading.ts': {
      useAgendaReading: (period) => {
        periods.push(period);
        return reading;
      },
    },
  },
  fakeReact().react,
).load('agenda/useTodayAgenda.ts');

const today = view(
  [item('a', 'potager'), item('b', 'fournil')],
  [run('r1', 'a', at(12, 22, 14)), run('r2', 'b', at(12, 22, 16), 'waiting-place'), run('r3', 'a', at(12, 23, 9))],
);

test('the home and the status bar read today and tomorrow, and count the runs of today for the scope asked', () => {
  reading = { view: today, planningUnavailable: false, failure: null };
  periods.length = 0;
  assert.equal(useTodayAgenda(null).remaining, 2);
  assert.deepEqual(periods, [{ from: at(12, 22), to: at(12, 24) }]);
  assert.equal(useTodayAgenda('potager').remaining, 1);
  assert.equal(useTodayAgenda('fournil').remaining, 1);
  assert.equal(useTodayAgenda('absent').remaining, 0);
});

test('the reading is given as it is, and there is no number before it or on a machine without a planner', () => {
  reading = { view: today, planningUnavailable: false, failure: 'Délai dépassé' };
  assert.deepEqual(useTodayAgenda(null), { ...reading, remaining: 2 });
  reading = { view: null, planningUnavailable: false, failure: null };
  assert.equal(useTodayAgenda(null).remaining, null);
  // A machine without the route gives its meetings alone: zero runs is not « 0 exécution restante », it is no planner.
  reading = { view: view([], []), planningUnavailable: true, failure: null };
  assert.equal(useTodayAgenda(null).remaining, null);
  assert.equal(useTodayAgenda(null).planningUnavailable, true);
});

test('[SPEC-AG-6] the runs left on the home of a project count those of its tasks and epics', () => {
  const now = at(12, 22, 6, 0);
  const found = view(
    [
      { ...item('task', null), ownerProjectId: 'fournil' },
      { ...item('epic', null), ownerProjectId: 'potager' },
      item('template', 'fournil'),
      item('older', 'fournil'),
    ],
    [
      run('r1', 'task', at(12, 22, 9)),
      run('r2', 'epic', at(12, 22, 10)),
      run('r3', 'template', at(12, 22, 11)),
      run('r4', 'older', at(12, 22, 12)),
    ],
  );
  assert.equal(
    runs.remainingToday(found, now, 'fournil'),
    3,
    'the task, the template, and the item of an older machine',
  );
  assert.equal(runs.remainingToday(found, now, 'potager'), 1, 'the epic');
  assert.equal(runs.remainingToday(found, now), 4);
});
