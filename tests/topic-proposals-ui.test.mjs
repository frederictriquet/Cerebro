import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';
import { parseEventsMessage } from '../shared/types.ts';
import { parseTopicChoices, parseTopicProposal, parseTopicProposals } from '../shared/topic-views.ts';
import { attachChoices, proposalSamples, proposalSummary } from '../web/src/topics/proposals.ts';

// [SPEC-TP-3] [SPEC-SL-3] The proposals of topics on the phone: « Topics proposés » in « À traiter », what a card says, the
// topics it may join, and what the screen does when the server refuses or does not know the topics.
globalThis.window = { location: { hash: '' } };
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const item = (over = {}) => ({
  id: 'i1',
  source: 'prompt',
  sourceRef: null,
  projectId: null,
  sessionId: null,
  author: null,
  text: 'un texte',
  url: null,
  occurredAt: 1000,
  collectedAt: 1100,
  topicId: null,
  attachMode: null,
  score: null,
  nearestTopicId: null,
  nearestScore: null,
  lotId: null,
  ...over,
});
const proposal = (over = {}) => ({
  id: 'pr1',
  projectId: null,
  title: 'Flux agenda',
  description: 'Le flux ICS',
  itemIds: ['i1'],
  score: 0.8,
  status: 'open',
  createdAt: 5,
  notifiedAt: null,
  items: [item()],
  ...over,
});

test('the server message « topics » is read, and still ignored when it is not one', () => {
  assert.deepEqual(parseEventsMessage({ type: 'topics' }), { type: 'topics' });
  assert.equal(parseEventsMessage({ type: 'topics-inconnu' }), null);
});

test('the summary counts the items and the sources like the batch: a Slack thread is one source, a channel another', () => {
  assert.equal(proposalSummary(proposal({ items: [item()] })), '1 élément · 1 source');
  const slack = (id, over) => item({ id, source: 'slack', ...over });
  const items = [
    slack('a', { url: 'https://x/p?thread_ts=1.1', sourceRef: 'C1:1.1' }),
    slack('b', { url: 'https://x/q?thread_ts=1.1', sourceRef: 'C1:1.2' }),
    slack('c', { sourceRef: 'C2:9.9' }),
    item({ id: 'd', source: 'turn' }),
  ];
  assert.equal(proposalSummary({ items }), '4 éléments · 3 sources');
  assert.equal(proposalSummary({ items: [] }), '0 élément · 0 source');
});

test('the samples are the oldest three, on one line each, with their author and cut when long', () => {
  const items = [
    item({ id: 'd', text: 'quatrième', occurredAt: 4 }),
    item({ id: 'b', text: 'deuxième\n  ligne', occurredAt: 2, author: 'Ana' }),
    item({ id: 'a', text: 'a'.repeat(200), occurredAt: 1 }),
    item({ id: 'c', text: 'troisième', occurredAt: 3, author: 'Bob' }),
  ];
  const samples = proposalSamples({ items });
  assert.equal(samples.length, 3);
  assert.equal(samples[0], `${'a'.repeat(119)}…`);
  assert.equal(samples[1], 'Ana : deuxième ligne');
  assert.equal(samples[2], 'Bob : troisième');
});

test('a proposal may join the active topics of its project and the ones of no project; one of no project, any', () => {
  const topics = [
    { id: 't1', title: 'Du projet', projectId: 'p1', status: 'active' },
    { id: 't2', title: 'Sans projet', projectId: null, status: 'active' },
    { id: 't3', title: 'D’un autre', projectId: 'p2', status: 'active' },
    { id: 't4', title: 'Rangé', projectId: 'p1', status: 'archived' },
  ];
  const name = (id) => (id === 'p1' ? 'Alpha' : 'Beta');
  assert.deepEqual(attachChoices({ projectId: 'p1' }, topics, name), [
    { id: 't1', label: 'Du projet', detail: 'Alpha' },
    { id: 't2', label: 'Sans projet', detail: 'Sans projet' },
  ]);
  assert.deepEqual(
    attachChoices({ projectId: null }, topics, name).map((choice) => choice.id),
    ['t1', 't2', 't3'],
  );
});

test('the answers are read entry by entry: an entry that is not one is dropped, a wrong answer is refused', () => {
  const good = proposal();
  const read = parseTopicProposals([good, { id: 'x' }, null, 'texte', { ...good, id: 'pr2', status: 'inconnu' }]);
  assert.deepEqual(
    read.map((entry) => entry.id),
    ['pr1'],
  );
  assert.deepEqual(read[0], good);
  assert.deepEqual(
    parseTopicProposals([{ ...good, id: 'pr3', title: undefined }]),
    [],
    'a proposal without title is not one',
  );
  assert.equal(parseTopicProposals({ proposals: [] }), null);
  assert.deepEqual(parseTopicProposals([]), []);
  const lenient = parseTopicProposal({
    ...good,
    description: undefined,
    items: [item(), { id: 'broken' }],
    itemIds: [1, 'i1'],
  });
  assert.deepEqual([lenient.description, lenient.items.length, lenient.itemIds], ['', 1, ['i1']]);
  assert.equal(parseTopicProposal({ ...good, notifiedAt: 12 }).notifiedAt, 12);
  const sources = parseTopicProposal({ ...good, items: [item(), item({ id: 'z', source: 'inconnue' })] });
  assert.deepEqual(
    sources.items.map((entry) => entry.id),
    ['i1'],
    'an item of a source nobody knows is dropped',
  );
  const choices = parseTopicChoices({
    topics: [
      { id: 't1', title: 'Un', projectId: 'p1', status: 'active', items: 3 },
      { id: 't2' },
      { id: 't3', title: 'Trois', status: 'archived' },
    ],
    unclassified: 2,
  });
  assert.deepEqual(choices, [
    { id: 't1', title: 'Un', projectId: 'p1', status: 'active' },
    { id: 't3', title: 'Trois', projectId: null, status: 'archived' },
  ]);
  assert.equal(parseTopicChoices([]), null);
});

const calls = [];
const api = {
  proposals: [],
  topics: [],
  fail: null,
  connected: true,
};
const stubs = {
  'api.ts': { ApiError },
  'store.tsx': {
    useStore: () => ({
      connected: api.connected,
      topicsVersion: 0,
      projects: [{ id: 'p1', name: 'Alpha' }],
    }),
  },
  'topics/topic-proposals-api.ts': {
    loadProposals: async () => {
      calls.push('proposals');
      if (api.fail !== null) throw api.fail;
      return api.proposals;
    },
    loadActiveTopics: async () => {
      calls.push('topics');
      return api.topics;
    },
    createFromProposal: async (id) => calls.push(['create', id]),
    attachProposal: async (id, topicId) => calls.push(['attach', id, topicId]),
    ignoreProposal: async (id) => calls.push(['ignore', id]),
  },
};

const readHook = async ({ unmount = false } = {}) => {
  calls.length = 0;
  const fake = fakeReact([], { effects: true });
  let cleanup = () => {};
  // The effect runs at once, and the clean-up it returns is kept: it is what the page does when it goes away.
  const react = {
    ...fake.react,
    useEffect: (effect) => {
      cleanup = effect() ?? cleanup;
    },
  };
  const { useTopicProposals } = await createTree(stubs, react).load('topics/useTopicProposals.ts');
  const state = useTopicProposals();
  if (unmount) cleanup();
  await settle();
  return { state, updates: fake.updates, calls: [...calls] };
};

test('the hook reads the proposals and, only when one waits, the topics they may join', async () => {
  api.fail = null;
  api.proposals = [];
  api.topics = [{ id: 't1', title: 'Un', projectId: null, status: 'active' }];
  let read = await readHook();
  assert.deepEqual(read.calls, ['proposals']);
  assert.deepEqual(read.updates.at(-1).value, { proposals: [], topics: [], error: null });
  api.proposals = [proposal()];
  read = await readHook();
  assert.deepEqual(read.calls, ['proposals', 'topics']);
  assert.deepEqual(read.updates.at(-1).value, { proposals: [proposal()], topics: api.topics, error: null });
});

test('nothing is read while the machine is not connected, and nothing is kept once the page is gone', async () => {
  api.fail = null;
  api.proposals = [proposal()];
  api.connected = false;
  try {
    const offline = await readHook();
    assert.deepEqual([offline.calls, offline.updates], [[], []]);
  } finally {
    api.connected = true;
  }
  const gone = await readHook({ unmount: true });
  assert.deepEqual(gone.updates, [], 'the answer of a page that is gone is dropped');
  api.fail = new ApiError(500, 'Base illisible');
  const goneFailed = await readHook({ unmount: true });
  assert.deepEqual(goneFailed.updates, [], 'and so is its failure');
  api.fail = null;
});

test('a refusal is shown with what it says, a machine without topics is not an error', async () => {
  api.fail = new ApiError(500, 'Base illisible');
  let read = await readHook();
  assert.equal(read.updates.at(-1).value.error, 'Base illisible');
  api.fail = new ApiError(404, 'Route introuvable');
  read = await readHook();
  assert.deepEqual(read.updates.at(-1).value, { proposals: [], topics: [], error: null });
  // A 404 that is not the answer of the server (an error that only looks like one) is a failure like another.
  api.fail = Object.assign(new Error('Pas le serveur'), { status: 404 });
  read = await readHook();
  assert.equal(read.updates.at(-1).value.error, 'Pas le serveur');
  // A failure that says nothing gets the sentence of the screen.
  api.fail = 'rien de lisible';
  read = await readHook();
  assert.equal(read.updates.at(-1).value.error, 'Lecture des topics proposés impossible');
  api.fail = null;
});

const card = (props) => {
  const run = createTree(stubs).load('topics/TopicProposals.tsx');
  return run.then(({ TopicProposals }) => renderToStaticMarkup(h(TopicProposals, props)).replaceAll('<!-- -->', ''));
};

test('a card names the topic, what it gathers and offers « Créer », « Rattacher à… » and « Ignorer »', async () => {
  const html = await card({
    proposals: [
      proposal({
        projectId: 'p1',
        items: [
          item({ author: 'Ana', text: 'premier message' }),
          item({ id: 'i2', source: 'turn', text: 'fin de tour' }),
        ],
      }),
    ],
    topics: [{ id: 't1', title: 'Existant', projectId: null, status: 'active' }],
  });
  assert.match(html, /aria-label="Topics proposés"/);
  assert.match(html, />Flux agenda</);
  assert.match(html, /Le flux ICS/);
  assert.match(html, /2 éléments · 2 sources · Alpha/);
  assert.match(html, /Ana : premier message/);
  for (const label of ['Créer', 'Rattacher à…', 'Ignorer']) assert.ok(html.includes(`>${label}</button>`), label);
});

test('a proposal without description has no paragraph for it', async () => {
  assert.ok(
    !(await card({ proposals: [proposal({ description: '' })], topics: [] })).includes('topic-proposal-description'),
  );
  assert.ok((await card({ proposals: [proposal()], topics: [] })).includes('topic-proposal-description'));
});

// The cells of a card as `useState` hands them out: what is shown of a gesture under way or refused.
// 0: failure of « Rattacher » ; 1, 2: « Créer » busy and failure ; 3, 4: « Ignorer » busy and failure.
const shown = async (states) => {
  const fake = fakeReact(states);
  const { ProposalItem } = await createTree(stubs, fake.react).load('topics/TopicProposals.tsx');
  const tree = ProposalItem({ proposal: proposal(), topics: [], projectName: () => 'Alpha' });
  const buttons = findAll(tree, (node) => node.type === 'button');
  const alert = findAll(tree, (node) => node.props.role === 'alert');
  return {
    disabled: Object.fromEntries(buttons.map((node) => [textOf(node), node.props.disabled])),
    alert: alert.length === 0 ? null : textOf(alert[0]),
  };
};

test('a gesture under way disables the other buttons, and the first failure there is under the card', async () => {
  assert.deepEqual((await shown([])).disabled, { Créer: false, Ignorer: false });
  assert.deepEqual((await shown([null, true])).disabled, { Créer: true, Ignorer: true });
  assert.deepEqual((await shown([null, false, null, true])).disabled, { Créer: true, Ignorer: true });
  assert.equal((await shown([])).alert, null);
  assert.equal((await shown(['rattachement'])).alert, 'rattachement');
  assert.equal((await shown([null, false, 'création'])).alert, 'création');
  assert.equal((await shown([null, false, null, false, 'ignorance'])).alert, 'ignorance');
  assert.equal((await shown(['rattachement', false, 'création', false, 'ignorance'])).alert, 'création');
  assert.equal((await shown(['rattachement', false, null, false, 'ignorance'])).alert, 'ignorance');
});

test('without a topic to join, « Rattacher à… » is not offered; the other two stay', async () => {
  const html = await card({ proposals: [proposal()], topics: [] });
  assert.ok(!html.includes('Rattacher à…'));
  assert.ok(html.includes('>Créer</button>') && html.includes('>Ignorer</button>'));
});

const todo = async (state, session = []) => {
  const tree = createTree({
    ...stubs,
    'store.tsx': {
      useStore: () => ({ sessions: session, hasData: true, questions: [], questionsError: null, projects: [] }),
    },
    'topics/useTopicProposals.ts': { useTopicProposals: () => state },
    'backlog/PendingQuestions.tsx': { PendingQuestions: () => null },
    'mobile/SessionCard.tsx': { SessionCard: () => null },
  });
  const { TodoTab } = await tree.load('mobile/TodoTab.tsx');
  return renderToStaticMarkup(h(TodoTab)).replaceAll('<!-- -->', '');
};

test('« À traiter » of the phone lists the proposals under « Topics proposés », and says « Rien à traiter » without any', async () => {
  const empty = await todo({ proposals: [], topics: [], error: null });
  assert.match(empty, /Rien à traiter\./);
  const html = await todo({ proposals: [proposal()], topics: [], error: null });
  assert.match(html, /<h3[^>]*>Topics proposés<\/h3>/);
  assert.match(html, />Flux agenda</);
  assert.ok(!html.includes('Rien à traiter'));
});

test('the proposals are read even while the page waits for its data, so that the hooks keep their order', async () => {
  let reads = 0;
  const tree = createTree({
    ...stubs,
    'store.tsx': { useStore: () => ({ sessions: [], hasData: false, questions: [], questionsError: null }) },
    'topics/useTopicProposals.ts': {
      useTopicProposals: () => {
        reads++;
        return { proposals: [], topics: [], error: null };
      },
    },
    'backlog/PendingQuestions.tsx': { PendingQuestions: () => null },
    'mobile/SessionCard.tsx': { SessionCard: () => null },
  });
  const { TodoTab } = await tree.load('mobile/TodoTab.tsx');
  assert.match(renderToStaticMarkup(h(TodoTab)), /Chargement…/);
  assert.equal(reads, 1);
});

test('a proposal list that could not be read is shown in « À traiter » instead of an empty page', async () => {
  const html = await todo({ proposals: [], topics: [], error: 'Lecture des topics proposés impossible' });
  assert.match(html, /role="alert"[^>]*>Lecture des topics proposés impossible</);
  assert.ok(!html.includes('Rien à traiter'));
});

// The gestures of a card, run as a function so that its handlers can be called.
const gestures = async (props = {}) => {
  calls.length = 0;
  const fake = fakeReact();
  const { ProposalItem } = await createTree(stubs, fake.react).load('topics/TopicProposals.tsx');
  const tree = ProposalItem({
    proposal: proposal({ id: 'pr9' }),
    topics: [{ id: 't1', title: 'Existant', projectId: null, status: 'active' }],
    projectName: () => 'Alpha',
    ...props,
  });
  const press = (label) => findAll(tree, (node) => node.type === 'button' && textOf(node) === label)[0].props.onClick;
  const attach = findAll(tree, (node) => node.props.opener === 'Rattacher à…')[0].props;
  return { press, attach, updates: fake.updates };
};

test('« Créer » and « Ignorer » settle this proposal; « Rattacher à… » joins the topic that was picked', async () => {
  let g = await gestures();
  g.press('Créer')();
  await settle();
  assert.deepEqual(calls, [['create', 'pr9']]);
  g = await gestures();
  g.press('Ignorer')();
  await settle();
  assert.deepEqual(calls, [['ignore', 'pr9']]);
  g = await gestures();
  await g.attach.onConfirm({ id: 't1' });
  assert.deepEqual(calls, [['attach', 'pr9', 't1']]);
});

test('a gesture the server refuses shows what it said on the card', async () => {
  const refused = (name) => async () => {
    throw new Error(`${name} refusé`);
  };
  const original = { ...stubs['topics/topic-proposals-api.ts'] };
  Object.assign(stubs['topics/topic-proposals-api.ts'], {
    createFromProposal: refused('Création'),
    ignoreProposal: refused('Ignorance'),
  });
  try {
    let g = await gestures();
    g.press('Créer')();
    await settle();
    assert.ok(g.updates.some((update) => update.value === 'Création refusé'));
    g = await gestures();
    g.press('Ignorer')();
    await settle();
    assert.ok(g.updates.some((update) => update.value === 'Ignorance refusé'));
  } finally {
    Object.assign(stubs['topics/topic-proposals-api.ts'], original);
  }
});
