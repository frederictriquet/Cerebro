import assert from 'node:assert/strict';
import { test } from 'node:test';

const { cardGestures, dropOrder, headFacts, isMovable, stepOrders, waitsText } =
  await import('../web/src/pipeline/pipeline-model.ts');

// [SPEC-PL-10] The words and the gestures of the Pipeline screen, from the view the server computed.
const card = (over = {}) => ({
  key: 'k',
  column: 'queue',
  taskId: 't1',
  projectId: 'p1',
  label: 'c2d8',
  title: 'Une tâche',
  subtask: null,
  waits: 'place',
  detail: '',
  rank: 1,
  sessionId: null,
  runId: null,
  questionId: null,
  optional: false,
  byHand: false,
  at: 0,
  ...over,
});
const queueOf = (...ids) => ids.map((id, index) => card({ key: id, taskId: id, rank: index + 1 }));
const view = (over = {}) => ({
  generatedAt: 0,
  launch: { state: 'on', error: null },
  places: { machine: { used: 1, max: 4 }, projects: [{ projectId: 'p1', name: 'Alpha', used: 1, max: 2 }] },
  waitingForYou: 0,
  blockedSubtasks: 0,
  nextPlace: null,
  columns: { analysis: [], answer: [], task: [], queue: [], running: [], validate: [], done: [] },
  decisions: [],
  ...over,
});

test('each wait is said in a sentence of its own', () => {
  assert.equal(waitsText('you'), 'Attend ta réponse');
  assert.equal(waitsText('place'), 'Attend une place');
  assert.equal(waitsText('task'), 'Attend une autre tâche');
  assert.equal(waitsText('suspended'), 'Attend la reprise du lancement');
  assert.equal(waitsText('none'), 'Prête');
  const words = new Set(
    ['analysis', 'task', 'place', 'quota', 'window', 'suspended', 'session', 'you', 'none'].map(waitsText),
  );
  assert.equal(words.size, 9, 'two waits never read the same');
});

test('the header says the state of the launch, the places, who is waited for and the next place', () => {
  const plain = headFacts(view());
  assert.deepEqual(
    plain.map((fact) => fact.text),
    ['Lancement automatique actif', 'Places : 1 sur 4', 'Alpha 1/2', 'Rien n’attend ta réponse'],
  );
  assert.ok(plain.every((fact) => fact.tone === 'plain'));
  const busy = headFacts(
    view({
      launch: { state: 'suspended', error: null },
      waitingForYou: 3,
      blockedSubtasks: 1,
      nextPlace: 'dans environ 12 min',
    }),
  );
  assert.deepEqual(
    busy.map((fact) => [fact.key, fact.text, fact.tone]),
    [
      ['launch', 'Lancement automatique suspendu', 'warn'],
      ['places', 'Places : 1 sur 4', 'plain'],
      ['place-p1', 'Alpha 1/2', 'plain'],
      ['waiting', '3 tâches attendent ta réponse', 'warn'],
      ['blocked', '1 sous-tâche bloquée', 'warn'],
      ['next', 'Prochaine place : dans environ 12 min', 'plain'],
    ],
  );
  assert.equal(
    headFacts(view({ waitingForYou: 1 })).find((fact) => fact.key === 'waiting').text,
    '1 tâche attend ta réponse',
  );
  assert.equal(
    headFacts(view({ blockedSubtasks: 2 })).find((fact) => fact.key === 'blocked').text,
    '2 sous-tâches bloquées',
  );
});

test('unreadable settings stop the launch, and the header says so with the reason', () => {
  const [launch] = headFacts(view({ launch: { state: 'error', error: 'JSON invalide' } }));
  assert.equal(launch.tone, 'warn');
  assert.match(launch.text, /^Lancement arrêté/);
  assert.match(launch.text, /JSON invalide/);
  assert.doesNotMatch(headFacts(view({ launch: { state: 'error', error: null } }))[0].text, /\(/);
});

test('only a card of the queue with a place can be moved: the answer waiting to be typed (rank 0) stays', () => {
  assert.equal(isMovable(card()), true);
  assert.equal(isMovable(card({ rank: 0 })), false);
  assert.equal(isMovable(card({ rank: null })), false);
  assert.equal(isMovable(card({ column: 'answer' })), false);
  assert.equal(isMovable(card({ taskId: null })), false);
});

test('a drop sends the task in front of the target, to the end with null, and nothing when it changes nothing', () => {
  const queue = queueOf('a', 'b', 'c', 'd');
  assert.deepEqual(dropOrder(queue, 'd', 'b'), { before: 'b' });
  assert.deepEqual(dropOrder(queue, 'a', null), { before: null });
  assert.deepEqual(dropOrder(queue, 'b', 'a'), { before: 'a' });
  assert.equal(dropOrder(queue, 'b', 'b'), null, 'on itself');
  assert.equal(dropOrder(queue, 'b', 'c'), null, 'in front of the card that already follows it');
  assert.equal(dropOrder(queue, 'd', null), null, 'the last one dropped at the end');
  assert.equal(dropOrder(queue, 'x', 'a'), null, 'a task that is not in the queue');
  assert.equal(dropOrder(queue, 'a', 'x'), null, 'a target that is not in the queue');
  const withAnswer = [card({ key: 'typed', taskId: 'typed', rank: 0 }), ...queueOf('a', 'b')];
  assert.equal(dropOrder(withAnswer, 'a', 'typed'), null, 'nothing goes in front of the answer waiting to be typed');
  assert.equal(dropOrder(withAnswer, 'typed', 'a'), null, 'and it does not move');
});

test('« Monter » and « Descendre » name the neighbour to pass, none at the ends', () => {
  const queue = queueOf('a', 'b', 'c');
  assert.deepEqual(stepOrders(queue, 'a'), { up: null, down: { before: 'c' } });
  assert.deepEqual(stepOrders(queue, 'b'), { up: { before: 'a' }, down: { before: null } });
  assert.deepEqual(stepOrders(queue, 'c'), { up: { before: 'b' }, down: null });
  assert.deepEqual(stepOrders(queue, 'x'), { up: null, down: null });
  assert.deepEqual(stepOrders(queueOf('only'), 'only'), { up: null, down: null });
});

test('a card offers what the owner can do with it where it stands', () => {
  const names = (c) => cardGestures(c).map((gesture) => gesture.action);
  assert.deepEqual(names(card({ column: 'analysis', waits: 'analysis', rank: null })), ['analyze', 'open']);
  assert.equal(
    cardGestures(card({ column: 'analysis', waits: 'you', rank: null }))[0].label,
    'Ré-analyser',
    'a failed analysis is read again',
  );
  const failed = card({
    column: 'answer',
    waits: 'you',
    rank: null,
    runId: 'r1',
    sessionId: 's1',
    subtask: { id: 'st1', position: 1, total: 2, title: 'Étape' },
  });
  assert.deepEqual(names(failed), ['retry', 'done', 'cancel', 'session', 'open']);
  assert.equal(cardGestures(failed)[0].primary, true);
  const asked = card({ column: 'answer', waits: 'you', rank: null, runId: 'r1', questionId: 'q1' });
  assert.deepEqual(names(asked), ['open'], 'a question is answered in « À trancher », not retried');
  assert.deepEqual(names(card({ column: 'validate', waits: 'you', rank: null, runId: 'r1' })), ['validate', 'open']);
  const optional = card({
    column: 'validate',
    waits: 'you',
    rank: null,
    runId: 'r1',
    optional: true,
    subtask: { id: 'st1', position: 1, total: 1, title: 'Étape' },
  });
  assert.deepEqual(names(optional), ['dismiss', 'open'], 'an optional review is filed, not validated');
  assert.deepEqual(names(card()), ['open']);
  assert.deepEqual(names(card({ taskId: null, byHand: true, column: 'running', sessionId: 's9' })), ['session']);
});
