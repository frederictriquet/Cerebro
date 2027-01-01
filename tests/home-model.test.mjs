import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  agendaPlan,
  behindRows,
  byActivity,
  eventPhase,
  startPhase,
  failingPipelines,
  homeIndicators,
  scopedWatches,
} from '../web/src/home/model.ts';

// [SPEC-UI-4] What the indicator strip counts and what the panels of the home list.

// Sunday 20 December 2026, 10:00, local time (the model reads the days of the machine's clock).
const now = new Date(2026, 11, 20, 10, 0, 0).getTime();
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute, 0).getTime();
const minutes = (count) => count * 60_000;
const hours = (count) => count * 3_600_000;

function session(id, patch = {}) {
  return {
    id,
    projectId: 'p',
    status: 'idle',
    attention: false,
    attentionReason: null,
    attentionDetail: null,
    pendingFindings: 0,
    epic: null,
    subtaskId: null,
    updatedAt: now,
    ...patch,
  };
}

test('the strip counts the lines of the lists it leads to, and leaves the dormant sessions out', () => {
  const sessions = [
    session('run1', { status: 'running' }),
    session('run2', { status: 'starting' }),
    session('ask', { status: 'waiting' }),
    session('turn', { status: 'idle', attention: true }),
    session('findings', { status: 'exited', pendingFindings: 2 }),
    session('idle1'),
    session('idle2', { status: 'exited' }),
    session('old', { status: 'idle', updatedAt: now - 3 * 3_600_000 }),
    // [SPEC-PL-7] The closed session of a sub-task is in no list.
    session('closed', { status: 'exited', subtaskId: 'st1' }),
    // Working but with an unread alert: the bell counts it, so it is not « en cours ».
    session('busy', { status: 'running', attention: true }),
  ];
  assert.deepEqual(homeIndicators(sessions, now), { running: 2, attention: 4, blocked: 1, inactive: 2 });
  // The held integrations and what the tasks ask are blocked too.
  assert.deepEqual(homeIndicators(sessions, now, 3), { running: 2, attention: 7, blocked: 4, inactive: 2 });
  assert.deepEqual(homeIndicators([], now), { running: 0, attention: 0, blocked: 0, inactive: 0 });
});

test('the sessions of the panel come by activity, the most recent first', () => {
  const sessions = [
    session('b', { updatedAt: now - minutes(5) }),
    session('c', { updatedAt: now }),
    session('a', { updatedAt: now - minutes(5) }),
  ];
  assert.deepEqual(
    byActivity(sessions).map((item) => item.id),
    ['c', 'a', 'b'],
  );
  assert.deepEqual(
    sessions.map((item) => item.id),
    ['b', 'c', 'a'],
    'the list given is not reordered',
  );
});

const event = (title, start, end) => ({ title, start, end });

test('the agenda gives today, then the following days, without what has ended', () => {
  const plan = agendaPlan(
    [
      event('Demain tôt', at(21, 8), at(21, 9)),
      event('Revue du soir', at(20, 17), at(20, 18)),
      event('Terminé', at(20, 8), at(20, 9, 30)),
      event('Point en cours', at(20, 9, 30), at(20, 10, 30)),
      event('Veille tardive', at(19, 23), at(20, 10, 15)),
      event('Mardi', at(22, 9), at(22, 10)),
      event('Mardi, passé 48 h', at(22, 10), at(22, 11)),
      event('Dans une semaine', at(27, 9), at(27, 10)),
    ],
    now,
  );
  assert.deepEqual(
    plan.today.map((item) => item.title),
    ['Veille tardive', 'Point en cours', 'Revue du soir'],
    'a meeting in progress is today’s, even when it started the day before',
  );
  assert.deepEqual(
    plan.following.map((day) => [day.label, day.events.map((item) => item.title)]),
    [
      ['Demain', ['Demain tôt']],
      [
        new Date(2026, 11, 22).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }),
        ['Mardi'],
      ],
    ],
  );
  assert.match(plan.following[1].label, /^mardi 22 décembre$/);
  // [SPEC-AG-1] The machine reads the next two weeks; the plan keeps the 48 hours it showed before.
  assert.equal(
    plan.following.flatMap((day) => day.events).some((item) => item.title !== 'Demain tôt' && item.title !== 'Mardi'),
    false,
    'what starts 48 hours or more from now waits for the rebuilt screen',
  );
  assert.deepEqual(agendaPlan([], now), { today: [], following: [] });
});

test('a day with meetings only tomorrow leaves today empty and keeps tomorrow', () => {
  const plan = agendaPlan([event('Demain', at(21, 14), at(21, 15))], now);
  assert.deepEqual(plan.today, []);
  assert.equal(plan.following.length, 1);
  assert.equal(plan.following[0].label, 'Demain');
});

test('a meeting says that it is in progress, or counts down within the hour', () => {
  assert.deepEqual(eventPhase(event('a', now - minutes(10), now + minutes(20)), now), {
    label: 'en cours',
    tone: 'current',
  });
  assert.deepEqual(eventPhase(event('b', now, now + minutes(30)), now), { label: 'en cours', tone: 'current' });
  assert.deepEqual(eventPhase(event('c', now + minutes(12), now + minutes(40)), now), {
    label: 'dans 12 min',
    tone: 'soon',
  });
  assert.deepEqual(eventPhase(event('d', now + minutes(30) - 20_000, now + minutes(60)), now), {
    label: 'dans 30 min',
    tone: 'soon',
  });
  assert.equal(eventPhase(event('e', now + 2 * 3_600_000, now + 3 * 3_600_000), now), null);
});

test('a start in progress says so, counts down within the hour, and says nothing before', () => {
  assert.deepEqual(startPhase(now - 1, now), { label: 'en cours', tone: 'current' });
  assert.deepEqual(startPhase(now, now), { label: 'en cours', tone: 'current' });
  assert.deepEqual(startPhase(now + minutes(12), now), { label: 'dans 12 min', tone: 'soon' });
  // The hour itself still counts down; one millisecond more is too far.
  assert.equal(startPhase(now + minutes(60), now)?.tone, 'soon');
  assert.equal(startPhase(now + minutes(60) + 1, now), null);
  // A meeting is read through its start.
  const meeting = event('f', now + minutes(12), now + minutes(40));
  assert.deepEqual(eventPhase(meeting, now), startPhase(meeting.start, now));
});

const projects = [
  { id: 'a', name: 'Atelier', color: '#e5484d', paused: false },
  { id: 'b', name: 'Boutique', color: null, paused: true },
  { id: 'c', name: 'Cave', color: null, paused: false },
  { id: 'd', name: 'Dépôt', color: null, paused: false },
];

test('the Git panel lists the projects of the scope that have commits to pull, paused ones aside', () => {
  const behind = { a: 2, b: 5, c: 0 };
  assert.deepEqual(
    behindRows(projects, behind, null).map((row) => [row.project.id, row.behind]),
    [['a', 2]],
  );
  assert.deepEqual(behindRows(projects, behind, 'c'), []);
  assert.deepEqual(behindRows(projects, behind, 'b'), []);
  assert.deepEqual(
    behindRows(projects, { ...behind, d: 1 }, 'd').map((row) => row.project.id),
    ['d'],
  );
  assert.deepEqual(behindRows(projects, {}, null), []);
});

test('the watched pipelines of a project are those its sessions follow', () => {
  const watches = [
    { id: 'w1', sessionId: 's1' },
    { id: 'w2', sessionId: 's2' },
    { id: 'w3', sessionId: 'gone' },
  ];
  const sessions = [session('s1', { projectId: 'a' }), session('s2', { projectId: 'c' })];
  assert.deepEqual(
    scopedWatches(watches, sessions, null).map((watch) => watch.id),
    ['w1', 'w2', 'w3'],
  );
  assert.deepEqual(
    scopedWatches(watches, sessions, 'a').map((watch) => watch.id),
    ['w1'],
  );
  assert.deepEqual(scopedWatches(watches, sessions, 'd'), []);
});

test('the failing pipelines of a scope are its targets whose latest watch failed less than 48 hours ago', () => {
  const ended = (number, sessionId, patch = {}) => ({
    id: `f${number}`,
    sessionId,
    url: `https://example.test/pipelines/${number}`,
    link: null,
    provider: 'gitlab',
    project: 'atelier/fournil',
    kind: 'pipeline',
    number,
    state: 'échec',
    outcome: 'failure',
    createdAt: now - hours(5),
    endedAt: now - hours(4),
    durationMs: minutes(9),
    failedJobs: [],
    delivery: { status: 'done', at: now - hours(4) },
    ...patch,
  });
  const list = {
    watches: [],
    finished: [
      ended(1, 's1'),
      ended(2, 's2', { createdAt: now - hours(3), endedAt: now - hours(2) }),
      ended(3, 's1', { outcome: 'success' }),
      // The server keeps a finished watch 48 hours: an older one is not read as a failure.
      ended(4, 's1', { createdAt: now - hours(51), endedAt: now - hours(49) }),
    ],
  };
  const sessions = [session('s1', { projectId: 'a' }), session('s2', { projectId: 'c' })];
  const numbers = (scope, from = list) => failingPipelines(from, sessions, scope, now).map((target) => target.number);
  // The latest first, as the Git space lists them.
  assert.deepEqual(numbers(null), [2, 1]);
  assert.deepEqual(numbers('a'), [1]);
  assert.deepEqual(numbers('c'), [2]);
  assert.deepEqual(numbers('d'), []);
  assert.deepEqual(numbers(null, null), []);
  assert.deepEqual(numbers(null, { watches: [] }), []);
  // A more recent watch of the same target, even a running one, ends the failure.
  const again = {
    id: 'w1',
    sessionId: 's1',
    url: 'https://example.test/pipelines/1',
    link: null,
    provider: 'gitlab',
    project: 'atelier/fournil',
    kind: 'pipeline',
    number: 1,
    state: null,
    failures: 0,
    lastError: null,
    createdAt: now - minutes(10),
    expiresAt: now + hours(1),
  };
  assert.deepEqual(numbers(null, { ...list, watches: [again] }), [2]);
  assert.deepEqual(numbers('a', { ...list, watches: [again] }), []);
  // Another target of the same project does not hide it.
  assert.deepEqual(numbers('a', { ...list, watches: [{ ...again, number: 9 }] }), [1]);
});
