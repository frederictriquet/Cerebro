import assert from 'node:assert/strict';
import { test } from 'node:test';

const { isSpace, parseHash, parseMachine, scopeHash, SPACES, taskHash, topicHash } =
  await import('../web/src/route.ts');
const { INITIAL_REDIRECT_STATE, stepPinnedRedirect } = await import('../web/src/pinned-redirect-model.ts');

// [SPEC-UI-15] Routes of the desktop interface: a scope (every project, or one) and a space of the rail.

test('the routes of earlier versions still open the same pages', () => {
  const cases = [
    ['', { kind: 'home' }],
    ['#/', { kind: 'home' }],
    ['#/p/proj', { kind: 'project', projectId: 'proj' }],
    ['#/s/abc', { kind: 'session', sessionId: 'abc' }],
    ['#/s/abc/findings', { kind: 'session', sessionId: 'abc', panel: 'findings' }],
    ['#/c/run', { kind: 'council', councilId: 'run' }],
    ['#/m/box/', { kind: 'home' }],
    ['#/m/box/p/proj', { kind: 'project', projectId: 'proj' }],
    ['#/m/box/s/abc', { kind: 'session', sessionId: 'abc' }],
    ['#/m/box/s/abc/findings', { kind: 'session', sessionId: 'abc', panel: 'findings' }],
    ['#/m/box/c/run', { kind: 'council', councilId: 'run' }],
  ];
  for (const [hash, route] of cases) assert.deepEqual(parseHash(hash), route, hash);
  assert.equal(parseMachine('#/m/box/p/proj/git'), 'box');
});

test('the eight spaces are routed in the scope of every project and in the scope of one project', () => {
  assert.deepEqual(SPACES, ['sessions', 'tasks', 'agenda', 'topics', 'git', 'council', 'stats', 'settings']);
  for (const space of SPACES) {
    assert.equal(isSpace(space), true);
    assert.equal(scopeHash(null, space), `#/${space}`);
    assert.equal(scopeHash('proj', space), `#/p/proj/${space}`);
    assert.deepEqual(parseHash(`#/${space}`), { kind: 'home', space });
    assert.deepEqual(parseHash(`#/p/proj/${space}`), { kind: 'project', projectId: 'proj', space });
    // On another machine, the same routes follow the prefix.
    assert.deepEqual(parseHash(`#/m/box/${space}`), { kind: 'home', space });
    assert.deepEqual(parseHash(`#/m/box/p/proj/${space}`), { kind: 'project', projectId: 'proj', space });
  }
  assert.equal(scopeHash(null), '#/');
  assert.equal(scopeHash('proj'), '#/p/proj');
});

test('[SPEC-UI-15] a task of a project has its own route, on this machine and on another', () => {
  assert.equal(taskHash('proj', 'c2d8'), '#/p/proj/tasks/c2d8');
  assert.deepEqual(parseHash('#/p/proj/tasks/c2d8'), {
    kind: 'project',
    projectId: 'proj',
    space: 'tasks',
    taskId: 'c2d8',
  });
  assert.deepEqual(parseHash('#/m/box/p/proj/tasks/c2d8'), {
    kind: 'project',
    projectId: 'proj',
    space: 'tasks',
    taskId: 'c2d8',
  });
  // The task id only means something in the Tâches space; the other spaces ignore a fifth part.
  assert.deepEqual(parseHash('#/p/proj/git/c2d8'), { kind: 'project', projectId: 'proj', space: 'git' });
  assert.deepEqual(parseHash('#/p/proj/tasks/'), { kind: 'project', projectId: 'proj', space: 'tasks' });
  const id = 'a b/ç';
  assert.deepEqual(parseHash(taskHash(id, id)), { kind: 'project', projectId: id, space: 'tasks', taskId: id });
});

test('[SPEC-TP-7] a topic has its own route, in « Tous » and in a project, on this machine and on another', () => {
  assert.equal(topicHash(null, 't1'), '#/topics/t1');
  assert.equal(topicHash('proj', 't1'), '#/p/proj/topics/t1');
  assert.deepEqual(parseHash('#/topics/t1'), { kind: 'home', space: 'topics', topicId: 't1' });
  assert.deepEqual(parseHash('#/m/box/topics/t1'), { kind: 'home', space: 'topics', topicId: 't1' });
  assert.deepEqual(parseHash('#/p/proj/topics/t1'), {
    kind: 'project',
    projectId: 'proj',
    space: 'topics',
    topicId: 't1',
  });
  assert.deepEqual(parseHash('#/m/box/p/proj/topics/t1'), {
    kind: 'project',
    projectId: 'proj',
    space: 'topics',
    topicId: 't1',
  });
  // Without an id, the space alone; and the id belongs to the Topics space only, as a task id to the Tâches space.
  assert.deepEqual(parseHash('#/topics'), { kind: 'home', space: 'topics' });
  assert.deepEqual(parseHash('#/topics/'), { kind: 'home', space: 'topics' });
  assert.deepEqual(parseHash('#/p/proj/topics'), { kind: 'project', projectId: 'proj', space: 'topics' });
  assert.deepEqual(parseHash('#/git/t1'), { kind: 'home', space: 'git' });
  assert.deepEqual(parseHash('#/p/proj/tasks/t1'), {
    kind: 'project',
    projectId: 'proj',
    space: 'tasks',
    taskId: 't1',
  });
  const id = 'a b/ç';
  assert.deepEqual(parseHash(topicHash(null, id)), { kind: 'home', space: 'topics', topicId: id });
  assert.deepEqual(parseHash(topicHash(id, id)), { kind: 'project', projectId: id, space: 'topics', topicId: id });
});

test('a hash that names no space opens the home of its scope', () => {
  assert.equal(isSpace('accueil'), false);
  assert.equal(isSpace(undefined), false);
  assert.deepEqual(parseHash('#/nowhere'), { kind: 'home' });
  assert.deepEqual(parseHash('#/p/proj/nowhere'), { kind: 'project', projectId: 'proj' });
  assert.deepEqual(parseHash('#/m/box/nowhere'), { kind: 'home' });
});

test('the council space and a council run have different routes', () => {
  assert.deepEqual(parseHash('#/council'), { kind: 'home', space: 'council' });
  assert.deepEqual(parseHash('#/c/run'), { kind: 'council', councilId: 'run' });
  assert.deepEqual(parseHash('#/p/proj/council'), { kind: 'project', projectId: 'proj', space: 'council' });
});

test('a project identifier that needs escaping survives the round trip', () => {
  const id = 'a b/ç';
  assert.deepEqual(parseHash(scopeHash(id, 'git')), { kind: 'project', projectId: id, space: 'git' });
  assert.deepEqual(parseHash(scopeHash(id)), { kind: 'project', projectId: id });
});

// The pinned session opens when the home of its project is reached from outside the project scope.
const sessions = [
  { id: 'pin', projectId: 'A', pinned: true },
  { id: 'other', projectId: 'A', pinned: false },
  { id: 'b1', projectId: 'B', pinned: false },
];

function run(steps) {
  let state = INITIAL_REDIRECT_STATE;
  return steps.map((step) => {
    const result = stepPinnedRedirect(state, { loaded: true, sessions, sessionId: null, ...step });
    state = result.state;
    return result.target;
  });
}

const outside = { projectId: null, atHome: false };
const home = (projectId) => ({ projectId, atHome: true });
const space = (projectId) => ({ projectId, atHome: false });

test('arriving on the home of a project opens its pinned session', () => {
  assert.deepEqual(run([outside, home('A')]), [null, 'pin']);
  // Arriving from another session of the project does not change that.
  assert.deepEqual(run([{ ...outside, sessionId: 'other' }, home('A')]), [null, 'pin']);
});

test('coming back from the pinned session itself shows the project home', () => {
  assert.deepEqual(run([{ ...outside, sessionId: 'pin' }, home('A')]), [null, null]);
});

test('another space of the project never redirects, and neither does the move back to its home', () => {
  assert.deepEqual(run([outside, space('A')]), [null, null]);
  assert.deepEqual(run([outside, space('A'), home('A')]), [null, null, null]);
  assert.deepEqual(run([outside, home('B'), space('A'), home('A')]), [null, null, null, null]);
});

test('the decision waits for the first snapshot and is taken once', () => {
  let state = INITIAL_REDIRECT_STATE;
  const step = (input) => {
    const result = stepPinnedRedirect(state, { sessionId: null, sessions, ...input });
    state = result.state;
    return result.target;
  };
  assert.equal(step({ ...home('A'), loaded: false }), null);
  assert.equal(step({ ...home('A'), loaded: true }), 'pin');
  assert.equal(step({ ...home('A'), loaded: true }), null, 'the same arrival is not decided twice');
  // Pinning from the project page does not push the user out of it: the route stays and nothing redirects.
  assert.equal(step({ ...home('A'), loaded: true, sessions: [{ id: 'other', projectId: 'A', pinned: true }] }), null);
});

test('an arrival on a space before the snapshot does not redirect when the snapshot comes', () => {
  let state = INITIAL_REDIRECT_STATE;
  const first = stepPinnedRedirect(state, { ...space('A'), sessionId: null, loaded: false, sessions });
  state = first.state;
  const second = stepPinnedRedirect(state, { ...space('A'), sessionId: null, loaded: true, sessions });
  assert.equal(first.target, null);
  assert.equal(second.target, null);
});

test('leaving a project and coming back opens its pinned session again', () => {
  assert.deepEqual(run([outside, home('A'), home('B'), home('A')]), [null, 'pin', null, 'pin']);
  assert.deepEqual(run([outside, home('A'), outside, home('A')]), [null, 'pin', null, 'pin']);
});
