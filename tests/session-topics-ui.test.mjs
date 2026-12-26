import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, expand, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';

// [SPEC-TP-7] The tab « Topics » of the inspector of a session: what the session reads and what it could read.
globalThis.window = { location: { hash: '' } };

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const entry = (id, over = {}) => ({
  id,
  title: `Topic ${id}`,
  status: 'active',
  projectId: 'p1',
  subscribers: [],
  synthesisVersion: 0,
  lastContributionAt: NOW - HOUR,
  ...over,
});

const model = await createTree({}).load('session-view/topics-tab.ts');

test('the topics a session reads come with the active ones first, then by title', () => {
  const entries = [
    entry('z', { title: 'Zèbres', subscribers: ['s1'] }),
    entry('old', { title: 'Ancien', status: 'archived', subscribers: ['s1'] }),
    entry('a', { title: 'Abeilles', subscribers: ['s1', 's2'] }),
    entry('other', { title: 'Autre', subscribers: ['s2'] }),
    entry('none', { title: 'Aucun' }),
  ];
  assert.deepEqual(
    model.subscribedTopics(entries, 's1').map((topic) => topic.id),
    ['a', 'z', 'old'],
  );
  assert.deepEqual(model.subscribedTopics(entries, 'nobody'), []);
  assert.deepEqual(entries.map((topic) => topic.id).join(), 'z,old,a,other,none', 'the list read is not reordered');
});

test('a session can follow the active topics of its project and of no project that it does not read yet', () => {
  const session = { id: 's1', projectId: 'p1' };
  const entries = [
    entry('mine', { title: 'Boulangerie' }),
    entry('global', { title: 'Achats', projectId: null }),
    entry('foreign', { projectId: 'p2' }),
    entry('read', { subscribers: ['s1'] }),
    entry('gone', { status: 'archived' }),
    entry('merged', { status: 'merged' }),
  ];
  assert.deepEqual(
    model.subscribableTopics(entries, session).map((topic) => topic.id),
    ['global', 'mine'],
  );
  assert.deepEqual(model.subscribableTopics([], session), []);
});

test('the label of the tab counts the topics read, and a topic list that fails is marked on it', () => {
  const ok = { error: null, missing: false };
  assert.deepEqual(model.topicsTab(ok, 2), {
    id: 'topics',
    label: 'Topics',
    badge: '2',
    tone: undefined,
    title: 'Topics que cette session lit : 2 topics',
  });
  assert.equal(model.topicsTab(ok, 0).badge, undefined);
  assert.equal(model.topicsTab(ok, 1).title, 'Topics que cette session lit : 1 topic');
  const failed = model.topicsTab({ error: 'Base illisible', missing: false }, 3);
  assert.deepEqual([failed.badge, failed.tone, failed.title], ['!', 'alert', 'Topics indisponibles : Base illisible']);
  const missing = model.topicsTab({ error: null, missing: true }, 0);
  assert.deepEqual(
    [missing.badge, missing.tone, missing.title],
    [undefined, undefined, 'Topics indisponibles sur cette machine'],
  );
});

// The panel.
const api = { subscribed: [], unsubscribed: [], fail: null };
const pickers = [];
const stubs = {
  'topics/topic-api.ts': {
    subscribeSession: async (topicId, sessionId) => {
      api.subscribed.push([topicId, sessionId]);
      if (api.fail !== null) throw api.fail;
    },
    unsubscribeSession: async (topicId, sessionId) => {
      api.unsubscribed.push([topicId, sessionId]);
      if (api.fail !== null) throw api.fail;
    },
  },
  'PickerField.tsx': {
    PickAndConfirm: (props) => {
      pickers.push(props);
      return h('i', { 'data-part': 'pick' });
    },
  },
};
const names = { p1: 'Alpha', p2: 'Beta' };
const readState = (over = {}) => ({ topics: [], missing: false, error: null, loaded: true, ...over });
const mount = async (props = {}, states = []) => {
  pickers.length = 0;
  const fake = fakeReact(states);
  const tree = await createTree(stubs, fake.react).load('topics/SessionTopics.tsx');
  const rendered = expand(
    tree.SessionTopics({
      session: { id: 's1', projectId: 'p1', status: 'running' },
      state: readState(),
      injectNews: true,
      projectName: (id) => names[id] ?? 'Projet',
      now: NOW,
      ...props,
    }),
  );
  return { rendered, updates: fake.updates };
};
// The states, in the order the component asks for them: the failure to show, then the busy flag of the unsubscribing.
const FAILURE = 0;
const BUSY = 1;
const alerts = (tree) => findAll(tree, (node) => node.props?.role === 'alert').map((node) => textOf(node));
const rows = (tree) => findAll(tree, (node) => node.type === 'li');
const unsubscribeButtons = (tree) => findAll(tree, (node) => node.type === 'button');
const reading = (id, over = {}) => entry(id, { subscribers: ['s1'], ...over });

test('the tab lists the topics the session reads, each with its synthesis, its last contribution and a way to stop', async () => {
  api.unsubscribed.length = 0;
  api.fail = null;
  const read = await mount({
    state: readState({
      topics: [
        reading('a', { synthesisVersion: 3 }),
        reading('b', { status: 'archived', lastContributionAt: null }),
        entry('c'),
      ],
    }),
  });
  const [first, second] = rows(read.rendered);
  assert.equal(rows(read.rendered).length, 2, 'a topic the session does not read is not listed');
  assert.equal(findAll(first, (node) => node.type === 'a')[0].props.href, '#/p/p1/topics/a');
  assert.equal(textOf(first), 'Topic a synthèse n° 3 · il y a 1 hDésabonner');
  assert.match(textOf(second), /^Topic b Archivé pas encore de synthèse · aucune contributionDésabonner$/);
  const [stop] = unsubscribeButtons(first);
  assert.equal(stop.props['aria-label'], 'Désabonner : Topic a');
  stop.props.onClick();
  await settle();
  assert.deepEqual(api.unsubscribed, [['a', 's1']]);
  assert.deepEqual(
    read.updates.filter((update) => update.index === FAILURE),
    [{ index: FAILURE, value: null }],
  );
  assert.equal(
    findAll(read.rendered, (node) => node.type === 'ul')[0].props['aria-label'],
    'Topics lus par la session',
  );
});

test('a failed unsubscribing says why, and a click is not taken while one is under way', async () => {
  api.unsubscribed.length = 0;
  api.fail = new Error('Session introuvable');
  const read = await mount({ state: readState({ topics: [reading('a')] }) });
  unsubscribeButtons(rows(read.rendered)[0])[0].props.onClick();
  await settle();
  assert.deepEqual(
    read.updates.filter((update) => update.index === FAILURE).map((update) => update.value),
    [null, 'Session introuvable'],
  );
  api.fail = 'refusé';
  const odd = await mount({ state: readState({ topics: [reading('a')] }) });
  unsubscribeButtons(rows(odd.rendered)[0])[0].props.onClick();
  await settle();
  assert.deepEqual(
    odd.updates.filter((update) => update.index === FAILURE).map((update) => update.value),
    [null, 'Désabonnement impossible'],
  );
  api.fail = null;
  const states = [];
  states[BUSY] = true;
  const busy = await mount({ state: readState({ topics: [reading('a')] }) }, states);
  assert.equal(unsubscribeButtons(rows(busy.rendered)[0])[0].props.disabled, true);
  const shown = await mount({ state: readState({ topics: [reading('a')] }) }, ['Désabonnement impossible']);
  assert.deepEqual(alerts(shown.rendered), ['Désabonnement impossible']);
});

test('the tab offers the topics to follow, to be confirmed, and tells a failed subscribing to the user', async () => {
  api.subscribed.length = 0;
  api.fail = null;
  const read = await mount({
    state: readState({
      topics: [
        entry('mine', { title: 'Boulangerie' }),
        entry('global', { title: 'Achats', projectId: null }),
        entry('foreign', { projectId: 'p2' }),
        reading('read'),
      ],
    }),
  });
  const [picker] = pickers;
  assert.equal(pickers.length, 1);
  assert.deepEqual(picker.items, [
    { id: 'global', label: 'Achats', detail: undefined },
    { id: 'mine', label: 'Boulangerie', detail: 'Alpha' },
  ]);
  assert.deepEqual(
    [picker.opener, picker.label, picker.confirmLabel, picker.emptyText],
    ['Suivre un topic…', 'Topic à suivre', 'Abonner', 'Aucun topic à suivre'],
  );
  await picker.onConfirm({ id: 'mine' });
  assert.deepEqual(api.subscribed, [['mine', 's1']]);
  picker.onError('Abonnement impossible');
  assert.deepEqual(
    read.updates.filter((update) => update.index === FAILURE),
    [{ index: FAILURE, value: 'Abonnement impossible' }],
  );
});

test('an ended session reads nothing more: the tab shows what it read and offers no new topic', async () => {
  const ended = await mount({
    session: { id: 's1', projectId: 'p1', status: 'exited' },
    state: readState({ topics: [reading('a')] }),
  });
  assert.equal(pickers.length, 0);
  assert.equal(rows(ended.rendered).length, 1);
  const none = await mount({ session: { id: 's1', projectId: 'p1', status: 'exited' } });
  assert.match(textOf(none.rendered), /Cette session n’était abonnée à aucun topic\./);
  const running = await mount();
  assert.match(textOf(running.rendered), /Cette session ne lit aucun topic/);
});

test('the tab says what it is doing: reading, failing, setting off, or without topics on this machine', async () => {
  assert.match(textOf((await mount({ state: readState({ loaded: false }) })).rendered), /Lecture des topics…/);
  const failed = await mount({ state: readState({ loaded: false, error: 'Base illisible' }) });
  assert.deepEqual(alerts(failed.rendered), ['Base illisible']);
  assert.doesNotMatch(textOf(failed.rendered), /Lecture des topics/);
  const stale = await mount({ state: readState({ error: 'Base illisible', topics: [reading('a')] }) });
  assert.deepEqual(alerts(stale.rendered), ['Base illisible']);
  assert.equal(rows(stale.rendered).length, 1, 'the last reading stays under the message');
  assert.equal((await mount({ state: readState({ missing: true }) })).rendered.props.className, 'empty-hint');
  assert.match(
    textOf((await mount({ state: readState({ missing: true }) })).rendered),
    /ne sont pas disponibles sur cette machine/,
  );
  const off = await mount({ injectNews: false });
  assert.match(textOf(off.rendered), /L’injection des nouveautés est décochée pour le projet de cette session/);
  assert.doesNotMatch(textOf((await mount({ injectNews: true })).rendered), /injection/);
  assert.doesNotMatch(textOf((await mount({ injectNews: null })).rendered), /injection/);
});

// The reading of the list without the items « À classer ».
const calls = [];
const listStore = { connected: true, topicsVersion: 0 };
const listStubs = {
  'store.tsx': { useStore: () => listStore },
  'topics/topic-api.ts': {
    loadTopicList: async () => {
      calls.push('list');
      return { topics: [entry('a')], unclassified: 0 };
    },
    loadUnclassifiedItems: async () => {
      calls.push('items');
      return [{ id: 'i1' }];
    },
  },
  'api.ts': { ApiError: class extends Error {} },
};
const deps = [];
const readList = async (...args) => {
  calls.length = 0;
  const fake = fakeReact([], { effects: true });
  const tree = await createTree(listStubs, {
    ...fake.react,
    useEffect: (effect, effectDeps) => {
      deps.push(effectDeps);
      effect();
    },
  }).load('topics/useTopicList.ts');
  tree.useTopicList(...args);
  await settle();
  return { calls: [...calls], updates: fake.updates };
};

test('a caller that needs only the topics does not read the items to classify', async () => {
  const full = await readList();
  assert.deepEqual(full.calls.sort(), ['items', 'list']);
  assert.deepEqual(full.updates.at(-1).value.items, [{ id: 'i1' }]);
  assert.deepEqual((await readList(true)).calls.sort(), ['items', 'list']);
  const light = await readList(false);
  assert.deepEqual(light.calls, ['list']);
  assert.deepEqual(deps.at(-1), [true, 0, false], 'the items are read again once they are wanted');
  assert.deepEqual(light.updates.at(-1).value, {
    topics: [entry('a')],
    items: [],
    missing: false,
    error: null,
    loaded: true,
  });
});

// SessionView itself cannot be loaded here (its icons are assets): what it hands to the tab is read in its source.
test('the session view mounts the tab before « Findings », on the topics read without their items', async () => {
  const { readFile } = await import('node:fs/promises');
  const view = await readFile(new URL('../web/src/SessionView.tsx', import.meta.url), 'utf8');
  assert.match(view, /const topics = useTopicList\(false\);/);
  assert.match(
    view,
    /\.\.\.topicsTab\(topics, subscribed\.length\), filled: subscribed\.length > 0 \|\| topics\.error !== null \},\s+\.\.\.findingsTabs\(/,
  );
  assert.match(
    view,
    /tab === 'topics' \? \(\s+<SessionTopics\s+session=\{session\}\s+state=\{topics\}\s+injectNews=\{project\?\.topicSettings\.injectNews \?\? null\}/,
  );
  assert.match(
    view,
    /projectName=\{\(id\) => projects\.find\(\(candidate\) => candidate\.id === id\)\?\.name \?\? 'Projet'\}\s+now=\{now\}/,
  );
  const inspector = await readFile(new URL('../web/src/session-view/Inspector.tsx', import.meta.url), 'utf8');
  assert.match(inspector, /'ci' \| 'topics' \| 'findings'/);
});
