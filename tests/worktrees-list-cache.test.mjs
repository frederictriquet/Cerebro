import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-WS-2] The inventory of the copies is read every 30 s by every open window. With 200 copies one reading runs
// about two thousand Git commands (a dozen seconds): `listFreshMs` serves the last listing, reads again in the
// background once it is old, and a write of a copy record makes the next call read again. The reading itself is
// replaced here by a counter, so the test is about when it is run.
const root = mkdtempSync(join(tmpdir(), 'cerebro-list-cache-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
const { CerebroDatabase } = await import('../server/db.ts');
const { createServices } = await import('../server/services.ts');
const { WorktreeManager } = await import('../server/worktrees.ts');
const { TaskRunStore } = await import('../server/task-runs.ts');

after(() => rmSync(root, { recursive: true, force: true }));

function fixture(listFreshMs) {
  const db = new CerebroDatabase(':memory:');
  const manager = new WorktreeManager(db, createServices(db), listFreshMs === undefined ? {} : { listFreshMs });
  const reads = [];
  let gate = null;
  let failure = null;
  mock.method(manager, 'collectList', async (projectId) => {
    reads.push(projectId ?? null);
    if (gate !== null) await gate.promise;
    if (failure !== null) throw failure;
    return { worktrees: [], cleaned: [], errors: [], read: reads.length };
  });
  return {
    db,
    manager,
    reads,
    hold: () => (gate = Promise.withResolvers()),
    release: () => gate.resolve(),
    fail: (error) => (failure = error),
    recover: () => (failure = null),
  };
}

/** A record that a write can touch: a cleaned copy, whose history entry `deleteHistory` forgets. */
function cleanedCopy(db, id) {
  const record = { id, path: join(root, id), removedAt: 1, autoCleanup: { status: 'removed' } };
  db.connection.prepare('INSERT INTO worktree_inventory VALUES (?,?)').run(id, JSON.stringify(record));
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

// [SPEC-PL-7] A run moves without any write of its copy: a listing kept for a minute said « Conflits en cours de
// résolution » when the block under the row, read every 5 s, already waited for the owner.
test('the last listing answers with the run of the task as it is now, and is read again in the background', async () => {
  const { db, manager, reads } = fixture(60_000);
  const project = db.createProject('essai', root);
  const task = db.createTask(project.id, 'Fenêtre principale', null);
  const runs = new TaskRunStore(db);
  const run = runs.start(task.id, false);
  const hold = { status: 'conflicts', resolution: { status: 'launching' } };
  runs.update(run.id, { status: 'active', copyUpdate: hold });
  manager.collectList.mock.mockImplementation(async () => {
    reads.push(null);
    const view = { id: 'copy-1', taskId: task.id, head: 'abc' };
    return { worktrees: [{ ...view, taskRun: manager.taskRunOf(view) }], cleaned: [], errors: [] };
  });
  const state = async () => (await manager.list()).worktrees[0].taskRun.update?.state;
  assert.equal(await state(), 'resolving');
  assert.equal(await state(), 'resolving');
  assert.equal(reads.length, 1, 'a run that has not moved starts no reading');

  runs.update(run.id, { copyUpdate: { ...hold, resolution: { status: 'failed' } } });
  assert.equal(await state(), 'owner', 'the answer waits for no reading');
  await settled();
  assert.equal(reads.length, 2, 'the rest of the row is read again');

  runs.update(run.id, { copyUpdate: null });
  assert.equal(await state(), undefined);
  await settled();
  await state();
  assert.equal(reads.length, 3, 'the new listing is fresh again');
});

test('without a freshness delay every call reads the inventory', async () => {
  const { manager, reads } = fixture();
  assert.equal((await manager.list()).read, 1);
  assert.equal((await manager.list()).read, 2, 'the answer is the new reading, not the last listing');
  assert.equal(reads.length, 2);
});

test('within the delay the last listing answers at once, once older it answers and is read again in the background', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { manager, reads, hold, release } = fixture(60_000);
  const first = await manager.list();
  assert.equal(first.read, 1);
  t.mock.timers.tick(59_999);
  assert.equal(await manager.list(), first, 'served from memory');
  assert.equal(reads.length, 1);

  t.mock.timers.tick(1);
  hold();
  assert.equal(await manager.list(), first, 'the old listing answers while the new one is read');
  assert.equal(await manager.list(), first, 'a second call does not start a second reading');
  assert.equal(reads.length, 2);
  release();
  await settled();
  const second = await manager.list();
  assert.equal(second.read, 2);
  assert.equal(reads.length, 2, 'the new listing is fresh again');
});

test('a scope has its own listing', async () => {
  const { manager, reads } = fixture(60_000);
  await manager.list();
  await manager.list('project-a');
  await manager.list('project-a');
  await manager.list();
  assert.deepEqual(reads, [null, 'project-a']);
});

test('a write of a copy record makes the next call read again, and waits for it', async () => {
  const { db, manager, reads } = fixture(60_000);
  cleanedCopy(db, 'copy-1');
  const first = await manager.list();
  assert.equal(await manager.list(), first);
  manager.deleteHistory(['copy-1']);
  const second = await manager.list();
  assert.notEqual(second, first);
  assert.equal(second.read, 2);
  assert.equal(reads.length, 2);
});

test('a failed background reading drops the listing: the next call reads again and raises the error', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { manager, reads, fail, recover } = fixture(60_000);
  const errors = t.mock.method(console, 'error', () => {});
  await manager.list();
  t.mock.timers.tick(60_000);
  fail(new Error('git est tombé'));
  assert.equal((await manager.list()).read, 1, 'the old listing still answers');
  await settled();
  assert.equal(errors.mock.calls.length, 1);
  assert.match(String(errors.mock.calls[0].arguments[1]), /git est tombé/);
  await assert.rejects(manager.list(), /git est tombé/);
  recover();
  assert.equal((await manager.list()).read, reads.length);
});

test('a failed first reading is raised and not kept', async () => {
  const { manager, fail, recover } = fixture(60_000);
  fail(new Error('dépôt introuvable'));
  await assert.rejects(manager.list(), /dépôt introuvable/);
  recover();
  assert.ok((await manager.list()).read >= 2);
});
