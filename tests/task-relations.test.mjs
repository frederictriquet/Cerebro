import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h } from './fixtures/component-harness.mjs';

// [SPEC-DP-2] [SPEC-DP-3] The « Amont » and « Aval » of the inspector of a task, whatever the project of the other task,
// and the « ↗ projet » that follows the title of a task of another project. The real component runs; the store, the
// search field and the navigation are replaced.

const state = { projects: [], tasks: [], calls: [] };
const stubs = {
  'store.tsx': { useStore: () => ({ projects: state.projects, tasks: state.tasks }) },
  'PickerField.tsx': { PickerField: ({ label }) => h('button', { type: 'button', 'data-picker': label }, label) },
  'route.ts': {
    go: (hash) => state.calls.push(['go', hash]),
    scopeHash: (projectId, space) => `#/p/${projectId}/${space}`,
  },
  'focus-request.ts': { requestFocus: (space, key) => state.calls.push(['requestFocus', space, key]) },
};
const { TaskRelations, Blockers, ProjectMark, openTask } = await createTree(stubs).load('backlog/TaskRelations.tsx');

const task = (id, over = {}) => ({
  id,
  projectId: 'p',
  text: `Task ${id}`,
  status: 'todo',
  sessionId: null,
  sourceSessionId: null,
  dependsOn: [],
  execution: { type: 'llm' },
  epicId: null,
  originTaskId: null,
  dueDate: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});
const world = (tasks) => {
  state.projects = [
    { id: 'p', name: 'Atelier' },
    { id: 'q', name: 'Cadran' },
  ];
  state.tasks = tasks;
  state.calls = [];
};
const markup = (element) => renderToStaticMarkup(element);
const rowOf = (html, title) =>
  html.match(new RegExp(`<li class="task-link [^"]*">(?:(?!</li>).)*${title}(?:(?!</li>).)*</li>`))?.[0];

// base (project q) <- mid (p) <- top (p)
const chain = () => {
  const base = task('base1', { projectId: 'q', text: 'Ring the alarm' });
  const mid = task('mid1', { dependsOn: ['base1'] });
  const top = task('top1', { dependsOn: ['mid1'] });
  return { base, mid, top, all: [base, mid, top] };
};

test('what a task waits for is listed with its project, the indirect ones marked and not removable', () => {
  const { top, all } = chain();
  world(all);
  const html = markup(h(TaskRelations, { task: top, onChange() {} }));
  assert.match(html, />Amont<span class="task-relations-note">2 bloquantes<\/span>/);
  const mid = rowOf(html, 'Task mid1');
  assert.match(mid, /task-link-code">mid1</);
  assert.doesNotMatch(mid, /project-mark|indirecte/, 'the project of the task itself says nothing');
  assert.match(mid, /<span class="pill task-status todo">À faire<\/span>/);
  assert.match(mid, /aria-label="Retirer la dépendance mid1">×/);
  const base = rowOf(html, 'Ring the alarm');
  assert.match(base, /task-link-code">base</);
  assert.match(base, /<span class="project-mark" title="Tâche du projet Cadran">↗ Cadran<\/span>/);
  assert.match(base, /<span class="meta">indirecte<\/span>/);
  assert.doesNotMatch(base, /task-dep-remove/, 'only what the task names itself can be removed');
  assert.match(html, />Aval<\/h3><p class="meta task-relations-empty">Aucune tâche n&#x27;attend celle-ci\.<\/p>/);
});

test('what waits for a task is listed, the tasks of another project marked, with a count in the title', () => {
  const { base, all } = chain();
  world(all);
  const html = markup(h(TaskRelations, { task: base, onChange() {} }));
  assert.match(html, />Amont<\/h3><p class="meta task-relations-empty">Ne dépend d&#x27;aucune tâche\.<\/p>/);
  assert.match(html, />Aval<span class="task-relations-note">débloquera 2 tâches<\/span>/);
  assert.match(rowOf(html, 'Task mid1'), /↗ Atelier/);
  assert.match(rowOf(html, 'Task top1'), /↗ Atelier.*indirecte/);
  assert.doesNotMatch(html, /task-dep-remove/, 'nothing to remove in the Aval');
});

test('finished work is struck out, and the notes say so', () => {
  const base = task('base1', { projectId: 'q', text: 'Ring the alarm', status: 'done' });
  const mid = task('mid1', { dependsOn: ['base1'] });
  world([base, mid]);
  const upstream = markup(h(TaskRelations, { task: mid, onChange() {} }));
  assert.match(upstream, />Amont<span class="task-relations-note">aucune bloquante<\/span>/);
  assert.match(rowOf(upstream, 'Ring the alarm'), /^<li class="task-link done">.*Terminée<\/span>/);
  const downstream = markup(h(TaskRelations, { task: base, onChange() {} }));
  assert.match(downstream, /a débloqué 1 tâche/);
});

test('a task with no link says so on both sides, and the search offers the other tasks', () => {
  const alone = task('solo1');
  world([alone]);
  const none = markup(h(TaskRelations, { task: alone, onChange() {} }));
  assert.doesNotMatch(none, /data-picker/, 'no other task to depend on');
  world([alone, task('more1')]);
  assert.match(markup(h(TaskRelations, { task: alone, onChange() {} })), /data-picker="Ajouter une dépendance…"/);
});

// The component as a plain function: its handlers can be called.
async function plain(tasks, current, onChange) {
  world(tasks);
  const fake = fakeReact([]);
  const { TaskRelations: Relations } = await createTree(stubs, fake.react).load('backlog/TaskRelations.tsx');
  return Relations({ task: current, onChange });
}
const named = (name, label) => (node) =>
  typeof node.type === 'function' && node.type.name === name && (label === undefined || node.props.label === label);

test('removing a dependency saves the list without it, adding one saves the list with it', async () => {
  const a = task('aaaa');
  const b = task('bbbb');
  const c = task('cccc');
  const waiting = task('wait', { dependsOn: ['aaaa', 'bbbb'] });
  const saved = [];
  const view = await plain([a, b, c, waiting], waiting, (list) => saved.push(list));
  const rows = findAll(view, named('LinkRow'));
  assert.deepEqual(
    rows.map((row) => [row.props.link.task.id, row.props.onRemove !== undefined]),
    [
      ['aaaa', true],
      ['bbbb', true],
    ],
  );
  rows[0].props.onRemove();
  rows[1].props.onRemove();
  const [picker] = findAll(view, named('PickerField', 'Ajouter une dépendance…'));
  picker.props.onPick({ id: 'cccc' });
  assert.deepEqual(saved, [['bbbb'], ['aaaa'], ['aaaa', 'bbbb', 'cccc']]);
});

test('the search offers the tasks of every project, its own first, never one that would close a loop', async () => {
  const mine = task('mine', { text: 'Mine' });
  const sameProject = task('same', { text: 'Same project' });
  const foreign = task('forn', { projectId: 'q', text: 'Order flour' });
  const closing = task('clos', { projectId: 'q', text: 'Waits for mine', dependsOn: ['mine'] });
  const view = await plain([foreign, closing, mine, sameProject], mine, () => {});
  const [picker] = findAll(view, named('PickerField', 'Ajouter une dépendance…'));
  assert.deepEqual(
    picker.props.items.map((item) => [item.label, item.detail]),
    [
      ['Same project', 'same'],
      ['Order flour', 'forn · ↗ Cadran'],
    ],
  );
});

test('opening a related task asks its project list to pick it', () => {
  world([]);
  openTask(task('forn', { projectId: 'q' }));
  assert.deepEqual(state.calls, [
    ['requestFocus', 'tasks', 'forn'],
    ['go', '#/p/q/tasks'],
  ]);
});

test('the blockers on a line carry their whole text in a tooltip, cut or not by the width of the line', () => {
  world([]);
  const html = markup(
    h(Blockers, {
      blockers: [task('a', { text: 'Pétrir' }), task('b', { projectId: 'q', text: 'Ring the alarm' })],
      projectId: 'p',
      titled: true,
    }),
  );
  assert.equal(
    html,
    '<span class="task-blockers" title="Attend : Pétrir · Ring the alarm ↗ Cadran">Attend : Pétrir · Ring the alarm <span class="project-mark" title="Tâche du projet Cadran">↗ Cadran</span></span>',
  );
  // A title the text cuts at 60 characters is whole in the tooltip, first line only.
  const long = 'Title '.repeat(12).trim();
  assert.ok(long.length > 60);
  const cut = markup(
    h(Blockers, { blockers: [task('c', { text: `${long}\nsecond line` })], projectId: 'p', titled: true }),
  );
  assert.ok(cut.includes(`title="Attend : ${long}"`), 'the tooltip has all of the title');
  assert.ok(cut.includes(`>Attend : ${long.slice(0, 60)}</span>`), 'the text is cut as before');
  assert.ok(!cut.includes('second line'));
});

test('the blockers of a task name the project of those that belong to another one', () => {
  world([]);
  const html = markup(
    h(Blockers, {
      blockers: [task('a', { text: 'Pétrir' }), task('b', { projectId: 'q', text: 'Ring the alarm' })],
      projectId: 'p',
    }),
  );
  assert.equal(
    html,
    'Attend : Pétrir · Ring the alarm <span class="project-mark" title="Tâche du projet Cadran">↗ Cadran</span>',
  );
  assert.equal(
    markup(h(ProjectMark, { name: 'Cadran' })),
    '<span class="project-mark" title="Tâche du projet Cadran">↗ Cadran</span>',
  );
});
