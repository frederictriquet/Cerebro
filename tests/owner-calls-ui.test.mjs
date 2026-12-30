/* global window -- simulated below. */
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createTree, fakeReact, settle } from './fixtures/component-harness.mjs';

// [SPEC-PL-3] What the page does when a task begins to wait for its owner: a system notification that opens the task, and
// the beep of a question, by the « Notif » and « Son » settings of this browser.
const stored = new Map();
const shown = [];
let focused = false;
globalThis.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => stored.set(key, value),
};
globalThis.window = { location: { hash: '#/' }, focus() {} };
globalThis.document = { visibilityState: 'visible', hasFocus: () => focused };
globalThis.Notification = class {
  static permission = 'granted';
  constructor(title, options) {
    Object.assign(this, { title, ...options });
    shown.push(this);
  }
  close() {}
};
const { showOwnerCallNotification } = await import('../web/src/notify.ts');
const call = (over = {}) => ({
  taskId: 't1',
  projectId: 'p1',
  projectName: 'Alpha',
  title: 'Un saut met plus de 150 ms',
  kind: 'confirm',
  text: 'Confiance de 0,88, sous le seuil de 0,90 : lancer sans relecture ?',
  count: 1,
  ...over,
});
beforeEach(() => {
  stored.clear();
  shown.length = 0;
  focused = false;
  window.location.hash = '#/';
});

test('the notification says what is asked and of which task; a click opens the task on its machine', () => {
  showOwnerCallNotification(call());
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, 'Cerebro — une tâche attend ta confirmation');
  assert.equal(
    shown[0].body,
    'Confiance de 0,88, sous le seuil de 0,90 : lancer sans relecture ?\nUn saut met plus de 150 ms · Alpha',
  );
  shown[0].onclick();
  assert.equal(window.location.hash, '#/p/p1/tasks/t1');
  showOwnerCallNotification(call({ count: 3 }), 'atelier');
  assert.match(shown[1].body, /relecture \? \(\+2\)\n/);
  assert.notEqual(shown[1].tag, shown[0].tag);
  shown[1].onclick();
  assert.equal(window.location.hash, '#/m/atelier/p/p1/tasks/t1');
});

test('it is shown over the Pipeline, and held back only on the task being looked at or by the setting', () => {
  focused = true;
  window.location.hash = '#/p/p1/tasks';
  showOwnerCallNotification(call());
  assert.equal(shown.length, 1, 'the screen of the report of 30/12/2026');
  window.location.hash = '#/p/p1/tasks/t1';
  showOwnerCallNotification(call());
  assert.equal(shown.length, 1, 'the task is on the screen');
  focused = false;
  showOwnerCallNotification(call());
  assert.equal(shown.length, 2, 'the window is behind another one');
  stored.set('cerebro.desktopNotif', '0');
  showOwnerCallNotification(call());
  assert.equal(shown.length, 2);
});

test('the page and the watch of another machine notify and beep as for a question, silent when the sound is off', async () => {
  const signals = [];
  let muted = false;
  const sockets = [];
  const notify = {
    armNotificationPermission: () => () => {},
    playAlert: (status) => signals.push(status),
    readDesktopNotif: () => true,
    readMuted: () => muted,
    sessionIsWatched: () => false,
    showAlertNotification() {},
    showFindingsNotification() {},
    showOwnerCallNotification: (told, machine) => signals.push([told.taskId, machine]),
    updateAttentionFromSessions() {},
    writeDesktopNotif() {},
    writeMuted() {},
  };
  const stubs = {
    'api.ts': {
      ApiError: class extends Error {},
      api: async () => [],
      apiParsed: async () => [],
      apiPath: (strings) => strings.join(''),
      getMachines: async () => null,
      wsUrl: (path, base = '') => base + path,
    },
    'notify.ts': notify,
    'polling.tsx': { usePolling: () => async () => {} },
    'reconnectingSocket.ts': {
      openReconnectingSocket: (url, handlers) => {
        sockets.push({ url, handlers });
        return { close() {} };
      },
    },
  };
  const event = { type: 'owner-call', call: call() };
  for (muted of [false, true]) {
    sockets.length = 0;
    signals.length = 0;
    const page = fakeReact([], { effects: true });
    const { StoreProvider } = await createTree(stubs, page.react).load('store.tsx');
    StoreProvider({ children: null });
    await settle();
    sockets[0].handlers.onMessage(event);
    assert.deepEqual(signals, muted ? [['t1', undefined]] : [['t1', undefined], 'waiting']);

    sockets.length = 0;
    signals.length = 0;
    const info = { local: { name: 'ici', version: null }, remotes: [{ id: 'atelier', name: 'atelier', status: null }] };
    const other = fakeReact([info], { effects: true });
    const { MachineWatchProvider } = await createTree(
      { ...stubs, 'store.tsx': { useStore: () => ({}) }, 'route.ts': { goMachine() {}, useMachine: () => null } },
      other.react,
    ).load('MachineSwitcher.tsx');
    MachineWatchProvider({ children: null });
    await settle();
    assert.equal(sockets[0].url, '/m/atelier/ws/events');
    sockets[0].handlers.onMessage(event);
    assert.deepEqual(signals, muted ? [['t1', 'atelier']] : [['t1', 'atelier'], 'waiting']);
  }
});
