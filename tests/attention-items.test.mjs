import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ATTENTION_KIND_LABEL,
  attentionFilterCounts,
  attentionItems,
  attentionKind,
  attentionQuote,
  filterAttentionItems,
  isBlocking,
  matchesAttentionFilter,
  readTurn,
  stepToValidate,
} from '../web/src/attention-items.ts';
import { attentionCounts, needsAttention } from '../web/src/format.ts';

// [SPEC-UI-3] The items of the « À traiter » panel: why each counted session stops, in which order, under which filter.

const now = 1_800_000_000_000;
const minutes = (count) => count * 60_000;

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
    updatedAt: now,
    ...patch,
  };
}

const permission = { kind: 'permission', tool: 'Bash', summary: 'npm run build\nsecond line' };
const questions = {
  kind: 'questions',
  questions: [
    { question: 'Quelle exposition ?', header: 'Exposition', multiSelect: false, options: [] },
    { question: 'Quel arrosage ?', header: 'Arrosage', multiSelect: false, options: [] },
  ],
};
const run = (patch = {}) => ({
  id: 'run1',
  epicId: 'ep',
  status: 'waiting-validation',
  sessionId: 'step',
  currentTaskId: 't1',
  validationReason: null,
  waitingSince: null,
  ...patch,
});
const inEpic = { id: 'ep', title: 'Livraison' };

test('a session is named by its most urgent reason', () => {
  assert.equal(attentionKind(session('a', { status: 'waiting', attentionDetail: permission })), 'permission');
  assert.equal(attentionKind(session('b', { status: 'waiting', attentionDetail: questions })), 'question');
  assert.equal(
    attentionKind(session('c', { status: 'waiting' })),
    'question',
    'a prompt without detail waits for a key',
  );
  assert.equal(attentionKind(session('d', { attention: true })), 'turn');
  assert.equal(attentionKind(session('e', { pendingFindings: 2 })), 'findings');
  assert.equal(attentionKind(session('f', { attention: true, pendingFindings: 2 })), 'turn', 'the turn comes first');
  assert.equal(attentionKind(session('g')), null);
  assert.equal(
    attentionKind(
      session('h', { status: 'waiting', attention: true, attentionDetail: permission, epic: inEpic }),
      run({ sessionId: 'h' }),
    ),
    'permission',
    'what blocks the agent outranks the epic step',
  );
});

test('an epic step is the step this session finished and the epic waits to validate', () => {
  const finished = session('step', { attention: true, epic: inEpic });
  assert.equal(attentionKind(finished, run()), 'epic-step');
  assert.equal(attentionKind(finished), 'turn', 'without the run, the turn only');
  assert.equal(attentionKind(finished, null), 'turn');
  assert.equal(stepToValidate(finished, run())?.id, 'run1');
  for (const other of [
    run({ status: 'running' }),
    run({ sessionId: 'someone-else' }),
    run({ currentTaskId: null }),
    run({ epicId: 'other-epic' }),
  ]) {
    assert.equal(attentionKind(finished, other), 'turn', JSON.stringify(other));
    assert.equal(stepToValidate(finished, other), null);
  }
  assert.equal(stepToValidate(session('step', { attention: true }), run()), null, 'a session outside any epic');
});

test('blocking items come first, then the oldest to the newest, and the panel lists what the bell counts', () => {
  const sessions = [
    session('turn-old', { attention: true, updatedAt: now - minutes(60) }),
    session('findings', { pendingFindings: 3, updatedAt: now - minutes(30) }),
    session('perm', { status: 'waiting', attentionDetail: permission, updatedAt: now - minutes(10) }),
    session('ask', { status: 'waiting', attentionDetail: questions, updatedAt: now - minutes(5) }),
    session('step', { attention: true, epic: inEpic, updatedAt: now - minutes(1) }),
    session('turn-new', { attention: true, updatedAt: now - minutes(2) }),
    session('running', { status: 'running' }),
    session('read', { status: 'idle' }),
  ];
  const runs = new Map([['ep', run({ waitingSince: now - minutes(3) })]]);
  const items = attentionItems(sessions, runs);
  assert.deepEqual(
    items.map((item) => [item.session.id, item.kind]),
    [
      ['perm', 'permission'],
      ['ask', 'question'],
      ['step', 'epic-step'],
      ['turn-old', 'turn'],
      ['findings', 'findings'],
      ['turn-new', 'turn'],
    ],
  );
  assert.equal(items[2].since, now - minutes(3), 'an epic step waits since the run saw its session waiting');
  assert.equal(items[2].run.id, 'run1');
  assert.equal(items[0].run, null);
  // The single count: the panel, the bell and the rail count the same sessions.
  assert.equal(items.length, sessions.filter(needsAttention).length);
  assert.equal(items.length, attentionCounts(sessions).total);
  assert.equal(
    items.filter((item) => item.kind === 'permission' || item.kind === 'question').length,
    attentionCounts(sessions).waiting,
  );
});

test('without the runs of the epics, a finished step is a finished turn', () => {
  const sessions = [session('step', { attention: true, epic: inEpic })];
  assert.deepEqual(
    attentionItems(sessions).map((item) => item.kind),
    ['turn'],
  );
  assert.deepEqual(
    attentionItems(sessions, new Map([['ep', null]])).map((item) => item.kind),
    ['turn'],
  );
});

test('the filters keep permissions and questions, or what is to be read', () => {
  assert.equal(isBlocking('permission') && isBlocking('question') && isBlocking('epic-step'), true);
  assert.equal(isBlocking('turn') || isBlocking('findings'), false);
  const by = (filter) =>
    ['permission', 'question', 'epic-step', 'turn', 'findings'].filter((kind) => matchesAttentionFilter(kind, filter));
  assert.deepEqual(by('all'), ['permission', 'question', 'epic-step', 'turn', 'findings']);
  assert.deepEqual(by('questions'), ['permission', 'question']);
  assert.deepEqual(by('reviews'), ['epic-step', 'turn', 'findings']);

  const items = attentionItems(
    [
      session('perm', { status: 'waiting', attentionDetail: permission }),
      session('ask', { status: 'waiting', attentionDetail: questions }),
      session('step', { attention: true, epic: inEpic }),
      session('turn', { attention: true }),
      session('findings', { pendingFindings: 1 }),
    ],
    new Map([['ep', run()]]),
  );
  assert.deepEqual(attentionFilterCounts(items), { all: 5, questions: 2, reviews: 3 });
  assert.deepEqual(
    filterAttentionItems(items, 'reviews').map((item) => item.session.id),
    ['step', 'findings', 'turn'],
    'the blocking step first, then the others by age (and by identifier when they are as old)',
  );
  assert.deepEqual(Object.keys(ATTENTION_KIND_LABEL).sort(), [
    'epic-step',
    'findings',
    'permission',
    'question',
    'turn',
  ]);
});

test('each item quotes what it is about', () => {
  const quote = (patch, extra = {}) => {
    const s = session('s', patch);
    const kind = attentionKind(s, extra.run);
    return attentionQuote({ session: s, kind, run: extra.run ?? null, since: now });
  };
  assert.deepEqual(quote({ status: 'waiting', attentionDetail: permission }), {
    text: 'Bash · npm run build',
    tone: 'mono',
  });
  assert.deepEqual(
    quote({ status: 'waiting', attentionDetail: { kind: 'permission', tool: null, summary: null } }),
    null,
  );
  assert.deepEqual(quote({ status: 'waiting', attentionReason: 'Autorisation demandée' }), {
    text: 'Autorisation demandée',
    tone: 'plain',
  });
  assert.deepEqual(quote({ status: 'waiting', attentionDetail: questions }), {
    text: '« Quelle exposition ? » (+ 1 autre question)',
    tone: 'plain',
  });
  assert.deepEqual(quote({ pendingFindings: 1 }), { text: '1 finding non importé', tone: 'review' });
  assert.deepEqual(quote({ pendingFindings: 4 }), { text: '4 findings non importés', tone: 'review' });
  assert.deepEqual(quote({ attention: true, attentionDetail: { kind: 'turn', message: ' La fiche est prête. ' } }), {
    text: 'La fiche est prête.',
    tone: 'message',
  });
  assert.deepEqual(quote({ attention: true, attentionReason: 'Tour terminé' }), {
    text: 'Cerebro n’a pas reçu le texte de la réponse : ouvre la session pour la lire.',
    tone: 'message',
  });

  const step = { epic: inEpic, attention: true, attentionDetail: { kind: 'turn', message: 'Quartiers regroupés.' } };
  const waiting = run({ sessionId: 's', validationReason: ' 42 tests passent. ' });
  assert.deepEqual(quote({ id: 's', ...step }, { run: waiting }), { text: '42 tests passent.', tone: 'accent' });
  assert.deepEqual(quote(step, { run: run({ sessionId: 's' }) }), { text: 'Quartiers regroupés.', tone: 'accent' });
  assert.equal(
    quote({ epic: inEpic, attention: true }, { run: run({ sessionId: 's' }) }).text,
    'L’étape est terminée et attend sa validation.',
  );
});

test('[SPEC-UI-3] the end of a turn is read for what it expects from the owner', () => {
  const expects = (closing) => readTurn(`La correction est faite.\n\n${closing}`).expects;
  for (const closing of [
    'Rien n’est commité. Veux-tu que je commite ?',
    "Rien n'est commité. J'attends seulement ton accord si tu veux que je commite sur `master`.",
    'Je m’arrête car c’est terminé. Recharge l’accueil et dis-moi si « Toutes » correspond.',
    'Je n’attends rien de ta part. Dis-moi si tu veux que je les commite.',
    'Should I push it?',
    'Let me know which one you prefer.',
  ]) {
    assert.equal(expects(closing), 'answer', closing);
  }
  for (const closing of [
    "Je n'ai rien modifié. Je n'attends rien de toi.",
    'J’attends la fin du pipeline. Je n’attends rien de toi.',
  ]) {
    assert.equal(expects(closing), 'nothing', closing);
  }
  for (const closing of ['Les 42 tests passent.', 'Le test confirme la cause.', 'Voir `GET /x?` dans la doc.']) {
    assert.equal(expects(closing), 'reading', closing);
  }
});

test('[SPEC-UI-3] the excerpt is the request when there is one, the result otherwise', () => {
  assert.deepEqual(readTurn('# Bilan\n\nC’est fait.\n\nJe n’attends rien de toi.'), {
    expects: 'nothing',
    excerpt: 'C’est fait.',
    more: true,
  });
  const choices = 'Laquelle préfères-tu ?\n\n1. La courte\n\n2. La longue';
  assert.deepEqual(readTurn(`Deux pistes.\n\n${choices}`), { expects: 'answer', excerpt: choices, more: true });
  assert.deepEqual(readTurn('On continue ?'), { expects: 'answer', excerpt: 'On continue ?', more: false });
  assert.equal(readTurn('Fait.\n\n```sh\nls ?\n\nls ?\n```').expects, 'reading', 'a code block asks nothing');
  assert.equal(readTurn('Fait.\n\nVeux-tu que je continue ? Sinon je…').expects, 'reading', 'the end was cut');
  assert.deepEqual(readTurn(null), { expects: 'reading', excerpt: null, more: false });
});
