import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createTree, fakeReact, findAll, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-15] The status of a subtask: a button, and the five statuses as a group of buttons under the title once it is
// clicked, no drop-down list. The component runs as a plain function (`states` feeds its one useState); the group of
// buttons stays unexpanded, so that its props can be read and its handler called. Both sit in a wrapper that takes no
// box in the layout of the row and that hears the keys of both, so that Escape works from the button as from the group.

const stubs = {
  'api.ts': { api: async () => {}, apiParsed: async () => {}, apiPath: (strings) => strings.join('') },
  'DelayedActionButton.tsx': { DelayedActionButton: function DelayedActionButton() {} },
  'polling.tsx': { usePolling: () => async () => {} },
};

async function status(open, props) {
  const fake = fakeReact([open]);
  const { TaskStatus } = await createTree(stubs, fake.react).load('SessionTasks.tsx');
  const tree = TaskStatus({
    title: 'Mesurer la levée',
    status: 'in_progress',
    disabled: false,
    onChange() {},
    ...props,
  });
  return { tree, updates: fake.updates };
}

const button = (tree) => findAll(tree, (node) => node.type === 'button')[0];
const group = (tree) => findAll(tree, (node) => typeof node.type === 'function' && node.type.name === 'ChoiceGroup')[0];
const field = (tree) => findAll(tree, (node) => node.props.className === 'session-task-status-field')[0];

// The wrapper's ref points at a fake DOM node whose button records the focus it is given.
function withFocusTarget(tree) {
  const focused = [];
  tree.props.ref.current = {
    querySelector: (selector) => ({ focus: () => focused.push(selector) }),
  };
  return focused;
}

test('closed, the status is one button that names it, and no group of buttons is shown', async () => {
  const { tree } = await status(false);
  const opener = button(tree);
  assert.equal(textOf(opener), 'En cours');
  assert.equal(opener.props['aria-label'], 'Statut : Mesurer la levée (En cours)');
  assert.equal(opener.props['aria-expanded'], false);
  assert.equal(opener.props.className, 'session-task-status');
  assert.equal(tree.type, 'div');
  assert.equal(tree.props.className, 'session-task-status-wrap');
  assert.equal(group(tree), undefined);
  assert.deepEqual(
    findAll(tree, (node) => node.type === 'select'),
    [],
  );
});

test('a click opens the group, and a second click closes it', async () => {
  const closed = await status(false);
  button(closed.tree).props.onClick();
  assert.deepEqual(closed.updates, [{ index: 0, value: true }]);
  const open = await status(true);
  assert.equal(button(open.tree).props['aria-expanded'], true);
  button(open.tree).props.onClick();
  assert.deepEqual(open.updates, [{ index: 0, value: false }]);
});

test('open, the five statuses are offered in the order of the list, the current one checked', async () => {
  const { tree } = await status(true);
  const { props } = group(tree);
  assert.equal(props.label, 'Statut : Mesurer la levée');
  assert.equal(props.compact, undefined, 'the buttons wrap in the narrow inspector instead of scrolling');
  assert.equal(props.value, 'in_progress');
  assert.deepEqual(props.options, [
    { value: 'todo', label: 'À faire' },
    { value: 'in_progress', label: 'En cours' },
    { value: 'blocked', label: 'Bloquée' },
    { value: 'done', label: 'Terminée' },
    { value: 'cancelled', label: 'Annulée' },
  ]);
});

test('picking another status saves it, closes the group and gives the focus back to the button', async () => {
  const picked = [];
  const { tree, updates } = await status(true, { onChange: (next) => picked.push(next) });
  const focused = withFocusTarget(tree);
  group(tree).props.onChange('done');
  assert.deepEqual(picked, ['done']);
  assert.deepEqual(updates, [{ index: 0, value: false }]);
  assert.deepEqual(focused, ['.session-task-status']);
});

test('picking the status the subtask already has saves nothing and closes the group', async () => {
  const picked = [];
  const { tree, updates } = await status(true, { onChange: (next) => picked.push(next) });
  const focused = withFocusTarget(tree);
  group(tree).props.onChange('in_progress');
  assert.deepEqual(picked, []);
  assert.deepEqual(updates, [{ index: 0, value: false }]);
  assert.deepEqual(focused, ['.session-task-status']);
});

test('Escape closes the open group without saving, from the button or from the group, and returns the focus', async () => {
  const { tree, updates } = await status(true);
  const focused = withFocusTarget(tree);
  const stopped = [];
  const press = (key) => tree.props.onKeyDown({ key, stopPropagation: () => stopped.push(key) });
  press('ArrowDown');
  assert.deepEqual(updates, []);
  assert.deepEqual(focused, []);
  press('Escape');
  assert.deepEqual(updates, [{ index: 0, value: false }]);
  assert.deepEqual(stopped, ['Escape']);
  assert.deepEqual(focused, ['.session-task-status']);
  // The handler is on the wrapper, which holds the button as well as the group: the focus sits on the button after a click.
  assert.equal(field(tree).props.onKeyDown, undefined);
});

test('closed, Escape is left to the page', async () => {
  const { tree, updates } = await status(false);
  const stopped = [];
  tree.props.onKeyDown({ key: 'Escape', stopPropagation: () => stopped.push('Escape') });
  assert.deepEqual(updates, []);
  assert.deepEqual(stopped, []);
});

test('a save in progress freezes the button and the group', async () => {
  const { tree } = await status(true, { disabled: true });
  assert.equal(button(tree).props.disabled, true);
  assert.equal(group(tree).props.disabled, true);
});

test('the panel puts it in each row and saves a new status of that subtask', async () => {
  const source = await readFile(new URL('../web/src/SessionTasks.tsx', import.meta.url), 'utf8');
  assert.match(
    source,
    /<TaskStatus\s+title=\{task\.title\}\s+status=\{task\.status\}\s+disabled=\{busy\}\s+onChange=\{\(status\) => void mutate\(\(\) => save\(task\.id, \{ status \}\)\)\}/,
  );
  assert.doesNotMatch(source, /<select|<datalist/);
});
