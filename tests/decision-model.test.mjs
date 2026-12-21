import assert from 'node:assert/strict';
import { test } from 'node:test';

const { blockedLabels, historyLines, latestResult, optionWords, validateLabel, waitsFor } =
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

test('until the scheduler exists, « Lancer » reads « Valider », and the server keeps its own labels', () => {
  assert.deepEqual(optionWords('Lancer', 'x'), {
    label: 'Valider',
    detail: 'La tâche est validée : Cerebro pourra la lancer sans vous le demander.',
  });
  assert.equal(optionWords('Lancer, relecture à la fin', 'x').label, 'Valider, relecture à la fin');
  assert.deepEqual(optionWords('Je m’en charge', 'Détail'), { label: 'Je m’en charge', detail: 'Détail' });
  assert.deepEqual(optionWords('Prestataire A', 'Frais fixes'), { label: 'Prestataire A', detail: 'Frais fixes' });
  assert.equal(validateLabel(false, 0), 'Valider');
  assert.equal(validateLabel(true, 0), 'Valider, relecture à la fin');
  assert.equal(validateLabel(false, 2), 'Valider quand même');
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
