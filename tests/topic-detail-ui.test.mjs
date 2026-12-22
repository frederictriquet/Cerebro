import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, expand, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';
import { parseSynthesisVersions, parseTopicItemsPage } from '../shared/topic-views.ts';
import { formatDateTime } from '../web/src/format.ts';

// [SPEC-TP-7] The detail of a topic: what its header, synthesis, versions and chronology say, what it asks of the
// server, and what happens when a read or a click fails.
globalThis.window = { location: { hash: '' } };
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const NOW = 10_000_000;
const calls = [];
const api = {
  versions: [],
  page: { items: [], next: null },
  fail: null,
  seenFail: null,
  followFail: null,
  slackFail: null,
  taskFail: null,
  subscribeFail: null,
  made: { global: false, taskId: 'k1', projectId: 'p1' },
};
const store = { connected: true, topicsVersion: 0, sessions: [], projects: [] };
const settings = { view: null };
const stubs = {
  'store.tsx': { useStore: () => store },
  'api.ts': { ApiError },
  'topics/useTopicSettings.ts': { useTopicSettings: () => settings },
  'topics/topic-api.ts': {
    loadTopicVersions: async (id) => {
      calls.push(['versions', id]);
      if (api.fail !== null) throw api.fail;
      return api.versions;
    },
    loadTopicItems: async (id, query) => {
      calls.push(['items', id, query]);
      if (api.fail !== null) throw api.fail;
      return api.page;
    },
    markTopicSeen: async (id) => {
      calls.push(['seen', id]);
      if (api.seenFail !== null) throw api.seenFail;
    },
    setTopicFollowed: async (id, followed) => {
      calls.push(['follow', id, followed]);
      if (api.followFail !== null) throw api.followFail;
    },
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
  },
};

const topic = (over = {}) => ({
  id: 't1',
  slug: 't-1',
  projectId: 'p1',
  title: 'Agenda Outlook',
  description: '',
  keywords: [],
  threshold: 0.75,
  status: 'active',
  followed: true,
  seenAt: 5000,
  mergedInto: null,
  synthesis: null,
  synthesisVersion: 0,
  accepts: [],
  createdAt: 1,
  updatedAt: 2,
  lastContributionAt: NOW - 60_000,
  sources: [],
  items: 4,
  unseen: 0,
  bySource: { slack: 3, turn: 1 },
  subscribers: [],
  ...over,
});
const item = (over = {}) => ({
  id: 'i1',
  source: 'slack',
  sourceRef: null,
  projectId: null,
  sessionId: null,
  author: 'Ana',
  text: 'un texte',
  url: null,
  occurredAt: 1_000_000,
  collectedAt: 9000,
  topicId: 't1',
  attachMode: null,
  score: null,
  nearestTopicId: null,
  nearestScore: null,
  lotId: null,
  ...over,
});
const version = (over = {}) => ({
  topicId: 't1',
  version: 2,
  added: [],
  contributions: 4,
  createdAt: NOW - 120_000,
  ...over,
});
const synthesis = (over = {}) => ({
  text: 'Le chantier ajoute des tâches planifiées.',
  decisions: [{ id: 'D1', date: '2026-12-18', statement: 'Lecture seule', itemIds: ['i1', 'i2'] }],
  questions: ['Que faire du changement d’heure ?'],
  facts: [{ label: 'CI', text: '2 échecs', itemIds: ['i3'] }],
  actions: [{ kind: 'task', label: 'Corriger le test' }],
  ...over,
});

const reset = () => {
  calls.length = 0;
  Object.assign(api, {
    versions: [],
    page: { items: [], next: null },
    fail: null,
    seenFail: null,
    followFail: null,
    slackFail: null,
    taskFail: null,
    subscribeFail: null,
    made: { global: false, taskId: 'k1', projectId: 'p1' },
  });
  Object.assign(store, { connected: true, topicsVersion: 0, sessions: [], projects: [] });
  settings.view = null;
  gesturesStub.value = quietGestures;
};

const model = await createTree(stubs).load('topics/topic-detail-model.ts');

test('the filters of the chronology are the five sources of the spec after « Tout »', () => {
  assert.deepEqual(
    model.TIMELINE_FILTERS.map((entry) => [entry.value, entry.label]),
    [
      ['all', 'Tout'],
      ['slack', 'Slack'],
      ['ci', 'CI'],
      ['prompt', 'Prompts'],
      ['meeting', 'Réunions'],
      ['turn', 'Sessions'],
    ],
  );
  assert.equal(model.TIMELINE_PAGE, 50);
});

test('the synthesis of a topic is read from what it stores, and a text that no longer reads is none', () => {
  assert.equal(model.synthesisOf(topic()), null);
  assert.equal(model.synthesisOf(topic({ synthesis: '{broken' })), null);
  assert.equal(model.synthesisOf(topic({ synthesis: JSON.stringify(synthesis()) })).decisions[0].id, 'D1');
});

test('the line of the synthesis says its age and what it read, or that there is none yet', () => {
  const withText = topic({ synthesis: '{}' });
  assert.equal(model.synthesisLine(topic(), [version()], NOW), 'pas encore de synthèse');
  assert.equal(model.synthesisLine(withText, null, NOW), '', 'nothing to say while the versions are read');
  assert.equal(model.synthesisLine(withText, [], NOW), '');
  assert.equal(
    model.synthesisLine(withText, [version(), version({ version: 1, createdAt: 1 })], NOW),
    'mise à jour il y a 2 min · 4 contributions intégrées',
  );
  assert.equal(
    model.synthesisLine(withText, [version({ contributions: 1 })], NOW),
    'mise à jour il y a 2 min · 1 contribution intégrée',
  );
});

test('a version says what it added and how many contributions it had read', () => {
  const added = [
    { kind: 'decision', ref: 'D5', text: 'x' },
    { kind: 'fact', ref: 'flux ICS 403', text: 'y' },
  ];
  assert.equal(model.versionLine({ added, contributions: 2 }), '+ D5, fait « flux ICS 403 » · 2 contributions');
  assert.equal(model.versionLine({ added: [added[0]], contributions: 1 }), '+ D5 · 1 contribution');
  assert.equal(model.versionLine({ added: [], contributions: 3 }), 'texte mis à jour · 3 contributions');
  assert.match(model.versionDate(version()), /^\d{1,2} [^,]+, \d{2}:\d{2}$/);
});

test('a contribution shows the decisions and the facts of the synthesis that rest on it', () => {
  const read = synthesis();
  assert.deepEqual(model.itemMarks(read, 'i1'), ['D1']);
  assert.deepEqual(model.itemMarks(read, 'i3'), ['fait : CI']);
  assert.deepEqual(model.itemMarks(read, 'nobody'), []);
  assert.deepEqual(model.itemMarks(null, 'i1'), []);
  const both = synthesis({ facts: [{ label: 'CI', text: '2 échecs', itemIds: ['i1'] }] });
  assert.deepEqual(model.itemMarks(both, 'i1'), ['D1', 'fait : CI'], 'decisions first, then facts');
});

test('a contribution is new when it was collected after the last visit, and all are new for a topic never opened', () => {
  assert.equal(model.isNewItem({ collectedAt: 6000 }, 5000), true);
  assert.equal(model.isNewItem({ collectedAt: 5000 }, 5000), false, 'at the very moment of the visit it was seen');
  assert.equal(model.isNewItem({ collectedAt: 4000 }, 5000), false);
  assert.equal(model.isNewItem({ collectedAt: 1 }, null), true);
});

test('only a web address becomes a link, and the subscribers are counted', () => {
  assert.equal(model.safeUrl({ url: 'https://exemple.test/a' }), 'https://exemple.test/a');
  assert.equal(model.safeUrl({ url: 'HTTP://exemple.test/a' }), 'HTTP://exemple.test/a');
  assert.equal(model.safeUrl({ url: 'javascript:alert(1)' }), null);
  assert.equal(model.safeUrl({ url: ' https://exemple.test' }), null);
  assert.equal(model.safeUrl({ url: 'data:text/html,x' }), null);
  assert.equal(model.safeUrl({ url: null }), null);
  assert.equal(model.subscribersLine(0), 'aucune session abonnée');
  assert.equal(model.subscribersLine(1), '1 session abonnée');
  assert.equal(model.subscribersLine(3), '3 sessions abonnées');
});

test('a page of the chronology and the versions are read, and what does not follow the contract is dropped', () => {
  const page = parseTopicItemsPage({ items: [item(), { id: 'broken' }], next: '12.3' });
  assert.deepEqual([page.items.map((entry) => entry.id), page.next], [['i1'], '12.3']);
  assert.equal(parseTopicItemsPage({ items: [], next: null }).next, null);
  for (const refused of [null, [], {}, { items: 'x', next: null }, { items: [], next: 4 }, { items: [] }])
    assert.equal(parseTopicItemsPage(refused), null, JSON.stringify(refused));
  const versions = parseSynthesisVersions([
    {
      ...version(),
      added: [
        { kind: 'decision', ref: 'D1', text: 'a' },
        { kind: 'oops', ref: 'x', text: 'b' },
        { kind: 'fact', ref: 'f' },
        { kind: 'fact', text: 'sans référence' },
        { kind: 'fact', ref: 'f2', text: 'c' },
      ],
    },
    { ...version(), createdAt: undefined },
    { ...version(), topicId: undefined },
    { ...version(), version: 'x' },
    { ...version(), contributions: undefined },
    null,
  ]);
  assert.equal(versions.length, 1);
  assert.deepEqual(versions[0].added, [
    { kind: 'decision', ref: 'D1', text: 'a' },
    { kind: 'fact', ref: 'f2', text: 'c' },
  ]);
  assert.deepEqual(parseSynthesisVersions({ ...version(), added: 'x' }), null);
  assert.deepEqual(parseSynthesisVersions([{ ...version(), added: 'x' }])[0].added, []);
  assert.equal(parseSynthesisVersions(null), null);
});

test('the calls of the detail go to the routes of the topic, with the filter and the cursor in the query', async () => {
  const sent = [];
  const answer = async (path, init) => {
    sent.push([path, init]);
    return null;
  };
  const tree = await createTree({
    'api.ts': {
      ApiError,
      api: answer,
      apiParsed: answer,
      apiPath: (strings, ...values) => strings.reduce((out, part, i) => `${out}${part}${values[i] ?? ''}`, ''),
    },
  }).load('topics/topic-api.ts');
  await tree.loadTopicVersions('t1');
  await tree.loadTopicItems('t1', { source: null, before: null, limit: 50 });
  await tree.loadTopicItems('t1', { source: 'ci', before: '12.3', limit: 200 });
  await tree.markTopicSeen('t1');
  await tree.setTopicFollowed('t1', false);
  assert.deepEqual(
    sent.map(([path, init]) => [path, init?.method, init?.body]),
    [
      ['/api/topics/t1/versions', undefined, undefined],
      ['/api/topics/t1/items?limit=50', undefined, undefined],
      ['/api/topics/t1/items?limit=200&source=ci&before=12.3', undefined, undefined],
      ['/api/topics/t1/seen', 'POST', undefined],
      ['/api/topics/t1', 'PATCH', JSON.stringify({ followed: false })],
    ],
  );
});

const effectDeps = [];
const readHook = async (source, { connected = true, unmount = false, states = [], later = null } = {}) => {
  calls.length = 0;
  store.connected = connected;
  const fake = fakeReact(states, { effects: true });
  let cleanup = () => {};
  const react = {
    ...fake.react,
    // `later`: the state the hook holds when a read ends, to tell a read that comes after the filter changed.
    useState: (initial) => {
      const [value, set] = fake.react.useState(initial);
      return [value, (next) => set(typeof next === 'function' && later !== null ? next(later) : next)];
    },
    useEffect: (effect, deps) => {
      effectDeps.push(deps);
      cleanup = effect() ?? cleanup;
    },
  };
  const tree = await createTree(stubs, react).load('topics/useTopicDetail.ts');
  const state = tree.useTopicDetail('t1', source);
  if (unmount) cleanup();
  await settle();
  store.connected = true;
  return { state, updates: fake.updates };
};
const NONE = { versions: null, items: [], next: null, source: null, loaded: false, error: null };

test('the hook reads the versions and a page of the chronology once connected, for the filter asked', async () => {
  reset();
  api.versions = [version()];
  api.page = { items: [item()], next: '9.1' };
  const read = await readHook('ci');
  assert.deepEqual(calls, [
    ['versions', 't1'],
    ['items', 't1', { source: 'ci', before: null, limit: 50 }],
  ]);
  assert.deepEqual(read.updates.at(-1).value, {
    versions: [version()],
    items: [item()],
    next: '9.1',
    source: 'ci',
    loaded: true,
    error: null,
  });
  assert.deepEqual(
    effectDeps.at(-1),
    [true, 0, 't1', 'ci'],
    'read again when connected, when topics change, when the topic or the filter does',
  );
  const none = await readHook(null, { connected: false });
  assert.deepEqual([calls, none.updates], [[], []], 'nothing is read while the machine is not connected');
  assert.equal(none.state.loaded, false);
});

test('a read again asks for as many items as were showing, up to the page maximum', async () => {
  reset();
  const showing = (count) => [
    { ...NONE, source: null, loaded: true, items: Array.from({ length: count }, (_, i) => item({ id: `i${i}` })) },
  ];
  const limitFor = async (count) => {
    await readHook(null, { states: showing(count) });
    return calls.find((call) => call[0] === 'items')[2].limit;
  };
  assert.equal(await limitFor(10), 50, 'a page at least');
  assert.equal(await limitFor(120), 120);
  assert.equal(await limitFor(500), 200, 'at most a page of 200');
  await readHook('slack', { states: showing(120) });
  assert.equal(calls.find((call) => call[0] === 'items')[2].limit, 50, 'another filter starts from a page');
});

test('a failed read keeps what was read and says what failed; a topic that is gone says it too', async () => {
  reset();
  api.fail = new ApiError(500, 'Base illisible');
  const kept = await readHook(null, { states: [{ ...NONE, loaded: true, items: [item()], versions: [version()] }] });
  assert.deepEqual(kept.updates.at(-1).value, {
    ...NONE,
    loaded: true,
    items: [item()],
    versions: [version()],
    error: 'Base illisible',
  });
  api.fail = new ApiError(404, 'Topic introuvable');
  const gone = await readHook(null);
  assert.equal(gone.updates.at(-1).value.error, 'Topic introuvable');
  api.fail = 'plain';
  assert.equal((await readHook(null)).updates.at(-1).value.error, 'Lecture du topic impossible');
});

test('a read that ends after the owner left is dropped', async () => {
  reset();
  api.page = { items: [item()], next: null };
  const read = await readHook(null, { unmount: true });
  assert.deepEqual(read.updates, []);
  api.fail = new ApiError(500, 'Base illisible');
  assert.deepEqual((await readHook(null, { unmount: true })).updates, []);
});

test('another filter shows nothing until it is read, and the older page is appended without doubles', async () => {
  reset();
  const states = [{ ...NONE, source: 'slack', loaded: true, items: [item({ id: 'a' })], next: '5.1' }];
  const other = await readHook('ci', { states });
  assert.deepEqual([other.state.items, other.state.next, other.state.loaded], [[], null, false]);
  api.page = { items: [item({ id: 'a' }), item({ id: 'b' })], next: null };
  const same = await readHook('slack', { states });
  assert.deepEqual(
    [same.state.items.map((entry) => entry.id), same.state.next, same.state.loaded],
    [['a'], '5.1', true],
  );
  calls.length = 0;
  await same.state.loadMore();
  assert.deepEqual(calls, [['items', 't1', { source: 'slack', before: '5.1', limit: 50 }]]);
  assert.deepEqual(
    same.updates.at(-1).value.items.map((entry) => entry.id),
    ['a', 'b'],
  );
  assert.equal(same.updates.at(-1).value.next, null);
  calls.length = 0;
  await other.state.loadMore();
  assert.deepEqual(calls, [], 'nothing to read after the end of the chronology');
  const moved = { ...NONE, source: 'ci', loaded: true, items: [item({ id: 'z' })], next: 'x' };
  const stale = await readHook('slack', { states, later: moved });
  api.page = { items: [item({ id: 'old' })], next: null };
  await stale.state.loadMore();
  assert.deepEqual(stale.updates.at(-1).value, moved, 'a page that comes after the filter changed is not appended');
});

const mount = async (file, name, props, { states = [], effects = false } = {}) => {
  const fake = fakeReact(states, { effects });
  const tree = await createTree(stubs, fake.react).load(file);
  return { tree: expand(tree[name](props)), updates: fake.updates };
};
const detailStub = { value: null };
const gesturesStub = { value: null };
const quietGestures = { notice: null, error: null, busy: false, ask: async () => true, createTask: async () => true };
const detailArgs = [];
const detailStubs = {
  ...stubs,
  'topics/useTopicDetail.ts': {
    useTopicDetail: (id, source) => {
      detailArgs.push([id, source]);
      return detailStub.value;
    },
  },
  'topics/TopicSynthesis.tsx': {
    TopicSynthesis: (props) =>
      h('div', {
        'data-synthesis': props.synthesis === null ? 'none' : props.synthesis.text,
        'data-versions': String(props.versions?.length ?? 'null'),
        'data-held': String(props.held),
        'data-busy': String(props.busy),
        onClick: () => props,
      }),
  },
  'topics/useTopicGestures.ts': { useTopicGestures: () => gesturesStub.value },
  'topics/TopicLinks.tsx': {
    TopicLinks: (props) =>
      h('div', {
        'data-links': props.topic.id,
        'data-inject': String(props.injectNews),
        'data-versions': String(props.versions?.length ?? 'null'),
        onClick: () => props,
      }),
  },
  'topics/TopicFeed.tsx': {
    TopicFeed: (props) =>
      h('div', {
        'data-feed': props.topic.id,
        'data-keep': String(props.keepDays),
        'data-archive': String(props.archiveDays),
        'data-now': String(props.now),
      }),
  },
  'topics/TopicHistory.tsx': {
    TopicHistory: (props) =>
      h('div', {
        'data-history': props.topic.id,
        'data-others': String(props.others.length),
        'data-versions': String(props.versions?.length ?? 'null'),
      }),
  },
  'topics/TopicGestures.tsx': {
    TopicGesturesRow: (props) => h('div', { 'data-gestures': String(props.hasSynthesis), onClick: () => props }),
  },
  'topics/TopicTimeline.tsx': {
    TopicTimeline: (props) =>
      h('div', {
        'data-timeline': String(props.items.length),
        'data-more': String(props.hasMore),
        'data-opened': String(props.openedSeenAt),
        onClick: () => props,
      }),
  },
};
const detailDefaults = { versions: null, items: [], next: null, loaded: true, error: null, loadMore: async () => {} };
const detailDeps = [];
const mountDetail = async (props, { states = [], connected = true, unmount = false } = {}) => {
  calls.length = 0;
  store.connected = connected;
  const fake = fakeReact(states, { effects: true });
  let cleanup = () => {};
  const react = {
    ...fake.react,
    useEffect: (effect, deps) => {
      detailDeps.push(deps);
      cleanup = effect() ?? cleanup;
    },
  };
  const tree = await createTree(detailStubs, react).load('topics/TopicDetail.tsx');
  const rendered = expand(
    tree.TopicDetail({ projectName: () => 'Atelier', allTopics: [], now: NOW, topic: topic(), ...props }),
  );
  if (unmount) cleanup();
  await settle();
  store.connected = true;
  return { tree: rendered, updates: fake.updates };
};
const tabs = (mounted) => findAll(mounted.tree, (node) => node.props?.['aria-label'] === 'Inspecteur du topic')[0];
const part2 = (mounted) =>
  findAll(mounted.tree, (node) => node.props?.['data-synthesis'] !== undefined)[0].props.onClick();
const buttons = (tree, label) => findAll(tree, (node) => isButton(node, label));

test('[SPEC-TP-7] a decision is dated by day and month, the full date in its tooltip; anything but a date stays as it is', () => {
  assert.equal(model.decisionDay('2026-12-18'), '18/12');
  assert.equal(model.decisionDay('2027-01-05'), '05/01');
  assert.equal(model.decisionDay('hier'), 'hier');
  assert.equal(model.decisionDay('2026-12-18T10:00'), '2026-12-18T10:00');
});

test('the gestures stand in the header, between the title and the button to follow', async () => {
  reset();
  detailStub.value = { ...detailDefaults };
  gesturesStub.value = quietGestures;
  const mounted = await mountDetail({});
  const [head] = findAll(mounted.tree, (node) => node.type === 'header');
  const kids = [].concat(head.props.children).flat();
  const gestures = kids.findIndex((node) => node?.props?.['data-gestures'] !== undefined);
  const follow = kids.findIndex((node) => node?.type === 'button' && /suivre/i.test(textOf(node)));
  assert.ok(gestures > 0, 'the gestures row is a child of the header');
  assert.ok(follow > gestures, 'the button to follow comes after the gestures');
});

test('the detail is a header over two columns, then the synthesis, the chronology and the panel of the links in this order', async () => {
  reset();
  detailStub.value = { ...detailDefaults };
  gesturesStub.value = quietGestures;
  const mounted = await mountDetail({});
  const [top] = findAll(mounted.tree, (node) => node.props?.className === 'topic-detail-top');
  assert.equal(findAll(top, (node) => node.type === 'header').length, 1, 'the header is in the top block');
  const [cols] = findAll(mounted.tree, (node) => node.props?.className === 'topic-detail-cols');
  const names = [cols.props.children]
    .flat()
    .map((child) =>
      child.props['data-synthesis'] !== undefined
        ? 'synthesis'
        : child.props['data-timeline'] !== undefined
          ? 'timeline'
          : child.props.className,
    );
  assert.deepEqual(names, ['synthesis', 'timeline', 'topic-inspector']);
  const [panel] = findAll(cols, (node) => node.props?.className === 'topic-inspector');
  const [body] = findAll(panel, (node) => node.props?.className === 'topic-inspector-body');
  assert.equal(findAll(body, (node) => node.props?.['data-links'] !== undefined).length, 1, 'the tab is in the body');
  assert.equal(findAll(body, (node) => node.props?.['aria-label'] === 'Inspecteur du topic').length, 0);
});

test('the header of a topic names its project, its sessions and the way to follow it or not', async () => {
  reset();
  detailStub.value = { ...detailDefaults };
  gesturesStub.value = quietGestures;
  const header = await mountDetail({ topic: topic({ subscribers: ['a', 'b'] }) });
  const text = textOf(findAll(header.tree, (node) => node.type === 'header')[0]);
  assert.match(text, /Agenda Outlook/);
  assert.match(text, /Atelier/);
  assert.match(text, /2 sessions abonnées/);
  assert.doesNotMatch(text, /Archivé/);
  assert.equal(buttons(header.tree, 'Ne plus suivre').length, 1);
  const bare = await mountDetail({ topic: topic({ projectId: null, status: 'archived', followed: false }) });
  const bareText = textOf(findAll(bare.tree, (node) => node.type === 'header')[0]);
  assert.match(bareText, /Sans projet/);
  assert.match(bareText, /Archivé/);
  assert.match(bareText, /aucune session abonnée/);
  assert.equal(buttons(bare.tree, 'Suivre').length, 1);
  assert.deepEqual(
    findAll(bare.tree, (node) => node.props?.['aria-label'] === 'Sessions abonnées'),
    [],
  );
});

test('the header names the sessions subscribed, links the ones that still exist, and says the others are gone', async () => {
  reset();
  detailStub.value = { ...detailDefaults };
  gesturesStub.value = quietGestures;
  store.sessions = [
    { id: 'a b', title: 'Refonte agenda', status: 'idle', createdAt: 1 },
    { id: 'c', title: '[CEREBRO_EPIC_STEP] Étape de l’epic « Agenda »', status: 'idle', createdAt: 2 },
  ];
  const named = await mountDetail({ topic: topic({ subscribers: ['a b', 'c', 'gone'] }) });
  const list = findAll(named.tree, (node) => node.props?.['aria-label'] === 'Sessions abonnées')[0];
  assert.deepEqual(
    findAll(list, (node) => node.type === 'li').map((node) => textOf(node)),
    ['Refonte agenda', 'Étape de l’epic « Agenda »', 'Session terminée ou supprimée'],
  );
  assert.deepEqual(
    findAll(list, (node) => node.type === 'a').map((node) => node.props.href),
    ['#/s/a%20b', '#/s/c'],
    'only a session that is still there has a page',
  );
});

test('what a gesture did is told under the header, with the link to what it made, and what stopped it is an alert', async () => {
  reset();
  detailStub.value = { ...detailDefaults };
  gesturesStub.value = {
    ...quietGestures,
    notice: { text: 'Tâche créée dans le projet et liée au topic.', href: '/p/p1/tasks/k 1' },
  };
  const made = await mountDetail({});
  const status = findAll(made.tree, (node) => node.props?.role === 'status')[0];
  assert.match(textOf(status), /^Tâche créée dans le projet et liée au topic\. Ouvrir la tâche$/);
  assert.deepEqual(
    findAll(status, (node) => node.type === 'a').map((node) => node.props.href),
    ['#/p/p1/tasks/k 1'],
  );
  gesturesStub.value = { ...quietGestures, notice: { text: 'Résumé envoyé en message direct sur Slack.', href: null } };
  const sent = await mountDetail({});
  assert.equal(findAll(sent.tree, (node) => node.type === 'a').length, 0);
  assert.equal(
    textOf(findAll(sent.tree, (node) => node.props?.role === 'status')[0]),
    'Résumé envoyé en message direct sur Slack.',
  );
  gesturesStub.value = { ...quietGestures, error: 'Slack n’est pas configuré sur cette machine : rien n’a été envoyé' };
  const failed = await mountDetail({});
  assert.deepEqual(
    findAll(failed.tree, (node) => node.props?.role === 'alert').map((node) => textOf(node)),
    ['Slack n’est pas configuré sur cette machine : rien n’a été envoyé'],
  );
  assert.deepEqual(
    findAll(failed.tree, (node) => node.props?.role === 'status'),
    [],
  );
});

test('« Ne plus suivre » and « Suivre » ask the server for the opposite of what the topic is', async () => {
  reset();
  detailStub.value = { ...detailDefaults };
  const following = await mountDetail({ topic: topic({ followed: true }) });
  calls.length = 0;
  buttons(following.tree, 'Ne plus suivre')[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [['follow', 't1', false]]);
  const not = await mountDetail({ topic: topic({ followed: false }) });
  calls.length = 0;
  buttons(not.tree, 'Suivre')[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [['follow', 't1', true]]);
  api.followFail = new ApiError(500, 'Base illisible');
  const failing = await mountDetail({ topic: topic({ followed: false }) });
  buttons(failing.tree, 'Suivre')[0].props.onClick();
  await settle();
  assert.ok(failing.updates.some((update) => update.value === 'Base illisible'));
  api.followFail = 'plain';
  const plain = await mountDetail({ topic: topic({ followed: false }) });
  buttons(plain.tree, 'Suivre')[0].props.onClick();
  await settle();
  assert.ok(plain.updates.some((update) => update.value === 'Impossible de suivre le topic'));
  const plainNot = await mountDetail({ topic: topic({ followed: true }) });
  buttons(plainNot.tree, 'Ne plus suivre')[0].props.onClick();
  await settle();
  assert.ok(plainNot.updates.some((update) => update.value === 'Impossible de ne plus suivre le topic'));
  const told = await mountDetail(
    {},
    { states: [undefined, undefined, undefined, false, 'Impossible de suivre le topic'] },
  );
  assert.deepEqual(
    findAll(told.tree, (node) => node.props?.role === 'alert').map((node) => textOf(node)),
    ['Impossible de suivre le topic'],
  );
  const busy = await mountDetail(
    { topic: topic({ followed: true }) },
    { states: [undefined, undefined, undefined, true] },
  );
  assert.ok(buttons(busy.tree, 'Ne plus suivre')[0].props.disabled);
});

test('opening a topic marks it seen once, and a failure to do so is written in the header', async () => {
  reset();
  detailStub.value = { ...detailDefaults };
  const opened = await mountDetail({ topic: topic({ seenAt: 5000 }) });
  assert.deepEqual(calls, [['seen', 't1']]);
  assert.deepEqual(opened.updates, [{ index: 2, value: null }]);
  assert.deepEqual(detailDeps.at(-1), [true, 't1'], 'marked again when the topic changes, not when what is read does');
  const off = await mountDetail({}, { connected: false });
  assert.deepEqual(calls, [], 'nothing is sent while the machine is not connected');
  api.seenFail = new ApiError(500, 'Base illisible');
  const failing = await mountDetail({});
  assert.ok(failing.updates.some((update) => update.index === 2 && update.value === 'Base illisible'));
  api.seenFail = 'plain';
  const plain = await mountDetail({});
  assert.ok(plain.updates.some((update) => update.value === 'Impossible de marquer le topic consulté'));
  api.seenFail = null;
  const left = await mountDetail({}, { unmount: true });
  assert.deepEqual(left.updates, [], 'an answer that comes after the owner left is dropped');
  api.seenFail = new ApiError(500, 'Base illisible');
  const leftFailing = await mountDetail({}, { unmount: true });
  assert.deepEqual(leftFailing.updates, [], 'and so is a failure that comes after');
  api.seenFail = null;
  void off;
  const shown = await mountDetail({}, { states: [undefined, undefined, 'Base illisible'] });
  assert.equal(findAll(shown.tree, (node) => node.props?.role === 'alert').length, 1);
});

test('the detail gives the synthesis, the versions and the chronology to its parts, with the date of the last visit', async () => {
  reset();
  settings.view = { held: true };
  detailStub.value = {
    ...detailDefaults,
    versions: [version()],
    items: [item(), item({ id: 'i2' })],
    next: '3.1',
  };
  detailArgs.length = 0;
  const loadMore = async () => {};
  detailStub.value = { ...detailStub.value, loadMore };
  const full = await mountDetail({ topic: topic({ seenAt: 777, synthesis: JSON.stringify(synthesis()) }) });
  const part = (key) => findAll(full.tree, (node) => node.props?.[key] !== undefined)[0].props;
  assert.deepEqual(detailArgs, [['t1', null]], 'the chronology is read for « Tout » at first');
  const asked = part('data-timeline').onClick();
  assert.equal(asked.onMore, loadMore);
  asked.onFilter('slack');
  assert.deepEqual(full.updates.at(-1), { index: 0, value: 'slack' });
  detailArgs.length = 0;
  await mountDetail({}, { states: ['ci'] });
  assert.deepEqual(detailArgs, [['t1', 'ci']], 'and for the filter picked afterwards');
  assert.equal(part('data-synthesis')['data-synthesis'], 'Le chantier ajoute des tâches planifiées.');
  assert.equal(part('data-synthesis')['data-versions'], '1');
  assert.equal(part('data-synthesis')['data-held'], 'true');
  const given = part('data-synthesis').onClick();
  assert.equal(given.onAsk, quietGestures.ask, 'the questions are asked on Slack through the gestures of the topic');
  assert.equal(given.onTask, quietGestures.createTask);
  assert.equal(given.busy, false);
  assert.equal(
    findAll(full.tree, (node) => node.props?.['data-gestures'] !== undefined)[0].props['data-gestures'],
    'true',
  );
  gesturesStub.value = { ...quietGestures, busy: true };
  const waiting = await mountDetail({ topic: topic({ synthesis: JSON.stringify(synthesis()) }) });
  assert.equal(part2(waiting).busy, true, 'the buttons wait for the gesture under way');
  gesturesStub.value = quietGestures;
  const without = await mountDetail({});
  assert.equal(
    findAll(without.tree, (node) => node.props?.['data-gestures'] !== undefined)[0].props['data-gestures'],
    'false',
  );
  assert.deepEqual(
    [part('data-timeline')['data-timeline'], part('data-timeline')['data-more'], part('data-timeline')['data-opened']],
    ['2', 'true', '777'],
  );
  settings.view = null;
  detailStub.value = { ...detailDefaults, error: 'Lecture du topic impossible' };
  const failed = await mountDetail({});
  const alerts = findAll(failed.tree, (node) => node.props?.role === 'alert');
  assert.deepEqual(
    alerts.map((node) => textOf(node)),
    ['Lecture du topic impossible'],
  );
  assert.equal(findAll(failed.tree, (node) => node.props?.['data-held'] !== undefined)[0].props['data-held'], 'false');
});

const markup = async (file, name, props, extra = {}) => {
  const tree = await createTree({ ...stubs, ...extra }).load(file);
  return renderToStaticMarkup(h(tree[name], props)).replaceAll('<!-- -->', '');
};
const synthesisProps = (over = {}) => ({
  topic: topic({ synthesis: '{}' }),
  synthesis: synthesis(),
  versions: [version()],
  held: false,
  now: NOW,
  busy: false,
  onAsk: async () => true,
  onTask: async () => true,
  ...over,
});

test('the synthesis shows its date, the contributions by source, the decisions, the facts, the questions and the actions', async () => {
  const page = await markup('topics/TopicSynthesis.tsx', 'TopicSynthesis', synthesisProps());
  assert.match(page, /mise à jour il y a 2 min · 4 contributions intégrées/);
  assert.match(
    page,
    /aria-label="Contributions par source"><span class="pill">Slack 3<\/span><span class="pill">Sessions 1<\/span>/,
  );
  assert.match(page, /Le chantier ajoute des tâches planifiées\./);
  assert.match(page, /<h3>Décisions<\/h3><span class="meta">1<\/span>/);
  assert.match(
    page,
    /<span class="mono" title="2026-12-18"><b>D1<\/b> 18\/12<\/span><span>Lecture seule<\/span><span class="meta">2 contributions<\/span>/,
  );
  assert.match(page, /<dt>CI<\/dt><dd>2 échecs<\/dd>/);
  assert.match(page, /<h3>Questions ouvertes<\/h3><span class="meta">1<\/span>/);
  assert.match(page, /<li><span>Que faire du changement d’heure \?<\/span><span class="topic-row-actions">/);
  assert.match(page, /<span class="pill">Tâche<\/span> Corriger le test<\/span>/);
  assert.match(page, /aria-label="Versions de la synthèse"/);
  assert.doesNotMatch(page, /Toutes les versions/);
  assert.doesNotMatch(page, /<select/);
  const kinds = await markup(
    'topics/TopicSynthesis.tsx',
    'TopicSynthesis',
    synthesisProps({
      synthesis: synthesis({
        questions: [],
        actions: [
          { kind: 'subscribe', label: 'a' },
          { kind: 'other', label: 'b' },
        ],
      }),
    }),
  );
  assert.match(kinds, /<span class="pill">Abonnement<\/span> a<\/span><\/li>/);
  assert.match(kinds, /<span class="pill">Autre<\/span> b<\/span><\/li>/);
  assert.doesNotMatch(kinds, /Créer une tâche/, 'only a suggested task can be made into one');
});

test('the synthesis leaves out the sections it has nothing for, and says why there is no synthesis', async () => {
  const bare = await markup(
    'topics/TopicSynthesis.tsx',
    'TopicSynthesis',
    synthesisProps({
      topic: topic({ bySource: {} }),
      synthesis: synthesis({ text: '  ', decisions: [], questions: [], facts: [], actions: [] }),
      versions: [],
    }),
  );
  for (const absent of [
    /Décisions/,
    /Faits/,
    /Questions ouvertes/,
    /Actions suggérées/,
    /Versions/,
    /Contributions par source/,
  ])
    assert.doesNotMatch(bare, absent);
  assert.doesNotMatch(bare, /topic-synthesis-text/);
  const none = await markup(
    'topics/TopicSynthesis.tsx',
    'TopicSynthesis',
    synthesisProps({ synthesis: null, topic: topic() }),
  );
  assert.match(none, /pas encore de synthèse/);
  assert.match(none, /<p class="empty-hint">Pas encore de synthèse\.<\/p>/);
  const held = await markup(
    'topics/TopicSynthesis.tsx',
    'TopicSynthesis',
    synthesisProps({ synthesis: null, topic: topic(), held: true }),
  );
  assert.match(held, /Pas encore de synthèse\. Les synthèses sont retenues sur cette machine\./);
  const reading = await markup('topics/TopicSynthesis.tsx', 'TopicSynthesis', synthesisProps({ versions: null }));
  assert.doesNotMatch(reading, /Versions de la synthèse/);
});

test('the versions show the five latest, and all of them on demand', async () => {
  const many = Array.from({ length: 7 }, (_, i) => version({ version: 7 - i, added: [], contributions: 7 - i }));
  const props = synthesisProps({ versions: many });
  const short = await mount('topics/TopicSynthesis.tsx', 'TopicSynthesis', props);
  const listed = (tree) =>
    findAll(tree, (node) => node.props?.['aria-label'] === 'Versions de la synthèse')[0].props.children;
  assert.equal(listed(short.tree).length, 5);
  assert.match(textOf(short.tree), /Toutes les versions \(7\)/);
  buttons(short.tree, 'Toutes les versions (7)')[0].props.onClick();
  assert.deepEqual(
    short.updates.map((update) => update.value),
    [true],
  );
  const all = await mount('topics/TopicSynthesis.tsx', 'TopicSynthesis', props, { states: [true] });
  buttons(all.tree, 'Dernières versions')[0].props.onClick();
  assert.deepEqual(
    all.updates.map((update) => update.value),
    [false],
  );
  const counted = await markup('topics/TopicSynthesis.tsx', 'TopicSynthesis', props);
  assert.match(
    counted,
    /<h3>Versions de la synthèse<\/h3><span class="meta">7<\/span>/,
    'all of them are counted, not the ones shown',
  );
  assert.equal(listed(all.tree).length, 7);
  assert.equal(buttons(all.tree, 'Dernières versions').length, 1);
  const five = await mount(
    'topics/TopicSynthesis.tsx',
    'TopicSynthesis',
    synthesisProps({ versions: many.slice(0, 5) }),
  );
  assert.equal(buttons(five.tree, 'Toutes les versions (5)').length, 0, 'no button when all are shown');
});

const timelineProps = (over = {}) => ({
  items: [],
  loaded: true,
  hasMore: false,
  filter: null,
  onFilter: () => {},
  onMore: async () => {},
  synthesis: null,
  openedSeenAt: 5000,
  ...over,
});

test('the chronology shows each contribution with its source, its date, what is new, what rests on it and its link', async () => {
  const items = [
    item({ id: 'i1', text: 'premier\nsur deux lignes', collectedAt: 9000, url: 'https://exemple.test/a' }),
    item({ id: 'i3', source: 'ci', author: null, collectedAt: 100, url: 'javascript:alert(1)' }),
  ];
  const page = await markup(
    'topics/TopicTimeline.tsx',
    'TopicTimeline',
    timelineProps({ items, synthesis: synthesis() }),
  );
  assert.match(
    page,
    /<li class="topic-item new"><div class="topic-item-head"><span class="topic-item-source">Slack · Ana<\/span>/,
  );
  assert.match(page, /<span class="topic-new-badge">nouveau<\/span><span class="pill">D1<\/span>/);
  assert.ok(page.includes(formatDateTime(1_000_000)), 'the date is the one of the contribution');
  assert.ok(!page.includes(formatDateTime(9000)), 'not the one it was collected');
  assert.match(page, /<p class="topic-item-text">premier sur deux lignes<\/p>/);
  assert.match(
    page,
    /<a class="meta" href="https:\/\/exemple\.test\/a" target="_blank" rel="noreferrer">Ouvrir à la source<\/a>/,
  );
  assert.match(page, /<li class="topic-item"><div class="topic-item-head"><span class="topic-item-source">CI<\/span>/);
  assert.match(page, /<span class="pill">fait : CI<\/span>/);
  assert.equal([...page.matchAll(/Ouvrir à la source/g)].length, 1, 'no link for an address that is not a web one');
  assert.equal([...page.matchAll(/topic-new-badge/g)].length, 1);
  assert.doesNotMatch(page, /Plus anciennes/);
  const long = await markup(
    'topics/TopicTimeline.tsx',
    'TopicTimeline',
    timelineProps({ items: [item({ text: 'x'.repeat(700) })] }),
  );
  assert.match(long, new RegExp(`topic-item-text">${'x'.repeat(599)}…</p>`));
});

test('[SPEC-TP-1] the chronology says how each contribution joined its topic', async () => {
  assert.deepEqual(
    ['thread', 'branch', 'session', 'file', 'task', 'meeting', 'manual'].map((attachMode) =>
      model.attachLine({ attachMode, score: null }),
    ),
    ['par fil', 'par branche', 'session abonnée', 'fichier suivi', 'tâche liée', 'réunion suivie', 'à la main'],
  );
  assert.equal(model.attachLine({ attachMode: 'classified', score: 0.9312 }), 'classé 0,93');
  assert.equal(model.attachLine({ attachMode: 'classified', score: 0.8 }), 'classé 0,8');
  assert.equal(model.attachLine({ attachMode: 'classified', score: null }), 'classé');
  assert.equal(model.attachLine({ attachMode: null, score: 0.5 }), null, 'an item that is not attached says nothing');
  const page = await markup(
    'topics/TopicTimeline.tsx',
    'TopicTimeline',
    timelineProps({
      items: [
        item({ id: 'c1', attachMode: 'classified', score: 0.93 }),
        item({ id: 'c2', attachMode: 'thread' }),
        item({ id: 'c3', attachMode: null }),
      ],
    }),
  );
  assert.match(
    page,
    /<span class="topic-item-source">Slack · Ana<\/span><span class="meta">· classé 0,93<\/span><span class="meta">/,
  );
  assert.match(page, /<span class="meta">· par fil<\/span>/);
  assert.equal([...page.matchAll(/<span class="meta">· /g)].length, 2, 'no mode, no mention');
});

test('the chronology says it is reading, or that nothing came from the source asked', async () => {
  const reading = await markup('topics/TopicTimeline.tsx', 'TopicTimeline', timelineProps({ loaded: false }));
  assert.match(reading, /role="status">Lecture de la chronologie…/);
  assert.doesNotMatch(reading, /Aucune contribution/);
  const none = await markup('topics/TopicTimeline.tsx', 'TopicTimeline', timelineProps());
  assert.match(none, /Aucune contribution\.<\/p>/);
  const filtered = await markup('topics/TopicTimeline.tsx', 'TopicTimeline', timelineProps({ filter: 'ci' }));
  assert.match(filtered, /Aucune contribution de cette source\.<\/p>/);
});

test('the chronology is a column: its bar holds the title and the filters, its body the contributions', async () => {
  const html = await markup('topics/TopicTimeline.tsx', 'TopicTimeline', timelineProps());
  assert.match(
    html,
    /^<section class="topic-timeline" aria-label="Chronologie"><div class="topic-timeline-bar"><h3>Chronologie<\/h3>/,
  );
  const bar = html.indexOf('class="topic-timeline-bar"');
  const body = html.indexOf('class="topic-timeline-body"');
  assert.ok(bar < html.indexOf('Sources de la chronologie') && html.indexOf('Sources de la chronologie') < body);
  assert.ok(body < html.indexOf('Aucune contribution'), 'the contributions are in the body');
});

test('the filters of the chronology are buttons that ask for one source, or for all of them', async () => {
  const asked = [];
  const { tree } = await mount(
    'topics/TopicTimeline.tsx',
    'TopicTimeline',
    timelineProps({ onFilter: (v) => asked.push(v), filter: 'ci' }),
  );
  const radios = findAll(tree, (node) => node.props?.role === 'radio');
  assert.deepEqual(
    radios.map((node) => textOf(node)),
    ['Tout', 'Slack', 'CI', 'Prompts', 'Réunions', 'Sessions'],
  );
  assert.deepEqual(
    radios.map((node) => node.props['aria-checked']),
    [false, false, true, false, false, false],
  );
  radios[0].props.onClick();
  radios[5].props.onClick();
  assert.deepEqual(asked, [null, 'turn']);
  const all = await mount('topics/TopicTimeline.tsx', 'TopicTimeline', timelineProps({ filter: null }));
  assert.deepEqual(
    findAll(all.tree, (node) => node.props?.role === 'radio').map((node) => node.props['aria-checked']),
    [true, false, false, false, false, false],
    '« Tout » is the one picked when no source is',
  );
  assert.doesNotMatch(renderToStaticMarkup(h('div', {}, 'x')), /select/);
});

test('« Plus anciennes » reads the next page and says when it could not', async () => {
  const asked = [];
  const more = await mount(
    'topics/TopicTimeline.tsx',
    'TopicTimeline',
    timelineProps({ hasMore: true, onMore: async () => asked.push('more') }),
  );
  buttons(more.tree, 'Plus anciennes')[0].props.onClick();
  await settle();
  assert.deepEqual(asked, ['more']);
  const failing = await mount(
    'topics/TopicTimeline.tsx',
    'TopicTimeline',
    timelineProps({
      hasMore: true,
      onMore: async () => {
        throw new ApiError(500, 'Base illisible');
      },
    }),
  );
  buttons(failing.tree, 'Plus anciennes')[0].props.onClick();
  await settle();
  assert.ok(failing.updates.some((update) => update.value === 'Base illisible'));
  const told = await mount('topics/TopicTimeline.tsx', 'TopicTimeline', timelineProps({ hasMore: true }), {
    states: [false, 'Base illisible'],
  });
  assert.equal(findAll(told.tree, (node) => node.props?.role === 'alert').length, 1);
  const busy = await mount('topics/TopicTimeline.tsx', 'TopicTimeline', timelineProps({ hasMore: true }), {
    states: [true],
  });
  assert.ok(buttons(busy.tree, 'Plus anciennes')[0].props.disabled);
});

test('the route of a topic asks the Topics space to pick it, only in that space and only with an id', async () => {
  const asked = [];
  const focusDeps = [];
  const run = async (space, topicId) => {
    asked.length = 0;
    const fake = fakeReact([], { effects: true });
    const tree = await createTree(
      { 'focus-request.ts': { requestFocus: (...args) => asked.push(args) } },
      {
        ...fake.react,
        useEffect: (effect, deps) => {
          focusDeps.push(deps);
          effect();
        },
      },
    ).load('topics/useTopicRouteFocus.ts');
    tree.useTopicRouteFocus(space, topicId);
    return asked.slice();
  };
  assert.deepEqual(await run('topics', 't1'), [['topics', 't1']]);
  assert.deepEqual(await run('topics', undefined), []);
  assert.deepEqual(await run('tasks', 't1'), []);
  assert.deepEqual(await run(undefined, 't1'), []);
  assert.deepEqual(focusDeps.at(-1), [undefined, 't1'], 'asked again when the space or the topic of the route changes');
});

test('the right panel has the links, the feed and the history as tabs, the links first; the chronology is a column of its own', async () => {
  reset();
  detailStub.value = { ...detailDefaults, versions: [version()] };
  const first = await mountDetail({});
  const radios = findAll(tabs(first), (node) => node.props?.role === 'radio');
  assert.deepEqual(
    radios.map((node) => [textOf(node), node.props['aria-checked']]),
    [
      ['Liens', true],
      ['Alimentation', false],
      ['Historique', false],
    ],
  );
  assert.equal(findAll(first.tree, (node) => node.props?.['data-timeline'] !== undefined).length, 1);
  assert.equal(findAll(first.tree, (node) => node.props?.['data-links'] !== undefined).length, 1);
  assert.equal(findAll(first.tree, (node) => node.props?.['data-feed'] !== undefined).length, 0);
  assert.equal(findAll(first.tree, (node) => node.props?.['data-history'] !== undefined).length, 0);
  radios[0].props.onClick();
  radios[1].props.onClick();
  radios[2].props.onClick();
  assert.deepEqual(
    first.updates.filter((update) => update.index === 5),
    [
      { index: 5, value: 'links' },
      { index: 5, value: 'feed' },
      { index: 5, value: 'history' },
    ],
  );
});

test('the links tab gets the topic, its versions and the setting of its project, and the chronology stays in its column', async () => {
  reset();
  detailStub.value = { ...detailDefaults, versions: [version(), version({ version: 1 })] };
  store.projects = [
    { id: 'p1', topicSettings: { injectNews: false } },
    { id: 'p2', topicSettings: { injectNews: true } },
  ];
  const links = await mountDetail({}, { states: [undefined, undefined, undefined, undefined, undefined, 'links'] });
  const [part] = findAll(links.tree, (node) => node.props?.['data-links'] !== undefined);
  assert.deepEqual(
    [part.props['data-links'], part.props['data-inject'], part.props['data-versions']],
    ['t1', 'false', '2'],
  );
  assert.equal(findAll(links.tree, (node) => node.props?.['data-timeline'] !== undefined).length, 1);
  assert.equal(
    findAll(
      (
        await mountDetail(
          { topic: topic({ projectId: 'p2' }) },
          { states: [undefined, undefined, undefined, undefined, undefined, 'links'] },
        )
      ).tree,
      (node) => node.props?.['data-inject'] !== undefined,
    )[0].props['data-inject'],
    'true',
  );
  const bare = await mountDetail(
    { topic: topic({ projectId: null }) },
    { states: [undefined, undefined, undefined, undefined, undefined, 'links'] },
  );
  assert.equal(
    findAll(bare.tree, (node) => node.props?.['data-inject'] !== undefined)[0].props['data-inject'],
    'null',
    'no project, no setting',
  );
  const unknown = await mountDetail(
    { topic: topic({ projectId: 'zz' }) },
    { states: [undefined, undefined, undefined, undefined, undefined, 'links'] },
  );
  assert.equal(
    findAll(unknown.tree, (node) => node.props?.['data-inject'] !== undefined)[0].props['data-inject'],
    'null',
  );
});

test('the history tab gets the topics of the machine to name the merges', async () => {
  reset();
  detailStub.value = { ...detailDefaults };
  const history = await mountDetail(
    { allTopics: [topic(), topic({ id: 't2' })] },
    { states: [undefined, undefined, undefined, undefined, undefined, 'history'] },
  );
  const [part] = findAll(history.tree, (node) => node.props?.['data-history'] !== undefined);
  assert.deepEqual(
    [part.props['data-history'], part.props['data-others'], part.props['data-versions']],
    ['t1', '2', 'null'],
  );
  detailStub.value = { ...detailDefaults, versions: [version()] };
  const read = await mountDetail({}, { states: [undefined, undefined, undefined, undefined, undefined, 'history'] });
  assert.equal(findAll(read.tree, (node) => node.props?.['data-history'] !== undefined)[0].props['data-versions'], '1');
  assert.deepEqual(
    findAll(tabs(read), (node) => node.props?.role === 'radio').map((node) => node.props['aria-checked']),
    [false, false, true],
    'the tab shown is the one that is checked',
  );
  assert.equal(findAll(history.tree, (node) => node.props?.['data-timeline'] !== undefined).length, 1);
});

test('the feed tab gets the topic, the retention of its project, the archiving of the machine and the clock', async () => {
  reset();
  detailStub.value = { ...detailDefaults };
  store.projects = [
    { id: 'p1', topicSettings: { keepUnclassifiedDays: 14 } },
    { id: 'p2', topicSettings: { keepUnclassifiedDays: 90 } },
  ];
  settings.view = { settings: { archiveDays: 21 } };
  const states = [undefined, undefined, undefined, undefined, undefined, 'feed'];
  const feed = (await mountDetail({}, { states })).tree;
  const [part] = findAll(feed, (node) => node.props?.['data-feed'] !== undefined);
  assert.deepEqual(
    [part.props['data-feed'], part.props['data-keep'], part.props['data-archive'], part.props['data-now']],
    ['t1', '14', '21', String(NOW)],
  );
  assert.equal(findAll(feed, (node) => node.props?.['data-timeline'] !== undefined).length, 1);
  const other = await mountDetail({ topic: topic({ projectId: 'p2' }) }, { states });
  assert.equal(findAll(other.tree, (node) => node.props?.['data-feed'] !== undefined)[0].props['data-keep'], '90');
  const bare = await mountDetail({ topic: topic({ projectId: null }) }, { states });
  assert.equal(findAll(bare.tree, (node) => node.props?.['data-feed'] !== undefined)[0].props['data-keep'], 'null');
  settings.view = null;
  const unread = await mountDetail({}, { states });
  assert.equal(
    findAll(unread.tree, (node) => node.props?.['data-feed'] !== undefined)[0].props['data-archive'],
    'null',
  );
  assert.deepEqual(
    findAll(tabs(unread), (node) => node.props?.role === 'radio').map((node) => node.props['aria-checked']),
    [false, true, false],
    'the tab shown is the one that is checked',
  );
});

// A button is found by its words or, for an icon, by its accessible name.
function isButton(node, label) {
  return node.type === 'button' && (textOf(node) === label || node.props?.['aria-label'] === label);
}
