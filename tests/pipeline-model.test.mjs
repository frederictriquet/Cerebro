import assert from 'node:assert/strict';
import { test } from 'node:test';

const { cardGestures, cardStatus, dropOrder, headFacts, isMovable, stepOrders, waitsText } =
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

const { columnCounts, nextDepartures, remoteRows, DEPARTURES_SHOWN } =
  await import('../web/src/pipeline/pipeline-model.ts');

test('the home counts the cards of each column, in the order of the screen', () => {
  const counts = columnCounts(
    view({
      columns: {
        analysis: [card({ column: 'analysis' })],
        answer: [],
        task: [card(), card()],
        queue: queueOf('a', 'b', 'c'),
        running: [card({ column: 'running' })],
        validate: [],
        done: [card({ column: 'done' }), card({ column: 'done' })],
      },
    }),
  );
  assert.deepEqual(
    counts.map((entry) => [entry.column, entry.label, entry.count]),
    [
      ['analysis', 'Analyse', 1],
      ['answer', 'Attend ta réponse', 0],
      ['task', 'Attend une tâche', 2],
      ['queue', 'En file', 3],
      ['running', 'En cours', 1],
      ['validate', 'À valider', 0],
      ['done', 'Terminées 48 h', 2],
    ],
  );
});

test('the next departures are the first cards of the queue, in the order the server gave, and the rest is counted', () => {
  const queue = queueOf('a', 'b', 'c', 'd', 'e', 'f', 'g');
  const all = nextDepartures(view({ columns: { ...view().columns, queue } }));
  assert.equal(DEPARTURES_SHOWN, 5);
  assert.deepEqual(
    all.cards.map((entry) => entry.taskId),
    ['a', 'b', 'c', 'd', 'e'],
  );
  assert.equal(all.more, 2);
  const few = nextDepartures(view({ columns: { ...view().columns, queue: queueOf('a', 'b') } }));
  assert.deepEqual([few.cards.length, few.more], [2, 0]);
  const exact = nextDepartures(view({ columns: { ...view().columns, queue: queueOf('a', 'b', 'c') } }), 3);
  assert.deepEqual([exact.cards.length, exact.more], [3, 0]);
  assert.deepEqual(nextDepartures(view()), { cards: [], more: 0 });
});

test('another machine shows its sub-tasks at work, then those in its queue, without the sessions opened by hand', () => {
  const rows = remoteRows(
    view({
      columns: {
        ...view().columns,
        running: [
          card({ key: 'r1', column: 'running', label: 'a1b2·1', title: 'Au travail', waits: 'session', detail: '' }),
          card({ key: 'r2', column: 'running', label: '', title: 'Ouverte à la main', byHand: true }),
        ],
        queue: [
          card({
            key: 'q1',
            label: 'c3d4',
            title: 'En attente',
            waits: 'quota',
            detail: 'quota à 91 %',
            projectId: 'inconnu',
          }),
        ],
        answer: [card({ key: 'x', column: 'answer', title: 'Attend le propriétaire' })],
      },
    }),
  );
  assert.deepEqual(rows, [
    { key: 'r1', column: 'running', label: 'a1b2·1', title: 'Au travail', project: 'Alpha', wait: 'Attend la session' },
    {
      key: 'q1',
      column: 'queue',
      label: 'c3d4',
      title: 'En attente',
      project: '',
      wait: 'Attend le quota · quota à 91 %',
    },
  ]);
  assert.deepEqual(remoteRows(view()), []);
});

test('a finished card says when it ended, never « Prête »; the others say what they wait for', () => {
  const now = 10 * 3_600_000;
  assert.deepEqual(
    cardStatus(card({ column: 'done', waits: 'none', detail: 'Terminée', at: now - 3 * 3_600_000 }), now),
    {
      text: 'Terminée il y a 3 h',
      detail: '',
      tone: 'none',
    },
  );
  assert.equal(cardStatus(card({ column: 'done', waits: 'none', at: now - 10_000 }), now).text, "Terminée à l'instant");
  assert.deepEqual(cardStatus(card({ waits: 'place', detail: 'Plafond de sessions atteint (1/1)' }), now), {
    text: 'Attend une place',
    detail: 'Plafond de sessions atteint (1/1)',
    tone: 'place',
  });
  assert.equal(cardStatus(card({ column: 'queue', waits: 'none' }), now).text, 'Prête');
});
