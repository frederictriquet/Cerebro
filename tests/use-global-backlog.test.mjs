import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, fakeReact } from './fixtures/component-harness.mjs';

// [SPEC-UI-11] `useGlobalBacklogReading`: the global backlog that the palette searches. It reads once a minute through
// `usePolling`; a reading that fails keeps the last one that succeeded and says why, and the next success clears the
// failure. The hook runs as a plain function under the fake React (its two useState values: backlog, failure); the
// polling stub hands back what it was given.
const polled = {};
const getGlobalBacklog = async () => ({ tasks: [], epics: [] });
const stubs = {
  'api.ts': { getGlobalBacklog },
  'format.ts': { errorMessage: (cause, fallback) => (cause instanceof Error ? cause.message : fallback) },
  'polling.tsx': {
    usePolling: (fetcher, interval, options) => {
      Object.assign(polled, { fetcher, interval, options });
      return async () => {};
    },
  },
};

async function reading() {
  const fake = fakeReact([]);
  const module = await createTree(stubs, fake.react).load('backlog/useGlobalBacklog.ts');
  return { ...module, hook: module.useGlobalBacklogReading(), updates: fake.updates };
}

test('the backlog is read once a minute, and `refresh` reads it again', async () => {
  const { hook, GLOBAL_BACKLOG_REFRESH_MS } = await reading();
  assert.equal(GLOBAL_BACKLOG_REFRESH_MS, 60_000);
  assert.equal(polled.interval, 60_000);
  assert.equal(polled.fetcher, getGlobalBacklog);
  assert.equal(typeof hook.refresh, 'function');
  assert.equal(hook.backlog, null, 'nothing read yet');
  assert.equal(hook.failure, null);
});

test('a reading that succeeds replaces the backlog and clears the failure', async () => {
  const { updates } = await reading();
  const value = { tasks: [{ id: 'g1' }], epics: [] };
  polled.options.onData(value);
  assert.deepEqual(updates, [
    { index: 0, value },
    { index: 1, value: null },
  ]);
});

test('a reading that fails tells why and keeps the last backlog that was read', async () => {
  const { updates } = await reading();
  polled.options.onError(new Error('Serveur indisponible'));
  assert.deepEqual(updates, [{ index: 1, value: 'Serveur indisponible' }], 'the backlog is not touched');
  polled.options.onError('autre chose');
  assert.deepEqual(updates.at(-1), { index: 1, value: 'erreur inconnue' });
});
