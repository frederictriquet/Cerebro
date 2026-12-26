import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { syncBuiltinESMExports } from 'node:module';

// [SPEC-PL-4] [SPEC-PL-12] POST /api/tasks/:id/launch: « Lancer » answers whether the task started and why not, and
// `force` is « Lancer quand même », which leaves out the tasks the task depends on.
const root = mkdtempSync(join(tmpdir(), 'cerebro-launch-route-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { parseAutomationSettings } = await import('../shared/types.ts');
const { parseLaunchPreview } = await import('../shared/launch-message.ts');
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

test('« Lancer » says why a task did not start, and « Lancer quand même » leaves its dependencies out', async (t) => {
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  db.setProjectAutomationSettings(project.id, parseAutomationSettings({ launch: 'validated' }));
  // Two tasks, both analysed, the second depending on the first. Its only sub-task is already done, so that once the
  // dependency is left out nothing is left to start: no session is opened by this test.
  const task = (name, subtaskStatus) => {
    const created = db.createTask(project.id, name, null);
    db.connection
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at) VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
      )
      .run(randomUUID(), created.id);
    db.connection
      .prepare(
        `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
         VALUES (?, ?, 1, 'Étape', 'Détail', 'Critère', 0.95, ?, 1, 1)`,
      )
      .run(randomUUID(), created.id, subtaskStatus);
    return created.id;
  };
  const first = task('Première', 'todo');
  const second = task('Seconde', 'done');
  db.updateTask(second, { dependsOn: [first] });
  const launch = async (payload) => {
    const response = await app.inject({ method: 'POST', url: `/api/tasks/${second}/launch`, payload });
    assert.equal(response.statusCode, 200, response.body);
    return JSON.parse(response.body);
  };

  const plain = await launch({});
  assert.equal(plain.started, false);
  assert.match(plain.reason, /Attend 1 tâche\(s\) dont elle dépend/);
  assert.ok(plain.task.validatedAt > 0, 'the task is validated even when it does not start');
  assert.equal(plain.sessionId, null);

  const forced = await launch({ force: true });
  assert.equal(forced.started, false);
  assert.match(forced.reason, /Plus aucune sous-tâche à faire/, 'the dependency is left out, the next rule speaks');

  const anyway = await launch({ anyway: true });
  assert.match(anyway.reason, /Attend 1 tâche\(s\) dont elle dépend/, 'only `force` is read');
});

test('the preview of the launch message names the sub-task that would start, and is empty when none is left', async (t) => {
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  const created = db.createTask(project.id, 'Refondre le formulaire', null);
  db.connection
    .prepare(
      `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at) VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
    )
    .run(randomUUID(), created.id);
  const insert = db.connection.prepare(
    `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
     VALUES (?, ?, 1, 'Première étape', 'Le détail', 'Le critère', 0.95, ?, 1, 1)`,
  );
  insert.run(randomUUID(), created.id, 'todo');
  const read = async (id) => app.inject({ method: 'GET', url: `/api/tasks/${id}/launch-message` });

  const found = await read(created.id);
  assert.equal(found.statusCode, 200, found.body);
  const preview = parseLaunchPreview(found.json());
  assert.deepEqual(preview.subtask, { position: 1, title: 'Première étape' });
  assert.match(preview.message, /## Sous-tâche 1 sur 1 : Première étape/);
  assert.match(preview.message, /`cerebro_backlog` avec `action: "step_done"`[^]*cerebro-backlog --step-done/);

  const none = db.createTask(project.id, 'Sans analyse', null);
  assert.deepEqual(parseLaunchPreview((await read(none.id)).json()), { subtask: null, message: null });
  assert.equal((await read('absent')).statusCode, 404);
  assert.equal(parseLaunchPreview({ subtask: { position: 'x', title: 'y' }, message: null }), null);
  assert.equal(parseLaunchPreview({ message: 3 }), null);
});
