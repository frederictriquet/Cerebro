import assert from 'node:assert/strict';
import { test } from 'node:test';

const { answerQuestions, typeIntoSession } = await import('../server/session-input.ts');
const { forgetComposed, takeComposed } = await import('../server/composed-texts.ts');
const { interpretAnswer } = await import('../server/questions.ts');

const questions = [
  {
    question: 'Arrondir la TVA ligne par ligne ou sur le total ?',
    header: 'Arrondi',
    multiSelect: false,
    options: [
      { label: 'Ligne par ligne', description: null, preview: null },
      { label: 'Sur le total', description: null, preview: null },
    ],
  },
];

// Faux gestionnaire : enregistre les frappes envoyées à la session.
function fakeSessions(pending) {
  const writes = [];
  return {
    writes,
    pendingQuestions: () => pending,
    setPendingQuestions: (_id, value) => {
      pending = value;
    },
    writeInput: (_id, data) => {
      writes.push(data);
      return true;
    },
  };
}

test('dialogue encore ouvert : Échap, réponse préfixée par son origine, puis Entrée', async () => {
  const sessions = fakeSessions(questions);
  const answer = interpretAnswer(questions, '2');
  assert.equal(await answerQuestions(sessions, 's', questions, answer, 'Cerebro'), true);
  assert.deepEqual(sessions.writes, [
    '\x1b',
    '[Réponse Cerebro à tes questions, le dialogue a été fermé] « Arrondi » → Sur le total',
    '\r',
  ]);
  assert.equal(sessions.pendingQuestions(), null);
});

test('dialogue déjà fermé : la réponse devient un message, sans Échap', async () => {
  const sessions = fakeSessions(null);
  assert.equal(await answerQuestions(sessions, 's', questions, 'texte\nlibre', 'Slack'), true);
  assert.deepEqual(sessions.writes, ['[Réponse Slack à tes questions] texte libre', '\r']);
});

// [SPEC-TP-5] The agents whose hook cannot add context get the news of their topics in front of what Cerebro types.
function typing({ news, accept = true } = {}) {
  const events = [];
  return {
    events,
    writeInput: (_id, data) => {
      events.push(`write:${data}`);
      return accept;
    },
    promptNews: news === undefined ? undefined : () => news(events),
  };
}
const hand = (events) => ({
  text: '[Topic « Agenda » · nouveautés depuis ton dernier tour]\n- D2 : Deux\nSynthèse complète : cerebro-topic show agenda',
  commit: () => events.push('commit'),
});

test('the news go in front of the typed text, on one line, and the session is moved on once the text is written', async () => {
  forgetComposed();
  const sessions = typing({ news: (events) => hand(events) });
  assert.equal(await typeIntoSession(sessions, 's', 'Le fil dit : oui'), true);
  const typed =
    '[Topic « Agenda » · nouveautés depuis ton dernier tour] - D2 : Deux Synthèse complète : cerebro-topic show agenda Le fil dit : oui';
  assert.deepEqual(sessions.events, [`write:${typed}`, 'commit', 'write:\r']);
  assert.equal(takeComposed('s', typed), true, 'Cerebro typed it: the hook of the agent will not read it as the user');
});

test('a text that could not be written does not move the session on', async () => {
  const sessions = typing({ news: (events) => hand(events), accept: false });
  assert.equal(await typeIntoSession(sessions, 's', 'texte'), false);
  assert.deepEqual(sessions.events, [
    'write:[Topic « Agenda » · nouveautés depuis ton dernier tour] - D2 : Deux Synthèse complète : cerebro-topic show agenda texte',
  ]);
});

test('with no news, or no way to ask for them, the text is typed as it always was', async () => {
  for (const sessions of [typing({ news: () => null }), typing()]) {
    assert.equal(await typeIntoSession(sessions, 's', 'texte'), true);
    assert.deepEqual(sessions.events, ['write:texte', 'write:\r']);
  }
});
