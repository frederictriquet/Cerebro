import assert from 'node:assert/strict';
import { test } from 'node:test';
// The clocks of this zone change on 28 March 2027 at 2 h: the day of a drop is a day of 23 hours then.
process.env.TZ = 'Europe/Paris';

import { createTree } from './fixtures/component-harness.mjs';

// [SPEC-AG-6] Drag and drop on the grid, without the screen: the time of a drop, what a drop is refused for, what can be
// picked up, and which tasks of the backlog are offered in « Planifiables ». Hours are local.

const at = (month, day, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
const DAY = at(12, 22);
// Monday 21 December 2026, 10:30.
const NOW = at(12, 21, 10, 30);
const drop = await createTree({}).load('agenda/drop-model.ts');

test('a drop takes the nearest quarter of an hour of the hours of the grid, 9 h to 20 h', () => {
  assert.equal(drop.DROP_STEP_MINUTES, 15);
  assert.equal(drop.dropTime(DAY, 0), at(12, 22, 9));
  assert.equal(drop.dropTime(DAY, 1 / 11), at(12, 22, 10));
  assert.equal(drop.dropTime(DAY, 0.5), at(12, 22, 14, 30));
  // 10:07 goes back to 10:00, 10:08 forward to 10:15.
  assert.equal(drop.dropTime(DAY, 67 / 660), at(12, 22, 10));
  assert.equal(drop.dropTime(DAY, 68 / 660), at(12, 22, 10, 15));
  // The bottom of the grid is 20 h, where nothing starts: the last quarter of an hour is 19:45.
  assert.equal(drop.dropTime(DAY, 1), at(12, 22, 19, 45));
  assert.equal(drop.dropTime(DAY, 659 / 660), at(12, 22, 19, 45));
  // A pointer outside the column, or no number at all, stays inside the hours.
  assert.equal(drop.dropTime(DAY, -3), at(12, 22, 9));
  assert.equal(drop.dropTime(DAY, 7), at(12, 22, 19, 45));
  assert.equal(drop.dropTime(DAY, Number.NaN), at(12, 22, 9));
});

test('the hours of a drop are those of the clock on the day of the column, and the day is the one given', () => {
  // The day of the change of the clocks: 9 h and 19:45 are still 9 h and 19:45.
  const change = at(3, 28, 0, 0, 2027);
  assert.equal(drop.dropTime(change, 0), at(3, 28, 9, 0, 2027));
  assert.equal(drop.dropTime(change, 1), at(3, 28, 19, 45, 2027));
  assert.equal(drop.dropTime(change, 0.5), at(3, 28, 14, 30, 2027));
  // Any instant of the day names it.
  assert.equal(drop.dropTime(at(12, 22, 15, 40), 0.5), at(12, 22, 14, 30));
  assert.equal(drop.dropTime(at(12, 22, 23, 59), 0), at(12, 22, 9));
});

test('the line of a drop stands at the percent of the hours of its column where the time falls', () => {
  assert.equal(drop.dropTop(DAY, at(12, 22, 9)), 0);
  assert.equal(drop.dropTop(DAY, at(12, 22, 14, 30)), 50);
  assert.equal(drop.dropTop(DAY, at(12, 22, 20)), 100);
  assert.equal(drop.dropTop(DAY, at(12, 22, 19, 45)), (645 / 660) * 100);
  // Outside the hours: at the edge.
  assert.equal(drop.dropTop(DAY, at(12, 22, 7)), 0);
  assert.equal(drop.dropTop(DAY, at(12, 22, 22)), 100);
  assert.equal(drop.dropTop(at(3, 28, 0, 0, 2027), at(3, 28, 14, 30, 2027)), 50);
});

test('an execution is posed at an hour to come, a to-do item at any hour', () => {
  const past = 'Cette heure est passée : une exécution se pose à une heure à venir.';
  for (const kind of ['task', 'run']) {
    assert.equal(drop.dropProblem({ kind, id: 'x' }, NOW - 60_000, NOW), past);
    assert.equal(drop.dropProblem({ kind, id: 'x' }, NOW, NOW), past, 'the hour that is now is over');
    assert.equal(drop.dropProblem({ kind, id: 'x' }, NOW + 1, NOW), null);
  }
  assert.equal(drop.dropProblem({ kind: 'todo', id: 'x' }, NOW - 86_400_000, NOW), null);
  assert.equal(drop.dropProblem({ kind: 'todo', id: 'x' }, NOW + 86_400_000, NOW), null);
});

test('the bands of the night and of the evening say why they take no drop', () => {
  assert.equal(
    drop.BAND_REFUSAL,
    'Les bandes Nuit et Soirée listent ce qui tombe hors de 9 h – 20 h : déposer dans la grille.',
  );
});

const occurrence = (patch = {}) => ({
  id: 'i1@100',
  itemId: 'i1',
  dueAt: at(12, 22, 9),
  originalDueAt: at(12, 22, 9),
  status: 'pending',
  reason: null,
  sessionId: null,
  taskRunId: null,
  startedAt: null,
  finishedAt: null,
  summary: null,
  stored: false,
  ...patch,
});
const runSource = (patch) => ({ source: { kind: 'run', occurrence: occurrence(patch), item: null, project: null } });

test('only an occurrence that has not started and has its own hour, or a to-do item that is open, is picked up', () => {
  assert.deepEqual(drop.dragPayloadOf(runSource()), { kind: 'run', id: 'i1@100' });
  for (const status of ['pending', 'waiting-confirm', 'waiting-place']) {
    assert.deepEqual(drop.dragPayloadOf(runSource({ status })), { kind: 'run', id: 'i1@100' }, status);
  }
  for (const status of ['launching', 'running', 'succeeded', 'failed', 'missed', 'skipped', 'cancelled']) {
    assert.equal(drop.dragPayloadOf(runSource({ status })), null, status);
  }
  // « Lancer maintenant » has no hour of the recurrence to move away from.
  assert.equal(drop.dragPayloadOf(runSource({ originalDueAt: null })), null);

  assert.deepEqual(drop.dragPayloadOf({ source: { kind: 'todo', todo: { id: 'd1', done: false } } }), {
    kind: 'todo',
    id: 'd1',
  });
  assert.equal(drop.dragPayloadOf({ source: { kind: 'todo', todo: { id: 'd1', done: true } } }), null);
  assert.equal(drop.dragPayloadOf({ source: { kind: 'meeting', event: {} } }), null);
  assert.equal(drop.dragPayloadOf({ source: { kind: 'session', session: {}, project: null } }), null);
});

test('what is picked up carries its payload, says it moves, and tells the screen when the drag starts and ends', () => {
  const calls = [];
  const drag = {
    active: null,
    start: (payload) => calls.push(['start', payload]),
    end: () => calls.push(['end']),
    drop: () => calls.push(['drop']),
    refuse: () => calls.push(['refuse']),
  };
  const payload = { kind: 'task', id: 't1' };
  assert.deepEqual(drop.dragAttributes(null, drag), {});
  assert.deepEqual(drop.dragAttributes(payload, undefined), {});

  const attributes = drop.dragAttributes(payload, drag);
  assert.equal(attributes.draggable, true);
  const data = [];
  const transfer = {
    effectAllowed: 'none',
    setData: (type, value) => data.push([type, value]),
  };
  attributes.onDragStart({ dataTransfer: transfer });
  assert.deepEqual(data, [['application/x-cerebro-agenda', '{"kind":"task","id":"t1"}']]);
  assert.equal(drop.DRAG_TYPE, 'application/x-cerebro-agenda');
  assert.equal(transfer.effectAllowed, 'move');
  assert.deepEqual(calls, [['start', payload]]);
  attributes.onDragEnd();
  assert.deepEqual(calls.at(-1), ['end']);
});

const task = (patch = {}) => ({
  id: 't1',
  projectId: 'p1',
  text: 'Huiler les gonds',
  status: 'todo',
  sessionId: null,
  execution: { type: 'llm' },
  automation: 'auto',
  triage: { verdict: 'autonomous', confidence: 0.95, corrected: false, openQuestions: 0, analysis: null },
  ...patch,
});
const ids = (tasks, items = []) => drop.plannableTasks(tasks, items).map((one) => one.id);

test('« Planifier… » of the inspector is offered to the same tasks, planned already or not [SPEC-AG-11]', () => {
  assert.equal(drop.isPlannableTask(task()), true);
  assert.equal(
    drop.isPlannableTask(task({ execution: { type: 'command' }, triage: null, automation: 'manual' })),
    true,
  );
  assert.equal(drop.isPlannableTask(task({ automation: 'manual' })), false);
  assert.equal(drop.isPlannableTask(task({ triage: null })), false);
  assert.equal(drop.isPlannableTask(task({ triage: { ...task().triage, verdict: 'human' } })), false);
  assert.equal(drop.isPlannableTask(task({ status: 'started' })), false);
  assert.equal(drop.isPlannableTask(task({ sessionId: 's1' })), false);
  // Planned already: still plannable (the Agenda opens its item), but not offered in « Planifiables ».
  assert.deepEqual(ids([task()], [{ taskId: 't1' }]), []);
});

test('« Planifiables » offers the tasks that an agent can run alone, or a command, and that nothing plans yet', () => {
  assert.deepEqual(ids([task()]), ['t1']);
  assert.deepEqual(ids([task({ id: 'c1', execution: { type: 'command' }, triage: null, automation: 'manual' })]), [
    'c1',
  ]);
  // The owner keeps it, the analysis wants a person, a task of another type of verdict, or it was never analysed.
  assert.deepEqual(ids([task({ automation: 'manual' })]), []);
  assert.deepEqual(ids([task({ triage: { ...task().triage, verdict: 'human' } })]), []);
  assert.deepEqual(ids([task({ triage: { ...task().triage, verdict: 'prerequisite' } })]), []);
  assert.deepEqual(ids([task({ triage: { ...task().triage, verdict: null } })]), []);
  assert.deepEqual(ids([task({ triage: null })]), []);
  // Under its threshold or not, the hour is its validation: the confidence does not take it off the list.
  assert.deepEqual(ids([task({ triage: { ...task().triage, confidence: 0.2 } })]), ['t1']);
  // Started or finished, or in a session.
  assert.deepEqual(ids([task({ status: 'started' })]), []);
  assert.deepEqual(ids([task({ status: 'done' })]), []);
  assert.deepEqual(ids([task({ sessionId: 's1' })]), []);
  // Already planned, whatever the item (a task that has an item is planned once).
  assert.deepEqual(ids([task(), task({ id: 't2' })], [{ taskId: 't1' }]), ['t2']);
  assert.deepEqual(ids([task()], [{ taskId: null }, { taskId: 'autre' }]), ['t1']);
  // The order is the one of the backlog.
  assert.deepEqual(ids([task({ id: 'b' }), task({ id: 'a' })]), ['b', 'a']);
});

test('a row of « Planifiables » gives the first line of the task, its project and what the analysis says', () => {
  assert.deepEqual(drop.plannableRow(task(), 'Atelier', 0.9), {
    id: 't1',
    title: 'Huiler les gonds',
    meta: 'Atelier · Autonome · 0,95',
  });
  assert.equal(drop.plannableRow(task({ text: '  Première ligne\nla suite  ' }), null, null).title, 'Première ligne');
  assert.equal(drop.plannableRow(task({ text: '  \n  ' }), null, null).title, 'Tâche sans texte');
  // No project name known: the analysis alone; a command is never analysed.
  assert.equal(drop.plannableRow(task(), null, null).meta, 'Autonome · 0,95');
  assert.equal(drop.plannableRow(task({ execution: { type: 'command' } }), 'Atelier', null).meta, 'Atelier · Commande');
  // Below the threshold of the project, as in the backlog.
  assert.equal(
    drop.plannableRow(task({ triage: { ...task().triage, confidence: 0.7 } }), null, 0.9).meta,
    'Autonome · 0,70 · sous le seuil',
  );
});

test('the screen says what a drop wrote, with the hour in the words of the left column', () => {
  const run = { kind: 'run', id: 'r1' };
  const todo = { kind: 'todo', id: 'd1' };
  const planned = { kind: 'task', id: 't1' };
  const tomorrow = at(12, 22, 10, 45);
  assert.equal(drop.dropNotice(run, tomorrow, NOW, false), 'Exécution déplacée : Dem. 10:45.');
  assert.equal(drop.dropNotice(todo, at(12, 21, 16), NOW, false), 'Tâche de la todo-list posée : 16:00.');
  assert.equal(drop.dropNotice(planned, tomorrow, NOW, true), 'Tâche planifiée et validée : Dem. 10:45.');
  assert.equal(drop.dropNotice(planned, at(12, 24, 9), NOW, false), 'Tâche planifiée : Jeu. 24 09:00.');
});
