import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attentionCounts } from '../web/src/format.ts';
import {
  epicCounters,
  epicGroupOpenByDefault,
  filterSessions,
  isClosedSubtaskSession,
  purgeable,
  sessionBucket,
  sessionSections,
  sessionSuivi,
  shortRelativeTime,
  splitEpicGroups,
  suiviLabel,
  suiviProgress,
} from '../web/src/sessions/model.ts';

// [SPEC-UI-5] The parts of the Sessions list, the epic groups and the « Suivi » column are plain functions.
const now = 1_800_000_000_000;
const minutes = (count) => count * 60_000;

function session(id, overrides = {}) {
  return {
    id,
    projectId: 'p1',
    agent: 'claude',
    mode: 'auto',
    model: null,
    effort: null,
    prompt: id,
    title: id,
    status: 'idle',
    attention: false,
    protected: false,
    pinned: false,
    attentionReason: null,
    attentionDetail: null,
    agentSessionId: null,
    exitCode: null,
    createdAt: now - minutes(500),
    updatedAt: now - minutes(10),
    worktree: null,
    epic: null,
    pendingFindings: 0,
    openSubtasks: 0,
    subtaskId: null,
    extensionIds: [],
    claudeOptions: null,
    claudeAccount: null,
    ...overrides,
  };
}

test('a session that stops for the user is À traiter, whatever its age and status', () => {
  assert.equal(sessionBucket(session('a', { status: 'waiting', attention: true }), now), 'attention');
  assert.equal(sessionBucket(session('b', { status: 'idle', attention: true }), now), 'attention');
  assert.equal(
    sessionBucket(session('c', { status: 'exited', pendingFindings: 2, updatedAt: now - minutes(900) }), now),
    'attention',
  );
  assert.equal(
    sessionBucket(session('d', { status: 'idle', attention: true, updatedAt: now - minutes(900) }), now),
    'attention',
    'an unread alert keeps the session in À traiter after an hour, as the bell counts it',
  );
});

test('a session waiting for an answer stays À traiter once its alert was read', () => {
  assert.equal(sessionBucket(session('a', { status: 'waiting', attention: false }), now), 'attention');
  assert.equal(
    sessionBucket(session('b', { status: 'waiting', attention: false, updatedAt: now - minutes(900) }), now),
    'attention',
  );
  assert.equal(
    sessionBucket(session('c', { status: 'idle', attention: false }), now),
    'inactive',
    'a finished turn that was read is not',
  );
});

test('the other sessions are En cours, Inactives or En sommeil', () => {
  assert.equal(sessionBucket(session('a', { status: 'running' }), now), 'running');
  assert.equal(sessionBucket(session('b', { status: 'starting' }), now), 'running');
  assert.equal(sessionBucket(session('d', { status: 'idle', updatedAt: now - minutes(59) }), now), 'inactive');
  assert.equal(sessionBucket(session('e', { status: 'exited', updatedAt: now - minutes(5) }), now), 'inactive');
  assert.equal(sessionBucket(session('f', { status: 'idle', updatedAt: now - minutes(61) }), now), 'dormant');
  assert.equal(sessionBucket(session('g', { status: 'exited', updatedAt: now - minutes(3000) }), now), 'dormant');
  assert.equal(sessionBucket(session('h', { status: 'running', updatedAt: now - minutes(3000) }), now), 'running');
});

test('the À traiter part and the bell count the same sessions', () => {
  const sessions = [
    session('a', { status: 'waiting', attention: true }),
    session('b', { status: 'idle', attention: true, updatedAt: now - minutes(700) }),
    session('c', { status: 'exited', pendingFindings: 3 }),
    session('d', { status: 'waiting', attention: false }),
    session('e', { status: 'running' }),
  ];
  const parts = sessionSections(sessions, [], now);
  assert.deepEqual(parts.attention.map((s) => s.id).sort(), ['a', 'b', 'c', 'd']);
  assert.equal(parts.attention.length, attentionCounts(sessions).total);
  assert.deepEqual(
    parts.running.map((s) => s.id),
    ['e'],
  );
});

test('each part keeps the order of the store: a session never moves because its activity changed', () => {
  const sessions = [
    session('first', { status: 'running', updatedAt: now - minutes(30) }),
    session('second', { status: 'running', updatedAt: now - minutes(1) }),
    session('third', { status: 'running', updatedAt: now - minutes(5) }),
  ];
  assert.deepEqual(
    sessionSections(sessions, [], now).running.map((s) => s.id),
    ['first', 'second', 'third'],
  );
  const touched = sessions.map((item) => (item.id === 'first' ? { ...item, updatedAt: now } : item));
  assert.deepEqual(
    sessionSections(touched, [], now).running.map((s) => s.id),
    ['first', 'second', 'third'],
  );
});

const epics = [
  { id: 'e1', projectId: 'p1', title: 'Livraison' },
  { id: 'e2', projectId: 'p1', title: 'Archives' },
];
const inEpic = (id, epicId, overrides = {}) =>
  session(id, { epic: { id: epicId, title: epics.find((epic) => epic.id === epicId).title }, ...overrides });

test('the sessions of an epic are grouped apart, never listed in the other parts', () => {
  const sessions = [
    inEpic('s1', 'e1', { status: 'running', updatedAt: now - minutes(2) }),
    inEpic('s2', 'e1', { status: 'idle', attention: true, updatedAt: now - minutes(9) }),
    inEpic('s3', 'e1', { status: 'exited', updatedAt: now - minutes(400) }),
    inEpic('a1', 'e2', { status: 'exited', updatedAt: now - minutes(900) }),
    session('loose', { status: 'running' }),
  ];
  const parts = sessionSections(sessions, epics, now);
  assert.deepEqual(
    parts.running.map((s) => s.id),
    ['loose'],
  );
  assert.deepEqual(parts.attention, []);
  assert.deepEqual(parts.dormant, []);
  assert.deepEqual(
    parts.epics.map((group) => group.epic.id),
    ['e1', 'e2'],
    'a group takes the place of its first session in the order of the store',
  );
  assert.deepEqual(
    parts.epics[0].sessions.map((s) => s.id),
    ['s1', 's2', 's3'],
  );
  assert.deepEqual(parts.epics[0].counters, { running: 1, attention: 1, questions: 0, pendingFindings: 0 });
});

test('a folded group shows how many of its sessions are running and to handle', () => {
  const counters = epicCounters([
    session('a', { status: 'running' }),
    session('b', { status: 'starting' }),
    session('c', { status: 'waiting', attention: true }),
    session('d', { status: 'idle', attention: true }),
    session('e', { status: 'exited', pendingFindings: 1 }),
    session('f', { status: 'exited' }),
  ]);
  assert.deepEqual(counters, { running: 2, attention: 3, questions: 1, pendingFindings: 1 });
  assert.deepEqual(epicCounters([]), { running: 0, attention: 0, questions: 0, pendingFindings: 0 });
});

test('a group starts folded when all its sessions stopped and none needs the user', () => {
  assert.equal(epicGroupOpenByDefault([session('a', { status: 'exited' }), session('b', { status: 'exited' })]), false);
  assert.equal(epicGroupOpenByDefault([session('a', { status: 'exited' }), session('b', { status: 'idle' })]), true);
  assert.equal(epicGroupOpenByDefault([session('a', { status: 'exited', pendingFindings: 2 })]), true);
  assert.equal(epicGroupOpenByDefault([session('a', { status: 'exited', attention: true })]), true);
  assert.equal(epicGroupOpenByDefault([]), false);
});

test('a session whose epic was renamed or removed keeps the epic stored on it', () => {
  const renamed = [{ id: 'e1', projectId: 'p1', title: 'Livraison renommée' }];
  const { groups, loose } = splitEpicGroups([inEpic('s1', 'e1'), inEpic('s2', 'e2')], renamed);
  assert.deepEqual(groups.map((group) => group.epic.title).sort(), ['Archives', 'Livraison renommée']);
  assert.deepEqual(loose, []);
  assert.equal(splitEpicGroups([session('x')], epics).groups.length, 0);
});

test('Purger counts what the server would delete: dormant, not protected, no open subtask', () => {
  const sessions = [
    session('a', { status: 'exited', updatedAt: now - minutes(120) }),
    session('b', { status: 'idle', updatedAt: now - minutes(120), protected: true }),
    session('c', { status: 'idle', updatedAt: now - minutes(120), openSubtasks: 2 }),
    session('d', { status: 'idle', updatedAt: now - minutes(120), pendingFindings: 1 }),
    session('e', { status: 'idle', updatedAt: now - minutes(10) }),
    inEpic('f', 'e1', { status: 'exited', updatedAt: now - minutes(120) }),
  ];
  assert.deepEqual(
    purgeable(sessions, now).map((s) => s.id),
    ['a', 'f'],
  );
});

test('the Sessions panel of the home filters by activity', () => {
  const sessions = [
    session('run', { status: 'running' }),
    session('sleep', { status: 'exited', updatedAt: now - minutes(500) }),
    session('ask', { status: 'waiting', attention: true, updatedAt: now - minutes(500) }),
  ];
  assert.deepEqual(
    filterSessions(sessions, 'active', now).map((s) => s.id),
    ['run', 'ask'],
  );
  assert.deepEqual(
    filterSessions(sessions, 'dormant', now).map((s) => s.id),
    ['sleep'],
  );
  assert.deepEqual(
    filterSessions(sessions, 'all', now).map((s) => s.id),
    ['run', 'sleep', 'ask'],
  );
});

test('Suivi: subtasks done over the ones not cancelled, the open count for an older machine, a dash for none', () => {
  assert.deepEqual(sessionSuivi({ subtasks: { done: 2, total: 5 }, openSubtasks: 3 }), {
    kind: 'ratio',
    done: 2,
    total: 5,
  });
  assert.deepEqual(sessionSuivi({ subtasks: { done: 0, total: 0 }, openSubtasks: 0 }), { kind: 'none' });
  assert.deepEqual(sessionSuivi({ openSubtasks: 4 }), { kind: 'open', open: 4 }, 'machine without the field');
  assert.deepEqual(sessionSuivi({ openSubtasks: 0 }), { kind: 'none' });
  assert.equal(suiviLabel({ kind: 'ratio', done: 3, total: 3 }), '3/3');
  assert.equal(suiviLabel({ kind: 'open', open: 4 }), '4 ouvertes');
  assert.equal(suiviLabel({ kind: 'open', open: 1 }), '1 ouverte');
  assert.equal(suiviLabel({ kind: 'none' }), '—');
  assert.equal(suiviProgress({ kind: 'ratio', done: 1, total: 4 }), 0.25);
  assert.equal(suiviProgress({ kind: 'open', open: 2 }), null, 'no bar when only the open count is known');
  assert.equal(suiviProgress({ kind: 'none' }), null);
});

test('the Activité column writes short durations', () => {
  assert.equal(shortRelativeTime(now - 10_000, now), 'à l’instant');
  assert.equal(shortRelativeTime(now - minutes(1), now), '1 min');
  assert.equal(shortRelativeTime(now - minutes(59), now), '59 min');
  assert.equal(shortRelativeTime(now - minutes(60), now), '1 h');
  assert.equal(shortRelativeTime(now - minutes(60 * 23), now), '23 h');
  assert.equal(shortRelativeTime(now - minutes(60 * 24 * 3), now), '3 j');
  assert.equal(
    shortRelativeTime(now + minutes(5), now),
    'à l’instant',
    'a clock ahead of the server never gives a negative time',
  );
});

test('[SPEC-PL-7] the closed session of a sub-task is in no list and no purge; a live one is a session like another', () => {
  const closed = session('closed', { subtaskId: 's1', status: 'exited', updatedAt: now - minutes(900) });
  const working = session('working', { subtaskId: 's2', status: 'running' });
  const finished = session('finished', { status: 'exited', updatedAt: now - minutes(900) });
  assert.equal(isClosedSubtaskSession(closed), true);
  assert.equal(isClosedSubtaskSession(working), false);
  assert.equal(isClosedSubtaskSession(finished), false);
  const all = [closed, working, finished];
  const shown = (sections) =>
    Object.values({ ...sections, epics: [] })
      .flat()
      .map((entry) => entry.id)
      .sort();
  assert.deepEqual(shown(sessionSections(all, [], now)), ['finished', 'working']);
  for (const filter of ['all', 'active', 'dormant'])
    assert.ok(!filterSessions(all, filter, now).some((entry) => entry.id === 'closed'), filter);
  assert.deepEqual(
    purgeable(all, now).map((entry) => entry.id),
    ['finished'],
  );
});
