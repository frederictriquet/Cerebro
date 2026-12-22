import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SYNTHESIS_ACTIONS_MAX,
  SYNTHESIS_FACTS_MAX,
  SYNTHESIS_LABEL_MAX,
  SYNTHESIS_NEW_DECISIONS_MAX,
  SYNTHESIS_QUESTIONS_MAX,
  SYNTHESIS_STATEMENT_MAX,
  SYNTHESIS_TEXT_MAX,
  SynthesisFormatError,
  additionLine,
  buildSynthesis,
  nextDecisionNumber,
  parseAdditions,
  parseSynthesis,
  parseSynthesisAnswer,
} from '../shared/topic-synthesis.ts';

// [SPEC-TP-4] The answer of the agent is read, then the code builds the synthesis: it owns the numbers, the citations
// and what a version adds.
const answer = (over = {}) => ({ text: 'Texte', newDecisions: [], questions: [], facts: [], actions: [], ...over });
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-22T10:00:00Z');

test('a well-formed answer is read, trimmed, cut to its limits and deduplicated, an unknown kind of action is « other »', () => {
  const parsed = parseSynthesisAnswer({
    text: ' Texte ',
    newDecisions: [{ date: ' 2026-12-01 ', statement: ' Flux ICS ', itemIds: [' a ', 'a', '', 'b'] }],
    questions: [' Qui ? '],
    facts: [{ label: ' Flux ', text: ' ICS ', itemIds: ['a'] }],
    actions: [
      { kind: 'task', label: ' Créer la tâche ' },
      { kind: 'subscribe', label: 'Abonner la session' },
      { kind: 'autre', label: 'x' },
    ],
  });
  assert.deepEqual(parsed, {
    text: 'Texte',
    newDecisions: [{ date: '2026-12-01', statement: 'Flux ICS', itemIds: ['a', 'b'] }],
    questions: ['Qui ?'],
    facts: [{ label: 'Flux', text: 'ICS', itemIds: ['a'] }],
    actions: [
      { kind: 'task', label: 'Créer la tâche' },
      { kind: 'subscribe', label: 'Abonner la session' },
      { kind: 'other', label: 'x' },
    ],
  });
  const long = parseSynthesisAnswer(
    answer({
      text: 'x'.repeat(SYNTHESIS_TEXT_MAX + 10),
      questions: ['q'.repeat(SYNTHESIS_STATEMENT_MAX + 5)],
      facts: [
        { label: 'l'.repeat(SYNTHESIS_LABEL_MAX + 5), text: 't'.repeat(SYNTHESIS_STATEMENT_MAX + 5), itemIds: [] },
      ],
    }),
  );
  assert.equal(long.text.length, SYNTHESIS_TEXT_MAX);
  assert.ok(long.text.endsWith('…'));
  assert.equal(long.questions[0].length, SYNTHESIS_STATEMENT_MAX);
  const wordy = parseSynthesisAnswer(
    answer({
      newDecisions: [{ date: 'd', statement: 's'.repeat(SYNTHESIS_STATEMENT_MAX + 5), itemIds: [] }],
      actions: [{ kind: 'task', label: 'a'.repeat(SYNTHESIS_STATEMENT_MAX + 5) }],
    }),
  );
  assert.equal(wordy.newDecisions[0].statement.length, SYNTHESIS_STATEMENT_MAX);
  assert.equal(wordy.actions[0].label.length, SYNTHESIS_STATEMENT_MAX);
  assert.equal(long.facts[0].label.length, SYNTHESIS_LABEL_MAX);
  assert.equal(long.facts[0].text.length, SYNTHESIS_STATEMENT_MAX);
  assert.equal(parseSynthesisAnswer(answer({ text: 'x'.repeat(SYNTHESIS_TEXT_MAX) })).text.length, SYNTHESIS_TEXT_MAX);
  assert.equal(parseSynthesisAnswer(answer({ text: 'x'.repeat(SYNTHESIS_TEXT_MAX) })).text.endsWith('…'), false);
});

test('an answer that does not follow the schema is a failed synthesis that says what is wrong', () => {
  const bad = (raw, pattern) =>
    assert.throws(
      () => parseSynthesisAnswer(raw),
      (error) => error instanceof SynthesisFormatError && pattern.test(error.message),
      JSON.stringify(raw),
    );
  bad(null, /objet/);
  bad([], /objet/);
  bad(answer({ text: 5 }), /text doit être un texte/);
  bad(answer({ text: '  ' }), /text est vide/);
  bad(answer({ newDecisions: 'x' }), /newDecisions doit être une liste/);
  bad(answer({ newDecisions: ['x'] }), /chaque décision est un objet/);
  bad(answer({ newDecisions: [{ date: 1, statement: 'x', itemIds: [] }] }), /date doit être un texte/);
  bad(answer({ newDecisions: [{ date: 'd', statement: 1, itemIds: [] }] }), /statement doit être un texte/);
  bad(answer({ newDecisions: [{ date: 'd', statement: 's', itemIds: 'a' }] }), /itemIds doit être une liste/);
  bad(answer({ newDecisions: [{ date: 'd', statement: 's', itemIds: [1] }] }), /itemIds\[\] doit être un texte/);
  bad(answer({ questions: 'x' }), /questions doit être une liste/);
  bad(answer({ questions: [1] }), /questions\[\] doit être un texte/);
  bad(answer({ facts: 'x' }), /facts doit être une liste/);
  bad(answer({ facts: ['x'] }), /chaque fait est un objet/);
  bad(answer({ facts: [{ label: 1, text: 't', itemIds: [] }] }), /label doit être un texte/);
  bad(answer({ facts: [{ label: 'l', text: 1, itemIds: [] }] }), /facts\[\].text doit être un texte/);
  bad(answer({ actions: 'x' }), /actions doit être une liste/);
  bad(answer({ actions: ['x'] }), /chaque action est un objet/);
  bad(answer({ actions: [{ kind: 1, label: 'l' }] }), /kind doit être un texte/);
  bad(answer({ actions: [{ kind: 'task', label: 1 }] }), /actions\[\].label doit être un texte/);
});

test('the synthesis stored is read back, and what is broken reads as no synthesis or as an empty list', () => {
  const synthesis = {
    text: 'Texte',
    decisions: [{ id: 'D1', date: '2026-12-01', statement: 'Flux', itemIds: ['a'] }],
    questions: ['Qui ?'],
    facts: [{ label: 'Flux', text: 'ICS', itemIds: ['a'] }],
    actions: [{ kind: 'task', label: 'Créer' }],
  };
  assert.deepEqual(parseSynthesis(JSON.stringify(synthesis)), synthesis);
  assert.equal(parseSynthesis(null), null);
  assert.equal(parseSynthesis('{ pas du json'), null);
  assert.equal(parseSynthesis('[]'), null);
  assert.equal(parseSynthesis('{"decisions": []}'), null);
  assert.deepEqual(parseSynthesis('{"text": "T"}'), {
    text: 'T',
    decisions: [],
    questions: [],
    facts: [],
    actions: [],
  });
  const partial = parseSynthesis(
    JSON.stringify({
      text: 'T',
      decisions: [
        { id: 'D1', date: 'x', statement: 's', itemIds: ['a', 5] },
        { id: 'D2' },
        { date: 'x', statement: 'sans identifiant' },
        { id: 'D3', statement: 'sans date' },
        { id: 'D4', date: 'x' },
        null,
        7,
      ],
      questions: ['q', 3],
      facts: [{ label: 'l', text: 't' }, { label: 'l' }, { text: 'sans libellé' }, null],
      actions: [{ kind: 'subscribe', label: 'a' }, { kind: 'zzz', label: 'b' }, { kind: 'task' }],
    }),
  );
  assert.deepEqual(partial, {
    text: 'T',
    decisions: [{ id: 'D1', date: 'x', statement: 's', itemIds: ['a'] }],
    questions: ['q'],
    facts: [{ label: 'l', text: 't', itemIds: [] }],
    actions: [
      { kind: 'subscribe', label: 'a' },
      { kind: 'other', label: 'b' },
    ],
  });
});

test('the additions of a version are read back as lines, a broken list is empty', () => {
  const added = [
    { kind: 'decision', ref: 'D6', text: 'Passer en JSON' },
    { kind: 'fact', ref: 'flux ICS', text: 'lu toutes les heures' },
  ];
  assert.deepEqual(parseAdditions(JSON.stringify(added)), added);
  assert.deepEqual(added.map(additionLine), ['D6 : Passer en JSON', 'Fait · flux ICS : lu toutes les heures']);
  assert.deepEqual(parseAdditions('pas du json'), []);
  assert.deepEqual(parseAdditions('{}'), []);
  assert.deepEqual(
    parseAdditions(
      JSON.stringify([
        ...added,
        { kind: 'question', ref: 'r', text: 't' },
        { kind: 'fact', ref: 1, text: 't' },
        { kind: 'fact', ref: 'r' },
        { ref: 'r', text: 't' },
        4,
      ]),
    ),
    added,
  );
});

test('the next decision takes the number after the highest one, D1 when there is none', () => {
  assert.equal(nextDecisionNumber(null), 1);
  assert.equal(nextDecisionNumber({ text: '', decisions: [], questions: [], facts: [], actions: [] }), 1);
  const decision = (id) => ({ id, date: '2026-12-01', statement: id, itemIds: ['a'] });
  assert.equal(
    nextDecisionNumber({
      text: '',
      decisions: [decision('D1'), decision('D7'), decision('D3'), decision('X9')],
      questions: [],
      facts: [],
      actions: [],
    }),
    8,
  );
});

const read = new Map([
  ['a', NOW - 3 * DAY],
  ['b', NOW - 2 * DAY],
]);

test('the new decisions take the next numbers, keep the ones that cite a known contribution, and the date of a bad answer is the day of what it cites', () => {
  const built = buildSynthesis(
    null,
    answer({
      text: 'D1 puis D2',
      newDecisions: [
        { date: '2026-12-01', statement: 'Flux ICS', itemIds: ['a', 'inconnu'] },
        { date: 'demain', statement: 'Reporter', itemIds: ['a', 'b'] },
        { date: '2026-02-30', statement: 'Date impossible', itemIds: ['a'] },
        { date: '2026-12-02', statement: 'Sans source', itemIds: ['inconnu'] },
        { date: '2026-12-02', statement: '', itemIds: ['a'] },
        { date: '2026-12-02', statement: 'Flux  ICS', itemIds: ['b'] },
      ],
    }),
    read,
    NOW,
  );
  assert.deepEqual(
    built.synthesis.decisions.map((d) => [d.id, d.date, d.statement, d.itemIds]),
    [
      ['D1', '2026-12-01', 'Flux ICS', ['a']],
      ['D2', new Date(NOW - 2 * DAY).toISOString().slice(0, 10), 'Reporter', ['a', 'b']],
      ['D3', new Date(NOW - 3 * DAY).toISOString().slice(0, 10), 'Date impossible', ['a']],
    ],
  );
  assert.deepEqual(
    built.added.map((x) => [x.kind, x.ref, x.text]),
    [
      ['decision', 'D1', 'Flux ICS'],
      ['decision', 'D2', 'Reporter'],
      ['decision', 'D3', 'Date impossible'],
    ],
  );
  assert.equal(built.synthesis.text, 'D1 puis D2');
});

test('a decision that cites only contributions the previous synthesis cites is kept, dated today when nothing it cites was read now', () => {
  const previous = {
    text: 'D1',
    decisions: [{ id: 'D1', date: '2026-12-01', statement: 'Flux ICS', itemIds: ['old'] }],
    questions: [],
    facts: [{ label: 'Flux', text: 'ICS', itemIds: ['older'] }],
    actions: [],
  };
  const built = buildSynthesis(
    previous,
    answer({
      newDecisions: [
        { date: 'x', statement: 'Ancienne source', itemIds: ['old'] },
        { date: 'x', statement: 'Autre ancienne source', itemIds: ['older'] },
      ],
      facts: [{ label: 'Flux', text: 'ICS', itemIds: ['older'] }],
    }),
    new Map(),
    NOW,
  );
  assert.deepEqual(
    built.synthesis.decisions.map((d) => [d.id, d.date]),
    [
      ['D1', '2026-12-01'],
      ['D2', '2026-12-22'],
      ['D3', '2026-12-22'],
    ],
  );
  assert.deepEqual(built.synthesis.facts, previous.facts);
});

test('the decisions already taken are kept as they were, whatever the answer says, and the new ones go after the highest number', () => {
  const previous = {
    text: 'D1 D4',
    decisions: [
      { id: 'D1', date: '2026-12-01', statement: 'Flux ICS', itemIds: ['a'] },
      { id: 'D4', date: '2026-12-03', statement: 'Ouvrir à tous', itemIds: ['b'] },
    ],
    questions: ['Reste ?'],
    facts: [],
    actions: [],
  };
  const built = buildSynthesis(
    previous,
    answer({
      newDecisions: [
        { date: '2026-12-09', statement: 'ouvrir à tous', itemIds: ['a'] },
        { date: '2026-12-09', statement: 'Fermer', itemIds: ['b'] },
      ],
    }),
    read,
    NOW,
  );
  assert.deepEqual(
    built.synthesis.decisions.map((d) => [d.id, d.statement]),
    [
      ['D1', 'Flux ICS'],
      ['D4', 'Ouvrir à tous'],
      ['D5', 'Fermer'],
    ],
  );
  assert.deepEqual(built.synthesis.questions, [], 'the lists the agent gives replace the old ones');
  assert.deepEqual(previous.decisions.length, 2, 'the previous synthesis is not changed');
});

test('what a version adds is the difference with the previous one: new decisions, and facts that are new or changed', () => {
  const previous = {
    text: '',
    decisions: [],
    questions: [],
    facts: [
      { label: 'Flux', text: 'ICS', itemIds: ['a'] },
      { label: 'Fréquence', text: 'toutes les heures', itemIds: ['a'] },
      { label: 'Retiré', text: 'sera retiré', itemIds: ['a'] },
    ],
    actions: [],
  };
  const built = buildSynthesis(
    previous,
    answer({
      facts: [
        { label: ' flux ', text: 'ics', itemIds: ['a'] },
        { label: 'Fréquence', text: 'toutes les 10 minutes', itemIds: ['b'] },
        { label: 'Hébergement', text: 'sur place', itemIds: ['b'] },
        { label: 'FLUX', text: 'doublon', itemIds: ['a'] },
        { label: 'Sans source', text: 'x', itemIds: ['inconnu'] },
        { label: '', text: 'sans libellé', itemIds: ['a'] },
        { label: 'Sans texte', text: '', itemIds: ['a'] },
      ],
    }),
    read,
    NOW,
  );
  assert.deepEqual(
    built.added.map((x) => [x.kind, x.ref, x.text]),
    [
      ['fact', 'Fréquence', 'toutes les 10 minutes'],
      ['fact', 'Hébergement', 'sur place'],
    ],
  );
  assert.deepEqual(
    built.synthesis.facts.map((f) => f.label),
    [' flux ', 'Fréquence', 'Hébergement'],
  );
  assert.deepEqual(buildSynthesis(previous, answer({ facts: previous.facts }), read, NOW).added, []);
});

test('the lists are deduplicated and cut to their size, and the sizes are those of the spec', () => {
  assert.deepEqual(
    [SYNTHESIS_NEW_DECISIONS_MAX, SYNTHESIS_QUESTIONS_MAX, SYNTHESIS_FACTS_MAX, SYNTHESIS_ACTIONS_MAX],
    [10, 20, 30, 10],
  );
  const built = buildSynthesis(
    null,
    answer({
      newDecisions: Array.from({ length: 12 }, (_, i) => ({
        date: '2026-12-01',
        statement: `Décision ${i}`,
        itemIds: ['a'],
      })),
      questions: ['', 'Question 0 ?', 'question 0 ?', ...Array.from({ length: 25 }, (_, i) => `Question ${i + 1} ?`)],
      facts: Array.from({ length: 33 }, (_, i) => ({ label: `Fait ${i}`, text: `t${i}`, itemIds: ['a'] })),
      actions: [
        { kind: 'other', label: '' },
        { kind: 'task', label: 'Action 0' },
        { kind: 'other', label: 'action 0' },
        ...Array.from({ length: 13 }, (_, i) => ({ kind: 'task', label: `Action ${i + 1}` })),
      ],
    }),
    read,
    NOW,
  );
  assert.equal(built.synthesis.decisions.length, SYNTHESIS_NEW_DECISIONS_MAX);
  assert.equal(built.synthesis.decisions.at(-1).id, 'D10');
  assert.equal(built.synthesis.questions.length, SYNTHESIS_QUESTIONS_MAX);
  assert.equal(built.synthesis.facts.length, SYNTHESIS_FACTS_MAX);
  assert.equal(built.synthesis.actions.length, SYNTHESIS_ACTIONS_MAX);
  assert.equal(built.synthesis.questions.filter((q) => q.toLowerCase() === 'question 0 ?').length, 1);
  assert.equal(built.synthesis.questions.includes(''), false);
  assert.equal(
    built.synthesis.actions.some((a) => a.label === ''),
    false,
  );
  assert.equal(built.synthesis.actions.filter((a) => a.label.toLowerCase() === 'action 0').length, 1);
  assert.equal(built.added.length, SYNTHESIS_NEW_DECISIONS_MAX + SYNTHESIS_FACTS_MAX);
});
