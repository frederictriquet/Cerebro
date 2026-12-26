import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, expand, fakeReact, findAll, textOf } from './fixtures/component-harness.mjs';
import { formatDateTime } from '../web/src/format.ts';

// [SPEC-TP-7] The inspector of a topic: what a session reads of it, what it is linked to, what happened to it.
globalThis.window = { location: { hash: '' } };

const store = { sessions: [], tasks: [] };
const stubs = { 'store.tsx': { useStore: () => store } };
const model = await createTree(stubs).load('topics/topic-inspector-model.ts');

const topic = (over = {}) => ({
  id: 't1',
  slug: 'agenda-outlook',
  title: 'Agenda Outlook',
  status: 'active',
  projectId: 'p1',
  createdAt: 1_000_000,
  updatedAt: 2_000_000,
  mergedInto: null,
  sources: [],
  subscribers: [],
  synthesisVersion: 2,
  ...over,
});
const synthesis = (over = {}) => ({
  text: 'Le flux est lu.',
  decisions: [{ id: 'D1', date: '2026-12-18', statement: 'Lecture seule', itemIds: [] }],
  questions: [],
  facts: [],
  actions: [],
  ...over,
});
const version = (over = {}) => ({
  topicId: 't1',
  version: 2,
  added: [],
  contributions: 3,
  createdAt: 1_500_000,
  ...over,
});

test('the tabs of the right panel are the links, the feed and the history: the chronology has a column of its own', () => {
  assert.deepEqual(
    model.INSPECTOR_TABS.map((tab) => [tab.value, tab.label]),
    [
      ['links', 'Liens'],
      ['feed', 'Alimentation'],
      ['history', 'Historique'],
    ],
  );
});

test('a session is told what it reads: the whole synthesis, then what the latest version added', () => {
  const added = [{ kind: 'decision', ref: 'D2', text: 'Livrée' }];
  const full = model.sessionPreview(topic(), synthesis(), [version({ added })], true);
  assert.equal(full.note, null);
  assert.match(
    full.first,
    /^\[Topic « Agenda Outlook » · synthèse\]\nLe flux est lu\.\nDécisions :\n- D1 \(2026-12-18\) : Lecture seule$/,
  );
  assert.match(
    full.next,
    /^\[Topic « Agenda Outlook » · nouveautés depuis ton dernier tour\]\n- .*D2.*\nSynthèse complète : `cerebro_topic` avec `action: "show"` et `slug: "agenda-outlook"` \(sans cet outil : cerebro-topic show agenda-outlook\)$/,
  );
  assert.equal(model.sessionPreview(topic(), synthesis(), [version()], true).next, null, 'a version that adds nothing');
  const older = [{ kind: 'decision', ref: 'D1', text: 'Ancienne' }];
  const latest = model.sessionPreview(
    topic(),
    synthesis(),
    [version({ added }), version({ version: 1, added: older })],
    true,
  );
  assert.match(latest.next, /D2/, 'the versions come latest first: the news are the ones of the first');
  assert.doesNotMatch(latest.next, /Ancienne/);
  assert.equal(model.sessionPreview(topic(), synthesis(), null, null).next, null, 'versions not read yet');
  assert.equal(
    model.sessionPreview(topic({ projectId: null }), synthesis(), [], null).note,
    null,
    'no project: no setting to apply',
  );
});

test('a session reads nothing from an archived topic, a project that unchecked the news, or a topic with no synthesis', () => {
  const none = (preview) => [preview.first, preview.next];
  const archived = model.sessionPreview(topic({ status: 'archived' }), synthesis(), [], true);
  assert.match(archived.note, /archivé/);
  assert.deepEqual(none(archived), [null, null]);
  const unchecked = model.sessionPreview(topic(), synthesis(), [], false);
  assert.match(unchecked.note, /décochée pour le projet de ce topic/);
  assert.deepEqual(none(unchecked), [null, null]);
  const empty = model.sessionPreview(topic(), null, [], true);
  assert.match(empty.note, /Pas encore de synthèse/);
  assert.deepEqual(none(empty), [null, null]);
  assert.match(
    model.sessionPreview(topic({ status: 'archived' }), null, [], false).note,
    /archivé/,
    'archived comes first',
  );
  assert.match(model.sessionPreview(topic(), null, [], false).note, /décochée/, 'then the setting of the project');
});

test('the tasks a topic follows are named by their words, and a task that is gone says so', () => {
  const sources = [
    { kind: 'task', ref: 'k1' },
    { kind: 'slack', ref: 'C1' },
    { kind: 'task', ref: 'gone' },
  ];
  const tasks = [
    { id: 'k1', text: `Lire le flux ICS\nPuis le tester`, projectId: 'p1' },
    { id: 'k2', text: 'Autre', projectId: 'p1' },
  ];
  assert.deepEqual(model.linkedTasks(sources, tasks), [
    { id: 'k1', label: 'Lire le flux ICS', projectId: 'p1' },
    { id: 'gone', label: 'Tâche supprimée', projectId: null },
  ]);
  assert.deepEqual(model.linkedTasks([], tasks), []);
});

test('a Slack source is a channel or a thread of it', () => {
  assert.equal(model.slackSourceLine('C0123ABC'), 'Canal C0123ABC');
  assert.equal(model.slackSourceLine('C0123ABC:1700000000.000100'), 'Fil C0123ABC · 1700000000.000100');
});

test('the history lists the creation, the versions, the merges and the archiving, the latest first', () => {
  const others = [
    { id: 'o1', title: 'Doublon', updatedAt: 1_800_000, mergedInto: 't1' },
    { id: 'o2', title: 'Sans rapport', updatedAt: 1_900_000, mergedInto: 'x' },
    { id: 'o3', title: 'Cible', updatedAt: 1, mergedInto: null },
  ];
  const events = model.historyEvents(
    topic(),
    [
      version({ version: 2, createdAt: 1_600_000 }),
      version({ version: 1, createdAt: 1_200_000, added: [{ kind: 'decision', ref: 'D1', text: 'x' }] }),
    ],
    others,
  );
  assert.deepEqual(
    events.map((event) => [event.at, event.text]),
    [
      [1_800_000, '« Doublon » fusionné dans ce topic'],
      [1_600_000, 'Synthèse n° 2 · texte mis à jour · 3 contributions'],
      [1_200_000, 'Synthèse n° 1 · + D1 · 3 contributions'],
      [1_000_000, 'Topic créé'],
    ],
  );
  const merged = model.historyEvents(topic({ status: 'archived', mergedInto: 'o3' }), [], others);
  assert.deepEqual(
    merged.map((event) => event.text),
    ['Fusionné dans « Cible »', '« Doublon » fusionné dans ce topic', 'Topic créé'],
  );
  assert.equal(
    model.historyEvents(topic({ status: 'archived', mergedInto: 'gone' }), null, [])[0].text,
    'Fusionné dans « un topic supprimé »',
  );
  const archived = model.historyEvents(topic({ status: 'archived' }), null, []);
  assert.deepEqual(
    archived.map((event) => [event.at, event.text]),
    [
      [2_000_000, 'Archivé'],
      [1_000_000, 'Topic créé'],
    ],
  );
  const same = model.historyEvents(topic({ updatedAt: 1_000_000, status: 'archived' }), null, []);
  assert.deepEqual(
    same.map((event) => event.key),
    ['archived', 'created'],
    'at the same time, the later event comes first',
  );
});

const mountLinks = async (props) => {
  const fake = fakeReact([]);
  const tree = await createTree(stubs, fake.react).load('topics/TopicLinks.tsx');
  return expand(tree.TopicLinks(props));
};
const gestures = (over = {}) => ({ busy: false, unsubscribe: async () => true, ...over });
const linksProps = (over = {}) => ({
  topic: topic(),
  synthesis: synthesis(),
  versions: [version()],
  injectNews: true,
  gestures: gestures(),
  ...over,
});
const sectionList = (tree, label) => findAll(tree, (node) => node.props?.['aria-label'] === label)[0];

test('« Liens » shows what a session reads, with the first turn and the turns after it', async () => {
  store.sessions = [];
  store.tasks = [];
  const added = [{ kind: 'fact', ref: 'CI', text: '2 échecs' }];
  const rendered = await mountLinks(linksProps({ versions: [version({ added })] }));
  assert.match(textOf(sectionList(rendered, 'Premier tour')), /\[Topic « Agenda Outlook » · synthèse\]/);
  assert.match(textOf(sectionList(rendered, 'Tours suivants')), /nouveautés depuis ton dernier tour/);
  assert.match(textOf(rendered), /Au premier tour qui suit l’abonnement/);
  assert.match(textOf(rendered), /Aux tours suivants, ce que la dernière version a ajouté/);
  const quiet = await mountLinks(linksProps());
  assert.equal(sectionList(quiet, 'Tours suivants'), undefined);
  assert.match(textOf(quiet), /Aux tours suivants, rien tant qu’une version n’ajoute pas de décision ni de fait/);
  const held = await mountLinks(linksProps({ injectNews: false }));
  assert.equal(sectionList(held, 'Premier tour'), undefined);
  assert.match(textOf(held), /L’injection des nouveautés est décochée/);
});

test('« Liens » lists the subscribed sessions with a way to unsubscribe each, and says when there is none', async () => {
  store.sessions = [{ id: 's 1', title: 'Refonte agenda', status: 'idle', createdAt: 1 }];
  const asked = [];
  const rendered = await mountLinks(
    linksProps({
      topic: topic({ subscribers: ['s 1', 'gone'] }),
      gestures: gestures({ unsubscribe: async (id) => asked.push(id) }),
    }),
  );
  const list = sectionList(rendered, 'Sessions abonnées');
  assert.deepEqual(
    findAll(list, (node) => node.type === 'li').map((node) => textOf(node)),
    ['Refonte agendaDésabonner', 'Session terminée ou supprimée' + 'Désabonner'],
  );
  assert.deepEqual(
    findAll(list, (node) => node.type === 'a').map((node) => node.props.href),
    ['#/s/s%201'],
  );
  const buttons = findAll(list, (node) => node.type === 'button');
  assert.deepEqual(
    buttons.map((node) => node.props['aria-label']),
    ['Désabonner : Refonte agenda', 'Désabonner : Session terminée ou supprimée'],
  );
  buttons[1].props.onClick();
  assert.deepEqual(asked, ['gone']);
  assert.ok(buttons.every((node) => node.props.disabled === false));
  const busy = await mountLinks(
    linksProps({ topic: topic({ subscribers: ['gone'] }), gestures: gestures({ busy: true }) }),
  );
  assert.equal(findAll(busy, (node) => node.type === 'button')[0].props.disabled, true);
  const none = await mountLinks(linksProps());
  assert.equal(sectionList(none, 'Sessions abonnées'), undefined);
  assert.match(textOf(none), /Aucune session abonnée : « Injecter dans une session… » en abonne une\./);
});

test('« Liens » lists the tasks, the Slack threads and the meetings the topic follows', async () => {
  store.sessions = [];
  store.tasks = [{ id: 'k 1', text: 'Lire le flux', projectId: 'p1' }];
  const sources = [
    { kind: 'task', ref: 'k 1' },
    { kind: 'task', ref: 'gone' },
    { kind: 'slack', ref: 'C1:1.2' },
    { kind: 'slack', ref: 'C2' },
    { kind: 'meeting', ref: 'event-key' },
    { kind: 'branch', ref: 'feature/ics' },
    { kind: 'file', ref: 'docs/a.md' },
  ];
  const rendered = await mountLinks(linksProps({ topic: topic({ sources }) }));
  const tasks = sectionList(rendered, 'Tâches liées');
  assert.deepEqual(
    findAll(tasks, (node) => node.type === 'li').map((node) => textOf(node)),
    ['Lire le flux', 'Tâche supprimée'],
  );
  assert.deepEqual(
    findAll(tasks, (node) => node.type === 'a').map((node) => node.props.href),
    ['#/p/p1/tasks/k%201'],
  );
  assert.deepEqual(
    findAll(sectionList(rendered, 'Fils Slack'), (node) => node.type === 'li').map((node) => textOf(node)),
    ['Fil C1 · 1.2', 'Canal C2'],
  );
  assert.deepEqual(
    findAll(sectionList(rendered, 'Réunions'), (node) => node.type === 'li').map((node) => textOf(node)),
    ['event-key'],
  );
  assert.doesNotMatch(
    textOf(rendered),
    /feature\/ics|docs\/a\.md/,
    'branches and files belong to the feed of the topic',
  );
  const bare = await mountLinks(linksProps());
  for (const text of ['Aucune tâche liée.', 'Aucun fil ni canal suivi.', 'Aucune réunion suivie.'])
    assert.match(textOf(bare), new RegExp(text.replace('.', '\\.')));
  const headings = findAll(rendered, (node) => node.props?.className === 'topic-detail-sec').map((node) =>
    textOf(node),
  );
  assert.deepEqual(
    headings.slice(2),
    ['Tâches liées2', 'Fils Slack2', 'Réunions1'],
    'each section says how many it lists, the sessions being 0 here',
  );
});

test('« Historique » dates each event and says while the versions are being read', async () => {
  const fake = fakeReact([]);
  const tree = await createTree(stubs, fake.react).load('topics/TopicHistory.tsx');
  const rendered = expand(tree.TopicHistory({ topic: topic(), versions: [version()], others: [] }));
  const list = sectionList(rendered, 'Historique du topic');
  assert.deepEqual(
    findAll(list, (node) => node.type === 'li').map((node) => textOf(node)),
    [
      `${formatDateTime(1_500_000)} Synthèse n° 2 · texte mis à jour · 3 contributions`,
      `${formatDateTime(1_000_000)} Topic créé`,
    ],
  );
  assert.equal(findAll(rendered, (node) => node.props?.role === 'status').length, 0);
  assert.equal(textOf(findAll(rendered, (node) => node.props?.className === 'meta')[0]), '2');
  const withMerge = expand(
    tree.TopicHistory({
      topic: topic(),
      versions: [],
      others: [{ id: 'o1', title: 'Doublon', updatedAt: 1_700_000, mergedInto: 't1' }],
    }),
  );
  assert.deepEqual(
    findAll(sectionList(withMerge, 'Historique du topic'), (node) => node.type === 'li').map((node) => textOf(node)),
    [`${formatDateTime(1_700_000)} « Doublon » fusionné dans ce topic`, `${formatDateTime(1_000_000)} Topic créé`],
  );
  const reading = expand(tree.TopicHistory({ topic: topic(), versions: null, others: [] }));
  assert.match(textOf(findAll(reading, (node) => node.props?.role === 'status')[0]), /Lecture des versions…/);
  assert.equal(findAll(sectionList(reading, 'Historique du topic'), (node) => node.type === 'li').length, 1);
});
