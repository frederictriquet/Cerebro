import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, fakeReact } from './fixtures/component-harness.mjs';

// [SPEC-UI-9] `useDraft`: the text typed in a free field follows the stored value, and leaving the field saves it. The
// hook runs as a plain function under the fake React: `states` are its two useState values, in call order (the draft,
// then the stored value it last saw), and each update it asks for is recorded.
const stubs = {
  'async-action.ts': { useAsyncAction: () => ({}) },
  'store.tsx': { useStore: () => ({}) },
  'use-latest.ts': { useLatest: (value) => ({ current: value }) },
};

async function draftOf(stored, states) {
  const fake = fakeReact(states);
  const { useDraft } = await createTree(stubs, fake.react).load('settings/use-autosave.ts');
  return { hook: useDraft(stored), updates: fake.updates };
}

function recorder(outcome) {
  const calls = [];
  return {
    calls,
    save: async (value) => {
      calls.push(value);
      return outcome;
    },
  };
}

test('the field shows what was typed, and the stored value once the server has a new one', async () => {
  const typed = await draftOf('opus', ['opus-x', 'opus']);
  assert.equal(typed.hook.draft, 'opus-x');
  assert.deepEqual(typed.updates, []);
  // The stored value changed (a save went through, or another window saved): it replaces the draft.
  const changed = await draftOf('fable', ['opus-x', 'opus']);
  assert.deepEqual(changed.updates, [
    { index: 1, value: 'fable' },
    { index: 0, value: 'fable' },
  ]);
});

test('settle sends the text that differs from the stored one, shows the stored value again, and says whether it went through', async () => {
  const accepted = recorder(true);
  const done = await draftOf('opus', ['opus-x', 'opus']);
  assert.equal(await done.hook.settle(accepted.save), true);
  assert.deepEqual(accepted.calls, ['opus-x']);
  assert.deepEqual(done.updates, [{ index: 0, value: 'opus' }], 'the field takes the stored value back');

  const refused = recorder(false);
  const failed = await draftOf('opus', ['opus-x', 'opus']);
  assert.equal(await failed.hook.settle(refused.save), false, 'a window that waits for it stays open');
  assert.deepEqual(failed.updates, [{ index: 0, value: 'opus' }], 'whatever the outcome, the server value is back');
});

test('settle sends nothing when the text is the stored one, and counts that as saved', async () => {
  const none = recorder(true);
  const same = await draftOf('opus', ['opus', 'opus']);
  assert.equal(await same.hook.settle(none.save), true);
  assert.deepEqual(none.calls, []);
  assert.deepEqual(same.updates, []);
});

test('leave is settle without the wait: the same save, nothing returned', async () => {
  const accepted = recorder(true);
  const left = await draftOf('opus', ['opus-x', 'opus']);
  assert.equal(left.hook.leave(accepted.save), undefined);
  assert.deepEqual(accepted.calls, ['opus-x']);
});
