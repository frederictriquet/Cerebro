import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, expand, fakeReact, findAll, h, settle } from './fixtures/component-harness.mjs';

// [SPEC-PL-3] [SPEC-PL-10] The panel under the columns of the Pipeline: what the task picked asks, with what it takes to
// answer, and what the task will do.
globalThis.window = { location: { hash: '' } };
const NOW = 1_800_000_000_000;
let tasks = [];
let decisionState = { decision: null, error: null, retry() {} };
const answers = [];
let failAnswer = null;
const stubs = {
  'store.tsx': { useStore: () => ({ tasks, projects: [] }) },
  'polling.tsx': { useNow: () => NOW },
  'backlog/useTaskDecision.ts': { useTaskDecision: () => decisionState },
  'pipeline/SubtasksEditor.tsx': {
    isEditable: (subtask) => subtask.status === 'todo',
    SubtasksEditor: () => h('div', { 'data-editor': 'open' }),
  },
  'backlog/decision-api.ts': {
    askDetails: async () => {},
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

const TASK = {
  id: 't1',
  projectId: 'p1',
  text: 'Page de paiement\n\nLe **détail**',
  status: 'todo',
  subtasksEditedAt: null,
};
const REASONS = ['La clé manque.', 'Le reste est décrit.'];
const decide = (over = {}) => ({
  error: null,
  retry() {},
  decision: { analyses: [analysis({ result: { reasons: REASONS, files: [] } })], subtasks: [], questions: [], ...over },
});
const asking = (over = {}, extra = {}) => ({
  question: question(over),
  projectId: 'p1',
  taskTitle: 'Page de paiement',
  blockedSubtasks: 2,
  subtaskLabels: ['c4be·1'],
  ...extra,
});
const confirming = (over = {}) =>
  asking({
    id: 'go',
    kind: 'confirm',
    text: 'Confiance de 0,78, sous le seuil de 0,90 : lancer sans relecture ?',
    options: [
      { label: 'Lancer', detail: 'Elle part dès qu’une place est libre.', proposed: true },
      { label: 'Je m’en charge', detail: 'Cerebro n’y touche plus.', proposed: false },
    ],
    details: null,
    ...over,
  });
const clean = (html) => html.replaceAll('<!-- -->', '');

/** The panel of the task `t1`, with the open questions and the cards of « Attend ta réponse ». */
const panel = async (decisions = [], cards = [], states) => {
  const { TaskPanel } = await createTree(stubs).load('pipeline/TaskPanel.tsx');
  const props = {
    taskId: 't1',
    view: { columns: { answer: cards }, decisions },
    colors: new Map([['p1', '#e25c6a']]),
    now: NOW,
    onAct() {},
    onClose() {},
  };
  if (states === undefined) return clean(renderToStaticMarkup(h(TaskPanel, props)));
  const { react, updates } = fakeReact(states);
  const faked = await createTree(stubs, react).load('pipeline/TaskPanel.tsx');
  return { tree: expand(faked.TaskPanel(props)), updates };
};

test('[SPEC-PL-3] a confirmation is asked with what it takes to decide: the reasons, each choice, what the task will do', async () => {
  tasks = [TASK];
  decisionState = decide({
    subtasks: [
      subtask('s1', 1, { title: 'Corriger', detail: 'Lire le code', doneCriterion: 'Le test passe', confidence: 0.78 }),
    ],
    questions: [confirming().question],
  });
  const html = await panel([confirming()]);
  for (const reason of REASONS) assert.ok(html.includes(`<li>${reason}</li>`), reason);
  assert.match(html, />Lancer · proposé<\/button><span>Elle part dès qu’une place est libre\.<\/span>/);
  assert.match(html, />Je m’en charge<\/button><span>Cerebro n’y touche plus\.<\/span>/);
  assert.doesNotMatch(html, /title="Elle part/, 'read without hovering');
  assert.match(html, />Demander des détails…<\/button>/);
  assert.match(html, /<summary>Description de la tâche<\/summary>.*Le <strong>détail<\/strong>/s);
  assert.match(
    html,
    /Corriger<\/span>.*0,78.*Lire le code.*<\/details><p class="meta decision-result">Terminée quand : Le test passe/s,
  );
  assert.doesNotMatch(html, /votre validation/, 'the confirmation is not repeated under each sub-task');
  assert.doesNotMatch(html, /Chaîne|Fichiers prévus|Sans toi|Prérequis repérés/);

  const details = { status: 'done', asked: '', at: 1, text: 'Ce que tu risques.', options: ['Rien à relire', ''] };
  const explained = await panel([confirming({ details })]);
  assert.match(explained, /Ce que tu risques\./);
  assert.match(explained, /<span>Rien à relire<\/span>/);
  assert.match(explained, /<span>Cerebro n’y touche plus\.<\/span>/, 'nothing more was said of it');
  assert.doesNotMatch(explained, /La clé manque/, 'the details take the place of the reasons');
});

test('[SPEC-PL-3] a question shows its context and what each option leads to; whether to start comes after it', async () => {
  tasks = [TASK];
  decisionState = decide();
  const html = await panel([confirming(), asking({ text: 'Quel prestataire ?\n\nIl encaisse les `cartes`.' })]);
  assert.ok(html.indexOf('Quel prestataire ?') < html.indexOf('Confiance de 0,78'));
  assert.match(html, /<p>Quel prestataire \?<\/p><p>Il encaisse les <code>cartes<\/code>\.<\/p>/);
  assert.match(html, />Prestataire A · proposé<\/button><span>Le moins cher<\/span>/);
  assert.match(html, /pour c4be·1/);
  assert.match(html, /<input aria-label="Autre réponse" placeholder="Autre réponse…"/);
  assert.equal(html.split('La clé manque').length - 1, 1, 'the reasons are those of the confirmation');
});

test('an action takes its answer in words, a question of a session leads to it, an action to come takes none', async () => {
  tasks = [TASK];
  decisionState = decide();
  const action = await panel([asking({ kind: 'action', options: [] })]);
  assert.match(action, /aria-label="C’est fait, ou ce qui est demandé"/);
  const session = await panel([asking({ kind: 'session', options: [], sessionId: 's9' })]);
  assert.match(session, /placeholder="Réponse à taper dans la session…"/);
  assert.match(session, /<a class="btn sm pl-session" href="[^"]*s9">Ouvrir la session<\/a>/);
  const later = await panel([asking({ kind: 'action', options: [] }, { after: [{ label: 'ca76', title: 'Avant' }] })]);
  assert.match(later, /Possible après ca76/);
  assert.doesNotMatch(later, /<input|C’est fait|Demander des détails/);
});

test('a task that stopped says why, with its gestures; one that asks nothing has only what it does', async () => {
  tasks = [TASK];
  decisionState = decide();
  const card = {
    key: 'k',
    column: 'answer',
    taskId: 't1',
    projectId: 'p1',
    label: 't1',
    title: 'Page de paiement',
    subtask: null,
    waits: 'you',
    detail: 'Session sortie avec le code 3',
    questionId: null,
    sessionId: null,
    runId: 'r1',
    at: NOW,
  };
  const stopped = await panel([], [card]);
  assert.match(stopped, /<span class="pl-kind">Bloquée<\/span>.*Session sortie avec le code 3.*>Relancer<\/button>/s);
  assert.equal(stopped.match(/>Ouvrir/g).length, 1, 'the header opens the task, once');
  const quiet = await panel([asking({ taskId: 'other' })], [{ ...card, taskId: 'other' }]);
  assert.doesNotMatch(quiet, /class="pl-asks"/);
  assert.match(quiet, /<details class="pl-desc" open="">/, 'nothing else to read: the description is open');
  assert.match(quiet, /Aucune sous-tâche : la tâche n’a pas été découpée\./);
});

test('a failed read is said with a way to try again, a question stays answerable; a task that is gone says so', async () => {
  tasks = [TASK];
  decisionState = { decision: null, error: 'Lecture impossible', retry() {} };
  const failed = await panel([asking()]);
  assert.match(failed, /role="alert">Lecture impossible.*>Réessayer<\/button>/s);
  assert.match(failed, />Prestataire A · proposé<\/button>/);
  decisionState = { decision: null, error: null, retry() {} };
  assert.match(await panel(), /Lecture de l’analyse…/);
  tasks = [];
  assert.match(await panel(), /Cette tâche n’existe plus\./);
});

test('« Modifier » opens the editor while a sub-task can be edited, and a splitting edited by hand says so', async () => {
  tasks = [{ ...TASK, subtasksEditedAt: Date.UTC(2027, 0, 5, 10, 0) }];
  decisionState = decide({
    subtasks: [subtask('s1', 1, { status: 'done', confidence: null, doneCriterion: '', detail: '' })],
  });
  const finished = await panel();
  assert.doesNotMatch(finished, />Modifier<\/button>/);
  assert.match(finished, /Découpage modifié à la main le .* : les analyses suivantes le gardent\./);
  decisionState = decide({ subtasks: [subtask('s1', 1, { confidence: null, doneCriterion: '', detail: '' })] });
  const { tree, updates } = await panel([], [], []);
  findAll(tree, (node) => node.type === 'button' && node.props.children === 'Modifier')[0].props.onClick();
  assert.deepEqual(updates, [{ index: 0, value: true }]);
  const editing = await panel([], [], [true]);
  assert.equal(findAll(editing.tree, (node) => node.props?.['data-editor'] === 'open').length, 1);
});

/** The row run as a function, hooks faked: what a click on a button and a submit of the field do. */
async function handlers(states = []) {
  const { react, updates } = fakeReact(states);
  const { QuestionRow } = await createTree(stubs, react).load('pipeline/QuestionRow.tsx');
  const tree = expand(QuestionRow({ item: asking(), now: NOW }));
  return { tree, updates };
}

test('a click on an option answers with its label and no note', async () => {
  answers.length = 0;
  failAnswer = null;
  const { tree } = await handlers();
  const button = findAll(tree, (node) => node.type === 'button' && node.props.className === 'btn sm primary')[0];
  button.props.onClick();
  await settle();
  assert.deepEqual(answers, [['q1', 'Prestataire A', '']]);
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
  const withError = expand(shown.QuestionRow({ item: asking(), now: NOW }));
  assert.equal(findAll(withError, (node) => node.props?.role === 'alert').length, 1, 'the error is drawn in the row');
  failAnswer = null;
});

test('[SPEC-PL-3] away from the Pipeline too (home, phone), a question shows what each option leads to and can be explained', async () => {
  const { PendingQuestions } = await createTree(stubs).load('backlog/PendingQuestions.tsx');
  const item = asking({ details: null });
  const html = clean(renderToStaticMarkup(h(PendingQuestions, { pending: [item] })));
  assert.match(html, />Prestataire A \(proposé\)<\/button><p class="meta">Le moins cher<\/p>/);
  assert.match(html, />Demander des détails…<\/button>/);
  const details = { status: 'done', asked: '', at: 1, text: 'Il encaisse.', options: ['Frais fixes', ''] };
  const explained = clean(renderToStaticMarkup(h(PendingQuestions, { pending: [asking({ details })] })));
  assert.match(explained, /Il encaisse\./);
  assert.match(explained, /<p class="meta">Frais fixes<\/p>/);
});
