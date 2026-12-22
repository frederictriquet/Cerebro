import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAgenda, givesOccurrence, occurrenceTimes, plannedOverlaps } from '../server/agenda.ts';
import { OCCURRENCES_PER_ITEM, parseAgenda, parseVirtualOccurrenceId, virtualOccurrenceId } from '../shared/agenda.ts';
import {
  parseLabelledItem,
  parseScheduledItem,
  parseScheduledRun,
  projectOfItem,
  runOverlaps,
} from '../shared/scheduled.ts';
import { parseTodoItem } from '../shared/todos.ts';
import { parseEventsMessage } from '../shared/types.ts';

// [SPEC-AG-7] The agenda of a period is computed from the items, their stored runs, the meetings and the placed to-do
// items. Days are those of Paris.
process.env.TZ = 'Europe/Paris';

const local = (month, day, hour = 0, minute = 0) => new Date(2027, month - 1, day, hour, minute).getTime();
const MINUTE = 60_000;

const DAILY = { kind: 'daily', time: '08:30', end: null };
const item = (over = {}) => ({
  id: 'i1',
  kind: 'template',
  projectId: null,
  taskId: null,
  epicId: null,
  title: 'Revue',
  instructions: 'Lire',
  maxMinutes: 30,
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
  problem: null,
  recurrence: DAILY,
  execution: { type: 'new-session' },
  guards: {},
  ...over,
});
const run = (over = {}) => ({
  id: 'r1',
  itemId: 'i1',
  dueAt: 0,
  originalDueAt: 0,
  status: 'pending',
  reason: null,
  sessionId: null,
  taskRunId: null,
  startedAt: null,
  finishedAt: null,
  summary: null,
  ...over,
});
const NO_CALENDAR = {
  enabled: false,
  events: [],
  spans: [],
  fetchedAt: null,
  windowFrom: null,
  windowTo: null,
  error: null,
};
const todo = (over = {}) => ({
  id: 't1',
  text: 'Appeler',
  done: false,
  createdAt: 1,
  updatedAt: 1,
  plannedAt: null,
  plannedMinutes: null,
  ...over,
});
const view = (over = {}) =>
  buildAgenda({
    from: local(3, 11),
    to: local(3, 14),
    calendar: NO_CALENDAR,
    items: [],
    runs: [],
    labelOf: (each) => `« ${each.title} »`,
    todos: [],
    ...over,
  });

test('an item runs at the times of its recurrence that are after its last change, in the period asked', () => {
  const daily = item({ updatedAt: local(3, 11, 8, 30) });
  const from = local(3, 11);
  const to = local(3, 14);
  assert.deepEqual(occurrenceTimes(daily, from, to, 10), {
    times: [local(3, 12, 8, 30), local(3, 13, 8, 30)],
    truncated: false,
  });
  assert.deepEqual(
    occurrenceTimes(item({ updatedAt: local(3, 11, 8, 29) }), from, to, 10).times[0],
    local(3, 11, 8, 30),
    'a change one minute earlier leaves the hour in',
  );
  assert.deepEqual(
    occurrenceTimes(item({ updatedAt: 0 }), local(3, 11, 8, 30), local(3, 12, 8, 30), 10).times,
    [local(3, 11, 8, 30)],
    'from is included, to is excluded',
  );
  assert.deepEqual(occurrenceTimes(daily, from, to, 1), { times: [local(3, 12, 8, 30)], truncated: true });
  assert.deepEqual(occurrenceTimes(daily, from, to, 2), {
    times: [local(3, 12, 8, 30), local(3, 13, 8, 30)],
    truncated: false,
  });
  assert.deepEqual(occurrenceTimes(daily, to, from, 10), { times: [], truncated: false }, 'an upside-down period');
  const unreadable = item({ problem: 'Récurrence : JSON illisible', recurrence: null, execution: null, guards: null });
  assert.deepEqual(occurrenceTimes(unreadable, from, to, 10), { times: [], truncated: false });
  const ended = item({ recurrence: { ...DAILY, end: '2027-03-12' } });
  assert.equal(occurrenceTimes(ended, from, to, 10).times.length, 2, 'the end date is included');
  const single = item({ recurrence: { kind: 'once', at: local(3, 12, 17) } });
  assert.deepEqual(occurrenceTimes(single, from, to, 10).times, [local(3, 12, 17)]);
  assert.deepEqual(
    occurrenceTimes(item({ ...single, updatedAt: local(3, 12, 17) }), from, to, 10).times,
    [],
    'changed at that very time',
  );
});

test('the recurrence of an item gives a time exactly, or not at all', () => {
  const daily = item({ updatedAt: local(3, 10, 12) });
  assert.equal(givesOccurrence(daily, local(3, 11, 8, 30)), true);
  assert.equal(givesOccurrence(daily, local(3, 11, 8, 30) + 1), false);
  assert.equal(givesOccurrence(daily, local(3, 11, 8, 30) - 1), false);
  assert.equal(givesOccurrence(daily, local(3, 10, 8, 30)), false, 'before the last change');
  assert.equal(
    givesOccurrence(item({ recurrence: null, problem: 'x', execution: null, guards: null }), local(3, 11, 8, 30)),
    false,
  );
});

test('a to-do item is in a period when it overlaps it, and a placed one without a length lasts thirty minutes', () => {
  const from = local(3, 11, 9);
  const to = local(3, 11, 10);
  const placed = (plannedAt, plannedMinutes) => todo({ plannedAt, plannedMinutes });
  assert.equal(plannedOverlaps(placed(local(3, 11, 9), 30), from, to), true);
  assert.equal(plannedOverlaps(placed(local(3, 11, 8, 30), 30), from, to), false, 'ends when the period starts');
  assert.equal(plannedOverlaps(placed(local(3, 11, 8, 30), 31), from, to), true);
  assert.equal(plannedOverlaps(placed(local(3, 11, 10), 30), from, to), false, 'starts when the period ends');
  assert.equal(plannedOverlaps(placed(local(3, 11, 9, 59), 30), from, to), true);
  assert.equal(plannedOverlaps(placed(local(3, 11, 8, 30), null), from, to), false, 'no length: thirty minutes');
  assert.equal(plannedOverlaps(placed(local(3, 11, 8, 29), null), from, to), false);
  assert.equal(plannedOverlaps(placed(local(3, 11, 8, 31), null), from, to), true);
  assert.equal(plannedOverlaps(todo(), from, to), false, 'not placed');
  assert.equal(plannedOverlaps({ ...todo(), plannedAt: undefined }, from, to), false, 'from an older machine');
});

test('a stored run stands for its time wherever it was moved, and the others are computed', () => {
  const daily = item({ updatedAt: 0 });
  const stored = (id, over) => run({ id, ...over });
  const eleventh = local(3, 11, 8, 30);
  const twelfth = local(3, 12, 8, 30);
  const thirteenth = local(3, 13, 8, 30);
  const fourteenth = local(3, 14, 8, 30);
  const runs = [
    stored('moved-out', { originalDueAt: eleventh, dueAt: local(3, 20, 8) }),
    stored('moved-in', { originalDueAt: local(3, 9, 8, 30), dueAt: local(3, 12, 17) }),
    stored('manual', { originalDueAt: null, dueAt: local(3, 12, 12), status: 'succeeded' }),
    stored('skipped', { originalDueAt: twelfth, dueAt: twelfth, status: 'skipped' }),
  ];
  const agenda = view({ items: [daily], runs });
  assert.deepEqual(
    agenda.occurrences.map((occurrence) => [occurrence.id, occurrence.dueAt, occurrence.stored, occurrence.status]),
    [
      ['skipped', twelfth, true, 'skipped'],
      ['manual', local(3, 12, 12), true, 'succeeded'],
      ['moved-in', local(3, 12, 17), true, 'pending'],
      [virtualOccurrenceId('i1', thirteenth), thirteenth, false, 'pending'],
    ],
    'the 11th was moved away, the 12th is the skipped run, the 13th is the only one still to be written',
  );
  assert.equal(
    agenda.occurrences.some((occurrence) => occurrence.dueAt === fourteenth),
    false,
    'the period ends before the 14th',
  );
  const virtual = agenda.occurrences.at(-1);
  assert.deepEqual(
    { ...virtual },
    {
      id: virtualOccurrenceId('i1', thirteenth),
      itemId: 'i1',
      dueAt: thirteenth,
      originalDueAt: thirteenth,
      status: 'pending',
      reason: null,
      sessionId: null,
      taskRunId: null,
      startedAt: null,
      finishedAt: null,
      summary: null,
      stored: false,
    },
  );
});

test('an item that is turned off or unreadable has no computed occurrence, and its stored runs are still listed', () => {
  const off = item({ id: 'off', enabled: false });
  const broken = item({
    id: 'broken',
    problem: 'Garde-fous : JSON illisible',
    recurrence: null,
    execution: null,
    guards: null,
  });
  const runs = [run({ id: 'a', itemId: 'off', dueAt: local(3, 12, 8, 30), originalDueAt: null, status: 'succeeded' })];
  const agenda = view({ items: [off, broken, item({ id: 'on' })], runs });
  assert.deepEqual(
    agenda.occurrences.map((occurrence) => [occurrence.itemId, occurrence.stored]),
    [
      ['on', false],
      ['off', true],
      ['on', false],
      ['on', false],
    ],
    'by time; at the same time the stored run comes first',
  );
  assert.deepEqual(
    agenda.items.map((each) => [each.id, each.label, each.problem]),
    [
      ['off', '« Revue »', null],
      ['broken', '« Revue »', 'Garde-fous : JSON illisible'],
      ['on', '« Revue »', null],
    ],
    'every item is listed with its name, those that never come due too',
  );
});

test('the occurrences of one item are cut at the limit, said, and the rest of the agenda is complete', () => {
  const every = item({ id: 'dense', recurrence: { kind: 'cron', expression: '* * * * *', end: null } });
  const agenda = view({ items: [every, item({ id: 'daily' })], from: local(3, 11), to: local(3, 12, 12) });
  const dense = agenda.occurrences.filter((occurrence) => occurrence.itemId === 'dense');
  assert.equal(dense.length, OCCURRENCES_PER_ITEM);
  assert.equal(dense[0].dueAt, local(3, 11));
  assert.equal(dense.at(-1).dueAt, local(3, 11) + (OCCURRENCES_PER_ITEM - 1) * MINUTE);
  assert.deepEqual(agenda.truncated, ['dense']);
  assert.deepEqual(
    agenda.occurrences.filter((occurrence) => occurrence.itemId === 'daily').map((occurrence) => occurrence.dueAt),
    [local(3, 11, 8, 30), local(3, 12, 8, 30)],
  );
  assert.deepEqual(
    view({ items: [every], from: local(3, 11), to: local(3, 11) + OCCURRENCES_PER_ITEM * MINUTE }).truncated,
    [],
    'exactly the limit is not a cut',
  );
});

test('occurrences come by time, then by id, and the meetings and to-do items are those of the period', () => {
  const at = local(3, 11, 8, 30);
  const runs = [
    run({ id: 'b', dueAt: at, originalDueAt: null }),
    run({ id: 'a', dueAt: at, originalDueAt: null }),
    run({ id: 'c', dueAt: at - 1, originalDueAt: null }),
    run({ id: 'out', dueAt: local(3, 14), originalDueAt: null }),
    run({ id: 'before', dueAt: local(3, 11) - 1, originalDueAt: null }),
    run({ id: 'start', dueAt: local(3, 11), originalDueAt: null }),
  ];
  const meetings = [{ title: 'Point', start: at, end: at + 30 * MINUTE }];
  const agenda = view({
    items: [item({ enabled: false })],
    runs,
    calendar: {
      enabled: true,
      events: meetings,
      fetchedAt: 5,
      windowFrom: 1,
      windowTo: 9,
      error: 'Lecture impossible',
    },
    todos: [
      todo({ id: 'late', plannedAt: local(3, 13, 9), plannedMinutes: 30, createdAt: 1 }),
      todo({ id: 'two', plannedAt: local(3, 11, 9), plannedMinutes: 30, createdAt: 2 }),
      todo({ id: 'one', plannedAt: local(3, 11, 9), plannedMinutes: 30, createdAt: 1 }),
      todo({ id: 'away', plannedAt: local(3, 20, 9), plannedMinutes: 30 }),
      todo({ id: 'none' }),
    ],
  });
  assert.deepEqual(
    agenda.occurrences.map((occurrence) => occurrence.id),
    ['start', 'c', 'a', 'b'],
    'the period includes its start and not its end',
  );
  assert.deepEqual(agenda.meetings, meetings);
  assert.deepEqual(agenda.calendar, {
    enabled: true,
    error: 'Lecture impossible',
    fetchedAt: 5,
    windowFrom: 1,
    windowTo: 9,
  });
  assert.deepEqual(
    agenda.todos.map((each) => each.id),
    ['one', 'two', 'late'],
    'by start, then by creation',
  );
  assert.deepEqual([agenda.from, agenda.to], [local(3, 11), local(3, 14)]);
});

test('the id of an occurrence that has no row names its item and its time, and nothing else', () => {
  assert.equal(virtualOccurrenceId('abc-1', 1_800_000_000_000), 'abc-1@1800000000000');
  assert.deepEqual(parseVirtualOccurrenceId('abc-1@1800000000000'), {
    itemId: 'abc-1',
    originalDueAt: 1_800_000_000_000,
  });
  assert.deepEqual(parseVirtualOccurrenceId('x@0'), { itemId: 'x', originalDueAt: 0 });
  const refused = [
    '',
    'abc',
    'abc@',
    '@12',
    'abc@x',
    'abc@-5',
    'abc@1.5',
    'a@1@2',
    'a@12345678901234567',
    ' a@1',
    'a@1 ',
    'a b@1\n',
  ];
  for (const id of refused) assert.equal(parseVirtualOccurrenceId(id), null, JSON.stringify(id));
});

test('an interface reads an item, a run, an agenda and the event as the server writes them, and refuses what it does not follow', () => {
  const good = item({ id: 'g' });
  assert.deepEqual(parseScheduledItem(good), good);
  const broken = item({
    id: 'b',
    problem: 'Récurrence : JSON illisible',
    recurrence: null,
    execution: null,
    guards: null,
  });
  assert.deepEqual(parseScheduledItem(broken), broken);
  assert.deepEqual(parseScheduledItem({ ...good, extra: 1 }), good, 'unknown keys are dropped');
  const refusals = [
    null,
    'x',
    { ...good, kind: 'recurring' },
    { ...good, enabled: 1 },
    { ...good, recurrence: null },
    { ...good, execution: null },
    { ...good, guards: null },
    { ...good, recurrence: { kind: 'monthly' } },
    { ...good, execution: { type: 'command' } },
    { ...good, guards: { catchup: true } },
    { ...good, maxMinutes: '30' },
    { ...good, problem: undefined },
  ];
  for (const value of refusals) assert.equal(parseScheduledItem(value), null, JSON.stringify(value));
  assert.deepEqual(parseLabelledItem({ ...good, label: 'Nom' }), { ...good, label: 'Nom' });
  assert.equal(parseLabelledItem(good), null, 'the label is needed');
  assert.equal(parseLabelledItem({ ...good, label: 4 }), null);
  // [SPEC-AG-6] The history of an item is optional (an earlier machine has none) and, when given, counts.
  assert.deepEqual(parseLabelledItem({ ...good, label: 'Nom', history: { succeeded: 3, total: 4 } })?.history, {
    succeeded: 3,
    total: 4,
  });
  assert.equal('history' in parseLabelledItem({ ...good, label: 'Nom' }), false);
  for (const history of [
    null,
    3,
    {},
    { succeeded: 1 },
    { succeeded: 5, total: 4 },
    { succeeded: -1, total: 2 },
    { succeeded: 1.5, total: 2 },
  ])
    assert.equal(parseLabelledItem({ ...good, label: 'Nom', history }), null, JSON.stringify(history));

  assert.deepEqual(parseScheduledRun(run()), run());
  assert.equal(parseScheduledRun({ ...run(), status: 'done' }), null);
  assert.equal(parseScheduledRun({ ...run(), dueAt: '1' }), null);

  const agenda = view({
    items: [good, broken],
    runs: [run({ dueAt: local(3, 12, 9) })],
    todos: [todo({ plannedAt: local(3, 12, 9), plannedMinutes: 30 })],
    calendar: {
      enabled: true,
      events: [{ title: 'Point', start: 1, end: 2, location: 'Salle' }],
      spans: [],
      fetchedAt: 1,
      windowFrom: 0,
      windowTo: 5,
      error: null,
    },
  });
  const wire = JSON.parse(JSON.stringify(agenda));
  assert.deepEqual(parseAgenda(wire), wire);
  // `spans` is the one key a machine from before [SPEC-AG-1] does not send: it is optional (see calendar-spans.test.mjs).
  for (const key of Object.keys(wire).filter((name) => name !== 'spans')) {
    const { [key]: _removed, ...without } = wire;
    assert.equal(parseAgenda(without), null, `without ${key}`);
  }
  const { spans: _spans, ...older } = wire;
  assert.deepEqual(parseAgenda(older), wire, 'without spans: none');
  assert.equal(parseAgenda({ ...wire, occurrences: [{ ...wire.occurrences[0], stored: 'oui' }] }), null);
  assert.equal(parseAgenda({ ...wire, occurrences: [{ ...wire.occurrences[0], status: 'done' }] }), null);
  assert.equal(parseAgenda({ ...wire, items: [{ ...wire.items[0], label: undefined }] }), null);
  assert.equal(parseAgenda({ ...wire, calendar: { ...wire.calendar, windowTo: 'x' } }), null);
  assert.equal(parseAgenda({ ...wire, truncated: [1] }), null);
  assert.equal(parseAgenda(null), null);

  assert.deepEqual(parseEventsMessage({ type: 'agenda' }), { type: 'agenda' });
});

test('a to-do item from a machine older than the planner has no place in the grid, and one with a place keeps it', () => {
  const old = { id: 't', text: 'Appeler', done: false, createdAt: 1, updatedAt: 2 };
  assert.deepEqual(parseTodoItem(old), old);
  assert.deepEqual(parseTodoItem({ ...old, plannedAt: null, plannedMinutes: null }), {
    ...old,
    plannedAt: null,
    plannedMinutes: null,
  });
  assert.deepEqual(parseTodoItem({ ...old, plannedAt: 5, plannedMinutes: 30 }), {
    ...old,
    plannedAt: 5,
    plannedMinutes: 30,
  });
  assert.equal(parseTodoItem({ ...old, plannedAt: '5' }), null);
  assert.equal(parseTodoItem({ ...old, plannedMinutes: 'x' }), null);
});

test('[SPEC-AG-6] an item carries its history only when the machine gives one', () => {
  const plain = view({ items: [item()] }).items[0];
  assert.equal('history' in plain, false);
  const told = view({ items: [item()], historyOf: () => ({ succeeded: 1, total: 2 }) }).items[0];
  assert.deepEqual(told.history, { succeeded: 1, total: 2 });
});

test('[SPEC-AG-6] a run belongs to every period it overlaps: one left the evening before is in the next day', () => {
  const left = local(3, 11, 23, 50);
  const crossing = run({
    id: 'r-night',
    dueAt: left,
    originalDueAt: left,
    status: 'succeeded',
    sessionId: 's-night',
    startedAt: left,
    finishedAt: local(3, 12, 0, 20),
  });
  const day = (from, to, over = {}) => view({ from, to, items: [item()], runs: [crossing], recurrence: null, ...over });
  const ids = (agenda) => agenda.occurrences.filter((each) => each.stored).map((each) => each.id);
  assert.deepEqual(ids(day(local(3, 11), local(3, 12))), ['r-night'], 'the day it was due');
  assert.deepEqual(ids(day(local(3, 12), local(3, 13))), ['r-night'], 'the day it went on in, from midnight');
  assert.deepEqual(ids(day(local(3, 12, 0, 20), local(3, 13))), [], 'a period that starts when it ended');
  assert.deepEqual(ids(day(local(3, 13), local(3, 14))), [], 'a day it was over before');
  // Still going: it ends now.
  const going = { ...crossing, status: 'running', finishedAt: null };
  const at = (now) => ids(view({ from: local(3, 13), to: local(3, 14), items: [item()], runs: [going], now }));
  assert.deepEqual(at(local(3, 13, 9)), ['r-night'], 'a run that goes on is in the days up to now');
  assert.deepEqual(at(local(3, 11, 23, 55)), [], 'but not in a period that starts after now');
});

test('[SPEC-AG-6] where a run belongs, at the edges of a period', () => {
  const from = 1000;
  const to = 2000;
  const now = 5000;
  const own = (over) => run({ dueAt: 900, originalDueAt: 900, ...over });
  const cases = [
    ['due at the start', own({ dueAt: from }), true],
    ['due the instant before the start', own({ dueAt: from - 1 }), false],
    ['due at the end', own({ dueAt: to }), false],
    ['started before, over after the start', own({ status: 'succeeded', startedAt: 950, finishedAt: from + 1 }), true],
    ['over at the start', own({ status: 'succeeded', startedAt: 950, finishedAt: from }), false],
    ['started at the start, over at once', own({ status: 'succeeded', startedAt: from, finishedAt: from }), true],
    ['started at the start, no end told', own({ status: 'failed', startedAt: from, finishedAt: null }), true],
    ['started at the end', own({ status: 'succeeded', startedAt: to, finishedAt: to + 100 }), false],
    ['started in the period, due before', own({ status: 'running', startedAt: 1500 }), true],
    ['going on, read after the period', own({ status: 'running', startedAt: 950 }), true],
    ['launching, read after the period', own({ status: 'launching', startedAt: 950 }), true],
    ['settled with no end told', own({ status: 'failed', startedAt: 950, finishedAt: null }), false],
    // What was cancelled or missed after its hour never started: it is in the period of its hour only.
    ['cancelled later, never started', own({ status: 'cancelled', startedAt: null, finishedAt: 1500 }), false],
    ['waiting', own({ status: 'pending' }), false],
  ];
  for (const [label, candidate, expected] of cases)
    assert.equal(runOverlaps(candidate, from, to, now), expected, label);
  assert.equal(
    runOverlaps(own({ status: 'running', startedAt: 950 }), from, to, 990),
    false,
    'now is before the period',
  );
});

test('[SPEC-AG-6] an item says the project it works in, when the machine knows how to say it', () => {
  const projects = { t: 'p-task', e: 'p-epic' };
  const named = view({
    items: [
      item({ id: 'i', projectId: 'p-own' }),
      item({ id: 't', kind: 'task', taskId: 'tk', projectId: null, recurrence: { kind: 'once', at: local(3, 12, 9) } }),
      item({
        id: 'e',
        kind: 'epic',
        epicId: 'ep',
        projectId: null,
        recurrence: { kind: 'once', at: local(3, 12, 10) },
      }),
    ],
    projectOf: (each) => each.projectId ?? projects[each.id] ?? null,
  });
  assert.deepEqual(
    named.items.map((each) => [each.id, each.ownerProjectId]),
    [
      ['i', 'p-own'],
      ['t', 'p-task'],
      ['e', 'p-epic'],
    ],
  );
  assert.equal('ownerProjectId' in view({ items: [item()] }).items[0], false, 'nothing is said without the function');
  // On the wire: optional, a string or null; an earlier machine falls back on the project of the item.
  const good = { ...parseScheduledItem(item()), label: 'Nom' };
  assert.equal('ownerProjectId' in parseLabelledItem(good), false);
  assert.equal(parseLabelledItem({ ...good, ownerProjectId: 'p' }).ownerProjectId, 'p');
  assert.equal(parseLabelledItem({ ...good, ownerProjectId: null }).ownerProjectId, null);
  assert.equal(parseLabelledItem({ ...good, ownerProjectId: 4 }), null);
  assert.equal(projectOfItem({ projectId: 'a' }), 'a');
  assert.equal(projectOfItem({ projectId: 'a', ownerProjectId: 'b' }), 'b');
  assert.equal(projectOfItem({ projectId: 'a', ownerProjectId: null }), null);
});
