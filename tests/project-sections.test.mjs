import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-6] [SPEC-DP-3] The tasks of every project of the machine under the global backlog, in the scope « Tous »: a
// section per project that has something to list, folded as this browser left it, and the inspector of the line picked
// in one of them. The real components run; the store, the runs, the storage and the lists themselves are replaced.

const world = { projects: [], tasks: [], epics: [], folded: new Set(), runReads: [], keys: [], calls: [] };
// What the hook that measures the shared column widths hands out: the element of the sections must carry it.
const sharedColumnsRef = { current: null };
const stubs = {
  'backlog/shared-columns.ts': { useSharedColumns: () => sharedColumnsRef },
  'store.tsx': { useStore: () => ({ projects: world.projects, tasks: world.tasks, epics: world.epics }) },
  'epic-runs.ts': {
    useEpicRuns: (ids) => {
      world.runReads.push(ids);
      return { runs: new Map(ids.map((id) => [id, { id: `run-${id}` }])), error: null, loaded: true };
    },
  },
  'storage.ts': {
    useStoredFlag: (key, fallback, values) => {
      world.keys.push([key, fallback, values]);
      return [!world.folded.has(key), (next) => world.calls.push(['fold', key, next])];
    },
  },
  'route.ts': {
    href: (hash) => hash,
    scopeHash: (projectId, space) => `#/p/${projectId}/${space}`,
  },
  'backlog/ListBody.tsx': {
    ListBody: function ListBody(props) {
      return h('tbody', {
        'data-fn': 'list-body',
        'data-grouping': props.grouping,
        'data-runs': [...props.runs.keys()].join(','),
        'data-epics': props.epics.map((epic) => epic.id).join(','),
        'data-selection': props.selection === null ? '' : `${props.selection.kind}:${props.selection.id}`,
      });
    },
  },
  'backlog/EpicInspector.tsx': {
    EpicInspector: ({ epic }) => h('div', { 'data-fn': 'epic-inspector', 'data-id': epic.id }),
  },
  'backlog/TaskInspector.tsx': {
    TaskInspector: ({ task }) => h('div', { 'data-fn': 'task-inspector', 'data-id': task.id }),
  },
};
const { ProjectSections, ProjectInspector } = await createTree(stubs).load('backlog/ProjectSections.tsx');
// The components run as plain functions to read their tree and call their handlers: their hooks are the fake ones.
const asFunctions = async () => {
  const fake = fakeReact();
  return createTree(stubs, fake.react).load('backlog/ProjectSections.tsx');
};
const { OPEN_VIEW } = await createTree(stubs).load('backlog/list-model.ts');
const WITH_DONE = { ...OPEN_VIEW, statuses: new Set(['todo', 'started', 'done']) };

const project = (id, name) => ({ id, name, path: `/work/${id}` });
const task = (id, projectId, over = {}) => ({
  id,
  projectId,
  text: `Task ${id}`,
  status: 'todo',
  epicId: null,
  dependsOn: [],
  triage: null,
  execution: { type: 'llm' },
  dueDate: null,
  originTaskId: null,
  ...over,
});
const epic = (id, projectId) => ({ id, projectId, title: `Epic ${id}`, dueDate: null });

function reset(over = {}) {
  Object.assign(world, {
    projects: [project('a', 'Atelier'), project('b', 'Labo'), project('c', 'Fournil')],
    tasks: [
      task('1', 'a'),
      task('2', 'a', { status: 'started', epicId: 'e' }),
      task('3', 'c', { status: 'done' }),
      task('4', 'c', { status: 'done', epicId: 'f' }),
    ],
    epics: [epic('e', 'a'), epic('f', 'c')],
    folded: new Set(),
    runReads: [],
    keys: [],
    calls: [],
    ...over,
  });
}
const scopeFor = (projectId, projectTasks, epics) => ({
  projectId,
  ids: projectTasks.map((candidate) => candidate.id),
  epics: epics.map((candidate) => candidate.id),
});
const props = (over = {}) => ({
  view: OPEN_VIEW,
  scopeFor,
  picked: null,
  onPick: (pick) => world.calls.push(['pick', pick]),
  onReset: () => world.calls.push(['reset']),
  ...over,
});
const sectionsOf = (tree) =>
  findAll(tree, (node) => typeof node.type === 'function' && node.type.name === 'ProjectSection');
const render = (over, element = ProjectSections) => renderToStaticMarkup(h(element, props(over)));
const plain = (html) => html.replace(/<[^>]*>/g, '');

test('a section per project that has something to list under the view, titled with the project and its open tasks', () => {
  reset();
  const html = render();
  assert.deepEqual(
    [...html.matchAll(/<section class="project-section" aria-label="([^"]+)">/g)].map(([, name]) => name),
    ['Atelier'],
    'Labo has no task, Fournil only finished ones',
  );
  assert.match(html, /<h2 class="project-section-head">.*<a href="#\/p\/a\/tasks">Atelier<\/a>/);
  assert.equal(plain(html.match(/<span class="pill task-status">.*?<\/span>/)[0]), '2 tâches ouvertes');
  const withDone = render({ view: WITH_DONE });
  assert.deepEqual(
    [...withDone.matchAll(/<section class="project-section" aria-label="([^"]+)">/g)].map(([, name]) => name),
    ['Atelier', 'Fournil'],
    'the machine keeps its order of projects',
  );
});

test('each section reads its own tasks and epics, groups them as the view says and hands its scope to its lines', async () => {
  reset();
  const { ProjectSections: Called } = await asFunctions();
  const tree = Called(props({ view: { ...WITH_DONE, grouping: 'status' } }));
  const sections = sectionsOf(tree);
  assert.deepEqual(
    sections.map((node) => node.props.scope),
    [
      { projectId: 'a', ids: ['1', '2'], epics: ['e'] },
      { projectId: 'c', ids: ['3', '4'], epics: ['f'] },
    ],
  );
  assert.deepEqual(
    sections.map((node) => node.props.grouping),
    ['status', 'status'],
  );
  const html = render({ view: { ...WITH_DONE, grouping: 'none' } });
  assert.equal(html.match(/data-grouping="none"/g).length, 2);
  assert.deepEqual(
    [...html.matchAll(/data-epics="([^"]*)"/g)].map(([, ids]) => ids),
    ['e', 'f'],
    'the lines of a section know the epics of their project',
  );
});

test('a section folded in this browser keeps its title and drops its table and its run reads; open ones read their epics', () => {
  reset({ folded: new Set(['cerebro.tasksSection.a']) });
  const html = render({ view: WITH_DONE });
  assert.match(html, /aria-expanded="false" aria-label="Déplier le projet Atelier">▸/);
  assert.match(html, /aria-expanded="true" aria-label="Replier le projet Fournil">▾/);
  assert.equal(html.match(/data-fn="list-body"/g).length, 1, 'only the open section shows its lines');
  assert.deepEqual(
    world.runReads.map((ids) => [...ids].sort()),
    [[], ['f']],
    'the folded one reads none, the open one the epics it lists',
  );
  assert.match(html, /data-runs="f"/);
  reset();
  render();
  assert.deepEqual(world.runReads, [['e']]);
});

test('the folded state is kept per project, open by default, as « open » or « closed »; the caret changes it', async () => {
  reset();
  render({ view: WITH_DONE });
  assert.deepEqual(world.keys, [
    ['cerebro.tasksSection.a', true, ['open', 'closed']],
    ['cerebro.tasksSection.c', true, ['open', 'closed']],
  ]);
  const { ProjectSections: Called } = await asFunctions();
  const [section] = sectionsOf(Called(props()));
  const [caret] = findAll(section.type(section.props), (node) => node.props?.className === 'epic-line-caret');
  caret.props.onClick();
  assert.deepEqual(world.calls, [['fold', 'cerebro.tasksSection.a', false]]);
});

test('the line picked belongs to the section of its project only, and a pick says which project', async () => {
  reset();
  const picked = { projectId: 'c', selection: { kind: 'task', id: '3' } };
  const html = render({ view: WITH_DONE, picked });
  assert.deepEqual(
    [...html.matchAll(/data-selection="([^"]*)"/g)].map(([, selection]) => selection),
    ['', 'task:3'],
  );
  const { ProjectSections: Called } = await asFunctions();
  const sections = sectionsOf(Called(props({ view: WITH_DONE, picked })));
  sections[0].props.onSelect({ kind: 'epic', id: 'e' });
  sections[1].props.onSelect({ kind: 'task', id: '4' });
  assert.deepEqual(world.calls, [
    ['pick', { projectId: 'a', selection: { kind: 'epic', id: 'e' } }],
    ['pick', { projectId: 'c', selection: { kind: 'task', id: '4' } }],
  ]);
});

test('when the view hides every task of every project, it says so and « Remettre les filtres » puts them back', async () => {
  reset({ tasks: [task('3', 'c', { status: 'done' })], epics: [] });
  const { ProjectSections: Called } = await asFunctions();
  const tree = Called(props());
  assert.equal(sectionsOf(tree).length, 0);
  assert.match(textOf(tree), /^Aucune tâche ne correspond à ces filtres\./);
  const [button] = findAll(tree, (node) => node.type === 'button');
  assert.equal(textOf(button), 'Remettre les filtres');
  button.props.onClick();
  assert.deepEqual(world.calls, [['reset']]);
});

test('the sections, or the line that says there are none, sit under the element that carries the shared column widths', async () => {
  const { ProjectSections: Called } = await asFunctions();
  for (const over of [{}, { tasks: [], epics: [] }]) {
    reset(over);
    const tree = Called(props());
    assert.equal(tree.type, 'div');
    assert.equal(tree.props.className, 'project-sections');
    // The measure attaches when the element is first shown: it must be there before the first section is.
    assert.equal(tree.props.ref, sharedColumnsRef, 'the ref the tables are measured through');
  }
});

test('the inspector of a picked line gets the × of its head, and a task the sections the space adds to it', async () => {
  reset();
  const { ProjectInspector: Called } = await asFunctions();
  const onClose = () => {};
  const extra = h('section', { id: 'extra' });
  const task = Called({
    pick: { projectId: 'a', selection: { kind: 'task', id: '2' } },
    scopeFor,
    onClose,
    children: extra,
  });
  const [noEpic, taskInspector] = task.props.children;
  assert.equal(noEpic, null);
  assert.equal(taskInspector.props.onClose, onClose);
  assert.equal(taskInspector.props.children, extra);
  const epic = Called({
    pick: { projectId: 'a', selection: { kind: 'epic', id: 'e' } },
    scopeFor,
    onClose,
    children: extra,
  });
  const [epicInspector, noTask] = epic.props.children;
  assert.equal(epicInspector.props.onClose, onClose);
  assert.equal(epicInspector.props.children, undefined, 'the sections are those of a task');
  assert.equal(noTask, null);
});

test('the inspector of a picked line is the one of the project space, under the scope of its project', async () => {
  reset();
  const html = (pick) => renderToStaticMarkup(h(ProjectInspector, { pick, scopeFor }));
  assert.equal(
    html({ projectId: 'a', selection: { kind: 'task', id: '2' } }),
    '<div data-fn="task-inspector" data-id="2"></div>',
  );
  assert.equal(
    html({ projectId: 'a', selection: { kind: 'epic', id: 'e' } }),
    '<div data-fn="epic-inspector" data-id="e"></div>',
  );
  assert.equal(
    html({ projectId: 'a', selection: { kind: 'task', id: '3' } }),
    '',
    'a task of another project is not there',
  );
  assert.equal(
    html({ projectId: 'a', selection: { kind: 'task', id: 'gone' } }),
    '',
    'a task that left leaves no inspector',
  );
  assert.equal(
    html({ projectId: 'zz', selection: { kind: 'epic', id: 'e' } }),
    '',
    'a project that left leaves none either',
  );
  const { ProjectInspector: Called } = await asFunctions();
  const scoped = Called({ pick: { projectId: 'c', selection: { kind: 'epic', id: 'f' } }, scopeFor });
  assert.deepEqual(scoped.props.value, { projectId: 'c', ids: ['3', '4'], epics: ['f'] });
});
