import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-15] The status of a subtask: an icon button, and the five statuses as a group of buttons under the title once it is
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

test('closed, the status is one icon button that names it, and no group of buttons is shown', async () => {
  const { tree } = await status(false);
  const opener = button(tree);
  assert.equal(textOf(opener), '', 'the mark is a drawing, the label is its tooltip and its accessible name');
  assert.equal(opener.props['aria-label'], 'Statut : Mesurer la levée (En cours)');
  assert.equal(opener.props.title, 'En cours · changer le statut');
  assert.equal(opener.props.children.props.status, 'in_progress');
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

// The render of one TaskStatus that keeps its refs between renders and hands out its effects, so that the focus that a
// save gives back can be followed over three renders: the choice, the save under way, the save over.
async function renders() {
  const refs = [];
  const shared = { effects: [] };
  return async function render(open, props) {
    const fake = fakeReact([open]);
    let next = 0;
    const react = {
      ...fake.react,
      useRef: (initial) => (refs[next++] ??= { current: initial }),
      useEffect: (callback, deps) => shared.effects.push({ callback, deps }),
    };
    shared.effects.length = 0;
    const { TaskStatus } = await createTree(stubs, react).load('SessionTasks.tsx');
    const tree = TaskStatus({
      title: 'Mesurer la levée',
      status: 'in_progress',
      disabled: false,
      onChange() {},
      ...props,
    });
    return { tree, effects: shared.effects.slice() };
  };
}

test('a new status gives the focus back to the button once its save is over, which had frozen the button', async () => {
  const focused = [];
  const body = {};
  globalThis.document = { activeElement: body, body };
  try {
    const render = await renders();
    const picked = [];
    const first = await render(true, { onChange: (next) => picked.push(next) });
    const target = { focus: () => focused.push('button') };
    first.tree.props.ref.current = { querySelector: () => target };
    group(first.tree).props.onChange('done');
    assert.deepEqual(picked, ['done']);
    assert.deepEqual(focused, ['button'], 'closing the group gives it at once');
    focused.length = 0;

    // The save runs: the button is frozen, and the browser took its focus. Nothing to give back yet.
    const saving = await render(false, { disabled: true });
    assert.deepEqual(saving.effects[0].deps, [true]);
    for (const effect of saving.effects) effect.callback();
    assert.deepEqual(focused, []);

    // The save is over: the focus comes back to the button of the row.
    const over = await render(false, { disabled: false });
    assert.deepEqual(over.effects[0].deps, [false]);
    for (const effect of over.effects) effect.callback();
    assert.deepEqual(focused, ['button']);
    // And only once: the next time the panel is busy and idle again, the focus is left where it is.
    focused.length = 0;
    for (const effect of (await render(false, { disabled: false })).effects) effect.callback();
    assert.deepEqual(focused, []);
  } finally {
    delete globalThis.document;
  }
});

test('the status the subtask already has asks for nothing, and a focus moved on purpose is not taken back', async () => {
  const focused = [];
  const body = {};
  globalThis.document = { activeElement: body, body };
  try {
    const render = await renders();
    const same = await render(true);
    const target = { focus: () => focused.push('button') };
    same.tree.props.ref.current = { querySelector: () => target };
    group(same.tree).props.onChange('in_progress');
    focused.length = 0;
    for (const effect of (await render(false, { disabled: false })).effects) effect.callback();
    assert.deepEqual(focused, [], 'no new status, no save: nothing to give back');

    // A new status, but the focus went to another control while the save ran: it stays there.
    const picked = await render(true);
    picked.tree.props.ref.current = { querySelector: () => target };
    group(picked.tree).props.onChange('done');
    focused.length = 0;
    globalThis.document.activeElement = { name: 'the field of another control' };
    for (const effect of (await render(false, { disabled: false })).effects) effect.callback();
    assert.deepEqual(focused, []);
  } finally {
    delete globalThis.document;
  }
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
    /<TaskStatus\s+title=\{task\.title\}\s+status=\{task\.status\}\s+disabled=\{busy\}\s+onChange=\{\(status\) => \{[\s\S]*?void mutate\(\(\) => save\(task\.id, \{ status \}\)\);/,
  );
  assert.doesNotMatch(source, /<select|<datalist/);
});

test('each status has a mark of its own, hidden from screen readers, and says its label in the tooltip [SPEC-UI-15]', async () => {
  const { TaskStatus } = await createTree(stubs).load('SessionTasks.tsx');
  const marks = new Map();
  for (const [value, label] of [
    ['todo', 'À faire'],
    ['in_progress', 'En cours'],
    ['blocked', 'Bloquée'],
    ['done', 'Terminée'],
    ['cancelled', 'Annulée'],
  ]) {
    const html = renderToStaticMarkup(
      h(TaskStatus, { title: 'Mesurer', status: value, disabled: false, onChange() {} }),
    );
    assert.match(html, new RegExp(`aria-label="Statut : Mesurer \\(${label}\\)"`));
    assert.match(html, new RegExp(`title="${label} · changer le statut"`));
    assert.doesNotMatch(html, new RegExp(`>${label}<`), 'no label printed in the row');
    assert.match(html, /<svg [^>]*aria-hidden="true"/);
    marks.set(value, html.slice(html.indexOf('<svg')));
  }
  assert.equal(new Set(marks.values()).size, 5, 'five statuses, five drawings');
  assert.match(marks.get('done'), /<path d="m5 12.5 4.5 4.5L19 7">/, 'a check');
  assert.match(marks.get('in_progress'), /M12 7.5V12l3 2/, 'a clock');
  assert.match(marks.get('todo'), /<circle [^>]*r="8.5"><\/circle><\/svg>/, 'an empty circle');
  assert.doesNotMatch(marks.get('todo'), /<path/);
});

const ROWS = [
  { id: 'a', sessionId: 's', title: 'Formulaire', status: 'done', note: 'Champs vérifiés', createdAt: 1, updatedAt: 1 },
  { id: 'b', sessionId: 's', title: 'Confirmation', status: 'in_progress', note: '', createdAt: 2, updatedAt: 2 },
  { id: 'c', sessionId: 's', title: 'Erreurs', status: 'blocked', note: '', createdAt: 3, updatedAt: 3 },
  { id: 'd', sessionId: 's', title: 'Mesures', status: 'todo', note: '', createdAt: 4, updatedAt: 4 },
];

async function panelMarkup(tasks, sessionStatus = 'running') {
  const { SessionTasksPanel } = await createTree({
    ...stubs,
    'storage.ts': { readJson: () => null, writeJson() {} },
  }).load('SessionTasks.tsx');
  return renderToStaticMarkup(
    h(SessionTasksPanel, {
      tasks,
      loaded: true,
      error: null,
      refresh: async () => {},
      save: async () => {},
      remove: async () => {},
      reorder: async () => {},
      prompt: async () => {},
      sessionStatus,
    }),
  );
}

const rowsOf = (html) => [...html.matchAll(/<li [^>]*data-task-id="(\w)"[^>]*>([\s\S]*?)<\/li>/g)];

test('a row is the mark of its status, the title, a pill for what is under way, and the description under the title [SPEC-UI-15]', async () => {
  const rows = rowsOf(await panelMarkup(ROWS));
  assert.deepEqual(
    rows.map((row) => row[1]),
    ['a', 'b', 'c', 'd'],
  );
  const [done, running, blocked, todo] = rows.map((row) => row[2]);
  for (const row of [done, running, blocked, todo]) {
    assert.match(
      row,
      /^<div class="session-task-heading"><div class="session-task-status-wrap"><button [^>]*class="session-task-status"/,
    );
    assert.doesNotMatch(row, /session-task-chevron|class="btn session-task-status"/, 'no big button with a label');
  }
  assert.match(done, /<span class="session-task-title">Formulaire<\/span><span class="session-task-tools">/);
  assert.doesNotMatch(done, /session-task-pill/, 'a finished subtask has no pill');
  assert.match(running, /<span class="session-task-pill">en cours<\/span>/);
  assert.match(blocked, /<span class="session-task-pill">bloquée<\/span>/);
  assert.doesNotMatch(todo, /session-task-pill/);
  // The description is a line under the heading, there without a click; a row without note has none.
  assert.match(
    done,
    /<\/div><button type="button" class="session-task-note" aria-expanded="false"[^>]*>Champs vérifiés<\/button>$/,
  );
  for (const row of [running, blocked, todo]) assert.doesNotMatch(row, /session-task-note/);
});

test('the handle, « Traiter » and « Modifier » sit in one box that shows on hover, and « Traiter » only where it can lead [SPEC-UI-15]', async () => {
  const [done, running, blocked, todo] = rowsOf(await panelMarkup(ROWS)).map((row) => row[2]);
  for (const row of [done, running, blocked, todo]) {
    const tools = row.slice(row.indexOf('<span class="session-task-tools">'));
    assert.match(tools, /class="session-task-handle"[^>]*aria-label="Déplacer : /);
    assert.match(tools, /aria-label="Modifier : /);
  }
  assert.doesNotMatch(done, /aria-label="Traiter : /);
  assert.doesNotMatch(running, /aria-label="Traiter : /);
  assert.match(blocked, /aria-label="Traiter : Erreurs"/);
  assert.match(todo, /aria-label="Traiter : Mesures"/);
  assert.doesNotMatch(
    await panelMarkup(ROWS, 'exited'),
    /aria-label="Traiter : /,
    'no one to treat it in a closed session',
  );
  const css = await readFile(new URL('../web/src/session-tasks.css', import.meta.url), 'utf8');
  assert.match(css, /\.session-task-tools \{[^}]*opacity: 0;/);
  assert.match(
    css,
    /\.session-task:hover \.session-task-tools,\s*\.session-task:focus-within \.session-task-tools[^{]*\{\s*opacity: 1;/,
  );
  assert.match(
    css,
    /@media \(hover: none\) \{[\s\S]*?\.session-task-tools \{\s*opacity: 1;/,
    'a touch screen has no hover',
  );
});
