import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, fakeReact, findAll, h, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-12] The report of a council as the detail of the Council space: a heading of level 2 inside the space, the
// deletion of a council that is over, and the notes of a missing or unreadable one. The sections of the report have
// their own tests; the real view runs here as a plain function, the network, the store and the polling replaced.

const world = { projects: [], polling: null, went: [] };
const stubs = {
  'ActivityStatus.tsx': {
    ActivityStatus: function ActivityStatus({ children }) {
      return h('span', null, children);
    },
  },
  'api.ts': {
    ApiError: class ApiError extends Error {},
    apiBase: () => 'machine-a',
    cancelCouncil: async () => {},
    councilExportUrl: (id) => `/export/${id}`,
    councilImageUrl: (id, n) => `/image/${id}/${n}`,
    getCouncil: async () => {},
    markOperationSeen: () => {},
    recordCouncilOutcome: async () => {},
    startCouncilSession: async () => {},
  },
  'async-action.ts': {
    useAsyncAction: () => ({ run: async () => {}, busy: false, error: null, setError() {} }),
  },
  'DelayedActionButton.tsx': { DelayedActionButton: function DelayedActionButton() {} },
  'Markdown.tsx': { Markdown: function Markdown() {} },
  'NewSessionForm.tsx': { NewSessionForm: function NewSessionForm() {} },
  'polling.tsx': {
    usePolling: (fetcher, interval, options) => {
      world.polling = { fetcher, interval, options };
      return async () => {};
    },
  },
  'route.ts': { go: (path) => world.went.push(path), href: (path) => path },
  'store.tsx': { useStore: () => ({ projects: world.projects }) },
};

const NOW = 1_000_000;
const CLAUDE = { agent: 'claude', model: null, effort: null };
const run = (over = {}) => ({
  id: 'r1',
  projectId: null,
  origin: 'web',
  question: 'Faut-il réécrire le serveur ?',
  context: '',
  images: [],
  status: 'succeeded',
  phase: 'finished',
  startedAt: NOW - 90_000,
  finishedAt: NOW,
  readProject: false,
  webAccess: false,
  advisors: [],
  answers: [],
  reviews: [],
  letters: {},
  synthesis: null,
  settings: { chairman: CLAUDE },
  ...over,
});

// The view run as a plain function: `states` feed its useState calls (run, failure, missing, machine, clock).
async function view(states, onDelete = () => {}, onLeave = () => {}) {
  const fake = fakeReact(states);
  const { CouncilRunView } = await createTree(stubs, fake.react).load('CouncilRunView.tsx');
  return CouncilRunView({ councilId: 'r1', onDelete, onLeave });
}
const states = (over, rest = {}) => [run(over), rest.error ?? null, rest.missing ?? false, undefined, NOW];

const byComponent = (name) => (node) => typeof node.type === 'function' && node.type.name === name;
const byClass = (name) => (node) =>
  String(node.props?.className ?? '')
    .split(' ')
    .includes(name);

test('the report is a block of the space: a heading of level 2 and no page around it', async () => {
  const tree = await view(states({}));
  assert.equal(tree.props.className, 'council-view', 'no pane of its own: the space is the page');
  assert.deepEqual(
    findAll(tree, (node) => node.type === 'h1'),
    [],
    'the space holds the one heading of level 1',
  );
  const [head] = findAll(tree, (node) => node.type === 'h2' && node.props.children !== undefined);
  assert.equal(textOf(head), 'Council terminé');
  assert.equal(findAll(tree, byClass('council-run-status'))[0].props.className, 'council-run-status succeeded');
  assert.equal(findAll(tree, (node) => node.type === 'header')[0].props.className, 'pane-head');
});

test('a council that is over can be deleted from its header, and the button hands its id to the owner', async () => {
  for (const status of ['succeeded', 'failed', 'cancelled', 'interrupted']) {
    const deleted = [];
    const tree = await view(states({ status }), (id) => deleted.push(id));
    const buttons = findAll(tree, byComponent('DelayedActionButton')).filter(
      (node) => node.props.title === 'Supprime ce council et son rapport',
    );
    assert.equal(buttons.length, 1, status);
    assert.equal(textOf(buttons[0].props.children), 'Supprimer');
    assert.deepEqual(deleted, [], 'delayed: nothing is deleted by drawing the button');
    buttons[0].props.onAction();
    assert.deepEqual(deleted, ['r1'], status);
    // It sits in the header, after the title and the facts.
    const [head] = findAll(tree, (node) => node.type === 'header');
    assert.ok(findAll(head, byComponent('DelayedActionButton')).includes(buttons[0]));
  }
});

test('a council that runs cannot be deleted, and shows its progress instead of the report', async () => {
  const tree = await view(states({ status: 'running', phase: 'answering', finishedAt: null }));
  assert.equal(
    findAll(tree, byComponent('DelayedActionButton')).filter((node) => node.props.title?.startsWith('Supprime')).length,
    0,
  );
  assert.equal(findAll(tree, byComponent('Progress')).length, 1);
  assert.equal(
    textOf(findAll(tree, (node) => node.type === 'h2' && node.props.children !== undefined)[0]),
    'Council en cours',
  );
});

test('« Continuer en arrière-plan » hands the leaving to the owner of the report instead of navigating', async () => {
  const left = [];
  const tree = await view(
    states({ status: 'running', phase: 'answering', finishedAt: null }),
    () => {},
    () => left.push('left'),
  );
  const [progress] = findAll(tree, byComponent('Progress'));
  assert.equal(typeof progress.props.onLeave, 'function');
  const rendered = progress.type(progress.props);
  const buttons = findAll(rendered, (node) => node.type === 'button');
  assert.deepEqual(buttons.map(textOf), ['Annuler', 'Continuer en arrière-plan']);
  assert.deepEqual(left, [], 'drawing the button leaves nothing');
  buttons[1].props.onClick();
  assert.deepEqual(left, ['left']);
  // The council goes on: the button names no route and the page stays where it is.
  assert.equal(world.went.length, 0);
});

test('the facts under the title say where the council was held and how', async () => {
  const meta = async (over) => textOf(findAll(await view(states(over)), byClass('council-view-meta'))[0]);
  assert.match(await meta({}), /^Hors projet · \S/);
  assert.match(await meta({ webAccess: true, origin: 'slack' }), /^Hors projet · accès web · lancé depuis Slack · /);
  world.projects = [{ id: 'a', name: 'Atelier' }];
  assert.match(await meta({ projectId: 'a', readProject: true }), /^Projet Atelier · lecture du dépôt · /);
  assert.match(await meta({ projectId: 'a' }), /^Projet Atelier · sans lecture du dépôt · /);
  assert.match(await meta({ projectId: 'gone' }), /^Projet supprimé · sans lecture du dépôt · /);
  world.projects = [];
});

test('a council that does not exist (any more) says so inside the space, with a way out', async () => {
  const tree = await view([null, null, true, undefined, NOW]);
  assert.equal(tree.props.className, 'council-view');
  assert.equal(textOf(findAll(tree, (node) => node.type === 'h2')[0]), 'Council introuvable');
  assert.deepEqual(
    findAll(tree, (node) => node.type === 'h1'),
    [],
  );
  const [link] = findAll(tree, (node) => node.type === 'a');
  assert.equal(textOf(link), 'Retour à l’accueil');
  assert.equal(link.props.href, '#/');
  assert.match(textOf(findAll(tree, byClass('empty-hint'))[0]), /^Ce council n’existe pas ou a été supprimé\./);
});

test('while the council loads the space says so, and a failed load says why', async () => {
  const loading = await view([null, null, false, undefined, NOW]);
  assert.equal(loading.props.className, 'council-view');
  assert.equal(textOf(findAll(loading, byComponent('ActivityStatus'))[0].props.children), 'Chargement du council…');
  const failed = await view([null, 'Délai dépassé', false, undefined, NOW]);
  const [alert] = findAll(failed, (node) => node.props?.role === 'alert');
  assert.equal(textOf(alert), 'Chargement impossible : Délai dépassé');
  assert.equal(findAll(failed, byComponent('ActivityStatus')).length, 0);
});

// [SPEC-UI-15] The project that receives the follow-ups of a council held outside any project: a search field, not a
// drop-down list. The picker runs as a plain function; the search field stays unexpanded.
async function projectPicker(run, value, onChange = () => {}) {
  const { ProjectPicker } = await createTree(stubs, fakeReact().react).load('CouncilRunView.tsx');
  return ProjectPicker({ run, value, onChange });
}
const pickerField = (tree) => findAll(tree, byComponent('PickerField'))[0];

test('the project of a council held outside any project is a search field naming the chosen one', async () => {
  world.projects = [
    { id: 'a', name: 'Atelier', path: '/ateliers/a', color: null, paused: false },
    { id: 'b', name: 'Labo', path: '/ateliers/b', color: '#aa5500', paused: true },
  ];
  const picked = [];
  const tree = await projectPicker(run({ projectId: null }), 'b', (id) => picked.push(id));
  assert.equal(
    tree.type,
    'div',
    'a div, not a label: a click on a match must not reach the button that opens the field',
  );
  assert.equal(tree.props.className, 'council-field');
  const { props } = pickerField(tree);
  assert.equal(props.label, 'Projet');
  assert.equal(props.value, 'Labo');
  assert.deepEqual(
    props.items.map((item) => [item.id, item.label, item.detail]),
    [
      ['a', 'Atelier', '/ateliers/a'],
      ['b', 'Labo (en pause)', '/ateliers/b'],
    ],
  );
  assert.deepEqual(
    findAll(tree, (node) => node.type === 'select' || node.type === 'label'),
    [],
  );
  props.onPick({ id: 'a' });
  assert.deepEqual(picked, ['a']);
  world.projects = [];
});

test('a council that has its project names it, with nothing to choose; without any project it says so', async () => {
  world.projects = [{ id: 'a', name: 'Atelier', path: '/ateliers/a', color: null, paused: false }];
  const own = await projectPicker(run({ projectId: 'a' }), 'a');
  assert.equal(own.type, 'p');
  assert.equal(textOf(own), 'Projet : Atelier');
  assert.equal(pickerField(own), undefined);
  // The project of the council was deleted: the follow-ups go to a project to pick.
  assert.equal(pickerField(await projectPicker(run({ projectId: 'gone' }), 'a')).props.value, 'Atelier');
  world.projects = [];
  const none = await projectPicker(run({ projectId: null }), '');
  assert.equal(none.type, 'p');
  assert.equal(textOf(none), 'Aucun projet : créez-en un depuis l’accueil.');
});
