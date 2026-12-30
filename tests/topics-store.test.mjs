import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createTree, fakeReact } from './fixtures/component-harness.mjs';

// [SPEC-TP-9] The store gives the lists of topics a counter that moves when the machine says that a topic, a contribution,
// a proposal or a lot changed (`/ws/events` sends `{type: 'topics'}`). No DOM: the provider runs as a function against
// a socket that the test holds.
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

// The counters are `useState` cells: the one behind `topicsVersion` is the one that, when it holds a marker, shows that
// marker in the value of the context. A marker in a cell of a list breaks the provider, which says it is not that one.
async function topicsCell() {
  for (let index = 0; index < 80; index += 1) {
    const states = [];
    states[index] = 41;
    try {
      if ((await provider(states)).value.topicsVersion === 41) return index;
    } catch (cause) {
      assert.ok(cause instanceof TypeError, `the probe of the cell ${index} failed for another reason: ${cause}`);
    }
  }
  throw new Error('topicsVersion is not a state of the provider');
}

test('the store holds a topics version that starts at zero', async () => {
  const { value } = await provider();
  assert.equal(value.topicsVersion, 0);
});

test('the value of the context is built again when the topics version moves', async () => {
  const states = [];
  states[await topicsCell()] = 41;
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
  assert.equal(StoreProvider({ children: null }).props.value.topicsVersion, 41);
  assert.ok(
    memos.some((deps) => deps.includes(41)),
    'the list of what the value depends on holds the topics version',
  );
});

test('the topics version moves for the message « topics », and for no other', async () => {
  const cell = await topicsCell();
  const bumped = async (message) => {
    const { updates } = await provider();
    handlers.current.onMessage(message);
    return updates.filter((update) => update.index === cell).map((update) => update.value);
  };
  assert.deepEqual(await bumped({ type: 'topics' }), [1]);
  for (const message of [
    { type: 'agenda' },
    { type: 'pipeline' },
    { type: 'pipeline-watches' },
    { type: 'slack-watches' },
    { type: 'peers' },
    { type: 'task-deleted', id: 't1' },
  ]) {
    assert.deepEqual(await bumped(message), [], message.type);
  }
  assert.deepEqual(await bumped({ type: 'topics-inconnu' }), []);
});
