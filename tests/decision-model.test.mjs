import assert from 'node:assert/strict';
import { test } from 'node:test';

const { blockedLabels, historyLines, latestResult, launchLabel, splitView, waitsFor } =
  await import('../web/src/backlog/decision-model.ts');

// [SPEC-PL-10] The words of the decision inspector.
const subtask = (id, position, over = {}) => ({
  id,
  taskId: 'c2d8aaaa',
  position,
  title: `Sous-tâche ${position}`,
  status: 'todo',
  prerequisites: [],
  ...over,
});
const question = (id, over = {}) => ({
  id,
  taskId: 'c2d8aaaa',
  kind: 'question',
  text: 'Quel prestataire de paiement utiliser ?',
  status: 'open',
  ...over,
});
const analysis = (over = {}) => ({
  id: 'a',
  taskId: 'c2d8aaaa',
  trigger: 'created',
  status: 'done',
  verdict: 'autonomous',
  confidence: 0.94,
  result: { reasons: [], files: [] },
  correction: null,
  error: null,
  createdAt: 100,
  startedAt: 100,
  finishedAt: 110,
  ...over,
});

test('the button that starts a task says « Lancer », with or without the review at the end', () => {
  assert.equal(launchLabel(false), 'Lancer');
  assert.equal(launchLabel(true), 'Lancer, relecture à la fin');
});

test('a sub-task says what it waits for: the sub-tasks not finished, the questions still open', () => {
  const first = subtask('s1', 1);
  const second = subtask('s2', 2, {
    prerequisites: [
      { kind: 'subtask', ref: 's1' },
      { kind: 'question', ref: 'q1' },
      { kind: 'question', ref: 'q2' },
      { kind: 'question', ref: 'q3' },
      { kind: 'question', ref: 'q4' },
    ],
  });
  const questions = [
    question('q1'),
    question('q2', { kind: 'confirm' }),
    question('q3', { kind: 'action', text: 'Ajouter la clé de test' }),
    question('q4', { status: 'answered' }),
  ];
  assert.deepEqual(waitsFor(second, [first, second], questions), [
    'après c2d8·1',
    'la réponse à « Quel prestataire de paiement utiliser ? »',
    'votre validation',
    'l’action « Ajouter la clé de test »',
  ]);
  assert.deepEqual(waitsFor(second, [{ ...first, status: 'done' }, second], []), [], 'a finished sub-task is no wait');
  assert.deepEqual(waitsFor(first, [first, second], questions), []);
});

test('a question lists the sub-tasks it holds, by name', () => {
  const held = subtask('s2', 2, { prerequisites: [{ kind: 'question', ref: 'q1' }] });
  const done = subtask('s3', 3, { status: 'done', prerequisites: [{ kind: 'question', ref: 'q1' }] });
  assert.deepEqual(blockedLabels(question('q1'), [subtask('s1', 1), held, done]), ['c2d8·2']);
  assert.deepEqual(blockedLabels(question('q9'), [subtask('s1', 1), held]), []);
});

test('the history mixes analyses and events, the latest first, and names what failed', () => {
  const lines = historyLines(
    [
      analysis(),
      analysis({
        id: 'b',
        trigger: 'manual',
        status: 'failed',
        verdict: null,
        error: 'Délai dépassé',
        finishedAt: 300,
      }),
      analysis({
        id: 'c',
        trigger: 'correction',
        verdict: 'human',
        correction: { note: 'Je relis d’abord', dependsOn: [] },
        createdAt: 400,
      }),
      analysis({ id: 'd', trigger: 'dependency-done', status: 'running', startedAt: 500, finishedAt: null }),
      analysis({ id: 'e', trigger: 'description-changed', status: 'obsolete', finishedAt: 50 }),
    ],
    [{ id: 'e1', taskId: 'c2d8aaaa', at: 200, kind: 'note', text: 'Réponse à « Quel prestataire » : A.' }],
  );
  assert.deepEqual(
    lines.map((line) => [line.at, line.text]),
    [
      [500, 'Analyse en cours (une dépendance s’est terminée)'],
      [400, 'Verdict corrigé : Humain. Je relis d’abord'],
      [300, 'Analyse échouée (à votre demande)'],
      [200, 'Réponse à « Quel prestataire » : A.'],
      [110, 'Analyse (à la création) : Autonome · 0,94'],
      [50, 'Analyse périmée (la description a changé) : le texte avait changé'],
    ],
  );
  assert.equal(lines.find((line) => line.at === 300).detail, 'Délai dépassé');
});

test('an event that the server left without text says what it is, and one that has nothing to say is dropped', () => {
  const event = (kind, text, at) => ({ id: kind, taskId: 'c2d8aaaa', at, kind, text });
  assert.deepEqual(
    historyLines([], [event('created', '', 10), event('note', '', 20), event('validated', 'Tâche validée.', 30)]).map(
      (line) => line.text,
    ),
    ['Tâche validée.', 'Tâche créée.'],
  );
});

test('the analysis the inspector explains is the latest finished one that has a result', () => {
  const old = analysis({ id: 'old', result: { reasons: ['a'], files: [] } });
  const newer = analysis({ id: 'new', result: { reasons: ['b'], files: ['x.js'] } });
  const correction = analysis({ id: 'c', trigger: 'correction', result: null });
  const failed = analysis({ id: 'f', status: 'failed', result: null });
  assert.equal(latestResult([old, newer, correction, failed]).id, 'new');
  assert.equal(latestResult([correction, failed]), null);
});

test('« Découpage »: each sub-task with what it waits for, the chains, and what starts without the owner', () => {
  const subtasks = [
    subtask('s1', 1, { title: 'Clé de regroupement' }),
    subtask('s2', 2, { prerequisites: [{ kind: 'question', ref: 'q1' }] }),
    subtask('s3', 3, { prerequisites: [{ kind: 'subtask', ref: 's1' }] }),
    subtask('s4', 4, {
      prerequisites: [
        { kind: 'subtask', ref: 's1' },
        { kind: 'subtask', ref: 's2' },
      ],
    }),
  ];
  const split = splitView(subtasks, [question('q1')]);
  assert.deepEqual(
    split.rows.map((row) => [row.short, row.needs, row.status, row.statusTone]),
    [
      ['·1', [{ text: 'aucun', tone: 'ok' }], 'À faire', ''],
      ['·2', [{ text: 'ta réponse', tone: 'warn' }], 'Bloquée · question posée', 'w'],
      ['·3', [{ text: '·1', tone: 'info' }], 'Bloquée · attend ·1', ''],
      [
        '·4',
        [
          { text: '·1', tone: 'info' },
          { text: '·2', tone: 'warn' },
        ],
        'Bloquée · attend ·1 et ·2',
        '',
      ],
    ],
  );
  assert.equal(split.rows[0].title, 'Clé de regroupement');
  assert.deepEqual(split.chain, [
    { after: ['·1'], short: '·3', owner: false },
    { after: ['·1', '·2'], short: '·4', owner: true },
  ]);
  assert.equal(split.withoutYou, '2 sous-tâches sur 4, ·1 puis ·3 ; ta réponse libère ·2, puis ·4');
  assert.equal(split.plan, '·1 puis ·3 partent sans toi. Ta réponse libère ·2, puis ·4.');
});

test('« Découpage »: a question that was answered, a finished sub-task and a cancelled one no longer wait for anyone', () => {
  const subtasks = [
    subtask('s1', 1, { status: 'done' }),
    subtask('s2', 2, { status: 'cancelled' }),
    subtask('s3', 3, {
      prerequisites: [
        { kind: 'subtask', ref: 's1' },
        { kind: 'subtask', ref: 's2' },
        { kind: 'question', ref: 'q1' },
      ],
    }),
  ];
  const split = splitView(subtasks, [question('q1', { status: 'answered' })]);
  assert.deepEqual(
    split.rows.map((row) => [row.status, row.needs[0].text]),
    [
      ['Terminée', 'aucun'],
      ['Annulée', 'aucun'],
      ['À faire', 'aucun'],
    ],
  );
  assert.deepEqual(split.chain, []);
  assert.equal(split.withoutYou, '1 sous-tâche sur 1, ·3');
  assert.equal(split.plan, '·3 part sans toi.');
});

test('« Découpage »: nothing starts when every sub-task waits for the owner, and nothing is left when all are done', () => {
  const waiting = splitView(
    [
      subtask('s1', 1, { prerequisites: [{ kind: 'question', ref: 'q1' }] }),
      subtask('s2', 2, { prerequisites: [{ kind: 'subtask', ref: 's1' }] }),
    ],
    [question('q1', { kind: 'action' })],
  );
  assert.equal(waiting.rows[0].needs[0].text, 'ton action');
  assert.equal(waiting.withoutYou, 'rien ne part sans ta réponse');
  assert.equal(waiting.plan, 'Aucune sous-tâche ne part sans toi. Ta réponse libère ·1, puis ·2.');
  const finished = splitView([subtask('s1', 1, { status: 'done' })], []);
  assert.equal(finished.withoutYou, 'rien à faire');
  assert.equal(finished.plan, 'Toutes les sous-tâches sont terminées ou annulées.');
  const confirm = splitView(
    [subtask('s1', 1, { prerequisites: [{ kind: 'question', ref: 'q1' }] })],
    [question('q1', { kind: 'confirm' })],
  );
  assert.equal(confirm.rows[0].needs[0].text, 'ta validation');
});
