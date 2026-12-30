import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { createTree, fakeReact } from './fixtures/component-harness.mjs';

// [SPEC-UI-1] [SPEC-DEV-6] A `ps` that fails is shown in the status bar, with its cause and never what it wrote,
// for as long as it fails: a session whose process is not found looks dead, and nothing else says why.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-proc-failure-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { findProcessesByArgument, onProcessReadingFailure, processReadingFailure } = await import('../server/proc.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { parseEventsMessage } = await import('../shared/types.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});

after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const linux = process.platform === 'linux' && 'Linux : pas de ps, /proc est lu';
let shims = 0;
/** Runs `read` while a `ps` of the test's own is the first in the PATH (an empty folder: none at all). */
async function withPs(script, read) {
  const bin = join(root, `bin-${shims++}`);
  mkdirSync(bin);
  if (script !== null) {
    writeFileSync(join(bin, 'ps'), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, 'ps'), 0o755);
  }
  const previous = process.env.PATH;
  process.env.PATH = script === null ? bin : `${bin}:${previous}`;
  try {
    return await read();
  } finally {
    process.env.PATH = previous;
  }
}
const read = () => findProcessesByArgument('cerebro-proc-failure-nobody');
const BROKEN = 'echo "ps: panne simulée de $USER" >&2; exit 2';

test(
  'a failing ps is kept with its cause, the same cause is told once, and a working ps clears it',
  { skip: linux },
  async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    const told = [];
    const stop = onProcessReadingFailure((failure) => told.push(failure));
    try {
      assert.equal(processReadingFailure(), null);
      await withPs(BROKEN, () => {
        assert.deepEqual(read(), []);
        assert.equal(processReadingFailure(), 'ps a échoué (code 2)');
        read();
        read();
      });
      assert.deepEqual(told, ['ps a échoué (code 2)'], 'told when it changes, not at each reading');
      assert.equal(processReadingFailure()?.includes('panne simulée'), false, 'the cause is not what ps wrote');
      assert.equal(
        errors.mock.calls.some((call) => String(call.arguments[0]).includes('panne simulée')),
        true,
        'the server log keeps what ps wrote',
      );
      // ps works again with the next reading, whatever it looks for.
      assert.deepEqual(read(), []);
      assert.equal(processReadingFailure(), null);
      assert.deepEqual(told, ['ps a échoué (code 2)', null]);
    } finally {
      stop();
    }
  },
);

test('the cause says how ps failed: not started, killed by a signal, or an error code', { skip: linux }, async (t) => {
  t.mock.method(console, 'error', () => {});
  const causes = [];
  for (const [script, expected] of [
    [null, 'ps n’a pas pu être exécuté (ENOENT)'],
    ['kill -9 $$', 'ps a été interrompu (SIGKILL)'],
    ['exit 7', 'ps a échoué (code 7)'],
    ['exit 255', 'ps a échoué (code 255)'],
  ]) {
    await withPs(script, () => {
      read();
      causes.push([processReadingFailure(), expected]);
    });
  }
  read();
  for (const [actual, expected] of causes) assert.equal(actual, expected);
  assert.equal(processReadingFailure(), null);
});

test('exit 1, which ps gives when no process matches, is an answer and not a failure', { skip: linux }, async () => {
  await withPs('exit 1', () => {
    assert.deepEqual(read(), []);
    assert.equal(processReadingFailure(), null);
  });
});

test('a failure goes away by itself: ps is tried again every 15 seconds while it lasts', { skip: linux }, async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['setInterval'] });
  // The tries must not keep the server alive on their own: the timer is unref'ed.
  // (The mocked timers do nothing of unref, so the call is what the test watches.)
  const tried = [];
  const mocked = globalThis.setInterval;
  globalThis.setInterval = (...given) => {
    const timer = mocked(...given);
    const unref = timer.unref.bind(timer);
    timer.unrefCalls = 0;
    timer.unref = () => {
      timer.unrefCalls += 1;
      return unref();
    };
    tried.push(timer);
    return timer;
  };
  t.after(() => {
    globalThis.setInterval = mocked;
  });
  const told = [];
  const stop = onProcessReadingFailure((failure) => told.push(failure));
  try {
    await withPs(BROKEN, () => read());
    assert.equal(processReadingFailure(), 'ps a échoué (code 2)');
    assert.equal(tried.length, 1, 'one timer for the whole failure');
    assert.equal(tried[0].unrefCalls, 1);
    // Still broken at the first try (counted by the shim): nothing changes, nobody is told again.
    const tries = join(root, 'tries.log');
    const countedPs = `echo x >> '${tries}'; exit 2`;
    const triesSoFar = () => (existsSync(tries) ? readFileSync(tries, 'utf8').split('\n').length - 1 : 0);
    await withPs(countedPs, () => t.mock.timers.tick(15_000 - 1));
    assert.equal(triesSoFar(), 0, 'not before the interval');
    await withPs(countedPs, () => t.mock.timers.tick(1));
    assert.equal(triesSoFar(), 1, 'one try each 15 seconds');
    assert.equal(processReadingFailure(), 'ps a échoué (code 2)');
    assert.deepEqual(told, ['ps a échoué (code 2)']);
    // Nothing reads the processes, ps works again: the next try clears the warning, not before.
    t.mock.timers.tick(15_000 - 1);
    assert.equal(processReadingFailure(), 'ps a échoué (code 2)', 'not before the interval');
    t.mock.timers.tick(1);
    assert.equal(processReadingFailure(), null);
    assert.deepEqual(told, ['ps a échoué (code 2)', null]);
    // The tries stopped with the failure.
    await withPs(BROKEN, () => t.mock.timers.tick(10 * 15_000));
    assert.equal(processReadingFailure(), null);
  } finally {
    stop();
  }
});

test(
  'a listener that throws does not break the reading, and one that is removed is not called',
  { skip: linux },
  async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    const calls = [];
    const stopThrowing = onProcessReadingFailure(() => {
      throw new Error('écouteur en panne');
    });
    const stopCounting = onProcessReadingFailure((failure) => calls.push(failure));
    try {
      await withPs(BROKEN, () => assert.deepEqual(read(), []));
      assert.deepEqual(calls, ['ps a échoué (code 2)'], 'the other listener is still told');
      assert.equal(
        errors.mock.calls.some((call) =>
          String(call.arguments[1]?.message ?? call.arguments[0]).includes('écouteur en panne'),
        ),
        true,
        'the failure of the listener is written, not swallowed',
      );
      stopCounting();
      read();
      assert.deepEqual(calls, ['ps a échoué (code 2)'], 'a removed listener is not called');
    } finally {
      stopThrowing();
      stopCounting();
      read();
    }
  },
);

test(
  'the server tells the pages when ps fails and when it works again, and tells a page that connects meanwhile',
  { skip: linux },
  async (t) => {
    t.mock.method(console, 'error', () => {});
    const app = await buildServer();
    const sockets = [];
    try {
      await app.ready();
      const open = async () => {
        const messages = [];
        const socket = await app.injectWS(
          '/ws/events',
          {},
          { onInit: (ws) => ws.on('message', (data) => messages.push(JSON.parse(data.toString()))) },
        );
        sockets.push(socket);
        return { messages, socket };
      };
      const settled = () => new Promise((resolve) => setTimeout(resolve, 50));
      const failures = (messages) => messages.filter((message) => message.type === 'proc-failure');

      read();
      const first = await open();
      await settled();
      assert.equal(first.messages[0].type, 'snapshot');
      assert.deepEqual(failures(first.messages), [], 'nothing to say while ps works');

      await withPs(BROKEN, () => read());
      await settled();
      assert.deepEqual(failures(first.messages), [{ type: 'proc-failure', failure: 'ps a échoué (code 2)' }]);
      assert.equal(
        JSON.stringify(first.messages).includes('panne simulée'),
        false,
        'what ps wrote does not leave the server',
      );

      // A page that connects during the failure is told right after its snapshot.
      const second = await open();
      await settled();
      assert.deepEqual(second.messages.map((message) => message.type).slice(0, 2), ['snapshot', 'proc-failure']);
      assert.equal(second.messages[1].failure, 'ps a échoué (code 2)');

      read();
      await settled();
      assert.deepEqual(failures(first.messages).at(-1), { type: 'proc-failure', failure: null });
      assert.deepEqual(failures(second.messages).at(-1), { type: 'proc-failure', failure: null });

      // A server that is closed stops listening: a later failure is told to nobody.
      const count = first.messages.length;
      await app.close();
      await withPs(BROKEN, () => read());
      await settled();
      assert.equal(first.messages.length, count);
    } finally {
      for (const socket of sockets) socket.terminate();
      read();
      await app.close().catch(() => {});
    }
  },
);

test('the message of the interface is the cause or null, and nothing else', () => {
  assert.deepEqual(parseEventsMessage({ type: 'proc-failure', failure: 'ps a échoué (code 2)' }), {
    type: 'proc-failure',
    failure: 'ps a échoué (code 2)',
  });
  assert.deepEqual(parseEventsMessage({ type: 'proc-failure', failure: null }), {
    type: 'proc-failure',
    failure: null,
  });
  for (const failure of [undefined, '', 2, true, {}, []])
    assert.equal(parseEventsMessage({ type: 'proc-failure', failure }), null, JSON.stringify(failure));
});

// ---- The store of the page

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
async function provider(states = []) {
  const fake = fakeReact(states, { effects: true });
  const { StoreProvider } = await createTree(stubs, fake.react).load('store.tsx');
  return { value: StoreProvider({ children: null }).props.value, updates: fake.updates };
}
async function procCell() {
  for (let index = 0; index < 80; index += 1) {
    const states = [];
    states[index] = 'marqueur';
    try {
      if ((await provider(states)).value.procFailure === 'marqueur') return index;
    } catch (cause) {
      assert.ok(cause instanceof TypeError, `the probe of the cell ${index} failed for another reason: ${cause}`);
    }
  }
  throw new Error('procFailure is not a state of the provider');
}

test('the value of the context is built again when the failure of ps changes', async () => {
  const states = [];
  states[await procCell()] = 'ps a échoué (code 2)';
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
  assert.equal(StoreProvider({ children: null }).props.value.procFailure, 'ps a échoué (code 2)');
  assert.ok(
    memos.some((deps) => deps.includes('ps a échoué (code 2)')),
    'the list of what the value depends on holds the failure',
  );
});

test('the store holds the failure of ps: none at first, the one the server tells, none again when it is over or after a reconnection', async () => {
  assert.equal((await provider()).value.procFailure, null);
  const cell = await procCell();
  const changes = async (message) => {
    const { updates } = await provider();
    handlers.current.onMessage(message);
    return updates.filter((update) => update.index === cell).map((update) => update.value);
  };
  assert.deepEqual(await changes({ type: 'proc-failure', failure: 'ps a échoué (code 2)' }), ['ps a échoué (code 2)']);
  assert.deepEqual(await changes({ type: 'proc-failure', failure: null }), [null]);
  assert.deepEqual(await changes({ type: 'proc-failure', failure: 3 }), [], 'an invalid message is ignored');
  assert.deepEqual(await changes({ type: 'peers' }), []);
  // Each connection starts without it: the server tells an ongoing failure again right after its snapshot.
  const { updates } = await provider();
  handlers.current.onOpen();
  assert.deepEqual(
    updates.filter((update) => update.index === cell),
    [{ index: cell, value: null }],
  );
});
