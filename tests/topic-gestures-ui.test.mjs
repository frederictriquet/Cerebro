import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, expand, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';
import { parseTopicTaskMade } from '../shared/topic-views.ts';

// [SPEC-TP-7] The gestures of the detail of a topic: « Résumer sur Slack », « Poser sur Slack », « Créer une tâche »,
// « Injecter dans une session… ». What each asks of the server, what it tells, and what it does when it fails.
globalThis.window = { location: { hash: '' } };
class ApiError extends Error {}

const calls = [];
const api = {
  slackFail: null,
  unsubscribeFail: null,
  taskFail: null,
  subscribeFail: null,
  made: { global: false, taskId: 'k 1', projectId: 'p1' },
};
const store = { sessions: [] };
const topicApi = {
  sendToSlack: async (id, message) => {
    calls.push(['slack', id, message]);
    if (api.slackFail !== null) throw api.slackFail;
  },
  createTaskFromTopic: async (id, text) => {
    calls.push(['task', id, text]);
    if (api.taskFail !== null) throw api.taskFail;
    return api.made;
  },
  subscribeSession: async (id, sessionId) => {
    calls.push(['subscribe', id, sessionId]);
    if (api.subscribeFail !== null) throw api.subscribeFail;
  },
  unsubscribeSession: async (id, sessionId) => {
    calls.push(['unsubscribe', id, sessionId]);
    if (api.unsubscribeFail !== null) throw api.unsubscribeFail;
  },
};
const stubs = { 'topics/topic-api.ts': topicApi, 'store.tsx': { useStore: () => store }, 'api.ts': { ApiError } };
const reset = () => {
  calls.length = 0;
  Object.assign(api, { slackFail: null, taskFail: null, subscribeFail: null, unsubscribeFail: null });
  api.made = { global: false, taskId: 'k 1', projectId: 'p1' };
  store.sessions = [];
};

const readGestures = async (states = []) => {
  const fake = fakeReact(states);
  const tree = await createTree(stubs, fake.react).load('topics/useTopicGestures.ts');
  return { gestures: tree.useTopicGestures('t1'), updates: fake.updates };
};
const values = (updates, index) => updates.filter((update) => update.index === index).map((update) => update.value);
// The states, in the order the hook asks for them: notice, error, then busy and error of each of the three actions.
const NOTICE = 0;
const ERROR = 1;

test('« Résumer sur Slack » asks for the summary of the topic and tells it went out', async () => {
  reset();
  const { gestures, updates } = await readGestures();
  assert.equal(await gestures.summarize(), true);
  assert.deepEqual(calls, [['slack', 't1', { kind: 'summary' }]]);
  assert.deepEqual(values(updates, NOTICE), [null, { text: 'Résumé envoyé en message direct sur Slack.', href: null }]);
  assert.deepEqual(values(updates, ERROR), [null]);
});

test('« Poser sur Slack » sends the question, and a refusal of the server is the error under the header', async () => {
  reset();
  const { gestures, updates } = await readGestures();
  assert.equal(await gestures.ask('Quel fuseau ?'), true);
  assert.deepEqual(calls, [['slack', 't1', { kind: 'question', question: 'Quel fuseau ?' }]]);
  assert.deepEqual(values(updates, NOTICE).at(-1), {
    text: 'Question envoyée en message direct sur Slack.',
    href: null,
  });

  reset();
  api.slackFail = new ApiError('Slack n’est pas configuré sur cette machine : rien n’a été envoyé');
  const failing = await readGestures();
  assert.equal(await failing.gestures.ask('Q'), false);
  assert.deepEqual(values(failing.updates, ERROR), [
    null,
    'Slack n’est pas configuré sur cette machine : rien n’a été envoyé',
  ]);
  assert.deepEqual(values(failing.updates, NOTICE), [null], 'nothing is told as done');

  reset();
  api.slackFail = new ApiError('Slack n’a pas reçu le message : channel_not_found');
  const summary = await readGestures();
  assert.equal(await summary.gestures.summarize(), false);
  assert.deepEqual(values(summary.updates, ERROR).at(-1), 'Slack n’a pas reçu le message : channel_not_found');
});

test('« Créer une tâche » says where the task is: linked to the topic with its address, or in the global backlog', async () => {
  reset();
  const project = await readGestures();
  assert.equal(await project.gestures.createTask('Lire le flux'), true);
  assert.deepEqual(calls, [['task', 't1', 'Lire le flux']]);
  assert.deepEqual(values(project.updates, NOTICE), [
    null,
    { text: 'Tâche créée dans le projet et liée au topic.', href: '#/p/p1/tasks/k%201' },
  ]);

  reset();
  api.made = { global: true, taskId: 'g1', projectId: null };
  const global = await readGestures();
  await global.gestures.createTask('Trancher');
  assert.deepEqual(values(global.updates, NOTICE).at(-1), { text: 'Tâche créée dans le backlog global.', href: null });

  reset();
  api.taskFail = new ApiError('Le texte doit contenir entre 1 et 20000 caractères');
  const failing = await readGestures();
  assert.equal(await failing.gestures.createTask(' '), false);
  assert.deepEqual(values(failing.updates, ERROR).at(-1), 'Le texte doit contenir entre 1 et 20000 caractères');

  // A failure that is not an Error says what was being done.
  for (const [setup, act, said] of [
    [() => (api.taskFail = 'refusé'), (gestures) => gestures.createTask('x'), 'Création de la tâche impossible'],
    [() => (api.slackFail = 'refusé'), (gestures) => gestures.summarize(), 'Envoi sur Slack impossible'],
    [() => (api.slackFail = 'refusé'), (gestures) => gestures.ask('x'), 'Envoi sur Slack impossible'],
  ]) {
    reset();
    setup();
    const bare = await readGestures();
    await act(bare.gestures);
    assert.equal(values(bare.updates, ERROR).at(-1), said);
  }
});

test('subscribing a session rejects when the server refuses, for the picker to write it, and tells it when it worked', async () => {
  reset();
  const { gestures, updates } = await readGestures();
  await gestures.subscribe('s1');
  assert.deepEqual(calls, [['subscribe', 't1', 's1']]);
  assert.deepEqual(values(updates, NOTICE), [
    null,
    { text: 'Session abonnée : elle lira la synthèse du topic à son prochain tour.', href: null },
  ]);
  api.subscribeFail = new ApiError('Un topic archivé n’a plus de session abonnée');
  await assert.rejects(gestures.subscribe('s2'), /archivé/);
  assert.equal(typeof gestures.setError, 'function');
});

test('unsubscribing a session tells it, and a refusal is the error under the header', async () => {
  reset();
  const { gestures, updates } = await readGestures();
  assert.equal(await gestures.unsubscribe('s1'), true);
  assert.deepEqual(calls, [['unsubscribe', 't1', 's1']]);
  assert.deepEqual(values(updates, NOTICE), [
    null,
    { text: 'Session désabonnée : elle ne lit plus ce topic.', href: null },
  ]);

  reset();
  api.unsubscribeFail = new ApiError('Cette session n’est pas abonnée à ce topic');
  const failing = await readGestures();
  assert.equal(await failing.gestures.unsubscribe('s1'), false);
  assert.deepEqual(values(failing.updates, ERROR).at(-1), 'Cette session n’est pas abonnée à ce topic');
  assert.deepEqual(values(failing.updates, NOTICE), [null]);

  reset();
  api.unsubscribeFail = 'refusé';
  const bare = await readGestures();
  await bare.gestures.unsubscribe('s1');
  assert.equal(values(bare.updates, ERROR).at(-1), 'Désabonnement impossible');
});

test('the gestures are busy while one of them is under way', async () => {
  reset();
  const idle = await readGestures();
  assert.equal(idle.gestures.busy, false);
  // busy of « Résumer », « Poser », « Créer »: the states after notice and error, each followed by its error.
  for (const [index, name] of [
    [2, 'summarize'],
    [4, 'ask'],
    [6, 'create'],
    [8, 'unsubscribe'],
  ]) {
    const states = [];
    states[index] = true;
    assert.equal((await readGestures(states)).gestures.busy, true, name);
  }
});

test('the parser reads what « Créer une tâche » made, and drops what does not follow the contract', () => {
  assert.deepEqual(parseTopicTaskMade({ global: false, task: { id: 'k1', projectId: 'p1' } }), {
    global: false,
    taskId: 'k1',
    projectId: 'p1',
  });
  assert.deepEqual(parseTopicTaskMade({ global: true, task: { id: 'g1', projectId: 'ignored' } }), {
    global: true,
    taskId: 'g1',
    projectId: null,
  });
  for (const bad of [null, {}, { global: 'oui', task: { id: 'k' } }, { global: false, task: {} }, { global: false }])
    assert.equal(parseTopicTaskMade(bad), null, JSON.stringify(bad));
});

test('the calls of the gestures go to the routes of the topic', async () => {
  const sent = [];
  const answer = async (path, init) => {
    sent.push([path, init?.method, init?.body]);
    return { global: false, task: { id: 'k1', projectId: 'p1' } };
  };
  const tree = await createTree({
    'api.ts': {
      ApiError,
      api: answer,
      apiParsed: async (path, parse, init) => parse(await answer(path, init)),
      apiPath: (strings, ...values) => strings.reduce((out, part, i) => `${out}${part}${values[i] ?? ''}`, ''),
    },
  }).load('topics/topic-api.ts');
  await tree.sendToSlack('t1', { kind: 'summary' });
  await tree.sendToSlack('t1', { kind: 'question', question: 'Q ?' });
  const made = await tree.createTaskFromTopic('t1', 'Lire');
  await tree.subscribeSession('t1', 's1');
  await tree.unsubscribeSession('t1', 's1');
  assert.deepEqual(made, { global: false, taskId: 'k1', projectId: 'p1' });
  assert.deepEqual(sent, [
    ['/api/topics/t1/slack', 'POST', JSON.stringify({ kind: 'summary' })],
    ['/api/topics/t1/slack', 'POST', JSON.stringify({ kind: 'question', question: 'Q ?' })],
    ['/api/topics/t1/tasks', 'POST', JSON.stringify({ text: 'Lire' })],
    ['/api/topics/t1/subscriptions', 'POST', JSON.stringify({ sessionId: 's1' })],
    ['/api/topics/t1/subscriptions', 'DELETE', JSON.stringify({ sessionId: 's1' })],
  ]);
});

// The row of gestures: the picker is replaced by a stand-in that hands its properties back.
const topic = { id: 't1', title: 'Agenda Outlook', subscribers: ['s2'] };
const session = (id, over = {}) => ({ id, title: `Session ${id}`, status: 'idle', createdAt: 1, ...over });
const rowStubs = {
  ...stubs,
  'PickerField.tsx': { PickAndConfirm: (props) => h('div', { 'data-picker': props.opener, onClick: () => props }) },
};
const mountRow = async (props, { states = [] } = {}) => {
  const fake = fakeReact(states);
  const tree = await createTree(rowStubs, fake.react).load('topics/TopicGestures.tsx');
  return { tree: expand(tree.TopicGesturesRow(props)), updates: fake.updates };
};
const gesturesProps = (over = {}) => ({
  busy: false,
  setError: () => {},
  subscribe: async () => {},
  summarize: async () => true,
  createTask: async () => true,
  ...over,
});
test('the task form of the row starts from the title of the topic, and waits for a gesture under way', async () => {
  reset();
  const open = await mountRow({ topic, hasSynthesis: true, gestures: gesturesProps() }, { states: [true] });
  assert.equal(findAll(open.tree, (node) => node.type === 'input')[0].props.value, 'Agenda Outlook');
  const busy = await mountRow(
    { topic, hasSynthesis: true, gestures: gesturesProps({ busy: true }) },
    { states: [true] },
  );
  assert.equal(findAll(busy.tree, (node) => isButton(node, 'Créer'))[0].props.disabled, true);
});

const picker = (rendered) =>
  findAll(rendered.tree, (node) => node.props?.['data-picker'] !== undefined)[0].props.onClick();

test('« Injecter dans une session… » offers the sessions that can still read a turn, the latest first, and subscribes the one picked', async () => {
  reset();
  store.sessions = [
    session('s1', { createdAt: 1 }),
    session('s2', { createdAt: 9 }),
    session('s3', { status: 'exited', createdAt: 5 }),
    session('s4', { status: 'running', createdAt: 7 }),
  ];
  const subscribed = [];
  const errors = [];
  const gestures = gesturesProps({
    subscribe: async (id) => void subscribed.push(id),
    setError: (m) => errors.push(m),
  });
  const row = await mountRow({ topic, hasSynthesis: true, gestures });
  const props = picker(row);
  assert.deepEqual(
    props.items.map((entry) => entry.id),
    ['s4', 's1'],
    'not the ended one, not the one already subscribed',
  );
  assert.equal(props.opener, 'Injecter dans une session…');
  assert.equal(props.confirmLabel, 'Abonner');
  assert.equal(props.onError, gestures.setError);
  await props.onConfirm({ id: 's4' });
  assert.deepEqual(subscribed, ['s4']);
});

test('« Résumer sur Slack » is there only for a topic that has a synthesis, and waits for a gesture under way', async () => {
  reset();
  const asked = [];
  const gestures = gesturesProps({ summarize: async () => void asked.push('summary') });
  const without = await mountRow({ topic, hasSynthesis: false, gestures });
  assert.equal(findAll(without.tree, (node) => isButton(node, 'Résumer sur Slack')).length, 0);
  const row = await mountRow({ topic, hasSynthesis: true, gestures });
  const [summary] = findAll(row.tree, (node) => isButton(node, 'Résumer sur Slack'));
  assert.equal(summary.props.disabled, false);
  summary.props.onClick();
  assert.deepEqual(asked, ['summary']);
  const busy = await mountRow({ topic, hasSynthesis: true, gestures: gesturesProps({ busy: true }) });
  const [waiting] = findAll(busy.tree, (node) => isButton(node, 'Résumer sur Slack'));
  assert.equal(waiting.props.disabled, true);
});

test('the gestures of the header are icons: their words are the tooltip and the accessible name, not the text', async () => {
  reset();
  const row = await mountRow({ topic, hasSynthesis: true, gestures: gesturesProps() });
  const [picker] = findAll(row.tree, (node) => node.props?.['data-picker'] !== undefined);
  assert.equal(picker.props['data-picker'], 'Injecter dans une session…');
  assert.ok(picker.props.onClick().openerIcon, 'the opener is given an icon');
  for (const label of ['Créer une tâche', 'Résumer sur Slack']) {
    const [gesture] = findAll(row.tree, (node) => isButton(node, label));
    assert.equal(gesture.props.title, label);
    assert.equal(gesture.props['aria-label'], label);
    assert.match(gesture.props.className, /icon-gesture/);
    assert.equal(textOf(gesture), '', `${label}: no words on the button`);
  }
});

const mountForm = async (props, { states = [] } = {}) => {
  const fake = fakeReact(states);
  const tree = await createTree(rowStubs, fake.react).load('topics/TopicGestures.tsx');
  return {
    tree: expand(
      tree.TopicTaskForm({ defaultText: 'Agenda Outlook', busy: false, onCreate: async () => true, ...props }),
    ),
    updates: fake.updates,
  };
};
const button = (tree, label) => findAll(tree, (node) => isButton(node, label))[0];

test('« Créer une tâche » opens a line of text that starts from the title of the topic', async () => {
  const closed = await mountForm({});
  button(closed.tree, 'Créer une tâche').props.onClick();
  assert.deepEqual(closed.updates, [{ index: 0, value: true }]);
  assert.equal(findAll(closed.tree, (node) => node.type === 'form').length, 0);

  const open = await mountForm({}, { states: [true] });
  const [input] = findAll(open.tree, (node) => node.type === 'input');
  assert.equal(input.props.value, 'Agenda Outlook');
  assert.equal(input.props['aria-label'], 'Texte de la tâche');
  input.props.onChange({ target: { value: 'Lire le flux' } });
  assert.deepEqual(open.updates, [{ index: 1, value: 'Lire le flux' }]);
});

test('the form creates the task with the text typed and closes only when it was created', async () => {
  const made = [];
  const submit = async (props, states) => {
    const form = await mountForm(props, { states });
    const [node] = findAll(form.tree, (candidate) => candidate.type === 'form');
    let prevented = false;
    node.props.onSubmit({ preventDefault: () => (prevented = true) });
    await settle();
    return { updates: form.updates, prevented };
  };
  const ok = await submit({ onCreate: async (text) => made.push(text) > 0 }, [true, 'Lire le flux']);
  assert.deepEqual(made, ['Lire le flux']);
  assert.equal(ok.prevented, true);
  assert.deepEqual(ok.updates, [{ index: 0, value: false }]);
  const refused = await submit({ onCreate: async () => false }, [true, 'Autre']);
  assert.deepEqual(refused.updates, [], 'the form stays open for a second try');
  made.length = 0;
  await submit({ onCreate: async (text) => made.push(text) > 0 }, [true, '   ']);
  await submit({ busy: true, onCreate: async (text) => made.push(text) > 0 }, [true, 'Texte']);
  assert.deepEqual(made, [], 'nothing is sent for an empty line or while a gesture is under way');
});

test('the buttons of the form wait for the text and for a gesture under way, and « Annuler » starts afresh', async () => {
  const empty = await mountForm({}, { states: [true, '  '] });
  assert.equal(button(empty.tree, 'Créer').props.disabled, true);
  const busy = await mountForm({ busy: true }, { states: [true, 'Texte'] });
  assert.equal(button(busy.tree, 'Créer').props.disabled, true);
  const ready = await mountForm({}, { states: [true, 'Texte'] });
  assert.equal(button(ready.tree, 'Créer').props.disabled, false);
  button(ready.tree, 'Annuler').props.onClick();
  assert.deepEqual(ready.updates, [
    { index: 0, value: false },
    { index: 1, value: 'Agenda Outlook' },
  ]);
});

// The buttons of the synthesis: on each open question and on each suggested task.
const synthesisTree = async (props) => {
  const tree = await createTree(stubs, fakeReact([]).react).load('topics/TopicSynthesis.tsx');
  return expand(tree.TopicSynthesis(props));
};
const synthesisBase = (over = {}) => ({
  topic: { id: 't1', bySource: {}, synthesis: '{}', synthesisVersion: 1, updatedAt: 1, items: 0 },
  synthesis: {
    text: '',
    decisions: [],
    facts: [],
    questions: ['Q1 ?', 'Q2 ?'],
    actions: [
      { kind: 'task', label: 'Corriger' },
      { kind: 'subscribe', label: 'Abonner la session' },
    ],
  },
  versions: [],
  held: false,
  now: 10_000_000,
  busy: false,
  onAsk: async () => true,
  onTask: async () => true,
  ...over,
});

test('each open question can be put on Slack or made a task, and a suggested task can be made one', async () => {
  const asked = [];
  const made = [];
  const rendered = await synthesisTree(
    synthesisBase({ onAsk: async (q) => asked.push(q), onTask: async (text) => made.push(text) }),
  );
  const named = (label) => findAll(rendered, (node) => node.type === 'button' && node.props['aria-label'] === label);
  named('Poser sur Slack : Q2 ?')[0].props.onClick();
  named('Créer une tâche : Q1 ?')[0].props.onClick();
  named('Créer une tâche : Corriger')[0].props.onClick();
  assert.deepEqual(asked, ['Q2 ?']);
  assert.deepEqual(made, ['Q1 ?', 'Corriger']);
  assert.equal(
    findAll(rendered, (node) => node.type === 'button' && /Abonner la session/.test(node.props['aria-label'] ?? ''))
      .length,
    0,
    'a suggested subscription has no button of its own: the header has « Injecter dans une session… »',
  );
  assert.deepEqual(
    findAll(rendered, (node) => node.type === 'button' && node.props['aria-label'] !== undefined).map(
      (node) => node.props.disabled,
    ),
    [false, false, false, false, false],
  );
});

test('the buttons of the questions and of the actions wait for a gesture under way', async () => {
  const rendered = await synthesisTree(synthesisBase({ busy: true }));
  const all = findAll(rendered, (node) => node.type === 'button' && node.props['aria-label'] !== undefined);
  assert.equal(all.length, 5);
  assert.ok(all.every((node) => node.props.disabled === true));
  const markup = renderToStaticMarkup(h('div', {}, 'x'));
  assert.doesNotMatch(markup, /select/);
});

// A button is found by its words or, for an icon, by its accessible name.
function isButton(node, label) {
  return node.type === 'button' && (textOf(node) === label || node.props?.['aria-label'] === label);
}
