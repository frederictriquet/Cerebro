import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import * as react from 'react';
import { createTree, findAll, h, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-6] [SPEC-UI-11] The view of the Tâches space, Liste or Carte: one choice for the machine, kept by the browser,
// read and written by the buttons of the space, the keyboard sequences « G puis T » and « G puis C ».

const KEY = 'cerebro.tasksView';

// A store the tests drive: what the browser keeps, what it refuses, and what the hook subscribes to.
const browser = { stored: null, writes: [], refuse: false, subscriptions: new Set(), servers: [] };
const stubs = {
  'storage.ts': {
    readStored: (key) => {
      assert.equal(key, KEY, 'the store reads its own key and no other');
      return browser.stored;
    },
    writeStored: (key, value) => {
      browser.writes.push([key, value]);
      if (browser.refuse) return 'stockage du navigateur indisponible';
      browser.stored = value;
      return null;
    },
  },
};
// `useSyncExternalStore` outside a render: the hook subscribes, and the component reads the snapshot at that time.
const withStore = {
  ...react,
  useSyncExternalStore: (subscribe, snapshot, server) => {
    const unsubscribe = subscribe(() => {});
    browser.subscriptions.add({ subscribe, unsubscribe });
    browser.servers.push(server());
    return snapshot();
  },
};

// Each test gets its own copy of the module: the view it keeps in memory starts from what the browser holds.
async function fresh(stored = null) {
  Object.assign(browser, { stored, writes: [], refuse: false, subscriptions: new Set(), servers: [] });
  return createTree(stubs, withStore).load('backlog/tasks-view.ts');
}

test('the view is the list unless the browser holds the map or the pipeline, and anything else it holds is the list', async () => {
  const empty = await fresh(null);
  assert.equal(empty.useTasksView()[0], 'list');
  const map = await fresh('map');
  assert.equal(map.useTasksView()[0], 'map');
  assert.equal((await fresh('pipeline')).useTasksView()[0], 'pipeline');
  for (const other of ['list', 'Carte', '', 'MAP', 'Pipeline']) {
    assert.equal((await fresh(other)).useTasksView()[0], 'list', `« ${other} »`);
  }
  assert.equal(map.TASKS_VIEW_KEY, KEY);
});

test('the view is read once: the browser is asked at the first read, and the choice made since wins', async () => {
  const store = await fresh('map');
  assert.equal(store.useTasksView()[0], 'map');
  browser.stored = 'list';
  assert.equal(store.useTasksView()[0], 'map', 'not read again at each render');
  store.setTasksView('list');
  assert.equal(store.useTasksView()[0], 'list');
});

test('a choice is written under the key of the machine and tells the components that watch it, once', async () => {
  const store = await fresh(null);
  const calls = [];
  const [, setView] = store.useTasksView();
  // The component subscribes through useSyncExternalStore: its callback is the one the store calls.
  const [{ subscribe }] = [...browser.subscriptions];
  const unsubscribe = subscribe(() => calls.push('changed'));
  setView('map');
  assert.deepEqual(browser.writes, [[KEY, 'map']]);
  assert.deepEqual(calls, ['changed']);
  setView('map');
  assert.deepEqual(browser.writes, [[KEY, 'map']], 'the same view is not written again');
  assert.deepEqual(calls, ['changed'], 'nor announced again');
  setView('list');
  assert.deepEqual(browser.writes, [
    [KEY, 'map'],
    [KEY, 'list'],
  ]);
  assert.deepEqual(calls, ['changed', 'changed']);
  unsubscribe();
  setView('map');
  assert.deepEqual(calls, ['changed', 'changed'], 'a component that left is not called');
});

test('every component reads the same view, and the one that sets it moves the others', async () => {
  const store = await fresh(null);
  const [, setFromKeys] = store.useTasksView();
  const [, setFromButton] = store.useTasksView();
  assert.equal(setFromKeys, setFromButton, 'one setter for every caller');
  const seen = [];
  const [first, second] = [...browser.subscriptions];
  first.subscribe(() => seen.push(['first', store.useTasksView()[0]]));
  second.subscribe(() => seen.push(['second', store.useTasksView()[0]]));
  setFromKeys('map');
  assert.deepEqual(seen, [
    ['first', 'map'],
    ['second', 'map'],
  ]);
});

test('a browser that refuses to keep the choice does not stop the space from following it', async () => {
  const store = await fresh(null);
  browser.refuse = true;
  const [, setView] = store.useTasksView();
  setView('map');
  assert.deepEqual(browser.writes, [[KEY, 'map']], 'the write was tried');
  assert.equal(store.useTasksView()[0], 'map', 'the view is the one that was chosen');
  setView('list');
  assert.equal(store.useTasksView()[0], 'list');
});

test('a server render shows the list, whatever the browser holds', async () => {
  const store = await fresh('map');
  store.useTasksView();
  assert.deepEqual(browser.servers, ['list']);
});

test('the toggle names the three views, checks the current one and says the keys of each', async () => {
  const { TasksViewToggle } = await createTree({}).load('backlog/TasksViewToggle.tsx');
  const html = renderToStaticMarkup(h(TasksViewToggle, { view: 'list', onChange: () => {} }));
  assert.match(html, /role="radiogroup" aria-label="Vue"/);
  assert.match(html, /aria-checked="true" class="choice checked" title="Les tâches en liste \(G puis T\)">Liste/);
  assert.match(html, /aria-checked="false" class="choice" title="Les dépendances en carte \(G puis C\)">Carte/);
  const onMap = renderToStaticMarkup(h(TasksViewToggle, { view: 'map', onChange: () => {} }));
  assert.match(onMap, /aria-checked="true" class="choice checked" title="Les dépendances en carte[^"]*">Carte/);
  const chosen = [];
  const rendered = TasksViewToggle({ view: 'list', onChange: (view) => chosen.push(view) });
  const [group] = findAll(rendered, (node) => typeof node.type === 'function');
  assert.deepEqual(
    group.props.options.map((option) => [option.value, option.label]),
    [
      ['pipeline', 'Pipeline'],
      ['list', 'Liste'],
      ['map', 'Carte'],
    ],
  );
  group.props.onChange('map');
  assert.deepEqual(chosen, ['map']);
  assert.equal(textOf(rendered), '', 'the group is a component: its text is its own');
});
