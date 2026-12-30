import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createTree, fakeReact } from './fixtures/component-harness.mjs';

// [SPEC-AG-7] The store gives the Agenda screen a counter that moves when the machine says that its agenda changed
// (`/ws/events` sends `{type: 'agenda'}`), and when a task, an epic or a project changes: their scheduled items leave
// with them or change name. No DOM: the provider runs as a function against a socket that the test holds.
globalThis.window = { location: { hash: '#/' } };
after(() => {
  delete globalThis.window;
});

const handlers = { current: null };
const stubs = {
  'api.ts': {
    ApiError: class ApiError extends Error {},
    api: async () => [],
    apiParsed: async () => [],
    apiPath: (strings, ...values) =>
      strings.reduce((path, part, index) => path + String(values[index - 1] ?? '') + part),
    createExtension: async () => ({}),
    deleteExtension: async () => {},
    listExtensions: async () => [],
    updateExtension: async () => ({}),
    wsUrl: (path) => `ws://machine${path}`,
  },
  'notify.ts': {
    armNotificationPermission: () => () => {},
    playAlert() {},
    readDesktopNotif: () => false,
    readMuted: () => false,
    sessionIsWatched: () => false,
    showAlertNotification() {},
    showFindingsNotification() {},
    showOwnerCallNotification() {},
    updateAttentionFromSessions: () => () => {},
    writeDesktopNotif() {},
    writeMuted() {},
  },
  'machine-data.ts': {
    lastKnownData: () => undefined,
    rememberData() {},
    sortSessions: (list) => list,
    upsertById: (list) => list,
    upsertSession: (list) => list,
  },
  'polling.tsx': { usePolling: () => async () => {} },
  'reconnectingSocket.ts': {
    openReconnectingSocket: (_url, given) => {
      handlers.current = given;
      return { current: () => null, close() {} };
    },
  },
  'route.ts': { parseMachine: () => null },
};

/** The values of the context that `StoreProvider` gives, and what a message of the machine does to the states. */
async function provider(states = []) {
  const fake = fakeReact(states, { effects: true });
  const { StoreProvider } = await createTree(stubs, fake.react).load('store.tsx');
  const element = StoreProvider({ children: null });
  return { value: element.props.value, updates: fake.updates };
}

// The counters are `useState` cells: the one behind `agendaVersion` is the one that, when it holds a marker, shows
// that marker in the value of the context. A marker in a cell of a list breaks the provider, which says it is not that one.
async function agendaCell() {
  for (let index = 0; index < 80; index += 1) {
    const states = [];
    states[index] = 41;
    try {
      if ((await provider(states)).value.agendaVersion === 41) return index;
    } catch (cause) {
      assert.ok(cause instanceof TypeError, `the probe of the cell ${index} failed for another reason: ${cause}`);
    }
  }
  throw new Error('agendaVersion is not a state of the provider');
}

test('the store holds an agenda version that starts at zero', async () => {
  const { value } = await provider();
  assert.equal(value.agendaVersion, 0);
});

test('the value of the context is built again when the agenda version moves', async () => {
  const states = [];
  states[await agendaCell()] = 41;
  const fake = fakeReact(states, { effects: true });
  const memos = [];
  const react = {
    ...fake.react,
    useMemo: (factory, deps) => {
      memos.push(deps);
      return factory();
    },
  };
  const { StoreProvider } = await createTree(stubs, react).load('store.tsx');
  assert.equal(StoreProvider({ children: null }).props.value.agendaVersion, 41);
  assert.ok(
    memos.some((deps) => deps.includes(41)),
    'the list of what the value depends on holds the agenda version',
  );
});

test('the agenda version moves for the events that change the agenda, and for no other', async () => {
  const cell = await agendaCell();
  const bumped = async (message) => {
    const { updates } = await provider();
    handlers.current.onMessage(message);
    return updates.filter((update) => update.index === cell).map((update) => update.value);
  };
  assert.deepEqual(await bumped({ type: 'agenda' }), [1]);
  assert.deepEqual(await bumped({ type: 'task-deleted', id: 't1' }), [1]);
  assert.deepEqual(await bumped({ type: 'epic-deleted', id: 'e1' }), [1]);
  assert.deepEqual(await bumped({ type: 'projects', projects: [] }), [1]);
  for (const message of [
    { type: 'peers' },
    { type: 'slack-watches' },
    { type: 'pipeline-watches' },
    { type: 'pipeline' },
    { type: 'git-sync' },
    { type: 'session-deleted', id: 's1' },
    { type: 'extensions', extensions: [] },
  ]) {
    assert.deepEqual(await bumped(message), [], message.type);
  }
  // A message that is not one of the machine is ignored.
  assert.deepEqual(await bumped({ type: 'agenda-inconnu' }), []);
  assert.deepEqual(await bumped('agenda'), []);
});
