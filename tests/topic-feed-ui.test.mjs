import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, expand, fakeReact, findAll, settle, textOf } from './fixtures/component-harness.mjs';
import { formatDateTime } from '../web/src/format.ts';

// [SPEC-TP-7] « Alimentation »: the sources a topic accepts, how a batch tells it from the others, the branches and
// files it follows, what is kept, and the topics close to it.
globalThis.window = { location: { hash: '' } };
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const DAY = 86_400_000;
const calls = [];
const api = { neighbours: [], neighboursFail: null, patchFail: null, mergeFail: null };
const store = { connected: true, topicsVersion: 0 };
const topicApi = {
  loadTopicNeighbours: async (id) => {
    calls.push(['neighbours', id]);
    if (api.neighboursFail !== null) throw api.neighboursFail;
    return api.neighbours;
  },
  patchTopic: async (id, fields) => {
    calls.push(['patch', id, fields]);
    if (api.patchFail !== null) throw api.patchFail;
  },
  mergeTopic: async (from, into) => {
    calls.push(['merge', from, into]);
    if (api.mergeFail !== null) throw api.mergeFail;
  },
};
const stubs = { 'topics/topic-api.ts': topicApi, 'store.tsx': { useStore: () => store }, 'api.ts': { ApiError } };
const reset = () => {
  calls.length = 0;
  Object.assign(api, { neighbours: [], neighboursFail: null, patchFail: null, mergeFail: null });
  Object.assign(store, { connected: true, topicsVersion: 0 });
};

const topic = (over = {}) => ({
  id: 't1',
  slug: 'agenda',
  title: 'Agenda',
  description: 'Lecture seule',
  keywords: ['agenda', 'ics'],
  threshold: 0.75,
  status: 'active',
  projectId: 'p1',
  mergedInto: null,
  accepts: ['slack', 'ci'],
  createdAt: 1_000_000,
  updatedAt: 2_000_000,
  lastContributionAt: null,
  sources: [],
  ...over,
});

const model = await createTree(stubs).load('topics/topic-feed-model.ts');

test('the draft of the form holds the fields of the topic as text', () => {
  assert.deepEqual(model.feedDraft(topic()), {
    description: 'Lecture seule',
    keywords: 'agenda, ics',
    threshold: '0.75',
  });
  assert.deepEqual(model.feedDraft(topic({ keywords: [] })).keywords, '');
});

test('only the fields that changed are sent, cleaned the way the server wants them', () => {
  const draft = model.feedDraft(topic());
  assert.deepEqual(model.readFeedDraft(topic(), draft), { fields: {} });
  assert.deepEqual(model.readFeedDraft(topic(), { ...draft, description: '  Plus large  ' }), {
    fields: { description: 'Plus large' },
  });
  assert.deepEqual(model.readFeedDraft(topic(), { ...draft, description: '' }), { fields: { description: '' } });
  assert.deepEqual(model.readFeedDraft(topic(), { ...draft, keywords: ' ics , agenda,, ics ' }), {
    fields: { keywords: ['ics', 'agenda'] },
  });
  assert.deepEqual(
    model.readFeedDraft(topic(), { ...draft, keywords: 'agenda,ics' }),
    { fields: {} },
    'spacing is not a change',
  );
  assert.deepEqual(model.readFeedDraft(topic(), { ...draft, keywords: '' }), { fields: { keywords: [] } });
  assert.deepEqual(model.readFeedDraft(topic(), { ...draft, threshold: '0,9' }), { fields: { threshold: 0.9 } });
  assert.deepEqual(model.readFeedDraft(topic(), { ...draft, threshold: ' 1 ' }), { fields: { threshold: 1 } });
  assert.deepEqual(model.readFeedDraft(topic(), { ...draft, threshold: '0.750' }), { fields: {} });
  assert.deepEqual(model.readFeedDraft(topic(), { description: 'Autre', keywords: 'x', threshold: '0.5' }).fields, {
    description: 'Autre',
    keywords: ['x'],
    threshold: 0.5,
  });
});

test('a draft that the server would refuse is refused with the reason, before anything is sent', () => {
  const draft = model.feedDraft(topic());
  const refused = (over) => model.readFeedDraft(topic(), { ...draft, ...over }).error;
  assert.equal(refused({ description: 'x'.repeat(2001) }), 'La description compte 2000 caractères au plus');
  assert.equal(model.readFeedDraft(topic(), { ...draft, description: 'x'.repeat(2000) }).error, undefined);
  const many = Array.from({ length: 21 }, (_, index) => `m${index}`).join(',');
  assert.equal(refused({ keywords: many }), 'Au plus 20 mots-clés');
  assert.equal(
    model.readFeedDraft(topic(), { ...draft, keywords: many.slice(0, many.lastIndexOf(',')) }).error,
    undefined,
  );
  assert.equal(refused({ keywords: 'x'.repeat(41) }), 'Un mot-clé compte 40 caractères au plus');
  assert.equal(model.readFeedDraft(topic(), { ...draft, keywords: 'x'.repeat(40) }).error, undefined);
  for (const threshold of ['', '  ', 'abc', '0', '-0.2', '1.01', 'Infinity'])
    assert.equal(
      refused({ threshold }),
      'Le seuil est un nombre supérieur à 0 et au plus 1',
      `threshold « ${threshold} »`,
    );
});

test('toggling a source accepted adds or removes it, the others staying in the order of the screen', () => {
  assert.deepEqual(model.toggleAccepted(['slack', 'ci'], 'prompt'), ['slack', 'ci', 'prompt']);
  assert.deepEqual(model.toggleAccepted(['ci', 'meeting'], 'slack'), ['slack', 'ci', 'meeting']);
  assert.deepEqual(model.toggleAccepted(['slack', 'ci'], 'slack'), ['ci']);
  assert.deepEqual(model.toggleAccepted(['slack'], 'slack'), []);
});

test('the branches and the files are the sources this tab follows, and say which they are', () => {
  const sources = [
    { kind: 'slack', ref: 'C1' },
    { kind: 'branch', ref: 'main' },
    { kind: 'task', ref: 'k1' },
    { kind: 'file', ref: 'docs/a.md' },
    { kind: 'meeting', ref: 'e1' },
  ];
  assert.deepEqual(model.trackedSources(sources), [sources[1], sources[3]]);
  assert.deepEqual(
    sources.map((source) => model.trackedKindLabel(source)).filter((_, index) => index === 1 || index === 3),
    ['Branche', 'Fichier'],
  );
  assert.deepEqual(
    model.TRACKED_KINDS.map((entry) => entry.value),
    ['branch', 'file'],
  );
});

test('the list a PATCH names is the whole list: the one stopped is left out, the one added put last, none twice', () => {
  const sources = [
    { kind: 'slack', ref: 'C1', createdAt: 5 },
    { kind: 'branch', ref: 'main' },
  ];
  assert.deepEqual(model.withoutSource(sources, { kind: 'branch', ref: 'main' }), [{ kind: 'slack', ref: 'C1' }]);
  assert.deepEqual(
    model.withoutSource(sources, { kind: 'file', ref: 'main' }),
    [
      { kind: 'slack', ref: 'C1' },
      { kind: 'branch', ref: 'main' },
    ],
    'the same words of another nature are another source',
  );
  assert.deepEqual(model.withSource(sources, { kind: 'file', ref: 'main' }), [
    { kind: 'slack', ref: 'C1' },
    { kind: 'branch', ref: 'main' },
    { kind: 'file', ref: 'main' },
  ]);
  assert.equal(model.withSource(sources, { kind: 'branch', ref: 'main' }), null);
  assert.deepEqual(model.withSource([], { kind: 'branch', ref: 'dev' }), [{ kind: 'branch', ref: 'dev' }]);
});

test('a neighbour says what it has in common with the topic', () => {
  assert.equal(
    model.neighbourLine({ score: 0.4, sharedWords: ['fix', 'agenda'], sharedSources: 1 }),
    '40 % des mots · fix, agenda · 1 source commune',
  );
  assert.equal(
    model.neighbourLine({ score: 0.333, sharedWords: [], sharedSources: 2 }),
    '33 % des mots · 2 sources communes',
  );
  assert.equal(model.neighbourLine({ score: 0.5, sharedWords: ['ics'], sharedSources: 0 }), '50 % des mots · ics');
  assert.equal(
    model.neighbourLine({ score: 0.666, sharedWords: [], sharedSources: 0 }),
    '67 % des mots',
    'rounded, not cut',
  );
});

test('a merge goes both ways, and says which topic is archived', () => {
  assert.deepEqual(model.mergeChoices({ id: 'a', title: 'Agenda' }, { id: 'b', title: 'Doublon' }), [
    {
      from: 'a',
      into: 'b',
      label: 'Fusionner « Agenda » dans « Doublon »',
      done: '« Agenda » est fusionné dans « Doublon » et archivé.',
    },
    {
      from: 'b',
      into: 'a',
      label: 'Fusionner « Doublon » dans « Agenda »',
      done: '« Doublon » est fusionné dans « Agenda » et archivé.',
    },
  ]);
});

test('the retention says what is kept, and when a topic without contribution is archived', () => {
  const now = 100 * DAY;
  const base = { topic: topic({ createdAt: 10 * DAY }), keepDays: 14, archiveDays: 30, now };
  const [contributions, unclassified, archiving] = model.retentionLines(base);
  assert.match(contributions, /^Les contributions sont gardées tant que le topic existe/);
  assert.equal(unclassified, 'Les éléments « À classer » sont gardés 14 jours (réglage « Topics du projet »).');
  assert.equal(
    archiving,
    `Archivé après 30 jours sans contribution (réglage « Topics de la machine ») : échéance dépassée, au prochain passage du minuteur.`,
  );
  const recent = model.retentionLines({ ...base, topic: topic({ createdAt: 10 * DAY, lastContributionAt: 95 * DAY }) });
  assert.equal(
    recent[2],
    `Archivé après 30 jours sans contribution (réglage « Topics de la machine ») : échéance le ${formatDateTime(125 * DAY)}.`,
  );
  const fresh = model.retentionLines({ ...base, topic: topic({ createdAt: 99.5 * DAY }), archiveDays: 1 });
  assert.equal(
    fresh[2],
    `Archivé après 1 jour sans contribution (réglage « Topics de la machine ») : échéance le ${formatDateTime(100.5 * DAY)}.`,
  );
  assert.equal(
    model
      .retentionLines({ ...base, topic: topic({ createdAt: 70 * DAY }) })[2]
      .endsWith('échéance dépassée, au prochain passage du minuteur.'),
    true,
  );
  assert.equal(
    model
      .retentionLines({ ...base, topic: topic({ createdAt: 70 * DAY, lastContributionAt: 99 * DAY }) })[2]
      .includes('dépassée'),
    false,
    'the last contribution counts, not the creation',
  );
  assert.equal(model.retentionLines({ ...base, topic: topic({ createdAt: 70 * DAY }), now: 100 * DAY - 1 }).length, 3);
  assert.equal(
    model.retentionLines({ ...base, keepDays: null })[1],
    'Les éléments « À classer » sont gardés 30 jours (réglage « Topics du projet »).',
  );
  assert.equal(model.retentionLines({ ...base, keepDays: 1 })[1].includes('1 jour '), true);
  assert.equal(
    model.retentionLines({ ...base, archiveDays: null }).length,
    2,
    'the setting of the machine is not read yet',
  );
  assert.equal(
    model.retentionLines({ ...base, topic: topic({ status: 'archived' }) }).length,
    2,
    'an archived topic has no deadline',
  );
});

// The hook: the neighbours are read again when the topics change, and each change is reported on the tab.
const effectDeps = [];
const readHook = async ({ connected = true, unmount = false, states = [], source = topic() } = {}) => {
  calls.length = 0;
  store.connected = connected;
  const fake = fakeReact(states, { effects: true });
  let cleanup = () => {};
  const react = {
    ...fake.react,
    useEffect: (effect, deps) => {
      effectDeps.push(deps);
      cleanup = effect() ?? cleanup;
    },
  };
  const tree = await createTree(stubs, react).load('topics/useTopicFeed.ts');
  const feed = tree.useTopicFeed(source);
  if (unmount) cleanup();
  await settle();
  store.connected = true;
  return { feed, updates: fake.updates };
};
const values = (updates, index) => updates.filter((update) => update.index === index).map((update) => update.value);
// The states, in the order the hook asks for them: the neighbours, the error, the notice, then busy and error of save and merge.
const NEIGHBOURS = 0;
const ERROR = 1;
const NOTICE = 2;

test('the hook reads the neighbours once connected, again when the topic, its status or the topics change', async () => {
  reset();
  api.neighbours = [{ topic: topic({ id: 't2' }), score: 0.5, sharedWords: [], sharedSources: 0 }];
  const read = await readHook({ source: topic({ status: 'archived' }) });
  assert.deepEqual(calls, [['neighbours', 't1']]);
  assert.deepEqual(values(read.updates, NEIGHBOURS), [{ list: api.neighbours, error: null }]);
  assert.deepEqual(effectDeps.at(-1), [true, 't1', 'archived', 0]);
  const none = await readHook({ connected: false });
  assert.deepEqual([calls, none.updates], [[], []], 'nothing is read while the machine is not connected');
  assert.deepEqual(none.feed.neighbours, { list: null, error: null });
});

test('a neighbours read that fails says why, and one that ends after the tab closed changes nothing', async () => {
  reset();
  api.neighboursFail = new ApiError(404, 'Topic introuvable');
  assert.deepEqual(values((await readHook()).updates, NEIGHBOURS), [{ list: null, error: 'Ce topic n’existe plus.' }]);
  api.neighboursFail = new ApiError(500, 'Base illisible');
  assert.deepEqual(values((await readHook()).updates, NEIGHBOURS), [{ list: null, error: 'Base illisible' }]);
  api.neighboursFail = 'x';
  assert.deepEqual(values((await readHook()).updates, NEIGHBOURS), [
    { list: null, error: 'Lecture des topics voisins impossible' },
  ]);
  api.neighboursFail = new ApiError(500, 'Base illisible');
  assert.deepEqual((await readHook({ unmount: true })).updates, []);
  api.neighboursFail = null;
  assert.deepEqual((await readHook({ unmount: true })).updates, []);
});

test('saving sends the fields to the server, and a refusal is the error of the tab', async () => {
  reset();
  const { feed, updates } = await readHook();
  assert.equal(await feed.save({ description: 'x' }), true);
  assert.deepEqual(calls.at(-1), ['patch', 't1', { description: 'x' }]);
  assert.deepEqual(values(updates, NOTICE), [null]);

  api.patchFail = new ApiError(503, 'Slack n’est pas configuré');
  const refused = await readHook();
  assert.equal(await refused.feed.save({ status: 'active' }), false);
  assert.equal(values(refused.updates, ERROR).at(-1), 'Slack n’est pas configuré');
  api.patchFail = 'x';
  const bare = await readHook();
  await bare.feed.save({});
  assert.equal(values(bare.updates, ERROR).at(-1), 'Enregistrement impossible');
});

test('merging asks the server, tells what was done, and a refusal is the error of the tab', async () => {
  reset();
  const { feed, updates } = await readHook();
  assert.equal(await feed.merge('a', 'b', 'Fait.'), true);
  assert.deepEqual(calls.at(-1), ['merge', 'a', 'b']);
  assert.deepEqual(values(updates, NOTICE), [null, 'Fait.']);
  api.mergeFail = new ApiError(409, 'Ce topic est déjà fusionné dans un autre');
  const refused = await readHook();
  assert.equal(await refused.feed.merge('a', 'b', 'Fait.'), false);
  assert.equal(values(refused.updates, ERROR).at(-1), 'Ce topic est déjà fusionné dans un autre');
  assert.deepEqual(values(refused.updates, NOTICE), [null]);
  api.mergeFail = 'x';
  const bare = await readHook();
  await bare.feed.merge('a', 'b', 'Fait.');
  assert.equal(values(bare.updates, ERROR).at(-1), 'Fusion impossible');
});

test('the tab is busy while a save or a merge is under way', async () => {
  reset();
  assert.equal((await readHook()).feed.busy, false);
  assert.equal((await readHook({ states: [undefined, undefined, undefined, true] })).feed.busy, true);
  assert.equal((await readHook({ states: [undefined, undefined, undefined, false, undefined, true] })).feed.busy, true);
});

// The component, with the hook it reads stubbed.
const feedState = {
  neighbours: { list: [], error: null },
  error: null,
  notice: null,
  busy: false,
  saved: [],
  merged: [],
  sources: [],
  saveResult: true,
  mergeResult: true,
};
const resetFeed = () =>
  Object.assign(feedState, {
    neighbours: { list: [], error: null },
    error: null,
    notice: null,
    busy: false,
    saved: [],
    merged: [],
    sources: [],
    saveResult: true,
    mergeResult: true,
  });
const componentStubs = {
  ...stubs,
  'topics/useTopicFeed.ts': {
    useTopicFeed: (source) => ({
      source: feedState.sources.push(source),
      neighbours: feedState.neighbours,
      error: feedState.error,
      notice: feedState.notice,
      busy: feedState.busy,
      save: async (fields) => {
        feedState.saved.push(fields);
        return feedState.saveResult;
      },
      merge: async (from, into, text) => {
        feedState.merged.push([from, into, text]);
        return feedState.mergeResult;
      },
    }),
  },
};
const mount = async (props = {}, states = []) => {
  const fake = fakeReact(states);
  const tree = await createTree(componentStubs, fake.react).load('topics/TopicFeed.tsx');
  const rendered = expand(tree.TopicFeed({ topic: topic(), keepDays: 14, archiveDays: 30, now: 100 * DAY, ...props }));
  return { rendered, updates: fake.updates };
};
// The states, in the order the component asks for them: the draft, the nature and the name of the source, the neighbour being merged.
const DRAFT = 0;
const KIND = 1;
const REF = 2;
const CONFIRMING = 3;
const byLabel = (tree, label) => findAll(tree, (node) => node.props?.['aria-label'] === label)[0];
const buttons = (tree, text) => findAll(tree, (node) => node.type === 'button' && textOf(node) === text);
const sections = (tree) => findAll(tree, (node) => node.type === 'h3').map((node) => textOf(node));

test('the tab has its sections in order, and tells what a gesture did or why it failed', async () => {
  resetFeed();
  const plain = await mount();
  assert.deepEqual(sections(plain.rendered), [
    'Sources acceptées',
    'Description, mots-clés et seuil',
    'Branches et fichiers suivis',
    'Conservation',
    'Topics voisins',
  ]);
  assert.equal(
    findAll(plain.rendered, (node) => node.props?.role === 'status' && node.props.className === 'topic-notice').length,
    0,
  );
  assert.equal(findAll(plain.rendered, (node) => node.props?.role === 'alert').length, 0);
  feedState.notice = 'Fait.';
  feedState.error = 'Refusé.';
  const told = await mount();
  assert.equal(textOf(findAll(told.rendered, (node) => node.props?.className === 'topic-notice')[0]), 'Fait.');
  assert.equal(textOf(findAll(told.rendered, (node) => node.props?.role === 'alert')[0]), 'Refusé.');
});

test('the sources accepted are buttons that are pressed or not, and a click sends the new list at once', async () => {
  resetFeed();
  const { rendered } = await mount();
  const group = byLabel(rendered, 'Sources acceptées');
  const options = findAll(group, (node) => node.type === 'button');
  assert.deepEqual(
    options.map((node) => [textOf(node), node.props['aria-pressed']]),
    [
      ['Slack', true],
      ['CI', true],
      ['Prompts', false],
      ['Sessions', false],
      ['Réunions', false],
    ],
  );
  options[2].props.onClick();
  options[0].props.onClick();
  assert.deepEqual(feedState.saved, [{ accepts: ['slack', 'ci', 'prompt'] }, { accepts: ['ci'] }]);
  feedState.busy = true;
  const busy = await mount();
  assert.ok(
    findAll(byLabel(busy.rendered, 'Sources acceptées'), (node) => node.type === 'button').every(
      (node) => node.props.disabled,
    ),
  );
});

test('the form shows the fields of the topic, keeps what is typed, and sends only what changed', async () => {
  resetFeed();
  const initial = await mount();
  const fields = findAll(
    initial.rendered,
    (node) =>
      node.type === 'textarea' ||
      (node.type === 'input' && node.props.inputMode === 'decimal') ||
      (node.type === 'input' && node.props.value === 'agenda, ics'),
  );
  assert.deepEqual(
    fields.map((node) => node.props.value),
    ['Lecture seule', 'agenda, ics', '0.75'],
  );
  const [description, keywords, threshold] = fields;
  description.props.onChange({ target: { value: 'Plus' } });
  keywords.props.onChange({ target: { value: 'x' } });
  threshold.props.onChange({ target: { value: '0.9' } });
  assert.deepEqual(
    initial.updates.map((update) => [update.index, update.value]),
    [
      [DRAFT, { description: 'Plus', keywords: 'agenda, ics', threshold: '0.75' }],
      [DRAFT, { description: 'Lecture seule', keywords: 'x', threshold: '0.75' }],
      [DRAFT, { description: 'Lecture seule', keywords: 'agenda, ics', threshold: '0.9' }],
    ],
  );
  const [save] = buttons(initial.rendered, 'Enregistrer');
  const [cancel] = buttons(initial.rendered, 'Annuler les changements');
  assert.deepEqual([save.props.disabled, cancel.props.disabled], [true, true], 'nothing changed');

  const typed = { description: 'Plus', keywords: 'x, y', threshold: '0,9' };
  const edited = await mount({}, [typed]);
  const form = findAll(
    edited.rendered,
    (node) => node.type === 'form' && node.props.className === 'topic-feed-form',
  )[0];
  assert.deepEqual(
    findAll(edited.rendered, (node) => node.type === 'textarea').map((node) => node.props.value),
    ['Plus'],
  );
  assert.deepEqual(
    [
      buttons(edited.rendered, 'Enregistrer')[0].props.disabled,
      buttons(edited.rendered, 'Annuler les changements')[0].props.disabled,
    ],
    [false, false],
  );
  let prevented = 0;
  form.props.onSubmit({ preventDefault: () => prevented++ });
  await settle();
  assert.equal(prevented, 1);
  assert.deepEqual(feedState.saved, [{ description: 'Plus', keywords: ['x', 'y'], threshold: 0.9 }]);
  buttons(edited.rendered, 'Annuler les changements')[0].props.onClick();
  assert.deepEqual(edited.updates.at(-1), {
    index: DRAFT,
    value: { description: 'Lecture seule', keywords: 'agenda, ics', threshold: '0.75' },
  });
});

test('a draft that cannot be saved says why and cannot be sent; a draft being saved cannot be sent twice', async () => {
  resetFeed();
  const bad = await mount({}, [{ description: 'Lecture seule', keywords: 'agenda, ics', threshold: '2' }]);
  assert.equal(
    textOf(findAll(bad.rendered, (node) => node.props?.role === 'alert')[0]),
    'Le seuil est un nombre supérieur à 0 et au plus 1',
  );
  assert.equal(buttons(bad.rendered, 'Enregistrer')[0].props.disabled, true);
  assert.equal(buttons(bad.rendered, 'Annuler les changements')[0].props.disabled, false, 'the draft can be dropped');
  findAll(bad.rendered, (node) => node.type === 'form' && node.props.className === 'topic-feed-form')[0].props.onSubmit(
    { preventDefault() {} },
  );
  await settle();
  assert.deepEqual(feedState.saved, []);

  feedState.busy = true;
  const busy = await mount({}, [{ description: 'Autre', keywords: 'agenda, ics', threshold: '0.75' }]);
  assert.equal(buttons(busy.rendered, 'Enregistrer')[0].props.disabled, true);
  findAll(
    busy.rendered,
    (node) => node.type === 'form' && node.props.className === 'topic-feed-form',
  )[0].props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(feedState.saved, []);

  feedState.busy = false;
  const same = await mount();
  findAll(
    same.rendered,
    (node) => node.type === 'form' && node.props.className === 'topic-feed-form',
  )[0].props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(feedState.saved, [], 'nothing changed, nothing sent');
});

const followed = [
  { kind: 'slack', ref: 'C1', createdAt: 3 },
  { kind: 'branch', ref: 'feature/ics' },
  { kind: 'file', ref: 'docs/a.md' },
];

test('the branches and files followed are listed, each can be stopped, and the list sent is the whole one', async () => {
  resetFeed();
  const { rendered } = await mount({ topic: topic({ sources: followed }) });
  const list = byLabel(rendered, 'Branches et fichiers suivis');
  assert.deepEqual(
    findAll(list, (node) => node.type === 'li').map((node) => textOf(node)),
    ['Branche feature/icsArrêter', 'Fichier docs/a.mdArrêter'],
  );
  assert.equal(
    textOf(
      findAll(rendered, (node) => node.props?.className === 'topic-detail-sec').find((node) =>
        textOf(node).startsWith('Branches'),
      ),
    ),
    'Branches et fichiers suivis2',
  );
  const stops = findAll(list, (node) => node.type === 'button');
  assert.deepEqual(
    stops.map((node) => node.props['aria-label']),
    ['Arrêter : feature/ics', 'Arrêter : docs/a.md'],
  );
  stops[0].props.onClick();
  stops[1].props.onClick();
  assert.deepEqual(feedState.saved, [
    {
      sources: [
        { kind: 'slack', ref: 'C1' },
        { kind: 'file', ref: 'docs/a.md' },
      ],
    },
    {
      sources: [
        { kind: 'slack', ref: 'C1' },
        { kind: 'branch', ref: 'feature/ics' },
      ],
    },
  ]);
  feedState.busy = true;
  const busy = await mount({ topic: topic({ sources: followed }) });
  assert.ok(
    findAll(byLabel(busy.rendered, 'Branches et fichiers suivis'), (node) => node.type === 'button').every(
      (node) => node.props.disabled,
    ),
  );
  resetFeed();
  const none = await mount({ topic: topic({ sources: [{ kind: 'slack', ref: 'C1' }] }) });
  assert.equal(byLabel(none.rendered, 'Branches et fichiers suivis'), undefined);
  assert.match(textOf(none.rendered), /Aucune branche ni aucun fichier suivi\./);
});

const followForm = (rendered) =>
  findAll(rendered, (node) => node.type === 'form' && node.props.className === 'topic-feed-follow')[0];

test('a branch or a file is followed by its name, and the field empties once it is', async () => {
  resetFeed();
  const initial = await mount({ topic: topic({ sources: followed }) });
  const group = byLabel(initial.rendered, 'Nature de la source');
  const radios = findAll(group, (node) => node.props?.role === 'radio');
  assert.deepEqual(
    radios.map((node) => [textOf(node), node.props['aria-checked'], node.props.disabled]),
    [
      ['Branche', true, false],
      ['Fichier', false, false],
    ],
  );
  radios[1].props.onClick();
  assert.deepEqual(initial.updates.at(-1), { index: KIND, value: 'file' });
  const input = findAll(
    initial.rendered,
    (node) => node.type === 'input' && node.props['aria-label'] === 'Nom de la branche',
  )[0];
  assert.equal(input.props.placeholder, 'feature/agenda');
  input.props.onChange({ target: { value: 'dev' } });
  assert.deepEqual(initial.updates.at(-1), { index: REF, value: 'dev' });
  assert.equal(buttons(initial.rendered, 'Suivre')[0].props.disabled, true, 'no name');

  const file = await mount({ topic: topic({ sources: followed }) }, [undefined, 'file', ' docs/b.md ']);
  assert.equal(
    findAll(file.rendered, (node) => node.type === 'input' && node.props['aria-label'] === 'Chemin du fichier')[0].props
      .placeholder,
    'docs/spec.md',
  );
  assert.equal(buttons(file.rendered, 'Suivre')[0].props.disabled, false);
  let prevented = 0;
  followForm(file.rendered).props.onSubmit({ preventDefault: () => prevented++ });
  await settle();
  assert.equal(prevented, 1);
  assert.deepEqual(feedState.saved, [
    { sources: [...followed.map(({ kind, ref }) => ({ kind, ref })), { kind: 'file', ref: 'docs/b.md' }] },
  ]);
  assert.deepEqual(file.updates.at(-1), { index: REF, value: '' });

  resetFeed();
  feedState.saveResult = false;
  const refused = await mount({}, [undefined, 'branch', 'dev']);
  followForm(refused.rendered).props.onSubmit({ preventDefault() {} });
  await settle();
  assert.equal(feedState.saved.length, 1);
  assert.deepEqual(refused.updates, [], 'a refusal keeps what was typed');
});

test('a source already followed is not sent again, an empty name is not sent, and a tab that is busy sends nothing', async () => {
  resetFeed();
  const again = await mount({ topic: topic({ sources: followed }) }, [undefined, 'branch', 'feature/ics']);
  followForm(again.rendered).props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(feedState.saved, []);
  assert.deepEqual(again.updates.at(-1), { index: REF, value: '' });
  const empty = await mount({}, [undefined, 'branch', '  ']);
  followForm(empty.rendered).props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual([feedState.saved, empty.updates], [[], []]);
  feedState.busy = true;
  const busy = await mount({}, [undefined, 'branch', 'dev']);
  assert.equal(buttons(busy.rendered, 'Suivre')[0].props.disabled, true);
  followForm(busy.rendered).props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual([feedState.saved, busy.updates], [[], []]);
});

test('a topic without project cannot follow a file, and says why', async () => {
  resetFeed();
  const { rendered } = await mount({ topic: topic({ projectId: null }) });
  const [branch, file] = findAll(byLabel(rendered, 'Nature de la source'), (node) => node.props?.role === 'radio');
  assert.deepEqual([branch.props.disabled, file.props.disabled], [false, true]);
  assert.equal(file.props.title, 'Un topic sans projet ne suit pas de fichier : il n’a pas de dossier');
  assert.equal(branch.props.title, undefined);
});

test('the retention lists what is kept, and a topic is archived or brought back by a gesture', async () => {
  resetFeed();
  const active = await mount();
  assert.deepEqual(
    findAll(byLabel(active.rendered, 'Conservation'), (node) => node.type === 'li').map((node) => textOf(node)),
    model.retentionLines({ topic: topic(), keepDays: 14, archiveDays: 30, now: 100 * DAY }),
  );
  assert.equal(buttons(active.rendered, 'Rétablir le topic').length, 0);
  buttons(active.rendered, 'Archiver le topic')[0].props.onClick();
  assert.deepEqual(feedState.saved, [{ status: 'archived' }]);

  resetFeed();
  const archived = await mount({ topic: topic({ status: 'archived' }) });
  assert.equal(buttons(archived.rendered, 'Archiver le topic').length, 0);
  buttons(archived.rendered, 'Rétablir le topic')[0].props.onClick();
  assert.deepEqual(feedState.saved, [{ status: 'active' }]);
  assert.equal(findAll(byLabel(archived.rendered, 'Conservation'), (node) => node.type === 'li').length, 2);

  resetFeed();
  const merged = await mount({ topic: topic({ status: 'archived', mergedInto: 't2' }) });
  assert.equal(buttons(merged.rendered, 'Rétablir le topic').length, 0);
  assert.equal(buttons(merged.rendered, 'Archiver le topic').length, 0);
  assert.match(textOf(merged.rendered), /Ce topic a été fusionné dans un autre : il ne se rétablit pas\./);

  feedState.busy = true;
  const busy = await mount();
  assert.equal(buttons(busy.rendered, 'Archiver le topic')[0].props.disabled, true);
  const busyArchived = await mount({ topic: topic({ status: 'archived' }) });
  assert.equal(buttons(busyArchived.rendered, 'Rétablir le topic')[0].props.disabled, true);
});

test('the retention gets the setting of the project and of the machine, and the clock', async () => {
  resetFeed();
  const { rendered } = await mount({
    keepDays: 7,
    archiveDays: 3,
    now: 50 * DAY,
    topic: topic({ createdAt: 49 * DAY }),
  });
  assert.deepEqual(
    findAll(byLabel(rendered, 'Conservation'), (node) => node.type === 'li')
      .map((node) => textOf(node))
      .slice(1),
    [
      'Les éléments « À classer » sont gardés 7 jours (réglage « Topics du projet »).',
      `Archivé après 3 jours sans contribution (réglage « Topics de la machine ») : échéance le ${formatDateTime(52 * DAY)}.`,
    ],
  );
});

const neighbour = (id, over = {}) => ({
  topic: topic({ id, title: `Voisin ${id}`, projectId: 'p1' }),
  score: 0.5,
  sharedWords: ['agenda'],
  sharedSources: 1,
  ...over,
});

test('the topics close to this one are told as such: being read, not read, none, or archived', async () => {
  resetFeed();
  feedState.neighbours = { list: null, error: null };
  const reading = await mount();
  assert.match(
    textOf(findAll(reading.rendered, (node) => node.props?.role === 'status')[0]),
    /Lecture des topics voisins…/,
  );
  feedState.neighbours = { list: null, error: 'Base illisible' };
  const failed = await mount();
  assert.equal(textOf(findAll(failed.rendered, (node) => node.props?.role === 'alert')[0]), 'Base illisible');
  assert.equal(findAll(failed.rendered, (node) => node.props?.role === 'status').length, 0);
  feedState.neighbours = { list: [], error: null };
  assert.match(textOf((await mount()).rendered), /Aucun topic voisin\./);
  assert.match(
    textOf((await mount({ topic: topic({ status: 'archived' }) })).rendered),
    /Un topic archivé n’a pas de voisins\./,
  );
  assert.equal(byLabel((await mount()).rendered, 'Topics voisins'), undefined);
});

test('each neighbour is a link with what it shares, and « Proposer une fusion » opens the two directions', async () => {
  resetFeed();
  feedState.neighbours = {
    list: [neighbour('t2'), neighbour('t3', { sharedWords: [], sharedSources: 0, score: 0.25 })],
    error: null,
  };
  const { rendered, updates } = await mount();
  const list = byLabel(rendered, 'Topics voisins');
  const items = findAll(list, (node) => node.type === 'li');
  assert.deepEqual(
    items.map((node) => textOf(node)),
    [
      'Voisin t2Proposer une fusion50 % des mots · agenda · 1 source commune',
      'Voisin t3Proposer une fusion25 % des mots',
    ],
  );
  assert.deepEqual(
    findAll(list, (node) => node.type === 'a').map((node) => node.props.href),
    ['#/p/p1/topics/t2', '#/p/p1/topics/t3'],
  );
  assert.equal(
    textOf(
      findAll(rendered, (node) => node.props?.className === 'topic-detail-sec').find((node) =>
        textOf(node).startsWith('Topics voisins'),
      ),
    ),
    'Topics voisins2',
  );
  assert.equal(byLabel(rendered, 'Sens de la fusion'), undefined);
  buttons(rendered, 'Proposer une fusion')[1].props.onClick();
  assert.deepEqual(updates, [{ index: CONFIRMING, value: 't3' }]);
});

test('the direction of a merge is chosen once, only for the neighbour asked, and can be dropped', async () => {
  resetFeed();
  feedState.neighbours = { list: [neighbour('t2'), neighbour('t3')], error: null };
  const asked = await mount({}, [undefined, undefined, undefined, 't3']);
  const group = byLabel(asked.rendered, 'Sens de la fusion');
  assert.equal(
    findAll(asked.rendered, (node) => node.props?.role === 'group' && node.props['aria-label'] === 'Sens de la fusion')
      .length,
    1,
  );
  assert.deepEqual(
    buttons(asked.rendered, 'Proposer une fusion').length,
    1,
    'the neighbour being decided has no second button',
  );
  assert.match(
    textOf(group),
    /Le topic fusionné est archivé ; ses contributions, ses sources et ses abonnements passent à l’autre\./,
  );
  const choices = findAll(group, (node) => node.type === 'button');
  assert.deepEqual(
    choices.map((node) => textOf(node)),
    ['Fusionner « Agenda » dans « Voisin t3 »', 'Fusionner « Voisin t3 » dans « Agenda »', 'Annuler'],
  );
  choices[1].props.onClick();
  await settle();
  assert.deepEqual(feedState.merged, [['t3', 't1', '« Voisin t3 » est fusionné dans « Agenda » et archivé.']]);
  assert.deepEqual(asked.updates.at(-1), { index: CONFIRMING, value: null }, 'the question closes once it is done');
  choices[0].props.onClick();
  await settle();
  assert.deepEqual(feedState.merged.at(-1), ['t1', 't3', '« Agenda » est fusionné dans « Voisin t3 » et archivé.']);
  assert.equal(findAll(byLabel(asked.rendered, 'Topics voisins'), (node) => node.type === 'li').length, 2);
  const dropped = await mount({}, [undefined, undefined, undefined, 't3']);
  findAll(byLabel(dropped.rendered, 'Sens de la fusion'), (node) => node.type === 'button')[2].props.onClick();
  assert.deepEqual(dropped.updates, [{ index: CONFIRMING, value: null }], 'dropped without asking the server');
  assert.equal(feedState.merged.length, 2);
});

test('a merge that fails leaves the question open, and a tab that is busy cannot start one', async () => {
  resetFeed();
  feedState.neighbours = { list: [neighbour('t2')], error: null };
  feedState.mergeResult = false;
  const failing = await mount({}, [undefined, undefined, undefined, 't2']);
  findAll(byLabel(failing.rendered, 'Sens de la fusion'), (node) => node.type === 'button')[0].props.onClick();
  await settle();
  assert.equal(feedState.merged.length, 1);
  assert.deepEqual(failing.updates, [], 'still open: the error is shown above');
  feedState.busy = true;
  const busy = await mount({}, [undefined, undefined, undefined, 't2']);
  assert.ok(
    findAll(byLabel(busy.rendered, 'Sens de la fusion'), (node) => node.type === 'button')
      .slice(0, 2)
      .every((node) => node.props.disabled),
  );
  const closed = await mount();
  assert.equal(buttons(closed.rendered, 'Proposer une fusion')[0].props.disabled, true);
});

test('the component reads the feed of the topic it is given', async () => {
  resetFeed();
  const given = topic({ id: 't9', status: 'archived' });
  await mount({ topic: given });
  assert.deepEqual(feedState.sources, [given]);
});

const wire = (over = {}) => ({ ...topic({ id: 't2', title: 'Voisin' }), items: 3, unseen: 1, ...over });

test('the neighbours are read from the server, and an entry that does not follow the contract is dropped', async () => {
  const { parseTopicNeighbours } = await import('../shared/topic-views.ts');
  const read = parseTopicNeighbours([
    { topic: wire(), score: 0.5, sharedWords: ['agenda', 4, 'ics'], sharedSources: 2 },
    { topic: wire(), score: 0.25, sharedWords: [], sharedSources: 0 },
    { topic: { id: 'broken' }, score: 0.5, sharedWords: [], sharedSources: 0 },
    { topic: wire(), sharedWords: [], sharedSources: 0 },
    { topic: wire(), score: 0.5, sharedWords: [] },
    { topic: wire(), score: 0.5, sharedWords: 'x', sharedSources: 0 },
    { score: 0.5, sharedWords: [], sharedSources: 0 },
    null,
  ]);
  assert.deepEqual(
    read.map((entry) => [entry.topic.id, entry.topic.title, entry.score, entry.sharedWords, entry.sharedSources]),
    [
      ['t2', 'Voisin', 0.5, ['agenda', 'ics'], 2],
      ['t2', 'Voisin', 0.25, [], 0],
    ],
  );
  assert.deepEqual(parseTopicNeighbours([]), []);
  for (const refused of [null, {}, 'x']) assert.equal(parseTopicNeighbours(refused), null);
});

test('the calls of the tab go to the routes of the topic', async () => {
  const sent = [];
  const answer = async (path, init) => {
    sent.push([path, init?.method, init?.body]);
    return [];
  };
  const tree = await createTree({
    'api.ts': {
      ApiError,
      api: answer,
      apiParsed: async (path, parse, init) => parse(await answer(path, init)),
      apiPath: (strings, ...values) => strings.reduce((out, part, i) => `${out}${part}${values[i] ?? ''}`, ''),
    },
  }).load('topics/topic-api.ts');
  assert.deepEqual(await tree.loadTopicNeighbours('t1'), []);
  await tree.patchTopic('t1', { accepts: ['slack'], sources: [{ kind: 'branch', ref: 'dev' }] });
  await tree.mergeTopic('t1', 't2');
  assert.deepEqual(sent, [
    ['/api/topics/t1/neighbours', undefined, undefined],
    ['/api/topics/t1', 'PATCH', JSON.stringify({ accepts: ['slack'], sources: [{ kind: 'branch', ref: 'dev' }] })],
    ['/api/topics/t1/merge', 'POST', JSON.stringify({ into: 't2' })],
  ]);
});
