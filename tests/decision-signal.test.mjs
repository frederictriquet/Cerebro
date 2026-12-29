import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';

globalThis.window = { location: { hash: '' } };
const { awaitsAnswer, decisionsToTake, scopeAnswers } = await import('../web/src/backlog/decision-signal.ts');

// [SPEC-PL-3] The signal of the decisions to take: the badge of the rail, the home and the phone.
const pending = (id, projectId, kind = 'question', status = 'open') => ({
  question: {
    id,
    taskId: `t-${id}`,
    kind,
    status,
    text: `Question ${id}`,
    options: [{ label: 'Oui', detail: '', proposed: true }],
  },
  projectId,
  taskTitle: `Tâche ${id}`,
  blockedSubtasks: 1,
  subtaskLabels: ['c2d8·1'],
});
const world = {
  questions: [
    pending('q1', 'fournil'),
    pending('q2', 'potager', 'confirm'),
    pending('q3', 'fournil', 'action'),
    pending('q4', 'fournil', 'session'),
    pending('q5', 'fournil', 'question', 'answered'),
  ],
  questionsError: null,
  sessions: [],
  hasData: true,
};

test('the decisions to take are the open questions, actions and confirmations of the scope', () => {
  assert.deepEqual(
    decisionsToTake(world.questions, null).map((item) => item.question.id),
    ['q1', 'q2', 'q3'],
    'a question of a session is answered in its session, an answered one is done',
  );
  assert.deepEqual(
    decisionsToTake(world.questions, 'fournil').map((item) => item.question.id),
    ['q1', 'q3'],
  );
  assert.deepEqual(decisionsToTake(world.questions, 'cave'), []);
  const early = { ...pending('q6', 'fournil', 'action'), after: [{ label: 'c2d8·1', title: 'Construire' }] };
  assert.deepEqual(decisionsToTake([early], null), [], 'an action whose turn has not come asks nothing yet');
  assert.deepEqual([1, 3].map(awaitsAnswer), ['attend ta réponse', 'attendent ta réponse']);
});

test('« Attend ta réponse » is counted from the view of the Pipeline, from the questions while there is none', () => {
  const card = (key, questionId) => ({ key, questionId, taskId: key });
  const view = {
    columns: { answer: [card('failed', null), card('t-q1', 'q1'), card('t-q4', 'q4')] },
    decisions: [
      pending('q1', 'fournil'),
      pending('q4', 'fournil', 'session'),
      { ...pending('q6', 'fournil', 'action'), blockedSubtasks: 9, after: [{ label: 'c2d8·1', title: '' }] },
    ],
  };
  const read = scopeAnswers(view, world.questions, 'fournil');
  assert.deepEqual(
    [read.now, read.later].map((rows) => rows.map((item) => item.question.id)),
    [['q1', 'q4'], ['q6']],
  );
  assert.deepEqual(
    read.stopped.map((item) => item.key),
    ['failed'],
    'a card whose question is listed is not a second row',
  );
  assert.equal(read.count, 3, 'the later action is in no count');
  assert.equal(scopeAnswers(null, world.questions, 'fournil').count, 2);
});

test('the badge of Tâches counts the decisions of the scope, and is not drawn while there is none', async () => {
  const stubs = {
    'store.tsx': { useStore: () => world },
    'worktrees/CopiesToIntegrate.tsx': { useCopiesToIntegrate: () => ({ copies: [], error: null }) },
    'pipeline/usePipeline.ts': { usePipeline: () => ({ view: null }) },
  };
  const { Rail } = await createTree(stubs).load('frame/Rail.tsx');
  const route = { kind: 'scope', projectId: null, space: 'home' };
  const render = (projectId) =>
    renderToStaticMarkup(h(Rail, { route, projectId, onNavigate() {} })).replaceAll('<!-- -->', '');
  const badge =
    /<span>Tâches<\/span><span class="rail-badge waiting" role="status" aria-label="(\d+) attendent ta réponse">(\d+)<\/span>/;
  assert.match(render(null), badge);
  assert.equal(render(null).match(badge)[2], '3');
  assert.equal(render('fournil').match(badge)[2], '2');
  assert.doesNotMatch(render('cave'), /<span>Tâches<\/span><span class="rail-badge/);
});

test('the « À traiter » tab of the phone lists the decisions first, and says when it could not read them', async () => {
  const stubs = {
    'store.tsx': { useStore: () => world },
    'backlog/PendingQuestions.tsx': {
      PendingQuestions: ({ pending: items }) => h('i', { 'data-ids': items.map((item) => item.question.id).join(',') }),
    },
    'mobile/SessionCard.tsx': { SessionCard: () => h('i', { 'data-part': 'session' }) },
  };
  const { TodoTab } = await createTree(stubs).load('mobile/TodoTab.tsx');
  const render = () => renderToStaticMarkup(h(TodoTab, {}));
  const html = render();
  assert.match(html, /<h3 class="m-section-title" id="m-todo-decide">Attend ta réponse<\/h3>/);
  assert.match(html, /data-ids="q1,q2,q3"/);
  world.questions = [];
  assert.match(render(), /Rien à traiter\./);
  world.questionsError = 'Lecture des questions impossible';
  try {
    assert.match(render(), /<p class="form-error" role="alert">Lecture des questions impossible<\/p>/);
  } finally {
    world.questionsError = null;
  }
});
