import assert from 'node:assert/strict';
import { test } from 'node:test';

const {
  BOARD_COLUMNS,
  cardGestures,
  cardAsks,
  cardWhy,
  COLUMN_RULES,
  dropOrder,
  elapsed,
  headFacts,
  heldEntry,
  historyTime,
  isMovable,
  ordinal,
  stepOrders,
  waitsText,
} = await import('../web/src/pipeline/pipeline-model.ts');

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
      columns: { ...view().columns, answer: [card({ key: 'a' }), card({ key: 'b' }), card({ key: 'c' })] },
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
      ['waiting', '3 attendent ta réponse', 'warn'],
      ['blocked', '1 sous-tâche bloquée', 'warn'],
      ['next', 'Prochaine place : dans environ 12 min', 'plain'],
    ],
  );
  assert.equal(
    headFacts(view({ columns: { ...view().columns, answer: [card()] } })).find((fact) => fact.key === 'waiting').text,
    '1 attend ta réponse',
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

test('[SPEC-PL-7] a card held by the update of its copy has the block of the copy, not the gestures of a stopped run', () => {
  const update = { state: 'blocked', kind: 'git', reason: 'la raison' };
  const held = card({
    column: 'answer',
    waits: 'you',
    detail: 'la raison',
    rank: null,
    runId: 'r1',
    subtask: { id: 'st2', position: 2, total: 3, title: 'Étape' },
    copyUpdate: update,
  });
  assert.deepEqual(
    cardGestures(held).map((gesture) => gesture.label),
    ['Annuler l’exécution', 'Ouvrir'],
    '« Relancer » and « Marquer terminée » are refused by the server',
  );
  const resolving = card({
    column: 'running',
    waits: 'session',
    detail: 'Conflits en cours de résolution',
    rank: null,
    runId: 'r1',
    sessionId: 's2',
    copyUpdate: { state: 'resolving', reason: 'Conflits en cours de résolution', sessionId: 's2' },
  });
  assert.deepEqual(
    cardGestures(resolving).map((gesture) => gesture.action),
    ['session', 'open'],
  );
  assert.equal(cardWhy(resolving, 0).text, 'Conflits en cours de résolution');
  const entry = { run: { id: 'r1' } };
  const { copyUpdate, ...stopped } = held;
  assert.ok(copyUpdate);
  assert.equal(heldEntry(held, [entry]), entry);
  assert.equal(heldEntry(resolving, [entry]), entry);
  assert.equal(heldEntry(held, []), undefined, 'the list is not read yet: the card says its reason');
  assert.equal(heldEntry(stopped, [entry]), undefined);
  const review = card({ column: 'validate', runId: 'r1' });
  assert.equal(heldEntry(review, [entry]), entry);
  assert.equal(heldEntry({ ...review, optional: true }, [entry]), undefined);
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
        validate: [card({ column: 'validate' }), card({ column: 'validate', optional: true })],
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
      ['validate', 'À valider', 1],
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

test('the board has six columns, each with its rule; the finished cards have no column of their own', () => {
  assert.deepEqual([...BOARD_COLUMNS], ['analysis', 'answer', 'task', 'queue', 'running', 'validate']);
  assert.deepEqual(Object.keys(COLUMN_RULES), [...BOARD_COLUMNS]);
});

test('a rank is said « 1re », « 2e »', () => {
  assert.deepEqual([1, 2, 3, 11].map(ordinal), ['1re', '2e', '3e', '11e']);
});

test('how long a session has worked: seconds, minutes, then hours with the minutes on two digits', () => {
  assert.deepEqual(
    [-5_000, 0, 20_000, 59_400, 60_000, 4 * 60_000 + 20_000, 59 * 60_000, 3_600_000, 3_900_000, 26 * 3_600_000].map(
      elapsed,
    ),
    ['0 s', '0 s', '20 s', '59 s', '1 min', '4 min', '59 min', '1 h 00', '1 h 05', '26 h 00'],
  );
});

test('a moment of the history is the hour today, « hier » yesterday, the short day name before', () => {
  const now = new Date(2027, 0, 6, 15, 30).getTime();
  assert.equal(historyTime(new Date(2027, 0, 6, 9, 5).getTime(), now), '09:05');
  assert.equal(historyTime(new Date(2027, 0, 6, 0, 0).getTime(), now), '00:00');
  assert.equal(historyTime(new Date(2027, 0, 5, 23, 59).getTime(), now), 'hier');
  assert.equal(historyTime(new Date(2027, 0, 4, 12, 0).getTime(), now), 'lun.');
  assert.equal(
    historyTime(new Date(2027, 0, 6, 18, 0).getTime(), now),
    '18:00',
    'a moment after « now » is still today',
  );
});

test('what a card says under its title: the wait, with its tone, the rank in the queue', () => {
  const now = 10 * 60_000;
  const why = (over) => cardWhy(card(over), now);
  assert.deepEqual(why({ column: 'task', waits: 'task', detail: 'attend a1b2·1' }), {
    text: 'attend a1b2·1',
    tone: 'i',
  });
  assert.deepEqual(why({ column: 'task', waits: 'you' }), { text: 'Attend ta réponse', tone: 'w' });
  assert.deepEqual(why({ waits: 'place', rank: 2, detail: 'place Cerebro 2/2' }), {
    text: '2e · place Cerebro 2/2',
    tone: 'r',
  });
  assert.deepEqual(why({ waits: 'place', rank: 1, detail: '' }), { text: '1re · Attend une place', tone: 'r' });
  assert.deepEqual(why({ waits: 'session', rank: 0, detail: 'Réponse à taper dans la session' }), {
    text: 'Réponse à taper dans la session',
    tone: '',
  });
  assert.deepEqual(why({ waits: 'window', rank: null, detail: '23/12 à 18:30' }), { text: '23/12 à 18:30', tone: 'r' });
  assert.deepEqual(
    why({ column: 'analysis', waits: 'analysis', detail: 'Analyse en cours', at: 10 * 60_000 - 20_000 }),
    {
      text: 'Analyse en cours · 20 s',
      tone: 'r',
    },
  );
  assert.deepEqual(why({ column: 'analysis', waits: 'you', detail: 'Analyse en échec : La réponse' }), {
    text: 'Analyse en échec : La réponse',
    tone: 'w',
  });
  assert.deepEqual(why({ column: 'validate', waits: 'you', optional: true, detail: 'relecture facultative' }), {
    text: 'relecture facultative',
    tone: 'r',
  });
});

test('[SPEC-PL-10] a card of « Attend ta réponse » lists what its task asks now: whether to start comes last', () => {
  const ask = (id, kind, over = {}) => ({ question: { id, kind, taskId: 't1' }, ...over });
  const decisions = [
    ask('go', 'confirm'),
    ask('q', 'question'),
    ask('live', 'session'),
    ask('soon', 'action', { after: [{ label: 'a1b2·1', title: 'Préparer' }] }),
    { question: { id: 'other', kind: 'question', taskId: 't2' } },
  ];
  const ids = (questionId) => cardAsks(card({ column: 'answer', questionId }), decisions).map((e) => e.question.id);
  assert.deepEqual(ids('go'), ['q', 'go'], 'neither the one of the session nor the one that cannot be done yet');
  assert.deepEqual(ids('live'), ['live'], 'a question of a session has a card of its own');
  assert.deepEqual(ids(null), [], 'work that stopped asks no question');
  assert.deepEqual(ids('gone'), []);
});
