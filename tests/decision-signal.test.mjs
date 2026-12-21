import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';

globalThis.window = { location: { hash: '' } };
const { decisionsLabel, decisionsToTake } = await import('../web/src/backlog/decision-signal.ts');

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
  assert.equal(decisionsLabel(1), '1 décision à prendre');
  assert.equal(decisionsLabel(3), '3 décisions à prendre');
});

test('the badge of Tâches counts the decisions of the scope, and is not drawn while there is none', async () => {
  const stubs = {
    'store.tsx': { useStore: () => world },
    'worktrees/CopiesToIntegrate.tsx': { useCopiesToIntegrate: () => ({ copies: [], error: null }) },
  };
  const { Rail } = await createTree(stubs).load('frame/Rail.tsx');
  const route = { kind: 'scope', projectId: null, space: 'home' };
  const render = (projectId) =>
    renderToStaticMarkup(h(Rail, { route, projectId, onNavigate() {} })).replaceAll('<!-- -->', '');
  const badge =
    /<span>Tâches<\/span><span class="rail-badge waiting" role="status" aria-label="(\d+) décisions? à prendre">(\d+)<\/span>/;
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
  assert.match(html, /<h3 class="m-section-title" id="m-todo-decide">À trancher<\/h3>/);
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
