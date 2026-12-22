import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, expand, fakeReact, findAll, h, settle } from './fixtures/component-harness.mjs';

// [SPEC-PL-10] The two panels under the columns of the Pipeline: « À trancher » (one question, its options and the
// field for another answer) and « Découpage » (the analysis of the task picked, its sub-tasks and what each waits for).
globalThis.window = { location: { hash: '' } };
const NOW = 1_800_000_000_000;
let tasks = [];
let decisionState = { decision: null, error: null, retry() {} };
const answers = [];
let failAnswer = null;
const stubs = {
  'store.tsx': { useStore: () => ({ tasks }) },
  'polling.tsx': { useNow: () => NOW },
  'backlog/useTaskDecision.ts': { useTaskDecision: () => decisionState },
  'pipeline/SubtasksEditor.tsx': {
    isEditable: (subtask) => subtask.status === 'todo',
    SubtasksEditor: () => h('div', { 'data-editor': 'open' }),
  },
  'backlog/decision-api.ts': {
    answerQuestion: async (id, answer, note) => {
      answers.push([id, answer, note]);
      if (failAnswer !== null) throw new Error(failAnswer);
    },
  },
};

const subtask = (id, position, over = {}) => ({
  id,
  taskId: 't1',
  position,
  title: `Sous-tâche ${position}`,
  status: 'todo',
  prerequisites: [],
  ...over,
});
const question = (over = {}) => ({
  id: 'q1',
  taskId: 't1',
  kind: 'question',
  text: 'Quel prestataire de paiement utiliser ?',
  options: [
    { label: 'Prestataire A', detail: 'Le moins cher', proposed: true },
    { label: 'Prestataire B', detail: '', proposed: false },
  ],
  status: 'open',
  createdAt: NOW - 11 * 60_000,
  ...over,
});
const analysis = (over = {}) => ({
  id: 'a1',
  trigger: 'created',
  status: 'done',
  agent: 'claude',
  model: 'Sonnet 5.5',
  verdict: 'autonomous',
  confidence: 0.9,
  result: { reasons: [], files: ['src/panier.js', 'tests/panier.test.js'] },
  createdAt: NOW - 2 * 60_000,
  startedAt: NOW - 100_000,
  finishedAt: NOW - 62_000,
  ...over,
});

const split = async (taskId) => {
  const { SplitPanel } = await createTree(stubs).load('pipeline/SplitPanel.tsx');
  return renderToStaticMarkup(h(SplitPanel, { taskId, onClose() {} })).replaceAll('<!-- -->', '');
};

test('« Découpage » asks to pick a card while no task is picked, and says when the task is gone', async () => {
  assert.match(await split(null), /<h3>Découpage<\/h3>.*Choisis une carte pour lire le découpage de sa tâche\./s);
  tasks = [];
  assert.match(await split('t1'), /Cette tâche n’existe plus\./);
});

test('« Découpage » reads the analysis, the sub-tasks with what each waits for, the chains and the plan', async () => {
  tasks = [
    { id: 't1aaaaaa', text: 'Panier : ajout, retrait et total\nLe détail', status: 'open', subtasksEditedAt: null },
  ];
  decisionState = {
    error: null,
    retry() {},
    decision: {
      analyses: [analysis()],
      subtasks: [
        subtask('s1', 1, { title: 'Ajouter un article' }),
        subtask('s2', 2, { prerequisites: [{ kind: 'question', ref: 'q1' }] }),
        subtask('s3', 3, { prerequisites: [{ kind: 'subtask', ref: 's1' }] }),
      ],
      questions: [question()],
    },
  };
  const html = await split('t1aaaaaa');
  assert.match(html, /<span class="pl-id">t1aa<\/span><span class="pl-sub2" title="Panier : ajout, retrait et total">/);
  assert.match(html, /<span class="pl-cnt">3<\/span><button[^>]*>Modifier<\/button><button[^>]*>Fermer<\/button>/);
  assert.match(html, /<dt>Analyse<\/dt><dd>[^<]*à la création[^<]*Sonnet 5\.5 · 38 s<\/dd>/);
  assert.match(html, /<dt>Résultat<\/dt><dd>3 sous-tâches · 1 question ouverte<\/dd>/);
  assert.match(
    html,
    /<dt>Fichiers prévus<\/dt><dd class="pl-mono"[^>]*>src\/panier\.js, tests\/panier\.test\.js<\/dd>/,
  );
  assert.match(html, /<dt>Sans toi<\/dt><dd>2 sous-tâches sur 3, ·1 puis ·3 ; ta réponse libère ·2<\/dd>/);
  assert.match(html, /<span class="pl-pill ok">aucun<\/span>/);
  assert.match(html, /<span class="pl-pill warn">ta réponse<\/span>/);
  assert.match(html, /<span class="pl-pill info">·1<\/span>/);
  assert.match(html, /<td class="pl-status w">Bloquée · question posée<\/td>/);
  assert.match(
    html,
    /<span class="pl-faint">Chaîne<\/span><span class="pl-link"><span><span class="pl-node">·1<\/span><\/span>/,
  );
  assert.match(html, /<p class="pl-plan"><b>Plan<\/b> ·1 puis ·3 partent sans toi\. Ta réponse libère ·2\.<\/p>/);
  assert.match(html, /Prérequis repérés à l’analyse/);
  assert.match(html, /ta réponse ou ton action.*une autre tâche ou sous-tâche.*place, quota ou heure posée/s);
});

test('« Découpage » says a failed read and offers to try again; without sub-tasks it says the task was not split', async () => {
  tasks = [{ id: 't1', text: 'Une tâche', status: 'open', subtasksEditedAt: null }];
  decisionState = { decision: null, error: 'Lecture impossible', retry() {} };
  const failed = await split('t1');
  assert.match(failed, /role="alert">Lecture impossible.*>Réessayer<\/button>/s);
  decisionState = { decision: null, error: null, retry() {} };
  assert.match(await split('t1'), /Lecture de l’analyse…/);
  decisionState = { decision: { analyses: [], subtasks: [], questions: [] }, error: null, retry() {} };
  const empty = await split('t1');
  assert.match(empty, /Aucune sous-tâche : la tâche n’a pas été découpée\./);
  assert.doesNotMatch(empty, /<dl|>Modifier<\/button>/);
});

test('« Modifier » is offered only while a sub-task can still be edited, and a splitting edited by hand says so', async () => {
  tasks = [{ id: 't1', text: 'Une tâche', status: 'open', subtasksEditedAt: Date.UTC(2027, 0, 5, 10, 0) }];
  decisionState = {
    error: null,
    retry() {},
    decision: { analyses: [analysis()], subtasks: [subtask('s1', 1, { status: 'done' })], questions: [] },
  };
  const finished = await split('t1');
  assert.doesNotMatch(finished, />Modifier<\/button>/, 'nothing left to edit');
  assert.match(finished, /Découpage modifié à la main le .* : les analyses suivantes le gardent\./);
  tasks = [{ id: 't1', text: 'Une tâche', status: 'done', subtasksEditedAt: null }];
  decisionState.decision.subtasks = [subtask('s1', 1)];
  assert.doesNotMatch(await split('t1'), />Modifier<\/button>/, 'a task that is done is not edited');
});

test('« Modifier » opens the editor of the sub-tasks in place of the table', async () => {
  tasks = [{ id: 't1', text: 'Une tâche', status: 'open', subtasksEditedAt: null }];
  decisionState = {
    error: null,
    retry() {},
    decision: { analyses: [analysis()], subtasks: [subtask('s1', 1)], questions: [] },
  };
  const { react, updates } = fakeReact();
  const { SplitPanel } = await createTree(stubs, react).load('pipeline/SplitPanel.tsx');
  const tree = expand(SplitPanel({ taskId: 't1', onClose() {} }));
  const modify = findAll(tree, (node) => node.type === 'button' && node.props.children === 'Modifier')[0];
  modify.props.onClick();
  assert.deepEqual(updates, [{ index: 0, value: true }]);
  const editing = fakeReact([true]);
  const again = await createTree(stubs, editing.react).load('pipeline/SplitPanel.tsx');
  const open = expand(again.SplitPanel({ taskId: 't1', onClose() {} }));
  assert.equal(findAll(open, (node) => node.props?.['data-editor'] === 'open').length, 1);
  assert.equal(findAll(open, (node) => node.type === 'table').length, 0);
});

const asking = (over = {}) => ({
  question: question(over),
  projectId: 'p1',
  taskTitle: 'Page de paiement\nLe détail',
  blockedSubtasks: 2,
  subtaskLabels: ['c4be·1'],
});
const row = async (item, color = '#e25c6a', selected = false) => {
  const { QuestionRow } = await createTree(stubs).load('pipeline/QuestionRow.tsx');
  return renderToStaticMarkup(h(QuestionRow, { item, color, now: NOW, selected, onPick() {} })).replaceAll(
    '<!-- -->',
    '',
  );
};

test('a question to settle: its kind, the task, what it blocks, the text, a button per option, a field for another answer', async () => {
  const html = await row(asking());
  assert.match(html, /<span class="pl-kind question">Question<\/span><span class="pl-dot" style="--c:#e25c6a"/);
  assert.match(
    html,
    /<span class="pl-id">c4be·1<\/span><span class="pl-trunc" title="Page de paiement\nLe détail">Page de paiement<\/span>/,
  );
  assert.match(html, /<span class="pl-blk" title="c4be·1">bloque 2<\/span><span class="pl-when">il y a 11 min<\/span>/);
  assert.match(html, /<p class="pl-qt">Quel prestataire de paiement utiliser \?<\/p>/);
  assert.match(
    html,
    /<button type="button" class="btn sm primary" title="Le moins cher">Prestataire A · proposé<\/button>/,
  );
  assert.match(html, /<button type="button" class="btn sm">Prestataire B<\/button>/);
  assert.match(html, /<input aria-label="Autre réponse" placeholder="Autre réponse…"/);
  assert.doesNotMatch(html, /Précision/, 'the note is typed in the inspector of the task');
  assert.match(await row(asking(), '#e25c6a', true), /^<li class="pl-q selected"/);
});

test('a confirmation or an action has no field for another answer, a question of a session says where it is typed', async () => {
  const confirm = await row(asking({ kind: 'confirm', options: [{ label: 'Lancer', detail: '', proposed: true }] }));
  assert.match(confirm, /<span class="pl-kind confirm">Confirmer<\/span>/);
  assert.doesNotMatch(confirm, /<input/);
  assert.doesNotMatch(await row(asking({ kind: 'action' })), /<input/);
  assert.match(await row(asking({ kind: 'session' })), /placeholder="Réponse à taper dans la session…"/);
  assert.match(await row(asking(), null), /style="--c:var\(--faint\)"/);
  const alone = await row({ ...asking(), blockedSubtasks: 0, subtaskLabels: [] });
  assert.doesNotMatch(alone, /bloque/);
  assert.match(alone, /<span class="pl-id">t1<\/span>/, 'a task-wide question is named by its task');
});

/** The row run as a function, hooks faked: what a click on a button and a submit of the field do. */
async function handlers(states = []) {
  const { react, updates } = fakeReact(states);
  const { QuestionRow } = await createTree(stubs, react).load('pipeline/QuestionRow.tsx');
  const picked = [];
  const tree = expand(
    QuestionRow({ item: asking(), color: undefined, now: NOW, selected: false, onPick: (id) => picked.push(id) }),
  );
  return { tree, updates, picked };
}

test('a click on an option answers with its label and no note; a click on the row picks its task', async () => {
  answers.length = 0;
  failAnswer = null;
  const { tree, picked } = await handlers();
  const button = findAll(tree, (node) => node.type === 'button' && node.props.className === 'btn sm primary')[0];
  button.props.onClick();
  await settle();
  assert.deepEqual(answers, [['q1', 'Prestataire A', '']]);
  const li = findAll(tree, (node) => node.type === 'li')[0];
  li.props.onClick();
  assert.deepEqual(picked, ['t1']);
  const group = findAll(tree, (node) => node.props?.role === 'group')[0];
  let stopped = 0;
  group.props.onClick({ stopPropagation: () => stopped++ });
  assert.equal(stopped, 1, 'a click on the buttons does not pick the task');
});

test('the other answer is sent on Enter and cleared; an empty field sends nothing; a failure is shown', async () => {
  answers.length = 0;
  failAnswer = null;
  // The cells are the field, then the two of `useAsyncAction` (busy, error), in the order the row declares them.
  const typed = await handlers(['Un autre prestataire']);
  const form = findAll(typed.tree, (node) => node.type === 'form')[0];
  form.props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(answers, [['q1', 'Un autre prestataire', '']]);
  assert.ok(
    typed.updates.some((update) => update.index === 0 && update.value === ''),
    'the field is cleared',
  );
  answers.length = 0;
  const empty = await handlers(['   ']);
  findAll(empty.tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(answers, []);
  failAnswer = 'Réponse refusée';
  const failing = await handlers();
  findAll(failing.tree, (node) => node.type === 'button' && node.props.className === 'btn sm')[0].props.onClick();
  await settle();
  assert.ok(
    failing.updates.some((update) => update.value === 'Réponse refusée'),
    'the reason is kept for the row',
  );
  const { react } = fakeReact([undefined, undefined, 'Réponse refusée']);
  const shown = await createTree(stubs, react).load('pipeline/QuestionRow.tsx');
  const withError = expand(
    shown.QuestionRow({ item: asking(), color: undefined, now: NOW, selected: false, onPick() {} }),
  );
  assert.equal(findAll(withError, (node) => node.props?.role === 'alert').length, 1, 'the error is drawn in the row');
  failAnswer = null;
});
