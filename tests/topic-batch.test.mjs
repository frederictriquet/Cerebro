import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BATCH_PROPOSALS_MAX, BatchFormatError, parseBatchResult } from '../shared/topic-batch.ts';

// [SPEC-TP-3] The answer of a batch is read strictly.
const proposal = (over = {}) => ({
  title: 'Agenda',
  description: 'Le flux',
  keywords: ['ics'],
  itemIds: ['a', 'b'],
  score: 0.8,
  ...over,
});

test('a well-formed answer is read, trimmed and deduplicated', () => {
  const result = parseBatchResult({
    items: [
      { id: ' a ', topicId: ' t1 ', score: 0.5 },
      { id: 'a', topicId: 't2', score: 1 },
      { id: 'b', topicId: '', score: 0 },
    ],
    proposals: [proposal({ title: ' Agenda ', keywords: ['ics', ' ics', '', 'agenda'], itemIds: ['a', '', 'b', 'a'] })],
  });
  assert.deepEqual(result.items, [
    { id: 'a', topicId: 't1', score: 0.5 },
    { id: 'b', topicId: '', score: 0 },
  ]);
  assert.deepEqual(result.proposals, [proposal({ keywords: ['ics', 'agenda'], itemIds: ['a', 'b'] })]);
  assert.deepEqual(parseBatchResult({ items: [], proposals: [] }), { items: [], proposals: [] });
});

test('an answer that does not follow the schema is a failed batch that says what is wrong', () => {
  const bad = (raw, pattern) =>
    assert.throws(
      () => parseBatchResult(raw),
      (error) => error instanceof BatchFormatError && pattern.test(error.message),
      JSON.stringify(raw),
    );
  bad(null, /objet/);
  bad([], /objet/);
  bad({ proposals: [] }, /items doit être une liste/);
  bad({ items: [] }, /proposals doit être une liste/);
  bad({ items: ['x'], proposals: [] }, /objet/);
  bad({ items: [{ id: 5, topicId: '', score: 0 }], proposals: [] }, /id doit être un texte/);
  bad({ items: [{ id: '  ', topicId: '', score: 0 }], proposals: [] }, /id est vide/);
  bad({ items: [{ id: 'a', topicId: null, score: 0 }], proposals: [] }, /topicId doit être un texte/);
  bad({ items: [{ id: 'x'.repeat(201), topicId: '', score: 0 }], proposals: [] }, /dépasse 200/);
  for (const score of [-0.1, 1.1, '0.5', Number.NaN, undefined])
    bad({ items: [{ id: 'a', topicId: '', score }], proposals: [] }, /score doit être un nombre de 0 à 1/);
  bad({ items: [], proposals: [proposal({ title: '' })] }, /title est vide/);
  bad({ items: [], proposals: [proposal({ title: 'x'.repeat(121) })] }, /dépasse 120/);
  bad({ items: [], proposals: [proposal({ description: 5 })] }, /description doit être un texte/);
  bad({ items: [], proposals: [proposal({ description: 'x'.repeat(2001) })] }, /dépasse 2000/);
  bad({ items: [], proposals: [proposal({ keywords: 'x' })] }, /keywords doit être une liste/);
  bad({ items: [], proposals: [proposal({ keywords: [5] })] }, /keywords\[\] doit être un texte/);
  bad({ items: [], proposals: [proposal({ keywords: ['x'.repeat(41)] })] }, /dépasse 40/);
  bad({ items: [], proposals: [proposal({ itemIds: 'a' })] }, /itemIds doit être une liste/);
  bad({ items: [], proposals: [proposal({ itemIds: [3] })] }, /itemIds\[\] doit être un texte/);
  bad({ items: [], proposals: [proposal({ score: 2 })] }, /score doit être un nombre/);
  bad({ items: [], proposals: ['x'] }, /proposition est un objet/);
  bad({ items: [], proposals: Array.from({ length: BATCH_PROPOSALS_MAX + 1 }, () => proposal()) }, /au plus/);
  assert.equal(
    parseBatchResult({ items: [], proposals: Array.from({ length: BATCH_PROPOSALS_MAX }, () => proposal()) }).proposals
      .length,
    BATCH_PROPOSALS_MAX,
  );
  assert.equal(
    parseBatchResult({ items: [{ id: 'x'.repeat(200), topicId: 'y'.repeat(200), score: 1 }], proposals: [] }).items
      .length,
    1,
  );
});
