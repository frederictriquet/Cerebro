import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, fakeReact, settle } from './fixtures/component-harness.mjs';

// [SPEC-PL-5] [SPEC-PL-15] The ceiling of the scheduler on the gauges: which accounts it holds out, where its mark sits,
// and what the status bar does when the scheduler of the machine cannot be read.
globalThis.window = { location: { hash: '' } };
const { heldOut, launchLoad, ceilingMark, heldOutTitle, NO_CEILING } =
  await createTree().load('frame/quota-ceiling.ts');
const windows = (...percents) => percents.map((percent) => ({ percent }));

test('an account is held out when its highest window reached the ceiling, and never without a gauge', () => {
  assert.equal(launchLoad(windows(32, 91, 18)), 91);
  assert.equal(launchLoad([]), 0);
  assert.equal(heldOut(windows(32, 91), 90), true);
  assert.equal(heldOut(windows(32, 90), 90), true, 'the ceiling itself is reached');
  assert.equal(heldOut(windows(32, 89.9), 90), false);
  assert.equal(heldOut(windows(95), null), false, 'no ceiling, no one held out');
  assert.equal(heldOut([], 0), false, 'an account without a gauge has nothing to hold out');
  assert.equal(heldOut(windows(0), 0), true);
  assert.deepEqual(NO_CEILING, { percent: null, error: null });
});

test('the mark sits at the ceiling on the gauge, and is not drawn at 100 % or when there is none', () => {
  assert.equal(ceilingMark(90), 90);
  assert.equal(ceilingMark(0), 0);
  assert.equal(ceilingMark(-5), 0);
  assert.equal(ceilingMark(99.5), 99.5);
  assert.equal(ceilingMark(100), null);
  assert.equal(ceilingMark(null), null);
  assert.match(heldOutTitle(90), /Plafond de lancement atteint \(90 %\)/);
  assert.match(heldOutTitle(87.6), /\(88 %\)/);
});

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
async function readCeiling(answer, { connected = true } = {}) {
  const fake = fakeReact([], { effects: true });
  const { useUsage } = await createTree(
    {
      'api.ts': {
        ApiError,
        getUpdates: async () => [],
        getUsage: async () => [],
        setAutoUpdate() {},
        startUpdate() {},
      },
      'AgentLabel.tsx': { AgentLabel() {}, AgentLogo() {} },
      'polling.tsx': { useNow: () => 0, usePolling() {} },
      'settings/scheduler-api.ts': {
        loadScheduler: async () => {
          if (answer instanceof Error) throw answer;
          return answer;
        },
      },
      'store.tsx': { useStore: () => ({ pipelineVersion: 0, connected }) },
    },
    fake.react,
  ).load('UsageGauges.tsx');
  const first = useUsage();
  await settle();
  return { first, updates: fake.updates.map((update) => update.value) };
}

test('the ceiling is read from the scheduler of the machine when it is connected', async () => {
  const { first, updates } = await readCeiling({ quotaPercent: 85 });
  assert.deepEqual(first.ceiling, { percent: null, error: null }, 'nothing to show before the answer');
  assert.deepEqual(
    updates.filter((value) => value !== null && typeof value === 'object' && 'percent' in value),
    [{ percent: 85, error: null }],
  );
  const offline = await readCeiling({ quotaPercent: 85 }, { connected: false });
  assert.deepEqual(offline.updates, [], 'nothing is read while the connection is down');
});

test('a machine without the planner has no ceiling and no error; any other failure is kept to be said', async () => {
  const ceilings = (updates) =>
    updates.filter((value) => value !== null && typeof value === 'object' && 'percent' in value);
  const old = await readCeiling(new ApiError(404, 'Not Found'));
  assert.deepEqual(ceilings(old.updates), [{ percent: null, error: null }]);
  const down = await readCeiling(new ApiError(502, 'Machine injoignable'));
  assert.deepEqual(ceilings(down.updates), [{ percent: null, error: 'Machine injoignable' }]);
  const broken = await readCeiling(new Error('JSON invalide'));
  assert.deepEqual(ceilings(broken.updates), [{ percent: null, error: 'JSON invalide' }]);
});
