import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { syncBuiltinESMExports } from 'node:module';
import { working } from './fixtures/working-subtask.mjs';

// [SPEC-PL-7] [SPEC-PL-12] The routes of a run: what a sub-task session reports with its token, and what the owner decides.
const root = mkdtempSync(join(tmpdir(), 'cerebro-execution-routes-'));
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

test('a sub-task session closes or fails its sub-task with its token, and cannot use --done', async (t) => {
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  const step = (session, payload, token = 'token') =>
    app.inject({
      method: 'POST',
      url: `/api/backlog/${session.id}/step`,
      headers: { 'x-cerebro-token': token },
      payload,
    });
  const first = working(db, project);

  assert.notEqual((await step(first.session, { action: 'done', text: 'ok' }, 'faux')).statusCode, 200, 'wrong token');
  assert.equal((await step(first.session, { action: 'stop', text: 'ok' })).statusCode, 400);
  const empty = await step(first.session, { action: 'done', text: '  ' });
  assert.equal(empty.statusCode, 400);
  assert.match(empty.json().error, /résumé est requis/);

  const refused = await app.inject({
    method: 'POST',
    url: `/api/backlog/${first.session.id}/tasks/${first.task.id}/done`,
    headers: { 'x-cerebro-token': 'token' },
    payload: {},
  });
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /--step-done/);
  assert.equal(db.getTask(first.task.id).status, 'started', 'the task is not closed by --done');

  const done = await step(first.session, { action: 'done', text: 'Fonction ajoutée' });
  assert.equal(done.statusCode, 200);
  assert.deepEqual(done.json(), { ok: true, remaining: 0 });
  const row = db.connection.prepare('SELECT status, summary FROM task_subtasks WHERE id = ?').get(first.subtaskId);
  assert.deepEqual({ ...row }, { status: 'done', summary: 'Fonction ajoutée' });
  assert.equal((await step(first.session, { action: 'done', text: 'encore' })).statusCode, 409);

  const second = working(db, project);
  const failed = await step(second.session, { action: 'fail', text: 'Le test échoue' });
  assert.equal(failed.statusCode, 200);
  const run = db.connection.prepare('SELECT status, reason FROM task_runs WHERE id = ?').get(second.runId);
  assert.equal(run.status, 'failed');
  assert.match(run.reason, /Le test échoue/);

  const plain = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'À la main',
      status: 'idle',
      agentSessionId: 'fake',
    },
    'token',
  );
  const outside = await step(plain, { action: 'done', text: 'fini' });
  assert.equal(outside.statusCode, 409);
  assert.match(outside.json().error, /ne traite aucune sous-tâche/);
});

test('the owner marks a sub-task done, cancels a run or validates one that cannot merge', async (t) => {
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  const send = (method, url, payload) => app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });

  const idle = working(db, project, { status: 'idle' });
  assert.equal((await send('POST', `/api/subtasks/${idle.subtaskId}/done`)).statusCode, 200);
  assert.equal(
    db.connection.prepare('SELECT status FROM task_subtasks WHERE id = ?').get(idle.subtaskId).status,
    'done',
  );
  assert.equal((await send('POST', `/api/subtasks/${idle.subtaskId}/done`)).statusCode, 409);
  assert.equal((await send('POST', '/api/subtasks/inconnue/done')).statusCode, 404);

  const cancelled = working(db, project);
  const cancel = await send('POST', `/api/task-runs/${cancelled.runId}/cancel`);
  assert.equal(cancel.statusCode, 200);
  assert.equal(cancel.json().run.status, 'cancelled');
  assert.equal(db.getTask(cancelled.task.id).automation, 'manual');
  assert.equal((await send('POST', `/api/task-runs/${cancelled.runId}/cancel`)).statusCode, 409);

  const waiting = working(db, project, { status: 'exited', runStatus: 'to-validate', subtaskStatus: 'done' });
  const validate = await send('POST', `/api/task-runs/${waiting.runId}/validate`);
  assert.equal(validate.statusCode, 200);
  assert.equal(validate.json().done, false);
  assert.match(validate.json().reason, /copie de la tâche est introuvable/);
  assert.equal(validate.json().run.status, 'to-validate', 'nothing is forced');
  assert.equal((await send('POST', `/api/task-runs/${cancelled.runId}/validate`)).statusCode, 409);
  assert.equal((await send('POST', '/api/task-runs/inconnue/retry')).statusCode, 404);
});

test('[SPEC-PL-7] « Réessayer » tries the held update of a copy again, and the list of the integrations names what holds it', async (t) => {
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  const retry = (id) => app.inject({ method: 'POST', url: `/api/task-runs/${id}/retry-update` });
  const { task, runId } = working(db, project, { status: 'exited', subtaskStatus: 'done' });
  const listed = async () =>
    (await app.inject('/api/integrations')).json().integrations.find((entry) => entry.taskId === task.id);
  assert.equal(await listed(), undefined, 'a run at work holds nothing');
  assert.equal((await retry(runId)).statusCode, 409);
  assert.equal((await retry('inconnue')).statusCode, 404);

  const hold = { status: 'blocked', kind: 'git', head: null, fingerprint: null };
  db.connection
    .prepare('UPDATE task_runs SET copy_update = ?, reason = ? WHERE id = ?')
    .run(JSON.stringify(hold), 'fatal: bad object', runId);
  const before = await listed();
  assert.deepEqual(
    [before.run.status, before.run.update, before.copy],
    ['active', { state: 'blocked', kind: 'git', reason: 'fatal: bad object' }, null],
  );
  const answer = await retry(runId);
  assert.equal(answer.statusCode, 200, answer.body);
  assert.equal(answer.json().reason, 'La copie de la tâche est introuvable.');
  assert.equal(answer.json().run.copyUpdate.kind, 'missing', 'tried again: the reason is that of now');
  assert.deepEqual((await listed()).run.update, {
    state: 'blocked',
    kind: 'missing',
    reason: 'La copie de la tâche est introuvable.',
  });
});

test('deleting a task deletes the closed sessions of its sub-tasks and leaves the one still at work', async (t) => {
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  const send = (method, url) => app.inject({ method, url });

  const closed = working(db, project, { status: 'exited', runStatus: 'done', subtaskStatus: 'done' });
  const live = working(db, project, { status: 'running' });
  assert.equal((await send('DELETE', `/api/tasks/${closed.task.id}`)).statusCode, 204);
  assert.equal(db.getSession(closed.session.id), null, 'closed session deleted with its task');
  assert.equal((await send('DELETE', `/api/tasks/${live.task.id}`)).statusCode, 204);
  assert.notEqual(db.getSession(live.session.id), null, 'a session at work is not deleted');
  assert.equal((await send('DELETE', '/api/tasks/inconnue')).statusCode, 404);

  const completed = working(db, project, { status: 'exited', runStatus: 'done', subtaskStatus: 'done' });
  db.updateTask(completed.task.id, { status: 'done', sessionId: null });
  assert.equal((await send('DELETE', `/api/projects/${project.id}/backlog/completed`)).statusCode, 200);
  assert.equal(db.getSession(completed.session.id), null);
});

test('[SPEC-UI-3] deleting a task deletes its sessions whose turn is over, and a protected one refuses it all', async (t) => {
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  const remove = (task) => app.inject({ method: 'DELETE', url: `/api/tasks/${task.id}` });

  const over = working(db, project, { status: 'idle', runStatus: 'failed' });
  db.updateSession(over.session.id, { attention: true, attentionReason: 'Tour terminé' });
  // The follow-up the agent left open stops a deletion by hand, not the one of its task ([SPEC-PL-7]).
  db.connection
    .prepare(
      "INSERT INTO session_tasks (id, session_id, title, status, created_at, updated_at) VALUES ('st', ?, 'Reste', 'todo', 0, 0)",
    )
    .run(over.session.id);
  const response = await remove(over.task);
  assert.equal(response.statusCode, 204, response.body);
  assert.equal(db.getTask(over.task.id), null);
  assert.equal(db.getSession(over.session.id), null, 'nothing is left to answer');

  const silent = working(db, project, { status: 'idle' });
  db.updateSession(silent.session.id, { attentionReason: 'Inactif (heuristique)' });
  assert.equal((await remove(silent.task)).statusCode, 204);
  assert.notEqual(db.getSession(silent.session.id), null, 'a quiet screen does not prove that the work is over');

  const kept = working(db, project, { status: 'idle' });
  db.updateSession(kept.session.id, { attentionReason: 'Tour terminé' });
  db.setSessionProtected(kept.session.id, true);
  const refused = await remove(kept.task);
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /protégée/);
  assert.notEqual(db.getTask(kept.task.id), null, 'nothing is deleted');
});

test('a session asked to delete the task it works on deletes it, never one another agent is working on', async (t) => {
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  const remove = (session, task) =>
    app.inject({
      method: 'DELETE',
      url: `/api/backlog/${session.id}/tasks/${task.id}`,
      headers: { 'x-cerebro-token': 'token' },
    });

  const own = working(db, project, { status: 'running' });
  const busy = working(db, project, { status: 'running' });
  const over = working(db, project, { status: 'idle', runStatus: 'failed' });
  db.updateSession(over.session.id, { attentionReason: 'Tour terminé' });

  const refused = await remove(own.session, busy.task);
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /Une autre session travaille sur cette tâche/);
  assert.notEqual(db.getTask(busy.task.id), null);

  const other = await remove(own.session, over.task);
  assert.equal(other.statusCode, 204, other.body);
  assert.equal(db.getTask(over.task.id), null);
  assert.equal(db.getSession(over.session.id), null);

  // Whatever the state Cerebro reads on its screen, the session that deletes its own task is the one answering.
  db.updateSession(own.session.id, { status: 'waiting' });
  const mine = await remove(own.session, own.task);
  assert.equal(mine.statusCode, 204, mine.body);
  assert.equal(db.getTask(own.task.id), null);
  assert.notEqual(db.getSession(own.session.id), null, 'its conversation goes on');
});

test('[SPEC-PL-9] a sub-task session that asks keeps its question, the owner answers it, a hand-typed prompt settles it', async (t) => {
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  const asked = working(db, project, { status: 'running' });
  const send = (method, url, payload, headers = {}) => app.inject({ method, url, payload, headers });
  const ask = (session, text) =>
    send('POST', `/api/notify/${session.id}`, { kind: 'ask', text }, { 'x-cerebro-token': 'token' });
  const questions = (taskId) =>
    db.connection.prepare("SELECT * FROM task_questions WHERE task_id = ? AND kind = 'session'").all(taskId);

  // Slack is not configured in this test: the question is kept, and [SPEC-PL-18] the agent is told it is registered.
  const kept = await ask(asked.session, 'Quel format ?');
  assert.equal(kept.statusCode, 200, kept.body);
  assert.deepEqual(kept.json(), { ok: true, registered: true });
  const [question] = questions(asked.task.id);
  assert.equal(question.status, 'open');
  assert.equal(question.session_id, asked.session.id);
  assert.equal(question.text, 'Quel format ?');
  assert.equal(db.connection.prepare('SELECT status FROM task_runs WHERE id = ?').get(asked.runId).status, 'active');
  const listed = (await send('GET', '/api/task-questions?status=open')).json();
  assert.ok(
    listed.some((entry) => entry.question.id === question.id),
    'the question is in the open ones',
  );

  const blank = await send('POST', `/api/task-questions/${question.id}/answer`, { answer: '  ' });
  assert.equal(blank.statusCode, 400);
  const answered = await send('POST', `/api/task-questions/${question.id}/answer`, { answer: 'CSV' });
  assert.equal(answered.statusCode, 200);
  assert.equal(answered.json().question.status, 'answered');
  assert.equal(answered.json().question.answer, 'CSV');
  assert.equal(answered.json().question.deliveredAt, null, 'not typed by the route: the scheduler does it');
  assert.equal((await send('POST', `/api/task-questions/${question.id}/answer`, { answer: 'JSON' })).statusCode, 409);

  // A session that works on no sub-task keeps no question.
  const plain = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'À la main',
      status: 'running',
      agentSessionId: 'fake',
    },
    'token',
  );
  const refused = await ask(plain, 'Autre question ?');
  assert.equal(refused.statusCode, 503, 'outside a sub-task, no Slack still fails');
  assert.match(refused.json().error, /Slack n'est pas configuré/);
  const plainNote = await send(
    'POST',
    `/api/notify/${asked.session.id}`,
    { kind: 'notify', text: 'Contexte' },
    { 'x-cerebro-token': 'token' },
  );
  assert.equal(plainNote.statusCode, 503, 'a plain message of a sub-task session still needs Slack');
  assert.equal(
    db.connection.prepare('SELECT count(*) AS n FROM task_questions WHERE session_id = ?').get(plain.id).n,
    0,
  );

  // The prompt typed by hand in the session (UserPromptSubmit) settles an open question, text-less.
  const second = working(db, project, { status: 'running' });
  await ask(second.session, 'Un nom ?');
  const hook = await send(
    'POST',
    `/api/hook/${second.session.id}`,
    { agent: 'claude', event: 'UserPromptSubmit', payload: {} },
    { 'x-cerebro-token': 'token' },
  );
  assert.equal(hook.statusCode, 204);
  const [settled] = questions(second.task.id);
  assert.equal(settled.status, 'answered');
  assert.equal(settled.answer, null);
  assert.notEqual(settled.delivered_at, null);
});
