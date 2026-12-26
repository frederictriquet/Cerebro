import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { gutter } from '../web/src/backlog/gutter.ts';
import { claimableTask, epicPrompt } from '../web/src/backlog/tasks.ts';
import { createTree, fakeReact, findAll, h, provide, settle, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-6] Nothing of the backlog is lost in the list and the inspector: each function of the former backlog is
// found where this file says it is. The real components run; only the store, the network, the storage and the
// children that have their own tests are replaced by markers (`data-fn`).

// Mutable state of the stubs, set by each test.
const state = {
  projects: [],
  sessions: [],
  tasks: [],
  epics: [],
  run: null,
  focus: null,
  collapsed: new Set(),
  // The view of the space, and what the map keeps ([SPEC-DP-4]): the pick that was made on it.
  tasksView: 'list',
  mapPicked: null,
  carteAsked: [],
  asked: [],
  // What the components asked of the store and of the backlog, and the message the store fails with, if any.
  calls: [],
  fail: null,
};
const act =
  (name) =>
  async (...args) => {
    state.calls.push([name, ...args]);
    if (state.fail) throw new Error(state.fail);
  };
const store = () => ({
  projects: state.projects,
  sessions: state.sessions,
  tasks: state.tasks,
  epics: state.epics,
  agents: [],
  quotaProposals: [],
  updateTask: act('updateTask'),
  deleteTask: act('deleteTask'),
  updateEpic: act('updateEpic'),
  deleteEpic: act('deleteEpic'),
  startTask: act('startTask'),
  startCommandTask: act('startCommandTask'),
  startEpic: act('startEpic'),
  deleteCompletedBacklog: act('deleteCompletedBacklog'),
});
const marker = (fn, text, extra = {}) => h('button', { type: 'button', 'data-fn': fn, ...extra }, text);
const stubs = {
  'LlmSelector.tsx': { LlmSelector: () => null },
  'backlog/useTaskDecision.ts': {
    useTaskDecision: () => ({ decision: null, events: [], error: null, retry: () => {} }),
  },
  'store.tsx': { useStore: store, useRunEvents: () => {} },
  'epic-runs.ts': {
    useEpicRun: () => ({ run: state.run, refresh: async () => {} }),
    // Every epic of the fixture has the run of the world.
    useEpicRuns: (ids) => ({
      runs: new Map(state.run === null ? [] : ids.map((id) => [id, state.run])),
      error: null,
      loaded: true,
      refresh: async () => {},
    }),
    RUN_ACTIVE: ['running', 'waiting-validation', 'blocked'],
  },
  'storage.ts': {
    useStoredFlag: (key, fallback) => {
      state.asked.push(key);
      return [state.collapsed.has(key) || fallback, (next) => state.calls.push(['stored', key, next])];
    },
    // The folds of the epics, which the list keeps ([SPEC-DP-3]).
    readFlag: (key, fallback) => {
      state.asked.push(key);
      return state.collapsed.has(key) || fallback;
    },
    writeFlag: (key, next) => state.calls.push(['stored', key, next]),
  },
  'DelayedActionButton.tsx': {
    DelayedActionButton: ({ children }) => h('button', { type: 'button', 'data-fn': 'delayed' }, children),
  },
  'Dialog.tsx': {
    LaunchSessionDialog: (props) => h('div', { 'data-fn': 'launch-dialog', 'data-title': props.title }, props.children),
  },
  'backlog/TaskComposer.tsx': { TaskComposer: () => h('div', { 'data-fn': 'composer' }) },
  // The view of the machine and the state of the map: the graph is the real one, worked out from the world.
  'backlog/tasks-view.ts': {
    useTasksView: () => [state.tasksView, (view) => state.calls.push(['tasksView', view])],
  },
  'backlog/carte-state.ts': {
    useCarteState: (projectId, active) => {
      state.carteAsked.push([projectId, active]);
      const graph = active
        ? taskGraph(
            { tasks: state.tasks, epics: state.epics, projects: state.projects, analysis: analyse(state.tasks) },
            { projectId, hideDone: true, showOthers: true },
          )
        : null;
      return {
        options: MAP_OPTIONS,
        setOptions: (options) => state.calls.push(['options', options]),
        picked: state.mapPicked,
        setPicked: (pick) => state.calls.push(['mapPick', pick]),
        graph,
        layout: graph === null ? null : layoutGraph(graph),
      };
    },
  },
  'backlog/CarteView.tsx': {
    CarteView: (props) =>
      h('div', {
        'data-fn': 'carte',
        'data-pick':
          props.pick === null ? '' : `${props.pick.projectId}:${props.pick.selection.kind}:${props.pick.selection.id}`,
        'data-all': String(props.allProjects),
        'data-cards': props.layout.cards.size,
      }),
  },
  // The bars of the map are at the root of the space: the first one holds the choice of the view.
  'backlog/CarteBars.tsx': {
    CarteBars: (props) =>
      h(
        'div',
        { 'data-fn': 'carte-bars', 'data-all': String(props.allProjects), 'data-project': props.projectId ?? '' },
        props.head,
      ),
  },
  'backlog/Delegation.tsx': {
    DelegateButton: ({ kind }) => marker(`delegate-${kind}`, 'Traiter dans un autre projet…'),
    TaskDelegation: () => h('span', { 'data-fn': 'task-delegation' }),
    EpicDelegation: () => h('span', { 'data-fn': 'epic-delegation' }),
  },
  // The real button hides itself for a task that cannot be claimed: same rule.
  'ClaimControls.tsx': {
    ClaimToSessionButton: ({ task }) =>
      claimableTask(task, state.sessions, state.tasks) ? marker('claim', 'Rattacher à une session…') : null,
  },
  'EpicReviewActions.tsx': { EpicReviewActions: () => h('span', { 'data-fn': 'epic-review' }, 'Review de l’epic') },
  'backlog/EpicRunPanel.tsx': {
    EpicRunPanel: ({ run }) => h('div', { 'data-fn': 'epic-run-panel', 'data-status': run.status }),
  },
  'backlog/CommandRunView.tsx': {
    CommandRunView: () => h('details', { 'data-fn': 'command-run' }),
    CommandRunTracker: ({ task }) => h('i', { 'data-fn': 'command-tracker', 'data-task': task.id }),
  },
  'PickerField.tsx': {
    PickerField: ({ label, items }) => marker('picker', label, { 'data-label': label, 'data-count': items.length }),
  },
  'backlog/TaskSessionLink.tsx': {
    TaskSessionLink: ({ session }) => h('a', { 'data-fn': 'session-link', href: `#/s/${session.id}` }, session.title),
  },
  'route.ts': {
    href: (hash) => hash,
    go: (hash) => state.calls.push(['go', hash]),
    scopeHash: (projectId, space) => `#/p/${projectId}/${space}`,
  },
  // The request that the palette leaves for the space ([SPEC-UI-11]): none here. A task opened from the inspector
  // leaves one ([SPEC-DP-3]).
  'focus-request.ts': {
    usePendingFocus: () => state.focus,
    consumeFocus: (seq) => state.calls.push(['consumeFocus', seq]),
    requestFocus: (space, key) => state.calls.push(['requestFocus', space, key]),
    planTaskKey: (taskId) => `plan-task:${taskId}`,
    planEpicKey: (epicId) => `plan-epic:${epicId}`,
  },
};
const tree = createTree(stubs);
const { analyse, taskGraph } = await tree.load('backlog/graph.ts');
const { layoutGraph } = await tree.load('backlog/graph-layout.ts');
const MAP_OPTIONS = { critical: true, hideDone: true, showOthers: true, zoom: 1 };
const { BacklogContext } = await tree.load('backlog/context.ts');
const { TaskLine } = await tree.load('backlog/TaskLine.tsx');
const { EpicGroup } = await tree.load('backlog/EpicGroup.tsx');
const { TaskInspector } = await tree.load('backlog/TaskInspector.tsx');
const { taskState } = await tree.load('backlog/task-state.ts');
const { postponed, todayIso } = await tree.load('backlog/due.ts');
const { EpicInspector } = await tree.load('backlog/EpicInspector.tsx');
const { Backlog } = await tree.load('backlog/Backlog.tsx');
const { backlogList, OPEN_VIEW } = await tree.load('backlog/list-model.ts');
const WITH_DONE = { ...OPEN_VIEW, statuses: new Set(['todo', 'started', 'done']) };

const task = (id, over = {}) => ({
  id,
  projectId: 'p',
  text: `Task ${id}\nDetails of ${id}`,
  status: 'todo',
  sessionId: null,
  sourceSessionId: null,
  dependsOn: [],
  triage: null,
  automation: 'auto',
  validatedAt: null,
  runSettings: null,
  execution: { type: 'llm' },
  epicId: null,
  originTaskId: null,
  dueDate: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});
const epic = (id, over = {}) => ({
  id,
  projectId: 'p',
  title: `Epic ${id}`,
  description: '',
  sourceSessionId: null,
  originEpicId: null,
  dueDate: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});
const session = (id, status) => ({ id, status, title: `Session ${id}` });
const command = { type: 'command', commandId: 'c', completion: 'manual' };

function setWorld({ tasks = [], epics = [], sessions = [], run = null, collapsed = [] }) {
  Object.assign(state, {
    projects: [{ id: 'p', name: 'Atelier', workspaceMode: 'isolated' }],
    sessions,
    tasks,
    epics,
    run,
    focus: null,
    collapsed: new Set(collapsed),
    tasksView: 'list',
    mapPicked: null,
    carteAsked: [],
    asked: [],
    calls: [],
    fail: null,
  });
}
const scope = (over = {}) => ({
  projectId: 'p',
  projectTasks: state.tasks.filter((t) => t.projectId === 'p'),
  epics: state.epics.filter((e) => e.projectId === 'p'),
  launching: new Set(),
  commandActive: new Set(),
  setCommandActive: (taskId, active) => {
    state.calls.push(['scope.setCommandActive', taskId, active]);
  },
  startTask: (candidate) => {
    state.calls.push(['scope.startTask', candidate.id]);
  },
  startEpic: (candidate, prompt) => {
    state.calls.push(['scope.startEpic', candidate.id, prompt]);
  },
  reportError: (message) => {
    state.calls.push(['reportError', message]);
  },
  ...over,
});
const inScope = (element, over) => h(BacklogContext.Provider, { value: scope(over) }, element);
// A component of the backlog run as a plain function, to read its tree and call its handlers: `states` feed its
// useState calls in order, and the context of the backlog holds a scope.
async function plain(path, states = [], over, { effects = false } = {}) {
  const fake = fakeReact(states, { effects });
  const fresh = createTree(stubs, fake.react);
  const { BacklogContext: Context } = await fresh.load('backlog/context.ts');
  provide(Context, scope(over));
  return { ...(await fresh.load(path)), updates: fake.updates };
}
const render = (element, over) => renderToStaticMarkup(inScope(element, over));
// Texts of the buttons, in document order.
const buttons = (html) =>
  [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) =>
    match[1].replace(/<[^>]*>/g, '').replaceAll('&#x27;', "'"),
  );
const markers = (html) => [...html.matchAll(/data-fn="([^"]+)"/g)].map((match) => match[1]);

const noop = () => {};
// The lanes of a table that has none: what a row draws without a dependency to show.
const NO_LANES = gutter([], [], 'p');
const line = (candidate, over = {}, index) =>
  render(h(TaskLine, { task: candidate, index, gutter: NO_LANES, selected: false, onSelect: noop }), over);
// The buttons of a line after its title, which selects it.
const lineButtons = (html) => buttons(html).slice(1);

test('a line offers one button, the start of its task: Traiter, Relancer, Lancement…, or none', () => {
  const todo = task('a');
  setWorld({ tasks: [todo] });
  assert.deepEqual(lineButtons(line(todo)), ['Traiter dans une session…']);
  const started = task('b', { status: 'started', sessionId: 's' });
  setWorld({ tasks: [started], sessions: [session('s', 'exited')] });
  assert.deepEqual(lineButtons(line(started)), ['Relancer']);
  setWorld({ tasks: [todo] });
  assert.deepEqual(lineButtons(line(todo, { launching: new Set(['a']) })), ['Lancement…']);
  assert.match(line(todo, { launching: new Set(['a']) }), /disabled=""/);
  assert.match(
    line(todo, { launching: new Set(['a']) }),
    /<button type="button" class="btn primary start-icon busy"/,
    'a launch under way stays shown, whatever the pointer does',
  );
  assert.ok(!line(todo).includes('busy'), 'the start itself shows when the row is pointed at');
  setWorld({ tasks: [started], sessions: [session('s', 'running')] });
  assert.deepEqual(lineButtons(line(started)), [], 'a live session already works on it');
  setWorld({ tasks: [task('d', { status: 'done' })] });
  assert.deepEqual(lineButtons(line(task('d', { status: 'done' }))), []);
  const copy = task('copy', { projectId: 'other', originTaskId: 'a' });
  setWorld({ tasks: [todo, copy] });
  assert.deepEqual(lineButtons(line(todo)), [], 'handled in another project');
  const cmd = task('m', { execution: command });
  setWorld({ tasks: [cmd] });
  assert.deepEqual(lineButtons(line(cmd, { commandActive: new Set(['m']) })), [], 'its command is running');
});

test('a line shows its rank, title, status, session, due date and what the task waits for', () => {
  const first = task('first');
  const waiting = task('second', { dependsOn: ['first'], dueDate: '2000-01-01', status: 'todo' });
  setWorld({ tasks: [first, waiting] });
  const html = line(waiting, {}, 2);
  assert.match(html, /<span class="task-index">2\.<\/span><span>Task second<\/span>/);
  assert.match(
    html,
    /<span class="triage-text triage-blocked" title="[^"]*"><i class="triage-mark"[^>]*><\/i>Bloquée</,
  );
  assert.match(html, /Attend : Task first/);
  assert.match(html, /Échéance .*en retard/);
  assert.match(html, /disabled=""/, 'the start is disabled while a dependency is open');
  assert.match(html, /title="Terminez d&#x27;abord les tâches dont celle-ci dépend"/);
  const started = task('s', { status: 'started', sessionId: 'w' });
  setWorld({ tasks: [started], sessions: [session('w', 'running')] });
  assert.match(line(started), /data-fn="session-link" href="#\/s\/w"/);
});

test('a line is one row high: the title and what comes with it share one line, whole in their tooltips [SPEC-UI-15]', () => {
  const first = task('first', { text: 'Task first\nthe rest of the text is for the inspector' });
  const waiting = task('second', { dependsOn: ['first'], text: 'A title that the line may have to cut' });
  setWorld({ tasks: [first, waiting] });
  const html = render(
    h(TaskLine, { task: waiting, epicTitle: 'Epic e', gutter: NO_LANES, selected: false, onSelect: noop }),
  );
  const cell = html.match(/<td class="task-cell"[^>]*>(.*?)<\/td>/)[1];
  assert.match(cell, /^<div class="task-line-main"><button type="button" class="task-line-title" title="A title that/);
  assert.match(cell, /<\/button><div class="task-line-meta"><span class="pill task-status epic-tag"/);
  assert.match(
    cell,
    /<span class="task-blockers" title="Attend : Task first">Attend : Task first<\/span><\/div><\/div>$/,
  );
  assert.equal(html.match(/<tr /g).length, 1, 'one row, nothing under it');
  assert.ok(!html.includes('<br'), 'no break');
  assert.ok(
    buttons(html).includes('Traiter dans une session…'),
    'its button stays in the row, only the stylesheet shows it when pointed at',
  );
  assert.match(html, /class="btn primary start-icon"[^>]*title="Terminez d&#x27;abord/, 'the reason, when it has one');
  setWorld({ tasks: [first] });
  assert.match(
    render(h(TaskLine, { task: first, gutter: NO_LANES, selected: false, onSelect: noop })),
    /class="btn primary start-icon" title="Traiter dans une session…">/,
    'the ▷ names its action in its tooltip',
  );
});

test('a prerequisite of another project is named with its project in the line and in the inspector [SPEC-DP-2]', () => {
  const foreign = task('foreign', { projectId: 'other', text: 'Ring the alarm' });
  const waiting = task('waiting', { dependsOn: ['foreign'] });
  setWorld({ tasks: [foreign, waiting] });
  state.projects.push({ id: 'other', name: 'Cadran', workspaceMode: 'isolated' });
  const mark = '<span class="project-mark" title="Tâche du projet Cadran">↗ Cadran</span>';
  assert.ok(line(waiting).includes(`Attend : Ring the alarm ${mark}`), 'in the line');
  // The inspector lists what the task waits for under « Amont », each with its project when it differs.
  assert.ok(inspect(waiting).includes(mark), 'in the inspector');
  const own = task('own', { text: 'Own prerequisite' });
  const next = task('next', { dependsOn: ['own'] });
  setWorld({ tasks: [own, next] });
  assert.ok(!line(next).includes('project-mark'), 'a prerequisite of the project says nothing in the line');
  assert.ok(!inspect(next).includes('project-mark'), 'nor in the inspector');
});

test('a line of a command task carries the tracker that follows its command, and tells when it is selected', () => {
  const cmd = task('m', { execution: command });
  setWorld({ tasks: [cmd] });
  assert.deepEqual(markers(line(cmd)), ['task-delegation', 'command-tracker']);
  assert.deepEqual(markers(line(task('a'))), ['task-delegation']);
  const selected = render(h(TaskLine, { task: cmd, gutter: NO_LANES, selected: true, onSelect: noop }));
  assert.match(selected, /class="task-line todo selected"/);
  assert.match(selected, /aria-current="true"/);
});

const inspect = (candidate, over) => render(h(TaskInspector, { task: candidate }), over);

// The head of an inspector, run as a plain function: `states` feed its useState calls (the first one opens « … »).
const headOf = async (candidate, states = [true], over) => {
  const view = await plain('backlog/TaskHead.tsx', states, over);
  const here = scope(over);
  const props = {
    task: candidate,
    state: taskState(candidate, {
      sessions: state.sessions,
      tasks: state.tasks,
      launching: here.launching,
      commandActive: here.commandActive.has(candidate.id),
    }),
    hasQuestion: false,
    confirmOpen: false,
    correcting: false,
    onCorrect: () => state.calls.push(['correct']),
    onEdit: () => state.calls.push(['edit']),
    onClose: () => state.calls.push(['close']),
  };
  return { ...view, props, render: (more = {}) => view.TaskHead({ ...props, ...more }) };
};
const labelsOf = (rendered) =>
  findAll(rendered, (node) => node.type === 'button').map((node) => textOf(node) || node.props['aria-label']);

test('the inspector of a task shows its gestures as small buttons, then « Exécution », its text, dependencies, due date and epic [SPEC-PL-10]', () => {
  const open = task('a');
  const other = task('b');
  const inEpic = epic('e');
  setWorld({ tasks: [open, other], epics: [inEpic] });
  const html = inspect(open);
  assert.deepEqual(buttons(html), [
    // The head: the gestures that lead, then « … » for the others.
    'Lancer',
    'Ré-analyser',
    'Corriger le verdict',
    '…',
    // « Amont » and « Aval », then the values of « Exécution » that change in place.
    'Ajouter une dépendance…',
    'claude',
    'aucune',
    '+1 j',
    '+1 sem.',
    '+1 mois',
    'Epic',
  ]);
  assert.match(
    html,
    /<pre class="task-text">Details of a<\/pre>/,
    'the title is the head; the rest is the description',
  );
  assert.match(html, /aucune tâche/);
  assert.match(html, /data-label="Ajouter une dépendance…" data-count="1"/);
  assert.match(html, /data-label="Epic"/);
  assert.doesNotMatch(html, /Epic :/, 'the search field says « Epic : … » itself: no label beside it');
  assert.ok(html.indexOf('class="insp-h"') < html.indexOf('aria-label="Amont et aval"'), 'the head comes first');
  assert.ok(html.indexOf('aria-label="Amont et aval"') < html.indexOf('aria-label="Exécution"'));
  assert.ok(html.indexOf('aria-label="Exécution"') < html.indexOf('aria-label="Description"'));
});

test('the head of the inspector names the code, the epic with its progress, the state and the title [SPEC-UI-6]', async () => {
  const done = task('d', { epicId: 'e', status: 'done' });
  const open = task('a', { epicId: 'e', text: 'The title of the task\nand its description' });
  setWorld({ tasks: [done, open, task('c', { epicId: 'e' })], epics: [epic('e')] });
  const html = inspect(open);
  assert.match(
    html,
    /<span class="insp-chip epic" title="Epic « Epic e » : 1 terminée sur 3">.*<span class="insp-chip-text">Epic e<\/span> · 1\/3<\/span>/s,
  );
  assert.match(html, /<h2 class="insp-title" title="The title of the task">The title of the task<\/h2>/);
  assert.match(html, /<span class="pill task-status todo">À faire<\/span>/);
  assert.ok(!html.includes('and its description</h2>'));
  setWorld({ tasks: [open], epics: [] });
  assert.match(inspect(task('x')), /<span class="insp-chip">sans epic<\/span>/);
  const closable = await headOf(open);
  assert.deepEqual(
    findAll(closable.render(), (node) => node.props?.['aria-label'] === 'Fermer l’inspecteur').length,
    1,
  );
  click(closable.render(), (node) => node.props?.['aria-label'] === 'Fermer l’inspecteur');
  assert.deepEqual(state.calls, [['close']]);
  const alone = await headOf(open);
  assert.equal(
    findAll(alone.render({ onClose: undefined }), (node) => node.props?.['aria-label'] === 'Fermer l’inspecteur')
      .length,
    0,
    'no button to close where nothing closes',
  );
});

test('the inspector of a task ends with the sections the space adds to it, and the one of an epic closes with its × when asked [SPEC-DP-4]', () => {
  const open = task('a', { epicId: 'e' });
  const e = epic('e');
  setWorld({ tasks: [open], epics: [e] });
  const extra = h('section', { id: 'extra' }, 'Dans le graphe');
  const html = render(h(TaskInspector, { task: open }, extra));
  assert.match(
    html,
    /<section id="extra">Dans le graphe<\/section><\/div><\/div>$/,
    'the last thing of the scrolling body',
  );
  assert.ok(!inspect(open).includes('id="extra"'));
  const close = 'aria-label="Fermer l’inspecteur"';
  assert.ok(render(h(EpicInspector, { epic: e, onClose: () => {} })).includes(close));
  assert.ok(!inspectEpic(e).includes(close), 'no × where nothing closes');
});

test('« … » opens the other gestures in place: the session by hand, the review, the delegation, the claim, the takeover, done, edit, delete', async () => {
  const open = task('a');
  setWorld({ tasks: [open, task('b')], sessions: [session('s', 'running')], epics: [] });
  const shut = await headOf(open, [false]);
  assert.deepEqual(labelsOf(shut.render()), ['×', 'Lancer', 'Ré-analyser', 'Corriger le verdict', '…']);
  const { render } = await headOf(open, [true]);
  const view = render();
  assert.deepEqual(labelsOf(view), [
    '×',
    'Lancer',
    'Ré-analyser',
    'Corriger le verdict',
    '…',
    'Traiter dans une session…',
    'Lancer, relecture à la fin',
    'Je m’en charge',
    'Marquer terminée',
    'Éditer',
  ]);
  assert.ok(findAll(view, byComponent('DelegateButton')).length === 1, 'delegation');
  assert.ok(findAll(view, byComponent('ClaimToSessionButton')).length === 1, 'claim');
  assert.ok(findAll(view, byComponent('DelayedActionButton')).length === 1, 'delete');
  assert.equal(findAll(view, byLabel('…'))[0].props['aria-expanded'], true);
  const toggle = await headOf(open, [false]);
  click(toggle.render(), byLabel('…'));
  assert.deepEqual(changes(toggle.updates), [[0, true]]);
});

test('the inspector hides what does not apply: no epic field without epic, no delegation inside an epic', () => {
  const inside = task('a', { epicId: 'e' });
  setWorld({ tasks: [inside], epics: [] });
  assert.ok(!buttons(inspect(inside)).includes('Epic'));
  setWorld({ tasks: [inside], epics: [epic('e')] });
  const html = inspect(inside);
  assert.ok(buttons(html).includes('Epic'));
  const alone = task('x');
  setWorld({ tasks: [alone], epics: [] });
  assert.ok(!buttons(inspect(alone)).includes('Ajouter une dépendance…'), 'no other task to depend on');
});

test('inside an epic the head offers no delegation: the epic is delegated as a whole', async () => {
  const inside = task('a', { epicId: 'e' });
  setWorld({ tasks: [inside], epics: [epic('e')], sessions: [] });
  const { render } = await headOf(inside, [true]);
  assert.equal(findAll(render(), byComponent('DelegateButton')).length, 0);
  assert.equal(findAll((await headOf(task('x'), [true])).render(), byComponent('DelegateButton')).length, 1);
});

test('a finished task is reopened from its inspector, and no start, delegation or claim is offered', async () => {
  const done = task('a', { status: 'done' });
  setWorld({ tasks: [done] });
  assert.deepEqual(buttons(inspect(done)).slice(0, 3), ['…', 'claude', 'aucune'], 'no analysis to ask again');
  const { render } = await headOf(done, [true]);
  const view = render();
  assert.deepEqual(labelsOf(view), ['×', '…', 'Rouvrir', 'Éditer']);
  assert.equal(findAll(view, byComponent('DelegateButton')).length, 0, 'a finished task is not delegated');
  // The claim hides itself for a task that cannot be claimed: nothing of it shows.
  assert.ok(!markers(renderToStaticMarkup(inScope(h(TaskInspector, { task: done })))).includes('claim'));
  assert.equal(findAll(view, byComponent('DelayedActionButton')).length, 1, 'it can still be deleted');
});

test('a task started by a dead session is restarted from the inspector with Relancer', () => {
  const started = task('a', { status: 'started', sessionId: 's' });
  setWorld({ tasks: [started], sessions: [session('s', 'exited')] });
  assert.equal(buttons(inspect(started))[0], 'Relancer');
});

test('the inspector lists the dependencies with a button to remove each, and links the session the task came from', () => {
  const first = task('first');
  const second = task('second', { dependsOn: ['first'], sourceSessionId: 'origin' });
  setWorld({ tasks: [first, second], sessions: [session('origin', 'exited')] });
  const html = inspect(second);
  assert.match(html, /<li class="task-link todo">.*<span class="task-link-title">Task first<\/span>/);
  assert.match(html, /<button type="button" class="task-dep-remove" aria-label="Retirer la dépendance firs">×/);
  assert.match(html, /<a class="meta" href="#\/s\/origin">Issue de « Session origin »<\/a>/);
});

test('a command task shows its command in the inspector and cannot be delegated or claimed', () => {
  const cmd = task('m', { execution: command });
  setWorld({ tasks: [cmd] });
  const html = inspect(cmd);
  assert.deepEqual(
    markers(html).filter((name) => name === 'command-run'),
    ['command-run'],
  );
  assert.ok(!buttons(html).includes('Traiter dans un autre projet…'));
  assert.ok(
    buttons(inspect(cmd, { commandActive: new Set(['m']) })).every((label) => label !== 'Traiter dans une session…'),
  );
});

test('the inspector edits the text of the task in a field with save and cancel, and nothing else meanwhile', async () => {
  const open = task('a');
  setWorld({ tasks: [open, task('b')] });
  const { TaskInspector: Editing } = await plain('backlog/TaskInspector.tsx', [true, 'Edited text']);
  const rendered = Editing({ task: open });
  const labels = findAll(rendered, (node) => node.type === 'button').map((node) => textOf(node));
  // The head stays, as its own component; the description is the field with its two buttons.
  assert.deepEqual(labels, ['Enregistrer', 'Annuler']);
  assert.equal(findAll(rendered, byComponent('TaskHead')).length, 1);
  assert.deepEqual(
    findAll(rendered, (node) => node.type === 'textarea').map((node) => node.props.value),
    ['Edited text'],
  );
  assert.equal(findAll(rendered, (node) => node.type === 'pre').length, 0, 'the text is not shown twice');
  const view = await plain('backlog/TaskInspector.tsx', [false, 'Text']);
  const idle = view.TaskInspector({ task: open });
  assert.ok(findAll(idle, byLabel('Enregistrer')).length === 0);
  assert.equal(findAll(idle, (node) => node.type === 'pre').length, 1, 'the description is shown');
});

const group = (e, over = {}) => {
  const list = backlogList(
    state.tasks.filter((t) => t.projectId === 'p'),
    state.epics,
    over.showDone ? WITH_DONE : OPEN_VIEW,
  );
  return list.groups.find((candidate) => candidate.epic.id === e.id);
};
const header = (e, selection = null, over, folded = false) =>
  render(
    h(EpicGroup, {
      group: group(e),
      run: state.run,
      selection,
      onSelect: noop,
      collapsed: folded,
      onCollapse: noop,
      gutter: NO_LANES,
    }),
    over,
  );

test("an epic header shows its progress, the session working on it, « Traiter l'epic » and « Déléguer »", () => {
  const e = epic('e', { dueDate: '2000-01-01' });
  const a = task('a', { epicId: 'e', status: 'done' });
  const b = task('b', { epicId: 'e', status: 'started', sessionId: 'w' });
  const c = task('c', { epicId: 'e', dependsOn: ['b'] });
  setWorld({ tasks: [a, b, c], epics: [e], sessions: [session('w', 'exited')] });
  const html = header(e);
  assert.deepEqual(buttons(html).slice(0, 5), [
    '▾',
    'Epic e',
    "Traiter l'epic dans un worktree",
    'Traiter dans un autre projet…',
    '1.Task b',
  ]);
  assert.match(html, /1\/3 terminée/);
  assert.match(html, /<span class="epic-progress" aria-hidden="true"><span style="width:33\.3+%"/);
  assert.match(html, /Échéance .*en retard/);
  assert.match(html, /<span class="task-index">1\.<\/span><span>Task b<\/span>/);
  assert.match(html, /<span class="task-index">2\.<\/span><span>Task c<\/span>/);
  assert.ok(!html.includes('Task a'), 'the finished task is hidden by the filter');
});

test('an epic folded in this browser unfolds when the selection moves onto one of its tasks, and only then', async () => {
  const e = epic('e');
  setWorld({
    // `e` is a task of the epic and its id: only the kind of the selection tells which one is picked. `h` is hidden by
    // the filters of the list.
    tasks: [
      task('a', { epicId: 'e' }),
      task('b'),
      task('e', { epicId: 'e' }),
      task('h', { epicId: 'e', status: 'done' }),
    ],
    epics: [e],
    collapsed: ['cerebro.epicCollapsed.e'],
  });
  const unfolded = async (selection, grouping = 'epic') => {
    state.calls.length = 0;
    const { ListBody: Body } = await plain('backlog/ListBody.tsx', [], undefined, { effects: true });
    const list = backlogList(state.tasks, state.epics, { ...OPEN_VIEW, grouping });
    Body({ list, grouping, epics: state.epics, runs: new Map(), selection, onSelect: noop });
    return state.calls.filter(([name]) => name === 'stored');
  };
  assert.deepEqual(await unfolded({ kind: 'task', id: 'a' }), [['stored', 'cerebro.epicCollapsed.e', false]]);
  assert.deepEqual(await unfolded({ kind: 'task', id: 'b' }), [], 'a task of another epic leaves this one folded');
  assert.deepEqual(await unfolded({ kind: 'epic', id: 'e' }), [], 'selecting the epic itself does not unfold it');
  assert.deepEqual(await unfolded({ kind: 'task', id: 'h' }), [], 'a task that the filters hide is not on a line');
  assert.deepEqual(await unfolded(null), []);
  assert.deepEqual(
    await unfolded({ kind: 'task', id: 'a' }, 'status'),
    [],
    'the other groupings show no epic header: what the epic was left at is not touched',
  );
});

test('an epic header links the live session working on it and shows its delegation', async () => {
  const e = epic('e');
  const working = task('a', { epicId: 'e', status: 'started', sessionId: 'w' });
  setWorld({ tasks: [working], epics: [e], sessions: [session('w', 'running')] });
  // As a function: the line of the task, which links its session too, stays unexpanded.
  const { EpicGroup: Group } = await plain('backlog/EpicGroup.tsx');
  const view = Group({ group: group(e), run: state.run, selection: null, onSelect: noop });
  assert.deepEqual(
    findAll(view, byComponent('TaskSessionLink')).map((link) => link.props.session.id),
    ['w'],
  );
  assert.equal(findAll(view, byComponent('EpicDelegation')).length, 1);
  assert.ok(markers(inspectEpic(e)).includes('epic-delegation'));
});

test("an epic header writes why « Traiter l'epic » is disabled, and names where a started run goes on", () => {
  const e = epic('e');
  const blocked = task('a', { epicId: 'e', dependsOn: ['x'] });
  setWorld({ tasks: [blocked, task('x', { text: 'Prepare data' })], epics: [e] });
  const html = header(e);
  assert.match(html, /<p class="hint epic-start-reason">Attend des tâches hors de l&#x27;epic : Prepare data<\/p>/);
  assert.match(html, /disabled=""/);
  setWorld({
    tasks: [task('a', { epicId: 'e' })],
    epics: [e],
    run: { status: 'stopped', order: [], workspace: { mode: 'isolated', path: '/copy' } },
  });
  assert.ok(buttons(header(e)).includes('Poursuivre l’epic dans son worktree'));
  setWorld({
    tasks: [task('a', { epicId: 'e' })],
    epics: [e],
    run: { status: 'stopped', order: [], workspace: { mode: 'shared', path: '/project' } },
  });
  assert.ok(buttons(header(e)).includes('Poursuivre l’epic dans son dossier d’origine'));
  setWorld({
    tasks: [task('a', { epicId: 'e' })],
    epics: [e],
    run: { status: 'waiting-validation', order: [], workspace: null },
  });
  const held = header(e);
  assert.ok(
    !buttons(held).some((label) => label.includes("l'epic") || label.includes('l’epic')),
    'a run holds the epic',
  );
  assert.ok(!held.includes('epic-start-reason'));
  assert.ok(!buttons(held).includes('Traiter dans un autre projet…'));
});

test('an epic header folds its tasks, and says when it is empty or finished', () => {
  const e = epic('e');
  setWorld({ tasks: [task('a', { epicId: 'e' })], epics: [e] });
  const folded = header(e, null, undefined, true);
  assert.match(folded, /aria-expanded="false" aria-label="Déplier l&#x27;epic Epic e">▸/);
  assert.ok(!folded.includes('Task a'));
  const open = header(e);
  assert.match(open, /aria-expanded="true" aria-label="Replier l&#x27;epic Epic e">▾/);
  assert.ok(open.includes('Task a'));
  setWorld({ tasks: [], epics: [e] });
  assert.match(header(e), /Epic vide : rangez-y des tâches \(champ « Epic » d’une tâche ou de la saisie\)\./);
  assert.ok(!header(e, null, undefined, true).includes('Epic vide'), 'a folded epic does not say it is empty');
  setWorld({ tasks: [task('a', { epicId: 'e', status: 'done' }), task('b', { epicId: 'e' })], epics: [e] });
  const finished = render(
    h(EpicGroup, {
      group: backlogList(state.tasks, state.epics, OPEN_VIEW).groups[0],
      run: null,
      selection: null,
      onSelect: noop,
      collapsed: false,
      onCollapse: noop,
      gutter: NO_LANES,
    }),
  );
  assert.ok(finished.includes('Task b'));
});

test('selecting an epic header or a line is told to the list, and the selected one is marked', async () => {
  const e = epic('e');
  const inside = task('a', { epicId: 'e' });
  setWorld({ tasks: [inside], epics: [e] });
  const picks = [];
  const { EpicGroup: Group } = await plain('backlog/EpicGroup.tsx');
  const rendered = Group({
    group: group(e),
    run: null,
    selection: { kind: 'epic', id: 'e' },
    onSelect: (selection) => picks.push(selection),
    collapsed: false,
    onCollapse: noop,
    gutter: NO_LANES,
  });
  assert.equal(findAll(rendered, (node) => node.props?.className === 'epic-line selected').length, 1);
  const [title] = findAll(rendered, (node) => node.props?.className === 'epic-line-title');
  assert.equal(title.props['aria-current'], 'true');
  title.props.onClick();
  const [row] = findAll(rendered, (node) => typeof node.type === 'function' && node.props?.task?.id === 'a');
  assert.equal(row.props.selected, false);
  row.props.onSelect();
  assert.deepEqual(picks, [
    { kind: 'epic', id: 'e' },
    { kind: 'task', id: 'a' },
  ]);
  const other = Group({
    group: group(e),
    run: null,
    selection: { kind: 'task', id: 'a' },
    onSelect: () => {},
    collapsed: false,
    onCollapse: noop,
    gutter: NO_LANES,
  });
  assert.equal(findAll(other, (node) => node.props?.className === 'epic-line').length, 1, 'the header is not selected');
  const [selectedRow] = findAll(other, (node) => typeof node.type === 'function' && node.props?.task?.id === 'a');
  assert.equal(selectedRow.props.selected, true);
  const { TaskLine: Line } = await plain('backlog/TaskLine.tsx');
  const lineTitle = findAll(
    Line({ task: inside, index: 1, gutter: NO_LANES, selected: false, onSelect: () => picks.push('line') }),
    (node) => node.props?.className === 'task-line-title',
  );
  lineTitle[0].props.onClick();
  assert.equal(picks.at(-1), 'line');
});

const inspectEpic = (e, over) => render(h(EpicInspector, { epic: e }), over);

test('the inspector of an epic offers review, edition, deletion, due date, description and its run', () => {
  const e = epic('e', { description: 'Common context' });
  setWorld({ tasks: [task('a', { epicId: 'e' })], epics: [e] });
  const html = inspectEpic(e);
  assert.deepEqual(buttons(html), [
    'Confier à une session…',
    'Éditer',
    "Supprimer l'epic",
    '+1 jour',
    '+1 semaine',
    '+1 mois',
  ]);
  assert.ok(markers(html).includes('epic-review'), 'the review actions of the epic');
  assert.match(html, /<p class="epic-description">Common context<\/p>/);
  assert.match(html, /aria-label="Échéance"/);
  assert.ok(!markers(html).includes('epic-run-panel'));
  setWorld({
    tasks: [task('a', { epicId: 'e' })],
    epics: [e],
    run: { id: 'r', status: 'blocked', order: [], workspace: null },
  });
  assert.match(inspectEpic(e), /data-fn="epic-run-panel" data-status="blocked"/);
  assert.ok(
    !buttons(inspectEpic(e)).includes('Confier à une session…'),
    'an epic that is being run is not handed over',
  );
});

test('the inspector of an epic edits title, description and due date in a form', async () => {
  const e = epic('e', { description: 'Context', dueDate: '2030-01-01' });
  setWorld({ tasks: [], epics: [e] });
  const { EpicInspector: Editing } = await plain('backlog/EpicInspector.tsx', [true]);
  const forms = findAll(Editing({ epic: e }), (node) => node.props.submitLabel === 'Enregistrer');
  assert.equal(forms.length, 1);
  assert.deepEqual(
    [forms[0].props.initialTitle, forms[0].props.initialDescription, forms[0].props.initialDueDate],
    ['Epic e', 'Context', '2030-01-01'],
  );
  assert.equal(forms[0].props.withDueDate, true);
});

const space = async (over, states) => {
  const { Backlog: Fresh } = await plain('backlog/Backlog.tsx', states);
  return Fresh({ projectId: 'p', ...over });
};
const spaceMarkup = () => renderToStaticMarkup(h(Backlog, { projectId: 'p' }));

test('the space puts the entry above the list and the inspector of the first line at its right', () => {
  const e = epic('e');
  setWorld({ tasks: [task('a', { epicId: 'e' }), task('loose')], epics: [e] });
  const html = spaceMarkup();
  assert.equal(markers(html)[0], 'composer');
  assert.ok(markers(html).includes('delegate-epics'), 'the epic header offers « Déléguer »');
  assert.ok(!html.includes('Supprimer toutes les terminées'), 'nothing to delete: no finished task');
  assert.ok(!html.includes('<h1>'), 'the list has no title of its own, as in the mockup: the panel is the screen');
  assert.ok(html.indexOf('class="list-toolbar"') < html.indexOf('data-fn="composer"'), 'the bars come first');
  assert.ok(html.indexOf('data-fn="composer"') < html.indexOf('class="list-scroll"'));
  assert.ok(html.indexOf('class="list-scroll"') < html.indexOf('class="list-legend"'), 'the legend closes the panel');
  assert.ok(html.indexOf('class="list-panel"') < html.indexOf('<aside class="space-inspector"'));
  assert.match(html, /<span class="list-legend-count">2 tâches · 1 epic · 1 sans epic<\/span>/);
  assert.match(
    html,
    /<tr class="group-head"><td class="dep-gutter" aria-hidden="true"><\/td><th[^>]*>Sans epic<\/th><\/tr>/,
  );
  assert.match(html, /<aside class="space-inspector" aria-label="Epic">.*Supprimer l&#x27;epic/s);
  assert.match(html, /<div class="list-split">/, 'the inspector has its column');
  setWorld({ tasks: [task('only')], epics: [] });
  assert.match(spaceMarkup(), /<aside class="space-inspector" aria-label="Tâche">.*Corriger le verdict/s);
});

test('the space offers the status buttons with their counts, and the deletion of the finished tasks once they show', async () => {
  setWorld({ tasks: [task('a'), task('b', { status: 'started' }), task('c', { status: 'done' })], epics: [] });
  const open = spaceMarkup();
  // The first three buttons are the choice of the view of the space.
  assert.deepEqual(buttons(open).slice(0, 3), ['Pipeline', 'Liste', 'Carte']);
  assert.deepEqual(buttons(open).slice(3, 6), ['À faire (1)', 'En cours (1)', 'Terminées (1)']);
  assert.match(open, /role="group" aria-label="Statut"/);
  assert.match(open, /aria-pressed="true" class="choice checked">À faire \(1\)/);
  assert.match(open, /aria-pressed="false" class="choice">Terminées \(1\)/);
  assert.ok(!buttons(open).includes('Supprimer toutes les terminées'));
  assert.ok(!open.includes('Task c'));
  const all = await space({}, [WITH_DONE]);
  const labels = findAll(all, (node) => node.type === 'button' || node.props?.onAction).map((node) =>
    textOf(node.props.children),
  );
  assert.ok(labels.includes('Supprimer toutes les terminées'));
  setWorld({ tasks: [task('a')], epics: [] });
  assert.deepEqual(buttons(spaceMarkup()).slice(3, 6), ['À faire (1)', 'En cours (0)', 'Terminées (0)']);
});

test('an empty project says so, with no inspector', () => {
  setWorld({ tasks: [], epics: [] });
  const html = spaceMarkup();
  assert.match(html, /Aucune tâche\. Sélectionnez du texte dans un terminal/);
  assert.ok(!html.includes('space-inspector'));
  assert.ok(!html.includes('space-split'));
});

test('an epic is started from a dialog with the single-session choice, a task of an agent from the session dialog', async () => {
  const e = epic('e');
  setWorld({ tasks: [task('a', { epicId: 'e' })], epics: [e] });
  const withEpic = await space({}, [OPEN_VIEW, null, null, null, { epic: e, prompt: 'Treat the epic' }]);
  const dialogs = findAll(withEpic, (node) => typeof node.type === 'function' && node.type.name === 'StartEpicDialog');
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].props.initialPrompt, 'Treat the epic');
  const expanded = dialogs[0].type(dialogs[0].props);
  assert.equal(expanded.props.title, "Traiter l'epic : Epic e");
  const checkbox = findAll(expanded, (node) => node.type === 'input' && node.props.type === 'checkbox');
  assert.equal(checkbox.length, 1);
  assert.match(textOf(expanded.props.children), /Même session LLM pour tout l’epic/);
  const withTask = await space({}, [OPEN_VIEW, null, null, task('a')]);
  const launch = findAll(withTask, (node) => node.props?.title === 'Traiter : Task a');
  assert.equal(launch.length, 1);
  assert.equal(launch[0].props.initialPrompt, task('a').text);
});

// What each control does once it is there: every button acts on its own task or epic, and a refusal of the server
// reaches the zone of errors of the backlog.
const click = (rendered, predicate) => {
  const [node] = findAll(rendered, predicate);
  assert.ok(node, 'the control exists');
  return (node.props.onClick ?? node.props.onAction)();
};
const byLabel = (label) => (node) => node.type === 'button' && textOf(node) === label;
const byComponent = (name, label) => (node) =>
  typeof node.type === 'function' && node.type.name === name && (label === undefined || node.props.label === label);
const plainValue = (value) => (value instanceof Set ? [...value] : value);
const changes = (updates) => updates.map(({ index, value }) => [index, plainValue(value)]);

test('the buttons of the inspector of a task start, close and delete that task', async () => {
  const spare = task('spare');
  setWorld({ tasks: [spare, task('other')], epics: [] });
  const view = (await headOf(spare, [true])).render();
  click(view, byLabel('Traiter dans une session…'));
  click(view, byLabel('Marquer terminée'));
  click(view, byComponent('DelayedActionButton'));
  await settle();
  assert.deepEqual(state.calls, [
    ['scope.startTask', 'spare'],
    ['updateTask', 'spare', { status: 'done' }],
    ['deleteTask', 'spare'],
  ]);
  const done = task('done', { status: 'done' });
  setWorld({ tasks: [done], epics: [] });
  click((await headOf(done, [true])).render(), byLabel('Rouvrir'));
  assert.deepEqual(state.calls, [['updateTask', 'done', { status: 'todo' }]]);
});

test('« Planifier… » is offered to the task that the queue can start alone, and opens the Agenda on it [SPEC-AG-11]', async () => {
  const autonomous = { verdict: 'autonomous', confidence: 0.9, corrected: false, openQuestions: 0, analysis: null };
  const planLabels = (candidate) => buttons(inspect(candidate)).filter((label) => label === 'Planifier…');
  const offered = [
    task('a1', { triage: autonomous }),
    task('c1', { execution: command }),
    task('c2', { execution: command, triage: { ...autonomous, verdict: 'human' } }),
  ];
  setWorld({ tasks: offered });
  assert.deepEqual(
    offered.map((candidate) => planLabels(candidate).length),
    [1, 1, 1],
    'an autonomous task and a command, whatever the analysis says of the command',
  );
  const refused = [
    task('n1'),
    task('n2', { triage: { ...autonomous, verdict: 'human' } }),
    task('n3', { triage: autonomous, automation: 'manual' }),
    task('n4', { triage: autonomous, status: 'started' }),
    task('n5', { triage: autonomous, sessionId: 's9' }),
    task('n6', { triage: autonomous, status: 'done' }),
  ];
  setWorld({ tasks: refused });
  assert.deepEqual(
    refused.map((candidate) => planLabels(candidate).length),
    [0, 0, 0, 0, 0, 0],
    'not analysed, for a human, taken over, started, in a session, done',
  );

  const planned = task('a1', { triage: autonomous });
  setWorld({ tasks: [planned], epics: [] });
  click((await headOf(planned, [false])).render(), byLabel('Planifier…'));
  assert.deepEqual(state.calls, [
    ['requestFocus', 'agenda', 'plan-task:a1'],
    ['go', '#/p/p/agenda'],
  ]);
});

test('the delegation and the claim of the inspector are given the task, its project and the error zone', async () => {
  const spare = task('spare');
  setWorld({ tasks: [spare], sessions: [session('s', 'running')], epics: [] });
  const view = (await headOf(spare, [true])).render();
  const [delegate] = findAll(view, byComponent('DelegateButton'));
  assert.deepEqual([delegate.props.kind, delegate.props.id, delegate.props.projectId], ['tasks', 'spare', 'p']);
  delegate.props.onError('Delegation refused');
  const [claim] = findAll(view, byComponent('ClaimToSessionButton'));
  assert.equal(claim.props.task.id, 'spare');
  claim.props.onError('Claim refused');
  assert.deepEqual(state.calls, [
    ['reportError', 'Delegation refused'],
    ['reportError', 'Claim refused'],
  ]);
});

test('the dependencies, due date and epic of a task are changed from its inspector', async () => {
  const first = task('first');
  const second = task('second', { dependsOn: ['first'], epicId: 'e' });
  setWorld({ tasks: [first, second, task('spare')], epics: [epic('e'), epic('e2')] });
  const { TaskInspector: Inspector } = await plain('backlog/TaskInspector.tsx', [false, 'Text']);
  const view = Inspector({ task: second });
  // What each control of the relations builds is tested with the component (tests/task-relations.test.mjs).
  const [relations] = findAll(view, byComponent('TaskRelations'));
  assert.equal(relations.props.task.id, 'second');
  relations.props.onChange([]);
  relations.props.onChange(['first', 'spare']);
  await settle();
  assert.deepEqual(state.calls, [
    ['updateTask', 'second', { dependsOn: [] }],
    ['updateTask', 'second', { dependsOn: ['first', 'spare'] }],
  ]);
  // « Exécution »: the values change in place.
  state.calls.length = 0;
  const table = await plain('backlog/ExecutionTable.tsx', [null]);
  const row = table.ExecutionTable({ task: second, epics: state.epics, questions: [], subtasks: [], threshold: 0.9 });
  click(row, byLabel('+1 j'));
  click(row, byLabel('+1 mois'));
  const [choice] = findAll(row, byComponent('EpicChoice'));
  assert.equal(choice.props.value, 'e');
  choice.props.onChange('');
  choice.props.onChange('e2');
  await settle();
  const today = todayIso();
  assert.deepEqual(state.calls, [
    ['updateTask', 'second', { dueDate: postponed(null, { days: 1 }, today) }],
    ['updateTask', 'second', { dueDate: postponed(null, { months: 1 }, today) }],
    ['updateTask', 'second', { epicId: null }],
    ['updateTask', 'second', { epicId: 'e2' }],
  ]);
  // A click on the due date opens the field and the buttons to change it, in place.
  state.calls.length = 0;
  const idle = await plain('backlog/ExecutionTable.tsx', [null]);
  click(
    idle.ExecutionTable({ task: second, epics: [], questions: [], subtasks: [], threshold: 0.9 }),
    byLabel('aucune'),
  );
  assert.deepEqual(changes(idle.updates), [[0, 'due']]);
  const open = await plain('backlog/ExecutionTable.tsx', ['due']);
  const dated = { ...second, dueDate: '2031-02-03' };
  const editing = open.ExecutionTable({ task: dated, epics: [], questions: [], subtasks: [], threshold: 0.9 });
  const [date] = findAll(editing, (node) => node.type === 'input' && node.props.type === 'date');
  assert.equal(date.props.value, '2031-02-03');
  date.props.onChange({ target: { value: '2032-01-01' } });
  click(editing, byLabel('Effacer'));
  await settle();
  assert.deepEqual(state.calls, [
    ['updateTask', 'second', { dueDate: '2032-01-01' }],
    ['updateTask', 'second', { dueDate: null }],
  ]);
});

test('the text of a task is edited from its inspector: open, save, cancel, and no empty text', async () => {
  const spare = task('spare');
  setWorld({ tasks: [spare], epics: [] });
  const idle = await plain('backlog/TaskInspector.tsx', [false, 'Text']);
  // « Éditer » is a gesture of the head, which hands it to the inspector.
  findAll(idle.TaskInspector({ task: spare }), byComponent('TaskHead'))[0].props.onEdit();
  assert.deepEqual(changes(idle.updates), [
    [1, spare.text],
    [0, true],
  ]);
  const editing = await plain('backlog/TaskInspector.tsx', [true, 'Edited text']);
  const view = editing.TaskInspector({ task: spare });
  click(view, byLabel('Enregistrer'));
  await settle();
  assert.deepEqual(state.calls, [['updateTask', 'spare', { text: 'Edited text' }]]);
  assert.deepEqual(changes(editing.updates), [[0, false]]);
  click(view, byLabel('Annuler'));
  assert.deepEqual(changes(editing.updates).slice(1), [
    [1, spare.text],
    [0, false],
  ]);
  const empty = await plain('backlog/TaskInspector.tsx', [true, '   ']);
  const blank = empty.TaskInspector({ task: spare });
  assert.equal(findAll(blank, byLabel('Enregistrer'))[0].props.disabled, true);
  state.calls.length = 0;
  click(blank, byLabel('Enregistrer'));
  await settle();
  assert.deepEqual(state.calls, [], 'nothing is saved');
});

test('a refusal of the server reaches the error zone of the backlog, with its own message', async () => {
  const spare = task('spare');
  setWorld({ tasks: [spare], epics: [epic('e')] });
  state.fail = 'Refused by the server';
  const view = (await headOf(spare, [true])).render();
  click(view, byLabel('Marquer terminée'));
  click(view, byComponent('DelayedActionButton'));
  const { EpicInspector: EpicView } = await plain('backlog/EpicInspector.tsx', [false]);
  const epicView = EpicView({ epic: epic('e') });
  click(epicView, byComponent('DelayedActionButton'));
  await settle();
  assert.deepEqual(
    state.calls.filter(([name]) => name === 'reportError'),
    [
      ['reportError', 'Refused by the server'],
      ['reportError', 'Refused by the server'],
      ['reportError', 'Refused by the server'],
    ],
  );
});

test('the header of an epic starts it with its prompt, delegates it and folds its tasks', async () => {
  const e = epic('e', { description: 'Common context' });
  setWorld({ tasks: [task('a', { epicId: 'e' })], epics: [e] });
  const { EpicGroup: Group } = await plain('backlog/EpicGroup.tsx');
  const view = Group({
    group: group(e),
    run: null,
    selection: null,
    onSelect: () => {},
    collapsed: false,
    onCollapse: (folded) => state.calls.push(['collapse', 'e', folded]),
    gutter: NO_LANES,
  });
  click(view, byLabel("Traiter l'epic dans un worktree"));
  click(view, (node) => node.props?.className === 'epic-line-caret');
  const [delegate] = findAll(view, byComponent('DelegateButton'));
  assert.deepEqual([delegate.props.kind, delegate.props.id, delegate.props.projectId], ['epics', 'e', 'p']);
  delegate.props.onError('Delegation refused');
  assert.deepEqual(state.calls, [
    ['scope.startEpic', 'e', epicPrompt(e)],
    ['collapse', 'e', true],
    ['reportError', 'Delegation refused'],
  ]);
});

test('the inspector of an epic opens its form, deletes it, changes its due date and saves the form', async () => {
  const e = epic('e', { description: 'Context' });
  setWorld({ tasks: [], epics: [e] });
  const idle = await plain('backlog/EpicInspector.tsx', [false]);
  const view = idle.EpicInspector({ epic: e });
  click(view, byLabel('Éditer'));
  assert.deepEqual(changes(idle.updates), [[0, true]]);
  click(view, byComponent('DelayedActionButton'));
  findAll(view, byComponent('DueControl'))[0].props.onChange('2031-02-03');
  await settle();
  assert.deepEqual(state.calls, [
    ['deleteEpic', 'e'],
    ['updateEpic', 'e', { dueDate: '2031-02-03' }],
  ]);
  state.calls.length = 0;
  const editing = await plain('backlog/EpicInspector.tsx', [true]);
  const [form] = findAll(editing.EpicInspector({ epic: e }), byComponent('EpicForm'));
  await form.props.onSubmit('New title', 'New description', '2032-04-05');
  assert.deepEqual(state.calls, [
    ['updateEpic', 'e', { title: 'New title', description: 'New description', dueDate: '2032-04-05' }],
  ]);
  assert.deepEqual(changes(editing.updates), [[0, false]]);
  const cancelling = await plain('backlog/EpicInspector.tsx', [true]);
  const [cancelForm] = findAll(cancelling.EpicInspector({ epic: e }), byComponent('EpicForm'));
  cancelForm.props.onCancel();
  assert.deepEqual(changes(cancelling.updates), [[0, false]]);
});

// The space run as a function: the tree and the updates of its state, in the order of its useState calls.
const spaceRun = async (states, options) => {
  const loaded = await plain('backlog/Backlog.tsx', states, undefined, options);
  return { tree: loaded.Backlog({ projectId: 'p' }), updates: loaded.updates };
};

test('the × of the inspector closes it, and the next line picked opens it again [SPEC-UI-6]', async () => {
  setWorld({ tasks: [task('a'), task('b')], epics: [] });
  const open = await spaceRun([OPEN_VIEW, null]);
  const [inspector] = findAll(open.tree, byComponent('TaskInspector'));
  assert.equal(inspector.props.task.id, 'a', 'the first line is picked by default');
  inspector.props.onClose();
  assert.deepEqual(changes(open.updates), [[1, 'closed']]);
  const closed = await spaceRun([OPEN_VIEW, 'closed']);
  assert.equal(findAll(closed.tree, byComponent('TaskInspector')).length, 0);
  assert.equal(findAll(closed.tree, (node) => node.props?.className === 'list-split no-inspector').length, 1);
  const [list] = findAll(closed.tree, byComponent('ListBody'));
  assert.equal(list.props.selection, null, 'no line is shown as picked');
  list.props.onSelect({ kind: 'task', id: 'b' });
  assert.deepEqual(changes(closed.updates), [[1, { kind: 'task', id: 'b' }]]);
  const again = await spaceRun([OPEN_VIEW, { kind: 'task', id: 'b' }]);
  assert.equal(findAll(again.tree, byComponent('TaskInspector'))[0].props.task.id, 'b');
});

test('the filter bar sets the view of the space, and the deletion of the finished tasks acts on the project; a refusal is shown', async () => {
  setWorld({ tasks: [task('a'), task('b', { status: 'done' })], epics: [] });
  const { tree, updates } = await spaceRun([WITH_DONE]);
  const [filters] = findAll(tree, byComponent('ListToolbar'));
  assert.deepEqual([...filters.props.view.statuses], ['todo', 'started', 'done']);
  assert.deepEqual(filters.props.counts, { todo: 1, started: 0, done: 1 });
  assert.deepEqual(filters.props.triageCounts, { autonomous: 0, human: 0, prerequisite: 0 });
  filters.props.onChange(OPEN_VIEW);
  assert.deepEqual(changes(updates), [[0, OPEN_VIEW]]);
  click(tree, byComponent('DelayedActionButton'));
  await settle();
  assert.deepEqual(state.calls, [['deleteCompletedBacklog', 'p']]);
  assert.deepEqual(changes(updates).slice(1), [[2, null]]);
  state.fail = 'Refused by the server';
  click(tree, byComponent('DelayedActionButton'));
  await settle();
  assert.deepEqual(changes(updates).slice(-2), [
    [2, null],
    [2, 'Refused by the server'],
  ]);
});

test('the dialog of a task launches it and keeps its « Lancement… » until the server answers; a refusal is shown', async () => {
  const todo = task('a');
  setWorld({ tasks: [todo], epics: [] });
  const { tree, updates } = await spaceRun([OPEN_VIEW, null, null, todo]);
  const [dialog] = findAll(tree, (node) => node.props?.title === 'Traiter : Task a');
  assert.deepEqual([dialog.props.projectId, dialog.props.epicId, dialog.props.initialPrompt], ['p', null, todo.text]);
  await dialog.props.onLaunch({ model: 'cheap' });
  assert.deepEqual(state.calls, [['startTask', 'a', { model: 'cheap' }]]);
  assert.deepEqual(changes(updates), [
    [3, null],
    [2, null],
    [5, ['a']],
    [5, []],
  ]);
  updates.length = 0;
  state.fail = 'Launch refused';
  await assert.rejects(dialog.props.onLaunch({ model: 'cheap' }), /Launch refused/);
  assert.deepEqual(changes(updates), [
    [3, null],
    [2, null],
    [5, ['a']],
    [2, 'Launch refused'],
    [5, []],
  ]);
  updates.length = 0;
  dialog.props.onClose();
  assert.deepEqual(changes(updates), [[3, null]]);
});

test('the scope of the space opens the dialog of a task, runs a command at once, and ignores a second click', async () => {
  const todo = task('a');
  const cmd = task('m', { execution: command });
  setWorld({ tasks: [todo, cmd], epics: [] });
  const { tree, updates } = await spaceRun([OPEN_VIEW]);
  const scoped = tree.props.value;
  scoped.startTask(todo);
  assert.deepEqual(changes(updates), [[3, todo]]);
  assert.deepEqual(state.calls, [], 'an agent task waits for its dialog');
  updates.length = 0;
  scoped.startTask(cmd);
  await settle();
  assert.deepEqual(state.calls, [['startCommandTask', 'm']]);
  assert.deepEqual(changes(updates), [
    [2, null],
    [5, ['m']],
    [5, []],
  ]);
  state.calls.length = 0;
  const busy = await spaceRun([OPEN_VIEW, null, null, null, null, new Set(['m'])]);
  busy.tree.props.value.startTask(cmd);
  await settle();
  assert.deepEqual(state.calls, [], 'already launching');
  scoped.reportError('Zone message');
  scoped.setCommandActive('m', true);
  assert.deepEqual(changes(updates).slice(-2), [
    [2, 'Zone message'],
    [6, ['m']],
  ]);
});

test('an epic starts from its dialog, or at once when it holds only commands; its dialog launches it', async () => {
  const e = epic('e', { description: 'Context' });
  const agent = task('a', { epicId: 'e' });
  setWorld({ tasks: [agent], epics: [e] });
  const { tree, updates } = await spaceRun([OPEN_VIEW]);
  tree.props.value.startEpic(e, 'Prompt');
  assert.deepEqual(changes(updates), [[4, { epic: e, prompt: 'Prompt' }]]);
  assert.deepEqual(state.calls, []);
  const dialog = await spaceRun([OPEN_VIEW, null, null, null, { epic: e, prompt: 'Prompt' }]);
  const [shown] = findAll(dialog.tree, byComponent('StartEpicDialog'));
  assert.deepEqual([shown.props.projectId, shown.props.initialPrompt], ['p', 'Prompt']);
  await shown.props.onLaunch({ model: 'cheap' });
  assert.deepEqual(state.calls, [['startEpic', 'e', { model: 'cheap' }]]);
  assert.deepEqual(changes(dialog.updates), [
    [4, null],
    [2, null],
    [5, ['e']],
    [5, []],
  ]);
  // « Même session LLM pour tout l'epic » changes the prompt the dialog proposes and is sent with the launch.
  state.calls.length = 0;
  const single = await spaceRun([
    OPEN_VIEW,
    null,
    null,
    null,
    { epic: e, prompt: 'Prompt' },
    new Set(),
    new Set(),
    true,
  ]);
  const [singleDialog] = findAll(single.tree, byComponent('StartEpicDialog'));
  const expanded = singleDialog.type(singleDialog.props);
  assert.equal(expanded.props.promptFor(), epicPrompt(e, true));
  assert.equal(expanded.props.epicId, 'e');
  assert.equal(findAll(expanded, (node) => node.props?.type === 'checkbox')[0].props.checked, true);
  await expanded.props.onLaunch({ model: 'cheap' });
  assert.deepEqual(state.calls, [['startEpic', 'e', { model: 'cheap', singleSession: true }]]);
  setWorld({ tasks: [task('m', { epicId: 'e', execution: command })], epics: [e] });
  const commands = await spaceRun([OPEN_VIEW]);
  commands.tree.props.value.startEpic(e, 'Prompt');
  await settle();
  assert.deepEqual(state.calls, [['startEpic', 'e']], 'no dialog: nothing to choose for commands');
  assert.deepEqual(changes(commands.updates).slice(0, 2), [
    [2, null],
    [5, ['e']],
  ]);
});

test('a line and the head of an inspector show the title, status, session, due date and delegation of the task', async () => {
  const started = task('a', { status: 'started', sessionId: 'w', dueDate: '2000-01-01' });
  setWorld({ tasks: [started], sessions: [session('w', 'running')] });
  const html = inspect(started);
  assert.match(html, /<h2 class="insp-title" title="Task a">Task a<\/h2>/);
  assert.match(html, /task-status [a-z ]*">En cours/);
  assert.match(html, /data-fn="session-link" href="#\/s\/w"/);
  assert.match(html, /<dt>Échéance<\/dt><dd><button type="button" class="insp-value overdue"[^>]*>[^<]*en retard/);
  assert.ok(markers(html).includes('task-delegation'));
  assert.ok(markers(line(started)).includes('task-delegation'));
});

test('the head of the inspector of an epic shows its title, progress, session, due date and delegation', () => {
  const e = epic('e', { dueDate: '2000-01-01' });
  const working = task('a', { epicId: 'e', status: 'started', sessionId: 'w' });
  setWorld({
    tasks: [working, task('b', { epicId: 'e', status: 'done' })],
    epics: [e],
    sessions: [session('w', 'running')],
  });
  const html = inspectEpic(e);
  assert.match(html, /<strong>Epic e<\/strong>/);
  assert.match(html, /1\/2 terminée/);
  assert.match(html, /data-fn="session-link" href="#\/s\/w"/);
  assert.match(html, /Échéance .*en retard/);
});

test('the button of a line starts its task, and the tracker of a command tells the backlog when it runs', async () => {
  const todo = task('a');
  const cmd = task('m', { execution: command });
  setWorld({ tasks: [todo, cmd] });
  const { TaskLine: Line } = await plain('backlog/TaskLine.tsx');
  click(Line({ task: todo, selected: false, onSelect: noop }), byLabel('Traiter dans une session…'));
  const [tracker] = findAll(Line({ task: cmd, selected: false, onSelect: noop }), byComponent('CommandRunTracker'));
  tracker.props.onActive(true);
  assert.deepEqual(state.calls, [
    ['scope.startTask', 'a'],
    ['scope.setCommandActive', 'm', true],
  ]);
});

test('an error of the backlog is shown above the list as an alert, and nothing when there is none', async () => {
  setWorld({ tasks: [task('a')], epics: [] });
  const failed = await spaceRun([OPEN_VIEW, null, 'Refused by the server']);
  const [alert] = findAll(failed.tree, (node) => node.props?.role === 'alert');
  assert.equal(textOf(alert), 'Refused by the server');
  assert.match(alert.props.className, /form-error/);
  const quiet = await spaceRun([OPEN_VIEW, null, null]);
  assert.equal(findAll(quiet.tree, (node) => node.props?.role === 'alert').length, 0);
});

test('an epic is not started twice, counts only its open tasks to choose, and its checkbox changes the choice', async () => {
  const e = epic('e');
  const finishedAgent = task('d', { epicId: 'e', status: 'done' });
  const openCommand = task('m', { epicId: 'e', execution: command });
  setWorld({ tasks: [finishedAgent, openCommand], epics: [e] });
  const direct = await spaceRun([OPEN_VIEW]);
  direct.tree.props.value.startEpic(e, 'Prompt');
  await settle();
  assert.deepEqual(state.calls, [['startEpic', 'e']], 'a finished agent task does not ask for a dialog');
  state.calls.length = 0;
  const guarded = await spaceRun([OPEN_VIEW, null, null, null, null, new Set(['e'])]);
  guarded.tree.props.value.startEpic(e, 'Prompt');
  await settle();
  assert.deepEqual(state.calls, [], 'its launch is under way');
  const single = await spaceRun([
    OPEN_VIEW,
    null,
    null,
    null,
    { epic: e, prompt: 'Prompt' },
    new Set(),
    new Set(),
    true,
  ]);
  const [shown] = findAll(single.tree, byComponent('StartEpicDialog'));
  const [box] = findAll(shown.type(shown.props), (node) => node.props?.type === 'checkbox');
  box.props.onChange({ target: { checked: false } });
  assert.deepEqual(changes(single.updates).at(-1), [7, false]);
});

// ---- [SPEC-DP-3] The Liste is a table

const cells = (html) =>
  [...html.matchAll(/<td class="([a-z-]+)"[^>]*>(.*?)<\/td>/g)].map(([, name, body]) => [name, body]);
const plainText = (html) => html.replace(/<[^>]*>/g, '').replaceAll('&#x27;', "'");

test('a task is a row: its code, title, status, due date without the word, how it runs, and its button', () => {
  const todo = task('a1b2c3d4', { dueDate: '2000-01-01' });
  setWorld({ tasks: [todo] });
  const html = line(todo);
  assert.match(html, /^<tr class="task-line todo" data-id="a1b2c3d4">/);
  const row = cells(html);
  assert.deepEqual(
    row.map(([name]) => name),
    ['dep-gutter', 'task-code', 'task-cell', 'task-triage', 'task-due', 'task-execution', 'task-actions'],
  );
  const text = Object.fromEntries(row.map(([name, body]) => [name, plainText(body)]));
  assert.equal(text['task-code'], 'a1b2');
  assert.match(text['task-cell'], /^Task a1b2c3d4/);
  assert.equal(text['task-triage'], 'À faire', 'never analyzed: where it stands');
  assert.match(text['task-due'], /en retard/);
  assert.ok(!text['task-due'].includes('Échéance'), 'the column carries the word');
  assert.equal(text['task-execution'], 'nouvelle session');
  assert.equal(text['task-actions'], 'Traiter dans une session…');
  const done = task('d1', { status: 'done' });
  setWorld({ tasks: [done] });
  assert.equal(plainText(cells(line(done)).find(([name]) => name === 'task-execution')[1]), 'terminée');
  assert.equal(plainText(cells(line(done)).find(([name]) => name === 'task-due')[1]), '', 'no due date: an empty cell');
});

test('[SPEC-PL-1] the Triage cell of a row reads the analysis of its task, the threshold of its project and what it waits for', () => {
  const triage = (over = {}) => ({
    verdict: 'autonomous',
    confidence: 0.86,
    corrected: false,
    analysis: { status: 'done', trigger: 'created', error: null },
    openQuestions: 0,
    blockedSubtasks: 0,
    subtasksDone: 0,
    subtasksTotal: 2,
    ...over,
  });
  const cell = (row) => plainText(cells(line(row)).find(([name]) => name === 'task-triage')[1]);
  const auto = task('a1', { triage: triage() });
  setWorld({ tasks: [auto] });
  state.projects = [{ id: 'p', name: 'Atelier', workspaceMode: 'isolated', automationSettings: { threshold: 0.9 } }];
  assert.equal(cell(auto), 'Autonome · 0,86 · sous le seuil');
  state.projects = [{ id: 'p', name: 'Atelier', workspaceMode: 'isolated', automationSettings: { threshold: 0.8 } }];
  assert.equal(cell(auto), 'Autonome · 0,86');
  const human = task('h1', { triage: triage({ verdict: 'human', confidence: null, openQuestions: 2 }) });
  assert.equal(cell(human), 'Humain · 2 questions');
  const first = task('d41f0000');
  const waiting = task('w1', {
    dependsOn: ['d41f0000'],
    triage: triage({ verdict: 'prerequisite', confidence: null }),
  });
  setWorld({ tasks: [first, waiting] });
  assert.equal(cell(waiting), 'Attend d41f');
  const done = task('z1', { status: 'done', triage: triage() });
  assert.equal(cell(done), 'Terminée', 'a finished task has nothing to decide: it says it is finished');
});

test('a row says how its task runs from the run of its epic: step and state', () => {
  const e = epic('e');
  const current = task('a', { epicId: 'e', status: 'started', sessionId: 'w' });
  const next = task('b', { epicId: 'e', dependsOn: ['a'] });
  const run = { id: 'r', status: 'waiting-validation', order: ['a', 'b'], currentTaskId: 'a', workspace: null };
  setWorld({ tasks: [current, next], epics: [e], sessions: [session('w', 'waiting')], run });
  const rows = header(e).split('<tr class="task-line').slice(1);
  assert.equal(rows.length, 2);
  const executions = rows.map((row) =>
    plainText(cells(`<tr class="task-line${row}`).find(([n]) => n === 'task-execution')[1]),
  );
  assert.deepEqual(executions, ['étape 1 · à valider', 'étape 2']);
  setWorld({
    tasks: [current, next],
    epics: [e],
    sessions: [session('w', 'waiting')],
    run: { ...run, singleSession: true },
  });
  assert.match(header(e), /étape 2 · session de l&#x27;epic/);
});

test('the space lists a project as one table: seven columns, a tbody per epic, the loose tasks under their title', () => {
  const e = epic('e');
  setWorld({ tasks: [task('a', { epicId: 'e' }), task('loose')], epics: [e] });
  const html = spaceMarkup();
  assert.match(html, /<div class="task-table-wrap"><table class="task-table">/);
  const heads = [...html.match(/<thead>.*?<\/thead>/)[0].matchAll(/<th scope="col"[^>]*>(.*?)<\/th>/g)].map(
    ([, text]) => plainText(text),
  );
  assert.deepEqual(heads, ['Dép.', '#', 'Tâche', 'Triage', 'Échéance', 'Exécution', 'Actions']);
  assert.equal(html.match(/<col /g).length, 7);
  const bodies = [...html.matchAll(/<tbody class="([a-z-]+)">/g)].map(([, name]) => name);
  assert.deepEqual(bodies, ['epic-group', 'loose-group']);
  assert.match(
    html,
    /<tr class="epic-line selected" data-id="e"><td class="dep-gutter" aria-hidden="true"><\/td><td colSpan="6">/,
    'the gutter is the first cell of every row; the header spans the other six',
  );
  assert.equal(html.match(/<tr class="task-line/g).length, 2);
  assert.ok(!html.includes('<li class="task-line'), 'no list left');
});

test('the legend counts a task whose epic is gone with the tasks without epic, and the list has no inspector for nothing', () => {
  setWorld({
    tasks: [task('a', { epicId: 'e' }), task('orphan', { epicId: 'gone' }), task('loose')],
    epics: [epic('e')],
  });
  assert.match(spaceMarkup(), /3 tâches · 1 epic · 2 sans epic/);
  setWorld({ tasks: [task('d', { status: 'done' })], epics: [] });
  const hidden = spaceMarkup();
  assert.match(hidden, /<div class="list-split no-inspector">/, 'the finished task is not listed: nothing to inspect');
  assert.ok(!hidden.includes('space-inspector'));
});

test('without an epic, the loose tasks have no title row', () => {
  setWorld({ tasks: [task('loose')], epics: [] });
  const html = spaceMarkup();
  assert.ok(!html.includes('Sans epic'));
  assert.match(html, /<tbody class="loose-group"><tr class="task-line todo selected" data-id="loose">/);
});

// ---- [SPEC-DP-3] The filters and the grouping of the Liste

const { ListBody } = await tree.load('backlog/ListBody.tsx');
const listOf = (view) =>
  backlogList(
    state.tasks.filter((t) => t.projectId === 'p'),
    state.epics,
    view,
  );
const body = (view, runs = new Map(), selection = null) =>
  render(
    h(ListBody, {
      list: listOf(view),
      grouping: view.grouping,
      epics: state.epics,
      runs,
      selection,
      onSelect: noop,
    }),
  );
const executions = (html) =>
  [...html.matchAll(/<td class="task-execution">(.*?)<\/td>/g)].map(([, text]) => plainText(text));

test('the list keeps which epics are folded in this browser, one flag per epic', () => {
  const e = epic('e');
  const f = epic('f');
  setWorld({
    tasks: [task('a', { epicId: 'e' }), task('b', { epicId: 'f' })],
    epics: [e, f],
    collapsed: ['cerebro.epicCollapsed.e'],
  });
  const html = body(OPEN_VIEW);
  assert.deepEqual([...new Set(state.asked)].sort(), ['cerebro.epicCollapsed.e', 'cerebro.epicCollapsed.f']);
  assert.match(html, /aria-expanded="false" aria-label="Déplier l&#x27;epic Epic e">▸/);
  assert.match(html, /aria-expanded="true" aria-label="Replier l&#x27;epic Epic f">▾/);
  assert.ok(!html.includes('Task a'), 'the folded epic hides its tasks');
  assert.ok(html.includes('Task b'));
});

// What the gutter cell of each row draws: its lane pieces as `lane:part`, its node, whether it has a diamond.
const gutterRows = (html) =>
  [
    ...html.matchAll(
      /<tr class="([^"]*)"(?: data-id="([^"]*)")?><td class="dep-gutter" aria-hidden="true">(.*?)<\/td>/g,
    ),
  ].map(([, className, id, inner]) => ({
    row: id ?? className,
    lanes: [...inner.matchAll(/data-lane="(\d+)" data-part="(\w+)"/g)].map(([, lane, part]) => `${lane}:${part}`),
    node: inner.match(/dep-node (task|epic)/)?.[1] ?? null,
    diamond: inner.includes('dep-external'),
  }));
const drawn = (html) => gutterRows(html).map(({ row, lanes, node }) => [row, lanes.join(' '), node ?? '']);

test('the list draws a lane between the rows of two linked tasks, and every row in between lets it through [SPEC-DP-3]', () => {
  const e = epic('e');
  setWorld({
    tasks: [task('a', { epicId: 'e', dependsOn: ['x'] }), task('b', { epicId: 'e' }), task('x')],
    epics: [e],
  });
  const rows = drawn(body(OPEN_VIEW));
  assert.deepEqual(
    rows.filter(([row]) => row !== 'epic-note'),
    [
      ['e', '', ''],
      ['a', '0:first', 'task'],
      ['b', '0:through', ''],
      ['group-head', '0:through', ''],
      ['x', '0:last', 'task'],
    ],
    'the header of the epic is above the link; the header of « Sans epic » and the task between are crossed',
  );
});

test('the note and the hint under an epic header let the lanes that run under it through', () => {
  const [e, f] = [epic('e'), epic('f')];
  setWorld({ tasks: [task('a', { epicId: 'e', dependsOn: ['x'] }), task('x')], epics: [e, f] });
  // Both epics say why their start is blocked; the empty one says it is empty too. The lane of a to x runs behind
  // everything under the header of the empty epic, and not behind the note of the first one, which is above a.
  assert.deepEqual(drawn(body(OPEN_VIEW)), [
    ['e', '', ''],
    ['epic-note', '', ''],
    ['a', '0:first', 'task'],
    ['f', '0:through', ''],
    ['epic-note', '0:through', ''],
    ['epic-note', '0:through', ''],
    ['group-head', '0:through', ''],
    ['x', '0:last', 'task'],
  ]);
});

test('a folded epic carries the links of its tasks on its header, with a square node, and its lines are gone', () => {
  const e = epic('e');
  setWorld({
    tasks: [task('a', { epicId: 'e', dependsOn: ['x'] }), task('b', { epicId: 'e' }), task('x')],
    epics: [e],
    collapsed: ['cerebro.epicCollapsed.e'],
  });
  assert.deepEqual(
    drawn(body(OPEN_VIEW)).filter(([row]) => row !== 'epic-note'),
    [
      ['e', '0:first', 'epic'],
      ['group-head', '0:through', ''],
      ['x', '0:last', 'task'],
    ],
  );
});

test('a task that waits for a task of another project has a diamond on its row, a finished one a faded diamond', () => {
  setWorld({
    tasks: [
      task('a', { dependsOn: ['f'] }),
      task('b', { dependsOn: ['g'] }),
      task('f', { projectId: 'other' }),
      task('g', { projectId: 'other', status: 'done' }),
    ],
  });
  const html = body(OPEN_VIEW);
  assert.deepEqual(
    gutterRows(html).map(({ row, diamond, node }) => [row, diamond, node]),
    [
      ['a', true, 'task'],
      ['b', true, 'task'],
    ],
  );
  assert.match(html, /data-id="a"><td class="dep-gutter" aria-hidden="true">.*?dep-external blocking/);
  assert.match(html, /data-id="b"><td class="dep-gutter" aria-hidden="true">.*?dep-external satisfied/);
});

test('a prerequisite of the project that the filters hide draws nothing: no lane, no diamond', () => {
  setWorld({ tasks: [task('d', { status: 'done' }), task('a', { dependsOn: ['d'] })] });
  const html = body(OPEN_VIEW);
  assert.deepEqual(drawn(html), [['a', '', '']]);
  assert.ok(!html.includes('dep-external') && !html.includes('dep-node'));
  assert.ok(html.includes('Attend') === false, 'it is finished, the line does not wait for it either');
  setWorld({ tasks: [task('d', { status: 'started' }), task('a', { dependsOn: ['d'] })] });
  const hidden = body({ ...OPEN_VIEW, statuses: new Set(['todo']) });
  assert.deepEqual(drawn(hidden), [['a', '', '']]);
  assert.match(hidden, /Attend : Task d/, 'the line still names what it waits for');
});

test('the caret of an epic header in the list folds it for this browser, and unfolds it', async () => {
  const e = epic('e');
  setWorld({ tasks: [task('a', { epicId: 'e' })], epics: [e], collapsed: ['cerebro.epicCollapsed.f'] });
  const { ListBody: Body } = await plain('backlog/ListBody.tsx');
  const list = backlogList(state.tasks, state.epics, OPEN_VIEW);
  const [group] = findAll(
    Body({ list, grouping: 'epic', epics: state.epics, runs: new Map(), selection: null, onSelect: noop }),
    byComponent('EpicGroup'),
  );
  assert.equal(group.props.collapsed, false);
  group.props.onCollapse(true);
  group.props.onCollapse(false);
  assert.deepEqual(
    state.calls.filter(([name]) => name === 'stored'),
    [
      ['stored', 'cerebro.epicCollapsed.e', true],
      ['stored', 'cerebro.epicCollapsed.e', false],
    ],
  );
});

test('every row of the table spans its seven columns: the gutter cell, then the cells or one that spans the rest', () => {
  const [e, f] = [epic('e'), epic('f')];
  setWorld({ tasks: [task('a', { epicId: 'e', dependsOn: ['x'] }), task('x')], epics: [e, f] });
  const rows = (html) => [...html.matchAll(/<tr [^>]*>.*?<\/tr>/g)].map(([row]) => row);
  const span = (row) =>
    [...row.matchAll(/<t[dh]([^>]*)>/g)].reduce(
      (sum, [, attributes]) => sum + Number(/colSpan="(\d+)"/.exec(attributes)?.[1] ?? 1),
      0,
    );
  for (const view of [OPEN_VIEW, { ...OPEN_VIEW, grouping: 'status' }, { ...OPEN_VIEW, grouping: 'none' }]) {
    const found = rows(body(view));
    assert.ok(found.length >= 2);
    for (const row of found) assert.equal(span(row), 7, row.slice(0, 80));
  }
  const kinds = rows(body(OPEN_VIEW)).map((row) => /^<tr class="([a-z-]+)/.exec(row)[1]);
  assert.deepEqual(new Set(kinds), new Set(['epic-line', 'epic-note', 'task-line', 'group-head']));
});

test('under « Grouper : Statut » the lanes follow the order of the groups and cross the header between them', () => {
  setWorld({ tasks: [task('a'), task('b', { status: 'started', dependsOn: ['a'] })] });
  assert.deepEqual(drawn(body({ ...OPEN_VIEW, grouping: 'status' })), [
    ['group-head', '', ''],
    ['a', '0:first', 'task'],
    ['group-head', '0:through', ''],
    ['b', '0:last', 'task'],
  ]);
});

test('every row of the table starts with its gutter cell, a task of the flat list included', () => {
  setWorld({ tasks: [task('a'), task('b', { dependsOn: ['a'] })] });
  const html = body({ ...OPEN_VIEW, grouping: 'none' });
  assert.equal(html.match(/<tr /g).length, 2);
  assert.equal(html.match(/<tr [^>]*><td class="dep-gutter"/g).length, 2);
  assert.deepEqual(drawn(html), [
    ['a', '0:first', 'task'],
    ['b', '0:last', 'task'],
  ]);
});

test('the filter bar toggles a status, picks an epic and a grouping, each from its own group of buttons', async () => {
  const seen = [];
  const { ListFilters } = await plain('backlog/ListFilters.tsx');
  const epics = [epic('e'), epic('f', { title: 'An epic whose title is much too long for a button' })];
  const bar = (view) =>
    ListFilters({ view, counts: { todo: 2, started: 1, done: 3 }, epics, onChange: (next) => seen.push(next) });
  const tree = bar(OPEN_VIEW);
  const [statuses] = findAll(tree, byComponent('ToggleGroup', 'Statut'));
  assert.deepEqual([...statuses.props.pressed], ['todo', 'started']);
  assert.deepEqual(
    statuses.props.options.map((option) => option.label),
    ['À faire (2)', 'En cours (1)', 'Terminées (3)'],
  );
  statuses.props.onToggle('done');
  statuses.props.onToggle('todo');
  const [choice] = findAll(tree, byComponent('ChoiceGroup', 'Epic'));
  assert.deepEqual(
    choice.props.options.map((option) => option.value),
    ['*', 'e', 'f', '-'],
  );
  assert.deepEqual(
    choice.props.options.map((option) => option.label),
    ['Toutes', 'Epic e', 'An epic whose title is much…', 'Sans epic'],
  );
  assert.equal(choice.props.options[2].title, 'An epic whose title is much too long for a button');
  choice.props.onChange('e');
  const [grouping] = findAll(tree, byComponent('ChoiceGroup', 'Grouper'));
  assert.deepEqual(
    grouping.props.options.map((option) => [option.value, option.label]),
    [
      ['epic', 'Epic'],
      ['status', 'Statut'],
      ['none', 'Aucun'],
    ],
  );
  grouping.props.onChange('status');
  assert.deepEqual(
    seen.map((view) => [[...view.statuses], view.epic, view.grouping]),
    [
      [['todo', 'started', 'done'], '*', 'epic'],
      [['started'], '*', 'epic'],
      [['todo', 'started'], 'e', 'epic'],
      [['todo', 'started'], '*', 'status'],
    ],
  );
  const stale = findAll(bar({ ...OPEN_VIEW, epic: 'gone' }), byComponent('ChoiceGroup', 'Epic'))[0];
  assert.equal(stale.props.value, '*', 'an epic that is gone lists every task: « Toutes »');
  assert.equal(findAll(bar({ ...OPEN_VIEW, epic: '-' }), byComponent('ChoiceGroup', 'Epic'))[0].props.value, '-');
  const without = ListFilters({ view: OPEN_VIEW, counts: { todo: 0, started: 0, done: 0 }, epics: [], onChange: noop });
  assert.equal(findAll(without, byComponent('ChoiceGroup', 'Epic')).length, 0, 'no epic, nothing to choose');
  assert.equal(findAll(without, byComponent('ChoiceGroup', 'Grouper')).length, 1);
});

test('the space shows the filter bar once the project has a task, and none before', () => {
  setWorld({ tasks: [], epics: [epic('e')] });
  assert.ok(!spaceMarkup().includes('aria-label="Statut"'));
  assert.ok(!spaceMarkup().includes('aria-label="Triage"'));
  setWorld({ tasks: [task('a')], epics: [] });
  assert.match(spaceMarkup(), /role="group" aria-label="Statut"/);
  assert.match(spaceMarkup(), /role="group" aria-label="Triage"/);
});

test('« Supprimer toutes les terminées » shows once the finished tasks of the whole project are in the list', async () => {
  const e = epic('e');
  setWorld({ tasks: [task('a'), task('b', { status: 'done', epicId: 'e' })], epics: [e] });
  const shows = async (view) => findAll((await spaceRun([view])).tree, byComponent('DelayedActionButton')).length === 1;
  assert.equal(await shows(OPEN_VIEW), false, 'finished tasks hidden');
  assert.equal(await shows(WITH_DONE), true);
  assert.equal(await shows({ ...WITH_DONE, grouping: 'none' }), true);
  assert.equal(await shows({ ...WITH_DONE, epic: 'e' }), false, 'the list holds the finished tasks of one epic only');
  assert.equal(await shows({ ...WITH_DONE, epic: '-' }), false, 'the list holds the tasks of no epic only');
  assert.equal(await shows({ ...WITH_DONE, epic: 'gone' }), true, 'an epic that is gone lists every task');
  setWorld({ tasks: [task('a')], epics: [] });
  assert.equal(await shows(WITH_DONE), false, 'no finished task to delete');
});

test('a project whose tasks the filters all hide says so and offers to put the filters back', async () => {
  setWorld({ tasks: [task('a')], epics: [] });
  const finishedOnly = { ...OPEN_VIEW, statuses: new Set(['done']), grouping: 'none' };
  const { tree, updates } = await spaceRun([finishedOnly]);
  const hints = findAll(tree, (node) => node.props?.className === 'empty-hint').map((node) => textOf(node));
  assert.equal(hints.length, 1);
  assert.match(hints[0], /^Aucune tâche ne correspond à ces filtres\./);
  assert.ok(!hints[0].includes('Sélectionnez du texte'));
  click(tree, byLabel('Remettre les filtres'));
  assert.deepEqual(changes(updates), [[0, OPEN_VIEW]]);
  const nothing = await spaceRun([{ ...WITH_DONE, statuses: new Set() }]);
  assert.equal(findAll(nothing.tree, byLabel('Remettre les filtres')).length, 1, 'no status pressed: the same hint');
  setWorld({ tasks: [], epics: [] });
  const empty = await spaceRun([OPEN_VIEW]);
  assert.equal(findAll(empty.tree, byLabel('Remettre les filtres')).length, 0, 'a project without task has no filter');
});

test('the space hands the view, the runs of its epics and the list to its body, and shows no hint over tasks', async () => {
  const e = epic('e');
  const run = { id: 'r', status: 'running', order: ['a'], currentTaskId: 'a', workspace: null };
  setWorld({ tasks: [task('a', { epicId: 'e' }), task('b')], epics: [e], run });
  for (const grouping of ['epic', 'status', 'none']) {
    const { tree } = await spaceRun([{ ...OPEN_VIEW, grouping }]);
    const [listBody] = findAll(tree, byComponent('ListBody'));
    assert.equal(listBody.props.grouping, grouping);
    assert.deepEqual([...listBody.props.runs.keys()], ['e']);
    assert.equal(listBody.props.runs.get('e'), run);
    assert.deepEqual(
      findAll(tree, (node) => node.props?.className === 'empty-hint'),
      [],
      `tasks are listed under « ${grouping} »: no hint`,
    );
  }
  const { tree } = await spaceRun([{ ...OPEN_VIEW, grouping: 'status' }]);
  assert.equal(findAll(tree, byComponent('ListBody'))[0].props.list.sections.length, 1);
});

test('the bar of the space offers the Liste and the Carte, the view of the machine being the one that is checked', () => {
  setWorld({ tasks: [task('a')], epics: [] });
  const list = spaceMarkup();
  assert.match(list, /role="radiogroup" aria-label="Vue"/);
  assert.match(list, /aria-checked="true" class="choice checked" title="Les tâches en liste \(G puis T\)">Liste/);
  assert.match(list, /aria-checked="false" class="choice" title="Les dépendances en carte \(G puis C\)">Carte/);
  assert.deepEqual(state.carteAsked, [['p', false]], 'nothing is worked out for the map while the list shows');
  state.tasksView = 'map';
  const map = spaceMarkup();
  assert.match(map, /aria-checked="false" class="choice" title="Les tâches en liste[^"]*">Liste/);
  assert.match(map, /aria-checked="true" class="choice checked" title="Les dépendances en carte[^"]*">Carte/);
});

test('the choice of the head sets the view of the machine', async () => {
  setWorld({ tasks: [task('a')], epics: [] });
  const { tree } = await spaceRun([OPEN_VIEW, null]);
  const [bar] = findAll(tree, byComponent('ListToolbar'));
  assert.equal(bar.props.tasksView, 'list');
  bar.props.onTasksView('map');
  assert.deepEqual(state.calls, [['tasksView', 'map']]);
});

test('on the map the choice of the view moves into the bar of the map, and the entry, the filters of the list and the deletion of the finished tasks are dropped', async () => {
  setWorld({ tasks: [task('a'), task('b', { status: 'done' })], epics: [] });
  state.tasksView = 'map';
  const html = spaceMarkup();
  assert.ok(markers(html).includes('carte'));
  assert.ok(!markers(html).includes('composer'), 'the one-line entry is the list’s');
  assert.ok(!html.includes('aria-label="Statut"'), 'the filters of the list do not apply to the map');
  // The deletion would show with the finished tasks listed: it is the list's, so it does not show on the map.
  const listed = await spaceRun([WITH_DONE]);
  const labels = findAll(listed.tree, (node) => node.props?.onAction).map((node) => textOf(node.props.children));
  assert.ok(!labels.includes('Supprimer toutes les terminées'));
  assert.ok(!html.includes('<h1>'), 'the map is one panel: it has no head of its own');
  assert.match(
    html,
    /data-fn="carte-bars" data-all="false" data-project="p"[^>]*>.*aria-label="Vue".*<div class="list-split"><div data-fn="carte"/s,
    'the bars are at the root, above the panel of the map',
  );
  assert.match(html, /data-all="false"/, 'the map of a project, not the scope « Tous »');
  assert.ok(!html.includes('<table'), 'no table: the list is not drawn');
  setWorld({ tasks: [], epics: [] });
  state.tasksView = 'map';
  const empty = spaceMarkup();
  assert.match(empty, /Aucune tâche\. Sélectionnez du texte/, 'a project without task says so in either view');
  assert.match(
    empty,
    /<div class="tasks-bars"><div class="list-toolbar">.*aria-label="Vue"/s,
    'and keeps the bar of the views, the only place that offers the other ones',
  );
  assert.ok(!empty.includes('<h1>'));
});

test('the × of the inspector of the map closes it, and the card picked next opens it again [SPEC-DP-4]', async () => {
  setWorld({ tasks: [task('a'), task('b', { dependsOn: ['a'] })], epics: [] });
  state.tasksView = 'map';
  const open = await spaceRun([OPEN_VIEW, null]);
  const [inspector] = findAll(open.tree, byComponent('ProjectInspector'));
  assert.equal(inspector.props.pick.selection.id, 'a', 'the first card of the critical path is picked by default');
  state.calls.length = 0;
  inspector.props.onClose();
  // The pick of the map and the pick of the list both go: the list's pick would give the map back its default.
  assert.deepEqual(state.calls, [['mapPick', null]]);
  assert.deepEqual(changes(open.updates), [[1, 'closed']]);
  const closed = await spaceRun([OPEN_VIEW, 'closed']);
  assert.equal(findAll(closed.tree, byComponent('ProjectInspector')).length, 0);
  assert.equal(findAll(closed.tree, byComponent('CarteView'))[0].props.pick, null);
  assert.equal(findAll(closed.tree, (node) => node.props?.className === 'list-split no-inspector').length, 1);
  // A card picked on the map opens it again, whatever the list had closed.
  state.mapPicked = { projectId: 'p', selection: { kind: 'task', id: 'b' } };
  const reopened = await spaceRun([OPEN_VIEW, 'closed']);
  assert.equal(findAll(reopened.tree, byComponent('ProjectInspector'))[0].props.pick.selection.id, 'b');
  state.mapPicked = null;
});

test('on the map the inspector opens the card picked, by default the first of the critical path, with its own project', () => {
  const other = (id, over = {}) => task(id, { projectId: 'q', ...over });
  setWorld({
    tasks: [task('a', { dependsOn: ['x'] }), task('b', { dependsOn: ['a'] }), other('x')],
    epics: [],
  });
  state.projects = [
    { id: 'p', name: 'Atelier', workspaceMode: 'isolated' },
    { id: 'q', name: 'Labo', workspaceMode: 'isolated' },
  ];
  state.tasksView = 'map';
  const byDefault = spaceMarkup();
  assert.match(byDefault, /data-pick="q:task:x"/, 'the path x, a, b starts with a task of another project');
  assert.match(byDefault, /<aside class="space-inspector" aria-label="Tâche">.*Details of x/s);
  state.mapPicked = { projectId: 'p', selection: { kind: 'task', id: 'b' } };
  const picked = spaceMarkup();
  assert.match(picked, /data-pick="p:task:b"/);
  assert.match(picked, /<aside class="space-inspector" aria-label="Tâche">.*Details of b/s);
  state.mapPicked = { projectId: 'p', selection: { kind: 'task', id: 'gone' } };
  assert.match(spaceMarkup(), /data-pick="q:task:x"/, 'a pick that the map does not show gives way to the default');
});

test('on the map the space gives its whole width to the map while no card is shown, and shares it with the inspector once one is', () => {
  // Every task is finished and the map hides them: it has no card to pick, so there is no inspector.
  setWorld({ tasks: [task('a', { status: 'done' })], epics: [] });
  state.tasksView = 'map';
  const idle = spaceMarkup();
  assert.match(idle, /<div class="list-split no-inspector"><div data-fn="carte" data-pick=""/);
  assert.ok(!idle.includes('space-inspector'), 'no inspector, so no column left empty for it');
  setWorld({ tasks: [task('a'), task('b', { dependsOn: ['a'] })], epics: [] });
  state.tasksView = 'map';
  const linked = spaceMarkup();
  assert.match(linked, /<div class="list-split"><div data-fn="carte" data-pick="p:task:a"/);
  assert.match(linked, /<aside class="space-inspector" aria-label="Tâche">/);
  // A card that is not linked is picked too, by default, so a map with cards always has its inspector.
  setWorld({ tasks: [task('a'), task('b')], epics: [] });
  state.tasksView = 'map';
  assert.match(spaceMarkup(), /<div class="list-split"><div data-fn="carte" data-pick="p:task:a"/);
  // The list picks its first line: its inspector is always there.
  state.tasksView = 'list';
  assert.match(spaceMarkup(), /<div class="list-split"><section class="list-panel".*<aside class="space-inspector"/s);
});

test('on the map the inspector of a task is followed by « Dans le graphe », which an epic and the list do not have', async () => {
  setWorld({ tasks: [task('a', { epicId: 'e' }), task('b', { epicId: 'e', dependsOn: ['a'] })], epics: [epic('e')] });
  state.tasksView = 'map';
  const onTask = await spaceRun([OPEN_VIEW, null]);
  const [facts] = findAll(onTask.tree, byComponent('GraphFacts'));
  assert.equal(facts.props.taskId, 'a', 'the first card of the critical path');
  assert.deepEqual(facts.props.graph.criticalPath, ['a', 'b'], 'the graph of the map');
  state.mapPicked = { projectId: 'p', selection: { kind: 'epic', id: 'e' } };
  const onEpic = await spaceRun([OPEN_VIEW, null]);
  assert.equal(findAll(onEpic.tree, byComponent('GraphFacts')).length, 0, 'the facts are those of a task');
  assert.equal(findAll(onEpic.tree, byComponent('ProjectInspector')).length, 1);
  state.mapPicked = null;
  state.tasksView = 'list';
  assert.equal(findAll((await spaceRun([OPEN_VIEW, null])).tree, byComponent('GraphFacts')).length, 0);
});

test('a pick of the list stays picked when the map shows, and a pick on the map of the project is the list’s too', async () => {
  setWorld({ tasks: [task('a'), task('b', { dependsOn: ['a'] }), task('c')], epics: [] });
  state.tasksView = 'map';
  const pickOf = (rendered) => findAll(rendered, byComponent('CarteView'))[0].props.pick;
  const first = await spaceRun([OPEN_VIEW, null]);
  assert.deepEqual(pickOf(first.tree), { projectId: 'p', selection: { kind: 'task', id: 'a' } }, 'the critical path');
  const kept = await spaceRun([OPEN_VIEW, { kind: 'task', id: 'c' }]);
  assert.deepEqual(
    pickOf(kept.tree),
    { projectId: 'p', selection: { kind: 'task', id: 'c' } },
    'what the list had picked',
  );
  state.mapPicked = { projectId: 'p', selection: { kind: 'task', id: 'b' } };
  const mapped = await spaceRun([OPEN_VIEW, { kind: 'task', id: 'c' }]);
  assert.deepEqual(pickOf(mapped.tree).selection, { kind: 'task', id: 'b' }, 'a card picked on the map comes first');
  const [carte] = findAll(mapped.tree, byComponent('CarteView'));
  state.calls.length = 0;
  carte.props.onPick({ projectId: 'p', selection: { kind: 'task', id: 'a' } });
  assert.deepEqual(state.calls, [['mapPick', { projectId: 'p', selection: { kind: 'task', id: 'a' } }]]);
  assert.deepEqual(changes(mapped.updates), [[1, { kind: 'task', id: 'a' }]], 'the list picks it too');
  carte.props.onPick({ projectId: 'q', selection: { kind: 'task', id: 'x' } });
  assert.deepEqual(
    changes(mapped.updates),
    [[1, { kind: 'task', id: 'a' }]],
    'a task of another project is not in the list',
  );
});

test('a task opened from the palette while the map shows brings the list back, where the filters let go of it', async () => {
  setWorld({ tasks: [task('a')], epics: [] });
  state.tasksView = 'map';
  state.focus = { key: 'a', seq: 3 };
  await spaceRun([OPEN_VIEW, null], { effects: true });
  assert.deepEqual(
    state.calls.filter(([name]) => name === 'tasksView' || name === 'consumeFocus'),
    [
      ['consumeFocus', 3],
      ['tasksView', 'list'],
    ],
  );
});

test('a task opened from the palette picks its line, and the filters that hid it let go', async () => {
  const hidden = task('b', { epicId: 'f', status: 'done' });
  setWorld({ tasks: [task('a', { epicId: 'e' }), hidden], epics: [epic('e'), epic('f')] });
  state.focus = { key: 'b', seq: 7 };
  const { updates } = await spaceRun([{ ...OPEN_VIEW, epic: 'e' }], { effects: true });
  assert.deepEqual(
    state.calls.filter(([name]) => name === 'consumeFocus'),
    [['consumeFocus', 7]],
  );
  assert.deepEqual(changes(updates), [
    [0, { ...WITH_DONE, epic: '*' }],
    [1, { kind: 'task', id: 'b' }],
  ]);
  state.calls.length = 0;
  state.focus = { key: 'elsewhere', seq: 8 };
  const other = await spaceRun([OPEN_VIEW], { effects: true });
  assert.deepEqual(state.calls, [], 'a task of another project is left for its own project');
  assert.deepEqual(changes(other.updates), []);
});

test('« Grouper : Statut » lists the tasks under one header per status, each line naming its epic', () => {
  const e = epic('e');
  setWorld({
    tasks: [task('a', { epicId: 'e' }), task('b', { status: 'started' }), task('c', { status: 'done', epicId: 'e' })],
    epics: [e],
  });
  const html = body({ ...WITH_DONE, grouping: 'status' });
  const heads = [
    ...html.matchAll(
      /<tr class="group-head"><td class="dep-gutter" aria-hidden="true"><\/td><th[^>]*>(.*?)<\/th><\/tr>/g,
    ),
  ].map(([, text]) => plainText(text));
  assert.deepEqual(heads, ['À faire · 1', 'En cours · 1', 'Terminées · 1']);
  assert.deepEqual(
    [...html.matchAll(/<tbody class="([a-z-]+)">/g)].map(([, name]) => name),
    ['status-group', 'status-group', 'status-group'],
  );
  assert.equal(html.match(/<span class="pill task-status epic-tag" title="Epic : Epic e">Epic e<\/span>/g).length, 2);
  assert.equal(html.match(/epic-tag/g).length, 2, 'the task without epic names none');
  assert.ok(!html.includes('task-index'), 'no rank outside an epic');
  assert.ok(!html.includes('epic-line'), 'no epic header');
  const open = body({ ...OPEN_VIEW, grouping: 'status' });
  assert.ok(!open.includes('Terminées'), 'a status with no listed task has no header');
});

test('« Grouper : Aucun » lists the tasks in one flat body by due date; « Grouper : Epic » names no epic on a line', () => {
  const e = epic('e');
  setWorld({
    tasks: [task('a', { epicId: 'e' }), task('b', { dueDate: '2031-01-01' }), task('c', { dueDate: '2030-01-01' })],
    epics: [e],
  });
  const flat = body({ ...OPEN_VIEW, grouping: 'none' });
  assert.deepEqual(
    [...flat.matchAll(/<tbody class="([a-z-]+)">/g)].map(([, name]) => name),
    ['flat-group'],
  );
  assert.deepEqual(
    [...flat.matchAll(/<tr class="task-line todo[^"]*" data-id="([a-z]+)"/g)].map(([, id]) => id),
    ['c', 'b', 'a'],
  );
  assert.ok(!flat.includes('group-head'));
  assert.equal(flat.match(/epic-tag/g).length, 1);
  assert.ok(!body(OPEN_VIEW).includes('epic-tag'), 'under its epic a task does not repeat it');
});

test('the « Exécution » column follows the run of the epic under every grouping', () => {
  const e = epic('e');
  const a = task('a', { epicId: 'e', status: 'started', sessionId: 'w' });
  const b = task('b', { epicId: 'e', dependsOn: ['a'] });
  setWorld({ tasks: [a, b, task('c')], epics: [e], sessions: [session('w', 'running')] });
  const run = { id: 'r', status: 'running', order: ['a', 'b'], currentTaskId: 'a', workspace: null };
  const runs = new Map([['e', run]]);
  assert.deepEqual(executions(body(OPEN_VIEW, runs)), ['étape 1 · en cours', 'étape 2', 'nouvelle session']);
  assert.deepEqual(executions(body({ ...OPEN_VIEW, grouping: 'none' }, runs)), [
    'étape 1 · en cours',
    'étape 2',
    'nouvelle session',
  ]);
  assert.deepEqual(executions(body({ ...OPEN_VIEW, grouping: 'status' }, runs)), [
    'étape 2',
    'nouvelle session',
    'étape 1 · en cours',
  ]);
  assert.deepEqual(executions(body({ ...OPEN_VIEW, grouping: 'none' })), [
    'session lancée',
    'nouvelle session',
    'nouvelle session',
  ]);
});

test('the epic filter keeps one epic or the tasks of none, under the three groupings', () => {
  const e = epic('e');
  setWorld({ tasks: [task('a', { epicId: 'e' }), task('b')], epics: [e] });
  const ids = (html) => [...html.matchAll(/<tr class="task-line[^"]*" data-id="([a-z]+)"/g)].map(([, id]) => id);
  for (const grouping of ['epic', 'status', 'none']) {
    assert.deepEqual(ids(body({ ...OPEN_VIEW, grouping, epic: 'e' })), ['a'], grouping);
    assert.deepEqual(ids(body({ ...OPEN_VIEW, grouping, epic: '-' })), ['b'], grouping);
    assert.deepEqual(ids(body({ ...OPEN_VIEW, grouping })).sort(), ['a', 'b'], grouping);
  }
});
