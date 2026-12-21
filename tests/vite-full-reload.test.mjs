import assert from 'node:assert/strict';
import { test } from 'node:test';

const { fullReloadPlugin } = await import('../web/vite-full-reload.ts');

// [SPEC-DEV-5] The dev server of the refonte test instance reloads the page for a change of module; the main branch keeps
// the hot update.
const sent = [];
const server = { ws: { send: (payload) => sent.push(payload) } };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('only an instance with its own Vite port reloads the page', () => {
  assert.equal(fullReloadPlugin({}), null);
  assert.equal(fullReloadPlugin({ CEREBRO_DATA_DIR: '/somewhere' }), null);
  assert.equal(fullReloadPlugin({ CEREBRO_VITE_PORT: '5174' })?.name, 'cerebro-full-reload');
  assert.equal(
    fullReloadPlugin({ CEREBRO_VITE_PORT: '' })?.name,
    'cerebro-full-reload',
    'set, even empty, is the refonte launcher',
  );
});

test('a burst of changed modules gives one reload and no hot update', async () => {
  sent.length = 0;
  const plugin = fullReloadPlugin({ CEREBRO_VITE_PORT: '5174' }, 30);
  const hook = plugin.handleHotUpdate;
  for (let index = 0; index < 12; index += 1) {
    assert.deepEqual(hook({ modules: [{ id: `m${index}` }], server }), [], 'the hot update is cancelled');
    await wait(5);
  }
  assert.deepEqual(sent, [], 'nothing is sent while the changes keep coming');
  await wait(60);
  assert.deepEqual(sent, [{ type: 'full-reload' }]);
  hook({ modules: [{ id: 'later' }], server });
  await wait(60);
  assert.equal(sent.length, 2, 'a change after the quiet time reloads again');
});

test('a file that no module reads changes nothing', async () => {
  sent.length = 0;
  const hook = fullReloadPlugin({ CEREBRO_VITE_PORT: '5174' }, 10).handleHotUpdate;
  assert.equal(hook({ modules: [], server }), undefined);
  await wait(40);
  assert.deepEqual(sent, []);
});
