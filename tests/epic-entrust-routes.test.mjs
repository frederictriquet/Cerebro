import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { syncBuiltinESMExports } from 'node:module';

// [SPEC-PL-8] [SPEC-PL-12] POST /api/epics/:id/entrust, and what the entrusted session reports with its token.
const root = mkdtempSync(join(tmpdir(), 'cerebro-entrust-routes-'));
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
const { SessionManager } = await import('../server/sessions.ts');
const { buildServer } = await import('../server/index.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
// The sessions of these tests are rows without a terminal: what is typed into them is taken.
const typed = [];
mock.method(SessionManager.prototype, 'writeInput', (id, data) => {
  typed.push({ id, data });
  return true;
});
after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

async function serve(t) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dataDir, `cerebro.db${suffix}`), { force: true });
  typed.length = 0;
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const send = (method, url, payload) => app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
  const project = db.createProject('Alpha', root);
  const epic = db.createEpic(project.id, 'Epic', 'Contexte', null);
  const session = (status = 'idle', owner = project, extra = {}) =>
    db.createSession(
      {
        id: randomUUID(),
        projectId: owner.id,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Ma session',
        status,
        agentSessionId: 'mine',
        subtaskId: null,
        ...extra,
      },
      'token',
    );
  /** A task of the epic, analyzed, with `statuses` for its sub-tasks; `confirm` leaves the question the project asks. */
  const task = (name, statuses = ['todo'], { confirm = false } = {}) => {
    const created = db.createTask(project.id, name, null, epic.id, { type: 'llm' });
    db.connection
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at) VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
      )
      .run(randomUUID(), created.id);
    const subtasks = statuses.map((status, index) => {
      const id = randomUUID();
      db.connection
        .prepare(
          `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'Détail', 'Critère', 0.5, ?, 1, 1)`,
        )
        .run(id, created.id, index + 1, `Étape ${index + 1}`, status);
      return id;
    });
    if (confirm) {
      const id = randomUUID();
      db.connection
        .prepare(
          `INSERT INTO task_questions (id, task_id, kind, text, options, status, created_at) VALUES (?, ?, 'confirm', 'Lancer cette tâche ?', '[]', 'open', 1)`,
        )
        .run(id, created.id);
      for (const subtask of subtasks)
        db.connection
          .prepare(`INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES (?, 'question', ?)`)
          .run(subtask, id);
    }
    return { id: created.id, subtasks };
  };
  /** The step was typed and submitted: the agent can answer from now on. */
  const submitted = async (count) => {
    for (let i = 0; i < 1000 && typed.filter((entry) => entry.data === '\r').length < count; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(typed.filter((entry) => entry.data === '\r').length, count, 'step submitted');
  };
  const entrust = (id, sessionId) =>
    send('POST', `/api/epics/${id}/entrust`, sessionId === undefined ? {} : { sessionId });
  return { app, db, send, project, epic, session, task, entrust, submitted };
}

test('entrusting an epic refuses what cannot work, and says why', async (t) => {
  const { db, project, epic, session, task, entrust } = await serve(t);
  const mine = session();
  assert.equal((await entrust('inconnu', mine.id)).statusCode, 404);
  assert.equal((await entrust(epic.id)).statusCode, 400);
  assert.equal((await entrust(epic.id, 'inconnue')).statusCode, 404);
  assert.equal((await entrust(epic.id, mine.id)).statusCode, 409, 'no open task');
  const open = task('Une tâche');
  const elsewhere = db.createProject('Beta', root);
  const foreign = await entrust(epic.id, session('idle', elsewhere).id);
  assert.equal(foreign.statusCode, 409);
  assert.match(foreign.json().error, /autre projet/);
  const scheduled = session('idle', project, { subtaskId: null });
  db.connection.prepare('UPDATE sessions SET subtask_id = ? WHERE id = ?').run(open.subtasks[0], scheduled.id);
  const taken = await entrust(epic.id, scheduled.id);
  assert.equal(taken.statusCode, 409);
  assert.match(taken.json().error, /sous-tâche de la file/);
  const gone = session('exited');
  db.connection.prepare('UPDATE sessions SET agent_session_id = NULL WHERE id = ?').run(gone.id);
  const exited = await entrust(epic.id, gone.id);
  assert.equal(exited.statusCode, 409);
  assert.match(exited.json().error, /ne peut pas être reprise/);
  assert.equal(db.getTask(open.id).validatedAt, null, 'nothing was validated by a refusal');
  // A task the queue already works on.
  db.connection
    .prepare(
      `INSERT INTO task_runs (id, task_id, status, review, started_at, updated_at) VALUES (?, ?, 'active', 0, 1, 1)`,
    )
    .run(randomUUID(), open.id);
  const busy = await entrust(epic.id, mine.id);
  assert.equal(busy.statusCode, 409);
  assert.match(busy.json().error, /déjà traitée par la file/);
});

test('entrusting validates the tasks, starts the run on the session and shows it in the Pipeline', async (t) => {
  const { db, send, epic, session, task, entrust } = await serve(t);
  const first = task('Première', ['todo', 'todo'], { confirm: true });
  const second = task('Seconde', ['todo']);
  const mine = session('idle');
  const started = await entrust(epic.id, mine.id);
  assert.equal(started.statusCode, 202);
  const run = started.json();
  assert.deepEqual(
    [run.status, run.bySubtask, run.imposed, run.singleSession, run.epicSessionId],
    ['running', true, true, true, mine.id],
  );
  for (const entry of [first, second])
    assert.notEqual(db.getTask(entry.id).validatedAt, null, 'validated by entrusting');
  const confirm = db.connection
    .prepare(`SELECT status FROM task_questions WHERE task_id = ? AND kind = 'confirm'`)
    .get(first.id);
  assert.notEqual(confirm.status, 'open', 'the question « Lancer » is settled');
  assert.deepEqual(
    db
      .listTaskEvents(first.id)
      .filter((event) => event.kind === 'validated')
      .map((event) => event.kind),
    ['validated'],
  );

  const again = await entrust(epic.id, mine.id);
  assert.equal(again.statusCode, 409, 'one run at a time, one epic per session');

  // The tasks are the run's: the queue does not start them, and the Pipeline shows them.
  const pipeline = (await send('GET', '/api/pipeline')).json();
  const cards = Object.values(pipeline.columns).flat();
  for (const entry of [first, second])
    assert.ok(
      cards.some((card) => card.taskId === entry.id),
      entry.id,
    );
  assert.equal(pipeline.columns.queue.length, 0, 'not in the queue of the scheduler');
  assert.ok(!cards.some((card) => card.byHand && card.sessionId === mine.id), 'the session is not « à la main »');
});

test('the entrusted session closes its sub-task with --step-done and fails it with --step-fail', async (t) => {
  const { app, db, epic, session, task, entrust, submitted } = await serve(t);
  const only = task('Tâche', ['todo', 'todo']);
  const mine = session('idle');
  assert.equal((await entrust(epic.id, mine.id)).statusCode, 202);
  const step = (payload, token = 'token') =>
    app.inject({ method: 'POST', url: `/api/backlog/${mine.id}/step`, headers: { 'x-cerebro-token': token }, payload });
  const run = () =>
    db.connection
      .prepare('SELECT data FROM epic_runs WHERE epic_id = ?')
      .all(epic.id)
      .map((row) => JSON.parse(row.data))[0];
  for (let i = 0; i < 400 && !run().currentSubtaskId; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  await submitted(1);
  assert.equal(run().currentSubtaskId, only.subtasks[0]);
  assert.match(typed[0].data, /Sous-tâche 1\/2/);

  assert.notEqual((await step({ action: 'done', text: 'ok' }, 'faux')).statusCode, 200, 'wrong token');
  assert.equal((await step({ action: 'done', text: '  ' })).statusCode, 400);
  const done = await step({ action: 'done', text: 'Premier résumé' });
  assert.equal(done.statusCode, 200);
  assert.deepEqual(done.json(), { ok: true, remaining: 1 });
  const row = db.connection.prepare('SELECT status, summary FROM task_subtasks WHERE id = ?').get(only.subtasks[0]);
  assert.deepEqual({ ...row }, { status: 'done', summary: 'Premier résumé' });

  db.updateSession(mine.id, { status: 'idle' });
  for (let i = 0; i < 400 && run().currentSubtaskId !== only.subtasks[1]; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await submitted(2);
  const failed = await step({ action: 'fail', text: 'Je suis bloqué' });
  assert.equal(failed.statusCode, 200);
  assert.equal(run().status, 'failed');
  assert.equal(run().error, 'Sous-tâche 2 : Je suis bloqué');
});

test('« Marquer terminée » closes the sub-task of an entrusted run', async (t) => {
  const { send, db, epic, session, task, entrust, submitted } = await serve(t);
  const only = task('Tâche', ['todo']);
  const mine = session('idle');
  await entrust(epic.id, mine.id);
  const run = () =>
    db.connection
      .prepare('SELECT data FROM epic_runs WHERE epic_id = ?')
      .all(epic.id)
      .map((row) => JSON.parse(row.data))[0];
  for (let i = 0; i < 400 && !run().currentSubtaskId; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  await submitted(1);
  assert.equal((await send('POST', `/api/subtasks/${only.subtasks[0]}/done`)).statusCode, 200);
  assert.equal(
    db.connection.prepare('SELECT status FROM task_subtasks WHERE id = ?').get(only.subtasks[0]).status,
    'done',
  );
  assert.equal((await send('POST', `/api/subtasks/${only.subtasks[0]}/done`)).statusCode, 409, 'no longer in progress');
});
