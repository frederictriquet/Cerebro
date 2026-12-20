import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-UI-5] The Suivi column of the Sessions list reads `Session.subtasks`: the subtasks done and the total without
// the cancelled ones, computed by the query that already computes `openSubtasks`.
const root = mkdtempSync(join(tmpdir(), 'cerebro-session-subtasks-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { insertSessionTask } = await import('../server/session-tasks.ts');
const { parseSession } = await import('../shared/types.ts');

after(() => rmSync(root, { recursive: true, force: true }));

function setup(t) {
  const db = new CerebroDatabase(':memory:');
  t.after(() => db.close());
  const project = db.createProject('Projet', root);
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
      status: 'running',
      agentSessionId: null,
    },
    'test-token',
    null,
  );
  return { db, project, session };
}

test('a session without a subtask serves 0 of 0, as created and as read back', (t) => {
  const { db, session } = setup(t);
  assert.deepEqual(session.subtasks, { done: 0, total: 0 });
  assert.deepEqual(db.getSession(session.id).subtasks, { done: 0, total: 0 });
});

test('the subtasks served are the ones done and the total without the cancelled ones', (t) => {
  const { db, session } = setup(t);
  for (const status of ['done', 'done', 'todo', 'in_progress', 'blocked', 'cancelled', 'cancelled']) {
    insertSessionTask(db, session.id, { title: `Étape ${status}`, status });
  }
  const read = db.getSession(session.id);
  assert.deepEqual(read.subtasks, { done: 2, total: 5 }, 'seven rows, two cancelled');
  assert.equal(read.openSubtasks, 3, 'the existing count is unchanged');
  assert.deepEqual(db.listSessions().find((item) => item.id === session.id).subtasks, { done: 2, total: 5 });
});

test('the counts follow the status of a subtask', (t) => {
  const { db, session } = setup(t);
  const first = insertSessionTask(db, session.id, { title: 'Une', status: 'todo' });
  insertSessionTask(db, session.id, { title: 'Deux', status: 'todo' });
  assert.deepEqual(db.getSession(session.id).subtasks, { done: 0, total: 2 });
  db.connection.prepare("UPDATE session_tasks SET status = 'done' WHERE id = ?").run(first.id);
  assert.deepEqual(db.getSession(session.id).subtasks, { done: 1, total: 2 });
  db.connection.prepare("UPDATE session_tasks SET status = 'cancelled' WHERE id = ?").run(first.id);
  assert.deepEqual(db.getSession(session.id).subtasks, { done: 0, total: 1 }, 'cancelling leaves both counts');
});

test('the subtasks of one session do not count for another', (t) => {
  const { db, project, session } = setup(t);
  const other = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'codex',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Autre',
      status: 'running',
      agentSessionId: null,
    },
    'test-token',
    null,
  );
  insertSessionTask(db, session.id, { title: 'À moi', status: 'done' });
  assert.deepEqual(db.getSession(session.id).subtasks, { done: 1, total: 1 });
  assert.deepEqual(db.getSession(other.id).subtasks, { done: 0, total: 0 });
});

function onTheWire(session) {
  return JSON.parse(JSON.stringify(session));
}

test('the shared parser keeps the field when it is present', (t) => {
  const { db, session } = setup(t);
  insertSessionTask(db, session.id, { title: 'Faite', status: 'done' });
  insertSessionTask(db, session.id, { title: 'Reste', status: 'todo' });
  assert.deepEqual(parseSession(onTheWire(db.getSession(session.id))).subtasks, { done: 1, total: 2 });
});

test('a session from a machine that does not serve the field is accepted, without it', (t) => {
  const { db, session } = setup(t);
  insertSessionTask(db, session.id, { title: 'Ouverte', status: 'todo' });
  const older = onTheWire(db.getSession(session.id));
  delete older.subtasks;
  const parsed = parseSession(older);
  assert.notEqual(parsed, null, 'the session is shown');
  assert.equal('subtasks' in parsed, false, 'the field stays absent, so that the list shows the open count');
  assert.equal(parsed.openSubtasks, 1);
});

test('an unreadable field is dropped without rejecting the session', (t) => {
  const { db, session } = setup(t);
  const wire = onTheWire(db.getSession(session.id));
  for (const bad of [
    { done: 3, total: 2 },
    { done: -1, total: 2 },
    { done: 1.5, total: 2 },
    { done: '1', total: 2 },
    '1/2',
    null,
  ]) {
    const parsed = parseSession({ ...wire, subtasks: bad });
    assert.notEqual(parsed, null, `${JSON.stringify(bad)} must not reject the session`);
    assert.equal('subtasks' in parsed, false, `${JSON.stringify(bad)} is dropped`);
  }
});
