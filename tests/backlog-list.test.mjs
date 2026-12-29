import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  backlogList,
  firstSelection,
  globalBacklogList,
  OPEN_VIEW,
  pickSelection,
} from '../web/src/backlog/list-model.ts';
import { epicState, taskState } from '../web/src/backlog/task-state.ts';

// [SPEC-UI-6] What the list of the Tâches space shows, and what each line and the inspector say about a task or an epic.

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
const session = (id, status) => ({ id, status, title: id });
const ids = (list) => list.map((item) => item.id);
const WITH_DONE = { ...OPEN_VIEW, statuses: new Set(['todo', 'started', 'done']) };

test('epics come by due date, tasks of no epic or of an unknown epic are loose, finished work hides behind the filter', () => {
  const tasks = [
    task('a', { epicId: 'late' }),
    task('b', { epicId: 'soon', dueDate: '2026-01-02' }),
    task('c'),
    task('d', { epicId: 'gone' }),
    task('e', { status: 'done' }),
    task('f', { epicId: 'finished', status: 'done' }),
    task('g', { dueDate: '2026-03-01' }),
  ];
  const epics = [epic('late'), epic('soon', { dueDate: '2026-01-01' }), epic('finished'), epic('empty')];
  const open = backlogList(tasks, epics, OPEN_VIEW);
  assert.deepEqual(ids(open.groups.map((group) => group.epic)), ['soon', 'late', 'empty']);
  assert.deepEqual(ids(open.loose), ['g', 'c', 'd'], 'by due date, the ones without last');
  assert.deepEqual([open.open, open.done], [5, 2]);
  const all = backlogList(tasks, epics, WITH_DONE);
  assert.deepEqual(ids(all.groups.map((group) => group.epic)), ['soon', 'late', 'finished', 'empty']);
  assert.deepEqual(ids(all.loose), ['g', 'c', 'd', 'e']);
  assert.deepEqual([all.open, all.done], [5, 2], 'the counts do not depend on the filter');
});

test('an epic lists its tasks in the order the server runs them and counts the finished ones', () => {
  const tasks = [
    task('a', { epicId: 'e', dependsOn: ['c'], dueDate: '2026-02-01' }),
    task('b', { epicId: 'e', status: 'done' }),
    task('c', { epicId: 'e' }),
    task('x', { epicId: 'e', dependsOn: ['outside'] }),
    task('y', { epicId: 'e', dueDate: '2026-01-15' }),
  ];
  const [group] = backlogList(tasks, [epic('e')], OPEN_VIEW).groups;
  assert.deepEqual(ids(group.members), ['a', 'b', 'c', 'x', 'y']);
  assert.deepEqual(ids(group.open), ['c', 'a', 'x', 'y'], 'processing order: c before a, which depends on it');
  assert.deepEqual(
    ids(group.shown),
    ['c', 'a', 'x', 'y'],
    'processing order, due dates do not reorder, finished hidden',
  );
  assert.equal(group.done, 1);
  assert.deepEqual(
    ids(backlogList(tasks, [epic('e')], WITH_DONE).groups[0].shown),
    ['b', 'c', 'a', 'x', 'y'],
    'a finished task keeps its place in the order',
  );
});

test('the first line is the first epic, else the first loose task, else nothing', () => {
  assert.deepEqual(firstSelection(backlogList([task('a')], [epic('e')], OPEN_VIEW)), { kind: 'epic', id: 'e' });
  assert.deepEqual(firstSelection(backlogList([task('a'), task('b')], [], OPEN_VIEW)), { kind: 'task', id: 'a' });
  assert.equal(firstSelection(backlogList([], [], OPEN_VIEW)), null);
});

test('the selection stays while its line is listed, else it falls back to the first line', () => {
  const tasks = [task('a', { epicId: 'e' }), task('b'), task('c', { status: 'done' })];
  const list = backlogList(tasks, [epic('e')], OPEN_VIEW);
  assert.deepEqual(pickSelection(list, { kind: 'task', id: 'a' }), { kind: 'task', id: 'a' }, 'task of an epic');
  assert.deepEqual(pickSelection(list, { kind: 'task', id: 'b' }), { kind: 'task', id: 'b' }, 'loose task');
  assert.deepEqual(pickSelection(list, { kind: 'epic', id: 'e' }), { kind: 'epic', id: 'e' });
  assert.deepEqual(pickSelection(list, { kind: 'task', id: 'c' }), { kind: 'epic', id: 'e' }, 'finished, hidden');
  assert.deepEqual(pickSelection(list, { kind: 'task', id: 'gone' }), { kind: 'epic', id: 'e' }, 'deleted');
  assert.deepEqual(pickSelection(list, { kind: 'epic', id: 'gone' }), { kind: 'epic', id: 'e' });
  assert.deepEqual(pickSelection(list, null), { kind: 'epic', id: 'e' });
  assert.deepEqual(pickSelection(backlogList(tasks, [epic('e')], WITH_DONE), { kind: 'task', id: 'c' }), {
    kind: 'task',
    id: 'c',
  });
  assert.equal(pickSelection(backlogList([], [], OPEN_VIEW), { kind: 'task', id: 'a' }), null);
});

// `tasks`: the tasks of the machine, every project together.
const world = (over = {}) => ({
  sessions: [],
  tasks: [],
  launching: new Set(),
  commandActive: false,
  ...over,
});

test('a task starts with « Traiter dans une session… », restarts with « Relancer » and shows « Lancement… » while it launches', () => {
  const todo = task('a');
  assert.deepEqual(taskState(todo, world({ tasks: [todo] })).start, {
    label: 'Traiter dans une session…',
    disabled: false,
    title: undefined,
  });
  const started = task('b', { status: 'started', sessionId: 's' });
  const exited = world({ sessions: [session('s', 'exited')], tasks: [started] });
  assert.equal(taskState(started, exited).start.label, 'Relancer');
  assert.deepEqual(taskState(todo, world({ tasks: [todo], launching: new Set(['a']) })).start, {
    label: 'Lancement…',
    disabled: true,
    title: undefined,
  });
});

test('[SPEC-PL-7] a task whose only step left is its integration is not started again, and says that its conflicts are being resolved', () => {
  const triage = (subtasksDone) => ({ subtasksDone, subtasksTotal: 6 });
  const over = { status: 'started', automation: 'auto', triage: triage(6) };
  const finished = task('b', over);
  assert.equal(taskState(finished, world()).start, null);
  assert.equal(taskState(task('b', { ...over, automation: 'manual' }), world()).start.label, 'Relancer', 'cancelled');
  assert.equal(taskState(task('b', { ...over, triage: triage(5) }), world()).start.label, 'Relancer');
  const pill = (conflicts) => taskState(finished, world({ conflicts })).pill;
  assert.deepEqual([pill(null).label, pill(null).className], ['À valider', 'review']);
  assert.deepEqual(
    [pill('resolving').label, pill('resolving').className],
    ['Conflits en cours de résolution', 'started'],
  );
  assert.match(pill('resolving').title, /rien à faire pour l’instant/);
  assert.deepEqual([pill('question').label, pill('question').className], ['En attente', 'waiting']);
});

test('no start button for a finished task, a live session, a running command or a task handled in another project', () => {
  const todo = task('a');
  const live = task('b', { status: 'started', sessionId: 's' });
  const copy = task('copy', { projectId: 'other', originTaskId: 'a' });
  assert.equal(taskState(task('d', { status: 'done' }), world()).start, null);
  const running = world({ sessions: [session('s', 'running')], tasks: [live] });
  assert.equal(taskState(live, running).start, null);
  assert.equal(taskState(live, running).sessionActive, true);
  assert.equal(taskState(todo, world({ tasks: [todo], commandActive: true })).start, null);
  const delegated = taskState(todo, world({ tasks: [todo, copy] }));
  assert.equal(delegated.start, null);
  assert.equal(delegated.delegated, true);
});

test('an open dependency blocks the start with a written reason, and the task shows as blocked', () => {
  const first = task('first');
  const second = task('second', { dependsOn: ['first', 'unknown'] });
  const tasks = [first, second];
  const state = taskState(second, world({ tasks }));
  assert.deepEqual(
    state.blockers.map((blocker) => blocker.id),
    ['first'],
  );
  assert.deepEqual(
    state.dependencies.map((dependency) => dependency.id),
    ['first'],
    'an unknown id is dropped',
  );
  assert.deepEqual(state.start, {
    label: 'Traiter dans une session…',
    disabled: true,
    title: "Terminez d'abord les tâches dont celle-ci dépend",
  });
  assert.deepEqual(state.pill, { label: 'Bloquée', className: 'blocked' });
  const finished = [task('first', { status: 'done' }), second];
  assert.equal(taskState(second, world({ tasks: finished })).start.disabled, false);
});

test('a dependency in another project of the machine blocks the start while it is open [SPEC-DP-2]', () => {
  const foreign = task('foreign', { projectId: 'other', text: 'Ring the alarm' });
  const waiting = task('waiting', { dependsOn: ['foreign'] });
  const blocked = taskState(waiting, world({ tasks: [waiting, foreign] }));
  assert.deepEqual(
    blocked.dependencies.map((dependency) => dependency.id),
    ['foreign'],
  );
  assert.deepEqual(
    blocked.blockers.map((blocker) => blocker.id),
    ['foreign'],
  );
  assert.equal(blocked.start.disabled, true);
  assert.deepEqual(blocked.pill, { label: 'Bloquée', className: 'blocked' });
  const finished = task('foreign', { projectId: 'other', status: 'done' });
  const free = taskState(waiting, world({ tasks: [waiting, finished] }));
  assert.deepEqual(free.blockers, []);
  assert.equal(free.start.disabled, false);
  assert.equal(free.dependencies.length, 1, 'a finished prerequisite is still a dependency');
  assert.equal(taskState(waiting, world({ tasks: [waiting] })).start.disabled, false, 'a prerequisite that is gone');
});

test('only an open task of no epic and for an agent, not blocked, can be delegated', () => {
  const base = task('a');
  const can = (candidate, over = {}) => taskState(candidate, world({ tasks: [candidate], ...over })).canDelegate;
  assert.equal(can(base), true);
  assert.equal(can(task('a', { status: 'started' })), false);
  assert.equal(can(task('a', { epicId: 'e' })), false);
  assert.equal(can(task('a', { execution: { type: 'command', commandId: 'c', completion: 'manual' } })), false);
  assert.equal(can(task('a', { dependsOn: ['x'] }), { tasks: [task('a', { dependsOn: ['x'] }), task('x')] }), false);
  assert.equal(can(base, { tasks: [task('copy', { originTaskId: 'a' })] }), false);
});

test('« Rattacher » is offered unless a session or a command already works on the task', () => {
  const live = task('a', { status: 'started', sessionId: 's' });
  const withSession = world({ sessions: [session('s', 'waiting')], tasks: [live] });
  assert.equal(taskState(live, withSession).canClaim, false);
  assert.equal(taskState(task('b'), world({ commandActive: true })).canClaim, false);
  assert.equal(taskState(task('c'), world()).canClaim, true);
});

test('the session working on a task and the one it came from are found', () => {
  const t = task('a', { status: 'started', sessionId: 'worker', sourceSessionId: 'origin' });
  const state = taskState(t, world({ sessions: [session('worker', 'running'), session('origin', 'exited')] }));
  assert.equal(state.session.id, 'worker');
  assert.equal(state.source.id, 'origin');
  assert.equal(taskState(task('b'), world()).session, undefined);
});

// By default the machine holds the tasks of the project and no other: a test names the others in `tasks`.
const epicWorld = (over = {}) => ({
  sessions: [],
  epics: [],
  projectTasks: [],
  tasks: over.projectTasks ?? [],
  projectName: (projectId) => `Project ${projectId}`,
  launching: new Set(),
  workspaceMode: 'isolated',
  ...over,
});

test('an epic numbers its open tasks in processing order and counts the finished ones', () => {
  const e = epic('e');
  const projectTasks = [
    task('a', { epicId: 'e', dependsOn: ['b'] }),
    task('b', { epicId: 'e' }),
    task('c', { epicId: 'e', status: 'done' }),
    task('z'),
  ];
  const state = epicState(e, epicWorld({ projectTasks }), null);
  assert.deepEqual(
    state.members.map((t) => t.id),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    [...state.position],
    [
      ['b', 1],
      ['a', 2],
    ],
  );
  assert.equal(state.done, 1);
});

test("« Traiter l'epic » names where the conversations will work, or is plain for an epic of commands", () => {
  const e = epic('e');
  const llm = [task('a', { epicId: 'e' })];
  const command = [task('a', { epicId: 'e', execution: { type: 'command', commandId: 'c', completion: 'manual' } })];
  assert.equal(epicState(e, epicWorld({ projectTasks: llm }), null).start.label, "Traiter l'epic dans un worktree");
  assert.equal(
    epicState(e, epicWorld({ projectTasks: llm, workspaceMode: 'shared' }), null).start.label,
    "Traiter l'epic dans le dossier du projet",
  );
  assert.equal(epicState(e, epicWorld({ projectTasks: command }), null).start.label, "Traiter l'epic");
  const launching = epicState(e, epicWorld({ projectTasks: llm, launching: new Set(['e']) }), null);
  assert.deepEqual([launching.start.label, launching.start.disabled], ['Lancement…', true]);
});

test('an epic whose run started goes on where it began', () => {
  const e = epic('e');
  const projectTasks = [task('a', { epicId: 'e' })];
  const run = (workspace) => ({ status: 'stopped', workspace });
  const isolated = epicState(e, epicWorld({ projectTasks }), run({ mode: 'isolated', path: '/copies/e' }));
  assert.equal(isolated.start.label, 'Poursuivre l’epic dans son worktree');
  assert.match(isolated.startHint, /dans \/copies\/e$/);
  const shared = epicState(e, epicWorld({ projectTasks }), run({ mode: 'shared', path: '/projects/p' }));
  assert.equal(shared.start.label, 'Poursuivre l’epic dans son dossier d’origine');
});

test('a run that is active or failed holds the epic: no start, no delegation, no written reason', () => {
  const e = epic('e');
  const projectTasks = [task('a', { epicId: 'e' })];
  for (const status of ['running', 'waiting-validation', 'blocked', 'failed']) {
    const state = epicState(e, epicWorld({ projectTasks }), { status, workspace: null });
    assert.equal(state.runHoldsEpic, true, status);
    assert.equal(state.start, null, status);
    assert.equal(state.canDelegate, false, status);
  }
  for (const status of ['stopped', 'succeeded']) {
    const state = epicState(e, epicWorld({ projectTasks }), { status, workspace: null });
    assert.equal(state.runHoldsEpic, false, status);
    assert.notEqual(state.start, null, status);
  }
});

test('the reason an epic cannot start is written in a fixed order: nothing to do, delegated, outside work, live session', () => {
  const e = epic('e');
  const own = (id, over = {}) => task(id, { epicId: 'e', ...over });
  const reason = (world) => epicState(e, epicWorld(world), null);
  const nothing = reason({ projectTasks: [own('a', { status: 'done' })] });
  assert.equal(nothing.startHint, 'Aucune tâche ouverte dans cet epic');
  assert.equal(nothing.start.disabled, true);
  assert.equal(nothing.canDelegate, false);
  const copyOfTask = task('copy', { projectId: 'other', originTaskId: 'a' });
  const delegated = reason({ projectTasks: [own('a')], tasks: [copyOfTask] });
  assert.equal(delegated.startHint, 'Traité dans un autre projet : supprimez sa copie pour le traiter ici');
  assert.equal(delegated.start.disabled, true);
  const delegatedEpic = reason({ projectTasks: [own('a')], epics: [epic('other', { originEpicId: 'e' })] });
  assert.equal(delegatedEpic.delegated, true);
  assert.equal(delegatedEpic.canDelegate, false);
  assert.equal(delegatedEpic.start.disabled, true);
  const outside = reason({
    projectTasks: [own('a', { dependsOn: ['x'] }), task('x', { text: 'Prepare data' })],
  });
  assert.equal(outside.startHint, "Attend des tâches hors de l'epic : Prepare data");
  assert.equal(outside.start.disabled, true);
  assert.deepEqual(
    outside.outsideBlockers.map((t) => t.id),
    ['x'],
  );
  const live = reason({
    sessions: [session('s', 'running')],
    projectTasks: [own('a', { status: 'started', sessionId: 's' })],
  });
  assert.equal(live.startHint, 'Une session traite déjà cet epic');
  assert.equal(live.start.disabled, true);
  assert.equal(live.activeSession.id, 's');
  const free = reason({ projectTasks: [own('a'), own('b')] });
  assert.equal(free.startHint, 'Le serveur ordonnance les 2 tâche(s) selon leurs dépendances');
  assert.equal(free.startBlocked, false);
  assert.equal(free.start.disabled, false);
  assert.equal(free.canDelegate, true);
});

test('only an open dependency outside the epic holds its start back', () => {
  const e = epic('e');
  const own = (id, over = {}) => task(id, { epicId: 'e', ...over });
  const state = (projectTasks) => epicState(e, epicWorld({ projectTasks }), null);
  const inside = state([own('a'), own('b', { dependsOn: ['a'] })]);
  assert.deepEqual(inside.outsideBlockers, [], 'a dependency inside the epic is the order of the run');
  assert.equal(inside.start.disabled, false);
  const finished = state([own('a', { dependsOn: ['x'] }), task('x', { status: 'done' })]);
  assert.deepEqual(finished.outsideBlockers, [], 'a finished task outside the epic holds nothing');
  assert.equal(finished.start.disabled, false);
});

test('an open dependency of another project holds an epic back, and the hint names the project [SPEC-DP-2]', () => {
  const e = epic('e');
  const own = task('a', { epicId: 'e', dependsOn: ['x', 'y'] });
  const x = task('x', { projectId: 'other', text: 'Ring the alarm' });
  const y = task('y', { projectId: 'third', text: 'Order flour' });
  const projectName = (projectId) => ({ other: 'Cadran', third: 'Fournil' })[projectId];
  const state = (tasks) => epicState(e, epicWorld({ projectTasks: [own], tasks, projectName }), null);
  const held = state([own, x, y]);
  assert.deepEqual(
    held.outsideBlockers.map((blocker) => blocker.id),
    ['x', 'y'],
  );
  assert.equal(held.startHint, "Attend des tâches hors de l'epic : Ring the alarm ↗ Cadran · Order flour ↗ Fournil");
  assert.equal(held.start.disabled, true);
  const half = state([own, { ...x, status: 'done' }, y]);
  assert.equal(half.startHint, "Attend des tâches hors de l'epic : Order flour ↗ Fournil");
  const free = state([own, { ...x, status: 'done' }, { ...y, status: 'done' }]);
  assert.deepEqual(free.outsideBlockers, []);
  assert.equal(free.start.disabled, false);
});

test('the session of an epic is the live one of a started task: a finished session or a reopened task does not count', () => {
  const e = epic('e');
  const state = (sessions, projectTasks) => epicState(e, epicWorld({ sessions, projectTasks }), null);
  const own = (over) => task('a', { epicId: 'e', ...over });
  const exited = state([session('s', 'exited')], [own({ status: 'started', sessionId: 's' })]);
  assert.equal(exited.activeSession, undefined);
  assert.equal(exited.start.disabled, false);
  const reopened = state([session('s', 'running')], [own({ status: 'todo', sessionId: 's' })]);
  assert.equal(reopened.activeSession, undefined, 'a task taken back to « À faire » is not worked on');
  assert.equal(reopened.start.disabled, false);
  const live = state([session('s', 'waiting')], [own({ status: 'started', sessionId: 's' })]);
  assert.equal(live.activeSession.id, 's');
});

const globalTask = (id, over = {}) => ({
  id,
  text: `Idea ${id}`,
  epicId: null,
  dueDate: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});
const globalEpic = (id, over = {}) => ({
  id,
  title: `Epic ${id}`,
  description: '',
  dueDate: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

test('the global list has its epics by due date, each with its tasks by due date, then the tasks of no known epic', () => {
  const tasks = [
    globalTask('a', { epicId: 'late' }),
    globalTask('b', { epicId: 'soon', dueDate: '2026-02-01' }),
    globalTask('c'),
    globalTask('d', { epicId: 'gone' }),
    globalTask('e', { epicId: 'soon', dueDate: '2026-01-15' }),
    globalTask('f', { dueDate: '2026-03-01' }),
    globalTask('g', { epicId: 'soon' }),
  ];
  const epics = [globalEpic('late'), globalEpic('soon', { dueDate: '2026-01-01' }), globalEpic('empty')];
  const snapshot = JSON.stringify([tasks, epics]);
  const list = globalBacklogList(tasks, epics);
  assert.deepEqual(
    list.groups.map((group) => [group.epic.id, ids(group.shown)]),
    [
      ['soon', ['e', 'b', 'g']],
      ['late', ['a']],
      ['empty', []],
    ],
    'an epic without task stays, so that tasks can be put into it',
  );
  assert.deepEqual(ids(list.loose), ['f', 'c', 'd'], 'an unknown epic counts as no epic');
  assert.equal(list.total, 7, 'every task waits for a dispatch');
  assert.equal(JSON.stringify([tasks, epics]), snapshot, 'the data of the server is not reordered in place');
  const none = globalBacklogList([], []);
  assert.deepEqual([none.groups, none.loose, none.total], [[], [], 0]);
});

test('the selection works on the global list as on a project list', () => {
  const list = globalBacklogList(
    [globalTask('in', { epicId: 'e' }), globalTask('loose')],
    [globalEpic('e'), globalEpic('empty')],
  );
  assert.deepEqual(firstSelection(list), { kind: 'epic', id: 'e' });
  assert.deepEqual(firstSelection(globalBacklogList([globalTask('loose')], [])), { kind: 'task', id: 'loose' });
  assert.equal(firstSelection(globalBacklogList([], [])), null);
  const task = { kind: 'task', id: 'in' };
  assert.equal(pickSelection(list, task), task, 'a task under an epic');
  assert.deepEqual(pickSelection(list, { kind: 'task', id: 'loose' }), { kind: 'task', id: 'loose' });
  assert.deepEqual(pickSelection(list, { kind: 'epic', id: 'empty' }), { kind: 'epic', id: 'empty' });
  assert.deepEqual(pickSelection(list, { kind: 'task', id: 'gone' }), { kind: 'epic', id: 'e' }, 'a task that left');
  assert.deepEqual(pickSelection(list, { kind: 'epic', id: 'gone' }), { kind: 'epic', id: 'e' }, 'an epic that left');
  assert.deepEqual(pickSelection(list, null), { kind: 'epic', id: 'e' });
});
