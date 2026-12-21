import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeTriage,
  decisionParagraph,
  parseTaskTriage,
  subtaskLabel,
  subtasksBlockedBy,
} from '../shared/analysis.ts';

// [SPEC-PL-1] The verdict, confidence and counts of a task are computed from its rows, not stored.
const done = { trigger: 'created', status: 'done', verdict: 'autonomous', error: null };
const sub = (id, status = 'todo', confidence = 0.95) => ({ id, status, confidence });
const input = (overrides = {}) => ({
  openDependencies: 0,
  analyses: [done],
  subtasks: [sub('a')],
  prerequisites: [],
  openQuestions: [],
  ...overrides,
});

test('a task with no analysis has no triage, one whose analysis is queued, running or failed has no verdict yet', () => {
  assert.equal(computeTriage(input({ analyses: [] })), null);
  for (const status of ['queued', 'running', 'failed']) {
    const triage = computeTriage(
      input({ analyses: [{ trigger: 'created', status, verdict: null, error: status === 'failed' ? 'Délai' : null }] }),
    );
    assert.equal(triage.verdict, null);
    assert.deepEqual(triage.analysis, { status, trigger: 'created', error: status === 'failed' ? 'Délai' : null });
  }
});

test('the verdict is human when an open question blocks a sub-task that remains, or names none', () => {
  assert.equal(computeTriage(input()).verdict, 'autonomous');
  assert.equal(computeTriage(input({ openDependencies: 2 })).verdict, 'prerequisite');
  const blocking = input({
    subtasks: [sub('a'), sub('b')],
    prerequisites: [{ subtaskId: 'b', kind: 'question', ref: 'q' }],
    openQuestions: [{ id: 'q' }],
    openDependencies: 1,
  });
  assert.equal(computeTriage(blocking).verdict, 'human', 'a question wins over a dependency');
  assert.equal(computeTriage(input({ openQuestions: [{ id: 'orphan' }] })).verdict, 'human', 'it names no sub-task');
  const settled = input({
    subtasks: [sub('a', 'done')],
    prerequisites: [{ subtaskId: 'a', kind: 'question', ref: 'q' }],
    openQuestions: [{ id: 'q' }],
  });
  assert.equal(computeTriage(settled).verdict, 'autonomous', 'it only blocks a sub-task that is done');
  assert.equal(computeTriage({ ...settled, openQuestions: [] }).openQuestions, 0);
});

test('the confidence is the lowest of the sub-tasks that remain, the counts leave out the cancelled', () => {
  const triage = computeTriage(
    input({
      subtasks: [
        sub('a', 'done', 0.5),
        sub('b', 'todo', 0.93),
        sub('c', 'in_progress', 0.88),
        sub('d', 'cancelled', 0.1),
      ],
    }),
  );
  assert.equal(triage.confidence, 0.88);
  assert.equal(triage.subtasksDone, 1);
  assert.equal(triage.subtasksTotal, 3);
  assert.equal(computeTriage(input({ subtasks: [sub('a', 'done')] })).confidence, null);
});

test('a sub-task is blocked by an open question or an unfinished sub-task, through a chain', () => {
  const triage = computeTriage(
    input({
      subtasks: [sub('a'), sub('b'), sub('c'), sub('d')],
      prerequisites: [
        { subtaskId: 'a', kind: 'question', ref: 'q' },
        { subtaskId: 'b', kind: 'subtask', ref: 'a' },
        { subtaskId: 'c', kind: 'subtask', ref: 'b' },
      ],
      openQuestions: [{ id: 'q' }],
    }),
  );
  assert.equal(triage.blockedSubtasks, 3);
  assert.deepEqual(
    subtasksBlockedBy(
      {
        ...input(),
        subtasks: [sub('a'), sub('b'), sub('c'), sub('d')],
        prerequisites: [
          { subtaskId: 'a', kind: 'question', ref: 'q' },
          { subtaskId: 'b', kind: 'subtask', ref: 'a' },
          { subtaskId: 'c', kind: 'subtask', ref: 'b' },
        ],
      },
      'q',
    ),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    subtasksBlockedBy({ ...input(), subtasks: [sub('a'), sub('b', 'done')] }, 'whole'),
    ['a'],
    'a question that names no sub-task blocks every sub-task to do',
  );
});

test('a correction replaces the computed verdict until the next analysis that succeeds', () => {
  const correction = { trigger: 'correction', status: 'done', verdict: 'human', error: null };
  const corrected = computeTriage(input({ analyses: [done, correction] }));
  assert.equal(corrected.verdict, 'human');
  assert.equal(corrected.corrected, true);
  assert.equal(corrected.analysis.trigger, 'created', 'the correction is not the latest analysis');
  const later = computeTriage(input({ analyses: [done, correction, { ...done, trigger: 'description-changed' }] }));
  assert.equal(later.verdict, 'autonomous');
  assert.equal(later.corrected, false);
  const failedAfter = computeTriage(
    input({ analyses: [done, correction, { trigger: 'manual', status: 'failed', verdict: null, error: 'x' }] }),
  );
  assert.equal(failedAfter.verdict, 'human', 'a failed analysis does not lift the correction');
  assert.equal(failedAfter.analysis.status, 'failed');
});

test('the decision paragraph, the sub-task names and the triage read back from JSON', () => {
  assert.equal(
    decisionParagraph('2026-12-21', 'c2d8·2', 'Quel format ?\nSuite', 'JSON.', '  en minuscules. '),
    '\n\nDécision du 2026-12-21 (c2d8·2, Quel format ?) : JSON. Précision : en minuscules.',
  );
  assert.equal(
    decisionParagraph('2026-12-21', 'c2d8', 'Q', 'Oui', null),
    '\n\nDécision du 2026-12-21 (c2d8, Q) : Oui.',
  );
  assert.equal(subtaskLabel('c2d8aaaa', ['x', 'y', 'z'], 'y'), 'c2d8·2');
  assert.equal(subtaskLabel('c2d8aaaa', ['x'], 'x'), 'c2d8', 'a task of one sub-task keeps its own name');
  const triage = computeTriage(input());
  assert.deepEqual(parseTaskTriage(JSON.parse(JSON.stringify(triage))), triage);
  assert.equal(parseTaskTriage(undefined), null);
});
