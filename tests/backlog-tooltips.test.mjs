import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';
import { STATUS_LABEL, TASK_STATUS_LABEL } from '../web/src/format.ts';

// [SPEC-UI-15] [SPEC-DP-3] A row of the Liste is one line high: what comes with the title (the session, the delegation)
// is cut to what the line leaves it, and its whole text is in the tooltip. The real components run; the store, the
// navigation and the pickers are replaced.

const state = { projects: [], tasks: [], epics: [] };
const stubs = {
  'store.tsx': { useStore: () => ({ projects: state.projects, tasks: state.tasks, epics: state.epics }) },
  'route.ts': { href: (hash) => hash },
  'StatusDot.tsx': { StatusDot: ({ status }) => h('i', { 'data-status': status }) },
  'api.ts': { delegateItem: async () => {} },
  'picker.ts': { projectPickerItems: () => [] },
  'PickerField.tsx': { PickAndConfirm: () => null },
};
const tree = createTree(stubs);
const { TaskSessionLink } = await tree.load('backlog/TaskSessionLink.tsx');
const { TaskDelegation, EpicDelegation } = await tree.load('backlog/Delegation.tsx');
const markup = (element) => renderToStaticMarkup(element);

const task = (id, over = {}) => ({ id, projectId: 'p', status: 'todo', originTaskId: null, epicId: null, ...over });
const epic = (id, over = {}) => ({ id, projectId: 'p', originEpicId: null, ...over });
const world = () => {
  state.projects = [
    { id: 'p', name: 'Atelier' },
    { id: 'q', name: 'Cadran' },
  ];
  state.tasks = [];
  state.epics = [];
};

test('the session of a task is named whole, with its status, in the tooltip of its link', () => {
  const html = markup(h(TaskSessionLink, { session: { id: 's1', title: '  Fix the oven door  ', status: 'running' } }));
  assert.match(html, /^<a class="task-session" href="#\/s\/s1" title="Fix the oven door · /);
  assert.ok(html.includes(`title="Fix the oven door · ${STATUS_LABEL.running}"`));
  assert.match(
    html,
    /<\/i><span class="task-session-title">Fix the oven door<\/span><\/a>$/,
    'the dot comes first, then the title in its own element: a narrow row cuts the title and keeps the dot',
  );
});

test('a task handed to another project says where and how far, whole, in its tooltip [SPEC-DP-2]', () => {
  world();
  const source = task('a');
  const copy = task('b', { projectId: 'q', originTaskId: 'a', status: 'started' });
  state.tasks = [source, copy];
  assert.ok(
    markup(h(TaskDelegation, { task: source })).includes(`title="Traité dans Cadran · ${TASK_STATUS_LABEL.started}"`),
    'on the task that was handed over',
  );
  assert.ok(markup(h(TaskDelegation, { task: copy })).includes('title="Provenant du projet Atelier"'), 'on the copy');
  assert.equal(markup(h(TaskDelegation, { task: task('c') })), '', 'a task that was not handed over says nothing');
});

test('an epic handed to another project says where and how many tasks are done, whole, in its tooltip', () => {
  world();
  const source = epic('e');
  const copy = epic('f', { projectId: 'q', originEpicId: 'e' });
  state.epics = [source, copy];
  state.tasks = [
    task('a', { projectId: 'q', epicId: 'f', status: 'done' }),
    task('b', { projectId: 'q', epicId: 'f' }),
    task('c', { projectId: 'q', epicId: 'f', status: 'done' }),
  ];
  assert.ok(markup(h(EpicDelegation, { epic: source })).includes('title="Traité dans Cadran · 2/3 terminée(s)"'));
  assert.ok(markup(h(EpicDelegation, { epic: copy })).includes('title="Provenant du projet Atelier"'));
});
