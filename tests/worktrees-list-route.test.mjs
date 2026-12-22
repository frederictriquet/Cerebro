import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-WS-2] The routes serve the inventory of the copies from the manager's memory for a minute: two reads one
// after the other run the (slow) listing once.
const root = mkdtempSync(join(tmpdir(), 'cerebro-list-route-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mkdirSync(process.env.CEREBRO_DATA_DIR);
const { PeerSync } = await import('../server/peers.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { WorktreeManager } = await import('../server/worktrees.ts');
const { buildServer } = await import('../server/index.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
const reads = [];
mock.method(WorktreeManager.prototype, 'collectList', async function (projectId) {
  reads.push(projectId ?? null);
  return { worktrees: [], cleaned: [], errors: [] };
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

test('the global inventory and the one of a project are read once for several requests', async () => {
  const app = await buildServer();
  try {
    const created = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Copies', path: root } });
    assert.equal(created.statusCode, 201, created.body);
    const project = created.json().id;
    for (let i = 0; i < 3; i++) {
      assert.equal((await app.inject({ method: 'GET', url: '/api/worktrees' })).statusCode, 200);
      assert.equal((await app.inject({ method: 'GET', url: `/api/projects/${project}/worktrees` })).statusCode, 200);
    }
    assert.deepEqual(reads, [null, project]);
  } finally {
    await app.close();
  }
});
