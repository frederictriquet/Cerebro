import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ALL_EPICS,
  backlogList,
  firstSelection,
  listedEpicIds,
  NO_EPIC,
  OPEN_VIEW,
  pickSelection,
  revealTask,
  toggleStatus,
  toggleTriage,
  triageKey,
  matchesQuery,
  TRIAGE_KEYS,
} from '../web/src/backlog/list-model.ts';
import { executionLabel } from '../web/src/backlog/task-state.ts';

// [SPEC-DP-3] [SPEC-UI-6] The filters (status, epic) and the grouping of the list, the way a finished task is found
// again from the palette, and what the « Exécution » column says.

const task = (id, over = {}) => ({
  id,
  projectId: 'p',
  text: `Task ${id}`,
  status: 'todo',
  sessionId: null,
  sourceSessionId: null,
  dependsOn: [],
  execution: { type: 'llm' },
  epicId: null,
  originTaskId: null,
  dueDate: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});
const epic = (id, over = {}) => ({
  id,
  projectId: 'p',
  title: `Epic ${id}`,
  description: '',
  sourceSessionId: null,
  originEpicId: null,
  dueDate: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});
const ids = (list) => list.map((item) => item.id);
const view = (over = {}) => ({ ...OPEN_VIEW, ...over });
const only = (...statuses) => view({ statuses: new Set(statuses) });
const shownOf = (list, epicId) => ids(list.groups.find((g) => g.epic.id === epicId).shown);

const tasks = [
  task('t1', { epicId: 'e1' }),
  task('s1', { epicId: 'e1', status: 'started' }),
  task('d1', { epicId: 'e1', status: 'done' }),
  task('t2', { epicId: 'e2', dueDate: '2026-02-01' }),
  task('d2', { epicId: 'e2', status: 'done' }),
  task('t3'),
  task('s2', { status: 'started', dueDate: '2026-01-01' }),
  task('d3', { status: 'done' }),
];
const epics = [epic('e1'), epic('e2', { dueDate: '2026-03-01' }), epic('e3')];

test('the statuses listed are a set of buttons: any combination, and toggling one leaves the others', () => {
  const todo = backlogList(tasks, epics, only('todo'));
  assert.deepEqual(shownOf(todo, 'e1'), ['t1']);
  assert.deepEqual(ids(todo.loose), ['t3']);
  const doneOnly = backlogList(tasks, epics, only('done'));
  assert.deepEqual(ids(doneOnly.groups.map((g) => g.epic)), ['e2', 'e1', 'e3'], 'by due date; e3 is empty and stays');
  assert.deepEqual(shownOf(doneOnly, 'e1'), ['d1']);
  assert.deepEqual(ids(doneOnly.loose), ['d3']);
  const both = backlogList(tasks, epics, only('started', 'done'));
  assert.deepEqual(shownOf(both, 'e1'), ['s1', 'd1']);
  assert.deepEqual(ids(both.loose), ['s2', 'd3'], 'by due date, the ones without last');

  const toggled = toggleStatus(OPEN_VIEW, 'done');
  assert.deepEqual([...toggled.statuses].sort(), ['done', 'started', 'todo']);
  assert.deepEqual([...toggleStatus(toggled, 'todo').statuses].sort(), ['done', 'started']);
  assert.deepEqual([...OPEN_VIEW.statuses].sort(), ['started', 'todo'], 'the default view is never mutated');
  assert.equal(toggleStatus(only('todo'), 'todo').statuses.size, 0, 'no status at all is a valid, empty view');
  assert.deepEqual(
    backlogList(tasks, epics, only()).groups.map((g) => g.epic.id),
    ['e3'],
    'only the empty epic',
  );
});

test('an epic with nothing to show under the statuses goes away, an empty one stays', () => {
  const list = backlogList(
    [task('a', { epicId: 'e1', status: 'done' }), task('b', { epicId: 'e2' })],
    epics,
    OPEN_VIEW,
  );
  assert.deepEqual(ids(list.groups.map((g) => g.epic)), ['e2', 'e3']);
});

test('the epic filter lists one epic, the tasks of no epic, or everything', () => {
  const one = backlogList(tasks, epics, view({ epic: 'e1' }));
  assert.deepEqual(ids(one.groups.map((g) => g.epic)), ['e1']);
  assert.deepEqual(one.loose, [], 'the loose tasks are not of that epic');
  const loose = backlogList(tasks, epics, view({ epic: NO_EPIC }));
  assert.deepEqual(loose.groups, []);
  assert.deepEqual(ids(loose.loose), ['s2', 't3']);
  const all = backlogList(tasks, epics, view({ epic: ALL_EPICS }));
  assert.equal(all.groups.length, 3);
  assert.deepEqual(ids(all.loose), ['s2', 't3']);
  const stale = backlogList(tasks, epics, view({ epic: 'deleted-epic' }));
  assert.equal(stale.groups.length, 3, 'an epic that is gone lists everything instead of an empty list');
  const orphan = [task('o', { epicId: 'deleted-epic' })];
  assert.deepEqual(
    ids(backlogList(orphan, [], view({ epic: NO_EPIC })).loose),
    ['o'],
    'a task of an unknown epic is loose',
  );
});

test('the counts of the project do not depend on the filters', () => {
  for (const v of [only('todo'), view({ epic: 'e1' }), view({ grouping: 'none' }), view({ grouping: 'status' })]) {
    const list = backlogList(tasks, epics, v);
    assert.deepEqual([list.open, list.done], [5, 3]);
    assert.deepEqual(list.byStatus, { todo: 3, started: 2, done: 3 });
  }
});

test('the epics whose runs the list reads are the ones it shows, whatever the grouping', () => {
  // e3 has no task: its header stays. e4 holds finished tasks only: the status filter hides it with them.
  const known = [...epics, epic('e4')];
  const world = [...tasks, task('d4', { epicId: 'e4', status: 'done' })];
  const sorted = (v, among = known) => listedEpicIds(backlogList(world, known, v), among).sort();
  assert.deepEqual(sorted(OPEN_VIEW), ['e1', 'e2', 'e3']);
  assert.deepEqual(sorted(only('done')), ['e1', 'e2', 'e3', 'e4']);
  assert.deepEqual(sorted(view({ epic: 'e2' })), ['e2']);
  assert.deepEqual(sorted(view({ epic: NO_EPIC })), []);
  assert.deepEqual(sorted(view({ grouping: 'status' })), ['e1', 'e2']);
  assert.deepEqual(sorted(view({ grouping: 'none', epic: 'e1' })), ['e1']);
  assert.deepEqual(sorted(view({ grouping: 'status' }), []), [], 'no epic known');
  const stale = [...world, task('x', { epicId: 'gone' })];
  assert.deepEqual(
    listedEpicIds(backlogList(stale, known, view({ grouping: 'none' })), known).sort(),
    ['e1', 'e2'],
    'an epic that is gone is not read',
  );
});

test('grouped by status: one section per status that has tasks, each by due date, epics without a header', () => {
  const list = backlogList(tasks, epics, view({ grouping: 'status', statuses: new Set(['todo', 'started', 'done']) }));
  assert.deepEqual(list.groups, []);
  assert.deepEqual(list.loose, []);
  assert.deepEqual(
    list.sections.map((section) => [section.status, ids(section.tasks)]),
    [
      ['todo', ['t2', 't1', 't3']],
      ['started', ['s2', 's1']],
      ['done', ['d1', 'd2', 'd3']],
    ],
  );
  const started = backlogList(tasks, epics, view({ grouping: 'status', statuses: new Set(['started']) }));
  assert.deepEqual(
    started.sections.map((section) => section.status),
    ['started'],
  );
  assert.deepEqual(ids(backlogList(tasks, epics, view({ grouping: 'status', epic: 'e2' })).sections[0].tasks), ['t2']);
});

test('grouped by nothing: one flat list by due date', () => {
  const list = backlogList(tasks, epics, view({ grouping: 'none' }));
  assert.deepEqual(list.groups, []);
  assert.deepEqual(list.sections, []);
  assert.deepEqual(ids(list.loose), ['s2', 't2', 't1', 's1', 't3']);
  assert.deepEqual(ids(backlogList(tasks, epics, view({ grouping: 'none', epic: NO_EPIC })).loose), ['s2', 't3']);
});

test('a row stays selected in every grouping, an epic header only where it is listed', () => {
  const flat = backlogList(tasks, epics, view({ grouping: 'none' }));
  assert.deepEqual(firstSelection(flat), { kind: 'task', id: 's2' });
  assert.deepEqual(
    pickSelection(flat, { kind: 'task', id: 't1' }),
    { kind: 'task', id: 't1' },
    'a task of an epic, flat',
  );
  assert.deepEqual(pickSelection(flat, { kind: 'epic', id: 'e1' }), { kind: 'task', id: 's2' }, 'no header to select');
  const byStatus = backlogList(tasks, epics, view({ grouping: 'status' }));
  assert.deepEqual(firstSelection(byStatus), { kind: 'task', id: 't2' });
  assert.deepEqual(pickSelection(byStatus, { kind: 'task', id: 's1' }), { kind: 'task', id: 's1' });
  assert.deepEqual(pickSelection(byStatus, { kind: 'task', id: 'd1' }), { kind: 'task', id: 't2' }, 'finished, hidden');
  assert.equal(firstSelection(backlogList([], [], view({ grouping: 'status' }))), null);
});

test('opening a task also puts back the verdict and the text that hid it', () => {
  const human = analysed('h9', 'human', { text: 'Grille semaine' });
  const hidden = view({ triage: new Set(['autonomous']), query: 'quota' });
  assert.deepEqual(ids(backlogList([human], [], hidden).loose), [], 'hidden by both');
  const revealed = revealTask(hidden, human, []);
  assert.deepEqual(
    [...revealed.triage].sort(),
    ['autonomous', 'human'],
    'its verdict is listed again, the others stay',
  );
  assert.equal(revealed.query, '', 'the text it does not hold is cleared');
  assert.deepEqual(ids(backlogList([human], [], revealed).loose), ['h9']);
  const kept = view({ query: 'grille' });
  assert.equal(revealTask(kept, human, []), kept, 'a text it holds, a verdict listed: nothing changes');
  const plain = task('n9');
  assert.deepEqual([...revealTask(view({ triage: new Set() }), plain, []).triage], [], 'no verdict, nothing to add');
});

test('opening a task makes the list show it: its status is added, the epic filter lets go of what hides it', () => {
  const finished = tasks.find((t) => t.id === 'd1');
  const shown = revealTask(OPEN_VIEW, finished, epics);
  assert.deepEqual([...shown.statuses].sort(), ['done', 'started', 'todo']);
  assert.ok(shownOf(backlogList(tasks, epics, shown), 'e1').includes('d1'));
  assert.ok(!shownOf(backlogList(tasks, epics, OPEN_VIEW), 'e1').includes('d1'), 'hidden without it');

  const open = tasks.find((t) => t.id === 't1');
  assert.equal(revealTask(OPEN_VIEW, open, epics), OPEN_VIEW, 'nothing hides it: the view is the same one');

  const byEpic = view({ epic: 'e2' });
  const revealed = revealTask(byEpic, open, epics);
  assert.equal(revealed.epic, ALL_EPICS, 'another epic was asked for');
  assert.deepEqual([...revealed.statuses].sort(), ['started', 'todo']);
  assert.equal(
    revealTask(
      byEpic,
      tasks.find((t) => t.id === 't2'),
      epics,
    ),
    byEpic,
    'the asked epic holds it',
  );

  const noEpic = view({ epic: NO_EPIC });
  assert.equal(revealTask(noEpic, open, epics).epic, ALL_EPICS, 'it belongs to an epic');
  assert.equal(
    revealTask(
      noEpic,
      tasks.find((t) => t.id === 't3'),
      epics,
    ),
    noEpic,
    'it belongs to none',
  );
  const orphan = task('o', { epicId: 'gone' });
  assert.equal(revealTask(noEpic, orphan, epics), noEpic, 'an unknown epic counts as none');

  const both = revealTask(
    view({ epic: 'e2', statuses: new Set(['todo']) }),
    tasks.find((t) => t.id === 's1'),
    epics,
  );
  assert.deepEqual([both.epic, [...both.statuses].sort()], [ALL_EPICS, ['started', 'todo']]);
  assert.equal(revealTask(view({ grouping: 'status' }), finished, epics).grouping, 'status', 'the grouping stays');
});

// ---- Exécution

const run = (over = {}) => ({
  id: 'r',
  epicId: 'e',
  projectId: 'p',
  status: 'running',
  order: ['a', 'b', 'c'],
  members: ['a', 'b', 'c'],
  currentTaskId: 'a',
  ...over,
});
const label = (over, r = null) => executionLabel(task('a', over), r);

test('Exécution says what is known today: a new session, the session launched, a command, done', () => {
  assert.equal(label({}), 'nouvelle session');
  assert.equal(label({ status: 'started', sessionId: 's' }), 'session lancée');
  assert.equal(label({ execution: { type: 'command', commandId: 'c', completion: 'manual' } }), 'commande');
  assert.equal(
    label({ status: 'started', execution: { type: 'command', commandId: 'c', completion: 'manual' } }),
    'commande',
  );
  assert.equal(label({ status: 'done' }), 'terminée');
});

test('Exécution names the step of the epic run: current step and its state, steps to come, finished steps', () => {
  assert.equal(label({ status: 'started' }, run()), 'étape 1 · en cours');
  assert.equal(label({ status: 'started' }, run({ status: 'waiting-validation' })), 'étape 1 · à valider');
  assert.equal(label({ status: 'started' }, run({ status: 'blocked' })), 'étape 1 · bloquée');
  assert.equal(label({ status: 'started' }, run({ status: 'failed' })), 'étape 1 · échec');
  assert.equal(executionLabel(task('c'), run()), 'étape 3', 'not its turn yet');
  assert.equal(executionLabel(task('b'), run({ singleSession: true })), "étape 2 · session de l'epic");
  assert.equal(executionLabel(task('b', { status: 'done' }), run()), 'étape 2 · terminée');
  assert.equal(executionLabel(task('x'), run()), 'nouvelle session', 'not part of the run');
  assert.equal(
    executionLabel(task('c', { execution: { type: 'command', commandId: 'c', completion: 'manual' } }), run()),
    'étape 3',
    'a command step of a live run is named by its step',
  );
});

test('Exécution ignores a run that is over: finished runs only number the tasks they finished', () => {
  for (const status of ['succeeded', 'stopped']) {
    assert.equal(label({}, run({ status })), 'nouvelle session', status);
    assert.equal(label({ status: 'started' }, run({ status })), 'session lancée', status);
  }
  assert.equal(label({ status: 'done' }, run({ status: 'succeeded' })), 'étape 1 · terminée');
});

const analysed = (id, verdict, over = {}) =>
  task(id, { triage: { verdict, confidence: 0.9, openQuestions: 0, corrected: false, analysis: null }, ...over });

test('[SPEC-PL-1] the verdict of an open task is what the « Triage » buttons count and filter on', () => {
  assert.deepEqual([...TRIAGE_KEYS], ['autonomous', 'human', 'prerequisite']);
  assert.equal(triageKey(analysed('a', 'autonomous')), 'autonomous');
  assert.equal(triageKey(analysed('a', 'human')), 'human');
  assert.equal(triageKey(analysed('a', 'prerequisite')), 'prerequisite');
  // A finished task, a command and a task without verdict have none to filter on.
  assert.equal(triageKey(analysed('a', 'human', { status: 'done' })), null);
  assert.equal(triageKey(analysed('a', 'human', { execution: { type: 'command' } })), null);
  assert.equal(triageKey(task('a', { triage: null })), null);
  assert.equal(triageKey(analysed('a', null)), null);
  const list = [
    analysed('a1', 'autonomous', { epicId: 'e1' }),
    analysed('a2', 'autonomous'),
    analysed('h1', 'human', { epicId: 'e1' }),
    analysed('p1', 'prerequisite'),
    analysed('d1', 'autonomous', { status: 'done' }),
    task('n1'),
  ];
  const all = backlogList(list, [epic('e1')], view());
  assert.deepEqual(all.byTriage, { autonomous: 2, human: 1, prerequisite: 1 }, 'open tasks only, whatever the filters');
  const without = backlogList(list, [epic('e1')], toggleTriage(view(), 'human'));
  assert.deepEqual(shownOf(without, 'e1'), ['a1']);
  assert.deepEqual(ids(without.loose).sort(), ['a2', 'n1', 'p1'], 'a task without verdict stays');
  assert.deepEqual(without.byTriage, all.byTriage, 'the counts do not follow the filters');
  const none = backlogList(list, [epic('e1')], view({ triage: new Set() }));
  assert.deepEqual(ids(none.loose), ['n1']);
  assert.deepEqual(none.groups, [], 'an epic with nothing left to show goes with it');
  // Toggling is symmetrical and never changes the view it is given.
  const toggled = toggleTriage(view(), 'human');
  assert.deepEqual([...toggled.triage].sort(), ['autonomous', 'prerequisite']);
  assert.deepEqual([...toggleTriage(toggled, 'human').triage].sort(), ['autonomous', 'human', 'prerequisite']);
  assert.deepEqual([...OPEN_VIEW.triage].sort(), ['autonomous', 'human', 'prerequisite']);
});

test('the « Filtrer… » field keeps the tasks whose title or code holds the text, in every grouping', () => {
  const list = [
    task('5e0a1', { text: 'Éditeur de tâche planifiée\nsuite', epicId: 'e1' }),
    task('9a771', { text: 'Grille semaine', epicId: 'e1' }),
    task('2f6d1', { text: 'Garde-fous : quota' }),
  ];
  assert.equal(matchesQuery(list[0], ''), true);
  assert.equal(matchesQuery(list[0], '   '), true);
  assert.equal(matchesQuery(list[0], 'ÉDITEUR'), true, 'whatever the case');
  assert.equal(matchesQuery(list[0], 'suite'), false, 'the title is the first line');
  assert.equal(matchesQuery(list[0], '5E0A'), true, 'the code');
  assert.equal(matchesQuery(list[0], 'e0a'), false, 'the code from its start');
  const found = backlogList(list, [epic('e1')], view({ query: 'grille' }));
  assert.deepEqual(shownOf(found, 'e1'), ['9a771']);
  assert.deepEqual(ids(found.loose), []);
  const loose = backlogList(list, [epic('e1')], view({ query: 'quota' }));
  assert.deepEqual(loose.groups, [], 'the epic without a match goes');
  assert.deepEqual(ids(loose.loose), ['2f6d1']);
  assert.deepEqual(ids(backlogList(list, [], view({ query: '2f6d', grouping: 'none' })).loose), ['2f6d1']);
  assert.deepEqual(
    backlogList(list, [], view({ query: 'garde', grouping: 'status' })).sections.map((s) => ids(s.tasks)),
    [['2f6d1']],
  );
  assert.equal(backlogList(list, [], view({ query: 'garde' })).open, 3, 'the counts are those of the project');
});
