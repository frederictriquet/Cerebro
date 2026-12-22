import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, fakeReact, provide, settle } from './fixtures/component-harness.mjs';

// [SPEC-UI-9] A floating panel that has a text to save when it is asked to close tells the Popover that holds it: the
// Popover waits for the answer, and the panel stays open when the answer is false. `useLatest` is a stub (its real hook
// needs a render); the hooks of the module run as plain function calls under the fake React.
const stubs = { 'use-latest.ts': { useLatest: (value) => ({ current: value }) } };

async function load(options) {
  const fake = fakeReact([], options);
  return createTree(stubs, fake.react).load('frame/close-guard.ts');
}

test('a panel with nothing to settle closes at once', async () => {
  const { settleThenClose } = await load();
  const closed = [];
  settleThenClose(null, () => closed.push('closed'));
  assert.deepEqual(closed, ['closed'], 'synchronously: no waiting for a panel that registered nothing');
});

test('a panel that settles to true closes once it has, and one that settles to false stays', async () => {
  const { settleThenClose } = await load();
  const closed = [];
  let release;
  settleThenClose(
    () => new Promise((resolve) => (release = resolve)),
    () => closed.push('closed'),
  );
  await settle();
  assert.deepEqual(closed, [], 'still saving: the panel stays');
  release(true);
  await settle();
  assert.deepEqual(closed, ['closed']);

  settleThenClose(
    async () => false,
    () => closed.push('closed again'),
  );
  await settle();
  assert.deepEqual(closed, ['closed'], 'a refused save keeps the panel open, with its error in view');
});

test('the panel registers its settle in the slot of the Popover', async () => {
  const { useSettleBeforeClose, CloseGuardContext } = await load({ effects: true });
  const slot = { current: null };
  provide(CloseGuardContext, slot);
  useSettleBeforeClose(async () => true);
  assert.equal(typeof slot.current, 'function');
  assert.equal(await slot.current(), true);
  provide(CloseGuardContext, null);
});

test('outside a floating panel the hook registers nothing', async () => {
  const { useSettleBeforeClose, CloseGuardContext } = await load({ effects: true });
  provide(CloseGuardContext, null);
  assert.doesNotThrow(() => useSettleBeforeClose(async () => true));
});

test('the Popover asks its panel before every way of closing it, except the button inside the panel', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../web/src/frame/Popover.tsx', import.meta.url), 'utf8');
  assert.match(
    source,
    /const requestClose = useCallback\(\(\): void => settleThenClose\(settle\.current, \(\) => setOpen\(false\)\), \[\]\)/,
  );
  assert.match(source, /if \(event\.key !== 'Escape'\) return;\s*giveFocusBack\.current = true;\s*requestClose\(\);/);
  assert.match(
    source,
    /!wrap\.current\.contains\(event\.target\)\) \{\s*giveFocusBack\.current = false;\s*requestClose\(\);/,
  );
  assert.match(
    source,
    /toggle: \(\) => \{\s*if \(!open\) setOpen\(true\);\s*else \{\s*giveFocusBack\.current = true;\s*requestClose\(\);/,
  );
  assert.match(source, /children\(\(\) => \{\s*giveFocusBack\.current = true;\s*setOpen\(false\);\s*\}\)/);
});
