import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, settle } from './fixtures/component-harness.mjs';

// [SPEC-TP-7] What the rail, the strip and the panel « Topics actifs » of the home read of the topics of a scope.
globalThis.window = { location: { hash: '' } };
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const h = react.createElement;
const html = (node) => renderToStaticMarkup(node).replaceAll('<!-- -->', '');

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const entry = (id, over = {}) => ({
  id,
  slug: id,
  title: `Topic ${id}`,
  description: '',
  keywords: [],
  threshold: 0.75,
  status: 'active',
  followed: true,
  projectId: 'p1',
  mergedInto: null,
  accepts: [],
  createdAt: 1,
  updatedAt: 2,
  lastContributionAt: NOW - HOUR,
  sources: [],
  items: 3,
  unseen: 0,
  bySource: {},
  subscribers: [],
  ...over,
});
const item = (id, projectId) => ({ id, projectId, source: 'slack', text: id });

const model = await createTree({}).load('topics/topic-overview-model.ts');

const entries = [
  entry('a', { unseen: 2 }),
  entry('b', { unseen: 1, projectId: null }),
  entry('c', { unseen: 4, projectId: 'p2' }),
  entry('d', { unseen: 3, followed: false }),
  entry('e', { unseen: 5, status: 'archived' }),
  entry('f', { unseen: 0 }),
];

test('the topics enriched are the followed, active ones of the scope that have news since they were read', () => {
  assert.deepEqual(
    model.enrichedTopics(entries, 'p1').map((topic) => topic.id),
    ['a', 'b'],
  );
  assert.deepEqual(
    model.enrichedTopics(entries, 'p2').map((topic) => topic.id),
    ['b', 'c'],
  );
  assert.deepEqual(
    model.enrichedTopics(entries, null).map((topic) => topic.id),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    model.enrichedTopics(entries, 'none').map((topic) => topic.id),
    ['b'],
  );
  assert.deepEqual(model.enrichedTopics([], null), []);
});

test('the active topics of the scope come with the latest contribution first, followed or not', () => {
  const dated = [
    entry('old', { lastContributionAt: NOW - 5 * HOUR }),
    entry('new', { lastContributionAt: NOW - HOUR, followed: false }),
    entry('none', { lastContributionAt: null }),
    entry('other', { projectId: 'p2' }),
    entry('gone', { status: 'archived' }),
  ];
  assert.deepEqual(
    model.activeTopics(dated, 'p1').map((topic) => topic.id),
    ['new', 'old', 'none'],
  );
  assert.deepEqual(
    model.activeTopics(dated, null).map((topic) => topic.id),
    ['new', 'other', 'old', 'none'],
  );
});

test('« À classer » counts the proposals of every project and the items of the scope, as the space does', () => {
  const items = [item('i1', 'p1'), item('i2', null), item('i3', 'p2')];
  assert.deepEqual(
    model.itemsInScope(items, 'p1').map((entry) => entry.id),
    ['i1', 'i2'],
  );
  assert.deepEqual(
    model.itemsInScope(items, null).map((entry) => entry.id),
    ['i1', 'i2', 'i3'],
  );
  assert.equal(model.toClassify(2, items, 'p1'), 4);
  assert.equal(model.toClassify(0, items, null), 3);
  assert.equal(model.toClassify(0, [], 'p1'), 0);
  assert.equal(model.HOME_TOPICS_MAX, 8);
});

// The hook of the rail: only the list is read, again at each change of the topics.
const store = { connected: true, topicsVersion: 0 };
const api = { list: { topics: [], unclassified: 0 }, fail: null };
const calls = [];
const stubs = {
  'api.ts': { ApiError },
  'store.tsx': { useStore: () => store },
  'topics/topic-api.ts': {
    loadTopicList: async () => {
      calls.push('list');
      if (api.fail !== null) throw api.fail;
      return api.list;
    },
  },
};
const effectDeps = [];
const readNews = async (projectId, { connected = true, unmount = false, states = [] } = {}) => {
  calls.length = 0;
  store.connected = connected;
  const fake = fakeReact(states, { effects: true });
  let cleanup = () => {};
  const tree = await createTree(stubs, {
    ...fake.react,
    useEffect: (effect, deps) => {
      effectDeps.push(deps);
      cleanup = effect() ?? cleanup;
    },
  }).load('topics/useTopicNews.ts');
  const news = tree.useTopicNews(projectId);
  if (unmount) cleanup();
  await settle();
  store.connected = true;
  return { news, updates: fake.updates };
};
const values = (updates, index) => updates.filter((update) => update.index === index).map((update) => update.value);
// The states, in the order the hook asks for them: the topics read, then the reason a reading failed.
const ENTRIES = 0;
const ERROR = 1;

test('the badge reads the list of the topics once connected, and again when the topics or the connection change', async () => {
  api.fail = null;
  api.list = { topics: [entry('a', { unseen: 2 })], unclassified: 0 };
  const read = await readNews('p1');
  assert.deepEqual(calls, ['list']);
  assert.deepEqual(values(read.updates, ENTRIES), [api.list.topics]);
  assert.deepEqual(values(read.updates, ERROR), [null]);
  assert.deepEqual(effectDeps.at(-1), [true, 0]);
  const none = await readNews('p1', { connected: false });
  assert.deepEqual([calls, none.updates], [[], []], 'nothing is read while the machine is not connected');
  assert.deepEqual(none.news, { count: 0, error: null });
});

test('the badge counts the enriched topics of the scope it is given', async () => {
  const list = entries;
  const count = async (projectId) => (await readNews(projectId, { states: [list] })).news.count;
  assert.equal(await count('p1'), 2);
  assert.equal(await count(null), 3);
  assert.equal(await count('p2'), 2);
  assert.deepEqual((await readNews('p1', { states: [[], 'Base illisible'] })).news, {
    count: 0,
    error: 'Base illisible',
  });
});

test('a list that cannot be read says why, a machine older than the topics has no badge, and a read that ends late changes nothing', async () => {
  api.fail = new ApiError(500, 'Base illisible');
  assert.deepEqual(values((await readNews('p1')).updates, ERROR), ['Base illisible']);
  assert.deepEqual(values((await readNews('p1')).updates, ENTRIES), [], 'what was read stays');
  api.fail = 'x';
  assert.deepEqual(values((await readNews('p1')).updates, ERROR), ['Lecture des topics impossible']);
  api.fail = new ApiError(404, 'introuvable');
  const missing = await readNews('p1');
  assert.deepEqual(values(missing.updates, ENTRIES), [[]]);
  assert.deepEqual(values(missing.updates, ERROR), [null]);
  api.fail = new ApiError(500, 'Base illisible');
  assert.deepEqual((await readNews('p1', { unmount: true })).updates, []);
  api.fail = null;
  assert.deepEqual((await readNews('p1', { unmount: true })).updates, []);
});

// The panel of the home.
const panel = await createTree(
  { 'store.tsx': { useStore: () => ({}) }, 'polling.tsx': { useNow: () => NOW } },
  react,
).load('home/TopicsPanel.tsx');
const projects = { p1: { name: 'Alpha', color: '#e25c6a' }, p2: { name: 'Beta', color: null } };
const projectOf = (id) => projects[id];
const state = (over = {}) => ({ topics: entries, missing: false, error: null, loaded: true, ...over });
const render = (props = {}) =>
  html(h(panel.TopicsPanel, { projectId: null, state: state(), toClassify: 0, now: NOW, projectOf, ...props }));

test('« Topics actifs » lists the active topics of the scope with their news, sources and last contribution', () => {
  const rows = (markup) => markup.match(/<li class="home-topic">.*?<\/li>/gs) ?? [];
  const all = render({
    state: state({
      topics: [
        entry('a', { unseen: 2, bySource: { slack: 2, ci: 1 } }),
        entry('b', { projectId: 'p2', unseen: 1, followed: false, lastContributionAt: null }),
        entry('x', { status: 'archived' }),
      ],
    }),
  });
  assert.match(all, /<h2 id="[^"]+">Topics actifs<span class="count">2<\/span><\/h2>/);
  const [a, b] = rows(all);
  assert.match(a, /<a href="#\/topics\/a" class="home-topic-title" title="Topic a">Topic a<\/a>/);
  assert.match(a, /<span class="pill status running" title="[^"]+">\+2<\/span>/);
  // The sources as chips of their own color, then the project with its color, then the age.
  assert.match(
    a,
    /<span class="home-topic-meta"><span class="home-chip slack">Slack 2<\/span><span class="home-chip ci">CI 1<\/span><span class="home-pcx" style="--c:#e25c6a">Alpha<\/span><span class="home-topic-age">· il y a 1 h<\/span><\/span>/,
  );
  assert.doesNotMatch(b, /pill/, 'not followed: no news');
  assert.match(
    b,
    /<span class="home-topic-meta"><span class="home-pcx">Beta<\/span><span class="home-topic-age">· aucune contribution<\/span><\/span>/,
  );
  assert.equal(rows(all).length, 2, 'an archived topic is not active');

  const inProject = render({
    projectId: 'p1',
    state: state({
      topics: [entry('a', { unseen: 1 }), entry('z', { projectId: 'p2' }), entry('n', { projectId: null })],
    }),
  });
  assert.deepEqual(
    rows(inProject)
      .map((row) => row.match(/href="([^"]+)"/)[1])
      .sort(),
    ['#/p/p1/topics/a', '#/p/p1/topics/n'],
  );
  assert.doesNotMatch(inProject, /home-pcx/, 'in a project, its name is not repeated on each line');
  assert.match(
    render({ state: state({ topics: [entry('n', { projectId: null })] }) }),
    /<span class="home-topic-meta"><span class="home-topic-age">· il y a 1 h<\/span><\/span>/,
  );
});

test('at most eight topics are listed, the rest being one link away, and what waits in « À classer » is told first', () => {
  const many = Array.from({ length: 11 }, (_, index) => entry(`t${index}`, { lastContributionAt: NOW - index * HOUR }));
  const markup = render({ state: state({ topics: many }), toClassify: 4 });
  assert.equal(markup.match(/<li class="home-topic">/g).length, 8);
  assert.match(markup, /Topics actifs<span class="count">11<\/span>/, 'the count is of the topics, not of the lines');
  assert.match(markup, /<a class="home-topics-more" href="#\/topics">Tous les topics \(11\)<\/a>/);
  assert.match(
    markup,
    /<div class="home-panel-tools"><a class="home-topics-classify" href="#\/topics" title="[^"]+">À classer <b>4<\/b><\/a><\/div>/,
  );
  assert.ok(markup.indexOf('home-topics-classify') < markup.indexOf('home-topic-list'), 'the tool is in the header');
  const eight = render({ state: state({ topics: many.slice(0, 8) }) });
  assert.doesNotMatch(eight, /home-topics-more/);
  assert.doesNotMatch(eight, /À classer/);
  assert.match(
    render({ projectId: 'p1', state: state({ topics: many }), toClassify: 1 }),
    /href="#\/p\/p1\/topics">Tous les topics \(11\)/,
  );
});

test('the panel says it is reading, that there is no topic, or why it could not read, and is absent on a machine without topics', () => {
  const reading = render({ state: state({ topics: [], loaded: false }) });
  assert.match(reading, /<p class="empty-hint" role="status">Chargement…<\/p>/);
  assert.doesNotMatch(reading, /Aucun topic actif/);
  assert.match(render({ state: state({ topics: [] }) }), /<p class="empty-hint">Aucun topic actif\.<\/p>/);
  const failed = render({ state: state({ topics: [], loaded: false, error: 'Base illisible' }) });
  assert.match(failed, /<p class="form-error" role="alert">Base illisible<\/p>/);
  assert.doesNotMatch(failed, /Chargement|dernière lecture/);
  const stale = render({ state: state({ error: 'Base illisible' }) });
  assert.match(
    stale,
    /role="alert">Base illisible<span class="home-error-note">Ce qui est affiché est la dernière lecture réussie\.<\/span>/,
  );
  assert.match(stale, /home-topic-list/);
  assert.equal(render({ state: state({ missing: true }) }), '');
  assert.match(render({ state: state({ topics: [], loaded: true }), toClassify: 2 }), /À classer <b>2<\/b>/);
});
