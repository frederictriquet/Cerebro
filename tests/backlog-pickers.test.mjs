import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as jsx from 'react/jsx-runtime';
import * as format from '../web/src/format.ts';
import * as pickerModel from '../web/src/picker.ts';
import * as pickers from '../web/src/backlog/pickers.ts';
import * as tasksModel from '../web/src/backlog/tasks.ts';
import { compile, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-15] The search fields that replace the drop-down lists of the backlog and of the claim buttons.
globalThis.window = { location: { hash: '' } };

const SearchPickerStub = ({ items, label, autoFocus, onPick }) =>
  h('div', { 'data-picker': label, 'data-count': items.length, 'data-focus': String(autoFocus), onPick });

async function load(file, modules, states = []) {
  const fake = fakeReact(states);
  const exports = await (
    await compile(file)
  )({
    react: fake.react,
    'react/jsx-runtime': jsx,
    './picker-field.css': {},
    ...modules,
  });
  return { ...exports, updates: fake.updates };
}

const pickerFieldModules = { './format.ts': format, './SearchPicker.tsx': { SearchPicker: SearchPickerStub } };
const buttons = (tree) => findAll(tree, (node) => node.type === 'button');
const button = (tree, text) => buttons(tree).find((node) => textOf(node) === text);

const epics = [
  { id: 'e1', title: 'Fournée du matin' },
  { id: 'e2', title: 'Une fournée dont le titre dépasse largement la limite fixée par le champ de recherche' },
];

test('epic rows: « Sans epic » first, titles cut, the epic of a pick in the form the backlog stores', () => {
  const items = pickers.epicPickerItems(epics, 20);
  assert.deepEqual(
    items.map((item) => [item.id, item.label]),
    [
      [pickers.NO_EPIC, 'Sans epic'],
      ['e1', 'Fournée du matin'],
      ['e2', epics[1].title.slice(0, 20)],
    ],
  );
  assert.equal(pickers.epicIdOfPick(items[0]), '');
  assert.equal(pickers.epicIdOfPick(items[1]), 'e1');
  assert.equal(pickers.epicValueLabel(epics, 'e1', 80), 'Fournée du matin');
  assert.equal(pickers.epicValueLabel(epics, 'e2', 10), 'Une fourné');
  assert.equal(pickers.epicValueLabel(epics, '', 80), 'Sans epic');
  assert.equal(
    pickers.epicValueLabel(epics, 'gone', 80),
    'Sans epic',
    'an epic that no longer exists reads « Sans epic »',
  );
});

test('dependency rows give the code of the task and the project of one that belongs to another [SPEC-DP-2]', () => {
  const tasks = [
    { id: 'c2d8f3e1', projectId: 'p', text: 'Pétrir', status: 'todo' },
    { id: 'ab12cd34', projectId: 'q', text: 'Régler le four', status: 'todo' },
    { id: 'ff00aa11', projectId: 'q', text: 'Cuire', status: 'done' },
  ];
  const home = { projectId: 'p', projectName: (id) => ({ q: 'Cadran' })[id] };
  const items = pickers.taskPickerItems(tasks, 80, home);
  assert.deepEqual(items, [
    { id: 'c2d8f3e1', label: 'Pétrir', detail: 'c2d8' },
    { id: 'ab12cd34', label: 'Régler le four', detail: 'ab12 · ↗ Cadran' },
    { id: 'ff00aa11', label: 'Cuire', detail: 'ff00 · ↗ Cadran · terminée' },
  ]);
  const found = (query) => pickerModel.filterPickerItems(items, query).map((item) => item.id);
  assert.deepEqual(found('cadran'), ['ab12cd34', 'ff00aa11'], 'by the name of the project');
  assert.deepEqual(found('c2d8'), ['c2d8f3e1'], 'by its code');
  assert.deepEqual(found('cadran four'), ['ab12cd34']);
});

test('task, session and command rows: a finished task says so, a session gives its status', () => {
  const tasks = [
    { id: 't1', text: 'Pétrir la pâte\nsuite', status: 'todo' },
    { id: 't2', text: 'Cuire', status: 'done' },
  ];
  assert.deepEqual(pickers.taskPickerItems(tasks, 8), [
    { id: 't1', label: 'Pétrir l' },
    { id: 't2', label: 'Cuire', detail: 'terminée' },
  ]);
  const sessions = [
    { id: 's1', title: 'Levain', status: 'running' },
    { id: 's2', title: '', status: 'waiting' },
  ];
  const rows = pickers.sessionPickerItems(sessions);
  assert.deepEqual(
    rows.map((row) => [row.id, row.label, row.detail]),
    [
      ['s1', format.sessionTitle('Levain'), format.STATUS_LABEL.running],
      ['s2', format.sessionTitle(''), format.STATUS_LABEL.waiting],
    ],
  );
  assert.deepEqual(pickers.commandPickerItems([{ id: 'c1', name: 'Pétrin', executable: 'x' }]), [
    { id: 'c1', label: 'Pétrin' },
  ]);
});

test('PickerField: the button names the choice, a click opens the matches, a pick closes them and reports it', async () => {
  const items = [{ id: 'a', label: 'Alpha' }];
  const picked = [];
  const props = { label: 'Epic', value: 'Sans epic', items, onPick: (item) => picked.push(item.id) };
  const closed = await load('PickerField.tsx', pickerFieldModules, [false]);
  const tree = closed.PickerField(props);
  assert.equal(textOf(button(tree, 'Epic : Sans epic')), 'Epic : Sans epic');
  assert.equal(button(tree, 'Epic : Sans epic').props['aria-expanded'], false);
  assert.equal(findAll(tree, (node) => node.type === SearchPickerStub).length, 0);
  button(tree, 'Epic : Sans epic').props.onClick();
  assert.deepEqual(closed.updates, [{ index: 0, value: true }], 'a click on the button opens the field');

  const open = await load('PickerField.tsx', pickerFieldModules, [true]);
  const openTree = open.PickerField(props);
  assert.equal(button(openTree, 'Epic : Sans epic').props['aria-expanded'], true);
  const [picker] = findAll(openTree, (node) => node.type === SearchPickerStub);
  assert.equal(picker.props.label, 'Epic');
  assert.equal(picker.props.autoFocus, true);
  assert.equal(picker.props.items, items);
  picker.props.onPick(items[0]);
  assert.deepEqual(open.updates, [{ index: 0, value: false }]);
  assert.deepEqual(picked, ['a']);
});

test('PickerField: without a value the button only carries its label; disabled and title are passed on', async () => {
  const { PickerField } = await load('PickerField.tsx', pickerFieldModules, [false]);
  const tree = PickerField({
    label: 'Ajouter une dépendance…',
    items: [],
    onPick() {},
    disabled: true,
    title: 'Aucune tâche',
  });
  const [only] = buttons(tree);
  assert.equal(textOf(only), 'Ajouter une dépendance…');
  assert.equal(only.props.disabled, true);
  assert.equal(only.props.title, 'Aucune tâche');
});

test('PickerField: Escape closes the open matches and stays inside the field; closed, it passes through', async () => {
  const open = await load('PickerField.tsx', pickerFieldModules, [true]);
  const tree = open.PickerField({ label: 'Epic', items: [], onPick() {} });
  let stopped = 0;
  let prevented = 0;
  const press = (key) => ({ key, stopPropagation: () => stopped++, preventDefault: () => prevented++ });
  tree.props.onKeyDown(press('Escape'));
  assert.deepEqual(open.updates, [{ index: 0, value: false }]);
  assert.equal(stopped, 1);
  // A modal window around the field would take its native close request from this key if the default were left.
  assert.equal(prevented, 1, 'the key does not close the dialog that holds the field');
  tree.props.onKeyDown(press('a'));
  assert.equal(open.updates.length, 1, 'another key changes nothing');

  const closed = await load('PickerField.tsx', pickerFieldModules, [false]);
  const closedTree = closed.PickerField({ label: 'Epic', items: [], onPick() {} });
  closedTree.props.onKeyDown(press('Escape'));
  assert.equal(closed.updates.length, 0);
  assert.equal(stopped, 1, 'Escape on a closed field is left to the page');
  assert.equal(prevented, 1, 'and so is its default action');
});

const confirmProps = (overrides = {}) => ({
  opener: 'Rattacher à une session…',
  label: 'Session en cours',
  items: [{ id: 's1', label: 'Levain', detail: 'en cours' }],
  confirmLabel: 'Rattacher',
  failure: 'Rattachement impossible',
  onConfirm: async () => {},
  onError() {},
  ...overrides,
});

test('PickAndConfirm: an opener given an icon shows the icon and keeps its words as tooltip and accessible name', async () => {
  const closed = await load('PickerField.tsx', pickerFieldModules, [false, null, false]);
  const icon = closed.PickAndConfirm(confirmProps({ openerIcon: 'ICON' }));
  assert.equal(icon.type, 'button');
  assert.equal(icon.props['aria-label'], 'Rattacher à une session…');
  assert.equal(icon.props.title, 'Rattacher à une session…');
  assert.equal(icon.props.className, 'btn icon-gesture');
  assert.equal(textOf(icon), 'ICON');
  const words = closed.PickAndConfirm(confirmProps());
  assert.equal(words.props.className, 'btn');
  assert.equal(words.props['aria-label'], undefined);
  assert.equal(words.props.title, undefined);
});

test('PickAndConfirm: nothing without choices, the opener closed, the search field open, the pick beside its button', async () => {
  const none = await load('PickerField.tsx', pickerFieldModules, [false, null, false]);
  assert.equal(none.PickAndConfirm(confirmProps({ items: [] })), null);

  const closed = await load('PickerField.tsx', pickerFieldModules, [false, null, false]);
  const closedTree = closed.PickAndConfirm(confirmProps());
  assert.equal(closedTree.type, 'button');
  assert.equal(textOf(closedTree), 'Rattacher à une session…');
  closedTree.props.onClick();
  assert.deepEqual(closed.updates, [{ index: 0, value: true }]);

  const searching = await load('PickerField.tsx', pickerFieldModules, [true, null, false]);
  const searchingTree = searching.PickAndConfirm(confirmProps());
  assert.equal(findAll(searchingTree, (node) => node.type === SearchPickerStub).length, 1);
  assert.deepEqual(
    buttons(searchingTree).map(textOf),
    ['Annuler'],
    'before a pick there is nothing to confirm: only the way out',
  );
  findAll(searchingTree, (node) => node.type === SearchPickerStub)[0].props.onPick({ id: 's1' });
  assert.deepEqual(searching.updates, [{ index: 1, value: { id: 's1' } }]);

  const chosen = { id: 's1', label: 'Levain', detail: 'en cours' };
  const picked = await load('PickerField.tsx', pickerFieldModules, [true, chosen, false]);
  const pickedTree = picked.PickAndConfirm(confirmProps());
  assert.equal(findAll(pickedTree, (node) => node.type === SearchPickerStub).length, 0);
  assert.match(textOf(pickedTree), /Levain.*en cours/);
  assert.deepEqual(buttons(pickedTree).map(textOf), ['Rattacher', 'Changer', 'Annuler']);
  button(pickedTree, 'Changer').props.onClick();
  assert.deepEqual(picked.updates, [{ index: 1, value: null }], '« Changer » goes back to the search field');
});

test('PickAndConfirm: the action runs once the error is cleared, then the field closes', async () => {
  const chosen = { id: 's1', label: 'Levain' };
  const calls = [];
  const { PickAndConfirm, updates } = await load('PickerField.tsx', pickerFieldModules, [true, chosen, false]);
  const tree = PickAndConfirm(
    confirmProps({
      onConfirm: async (item) => {
        calls.push(['confirm', item.id]);
      },
      onError: (message) => calls.push(['error', message]),
    }),
  );
  button(tree, 'Rattacher').props.onClick();
  await settle();
  assert.deepEqual(calls, [
    ['error', null],
    ['confirm', 's1'],
  ]);
  assert.deepEqual(updates, [
    { index: 2, value: true },
    { index: 0, value: false },
    { index: 1, value: null },
    { index: 2, value: false },
  ]);
});

test('PickAndConfirm: a failure is reported with its message or the fallback and the field stays open', async () => {
  const chosen = { id: 's1', label: 'Levain' };
  for (const [cause, expected] of [
    [new Error('Session introuvable'), 'Session introuvable'],
    ['texte brut', 'Rattachement impossible'],
  ]) {
    const errors = [];
    const { PickAndConfirm, updates } = await load('PickerField.tsx', pickerFieldModules, [true, chosen, false]);
    const tree = PickAndConfirm(
      confirmProps({
        onConfirm: async () => {
          throw cause;
        },
        onError: (message) => errors.push(message),
      }),
    );
    button(tree, 'Rattacher').props.onClick();
    await settle();
    assert.deepEqual(errors, [null, expected]);
    assert.deepEqual(
      updates,
      [
        { index: 2, value: true },
        { index: 2, value: false },
      ],
      'neither the choice nor the field is reset',
    );
  }
});

test('PickAndConfirm: a click while busy or before a pick does nothing; Annuler and Escape close', async () => {
  const chosen = { id: 's1', label: 'Levain' };
  let confirmed = 0;
  const props = confirmProps({
    onConfirm: async () => {
      confirmed++;
    },
  });
  const busy = await load('PickerField.tsx', pickerFieldModules, [true, chosen, true]);
  const busyTree = busy.PickAndConfirm(props);
  assert.equal(button(busyTree, 'Rattacher').props.disabled, true);
  assert.equal(button(busyTree, 'Changer').props.disabled, true);
  button(busyTree, 'Rattacher').props.onClick();
  await settle();
  assert.equal(confirmed, 0);
  assert.equal(busy.updates.length, 0);

  const searching = await load('PickerField.tsx', pickerFieldModules, [true, null, false]);
  const searchingTree = searching.PickAndConfirm(props);
  button(searchingTree, 'Annuler').props.onClick();
  assert.deepEqual(searching.updates, [
    { index: 0, value: false },
    { index: 1, value: null },
  ]);
  searchingTree.props.onKeyDown({ key: 'Escape', stopPropagation() {}, preventDefault() {} });
  assert.equal(searching.updates.length, 4, 'Escape closes like « Annuler »');
});

test('EpicChoice: nothing without epics; the field names the epic and « Sans epic » reads as an empty id', async () => {
  const modules = {
    '../PickerField.tsx': { PickerField: () => null },
    './pickers.ts': pickers,
  };
  const { EpicChoice } = await load('backlog/EpicChoice.tsx', modules);
  assert.equal(EpicChoice({ epics: [], value: '', onChange() {} }), null);
  const changes = [];
  const tree = EpicChoice({ epics, value: 'e1', maxTitle: 10, onChange: (id) => changes.push(id) });
  assert.equal(tree.props.label, 'Epic');
  assert.equal(tree.props.value, 'Fournée du');
  assert.deepEqual(
    tree.props.items.map((item) => item.label),
    ['Sans epic', 'Fournée du', 'Une fourné'],
  );
  tree.props.onPick(tree.props.items[0]);
  tree.props.onPick(tree.props.items[2]);
  assert.deepEqual(changes, ['', 'e2']);
});

test('« Déléguer » offers the other projects and hands the item to the one picked', async () => {
  const delegated = [];
  const modules = {
    '../api.ts': { delegateItem: async (...args) => delegated.push(args) },
    '../format.ts': format,
    '../picker.ts': pickerModel,
    '../PickerField.tsx': { PickAndConfirm: () => null },
    '../route.ts': { href: (path) => path },
    '../store.tsx': {
      useStore: () => ({
        projects: [
          { id: 'p1', name: 'Fournil', path: '/fournil', color: null, paused: false },
          { id: 'p2', name: 'Potager', path: '/potager', color: null, paused: false },
          { id: 'p3', name: 'Cave', path: '/cave', color: null, paused: true },
        ],
        tasks: [],
        epics: [],
      }),
    },
  };
  const { DelegateButton } = await load('backlog/Delegation.tsx', modules);
  const errors = [];
  const captured = DelegateButton({
    kind: 'epics',
    id: 'e9',
    projectId: 'p1',
    onError: (message) => errors.push(message),
  }).props;
  assert.equal(captured.opener, 'Traiter dans un autre projet…');
  assert.equal(captured.confirmLabel, 'Déléguer');
  assert.equal(captured.failure, 'Délégation impossible');
  assert.deepEqual(
    captured.items.map((item) => item.label),
    ['Potager', 'Cave (en pause)'],
    'the project of the item is not offered, a paused one says so',
  );
  await captured.onConfirm({ id: 'p2' });
  assert.deepEqual(delegated, [['epics', 'e9', 'p2']]);
  captured.onError('x');
  assert.deepEqual(errors, ['x']);
});

const claimStore = (extra = {}) => {
  const project = 'p1';
  const session = (id, title, patch = {}) => ({
    id,
    projectId: project,
    title,
    status: 'running',
    createdAt: Number(id.slice(1)),
    ...patch,
  });
  return {
    sessions: [
      session('s1', 'Plus ancienne'),
      session('s3', 'Plus récente'),
      session('s2', 'Terminée', { status: 'exited' }),
      session('s4', 'Autre projet', { projectId: 'p2' }),
    ],
    tasks: [
      { id: 't1', projectId: project, text: 'Pétrir', status: 'todo', execution: null, originTaskId: null },
      { id: 't2', projectId: project, text: 'Cuire', status: 'done', execution: null, originTaskId: null },
      { id: 't3', projectId: 'p2', text: 'Autre', status: 'todo', execution: null, originTaskId: null },
    ],
    ...extra,
  };
};

// The two buttons return the local ClaimPicker; one more call gives the props it hands to PickAndConfirm.
async function claimControls(store, claim) {
  let captured = null;
  const modules = {
    './api.ts': { claimTasksForSession: claim },
    './backlog/pickers.ts': pickers,
    './backlog/tasks.ts': tasksModel,
    './format.ts': format,
    './PickerField.tsx': { PickAndConfirm: () => null },
    './route.ts': { href: (path) => path },
    './store.tsx': { useStore: () => store },
  };
  const exports = await load('ClaimControls.tsx', modules);
  const open = (element) => {
    captured = element === null ? null : element.type(element.props).props;
    return element;
  };
  return {
    ClaimToSessionButton: (props) => open(exports.ClaimToSessionButton(props)),
    ClaimTaskButton: (props) => open(exports.ClaimTaskButton(props)),
    captured: () => captured,
  };
}

test('« Rattacher à une session… » lists the running sessions of the task project, newest first', async () => {
  const claims = [];
  const store = claimStore();
  const { ClaimToSessionButton, captured } = await claimControls(store, async (...args) => {
    claims.push(args);
    return true;
  });
  const errors = [];
  assert.equal(
    ClaimToSessionButton({ task: store.tasks[1], onError() {} }),
    null,
    'a finished task is not offered to a session',
  );
  assert.equal(captured(), null);
  ClaimToSessionButton({ task: store.tasks[0], onError: (message) => errors.push(message) });
  assert.equal(captured().opener, 'Rattacher à une session…');
  assert.equal(captured().label, 'Session en cours');
  assert.equal(captured().confirmLabel, 'Rattacher');
  assert.deepEqual(
    captured().items.map((item) => item.id),
    ['s3', 's1'],
  );
  await captured().onConfirm({ id: 's3' });
  assert.deepEqual(claims, [['s3', ['t1']]]);
  assert.deepEqual(errors, []);
});

test('« Rattacher » says so when the message could not be typed in the session', async () => {
  const store = claimStore();
  const { ClaimToSessionButton, captured } = await claimControls(store, async () => false);
  const errors = [];
  ClaimToSessionButton({ task: store.tasks[0], onError: (message) => errors.push(message) });
  await captured().onConfirm({ id: 's1' });
  assert.deepEqual(errors, [
    'Tâche rattachée, mais le message n’a pas pu être tapé dans la session : prévenez l’agent vous-même.',
  ]);
});

test('« Rattacher une tâche… » of a session lists the open tasks of its project and none for a finished session', async () => {
  const claims = [];
  const store = claimStore();
  const { ClaimTaskButton, captured } = await claimControls(store, async (...args) => {
    claims.push(args);
    return true;
  });
  assert.equal(ClaimTaskButton({ session: store.sessions[2], onError() {} }), null, 'session s2 has ended');
  ClaimTaskButton({ session: store.sessions[0], onError() {} });
  assert.equal(captured().opener, 'Rattacher une tâche…');
  assert.equal(captured().label, 'Tâche du backlog');
  assert.deepEqual(
    captured().items.map((item) => item.id),
    ['t1'],
    'a finished task and the tasks of another project are left out',
  );
  await captured().onConfirm({ id: 't1' });
  assert.deepEqual(claims, [['s1', ['t1']]]);
});
