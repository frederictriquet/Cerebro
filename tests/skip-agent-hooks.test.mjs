import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-DEV-5] CEREBRO_SKIP_AGENT_HOOKS: the Grok and Gemini hook files are shared by every Cerebro instance of the
// machine. An instance started with the variable (the refonte test instance) must leave them alone.
const root = mkdtempSync(join(tmpdir(), 'cerebro-skip-hooks-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CODEX_HOME = join(root, 'codex');
for (const name of [
  'CEREBRO_BIND_TOKEN',
  'CEREBRO_PUBLIC_URL',
  'CEREBRO_HOST',
  'CEREBRO_PORT',
  'CEREBRO_SLACK_TOKEN',
  'CEREBRO_SLACK_USER',
  'CEREBRO_SKIP_AGENT_HOOKS',
]) {
  delete process.env[name];
}

const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

let homes = 0;
// A fresh personal folder per build. The Gemini hook is only written when Antigravity's folder exists.
async function buildWithin(skip) {
  const home = join(root, `home-${homes++}`);
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  process.env.HOME = home;
  if (skip === undefined) delete process.env.CEREBRO_SKIP_AGENT_HOOKS;
  else process.env.CEREBRO_SKIP_AGENT_HOOKS = skip;
  try {
    const app = await buildServer();
    await app.close();
  } finally {
    delete process.env.CEREBRO_SKIP_AGENT_HOOKS;
  }
  return {
    grok: existsSync(join(home, '.grok', 'hooks', 'cerebro.json')),
    gemini: existsSync(join(home, '.gemini', 'config', 'plugins', 'cerebro', 'hooks.json')),
  };
}

test('without CEREBRO_SKIP_AGENT_HOOKS the server writes the Grok and Gemini hook files', async () => {
  assert.deepEqual(await buildWithin(undefined), { grok: true, gemini: true });
});

test('with CEREBRO_SKIP_AGENT_HOOKS defined the server writes neither of them, whatever the value', async () => {
  for (const value of ['1', '0', '']) {
    assert.deepEqual(await buildWithin(value), { grok: false, gemini: false }, JSON.stringify(value));
  }
});
