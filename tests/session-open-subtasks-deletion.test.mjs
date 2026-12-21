import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'cerebro-open-subtasks-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase, SessionProtectionError } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { insertSessionTask } = await import('../server/session-tasks.ts');

after(() => rmSync(root, { recursive: true, force: true }));

function createSession(db, project, { status = 'exited', epicId = null, dormant = false } = {}) {
  const session = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'codex',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Conversation',
      status,
      agentSessionId: null,
    },
    'test-token',
    epicId,
  );
  if (dormant) {
    db.connection
      .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
      .run(Date.now() - 2 * 60 * 60_000, session.id);
  }
  return session;
}

function setup(t) {
  const db = new CerebroDatabase(':memory:');
  t.after(() => db.close());
  const project = db.createProject('Projet', root);
  const manager = new SessionManager(db, createServices(db));
  const stop = t.mock.method(manager, 'stopProcesses', async () => {});
  return { db, project, manager, stop };
}

for (const status of ['todo', 'in_progress', 'blocked']) {
  test(`a session with a ${status} subtask cannot be deleted, before anything is stopped`, async (t) => {
    const { db, project, manager, stop } = setup(t);
    const session = createSession(db, project, { status: 'running' });
    insertSessionTask(db, session.id, { title: 'Done', status: 'done' });
    const open = insertSessionTask(db, session.id, { title: 'Open', status });
    assert.equal(db.getSession(session.id).openSubtasks, 1, 'the count drives the greyed delete button');

    assert.throws(() => db.deleteSession(session.id), SessionProtectionError);
    await assert.rejects(manager.delete(session.id), (error) => {
      assert.ok(error instanceof SessionProtectionError);
      assert.match(error.message, /1 sous-tâche non terminée/);
      return true;
    });
    await assert.rejects(manager.deleteProject(project.id), SessionProtectionError);
    assert.throws(() => db.deleteProject(project.id), SessionProtectionError);
    assert.equal(stop.mock.callCount(), 0);
    assert.equal(db.getSession(session.id).status, 'running');
    assert.notEqual(db.getProject(project.id), null);

    db.connection.prepare('UPDATE session_tasks SET status = ? WHERE id = ?').run('cancelled', open.id);
    assert.equal(await manager.delete(session.id), true);
    assert.equal(db.getSession(session.id), null);
  });
}

test('done and cancelled subtasks do not block deletion', async (t) => {
  const { db, project, manager } = setup(t);
  const session = createSession(db, project);
  insertSessionTask(db, session.id, { title: 'Done', status: 'done' });
  insertSessionTask(db, session.id, { title: 'Dropped', status: 'cancelled' });
  assert.equal(await manager.delete(session.id), true);
  createSession(db, project);
  assert.equal(await manager.deleteProject(project.id), true);
});

test('purge and epic deletion keep sessions with open subtasks', async (t) => {
  const { db, project, manager } = setup(t);
  const blocked = createSession(db, project, { dormant: true });
  insertSessionTask(db, blocked.id, { title: 'Open' });
  const free = createSession(db, project, { dormant: true });
  assert.equal(await manager.purgeProject(project.id), 1);
  assert.notEqual(db.getSession(blocked.id), null);
  assert.equal(db.getSession(free.id), null);

  const epic = db.createEpic(project.id, 'Epic', '', null);
  const epicBlocked = createSession(db, project, { epicId: epic.id });
  insertSessionTask(db, epicBlocked.id, { title: 'Open', status: 'in_progress' });
  const epicFree = createSession(db, project, { epicId: epic.id });
  assert.deepEqual(await manager.deleteEpicSessions(epic.id), { deleted: 1, kept: 1 });
  assert.notEqual(db.getSession(epicBlocked.id), null);
  assert.equal(db.getSession(epicFree.id), null);
});

test('[SPEC-PL-7] purge and epic deletion keep the closed session of a sub-task', async (t) => {
  const { db, project, manager } = setup(t);
  const task = db.createTask(project.id, 'Faire le travail', null);
  const subtaskId = randomUUID();
  db.connection
    .prepare(
      `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, status, created_at, updated_at)
       VALUES (?, ?, 1, 'Étape', '', 'Fait', 'done', 1, 1)`,
    )
    .run(subtaskId, task.id);
  const epic = db.createEpic(project.id, 'Epic', '', null);
  const closed = createSession(db, project, { dormant: true, epicId: epic.id });
  db.connection.prepare('UPDATE sessions SET subtask_id = ? WHERE id = ?').run(subtaskId, closed.id);
  const free = createSession(db, project, { dormant: true });
  assert.equal(await manager.purgeProject(project.id), 1);
  assert.notEqual(db.getSession(closed.id), null);
  assert.equal(db.getSession(free.id), null);
  assert.deepEqual(await manager.deleteEpicSessions(epic.id), { deleted: 0, kept: 1 });
  assert.notEqual(db.getSession(closed.id), null);
  assert.equal(db.getSession(closed.id).subtaskId, subtaskId);
});

test('[SPEC-PL-7] alertAttention flags a live session as waiting and an exited one without changing its status', (t) => {
  const { db, project, manager } = setup(t);
  const events = [];
  manager.onEvent((event) => events.push(event));
  const live = createSession(db, project, { status: 'running' });
  manager.alertAttention(live.id, 'Sous-tâche en échec : le test échoue');
  const waiting = db.getSession(live.id);
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.attention, true);
  assert.match(waiting.attentionReason, /le test échoue/);
  assert.ok(events.some((event) => event.type === 'alert' && event.session.id === live.id));

  events.length = 0;
  const closed = createSession(db, project, { status: 'exited' });
  manager.alertAttention(closed.id, 'x'.repeat(400));
  const flagged = db.getSession(closed.id);
  assert.equal(flagged.status, 'exited');
  assert.equal(flagged.attention, true);
  assert.equal(flagged.attentionReason.length, 160);
  assert.ok(events.some((event) => event.type === 'alert' && event.session.id === closed.id));
  assert.doesNotThrow(() => manager.alertAttention('inconnue', 'raison'));
});
