import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, expand, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';
import { parseTopicEntry, parseTopicItemList, parseTopicList } from '../shared/topic-views.ts';
import { slackSourceRef } from '../shared/topics.ts';

// [SPEC-TP-7] The list of topics, « À classer » and « Collecte et classement »: what each line says, what a click
// sends, and what the space shows when the machine has no topics or cannot be read.
globalThis.window = { location: { hash: '' } };
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const NOW = 10_000_000;
const calls = [];
const api = { list: null, items: [], lots: null, fail: null, createFail: null, attachFail: null };
const store = { connected: true, topicsVersion: 0, projects: [{ id: 'p1', name: 'Atelier' }] };
const proposals = { proposals: [], topics: [], error: null };
const settings = { view: null, failure: null, missing: false };
const stubs = {
  'store.tsx': { useStore: () => store },
  'api.ts': { ApiError },
  'topics/useTopicProposals.ts': { useTopicProposals: () => proposals },
  'topics/useTopicSettings.ts': { useTopicSettings: () => settings },
  'topics/TopicProposals.tsx': { ProposalItem: (props) => h('li', { 'data-proposal': props.proposal.id }) },
  'PickerField.tsx': {
    PickAndConfirm: (props) =>
      h('div', {
        'data-pick': props.opener,
        'data-items': JSON.stringify(props.items.map((item) => item.id)),
        onClick: () => props,
      }),
  },
  'topics/topic-api.ts': {
    loadTopicList: async () => {
      if (api.fail !== null) throw api.fail;
      return api.list;
    },
    loadUnclassifiedItems: async () => api.items,
    createTopic: async (fields) => {
      calls.push(['create', fields]);
      if (api.createFail !== null) throw api.createFail;
      return { id: 'new', title: fields.title };
    },
    attachItem: async (itemId, topicId) => {
      calls.push(['attach', itemId, topicId]);
      if (api.attachFail !== null) throw api.attachFail;
    },
    ignoreItem: async (itemId) => calls.push(['ignore', itemId]),
    followSlackThread: async (topic, ref) => calls.push(['follow', topic.id, ref]),
  },
  'topics/topic-settings-api.ts': {
    loadTopicLots: async () => {
      if (api.fail !== null) throw api.fail;
      return api.lots;
    },
  },
};

const entry = (over = {}) => ({
  id: 't1',
  slug: 't-1',
  projectId: null,
  title: 'Agenda Outlook',
  description: '',
  keywords: ['agenda', 'cron'],
  threshold: 0.75,
  status: 'active',
  followed: true,
  seenAt: null,
  mergedInto: null,
  synthesis: null,
  synthesisVersion: 0,
  accepts: [],
  createdAt: 1,
  updatedAt: 2,
  lastContributionAt: NOW - 120_000,
  sources: [],
  items: 3,
  unseen: 0,
  bySource: {},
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
  occurredAt: 1,
  collectedAt: 2,
  topicId: null,
  attachMode: null,
  score: null,
  nearestTopicId: null,
  nearestScore: null,
  lotId: null,
  ...over,
});
const lot = (over = {}) => ({
  id: 1,
  startedAt: 1,
  finishedAt: 2,
  items: 5,
  byRule: 3,
  classified: 2,
  unclassified: 0,
  proposals: 0,
  error: null,
  ...over,
});

const model = await createTree(stubs).load('topics/topic-list-model.ts');
const collect = await createTree(stubs).load('topics/collect-model.ts');

test('the topics of a scope are those of the project and those of none, every topic for « Tous »', () => {
  const entries = [entry({ id: 'a', projectId: 'p1' }), entry({ id: 'b', projectId: 'p2' }), entry({ id: 'c' })];
  assert.deepEqual(
    model.inScope(entries, 'p1').map((e) => e.id),
    ['a', 'c'],
  );
  assert.deepEqual(
    model.inScope(entries, null).map((e) => e.id),
    ['a', 'b', 'c'],
  );
});

test('the tabs count the followed topics, the active ones and the archived ones', () => {
  const entries = [
    entry({ id: 'a' }),
    entry({ id: 'b', followed: false }),
    entry({ id: 'c', status: 'archived' }),
    entry({ id: 'd', status: 'archived', followed: false }),
  ];
  assert.deepEqual(model.tabCounts(entries), { followed: 1, all: 2, archived: 2 });
  assert.deepEqual(
    model.visibleTopics(entries, 'followed', '').map((e) => e.id),
    ['a'],
  );
  assert.deepEqual(
    model
      .visibleTopics(entries, 'all', '')
      .map((e) => e.id)
      .sort(),
    ['a', 'b'],
  );
  assert.deepEqual(
    model
      .visibleTopics(entries, 'archived', '')
      .map((e) => e.id)
      .sort(),
    ['c', 'd'],
  );
});

test('the search keeps the topics that hold every word in the title or the keywords, the latest contribution first', () => {
  const entries = [
    entry({ id: 'a', title: 'Migration OIDC', keywords: ['auth'], lastContributionAt: 10 }),
    entry({ id: 'b', title: 'Agenda Outlook', keywords: ['cron', 'récurrence'], lastContributionAt: 30 }),
    entry({ id: 'c', title: 'Cron des relances', keywords: [], lastContributionAt: 20 }),
    entry({ id: 'd', title: 'Sans date', keywords: [], lastContributionAt: null }),
  ];
  assert.deepEqual(
    model.visibleTopics(entries, 'all', '').map((e) => e.id),
    ['b', 'c', 'a', 'd'],
  );
  assert.deepEqual(
    model.visibleTopics(entries, 'all', 'cron').map((e) => e.id),
    ['b', 'c'],
  );
  assert.deepEqual(
    model.visibleTopics(entries, 'all', 'RECURRENCE agenda').map((e) => e.id),
    ['b'],
  );
  assert.deepEqual(model.visibleTopics(entries, 'all', 'introuvable'), []);
  const same = [
    entry({ id: 'x', title: 'Zèbre', lastContributionAt: 5 }),
    entry({ id: 'y', title: 'Abeille', lastContributionAt: 5 }),
  ];
  assert.deepEqual(
    model.visibleTopics(same, 'all', '').map((e) => e.id),
    ['y', 'x'],
    'by title when the dates are the same',
  );
});

test('a row says the contributions by source in the order of the sources, and when the last one came', () => {
  assert.deepEqual(model.sourceCounts({ bySource: { turn: 2, slack: 14, ci: 0 } }), [
    { source: 'slack', label: 'Slack', count: 14 },
    { source: 'turn', label: 'Sessions', count: 2 },
  ]);
  assert.deepEqual(model.sourceCounts({ bySource: {} }), []);
  assert.equal(model.lastContribution({ lastContributionAt: NOW - 120_000 }, NOW), 'il y a 2 min');
  assert.equal(model.lastContribution({ lastContributionAt: null }, NOW), 'aucune contribution');
});

test('an item « À classer » says who wrote it, cut to a line, and what the batches found for it', () => {
  assert.equal(model.itemHeading(item()), 'Slack · Ana');
  assert.equal(model.itemHeading(item({ author: null, source: 'prompt' })), 'Prompts');
  assert.equal(model.itemExcerpt(item({ text: 'a\n  b\n\nc' })), 'a b c');
  assert.equal(model.itemExcerpt(item({ text: 'x'.repeat(200) })), `${'x'.repeat(159)}…`);
  assert.equal(
    model.itemExcerpt(item({ text: 'x'.repeat(160) })),
    'x'.repeat(160),
    'a text of the right length is not cut',
  );
  assert.equal(model.itemExcerpt(item({ text: 'x'.repeat(161) })), `${'x'.repeat(159)}…`);
  assert.equal(model.titleFromItem(item({ text: '\n  Premier sujet\nsuite' })), 'Premier sujet');
  assert.equal(model.titleFromItem(item({ text: 'y'.repeat(300) })).length, 120);
  assert.equal(model.titleFromItem(item({ text: '  \n ' })), 'Nouveau topic');
  const titleOf = (id) => (id === 't1' ? 'Agenda Outlook' : null);
  assert.equal(model.nearestLine(item({ lotId: null }), titleOf), 'en attente du prochain lot');
  assert.equal(
    model.nearestLine(item({ lotId: 3, nearestTopicId: 't1', nearestScore: 0.516 }), titleOf),
    'topic le plus proche : Agenda Outlook, 0,52',
  );
  assert.equal(model.nearestLine(item({ lotId: 3 }), titleOf), 'aucun topic proche, seul sur ce sujet');
  assert.equal(
    model.nearestLine(item({ lotId: 3, nearestScore: 0.6 }), () => 'Fantôme'),
    'aucun topic proche, seul sur ce sujet',
    'a score without a nearest topic names no topic',
  );
  assert.equal(
    model.nearestLine(item({ lotId: 3, nearestTopicId: 'gone', nearestScore: 0.6 }), titleOf),
    'aucun topic proche, seul sur ce sujet',
  );
  assert.equal(
    model.nearestLine(item({ lotId: 3, nearestTopicId: 't1', nearestScore: null }), titleOf),
    'aucun topic proche, seul sur ce sujet',
  );
});

test('a batch is told by what it did, without the parts that are zero', () => {
  assert.equal(collect.lotLine(lot()), '5 éléments : 3 par règle, 2 classés');
  assert.equal(
    collect.lotLine(lot({ items: 4, byRule: 0, classified: 1, unclassified: 3, proposals: 1 })),
    '4 éléments : 1 classé, 3 à classer, 1 topic proposé',
  );
  assert.equal(collect.lotLine(lot({ items: 1, byRule: 1, classified: 0 })), '1 élément : 1 par règle');
  assert.equal(collect.lotLine(lot({ items: 0, byRule: 0, classified: 0 })), '0 élément');
  assert.equal(collect.lotLine(lot({ proposals: 2 })), '5 éléments : 3 par règle, 2 classés, 2 topics proposés');
  assert.equal(collect.lotLine(lot({ error: 'quota atteint' })), 'échec : quota atteint');
  assert.equal(collect.lotLine(lot({ finishedAt: null })), 'en cours');
});

test('the next batch is told as held, running, waiting for the quota, or by its rhythm and its hour', () => {
  const view = (over = {}, machine = {}) => ({
    settings: { batchMinutes: 2, agent: 'claude', model: 'haiku', ...machine },
    error: null,
    held: false,
    pending: 2,
    ...over,
  });
  const status = (over = {}) => ({ running: false, waitingQuota: false, nextPassAt: null, failures: 0, ...over });
  const hour = collect.clock(Date.UTC(2026, 11, 22, 13, 49));
  assert.match(hour, /^\d\d:\d\d$/);
  assert.equal(
    collect.nextLotLine(view(), status({ nextPassAt: Date.UTC(2026, 11, 22, 13, 49) })),
    `Un lot toutes les 2 min, prochain à ${hour} · 2 éléments en attente · claude haiku, sans outil ni mémoire`,
  );
  assert.equal(
    collect.nextLotLine(view(), status()),
    'Un lot toutes les 2 min · 2 éléments en attente · claude haiku, sans outil ni mémoire',
  );
  assert.equal(
    collect.nextLotLine(view({ held: true, pending: 0 }), status({ running: true })),
    'Lots retenus sur cette machine · aucun élément en attente · claude haiku, sans outil ni mémoire',
  );
  assert.match(collect.nextLotLine(view(), status({ running: true })), /^Un lot est en cours · /);
  assert.match(
    collect.nextLotLine(view(), status({ waitingQuota: true })),
    /^Les lots attendent le quota du compte du modèle · /,
  );
  assert.match(collect.nextLotLine(view(), status({ failures: 1 })), /· 1 échec de suite ·/);
  assert.match(collect.nextLotLine(view(), status({ failures: 3 })), /· 3 échecs de suite ·/);
  assert.match(collect.nextLotLine(view(), null), /^Un lot toutes les 2 min · /);
  assert.match(collect.nextLotLine(view({}, { model: null, agent: 'codex' }), null), /· codex, sans outil/);
});

test('a topic of the list is read with what it holds, and an entry that does not follow the contract is dropped', () => {
  const raw = {
    ...entry({
      id: 'a',
      bySource: { slack: 3, ci: 'x', prompt: 0, bogus: 4 },
      sources: [{ kind: 'slack', ref: 'C1' }, { kind: 'mail', ref: 'x' }, { ref: 'y' }],
    }),
  };
  const read = parseTopicEntry(raw);
  assert.deepEqual(read.bySource, { slack: 3 }, 'only known sources with a count');
  assert.deepEqual(read.sources, [{ kind: 'slack', ref: 'C1' }]);
  assert.equal(read.followed, true);
  assert.equal(parseTopicEntry({ ...raw, followed: false }).followed, false);
  assert.equal(parseTopicEntry({ ...raw, followed: undefined }).followed, true, 'a topic is followed unless said not');
  assert.deepEqual(parseTopicEntry({ ...raw, accepts: ['slack', 'turn'] }).accepts, ['slack', 'turn']);
  assert.equal(parseTopicEntry({ ...raw, status: 'gone' }), null);
  for (const missing of ['id', 'slug', 'title', 'createdAt', 'updatedAt', 'items', 'unseen']) {
    assert.equal(parseTopicEntry({ ...raw, [missing]: undefined }), null, missing);
  }
  assert.equal(parseTopicEntry(null), null);
  assert.deepEqual(parseTopicEntry({ ...raw, keywords: ['a', 3] }).keywords, ['a']);
  assert.deepEqual(
    parseTopicEntry({ ...raw, accepts: ['slack', 'nope'] }).accepts,
    [],
    'a list with an unknown source is not read',
  );
  const list = parseTopicList({ topics: [raw, { id: 'broken' }], unclassified: 4 });
  assert.equal(list.topics.length, 1);
  assert.equal(list.unclassified, 4);
  for (const refused of [null, [], {}, { topics: [] }, { topics: 'x', unclassified: 1 }, { unclassified: 1 }])
    assert.equal(parseTopicList(refused), null, JSON.stringify(refused));
  assert.deepEqual(
    parseTopicItemList([item(), { id: 'x' }]).map((i) => i.id),
    ['i1'],
  );
  assert.equal(parseTopicItemList({}), null);
});

const reset = () => {
  calls.length = 0;
  Object.assign(api, { list: null, items: [], lots: null, fail: null, createFail: null, attachFail: null });
  Object.assign(proposals, { proposals: [], topics: [], error: null });
  Object.assign(settings, { view: null, failure: null, missing: false });
  store.connected = true;
};
const render = async (file, name, props, states = []) => {
  const fake = fakeReact(states);
  const tree = await createTree(stubs, fake.react).load(file);
  return { tree: expand(tree[name](props)), updates: fake.updates };
};
const markup = async (file, name, props) => {
  const tree = await createTree(stubs).load(file);
  return renderToStaticMarkup(h(tree[name], props)).replaceAll('<!-- -->', '');
};
const buttons = (tree, label) => findAll(tree, (node) => isButton(node, label));

test('the list shows each topic with what is new, its contributions by source, its project and its last contribution', async () => {
  reset();
  const entries = [
    entry({ id: 'a', title: 'Agenda Outlook', unseen: 2, bySource: { slack: 14, turn: 10 }, projectId: 'p1' }),
    entry({ id: 'b', title: 'Sans nouveauté', lastContributionAt: null }),
    entry({ id: 'c', title: 'Hors suivi', followed: false }),
  ];
  const page = await markup('topics/TopicList.tsx', 'TopicList', {
    entries,
    projectId: null,
    selectedId: 'a',
    onSelect: () => {},
    projectName: () => 'Atelier',
    now: NOW,
  });
  assert.match(page, /Topics <span class="cnt">3<\/span>/, 'the heading counts every active topic');
  assert.match(page, /<span class="topic-new-badge">\+2<\/span>/);
  assert.equal([...page.matchAll(/topic-new-badge/g)].length, 1, 'no badge for a topic without news');
  assert.match(page, /topic-source-count">Slack 14<\/span><span class="topic-source-count">Sessions 10<\/span>/);
  assert.match(page, /Atelier · il y a 2 min/);
  assert.match(page, /aucune contribution/);
  assert.match(page, /class="topic-row selected" aria-current="true"/);
  assert.match(page, /Suivis 2/);
  assert.match(page, /Tous 3/);
  assert.match(page, /Archivés 0/);
  assert.doesNotMatch(page, /<select/);
  const empty = await markup('topics/TopicList.tsx', 'TopicList', {
    entries: [],
    projectId: null,
    selectedId: null,
    onSelect: () => {},
    projectName: () => '',
    now: NOW,
  });
  assert.match(empty, /Aucun topic dans cet onglet/);
});

test('a click on a row opens that topic, the tabs and the search choose what is listed', async () => {
  reset();
  const entries = [
    entry({ id: 'a', title: 'Agenda Outlook' }),
    entry({ id: 'b', title: 'Charte vidéo', followed: false }),
    entry({ id: 'c', title: 'Ancien sujet', status: 'archived' }),
  ];
  const opened = [];
  const props = {
    entries,
    projectId: null,
    selectedId: null,
    onSelect: (id) => opened.push(id),
    projectName: () => '',
    now: NOW,
  };
  const followed = await render('topics/TopicList.tsx', 'TopicList', props);
  const rows = findAll(
    followed.tree,
    (node) => node.type === 'button' && String(node.props.className).startsWith('topic-row'),
  );
  assert.equal(rows.length, 1, 'only the followed topic is listed first');
  rows[0].props.onClick();
  assert.deepEqual(opened, ['a']);
  const all = await render('topics/TopicList.tsx', 'TopicList', props, [undefined, undefined]);
  const radio = (tree, label) =>
    findAll(tree, (node) => node.type === 'button' && node.props.role === 'radio' && textOf(node) === label)[0];
  radio(all.tree, 'Archivés 1').props.onClick();
  assert.deepEqual(
    all.updates.map((update) => update.value),
    ['archived'],
  );
  const archived = await render('topics/TopicList.tsx', 'TopicList', props, ['archived']);
  assert.match(textOf(archived.tree), /Ancien sujet/);
  assert.doesNotMatch(textOf(archived.tree), /Agenda Outlook/);
  const searching = await render('topics/TopicList.tsx', 'TopicList', props, ['all', 'charte']);
  assert.match(textOf(searching.tree), /Charte vidéo/);
  assert.doesNotMatch(textOf(searching.tree), /Agenda Outlook/);
  const none = await render('topics/TopicList.tsx', 'TopicList', props, ['all', 'introuvable']);
  assert.match(textOf(none.tree), /Aucun topic ne correspond à la recherche/);
});

test('« Nouveau » asks for a title, creates the topic in the scope and opens it, and says why it could not', async () => {
  reset();
  const opened = [];
  const props = {
    entries: [],
    projectId: 'p1',
    selectedId: null,
    onSelect: (id) => opened.push(id),
    projectName: () => '',
    now: NOW,
  };
  const closed = await render('topics/TopicList.tsx', 'TopicList', props);
  buttons(closed.tree, 'Nouveau')[0].props.onClick();
  assert.deepEqual(
    closed.updates.map((update) => update.value),
    [true],
  );
  const form = await render('topics/TopicList.tsx', 'TopicList', props, [undefined, undefined, true, '  Mon sujet  ']);
  const submit = findAll(form.tree, (node) => node.type === 'form')[0];
  submit.props.onSubmit({ preventDefault: () => calls.push(['prevented']) });
  await settle();
  assert.deepEqual(calls, [['prevented'], ['create', { title: 'Mon sujet', projectId: 'p1' }]]);
  assert.deepEqual(opened, ['new']);
  assert.ok(
    form.updates.some((update) => update.index === 2 && update.value === false),
    'the form closes',
  );
  assert.ok(
    form.updates.some((update) => update.index === 3 && update.value === ''),
    'and forgets the title',
  );
  calls.length = 0;
  const blank = await render('topics/TopicList.tsx', 'TopicList', props, [undefined, undefined, true, '   ']);
  findAll(blank.tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
  await settle();
  assert.deepEqual(calls, [], 'a blank title is not sent');
  api.createFail = new ApiError(400, 'Le titre est trop long');
  const failing = await render('topics/TopicList.tsx', 'TopicList', props, [undefined, undefined, true, 'Sujet']);
  findAll(failing.tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
  await settle();
  assert.ok(failing.updates.some((update) => update.value === 'Le titre est trop long'));
  assert.deepEqual(opened, ['new'], 'a topic that was not created is not opened');
  const told = await render('topics/TopicList.tsx', 'TopicList', props, [
    undefined,
    undefined,
    true,
    'Sujet',
    false,
    'Le titre est trop long',
  ]);
  assert.match(textOf(told.tree), /Le titre est trop long/);
  assert.equal(findAll(told.tree, (node) => node.props?.role === 'alert').length, 1);
});

const unclassified = async (props, states) =>
  render(
    'topics/UnclassifiedSection.tsx',
    'UnclassifiedSection',
    { topics: [entry()], items: [], keepDays: 30, projectName: () => 'Atelier', ...props },
    states,
  );

test('« À classer » says what waits, the proposals first, and the retention of the scope', async () => {
  reset();
  const empty = await markup('topics/UnclassifiedSection.tsx', 'UnclassifiedSection', {
    topics: [],
    items: [],
    keepDays: 30,
    projectName: () => '',
  });
  assert.match(empty, /À classer <span class="cnt">0<\/span>/);
  assert.match(empty, /gardés 30 j/);
  assert.match(empty, /Rien à classer/);
  const all = await markup('topics/UnclassifiedSection.tsx', 'UnclassifiedSection', {
    topics: [],
    items: [],
    keepDays: null,
    projectName: () => '',
  });
  assert.doesNotMatch(all, /gardés/);
  proposals.proposals = [{ id: 'pr1', title: 'Un', items: [] }];
  const full = await markup('topics/UnclassifiedSection.tsx', 'UnclassifiedSection', {
    topics: [entry()],
    items: [item({ id: 'i1', text: 'La démo est avancée', nearestTopicId: 't1', nearestScore: 0.71, lotId: 4 })],
    keepDays: 7,
    projectName: () => 'Atelier',
  });
  assert.match(full, /À classer <span class="cnt">2<\/span>/);
  assert.match(full, /data-proposal="pr1"/);
  assert.match(full, /Slack · Ana/);
  assert.match(full, /La démo est avancée/);
  assert.match(full, /topic le plus proche : Agenda Outlook, 0,71/);
  assert.match(full, /gardés 7 j/);
  assert.doesNotMatch(full, /Rien à classer/);
  proposals.error = 'Lecture des topics proposés impossible';
  const failed = await markup('topics/UnclassifiedSection.tsx', 'UnclassifiedSection', {
    topics: [],
    items: [],
    keepDays: 30,
    projectName: () => '',
  });
  assert.match(failed, /role="alert">Lecture des topics proposés impossible/);
});

test('an item « À classer » is attached to a topic of its project or of none, created into a topic of its own, or ignored', async () => {
  reset();
  const topics = [
    entry({ id: 'a', title: 'Même projet', projectId: 'p1' }),
    entry({ id: 'b', title: 'Sans projet', projectId: null }),
    entry({ id: 'c', title: 'Autre projet', projectId: 'p2' }),
    entry({ id: 'd', title: 'Archivé', projectId: 'p1', status: 'archived' }),
  ];
  const mine = item({ id: 'i1', projectId: 'p1', text: 'Premier sujet\nsuite' });
  const { tree } = await unclassified({ topics, items: [mine] });
  const pick = findAll(tree, (node) => node.props?.['data-pick'] === 'Rattacher à…')[0];
  assert.deepEqual(
    JSON.parse(pick.props['data-items']),
    ['a', 'b'],
    'the topics of the project and of none, active ones only',
  );
  const none = await unclassified({ topics, items: [item({ id: 'i2', projectId: null })] });
  assert.deepEqual(
    JSON.parse(findAll(none.tree, (node) => node.props?.['data-pick'])[0].props['data-items']),
    ['a', 'b', 'c'],
    'an item of no project may join any active topic',
  );
  // The card is compact: the buttons are icons, their words are the tooltip and the accessible name.
  for (const label of ['Créer un topic', 'Ignorer']) {
    const [gesture] = buttons(tree, label);
    assert.equal(gesture.props.title, label);
    assert.match(gesture.props.className, /icon-gesture/);
    assert.equal(textOf(gesture), '', `${label}: no words on the button`);
  }
  assert.ok(pick.props.onClick().openerIcon, '« Rattacher à… » is an icon too');
  assert.equal(findAll(tree, (node) => node.props?.className === 'topic-unclassified-line').length, 1);
  assert.equal(findAll(tree, (node) => node.props?.className === 'topic-unclassified-foot').length, 1);
  buttons(tree, 'Créer un topic')[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [
    ['create', { title: 'Premier sujet', projectId: 'p1' }],
    ['attach', 'i1', 'new'],
  ]);
  calls.length = 0;
  buttons(tree, 'Ignorer')[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [['ignore', 'i1']]);
  calls.length = 0;
  await pick.props.onClick().onConfirm({ id: 'b' });
  assert.deepEqual(calls, [['attach', 'i1', 'b']], 'the item is attached to the topic that was picked');
  for (const [name, states] of [
    ['create', [undefined, true]],
    ['ignore', [undefined, false, null, true]],
  ]) {
    const working = await unclassified({ items: [mine] }, states);
    assert.ok(
      buttons(working.tree, 'Créer un topic')[0].props.disabled && buttons(working.tree, 'Ignorer')[0].props.disabled,
      `both buttons wait while an item is ${name === 'create' ? 'created' : 'ignored'}`,
    );
  }
  const idle = await unclassified({ items: [mine] }, []);
  assert.ok(
    !buttons(idle.tree, 'Créer un topic')[0].props.disabled && !buttons(idle.tree, 'Ignorer')[0].props.disabled,
  );
  const refused = await unclassified({ items: [mine] }, ['Rattachement impossible']);
  assert.match(textOf(refused.tree), /Rattachement impossible/);
  assert.equal(findAll(refused.tree, (node) => node.props?.role === 'alert').length, 1);
});

test('what could not be done to an item is told under it, with the topic that was created when the attachment failed', async () => {
  reset();
  api.attachFail = new ApiError(409, 'Cet élément est déjà rattaché à un topic');
  const { tree, updates } = await unclassified({ items: [item({ id: 'i1', text: 'Sujet' })] });
  buttons(tree, 'Créer un topic')[0].props.onClick();
  await settle();
  const told = updates.map((update) => update.value).filter((value) => typeof value === 'string');
  assert.deepEqual(told, [
    'Le topic « Sujet » est créé mais l’élément n’y est pas rattaché : Cet élément est déjà rattaché à un topic',
  ]);
  reset();
  api.createFail = new ApiError(500, 'Base illisible');
  const failing = await unclassified({ items: [item({ id: 'i1' })] });
  buttons(failing.tree, 'Créer un topic')[0].props.onClick();
  await settle();
  assert.ok(failing.updates.some((update) => update.value === 'Base illisible'));
  assert.deepEqual(
    calls,
    [['create', { title: 'un texte', projectId: null }]],
    'nothing is attached to a topic that was not created',
  );
});

test('« Collecte et classement » shows the sources, the batches, the next one, what holds them and what failed', async () => {
  reset();
  settings.view = {
    settings: { batchMinutes: 2, agent: 'claude', model: 'haiku' },
    error: null,
    held: false,
    pending: 3,
  };
  api.lots = {
    lots: [
      lot({ id: 9 }),
      lot({ id: 8, items: 4, byRule: 0, classified: 1, unclassified: 3, proposals: 1 }),
      lot({ id: 7, error: 'quota atteint' }),
    ],
    status: { running: false, waitingQuota: false, nextPassAt: null, failures: 0 },
    errors: [{ source: 'slack', message: 'channel_not_found', at: NOW }],
  };
  const lots = { view: api.lots, missing: false, error: null };
  const lotsStub = { 'topics/useTopicLots.ts': { useTopicLots: () => lots } };
  const tree = await createTree({ ...stubs, ...lotsStub }).load('topics/CollectSection.tsx');
  const page = renderToStaticMarkup(
    h(tree.CollectSection, { topics: [entry()], sources: ['slack', 'turn'] }),
  ).replaceAll('<!-- -->', '');
  assert.match(page, /Sources : Slack, Sessions/);
  assert.match(page, /5 éléments : 3 par règle, 2 classés/);
  assert.match(page, /4 éléments : 1 classé, 3 à classer, 1 topic proposé/);
  assert.match(page, /échec : quota atteint/);
  assert.match(page, /Un lot toutes les 2 min · 3 éléments en attente · claude haiku/);
  assert.match(page, /aria-label="Erreurs de collecte et de classement"/);
  assert.match(page, /slack : channel_not_found/);
  assert.doesNotMatch(page, /Lots retenus/);
  settings.view = { ...settings.view, held: true, error: 'topics.json : JSON invalide' };
  const held = renderToStaticMarkup(h(tree.CollectSection, { topics: [], sources: [] })).replaceAll('<!-- -->', '');
  assert.match(held, /Sources : aucune/);
  assert.match(held, /class="settings-warning">Lots retenus sur cette machine/);
  assert.match(held, /role="alert">topics\.json : JSON invalide : les lots restent retenus/);
  assert.match(held, /class="form-error" role="alert">topics\.json/);
  lots.view = { ...api.lots, lots: [], errors: [] };
  settings.view = null;
  settings.failure = 'Délai dépassé';
  lots.error = 'Lecture des lots impossible';
  const failed = renderToStaticMarkup(h(tree.CollectSection, { topics: [], sources: [] })).replaceAll('<!-- -->', '');
  assert.match(failed, /role="alert">Délai dépassé/);
  assert.match(failed, /role="alert">Lecture des lots impossible/);
  assert.match(failed, /Aucun lot pour le moment/);
});

test('« Suivre un fil Slack » reads the link and follows the thread for the topic picked, or says the link is not one', async () => {
  reset();
  settings.view = null;
  const lots = { view: null, missing: false, error: null };
  const lotsStub = { 'topics/useTopicLots.ts': { useTopicLots: () => lots } };
  const topics = [
    entry({ id: 't1', title: 'Agenda', sources: [{ kind: 'slack', ref: 'C0123ABC' }] }),
    entry({ id: 't2', status: 'archived' }),
  ];
  const bad = await render('topics/CollectSection.tsx', 'CollectSection', { topics, sources: [] }, []);
  assert.doesNotMatch(textOf(bad.tree), /Lien Slack attendu/);
  const fake = fakeReact([undefined, undefined, undefined, undefined]);
  const tree = await createTree({ ...stubs, ...lotsStub }, fake.react).load('topics/CollectSection.tsx');
  const withLink = (link) => {
    const states = [link];
    const f = fakeReact(states);
    return createTree({ ...stubs, ...lotsStub }, f.react)
      .load('topics/CollectSection.tsx')
      .then((loaded) => ({ tree: expand(loaded.CollectSection({ topics, sources: [] })), updates: f.updates }));
  };
  const wrong = await withLink('https://exemple.test/x');
  assert.match(textOf(wrong.tree), /Lien Slack attendu/);
  assert.equal(findAll(wrong.tree, (node) => node.props?.['data-pick'] === 'Suivre pour le topic…').length, 0);
  const good = await withLink('https://atelier.slack.com/archives/C0123ABC/p1700000000000100');
  assert.doesNotMatch(textOf(good.tree), /Lien Slack attendu/);
  const pick = findAll(good.tree, (node) => node.props?.['data-pick'] === 'Suivre pour le topic…')[0];
  assert.deepEqual(JSON.parse(pick.props['data-items']), ['t1'], 'an archived topic does not follow a thread');
  void tree;
  calls.length = 0;
  await pick.props.onClick().onConfirm({ id: 't1' });
  assert.deepEqual(
    calls,
    [['follow', 't1', slackSourceRef('C0123ABC', '1700000000.000100')]],
    'the thread of the link, not the whole channel',
  );
  assert.ok(good.updates.some((update) => update.index === 1 && update.value === 'Le fil est suivi par « Agenda ».'));
  assert.ok(
    good.updates.some((update) => update.index === 0 && update.value === ''),
    'the link is cleared once followed',
  );
  await assert.rejects(() => pick.props.onClick().onConfirm({ id: 'gone' }), /Topic introuvable/);
});

test('following a thread adds a Slack source to the topic, and says a topic already follows it', async () => {
  const sent = [];
  const tree = await createTree({
    'api.ts': {
      ApiError,
      api: async (path, init) => sent.push([path, init]),
      apiParsed: async () => null,
      apiPath: (strings, ...values) => strings.reduce((out, part, i) => `${out}${part}${values[i] ?? ''}`, ''),
    },
  }).load('topics/topic-api.ts');
  const topic = { id: 't1', title: 'Agenda', sources: [{ kind: 'file', ref: 'C1:1.2' }] };
  await tree.followSlackThread(topic, 'C1:1.2');
  assert.equal(sent.length, 1, 'a file of the same name is not a followed thread');
  assert.equal(sent[0][0], '/api/topics/t1');
  assert.equal(sent[0][1].method, 'PATCH');
  assert.deepEqual(JSON.parse(sent[0][1].body), {
    sources: [
      { kind: 'file', ref: 'C1:1.2' },
      { kind: 'slack', ref: 'C1:1.2' },
    ],
  });
  await assert.rejects(
    () => tree.followSlackThread({ ...topic, sources: [{ kind: 'slack', ref: 'C1:1.2' }] }, 'C1:1.2'),
    /« Agenda » suit déjà ce fil/,
  );
  assert.equal(sent.length, 1, 'nothing is sent for a thread already followed');
});

const readHook = async (file, name, { connected = true, unmount = false, states = [] } = {}) => {
  calls.length = 0;
  store.connected = connected;
  const fake = fakeReact(states, { effects: true });
  let cleanup = () => {};
  const react = {
    ...fake.react,
    useEffect: (effect) => {
      cleanup = effect() ?? cleanup;
    },
  };
  const tree = await createTree(stubs, react).load(file);
  const state = tree[name]();
  if (unmount) cleanup();
  await settle();
  store.connected = true;
  return { state, updates: fake.updates };
};

test('the hook of the list reads the topics and the items once connected, and keeps them when a later read fails', async () => {
  reset();
  api.list = { topics: [entry()], unclassified: 1 };
  api.items = [item()];
  let read = await readHook('topics/useTopicList.ts', 'useTopicList');
  assert.deepEqual(read.updates.at(-1).value, {
    topics: [entry()],
    items: [item()],
    missing: false,
    error: null,
    loaded: true,
  });
  read = await readHook('topics/useTopicList.ts', 'useTopicList', { connected: false });
  assert.deepEqual(read.updates, [], 'nothing is read while the machine is not connected');
  api.fail = new ApiError(404, 'Route introuvable');
  read = await readHook('topics/useTopicList.ts', 'useTopicList');
  assert.deepEqual(read.updates.at(-1).value, { topics: [], items: [], missing: true, error: null, loaded: true });
  api.fail = new ApiError(500, 'Base illisible');
  read = await readHook('topics/useTopicList.ts', 'useTopicList', {
    states: [{ topics: [entry()], items: [], missing: false, error: null, loaded: true }],
  });
  assert.deepEqual(read.updates.at(-1).value, {
    topics: [entry()],
    items: [],
    missing: false,
    error: 'Base illisible',
    loaded: true,
  });
  api.fail = Object.assign(new Error('Pas le serveur'), { status: 404 });
  read = await readHook('topics/useTopicList.ts', 'useTopicList');
  assert.equal(read.updates.at(-1).value.error, 'Pas le serveur', 'an error that only looks like a 404 is a failure');
  api.fail = new ApiError(500, 'Base illisible');
  assert.deepEqual(
    (await readHook('topics/useTopicList.ts', 'useTopicList', { unmount: true })).updates,
    [],
    'a page that is gone keeps nothing',
  );
  api.fail = null;
  assert.deepEqual((await readHook('topics/useTopicList.ts', 'useTopicList', { unmount: true })).updates, []);
});

test('the hook of the batches reads them once connected, says a machine without topics, and shows a failure', async () => {
  reset();
  api.lots = {
    lots: [lot()],
    status: { running: false, waitingQuota: false, nextPassAt: null, failures: 0 },
    errors: [],
  };
  let read = await readHook('topics/useTopicLots.ts', 'useTopicLots');
  assert.deepEqual(read.updates.at(-1).value, { view: api.lots, missing: false, error: null });
  read = await readHook('topics/useTopicLots.ts', 'useTopicLots', { connected: false });
  assert.deepEqual(read.updates, []);
  api.fail = new ApiError(404, 'Route introuvable');
  read = await readHook('topics/useTopicLots.ts', 'useTopicLots');
  assert.deepEqual(read.updates.at(-1).value, { view: null, missing: true, error: null });
  api.fail = new ApiError(500, 'Base illisible');
  read = await readHook('topics/useTopicLots.ts', 'useTopicLots', {
    states: [{ view: api.lots, missing: false, error: null }],
  });
  assert.deepEqual(read.updates.at(-1).value, {
    view: api.lots,
    missing: false,
    error: 'Base illisible',
  });
  api.fail = Object.assign(new Error('Pas le serveur'), { status: 404 });
  read = await readHook('topics/useTopicLots.ts', 'useTopicLots');
  assert.equal(read.updates.at(-1).value.error, 'Pas le serveur');
  api.fail = new ApiError(500, 'Base illisible');
  assert.deepEqual((await readHook('topics/useTopicLots.ts', 'useTopicLots', { unmount: true })).updates, []);
  api.fail = null;
  assert.deepEqual((await readHook('topics/useTopicLots.ts', 'useTopicLots', { unmount: true })).updates, []);
});

const listState = { topics: [], items: [], missing: false, error: null, loaded: true };
const focusState = { request: null };
const spaceStubs = {
  ...stubs,
  'focus-request.ts': {
    usePendingFocus: () => focusState.request,
    consumeFocus: (seq) => calls.push(['consume', seq]),
  },
  'topics/TopicDetail.tsx': {
    TopicDetail: (props) =>
      h('section', { 'data-detail': props.topic.id, 'data-detail-names': props.projectName('p1') }),
  },
  'ErrorBoundary.tsx': { ErrorBoundary: ({ children }) => children },
  'git/WatchedPipelines.tsx': { WatchedPipelines: () => h('div', { 'data-stub': 'pipelines' }) },
  'PipelineWatches.tsx': { usePipelineWatchList: () => null },
  'polling.tsx': { useNow: () => NOW },
  'slack-watches-model.ts': { slackSectionNote: () => null, slackWatchSummary: () => ({ visible: 0 }) },
  'SlackWatches.tsx': { SlackWatchesPanel: () => h('div', { 'data-stub': 'slack' }), useSlackWatchList: () => ({}) },
  'topics/useTopicList.ts': { useTopicList: () => listState },
  'topics/TopicList.tsx': {
    TopicList: (props) =>
      h('div', {
        'data-list': JSON.stringify(props.entries.map((e) => e.id)),
        'data-project': String(props.projectId),
        'data-names': JSON.stringify([props.projectName('p1'), props.projectName('zz')]),
      }),
  },
  'topics/UnclassifiedSection.tsx': {
    UnclassifiedSection: (props) =>
      h('div', {
        'data-unclassified': JSON.stringify(props.items.map((i) => i.id)),
        'data-keep': String(props.keepDays),
      }),
  },
  'topics/CollectSection.tsx': {
    CollectSection: (props) => h('div', { 'data-collect': JSON.stringify(props.sources) }),
  },
};
const space = async (props) => {
  store.sessions = [];
  const tree = await createTree(spaceStubs).load('topics/TopicsSpace.tsx');
  return renderToStaticMarkup(h(tree.TopicsSpace, props)).replaceAll('<!-- -->', '');
};

test('the space lists the topics of the scope, what waits for it and how it is read, above the watches that were already there', async () => {
  reset();
  Object.assign(listState, {
    topics: [entry({ id: 'a', projectId: 'p1' }), entry({ id: 'b', projectId: 'p2' }), entry({ id: 'c' })],
    items: [item({ id: 'x', projectId: 'p1' }), item({ id: 'y', projectId: 'p2' }), item({ id: 'z', projectId: null })],
    missing: false,
    error: null,
    loaded: true,
  });
  const project = { id: 'p1', topicSettings: { keepUnclassifiedDays: 7, sources: ['slack', 'turn'] } };
  const scoped = await space({ project });
  assert.match(scoped, /data-list="\[&quot;a&quot;,&quot;c&quot;\]" data-project="p1"/);
  assert.match(scoped, /data-names="\[&quot;Atelier&quot;,&quot;Projet inconnu&quot;\]"/);
  assert.match(scoped, /data-unclassified="\[&quot;x&quot;,&quot;z&quot;\]" data-keep="7"/);
  assert.match(scoped, /data-collect="\[&quot;slack&quot;,&quot;turn&quot;\]"/);
  assert.ok(scoped.indexOf('data-list') < scoped.indexOf('data-stub="slack"'), 'the topics come first');
  assert.match(scoped, /data-stub="pipelines"/);
  const everything = await space({});
  assert.match(everything, /data-list="\[&quot;a&quot;,&quot;b&quot;,&quot;c&quot;\]" data-project="null"/);
  assert.match(everything, /data-unclassified="\[&quot;x&quot;,&quot;y&quot;,&quot;z&quot;\]" data-keep="null"/);
  assert.match(
    everything,
    /data-collect="\[&quot;slack&quot;,&quot;ci&quot;,&quot;prompt&quot;,&quot;turn&quot;,&quot;meeting&quot;\]"/,
  );
  assert.match(everything, /h1 class="sr-only">Topics/);
});

test('the Slack threads and the pipelines watched are folded at the foot of the list panel, and stay in the pane while there is no list', async () => {
  reset();
  Object.assign(listState, { topics: [entry({ id: 'a' })], items: [], missing: false, error: null, loaded: true });
  const folded = (markup) => {
    const side = markup.indexOf('class="topics-side"');
    const details = markup.indexOf('<details class="topic-watches">');
    const pane = markup.indexOf('class="topics-main"');
    assert.ok(side < details && details < pane, 'folded in the list panel, before the pane of the topic');
    assert.match(markup, /<summary>Surveillances des sessions : fils Slack et pipelines<\/summary>/);
    assert.ok(markup.indexOf('data-stub="slack"') > details && markup.indexOf('data-stub="slack"') < pane);
    assert.ok(markup.indexOf('data-stub="pipelines"') > details && markup.indexOf('data-stub="pipelines"') < pane);
    assert.doesNotMatch(markup.slice(pane), /data-stub="(slack|pipelines)"/, 'none left in the pane of the topic');
  };
  const hint = await space({});
  folded(hint);
  assert.match(hint, /Choisissez un topic pour lire sa synthèse et sa chronologie\./);
  Object.assign(listState, { topics: [] });
  folded(await space({}));
  // The reading and the machine without topics keep the two sections, in the same pane.
  Object.assign(listState, { loaded: false });
  const reading = await space({});
  assert.ok(reading.indexOf('data-stub="slack"') > reading.indexOf('class="topics-main"'));
  Object.assign(listState, { loaded: true, missing: true });
  const older = await space({});
  assert.ok(older.indexOf('data-stub="pipelines"') > older.indexOf('class="topics-main"'));
});

test('the space says it is reading, shows a failure above what it kept, and says a machine without topics has none', async () => {
  reset();
  Object.assign(listState, { topics: [], items: [], missing: false, error: null, loaded: false });
  const reading = await space({});
  assert.match(reading, /role="status">Lecture des topics…/);
  assert.doesNotMatch(reading, /data-list/);
  Object.assign(listState, { loaded: true, error: 'Lecture des topics impossible', topics: [entry({ id: 'a' })] });
  const failed = await space({});
  assert.match(failed, /role="alert">Lecture des topics impossible/);
  assert.match(failed, /data-list="\[&quot;a&quot;\]"/);
  Object.assign(listState, { error: null, missing: true, topics: [] });
  const older = await space({});
  assert.match(older, /Les topics ne sont pas disponibles sur cette machine/);
  assert.doesNotMatch(older, /data-list/);
  assert.match(older, /data-stub="pipelines"/, 'the watches of the machine stay');
  Object.assign(listState, { missing: false, loaded: true });
});

test('the space shows the detail of the topic picked, a hint while none is, and nothing to pick on an empty list', async () => {
  reset();
  Object.assign(listState, {
    topics: [entry({ id: 'a' }), entry({ id: 'b' })],
    items: [],
    missing: false,
    error: null,
    loaded: true,
  });
  const hint = await space({});
  assert.match(hint, /Choisissez un topic pour lire sa synthèse et sa chronologie\./);
  assert.doesNotMatch(hint, /data-detail/);
  const fake = fakeReact(['b']);
  const tree = await createTree(spaceStubs, fake.react).load('topics/TopicsSpace.tsx');
  store.sessions = [];
  const picked = expand(tree.TopicsSpace({}));
  assert.deepEqual(
    findAll(picked, (node) => node.props?.['data-detail'] !== undefined).map((node) => node.props['data-detail']),
    ['b'],
  );
  assert.doesNotMatch(textOf(picked), /Choisissez un topic/);
  const keyed = [];
  const walk = (node) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.type === spaceStubs['topics/TopicDetail.tsx'].TopicDetail) keyed.push(node.key);
    walk(node.props?.children);
  };
  const rawTree = await createTree(spaceStubs, fakeReact(['b']).react).load('topics/TopicsSpace.tsx');
  walk(rawTree.TopicsSpace({}));
  assert.deepEqual(
    keyed,
    ['b'],
    'the detail of another topic starts afresh: it marks that topic seen, and keeps no filter',
  );
  assert.equal(findAll(picked, (node) => node.props?.['data-detail-names'] === 'Atelier').length, 1);
  const pane = findAll(picked, (node) => node.props?.className === 'topics-main')[0];
  assert.deepEqual(
    [pane.props.children].flat(Infinity).map((child) => child?.props?.['data-detail']),
    ['b'],
    'the pane holds the topic alone: the watches are folded in the list panel',
  );
  const outOfScope = fakeReact(['b']);
  const scoped = await createTree(spaceStubs, outOfScope.react).load('topics/TopicsSpace.tsx');
  Object.assign(listState, { topics: [entry({ id: 'a', projectId: 'p1' }), entry({ id: 'b', projectId: 'p2' })] });
  const project = { id: 'p1', topicSettings: { keepUnclassifiedDays: 7, sources: ['slack'] } };
  const hidden = expand(scoped.TopicsSpace({ project }));
  assert.equal(
    findAll(hidden, (node) => node.props?.['data-detail'] !== undefined).length,
    0,
    'a topic of another project is not shown in this one',
  );
  assert.match(textOf(hidden), /Choisissez un topic/);
  Object.assign(listState, { topics: [] });
  const empty = await space({});
  assert.doesNotMatch(empty, /Choisissez un topic/);
});

test('a request of the palette or a link picks the topic once the space reads it, and a space that does not hold it leaves it', async () => {
  reset();
  Object.assign(listState, {
    topics: [entry({ id: 'a', projectId: 'p1' }), entry({ id: 'b', projectId: 'p2' })],
    loaded: true,
  });
  const run = async (request, props = {}) => {
    calls.length = 0;
    focusState.request = request;
    const fake = fakeReact([], { effects: true });
    const tree = await createTree(spaceStubs, fake.react).load('topics/TopicsSpace.tsx');
    tree.TopicsSpace(props);
    focusState.request = null;
    return { calls: calls.slice(), updates: fake.updates };
  };
  const mine = await run({ space: 'topics', key: 'a', seq: 7 });
  assert.deepEqual(mine.calls, [['consume', 7]]);
  assert.deepEqual(mine.updates, [{ index: 0, value: 'a' }]);
  const gone = await run({ space: 'topics', key: 'zz', seq: 8 });
  assert.deepEqual([gone.calls, gone.updates], [[], []], 'a topic nobody holds is left for the request to expire');
  const project = { id: 'p1', topicSettings: { keepUnclassifiedDays: 7, sources: ['slack'] } };
  const other = await run({ space: 'topics', key: 'b', seq: 9 }, { project });
  assert.deepEqual([other.calls, other.updates], [[], []], 'another project holds it');
  const none = await run(null);
  assert.deepEqual([none.calls, none.updates], [[], []]);
});

// A button is found by its words or, for an icon, by its accessible name.
function isButton(node, label) {
  return node.type === 'button' && (textOf(node) === label || node.props?.['aria-label'] === label);
}
