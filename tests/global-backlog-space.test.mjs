import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, provide, settle, textOf } from './fixtures/component-harness.mjs';
import { SUBMIT_HINT } from '../web/src/keys.ts';

// [SPEC-UI-6] The global backlog of the scope « Tous » in the list-and-inspector schema: lines, epic headers, the
// inspector of a task and of an epic, the one-line entry and the space that holds them. Nothing of the former
// screen is lost: « Dispatcher », « Dispatcher l'epic », the target project, edition, deletion, due dates, epics.
// The real components run; the network, the store, the storage and the polling are replaced.

const TARGET_KEY = 'cerebro.global-backlog-target';
const world = {
  rawFailure: false,
  data: null,
  projects: [],
  machineTasks: [],
  launchError: null,
  stored: new Map(),
  collapsed: new Set(),
  asked: [],
  calls: [],
  fail: null,
  polling: null,
  focus: null,
  // The view of the machine, and what the map of the scope « Tous » was asked.
  tasksView: 'list',
  carteAsked: [],
};
const record =
  (name) =>
  async (...args) => {
    world.calls.push([name, ...args]);
    if (world.fail) throw world.rawFailure ? world.fail : new Error(world.fail);
  };
const stubs = {
  'api.ts': {
    getGlobalBacklog: async () => {
      world.calls.push(['getGlobalBacklog']);
      return world.data;
    },
    createGlobalTask: record('createGlobalTask'),
    createGlobalEpic: record('createGlobalEpic'),
    updateGlobalTask: record('updateGlobalTask'),
    updateGlobalEpic: record('updateGlobalEpic'),
    deleteGlobalTask: record('deleteGlobalTask'),
    deleteGlobalEpic: record('deleteGlobalEpic'),
    dispatchGlobalItem: record('dispatchGlobalItem'),
  },
  'store.tsx': { useStore: () => ({ projects: world.projects, tasks: world.machineTasks }) },
  // The sections of the projects and what launches a task have their own tests (tests/project-sections.test.mjs and
  // tests/backlog-reachability.test.mjs): here they are markers, and the scope they get is the one of the space.
  'backlog/launch.tsx': {
    useBacklogLaunch: () => ({
      error: world.launchError,
      setError: (message) => world.calls.push(['launch.setError', message]),
      scopeFor: (projectId) => ({ projectId }),
      dialogs: h('div', { 'data-fn': 'launch-dialogs' }),
    }),
  },
  // The view of the machine, and the state of the map: the graph is the real one, worked out from the tasks of the
  // machine (tests/graph.test.mjs and tests/carte-view.test.mjs cover the graph and the map).
  'backlog/tasks-view.ts': {
    useTasksView: () => [world.tasksView, (view) => world.calls.push(['tasksView', view])],
  },
  'backlog/carte-state.ts': {
    useCarteState: (projectId, active) => {
      world.carteAsked.push([projectId, active]);
      const tasks = world.machineTasks.map((task) => ({ originTaskId: null, ...task }));
      const graph = active
        ? taskGraph({ tasks, epics: [], projects: world.projects, analysis: analyse(tasks) }, MAP_VIEW)
        : null;
      return {
        options: MAP_OPTIONS,
        setOptions: (options) => world.calls.push(['options', options]),
        picked: null,
        setPicked: () => {},
        graph,
        layout: graph === null ? null : layoutGraph(graph),
      };
    },
  },
  'backlog/CarteView.tsx': {
    CarteView: function CarteView(props) {
      return h('div', {
        'data-fn': 'carte',
        'data-pick': props.pick === null ? '' : `${props.pick.projectId}:${props.pick.selection.id}`,
        'data-all': String(props.allProjects),
      });
    },
  },
  // The bars of the map are at the root of the space, above the panels.
  'backlog/CarteBars.tsx': {
    CarteBars: function CarteBars(props) {
      return h('div', { 'data-fn': 'carte-bars', 'data-all': String(props.allProjects) }, props.head);
    },
  },
  'backlog/ProjectSections.tsx': {
    ProjectSections: function ProjectSections() {
      return h('div', { 'data-fn': 'project-sections' });
    },
    ProjectInspector: function ProjectInspector() {
      return h('div', { 'data-fn': 'project-inspector' });
    },
  },
  // The request of the palette that waits for this space ([SPEC-UI-11]).
  'focus-request.ts': {
    // Like the real one: only the request that names this space.
    usePendingFocus: (space) => (world.focus !== null && world.focus.space === space ? world.focus : null),
    consumeFocus: (seq) => world.calls.push(['consumeFocus', seq]),
  },
  'polling.tsx': {
    usePolling: (fetcher, interval, options) => {
      world.polling = { fetcher, interval, options };
      return async () => {
        world.calls.push(['reload']);
      };
    },
  },
  'storage.ts': {
    readStored: (key) => world.stored.get(key) ?? null,
    writeStored: (key, value) => {
      world.calls.push(['writeStored', key, value]);
      return null;
    },
    useStoredFlag: (key, fallback) => {
      world.asked.push(key);
      return [world.collapsed.has(key) || fallback, (next) => world.calls.push(['collapse', key, next])];
    },
  },
  'PickerField.tsx': {
    PickerField: function PickerField(props) {
      return h('button', { type: 'button', 'data-fn': 'picker', 'data-label': props.label }, props.label);
    },
  },
  'DelayedActionButton.tsx': {
    DelayedActionButton: function DelayedActionButton({ children }) {
      return h('button', { type: 'button', 'data-fn': 'delayed' }, children);
    },
  },
};

const gtask = (id, over = {}) => ({
  id,
  text: `Idea ${id}\nDetails of ${id}`,
  epicId: null,
  dueDate: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});
const gepic = (id, over = {}) => ({
  id,
  title: `Epic ${id}`,
  description: '',
  dueDate: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});
const projects = [
  { id: 'a', name: 'Atelier', path: '/work/atelier', color: '#112233', paused: false },
  { id: 'b', name: 'Labo', path: '/work/labo', color: '#445566', paused: true },
  { id: 'c', name: 'Fournil', path: '/work/fournil', color: '#778899', paused: false },
];

function reset(over = {}) {
  Object.assign(world, {
    data: null,
    projects,
    machineTasks: [],
    launchError: null,
    stored: new Map(),
    collapsed: new Set(),
    asked: [],
    calls: [],
    fail: null,
    rawFailure: false,
    polling: null,
    focus: null,
    tasksView: 'list',
    carteAsked: [],
    ...over,
  });
}

// What the lines, the entry and the inspectors get from the space.
const scope = (over = {}) => ({
  epics: [],
  target: 'a',
  act: (fn, fallback) => {
    world.calls.push(['act', fallback]);
    void fn();
  },
  reload: async () => {
    world.calls.push(['reload']);
  },
  reportError: (message) => {
    world.calls.push(['reportError', message]);
  },
  ...over,
});

const real = createTree(stubs);
const { analyse, taskGraph } = await real.load('backlog/graph.ts');
const { layoutGraph } = await real.load('backlog/graph-layout.ts');
const MAP_OPTIONS = { critical: true, hideDone: true, showOthers: false, zoom: 1 };
const MAP_VIEW = { projectId: null, hideDone: true, showOthers: false };
const { GlobalBacklogContext: RealContext } = await real.load('backlog/global-context.ts');
const { GlobalTaskLine, GlobalEpicGroup } = await real.load('backlog/GlobalLines.tsx');
const { GlobalTaskInspector, GlobalEpicInspector } = await real.load('backlog/GlobalInspectors.tsx');
const { GlobalComposer } = await real.load('backlog/GlobalComposer.tsx');
const { DispatchButton } = await real.load('backlog/DispatchButton.tsx');
const render = (element, over) => renderToStaticMarkup(h(RealContext.Provider, { value: scope(over) }, element));

// A component run as a plain function, to read its tree and call its handlers: `states` feed its useState calls in
// order, and the context of the global backlog holds a scope.
async function plain(path, states = [], over) {
  const fake = fakeReact(states);
  const fresh = createTree(stubs, fake.react);
  const { GlobalBacklogContext: Context } = await fresh.load('backlog/global-context.ts');
  provide(Context, scope(over));
  return { ...(await fresh.load(path)), updates: fake.updates };
}

const noop = () => {};
const buttons = (html) =>
  [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) =>
    match[1].replace(/<[^>]*>/g, '').replaceAll('&#x27;', "'"),
  );
const byComponent = (name) => (node) => typeof node.type === 'function' && node.type.name === name;
const byClass = (name) => (node) =>
  String(node.props?.className ?? '')
    .split(' ')
    .includes(name);
const byLabel = (label) => (node) => node.type === 'button' && textOf(node) === label;
const click = (rendered, predicate) => {
  const [node] = findAll(rendered, predicate);
  assert.ok(node, 'the control exists');
  return (node.props.onClick ?? node.props.onAction)();
};
const names = (updates, order) => updates.map(({ index, value }) => [order[index], value]);

test('a line shows the first line of the idea, its due date and « Dispatcher »; the selected one says so', () => {
  reset();
  const idea = gtask('a', { text: '\n First line\nSecond line', dueDate: '2000-01-01' });
  const html = render(h(GlobalTaskLine, { task: idea, selected: false, onSelect: noop }));
  assert.match(
    html,
    /^<li class="task-line todo"><button type="button" class="task-line-title"><span>First line<\/span><\/button>/,
  );
  assert.match(html, /Échéance .*en retard/);
  assert.deepEqual(buttons(html), ['First line', 'Dispatcher']);
  assert.doesNotMatch(html, /aria-current/);
  const selected = render(h(GlobalTaskLine, { task: idea, selected: true, onSelect: noop }));
  assert.match(selected, /^<li class="task-line todo selected"><button[^>]* aria-current="true"/);
  assert.doesNotMatch(render(h(GlobalTaskLine, { task: gtask('b'), selected: false, onSelect: noop })), /Échéance/);
});

test('a click on the title of a line selects it, and its button dispatches that idea', async () => {
  reset();
  const picks = [];
  const { GlobalTaskLine: Line } = await plain('backlog/GlobalLines.tsx');
  const tree = Line({ task: gtask('a'), selected: false, onSelect: () => picks.push('a') });
  click(tree, byClass('task-line-title'));
  assert.deepEqual(picks, ['a']);
  const [dispatch] = findAll(tree, byComponent('DispatchButton'));
  assert.deepEqual([dispatch.props.kind, dispatch.props.id, dispatch.props.label], ['tasks', 'a', 'Dispatcher']);
});

test("an epic header shows its title, its number of tasks, its due date and « Dispatcher l'epic »; its tasks are lines", () => {
  reset();
  const group = {
    epic: gepic('e', { title: 'Plan', dueDate: '2000-01-01' }),
    shown: [gtask('a', { epicId: 'e' }), gtask('b', { epicId: 'e' })],
  };
  const html = render(h(GlobalEpicGroup, { group, selection: null, onSelect: noop }));
  assert.match(html, /<span class="epic-badge">Epic<\/span><span>Plan<\/span>/);
  assert.match(html, /<span class="pill task-status">2 tâches<\/span>/);
  assert.match(html, /<div class="epic-line-actions"><button type="button" class="btn primary"/);
  assert.match(html, /Échéance .*en retard/);
  assert.deepEqual(buttons(html), [
    '▾',
    'EpicPlan',
    "Dispatcher l'epic",
    'Idea a',
    'Dispatcher',
    'Idea b',
    'Dispatcher',
  ]);
  assert.match(html, /aria-expanded="true" aria-label="Replier l&#x27;epic Plan"/);
  assert.match(html, /title="Déplace l&#x27;epic et ses tâches dans le projet"/);
  assert.match(html, /<ul class="task-lines">/);
  assert.deepEqual(world.asked, ['cerebro.epicCollapsed.e'], 'the collapsed state is kept for this epic');
  const count = (n) =>
    render(
      h(GlobalEpicGroup, {
        group: { epic: gepic('e'), shown: Array.from({ length: n }, (_, i) => gtask(`t${i}`)) },
        selection: null,
        onSelect: noop,
      }),
    ).match(/task-status">([^<]*)</)[1];
  assert.deepEqual([count(0), count(1), count(5)], ['0 tâche', '1 tâche', '5 tâches']);
});

test('a collapsed epic hides its tasks; an empty one says so, and the epic or its task can be the selected row', () => {
  reset({ collapsed: new Set(['cerebro.epicCollapsed.e']) });
  const group = { epic: gepic('e', { title: 'Plan' }), shown: [gtask('a', { epicId: 'e' })] };
  const folded = render(h(GlobalEpicGroup, { group, selection: null, onSelect: noop }));
  assert.deepEqual(buttons(folded), ['▸', 'EpicPlan', "Dispatcher l'epic"]);
  assert.match(folded, /aria-expanded="false" aria-label="Déplier l&#x27;epic Plan"/);
  assert.doesNotMatch(folded, /task-lines/);
  reset();
  const empty = render(h(GlobalEpicGroup, { group: { epic: gepic('e'), shown: [] }, selection: null, onSelect: noop }));
  assert.match(
    empty,
    /<p class="empty-hint">Epic vide : rangez-y des tâches \(champ « Epic » d’une tâche ou de la saisie\)\.<\/p>/,
  );
  assert.doesNotMatch(empty, /task-lines/);
  reset({ collapsed: new Set(['cerebro.epicCollapsed.e']) });
  assert.doesNotMatch(
    render(h(GlobalEpicGroup, { group: { epic: gepic('e'), shown: [] }, selection: null, onSelect: noop })),
    /empty-hint/,
  );
  reset();
  const onEpic = render(h(GlobalEpicGroup, { group, selection: { kind: 'epic', id: 'e' }, onSelect: noop }));
  assert.match(onEpic, /class="epic-line selected"/);
  assert.match(onEpic, /class="epic-line-title" aria-current="true"/);
  assert.doesNotMatch(onEpic, /task-line todo selected/);
  const onTask = render(h(GlobalEpicGroup, { group, selection: { kind: 'task', id: 'a' }, onSelect: noop }));
  assert.match(onTask, /class="task-line todo selected"/);
  assert.doesNotMatch(onTask, /epic-line selected/);
  const sameId = render(h(GlobalEpicGroup, { group, selection: { kind: 'task', id: 'e' }, onSelect: noop }));
  assert.doesNotMatch(sameId, /selected/, 'a task and an epic with the same id are not mixed up');
  const sameTaskId = render(h(GlobalEpicGroup, { group, selection: { kind: 'epic', id: 'a' }, onSelect: noop }));
  assert.doesNotMatch(sameTaskId, /selected/, 'nor an epic and a task with the same id');
  const elsewhere = render(h(GlobalEpicGroup, { group, selection: { kind: 'epic', id: 'other' }, onSelect: noop }));
  assert.doesNotMatch(elsewhere, /selected/, 'the header of another epic is the selected row');
  const two = { epic: gepic('e'), shown: [gtask('a', { epicId: 'e' }), gtask('b', { epicId: 'e' })] };
  const one = render(h(GlobalEpicGroup, { group: two, selection: { kind: 'task', id: 'b' }, onSelect: noop }));
  assert.equal(one.match(/task-line todo selected/g)?.length, 1, 'one line only');
  assert.match(one, /<li class="task-line todo"><button[^>]*><span>Idea a<\/span>/);
});

test('the caret folds and unfolds the epic, its title and its tasks select their row', async () => {
  reset();
  const group = { epic: gepic('e'), shown: [gtask('a', { epicId: 'e' })] };
  const picks = [];
  const open = await plain('backlog/GlobalLines.tsx');
  const tree = open.GlobalEpicGroup({ group, selection: null, onSelect: (selection) => picks.push(selection) });
  click(tree, byClass('epic-line-caret'));
  click(tree, byClass('epic-line-title'));
  const [line] = findAll(tree, byComponent('GlobalTaskLine'));
  line.props.onSelect();
  const [dispatch] = findAll(tree, byComponent('DispatchButton'));
  assert.deepEqual(
    [dispatch.props.kind, dispatch.props.id, dispatch.props.label, dispatch.props.hint],
    ['epics', 'e', "Dispatcher l'epic", "Déplace l'epic et ses tâches dans le projet"],
  );
  assert.deepEqual(picks, [
    { kind: 'epic', id: 'e' },
    { kind: 'task', id: 'a' },
  ]);
  assert.deepEqual(world.calls, [['collapse', 'cerebro.epicCollapsed.e', true]]);
  reset({ collapsed: new Set(['cerebro.epicCollapsed.e']) });
  const folded = await plain('backlog/GlobalLines.tsx');
  click(folded.GlobalEpicGroup({ group, selection: null, onSelect: noop }), byClass('epic-line-caret'));
  assert.deepEqual(world.calls, [['collapse', 'cerebro.epicCollapsed.e', false]]);
});

test('« Dispatcher » needs a target project and says so; with one it moves the item there and reloads', async () => {
  reset();
  const none = render(h(DispatchButton, { kind: 'tasks', id: 'a', label: 'Dispatcher' }), { target: '' });
  assert.match(none, /disabled="" title="Choisissez un projet cible"/);
  const hinted = render(h(DispatchButton, { kind: 'epics', id: 'e', label: "Dispatcher l'epic", hint: 'Hint' }), {
    target: '',
  });
  assert.match(hinted, /title="Choisissez un projet cible"/, 'the reason replaces the hint');
  const ready = render(h(DispatchButton, { kind: 'epics', id: 'e', label: "Dispatcher l'epic", hint: 'Hint' }));
  assert.match(ready, /title="Hint"/);
  assert.match(ready, /class="btn primary"/);
  assert.doesNotMatch(ready, /disabled/);
  assert.doesNotMatch(render(h(DispatchButton, { kind: 'tasks', id: 'a', label: 'Dispatcher' })), /title=|disabled/);
  const loaded = await plain('backlog/DispatchButton.tsx', [], { target: 'c' });
  click(
    loaded.DispatchButton({ kind: 'epics', id: 'e', label: "Dispatcher l'epic" }),
    (node) => node.type === 'button',
  );
  await settle();
  assert.deepEqual(world.calls, [
    ['act', 'Dispatch impossible'],
    ['dispatchGlobalItem', 'epics', 'e', 'c'],
  ]);
});

test('the inspector of an idea offers « Dispatcher », deletion, its text, its due date, its epic and its edition', () => {
  reset();
  const idea = gtask('a', { text: 'Title\nBody', dueDate: '2099-01-01' });
  const html = render(h(GlobalTaskInspector, { task: idea }), { epics: [gepic('e')] });
  assert.deepEqual(buttons(html), [
    'Dispatcher',
    'Supprimer',
    'Effacer',
    '+1 jour',
    '+1 semaine',
    '+1 mois',
    'Epic',
    'Éditer',
  ]);
  assert.match(html, /<strong>Title<\/strong>/);
  assert.match(html, /<pre class="task-text">Title\nBody<\/pre>/);
  assert.match(html, /aria-label="Échéance"/);
  assert.match(html, /data-label="Epic"/);
  assert.doesNotMatch(html, /Epic :/, 'the search field says « Epic : … » itself: no label beside it');
  const bare = render(h(GlobalTaskInspector, { task: gtask('b') }));
  assert.deepEqual(buttons(bare), ['Dispatcher', 'Supprimer', '+1 jour', '+1 semaine', '+1 mois', 'Éditer']);
  assert.doesNotMatch(bare, /data-label="Epic"/, 'no epic field without epic');
  assert.doesNotMatch(bare, /Échéance \w/, 'no due pill without due date');
  assert.match(html, /Échéance \w/);
});

test('an idea is edited in place: « Éditer », « Enregistrer » sends the text, « Annuler » restores it, a blank text is not sent', async () => {
  reset();
  const idea = gtask('a', { text: 'Original' });
  const view = await plain('backlog/GlobalInspectors.tsx', [false, 'Original']);
  click(view.GlobalTaskInspector({ task: idea }), byLabel('Éditer'));
  assert.deepEqual(view.updates, [
    { index: 1, value: 'Original' },
    { index: 0, value: true },
  ]);
  const editing = await plain('backlog/GlobalInspectors.tsx', [true, 'New text']);
  const tree = editing.GlobalTaskInspector({ task: idea });
  const [field] = findAll(tree, (node) => node.type === 'textarea');
  assert.equal(field.props.value, 'New text');
  assert.equal(field.props.rows, 10);
  field.props.onChange({ target: { value: 'Typed' } });
  assert.deepEqual(editing.updates, [{ index: 1, value: 'Typed' }]);
  assert.equal(findAll(tree, byLabel('Enregistrer'))[0].props.disabled, false);
  click(tree, byLabel('Enregistrer'));
  await settle();
  assert.deepEqual(world.calls, [
    ['act', 'Modification impossible'],
    ['updateGlobalTask', 'a', { text: 'New text' }],
  ]);
  assert.deepEqual(editing.updates.slice(1), [{ index: 0, value: false }], 'the edition closes once saved');
  const cancelling = await plain('backlog/GlobalInspectors.tsx', [true, 'Changed']);
  click(cancelling.GlobalTaskInspector({ task: idea }), byLabel('Annuler'));
  assert.deepEqual(cancelling.updates, [
    { index: 1, value: 'Original' },
    { index: 0, value: false },
  ]);
  reset();
  const blank = await plain('backlog/GlobalInspectors.tsx', [true, '   ']);
  const blankTree = blank.GlobalTaskInspector({ task: idea });
  assert.equal(findAll(blankTree, byLabel('Enregistrer'))[0].props.disabled, true);
  click(blankTree, byLabel('Enregistrer'));
  await settle();
  assert.deepEqual(world.calls, [], 'nothing is sent');
});

test('the epic of an idea, its due date and its deletion go through the space; a refusal of the due date is shown', async () => {
  reset();
  const idea = gtask('a', { epicId: 'e', dueDate: '2031-05-06' });
  const view = await plain('backlog/GlobalInspectors.tsx', [false, ''], { epics: [gepic('e'), gepic('f')] });
  const tree = view.GlobalTaskInspector({ task: idea });
  const [dispatch] = findAll(tree, byComponent('DispatchButton'));
  assert.deepEqual([dispatch.props.kind, dispatch.props.id, dispatch.props.label], ['tasks', 'a', 'Dispatcher']);
  const [choice] = findAll(tree, byComponent('EpicChoice'));
  assert.deepEqual([choice.props.value, choice.props.maxTitle, choice.props.epics.length], ['e', 80, 2]);
  choice.props.onChange('f');
  choice.props.onChange('');
  await settle();
  assert.deepEqual(world.calls, [
    ['act', "Changement d'epic impossible"],
    ['updateGlobalTask', 'a', { epicId: 'f' }],
    ['act', "Changement d'epic impossible"],
    ['updateGlobalTask', 'a', { epicId: null }],
  ]);
  const loose = await plain('backlog/GlobalInspectors.tsx', [false, ''], { epics: [gepic('e')] });
  assert.equal(findAll(loose.GlobalTaskInspector({ task: gtask('b') }), byComponent('EpicChoice'))[0].props.value, '');
  reset();
  const [due] = findAll(tree, byComponent('DueControl'));
  assert.equal(due.props.dueDate, '2031-05-06');
  await due.props.onChange('2032-01-01');
  assert.deepEqual(
    world.calls,
    [['updateGlobalTask', 'a', { dueDate: '2032-01-01' }], ['reload']],
    'reloaded once sent',
  );
  due.props.onError('Cannot change');
  assert.deepEqual(world.calls.at(-1), ['reportError', 'Cannot change']);
  reset({ fail: 'Refused by the server' });
  await assert.rejects(due.props.onChange(null), /Refused by the server/);
  assert.deepEqual(world.calls, [['updateGlobalTask', 'a', { dueDate: null }]], 'no reload after a refusal');
  reset();
  click(tree, byComponent('DelayedActionButton'));
  await settle();
  assert.deepEqual(world.calls, [
    ['act', 'Suppression impossible'],
    ['deleteGlobalTask', 'a'],
  ]);
});

test("the inspector of an epic offers « Dispatcher l'epic », its edition and deletion, its description and its due date", () => {
  reset();
  const group = gepic('e', { title: 'Plan', description: 'Context of the plan', dueDate: '2099-01-01' });
  const html = render(h(GlobalEpicInspector, { epic: group, taskCount: 3 }));
  assert.deepEqual(buttons(html), [
    "Dispatcher l'epic",
    'Éditer',
    "Supprimer l'epic",
    'Effacer',
    '+1 jour',
    '+1 semaine',
    '+1 mois',
  ]);
  assert.match(
    html,
    /<span class="epic-badge">Epic<\/span><strong>Plan<\/strong><span class="pill task-status">3 tâches<\/span>/,
  );
  assert.match(html, /<p class="epic-description">Context of the plan<\/p>/);
  assert.match(html, /title="Déplace l&#x27;epic et ses tâches dans le projet"/);
  assert.match(html, /Échéance \w/);
  const bare = render(h(GlobalEpicInspector, { epic: gepic('f'), taskCount: 1 }));
  assert.doesNotMatch(bare, /epic-description/);
  assert.doesNotMatch(bare, /Échéance \w/);
  assert.match(bare, /1 tâche</);
});

test('an epic is edited in a form with its title, description and due date; saving reloads the list, cancelling closes it', async () => {
  reset();
  const epic = gepic('e', { title: 'Plan', description: 'Context', dueDate: '2031-01-01' });
  const toggle = await plain('backlog/GlobalInspectors.tsx', [false]);
  click(toggle.GlobalEpicInspector({ epic, taskCount: 0 }), byLabel('Éditer'));
  assert.deepEqual(toggle.updates, [{ index: 0, value: true }]);
  const open = await plain('backlog/GlobalInspectors.tsx', [true]);
  const tree = open.GlobalEpicInspector({ epic, taskCount: 0 });
  click(tree, byLabel('Éditer'));
  assert.deepEqual(open.updates, [{ index: 0, value: false }], 'the button also closes the form');
  const [form] = findAll(tree, byComponent('EpicForm'));
  assert.deepEqual(
    [
      form.props.initialTitle,
      form.props.initialDescription,
      form.props.initialDueDate,
      form.props.withDueDate,
      form.props.submitLabel,
    ],
    ['Plan', 'Context', '2031-01-01', true, 'Enregistrer'],
  );
  assert.equal(
    findAll(tree, (node) => node.props?.className === 'epic-description').length,
    0,
    'the form replaces the description',
  );
  await form.props.onSubmit('New title', 'New context', null);
  assert.deepEqual(world.calls, [
    ['updateGlobalEpic', 'e', { title: 'New title', description: 'New context', dueDate: null }],
    ['reload'],
  ]);
  assert.deepEqual(open.updates.slice(1), [{ index: 0, value: false }]);
  const cancelling = await plain('backlog/GlobalInspectors.tsx', [true]);
  findAll(cancelling.GlobalEpicInspector({ epic, taskCount: 0 }), byComponent('EpicForm'))[0].props.onCancel();
  assert.deepEqual(cancelling.updates, [{ index: 0, value: false }]);
  reset({ fail: 'Refused by the server' });
  const refused = await plain('backlog/GlobalInspectors.tsx', [true]);
  const [refusedForm] = findAll(refused.GlobalEpicInspector({ epic, taskCount: 0 }), byComponent('EpicForm'));
  await assert.rejects(refusedForm.props.onSubmit('t', 'd', null), /Refused by the server/);
  assert.deepEqual(refused.updates, [], 'the form stays open and shows the refusal itself');
  assert.deepEqual(world.calls, [['updateGlobalEpic', 'e', { title: 't', description: 'd', dueDate: null }]]);
});

test('the due date and the deletion of an epic go through the space', async () => {
  reset();
  const epic = gepic('e', { dueDate: '2031-01-01' });
  const view = await plain('backlog/GlobalInspectors.tsx', [false]);
  const tree = view.GlobalEpicInspector({ epic, taskCount: 0 });
  const [due] = findAll(tree, byComponent('DueControl'));
  assert.equal(due.props.dueDate, '2031-01-01');
  await due.props.onChange('2032-02-02');
  assert.deepEqual(world.calls, [['updateGlobalEpic', 'e', { dueDate: '2032-02-02' }], ['reload']]);
  due.props.onError('Cannot change');
  assert.deepEqual(world.calls.at(-1), ['reportError', 'Cannot change']);
  reset();
  click(tree, byComponent('DelayedActionButton'));
  await settle();
  assert.deepEqual(world.calls, [
    ['act', 'Suppression impossible'],
    ['deleteGlobalEpic', 'e'],
  ]);
  const [dispatch] = findAll(tree, byComponent('DispatchButton'));
  assert.deepEqual(
    [dispatch.props.kind, dispatch.props.id, dispatch.props.label, dispatch.props.hint],
    ['epics', 'e', "Dispatcher l'epic", "Déplace l'epic et ses tâches dans le projet"],
  );
});

const CSTATES = ['draft', 'draftEpic', 'draftDue', 'creatingEpic', 'busy', 'error'];
async function entry(named = {}, over) {
  const loaded = await plain(
    'backlog/GlobalComposer.tsx',
    CSTATES.map((name) => named[name]),
    over,
  );
  return { tree: loaded.GlobalComposer(), updates: loaded.updates };
}
const form = (tree) => findAll(tree, (node) => node.type === 'form' && byClass('backlog-entry-form')(node))[0];
const field = (tree) => findAll(tree, (node) => node.type === 'textarea')[0];
const submit = (tree) => {
  let prevented = 0;
  form(tree).props.onSubmit({ preventDefault: () => prevented++ });
  return prevented;
};
const shortcut = { key: 'Enter', ctrlKey: true, metaKey: false, nativeEvent: { isComposing: false } };

test('the entry is one line: text, due date, epic, « Nouvel epic » and « Ajouter », with the hint of the shortcut', () => {
  reset();
  const html = render(h(GlobalComposer), { epics: [gepic('e')] });
  assert.match(
    html,
    /^<div class="backlog-entry"><form class="backlog-entry-form"><textarea class="backlog-entry-text" rows="1" placeholder="Nouvelle tâche \(/,
  );
  assert.ok(html.includes(`placeholder="Nouvelle tâche (${SUBMIT_HINT} pour ajouter)"`));
  assert.deepEqual(buttons(html), ['Epic', 'Nouvel epic', 'Ajouter']);
  assert.ok(
    html.indexOf('<textarea') < html.indexOf('type="date"') &&
      html.indexOf('type="date"') < html.indexOf('data-label="Epic"'),
  );
  assert.match(html, /<input type="date" aria-label="Échéance de la tâche"/);
  assert.match(html, /<button type="submit" class="btn primary" disabled="">Ajouter<\/button>/);
  assert.doesNotMatch(render(h(GlobalComposer)), /data-label="Epic"/, 'no epic field without epic');
  assert.doesNotMatch(html, /role="tab/, 'one mode only: no tab');
});

test('an idea is added with its epic and its due date, the entry is emptied and the list reloaded', async () => {
  reset();
  const { tree, updates } = await entry(
    { draft: 'New idea', draftEpic: 'e', draftDue: '2031-01-02' },
    { epics: [gepic('e')] },
  );
  assert.equal(submit(tree), 1, 'the browser does not submit the form itself');
  await settle();
  assert.deepEqual(world.calls, [
    ['reportError', null],
    ['createGlobalTask', 'New idea', 'e', '2031-01-02'],
    ['reload'],
  ]);
  assert.deepEqual(names(updates, CSTATES), [
    ['busy', true],
    ['draft', ''],
    ['draftDue', ''],
    ['busy', false],
  ]);
  reset();
  const loose = await entry({ draft: 'Loose', draftEpic: 'gone' }, { epics: [gepic('e')] });
  submit(loose.tree);
  await settle();
  assert.deepEqual(
    world.calls[1],
    ['createGlobalTask', 'Loose', null, null],
    'an epic that is gone and no date are sent as null',
  );
});

test('nothing is added while the text is blank or an addition is running; a refusal is shown and keeps the text', async () => {
  reset();
  const blank = await entry({ draft: '  ' });
  submit(blank.tree);
  const busy = await entry({ draft: 'Text', busy: true });
  submit(busy.tree);
  await settle();
  assert.deepEqual(world.calls, []);
  assert.deepEqual([blank.updates, busy.updates], [[], []]);
  assert.equal(findAll(blank.tree, (node) => node.props?.type === 'submit')[0].props.disabled, true);
  assert.equal(findAll(busy.tree, (node) => node.props?.type === 'submit')[0].props.disabled, true);
  assert.equal(field(busy.tree).props.disabled, true);
  reset({ fail: 'Refused by the server' });
  const refused = await entry({ draft: 'Text' });
  submit(refused.tree);
  await settle();
  assert.deepEqual(world.calls, [
    ['reportError', null],
    ['createGlobalTask', 'Text', null, null],
    ['reportError', 'Refused by the server'],
  ]);
  assert.deepEqual(names(refused.updates, CSTATES), [
    ['busy', true],
    ['busy', false],
  ]);
  reset({ fail: 'plain text', rawFailure: true });
  const unknown = await entry({ draft: 'Text' });
  submit(unknown.tree);
  await settle();
  assert.deepEqual(world.calls.at(-1), ['reportError', 'Ajout impossible'], 'the action names what failed');
  reset();
  const ready = await entry({ draft: 'Text' });
  assert.equal(findAll(ready.tree, (node) => node.props?.type === 'submit')[0].props.disabled, false);
  assert.equal(field(ready.tree).props.disabled, false);
});

test('the shortcut adds the idea, a plain Enter does not, and the fields change the entry', async () => {
  reset();
  const { tree, updates } = await entry({ draft: 'Text', creatingEpic: false }, { epics: [gepic('e')] });
  let prevented = 0;
  field(tree).props.onKeyDown({ ...shortcut, key: 'Enter', ctrlKey: false, preventDefault: () => prevented++ });
  field(tree).props.onKeyDown({ ...shortcut, key: 'a', preventDefault: () => prevented++ });
  await settle();
  assert.deepEqual([world.calls, prevented], [[], 0]);
  field(tree).props.onKeyDown({ ...shortcut, preventDefault: () => prevented++ });
  await settle();
  assert.deepEqual(world.calls[1], ['createGlobalTask', 'Text', null, null]);
  assert.equal(prevented, 1);
  field(tree).props.onChange({ target: { value: 'Typed' } });
  findAll(tree, (node) => node.props?.type === 'date')[0].props.onChange({ target: { value: '2032-02-03' } });
  findAll(tree, byComponent('EpicChoice'))[0].props.onChange('e');
  assert.deepEqual(names(updates, CSTATES).slice(-3), [
    ['draft', 'Typed'],
    ['draftDue', '2032-02-03'],
    ['draftEpic', 'e'],
  ]);
  const stale = await entry({ draftEpic: 'gone' }, { epics: [gepic('e')] });
  const [choice] = findAll(stale.tree, byComponent('EpicChoice'));
  assert.deepEqual([choice.props.value, choice.props.epics.length], ['', 1]);
  const chosen = await entry({ draftEpic: 'e' }, { epics: [gepic('e')] });
  assert.equal(findAll(chosen.tree, byComponent('EpicChoice'))[0].props.value, 'e');
});

test('« Nouvel epic » opens and closes the epic form, which creates an epic of the global backlog and reloads', async () => {
  reset();
  const closed = await entry({});
  click(closed.tree, byLabel('Nouvel epic'));
  assert.deepEqual(names(closed.updates, CSTATES), [['creatingEpic', true]]);
  assert.equal(findAll(closed.tree, byLabel('Nouvel epic'))[0].props['aria-expanded'], false);
  assert.equal(findAll(closed.tree, byComponent('EpicForm')).length, 0);
  const open = await entry({ creatingEpic: true });
  click(open.tree, byLabel('Nouvel epic'));
  assert.deepEqual(names(open.updates, CSTATES), [['creatingEpic', false]]);
  assert.equal(findAll(open.tree, byLabel('Nouvel epic'))[0].props['aria-expanded'], true);
  const [epicForm] = findAll(open.tree, byComponent('EpicForm'));
  assert.deepEqual([epicForm.props.submitLabel, epicForm.props.withDueDate], ["Créer l'epic", true]);
  await epicForm.props.onSubmit('Title', 'Context', '2031-01-01');
  assert.deepEqual(world.calls, [['createGlobalEpic', 'Title', 'Context', '2031-01-01'], ['reload']]);
  assert.deepEqual(names(open.updates, CSTATES).slice(1), [['creatingEpic', false]]);
  const cancelling = await entry({ creatingEpic: true });
  findAll(cancelling.tree, byComponent('EpicForm'))[0].props.onCancel();
  assert.deepEqual(names(cancelling.updates, CSTATES), [['creatingEpic', false]]);
  reset({ fail: 'Refused by the server' });
  const refused = await entry({ creatingEpic: true });
  await assert.rejects(
    findAll(refused.tree, byComponent('EpicForm'))[0].props.onSubmit('t', '', null),
    /Refused by the server/,
  );
  assert.deepEqual(refused.updates, [], 'the form stays open');
  assert.deepEqual(world.calls, [['createGlobalEpic', 't', '', null]]);
});

const SSTATES = ['data', 'error', 'storedTarget', 'picked', 'view', 'projectPick'];
async function space(named = {}, { effects = false } = {}) {
  const fake = fakeReact(
    SSTATES.map((name) => named[name]),
    { effects },
  );
  const fresh = createTree(stubs, fake.react);
  const { GlobalBacklog } = await fresh.load('backlog/GlobalBacklog.tsx');
  const tree = GlobalBacklog();
  return { tree, updates: fake.updates, scope: tree.props.value };
}
const backlog = () => ({
  epics: [gepic('late'), gepic('soon', { dueDate: '2026-01-01' })],
  tasks: [
    gtask('a', { epicId: 'late' }),
    gtask('b', { epicId: 'soon', dueDate: '2026-02-01' }),
    gtask('c'),
    gtask('d', { dueDate: '2026-03-01' }),
  ],
});

test('an epic folded in this browser unfolds when the selection moves onto one of its tasks, and only then', async () => {
  const group = { epic: gepic('e'), shown: [gtask('a', { epicId: 'e' })] };
  const unfolded = async (selection) => {
    reset({ collapsed: new Set(['cerebro.epicCollapsed.e']) });
    const fresh = createTree(stubs, fakeReact([], { effects: true }).react);
    const { GlobalEpicGroup: Group } = await fresh.load('backlog/GlobalLines.tsx');
    Group({ group, selection, onSelect: () => {} });
    return world.calls;
  };
  assert.deepEqual(await unfolded({ kind: 'task', id: 'a' }), [['collapse', 'cerebro.epicCollapsed.e', false]]);
  assert.deepEqual(await unfolded({ kind: 'task', id: 'b' }), [], 'a task of another epic leaves this one folded');
  assert.deepEqual(await unfolded({ kind: 'epic', id: 'e' }), [], 'selecting the epic itself does not unfold it');
  assert.deepEqual(await unfolded(null), []);
});

test('a request of the palette for an idea of this backlog picks it and is taken; any other is left for its own space', async () => {
  reset({ data: backlog() });
  world.focus = { space: 'tasks', key: 'c', seq: 7 };
  const picked = await space({ data: backlog() }, { effects: true });
  assert.deepEqual(names(picked.updates, SSTATES), [['picked', { kind: 'task', id: 'c' }]]);
  assert.deepEqual(world.calls, [['consumeFocus', 7]]);

  reset({ data: backlog() });
  world.focus = { space: 'tasks', key: 'task-of-a-project', seq: 8 };
  const left = await space({ data: backlog() }, { effects: true });
  assert.deepEqual([left.updates, world.calls], [[], []], 'a task of a project stays for the project that holds it');

  reset({ data: null });
  world.focus = { space: 'tasks', key: 'c', seq: 9 };
  const waiting = await space({}, { effects: true });
  assert.deepEqual([waiting.updates, world.calls], [[], []], 'before the first reading the request waits');

  reset({ data: backlog() });
  const idle = await space({ data: backlog() }, { effects: true });
  assert.deepEqual([idle.updates, world.calls], [[], []], 'without a request nothing is picked');
});

test('the space is « Tâches » with the number of ideas waiting and the target project to dispatch to', async () => {
  reset({ data: backlog() });
  const loaded = await space({ data: backlog() });
  const [section] = findAll(loaded.tree, (node) => node.type === 'section');
  assert.equal(section.props['aria-label'], 'Backlog global');
  assert.equal(textOf(findAll(loaded.tree, (node) => node.type === 'h1')[0]), 'Tâches');
  assert.equal(textOf(findAll(loaded.tree, byClass('space-count'))[0]), '4 tâches en attente de dispatch');
  const count = async (tasks) =>
    textOf(findAll((await space({ data: { epics: [], tasks } })).tree, byClass('space-count'))[0]);
  assert.equal(await count([gtask('a')]), '1 tâche en attente de dispatch');
  assert.equal(await count([]), '0 tâche en attente de dispatch');
  assert.equal(
    findAll((await space()).tree, byClass('space-count')).length,
    0,
    'no count before the first answer (nor after a failed read): zero would be a claim',
  );
  const [picker] = findAll(loaded.tree, byComponent('PickerField'));
  assert.deepEqual(
    [picker.props.label, picker.props.value, picker.props.placeholder],
    ['Projet cible', 'Choisir un projet…', 'Rechercher un projet…'],
  );
  assert.deepEqual(
    picker.props.items.map((item) => item.label),
    ['Atelier', 'Fournil', 'Labo (en pause)'],
    'paused projects come last',
  );
});

test('the target project is the stored one while it exists; choosing another one stores it', async () => {
  reset({ data: backlog() });
  const named = await space({ data: backlog(), storedTarget: 'c' });
  assert.equal(findAll(named.tree, byComponent('PickerField'))[0].props.value, 'Fournil');
  assert.equal(named.scope.target, 'c');
  const gone = await space({ data: backlog(), storedTarget: 'removed' });
  assert.equal(findAll(gone.tree, byComponent('PickerField'))[0].props.value, 'Choisir un projet…');
  assert.equal(gone.scope.target, '', 'a project that no longer exists is no target');
  world.stored.set(TARGET_KEY, 'a');
  const fromStorage = await space({ data: backlog() });
  assert.equal(fromStorage.scope.target, 'a', 'read from this browser at the first display');
  findAll(named.tree, byComponent('PickerField'))[0].props.onPick({ id: 'b' });
  assert.deepEqual(names(named.updates, SSTATES), [['storedTarget', 'b']]);
  assert.deepEqual(world.calls, [['writeStored', TARGET_KEY, 'b']]);
});

test('the backlog is read every 15 seconds; an answer replaces it and clears the error, a failure is shown', async () => {
  reset({ data: backlog() });
  const loaded = await space();
  assert.equal(world.polling.interval, 15_000);
  assert.equal(await world.polling.fetcher(), world.data);
  assert.deepEqual(world.calls, [['getGlobalBacklog']]);
  world.polling.options.onData(world.data);
  world.polling.options.onError(new Error('Server down'));
  world.polling.options.onError('not an error object');
  assert.deepEqual(names(loaded.updates, SSTATES), [
    ['data', world.data],
    ['error', null],
    ['error', 'Server down'],
    ['error', 'Chargement impossible'],
  ]);
});

test('a change runs, then reloads; a refusal is shown with the message of the server or the one of the action', async () => {
  reset({ data: backlog() });
  const loaded = await space({ data: backlog() });
  let ran = 0;
  loaded.scope.act(async () => {
    ran++;
  }, 'Fallback');
  await settle();
  assert.deepEqual([ran, world.calls, names(loaded.updates, SSTATES)], [1, [['reload']], [['error', null]]]);
  reset({ data: backlog() });
  const failing = await space({ data: backlog() });
  failing.scope.act(async () => {
    throw new Error('Refused by the server');
  }, 'Fallback');
  failing.scope.act(() => Promise.reject('plain text'), 'Fallback');
  await settle();
  assert.deepEqual(world.calls, [], 'no reload after a refusal');
  assert.deepEqual(names(failing.updates, SSTATES), [
    ['error', null],
    ['error', null],
    ['error', 'Refused by the server'],
    ['error', 'Fallback'],
  ]);
  failing.scope.reportError('From a child');
  assert.deepEqual(names(failing.updates, SSTATES).at(-1), ['error', 'From a child']);
  assert.equal(failing.scope.reload.name === '' || typeof failing.scope.reload === 'function', true);
  await failing.scope.reload();
  assert.deepEqual(world.calls, [['reload']]);
});

test('the list has the epics by due date with their tasks, « Sans epic », then the loose tasks; the first row is selected', async () => {
  reset({ data: backlog() });
  const loaded = await space({ data: backlog() });
  const groups = findAll(loaded.tree, byComponent('GlobalEpicGroup'));
  assert.deepEqual(
    groups.map((node) => [node.props.group.epic.id, node.props.group.shown.map((t) => t.id)]),
    [
      ['soon', ['b']],
      ['late', ['a']],
    ],
  );
  assert.deepEqual(groups[0].props.selection, { kind: 'epic', id: 'soon' }, 'the first row is selected');
  const lines = findAll(loaded.tree, byComponent('GlobalTaskLine'));
  assert.deepEqual(
    lines.map((node) => [node.props.task.id, node.props.selected]),
    [
      ['d', false],
      ['c', false],
    ],
  );
  assert.deepEqual(findAll(loaded.tree, (node) => node.type === 'h2').map(textOf), ['Sans epic']);
  const onlyLoose = await space({ data: { epics: [], tasks: [gtask('c')] } });
  assert.equal(findAll(onlyLoose.tree, (node) => node.type === 'h2').length, 0, 'no heading without epic');
  assert.deepEqual(
    findAll(onlyLoose.tree, byComponent('GlobalTaskLine')).map((node) => node.props.selected),
    [true],
  );
  const onlyEpics = await space({ data: { epics: [gepic('e')], tasks: [] } });
  assert.equal(findAll(onlyEpics.tree, (node) => node.type === 'h2').length, 0, 'no heading without loose task');
  assert.equal(findAll(onlyEpics.tree, byComponent('GlobalEpicGroup')).length, 1);
  assert.equal(findAll(onlyEpics.tree, byClass('backlog-loose')).length, 0, 'no empty block for the loose tasks');
  assert.equal(findAll(loaded.tree, byClass('backlog-loose')).length, 1);
  assert.equal(findAll(loaded.tree, byClass('list-split')).length, 1, 'the list and its inspector share the width');
  assert.equal(
    findAll(onlyEpics.tree, byClass('empty-hint')).length,
    0,
    'an epic without task is not an empty backlog',
  );
  groups[0].props.onSelect({ kind: 'task', id: 'a' });
  lines[1].props.onSelect();
  // Picking a row of the global list lets go of the line picked in a project: one inspector for the space.
  assert.deepEqual(names(loaded.updates, SSTATES), [
    ['projectPick', null],
    ['picked', { kind: 'task', id: 'a' }],
    ['projectPick', null],
    ['picked', { kind: 'task', id: 'c' }],
  ]);
});

test('the inspector is the one of the selected row, with its own state; a row that left gives way to the first one', async () => {
  reset({ data: backlog() });
  const first = await space({ data: backlog() });
  const [aside] = findAll(first.tree, (node) => node.type === 'aside');
  assert.equal(aside.props['aria-label'], 'Epic');
  const [epicView] = findAll(first.tree, byComponent('GlobalEpicInspector'));
  assert.deepEqual([epicView.key, epicView.props.epic.id, epicView.props.taskCount], ['soon', 'soon', 1]);
  assert.equal(findAll(first.tree, byComponent('GlobalTaskInspector')).length, 0);
  const onTask = await space({ data: backlog(), picked: { kind: 'task', id: 'c' } });
  assert.equal(findAll(onTask.tree, (node) => node.type === 'aside')[0].props['aria-label'], 'Tâche');
  const [taskView] = findAll(onTask.tree, byComponent('GlobalTaskInspector'));
  assert.deepEqual([taskView.key, taskView.props.task.id], ['c', 'c']);
  assert.equal(findAll(onTask.tree, byComponent('GlobalEpicInspector')).length, 0);
  assert.deepEqual(
    findAll(onTask.tree, byComponent('GlobalTaskLine')).map((node) => [node.props.task.id, node.props.selected]),
    [
      ['d', false],
      ['c', true],
    ],
  );
  const underEpic = await space({ data: backlog(), picked: { kind: 'task', id: 'a' } });
  assert.equal(findAll(underEpic.tree, byComponent('GlobalTaskInspector'))[0].props.task.id, 'a');
  const gone = await space({ data: backlog(), picked: { kind: 'task', id: 'dispatched' } });
  assert.equal(findAll(gone.tree, byComponent('GlobalEpicInspector'))[0].props.epic.id, 'soon');
  // An idea and an epic that share an id are two rows: only the one picked is selected.
  const shared = { epics: [gepic('x')], tasks: [gtask('x'), gtask('y')] };
  const epicPicked = await space({ data: shared, picked: { kind: 'epic', id: 'x' } });
  assert.deepEqual(
    findAll(epicPicked.tree, byComponent('GlobalTaskLine')).map((node) => [node.props.task.id, node.props.selected]),
    [
      ['x', false],
      ['y', false],
    ],
  );
  const taskPicked = await space({ data: shared, picked: { kind: 'task', id: 'x' } });
  assert.deepEqual(
    findAll(taskPicked.tree, byComponent('GlobalTaskLine')).map((node) => [node.props.task.id, node.props.selected]),
    [
      ['x', true],
      ['y', false],
    ],
  );
  const emptyEpic = await space({ data: { epics: [gepic('e')], tasks: [] }, picked: { kind: 'epic', id: 'e' } });
  assert.deepEqual(findAll(emptyEpic.tree, byComponent('GlobalEpicInspector'))[0].props.taskCount, 0);
});

test('an empty backlog says so once it is read, never before; an error is announced', async () => {
  reset();
  const empty = await space({ data: { epics: [], tasks: [] } });
  assert.match(
    textOf(findAll(empty.tree, byClass('empty-hint'))[0]),
    /^Aucune idée en attente\. Notez-les ici, puis dispatchez-les dans le projet qui doit les traiter\.$/,
  );
  assert.equal(findAll(empty.tree, (node) => node.type === 'aside').length, 0);
  const waiting = await space();
  assert.equal(findAll(waiting.tree, byClass('empty-hint')).length, 0, 'nothing is claimed before the first answer');
  assert.equal(findAll(waiting.tree, (node) => node.type === 'aside').length, 0);
  assert.equal(findAll(waiting.tree, (node) => node.props?.role === 'alert').length, 0);
  const failed = await space({ data: backlog(), error: 'Boom' });
  const [alert] = findAll(failed.tree, (node) => node.props?.role === 'alert');
  assert.deepEqual([alert.props.className, textOf(alert)], ['form-error space-error', 'Boom']);
});

test('the space shares the epics, the target and the means to act with its children', async () => {
  reset({ data: backlog() });
  const loaded = await space({ data: backlog(), storedTarget: 'a' });
  assert.deepEqual(loaded.scope.epics, backlog().epics);
  assert.equal(loaded.scope.target, 'a');
  const none = await space();
  assert.deepEqual(none.scope.epics, [], 'no epic before the first answer');
  assert.ok(findAll(loaded.tree, byComponent('GlobalComposer')).length === 1);
});

// ---- [SPEC-UI-6] The tasks of the projects below the global list, in the same space

const mtask = (id, projectId, over = {}) => ({
  id,
  projectId,
  text: `Task ${id}`,
  status: 'todo',
  epicId: null,
  dependsOn: [],
  triage: null,
  dueDate: null,
  ...over,
});
const machine = () => [
  mtask('1', 'a'),
  mtask('2', 'a', { status: 'started' }),
  mtask('3', 'c', { status: 'done' }),
  mtask('4', 'c'),
];

test('the filters of the projects are in the bar at the root, with the counts of the machine, and their sections come after the panel of the ideas', async () => {
  reset({ data: backlog(), machineTasks: machine() });
  const loaded = await space({ data: backlog() });
  assert.deepEqual(findAll(loaded.tree, (node) => node.type === 'h2').map(textOf), ['Sans epic']);
  const [filters] = findAll(loaded.tree, byComponent('ListFilters'));
  assert.deepEqual(filters.props.counts, { todo: 2, started: 1, done: 1 });
  assert.deepEqual(filters.props.epics, [], 'an epic belongs to one project: no filter on it here');
  assert.deepEqual([...filters.props.view.statuses], ['todo', 'started']);
  assert.equal(filters.props.view.grouping, 'epic');
  const next = { ...filters.props.view, grouping: 'status' };
  filters.props.onChange(next);
  assert.deepEqual(names(loaded.updates, SSTATES), [['view', next]]);
  const [sections] = findAll(loaded.tree, byComponent('ProjectSections'));
  assert.equal(sections.props.view, filters.props.view);
  assert.equal(sections.props.picked, null);
  // The view the space holds is the one both of them get, and « Remettre les filtres » puts back the default one.
  const chosen = { ...filters.props.view, grouping: 'none', statuses: new Set(['done']) };
  const seeded = await space({ data: backlog(), view: chosen });
  const [seededFilters] = findAll(seeded.tree, byComponent('ListFilters'));
  const [seededSections] = findAll(seeded.tree, byComponent('ProjectSections'));
  assert.equal(seededFilters.props.view, chosen);
  assert.equal(seededSections.props.view, chosen);
  seededSections.props.onReset();
  assert.deepEqual(
    names(seeded.updates, SSTATES).map(([name, value]) => [name, [...value.statuses], value.grouping]),
    [['view', ['todo', 'started'], 'epic']],
  );
  assert.deepEqual(
    sections.props.scopeFor('a'),
    { projectId: 'a' },
    'the sections get the means to launch of the space',
  );
  loaded.updates.length = 0;
  sections.props.onReset();
  assert.deepEqual(
    names(loaded.updates, SSTATES).map(([name, value]) => [name, [...value.statuses], value.grouping]),
    [['view', ['todo', 'started'], 'epic']],
  );
  // The order of the page: the bars at the root, then the panel of the ideas and the sections of the projects in one
  // column, then the inspector; no panel holds another one [SPEC-UI-6].
  const [root] = findAll(loaded.tree, (node) => node.props?.['aria-label'] === 'Backlog global');
  const classes = [root.props.children]
    .flat()
    .filter((node) => node?.props?.className)
    .map((node) => node.props.className);
  assert.deepEqual(classes, ['tasks-bars', 'list-split']);
  const [bars] = findAll(loaded.tree, byClass('tasks-bars'));
  assert.equal(findAll(bars, byComponent('ListFilters')).length, 1, 'the filters are in the bar');
  const [split] = findAll(loaded.tree, byClass('list-split'));
  assert.equal(findAll(split, byClass('tasks-bars')).length, 0, 'no bar in the panels');
  const [lists] = findAll(loaded.tree, byClass('all-lists'));
  const [ideas, sectionsNode] = lists.props.children;
  assert.equal(ideas.props.className, 'list-panel ideas-panel');
  assert.equal(sectionsNode.type.name, 'ProjectSections');
  assert.equal(findAll(ideas, byClass('list-panel')).length, 1, 'the panel of the ideas holds no other panel');
  assert.equal(findAll(loaded.tree, byClass('zone-head')).length, 0, 'no zone head: the views are in the bar');
  // The choice of the views is the first thing of the bar, as in a project.
  const [toggle] = findAll(bars, byComponent('TasksViewToggle'));
  assert.equal(toggle.props.view, 'list');
  toggle.props.onChange('map');
  assert.deepEqual(
    world.calls.filter(([name]) => name === 'tasksView'),
    [['tasksView', 'map']],
  );
});

test('the zone of the projects shows the map of the machine instead of the lists, and a card picked there is the pick of a project', async () => {
  const linked = () => [
    mtask('1', 'a'),
    mtask('2', 'a', { dependsOn: ['1'] }),
    mtask('3', 'c', { dependsOn: ['2'] }),
    mtask('4', 'c', { status: 'done' }),
  ];
  reset({ data: backlog(), machineTasks: linked(), tasksView: 'map' });
  const loaded = await space({ data: backlog() });
  assert.deepEqual(world.carteAsked, [[null, true]], 'the map of every project, asked once');
  assert.equal(findAll(loaded.tree, byComponent('ListFilters')).length, 0, 'the filters are the list’s');
  assert.equal(findAll(loaded.tree, byComponent('ProjectSections')).length, 0);
  // The bars of the map are at the root, with the choice of the views first; the map is a panel under them.
  const [bars] = findAll(loaded.tree, byComponent('CarteBars'));
  assert.equal(bars.props.allProjects, true);
  assert.equal(bars.props.head.type.name, 'TasksViewToggle');
  assert.equal(findAll(loaded.tree, byClass('list-split'))[0].props.children[0].props.className, 'all-lists');
  assert.equal(findAll(findAll(loaded.tree, byClass('list-split'))[0], byComponent('CarteBars')).length, 0);
  const [carte] = findAll(loaded.tree, byComponent('CarteView'));
  assert.equal(carte.props.allProjects, true);
  assert.deepEqual(carte.props.options, MAP_OPTIONS);
  assert.equal(carte.props.pick, null, 'no card is picked before the first pick: the global list keeps the inspector');
  assert.equal(findAll(loaded.tree, (node) => node.type === 'aside').length, 1, 'the first idea is still picked');
  // A card of a project: the inspector of the space is the one of its project, and the global list lets go.
  const pick = { projectId: 'c', selection: { kind: 'task', id: '3' } };
  carte.props.onPick(pick);
  assert.deepEqual(names(loaded.updates, SSTATES), [
    ['picked', null],
    ['projectPick', pick],
  ]);
  const picked = await space({ data: backlog(), projectPick: pick });
  assert.equal(findAll(picked.tree, byComponent('CarteView'))[0].props.pick, pick);
  assert.deepEqual(
    findAll(picked.tree, byComponent('ProjectInspector')).map((node) => node.props.pick),
    [pick],
  );
  const [facts] = findAll(picked.tree, byComponent('GraphFacts'));
  // The × of the inspector forgets the pick of the project, so that the global list keeps nothing picked either.
  const [inspector] = findAll(picked.tree, byComponent('ProjectInspector'));
  inspector.props.onClose();
  assert.deepEqual(names(picked.updates, SSTATES).at(-1), ['projectPick', null]);
  assert.equal(facts.props.taskId, '3', '« Dans le graphe » follows the inspector of a task');
  assert.equal(facts.props.graph.nodes.has('3'), true);
  const epicPick = { projectId: 'c', selection: { kind: 'epic', id: 'x' } };
  const onEpic = await space({ data: backlog(), projectPick: epicPick });
  assert.equal(findAll(onEpic.tree, byComponent('GraphFacts')).length, 0, 'nothing of the graph for an epic');
  // The list put back: the lists, not the map, and nothing worked out for the map.
  reset({ data: backlog(), machineTasks: linked() });
  const list = await space({ data: backlog(), projectPick: pick });
  assert.equal(findAll(list.tree, byComponent('GraphFacts')).length, 0, 'the list has no graph to tell of');
  assert.deepEqual(world.carteAsked, [[null, false]]);
  assert.equal(findAll(list.tree, byComponent('CarteView')).length, 0);
  assert.equal(findAll(list.tree, byComponent('ProjectSections')).length, 1);
});

test('a pick that the map does not show is not marked on it, and the inspector keeps what was picked', async () => {
  reset({
    data: backlog(),
    machineTasks: [mtask('1', 'a'), mtask('2', 'a', { dependsOn: ['1'] }), mtask('9', 'c', { status: 'done' })],
    tasksView: 'map',
  });
  const hidden = { projectId: 'c', selection: { kind: 'task', id: '9' } };
  const loaded = await space({ data: backlog(), projectPick: hidden });
  assert.equal(findAll(loaded.tree, byComponent('CarteView'))[0].props.pick, null, 'a finished task is not on the map');
  assert.deepEqual(
    findAll(loaded.tree, byComponent('ProjectInspector')).map((node) => node.props.pick),
    [hidden],
  );
  const shown = { projectId: 'a', selection: { kind: 'task', id: '2' } };
  const visible = await space({ data: backlog(), projectPick: shown });
  assert.equal(findAll(visible.tree, byComponent('CarteView'))[0].props.pick, shown);
});

test('the list and the map of the projects take the whole width while nothing is picked, and share it with the inspector once something is', async () => {
  const nothing = { epics: [], tasks: [] };
  const machineTasks = [mtask('1', 'a'), mtask('2', 'a', { dependsOn: ['1'] })];
  const split = (rendered) => findAll(rendered.tree, byClass('list-split'))[0];
  const asides = (rendered) => findAll(rendered.tree, (node) => node.type === 'aside').length;
  for (const view of ['list', 'map']) {
    // No idea to dispatch and no line or card of a project picked: no inspector, so no column left empty for it.
    reset({ data: nothing, machineTasks, tasksView: view });
    const idle = await space({ data: nothing });
    assert.equal(split(idle).props.className, 'list-split no-inspector', view);
    assert.equal(asides(idle), 0, view);
    // A line or a card of a project picked: its inspector, at the right of the view.
    const pick = { projectId: 'a', selection: { kind: 'task', id: '1' } };
    const picked = await space({ data: nothing, projectPick: pick });
    assert.equal(split(picked).props.className, 'list-split', view);
    assert.equal(asides(picked), 1, view);
    // The first idea of the global list is picked by itself: its inspector is there too.
    const ideas = await space({ data: backlog() });
    assert.equal(split(ideas).props.className, 'list-split', view);
    assert.equal(asides(ideas), 1, view);
  }
});

test('no task in any project: no zone for the projects, and the global list keeps its hint', async () => {
  reset({ data: { epics: [], tasks: [] }, machineTasks: [] });
  const empty = await space({ data: { epics: [], tasks: [] } });
  assert.equal(findAll(empty.tree, byComponent('ListFilters')).length, 0);
  assert.equal(findAll(empty.tree, byComponent('ProjectSections')).length, 0);
  assert.equal(findAll(empty.tree, (node) => node.type === 'h2').length, 0);
  // The choice of the views stays, so that the Pipeline can be reached again from a machine without task.
  const [bar] = findAll(empty.tree, byClass('tasks-bars'));
  assert.equal(findAll(bar, byComponent('TasksViewToggle')).length, 1);
  reset({ data: { epics: [], tasks: [] }, machineTasks: machine() });
  const both = await space({ data: { epics: [], tasks: [] } });
  assert.equal(findAll(both.tree, byClass('empty-hint')).length, 1, 'no idea waiting, and the projects still show');
  assert.equal(findAll(both.tree, byComponent('ProjectSections')).length, 1);
});

test('the line picked in a section takes the inspector from the global list, and the global list takes it back', async () => {
  reset({ data: backlog(), machineTasks: machine() });
  const loaded = await space({ data: backlog() });
  assert.equal(findAll(loaded.tree, (node) => node.type === 'aside').length, 1, 'the first idea is picked');
  const [sections] = findAll(loaded.tree, byComponent('ProjectSections'));
  const pick = { projectId: 'a', selection: { kind: 'task', id: '1' } };
  sections.props.onPick(pick);
  assert.deepEqual(names(loaded.updates, SSTATES), [
    ['picked', null],
    ['projectPick', pick],
  ]);
  const inProject = await space({ data: backlog(), projectPick: pick });
  assert.equal(
    findAll(inProject.tree, byComponent('GlobalEpicGroup')).every((node) => node.props.selection === null),
    true,
    'the global list picks nothing while a project line is picked',
  );
  assert.equal(
    findAll(inProject.tree, byComponent('GlobalTaskLine')).some((node) => node.props.selected),
    false,
  );
  const [aside] = findAll(inProject.tree, (node) => node.type === 'aside');
  assert.equal(aside.props['aria-label'], 'Tâche');
  assert.deepEqual(
    findAll(aside, byComponent('ProjectInspector')).map((node) => node.props.pick),
    [pick],
  );
  assert.equal(findAll(aside, byComponent('GlobalTaskInspector')).length, 0);
  assert.equal(findAll(aside, byComponent('GlobalEpicInspector')).length, 0);
  const epicPick = { projectId: 'c', selection: { kind: 'epic', id: 'x' } };
  const onEpic = await space({ data: backlog(), projectPick: epicPick });
  assert.equal(findAll(onEpic.tree, (node) => node.type === 'aside')[0].props['aria-label'], 'Epic');
  const [globalLine] = findAll(inProject.tree, byComponent('GlobalTaskLine'));
  globalLine.props.onSelect();
  assert.deepEqual(names(inProject.updates, SSTATES), [
    ['projectPick', null],
    ['picked', { kind: 'task', id: globalLine.props.task.id }],
  ]);
});

test('a failure to launch from a section is announced with the errors of the space, and its dialogs are on the page', async () => {
  reset({ data: backlog(), machineTasks: machine(), launchError: 'Launch refused' });
  const loaded = await space({ data: backlog() });
  const alerts = findAll(loaded.tree, (node) => node.props?.role === 'alert').map(textOf);
  assert.deepEqual(alerts, ['Launch refused']);
  assert.equal(findAll(loaded.tree, (node) => node.props?.['data-fn'] === 'launch-dialogs').length, 1);
});
