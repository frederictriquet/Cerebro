import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-PL-13] [SPEC-DP-1] The history of a task: what happens to its date and its dependencies is written once, and a
// dependency removed because its task or its project was deleted is noted before the deletion.
const root = mkdtempSync(join(tmpdir(), 'cerebro-task-events-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
mkdirSync(process.env.CEREBRO_DATA_DIR, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { parseTaskEventList } = await import('../shared/analysis.ts');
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

const kinds = (db, id) => db.listTaskEvents(id).map((event) => event.kind);
const texts = (db, id, kind) =>
  db
    .listTaskEvents(id)
    .filter((event) => event.kind === kind)
    .map((event) => event.text);

function open(name) {
  return new CerebroDatabase(join(root, `${name}.db`));
}

test('a created task starts its history, and the history is read in order', () => {
  const db = open('created');
  try {
    const project = db.createProject('Alpha', root);
    const task = db.createTask(project.id, 'Première ligne\nSuite', null);
    assert.deepEqual(kinds(db, task.id), ['created']);
    const copy = db.createTask(project.id, 'Copie', null, null, { type: 'llm' }, task.id);
    assert.match(texts(db, copy.id, 'created')[0], /autre projet/);
    const [event] = db.listTaskEvents(task.id);
    assert.equal(event.taskId, task.id);
    assert.equal(typeof event.at, 'number');
    assert.deepEqual(
      parseTaskEventList(JSON.parse(JSON.stringify(db.listTaskEvents(task.id)))),
      db.listTaskEvents(task.id),
    );
  } finally {
    db.close();
  }
});

test('a changed due date and added or removed dependencies are noted, an unchanged value is not', () => {
  const db = open('changes');
  try {
    const alpha = db.createProject('Alpha', root);
    const beta = db.createProject('Beta', root);
    const task = db.createTask(alpha.id, 'Tâche', null);
    const sameProject = db.createTask(alpha.id, 'Voisine du même projet', null);
    const otherProject = db.createTask(beta.id, 'Tâche d’ailleurs', null);

    db.updateTask(task.id, { dueDate: '2026-12-25' });
    db.updateTask(task.id, { dueDate: '2026-12-25' });
    db.updateTask(task.id, { dueDate: null });
    assert.deepEqual(texts(db, task.id, 'due-date'), ['Échéance : 2026-12-25.', 'Échéance retirée.']);

    db.updateTask(task.id, { dependsOn: [sameProject.id, otherProject.id] });
    db.updateTask(task.id, { dependsOn: [sameProject.id, otherProject.id] });
    assert.deepEqual(texts(db, task.id, 'dependency-added'), [
      'Dépend de « Voisine du même projet ».',
      'Dépend de « Tâche d’ailleurs » (projet Beta).',
    ]);
    db.updateTask(task.id, { dependsOn: [otherProject.id] });
    assert.deepEqual(texts(db, task.id, 'dependency-removed'), ['Ne dépend plus de « Voisine du même projet ».']);

    // A change that touches neither adds an event.
    const before = db.listTaskEvents(task.id).length;
    db.updateTask(task.id, { text: 'Autre texte' });
    assert.equal(db.listTaskEvents(task.id).length, before);
  } finally {
    db.close();
  }
});

test('deleting a task, or the completed backlog, notes the dependency each waiting task loses', () => {
  const db = open('delete-task');
  try {
    const alpha = db.createProject('Alpha', root);
    const beta = db.createProject('Beta', root);
    const waiting = db.createTask(alpha.id, 'Attend la première', null);
    const waitingAbroad = db.createTask(beta.id, 'Attend aussi, ailleurs', null);
    const first = db.createTask(alpha.id, 'Première tâche', null);
    const second = db.createTask(alpha.id, 'Seconde tâche', null);
    db.updateTask(waiting.id, { dependsOn: [first.id, second.id] });
    db.updateTask(waitingAbroad.id, { dependsOn: [first.id] });

    assert.equal(db.deleteTask(first.id), true);
    assert.deepEqual(db.getTask(waiting.id).dependsOn, [second.id]);
    assert.deepEqual(texts(db, waiting.id, 'dependency-removed'), [
      'La tâche « Première tâche » a été supprimée : la dépendance est retirée.',
    ]);
    assert.deepEqual(texts(db, waitingAbroad.id, 'dependency-removed'), [
      'La tâche « Première tâche » (projet Alpha) a été supprimée : la dépendance est retirée.',
    ]);
    // Deleting a task that nothing waits for notes nothing.
    assert.equal(db.deleteTask('missing'), false);

    db.updateTask(second.id, { status: 'done' });
    const { dependentIds } = db.deleteCompletedBacklog(alpha.id);
    assert.deepEqual(dependentIds, [waiting.id]);
    assert.equal(texts(db, waiting.id, 'dependency-removed').length, 2);
    assert.match(texts(db, waiting.id, 'dependency-removed')[1], /Seconde tâche/);
  } finally {
    db.close();
  }
});

test('deleting a project notes the dependencies that leave the tasks of other projects, and only those', () => {
  const db = open('delete-project');
  try {
    const alpha = db.createProject('Alpha', root);
    const beta = db.createProject('Beta', root);
    const a1 = db.createTask(alpha.id, 'Tâche A1', null);
    const a2 = db.createTask(alpha.id, 'Tâche A2', null);
    const b1 = db.createTask(beta.id, 'Tâche B1', null);
    const b2 = db.createTask(beta.id, 'Tâche B2', null);
    db.updateTask(a2.id, { dependsOn: [a1.id] });
    db.updateTask(b1.id, { dependsOn: [a1.id, a2.id] });
    db.updateTask(b2.id, { dependsOn: [b1.id] });

    assert.equal(db.deleteProject(alpha.id), true);
    assert.deepEqual(db.getTask(b1.id).dependsOn, []);
    assert.deepEqual(texts(db, b1.id, 'dependency-removed').sort(), [
      'La tâche « Tâche A1 » (projet Alpha) a été supprimée avec son projet : la dépendance est retirée.',
      'La tâche « Tâche A2 » (projet Alpha) a été supprimée avec son projet : la dépendance est retirée.',
    ]);
    assert.deepEqual(texts(db, b2.id, 'dependency-removed'), []);
    assert.deepEqual(db.getTask(b2.id).dependsOn, [b1.id]);
  } finally {
    db.close();
  }
});

test('GET /api/tasks/:id/history serves the events of a task, 404 for an unknown task', async () => {
  const db = new CerebroDatabase();
  const project = db.createProject('Route', root);
  const task = db.createTask(project.id, 'Tâche de la route', null);
  db.updateTask(task.id, { dueDate: '2027-01-02' });
  db.close();
  const app = await buildServer();
  try {
    const found = await app.inject({ method: 'GET', url: `/api/tasks/${task.id}/history` });
    assert.equal(found.statusCode, 200);
    const events = parseTaskEventList(found.json());
    assert.deepEqual(
      events.map((event) => event.kind),
      ['created', 'due-date'],
    );
    const missing = await app.inject({ method: 'GET', url: '/api/tasks/missing/history' });
    assert.equal(missing.statusCode, 404);
  } finally {
    await app.close();
  }
});

test('a note added by a session is recorded in the history of the task', async () => {
  const db = new CerebroDatabase();
  const project = db.createProject('Notes', root);
  const task = db.createTask(project.id, 'Tâche à annoter', null);
  const session = db.createSession(
    {
      id: 'note-session',
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Session',
      status: 'idle',
      agentSessionId: 'note-token',
    },
    'note-token',
  );
  db.close();
  const app = await buildServer();
  try {
    const response = await app.inject({
      method: 'POST',
      url: `/api/backlog/${session.id}/tasks/${task.id}/note`,
      headers: { 'x-cerebro-token': 'note-token' },
      payload: { text: '  Une précision.  ' },
    });
    assert.equal(response.statusCode, 200);
    const check = new CerebroDatabase();
    try {
      assert.deepEqual(texts(check, task.id, 'note'), ['Une précision.']);
    } finally {
      check.close();
    }
  } finally {
    await app.close();
  }
});
