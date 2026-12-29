import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analysisWaitingShort,
  analysisWaitingText,
  computeTriage,
  decisionParagraph,
  parseTaskTriage,
  stepsBefore,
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
    assert.deepEqual(triage.analysis, {
      status,
      trigger: 'created',
      error: status === 'failed' ? 'Délai' : null,
      waiting: null,
    });
  }
});

test('[SPEC-PL-2] the reason an analysis waits is part of the triage only while the analysis is queued', () => {
  const waiting = { kind: 'quota', name: 'claude 2', percent: 91, cap: 90 };
  const analysis = (status) => ({ trigger: 'created', status, verdict: null, error: null, waiting });
  assert.deepEqual(computeTriage(input({ analyses: [analysis('queued')] })).analysis.waiting, waiting);
  for (const status of ['running', 'done', 'failed', 'obsolete', 'interrupted'])
    assert.equal(computeTriage(input({ analyses: [analysis(status)] })).analysis.waiting, null, status);
  assert.equal(
    computeTriage(input({ analyses: [{ trigger: 'created', status: 'queued', verdict: null, error: null }] })).analysis
      .waiting,
    null,
    'a row that carries none',
  );
});

test('[SPEC-PL-2] the reason survives the trip to the interface, an older server sends none, a damaged one is dropped', () => {
  const waiting = { kind: 'quota', name: 'claude 2', percent: 91, cap: 90 };
  const sent = (analysis) => parseTaskTriage({ ...computeTriage(input()), analysis });
  const queued = { status: 'queued', trigger: 'created', error: null };
  assert.deepEqual(sent({ ...queued, waiting }).analysis.waiting, waiting);
  assert.equal(sent(queued).analysis.waiting, null, 'an older server');
  assert.equal(sent({ ...queued, waiting: { kind: 'quota', name: 'claude 2' } }).analysis.waiting, null);
  assert.equal(sent({ ...queued, waiting: { kind: 'other', name: 'x', percent: 1, cap: 2 } }).analysis.waiting, null);
  assert.equal(analysisWaitingText(waiting), 'quota de claude 2 à 91 % (plafond 90 %)');
  assert.equal(analysisWaitingShort(waiting), 'quota 91 %');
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

test('an action whose sub-tasks first wait for others asks nothing yet: the verdict is not human', () => {
  const chain = (over = {}) =>
    input({
      subtasks: [sub('a'), sub('b')],
      prerequisites: [
        { subtaskId: 'b', kind: 'subtask', ref: 'a' },
        { subtaskId: 'b', kind: 'question', ref: 'q' },
      ],
      openQuestions: [{ id: 'q', kind: 'action' }],
      ...over,
    });
  assert.deepEqual(stepsBefore(chain(), { id: 'q', kind: 'action' }), ['a']);
  const early = computeTriage(chain());
  assert.deepEqual([early.verdict, early.openQuestions, early.laterActions], ['autonomous', 0, 1]);
  assert.equal(computeTriage(chain({ openDependencies: 1 })).verdict, 'prerequisite');
  const due = computeTriage(chain({ subtasks: [sub('a', 'done'), sub('b')] }));
  assert.deepEqual([due.verdict, due.openQuestions, due.laterActions], ['human', 1, 0]);
  // The real case: the action holds « b » and « c », and « c » follows « b »; only « a » comes before the action.
  const three = chain({ subtasks: [sub('a'), sub('b'), sub('c')] });
  three.prerequisites.push(
    { subtaskId: 'c', kind: 'subtask', ref: 'b' },
    { subtaskId: 'c', kind: 'question', ref: 'q' },
  );
  assert.deepEqual(stepsBefore(three, { id: 'q', kind: 'action' }), ['a']);
  // A question can always be answered ahead; an action that also holds a sub-task ready to start is due.
  assert.deepEqual(stepsBefore(chain(), { id: 'q', kind: 'question' }), []);
  const both = chain();
  both.prerequisites.push({ subtaskId: 'a', kind: 'question', ref: 'q' });
  assert.deepEqual(stepsBefore(both, { id: 'q', kind: 'action' }), []);
  assert.deepEqual(stepsBefore(chain(), { id: 'orphan', kind: 'action' }), [], 'it blocks the whole task');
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
