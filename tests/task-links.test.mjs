import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dependencyCandidates,
  downstream,
  openBlockers,
  taskCode,
  taskLabelIn,
  upstream,
} from '../web/src/backlog/tasks.ts';

// [SPEC-DP-2] [SPEC-DP-3] What a task waits for and what waits for it, among the tasks of the machine, whatever their
// project: the « Amont » and « Aval » of the inspector and the tasks the search for a dependency offers.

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
const ids = (links) => links.map((link) => link.task.id);
const flags = (links) => links.map((link) => [link.task.id, link.indirect]);

test('a task is named by the first four characters of its identifier', () => {
  assert.equal(taskCode({ id: 'c2d8f3e1-0000-4000-8000-000000000000' }), 'c2d8');
  assert.equal(taskCode({ id: 'ab' }), 'ab');
});

test('the title of a task of another project is followed by « ↗ project »', () => {
  const name = (projectId) => ({ q: 'Cadran' })[projectId] ?? projectId;
  assert.equal(taskLabelIn(task('a'), 'p', name, 60), 'Task a');
  assert.equal(taskLabelIn(task('b', { projectId: 'q' }), 'p', name, 60), 'Task b ↗ Cadran');
  assert.equal(taskLabelIn(task('c', { projectId: 'q', text: 'Long title here' }), 'p', name, 4), 'Long ↗ Cadran');
});

test('what a task waits for lists its own dependencies first, then those of those, each task once', () => {
  const a = task('a');
  const b = task('b', { dependsOn: ['a'] });
  const c = task('c', { dependsOn: ['b'] });
  const d = task('d', { dependsOn: ['c', 'a'] });
  const tasks = [a, b, c, d];
  assert.deepEqual(flags(upstream(d, tasks)), [
    ['c', false],
    ['a', false],
    ['b', true],
  ]);
  assert.deepEqual(flags(upstream(c, tasks)), [
    ['b', false],
    ['a', true],
  ]);
  assert.deepEqual(upstream(a, tasks), []);
});

test('what waits for a task lists the tasks that name it first, then the ones that wait for them', () => {
  const a = task('a');
  const b = task('b', { dependsOn: ['a'] });
  const c = task('c', { dependsOn: ['b'] });
  const d = task('d', { dependsOn: ['a'] });
  const e = task('e', { dependsOn: ['c', 'd'] });
  const tasks = [a, b, c, d, e];
  assert.deepEqual(flags(downstream(a, tasks)), [
    ['b', false],
    ['d', false],
    ['c', true],
    ['e', true],
  ]);
  assert.deepEqual(flags(downstream(d, tasks)), [['e', false]], 'a task naming several tasks waits for each of them');
  assert.deepEqual(flags(downstream(c, tasks)), [['e', false]]);
  assert.deepEqual(ids(downstream(e, tasks)), []);
});

test('the links cross projects, and a dependency that is not among the tasks is left out', () => {
  const foreign = task('foreign', { projectId: 'q' });
  const mine = task('mine', { dependsOn: ['foreign', 'gone'] });
  const theirs = task('theirs', { projectId: 'q', dependsOn: ['mine'] });
  const tasks = [foreign, mine, theirs];
  assert.deepEqual(ids(upstream(mine, tasks)), ['foreign']);
  assert.deepEqual(ids(downstream(mine, tasks)), ['theirs']);
  assert.deepEqual(ids(downstream(foreign, tasks)), ['mine', 'theirs']);
});

test('a cycle left in old data ends the walk and never lists the task itself', () => {
  const a = task('a', { dependsOn: ['c'] });
  const b = task('b', { dependsOn: ['a'] });
  const c = task('c', { dependsOn: ['b'] });
  const tasks = [a, b, c];
  assert.deepEqual(ids(upstream(a, tasks)), ['c', 'b']);
  assert.deepEqual(ids(downstream(a, tasks)), ['b', 'c']);
  const selfish = task('s', { dependsOn: ['s'] });
  assert.deepEqual(upstream(selfish, [selfish]), []);
  assert.deepEqual(downstream(selfish, [selfish]), []);
});

test('the open dependencies are read among the tasks of the machine, a missing one is ignored', () => {
  const open = task('open', { projectId: 'q' });
  const done = task('done', { projectId: 'q', status: 'done' });
  const waiting = task('waiting', { dependsOn: ['open', 'done', 'gone'] });
  assert.deepEqual(
    ids([{ task: waiting }, ...openBlockers(waiting, [waiting, open, done]).map((task) => ({ task }))]),
    ['waiting', 'open'],
  );
  assert.deepEqual(openBlockers(waiting, []), []);
});

test('the tasks offered as a dependency exclude the task, its dependencies and whatever waits for it, directly or not', () => {
  const a = task('a');
  const b = task('b', { dependsOn: ['a'] });
  const c = task('c', { dependsOn: ['b'] });
  const d = task('d');
  const tasks = [a, b, c, d];
  assert.deepEqual(ids(dependencyCandidates(a, tasks).map((t) => ({ task: t }))), ['d'], 'b and c wait for it');
  assert.deepEqual(ids(dependencyCandidates(b, tasks).map((t) => ({ task: t }))), ['d']);
  assert.deepEqual(ids(dependencyCandidates(d, tasks).map((t) => ({ task: t }))), ['a', 'b', 'c']);
});

test('the tasks of other projects are offered too, those of the own project first, the others project by project', () => {
  const mine = task('mine');
  const tasks = [
    task('x1', { projectId: 'q' }),
    task('p1'),
    task('y1', { projectId: 'r' }),
    task('x2', { projectId: 'q', status: 'done' }),
    mine,
    task('p2'),
    task('y2', { projectId: 'r' }),
  ];
  const offered = dependencyCandidates(mine, tasks).map((t) => t.id);
  assert.deepEqual(
    offered,
    ['p1', 'p2', 'x1', 'x2', 'y1', 'y2'],
    'finished tasks are offered, saying so in the picker',
  );
  // A task of another project that waits for this one, through a chain, is never offered: it would close a loop.
  const waiting = task('waiting', { projectId: 'q', dependsOn: ['mine'] });
  const later = task('later', { projectId: 'r', dependsOn: ['waiting'] });
  const loop = dependencyCandidates(mine, [mine, waiting, later, task('free', { projectId: 'q' })]).map((t) => t.id);
  assert.deepEqual(loop, ['free']);
});
