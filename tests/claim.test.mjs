import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

const root = mkdtempSync(join(os.tmpdir(), 'cerebro-claim-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { TopicStore } = await import('../server/topic-store.ts');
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

async function withProject(fn) {
  const app = await buildServer();
  const db = new CerebroDatabase();
  try {
    const project = db.createProject('Projet', root);
    const other = db.createProject('Autre', root);
    const makeSession = (token, status = 'idle') =>
      db.createSession(
        {
          id: randomUUID(),
          projectId: project.id,
          agent: 'claude',
          mode: 'auto',
          model: null,
          effort: null,
          prompt: 'travail',
          title: 'Session',
          status,
          agentSessionId: 'fake',
        },
        token,
      );
    const session = makeSession('token');
    const send = (method, path, payload, s = session, token = 'token') =>
      app.inject({
        method,
        url: `/api/backlog/${s.id}${path}`,
        headers: { 'x-cerebro-token': token },
        ...(payload === undefined ? {} : { payload }),
      });
    await fn({ app, db, project, other, session, send, makeSession });
  } finally {
    db.close();
    await app.close();
  }
}

test('une session rattache des tâches existantes, qu’elle peut ensuite clore', () =>
  withProject(async ({ db, project, session, send }) => {
    const a = db.createTask(project.id, 'Déjà commencée', null);
    const b = db.createTask(project.id, 'Autre', null);
    const res = await send('POST', '/claim', { ids: [a.id] });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(
      res.json().claimed.map((t) => t.id),
      [a.id],
    );
    assert.equal(db.getTask(a.id).status, 'started');
    // [SPEC-PL-4] A task attached to a session by hand leaves the automation.
    assert.equal(db.getTask(a.id).automation, 'manual');
    assert.equal(db.getTask(b.id).automation, 'auto');
    assert.equal(db.getTask(a.id).sessionId, session.id);
    assert.equal(db.getTask(b.id).status, 'todo');

    // Idempotent, et la tâche rattachée se clôt comme une tâche lancée depuis le backlog.
    const again = (await send('POST', '/claim', { ids: [a.id] })).json();
    assert.deepEqual(again.claimed, []);
    assert.deepEqual(again.already, [a.id]);
    assert.equal((await send('POST', `/tasks/${a.id}/done`, {})).statusCode, 200);
    assert.equal(db.getTask(a.id).status, 'done');
  }));

test('rattacher un epic prend ses tâches ouvertes et laisse les terminées', () =>
  withProject(async ({ db, project, session, send }) => {
    const epic = db.createEpic(project.id, 'Chantier', '', null);
    const open = db.createTask(project.id, 'Ouverte', null, epic.id);
    const finished = db.updateTask(db.createTask(project.id, 'Finie', null, epic.id).id, { status: 'done' });
    const outside = db.createTask(project.id, 'Hors epic', null);
    const res = await send('POST', '/claim', { ids: [epic.id] });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(
      res.json().claimed.map((t) => t.id),
      [open.id],
    );
    assert.equal(db.getTask(open.id).sessionId, session.id);
    assert.equal(db.getTask(finished.id).sessionId, null);
    assert.equal(db.getTask(outside.id).status, 'todo');
    // Plus rien d'ouvert à rattacher dans cet epic.
    const empty = await send('POST', '/claim', { ids: [epic.id] });
    assert.equal(empty.statusCode, 200);
    assert.deepEqual(empty.json().already, [open.id]);
  }));

test('un rattachement refusé n’en rattache aucun et dit pourquoi', () =>
  withProject(async ({ db, project, other, send, makeSession }) => {
    const free = db.createTask(project.id, 'Libre', null);
    const foreign = db.createTask(other.id, 'D’un autre projet', null);
    const finished = db.updateTask(db.createTask(project.id, 'Finie', null).id, { status: 'done' });
    const command = db.createTask(project.id, 'Commande', null, null, {
      type: 'command',
      commandId: 'x',
      completion: 'manual',
    });
    const copied = db.createTask(project.id, 'Déjà déléguée', null);
    db.createTask(other.id, 'Copie', null, null, { type: 'llm' }, copied.id);
    const busy = db.createTask(project.id, 'Prise ailleurs', null);
    const live = makeSession('t2', 'running');
    db.updateTask(busy.id, { status: 'started', sessionId: live.id });

    for (const [task, status, reason] of [
      [foreign, 404, /Introuvable/],
      [finished, 409, /terminée/],
      [command, 409, /commande/i],
      [copied, 409, /autre projet/],
      [busy, 409, /autre session/],
    ]) {
      const res = await send('POST', '/claim', { ids: [free.id, task.id] });
      assert.equal(res.statusCode, status, task.text);
      assert.match(res.json().error, reason);
      assert.equal(db.getTask(free.id).status, 'todo', `${task.text} : rien n'est rattaché`);
    }
    assert.equal((await send('POST', '/claim', { ids: [] })).statusCode, 400);
    assert.equal((await send('POST', '/claim', { ids: ['inconnu'] })).statusCode, 404);
    assert.equal((await send('POST', '/claim', { ids: [free.id] }, undefined, 'mauvais')).statusCode >= 400, true);
  }));

test('la tâche d’une session arrêtée peut être reprise', () =>
  withProject(async ({ db, project, session, send, makeSession }) => {
    const task = db.createTask(project.id, 'Abandonnée', null);
    const old = makeSession('t3', 'exited');
    db.updateTask(task.id, { status: 'started', sessionId: old.id });
    assert.equal((await send('POST', '/claim', { ids: [task.id] })).statusCode, 200);
    assert.equal(db.getTask(task.id).sessionId, session.id);
  }));

test('rendre au backlog une tâche rattachée par erreur', () =>
  withProject(async ({ db, project, session, send, makeSession }) => {
    const epic = db.createEpic(project.id, 'E', '', null);
    const mine = db.createTask(project.id, 'À rendre', null, epic.id);
    const other = makeSession('t4', 'running');
    const theirs = db.updateTask(db.createTask(project.id, 'À un autre', null).id, {
      status: 'started',
      sessionId: other.id,
    });
    await send('POST', '/claim', { ids: [epic.id] });
    assert.equal(db.getTask(mine.id).sessionId, session.id);

    assert.equal((await send('POST', '/release', { ids: [theirs.id] })).statusCode, 409);
    assert.equal(db.getTask(theirs.id).sessionId, other.id);
    const res = await send('POST', '/release', { ids: [epic.id] });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(
      res.json().released.map((t) => t.id),
      [mine.id],
    );
    assert.equal(db.getTask(mine.id).status, 'todo');
    assert.equal(db.getTask(mine.id).sessionId, null);
  }));

test('une tâche rendue au backlog repart dans l’automatisation, sans rang manuel, et revient dans la file du Pipeline', () =>
  withProject(async ({ app, db, project, session, send }) => {
    // [SPEC-PL-4] A task of the queue: analysed, validated, with a sub-task to do, and a rank given by hand.
    const task = db.createTask(project.id, 'Tâche de la file', null);
    db.connection
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at) VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
      )
      .run(randomUUID(), task.id);
    db.connection
      .prepare(
        `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
         VALUES (?, ?, 1, 'Étape 1', 'Détail', 'Critère', 0.95, 'todo', 1, 1)`,
      )
      .run(randomUUID(), task.id);
    db.updateTask(task.id, { validatedAt: 1, queueRank: 3 });
    const queue = async () =>
      (await app.inject({ method: 'GET', url: '/api/pipeline' })).json().columns.queue.map((card) => card.taskId);
    assert.deepEqual(await queue(), [task.id], 'the task waits in the queue');

    await send('POST', '/claim', { ids: [task.id] });
    const held = db.getTask(task.id);
    assert.deepEqual([held.status, held.sessionId, held.automation], ['started', session.id, 'manual']);
    assert.deepEqual(await queue(), [], 'held by a session, the task leaves the queue');

    assert.equal((await send('POST', '/release', { ids: [task.id] })).statusCode, 200);
    const back = db.getTask(task.id);
    assert.equal(back.status, 'todo');
    assert.equal(back.sessionId, null);
    assert.equal(back.automation, 'auto', 'a task given back is in the automation again');
    assert.equal(back.queueRank, null, 'and without the rank it was given by hand');
    assert.notEqual(back.validatedAt, null, 'its validation is kept: the usual rules decide');
    assert.deepEqual(await queue(), [task.id], 'it is in GET /api/pipeline again');
  }));

test('l’interface rattache une tâche à une session active, sans jeton, et refuse une session arrêtée', () =>
  withProject(async ({ app, db, project, session, makeSession }) => {
    const task = db.createTask(project.id, 'Commencée dans la session', null);
    const ui = (s) => app.inject({ method: 'POST', url: `/api/sessions/${s.id}/claim`, payload: { ids: [task.id] } });
    const res = await ui(session);
    assert.equal(res.statusCode, 200);
    assert.equal(db.getTask(task.id).status, 'started');
    assert.equal(db.getTask(task.id).sessionId, session.id);
    // Sans processus vivant, le message ne peut pas être tapé : la réponse le dit.
    assert.equal(res.json().notified, false);
    const subtasks = (await app.inject({ method: 'GET', url: `/api/sessions/${session.id}/tasks` })).json();
    assert.deepEqual(
      subtasks.map((t) => [t.title, t.status, t.note.includes(task.id)]),
      [['Commencée dans la session', 'todo', true]],
    );

    const waiting = makeSession('token-attente', 'waiting');
    const asked = db.createTask(project.id, 'Pendant une question', null);
    const blocked = await app.inject({
      method: 'POST',
      url: `/api/sessions/${waiting.id}/claim`,
      payload: { ids: [asked.id] },
    });
    assert.equal(blocked.statusCode, 409);
    assert.equal(db.getTask(asked.id).status, 'todo');

    const other = db.createTask(project.id, 'Autre', null);
    const exited = makeSession('token-arrêtée', 'exited');
    const refused = await app.inject({
      method: 'POST',
      url: `/api/sessions/${exited.id}/claim`,
      payload: { ids: [other.id] },
    });
    assert.equal(refused.statusCode, 409);
    assert.equal(db.getTask(other.id).status, 'todo');

    const missing = await app.inject({
      method: 'POST',
      url: `/api/sessions/${randomUUID()}/claim`,
      payload: { ids: [other.id] },
    });
    assert.equal(missing.statusCode, 404);
  }));

test('le message tapé à l’agent tient sur une ligne et donne l’identifiant à clore', async () => {
  const { claimMessage } = await import('../server/claim-routes.ts');
  const message = claimMessage({ id: 'abc', text: 'Titre\n\n- point 1\n- point 2\n' });
  assert.equal(message.includes('\n'), false);
  assert.match(message, /« Titre · - point 1 · - point 2 »/);
  assert.match(
    message,
    /`cerebro_backlog` avec `action: "done"` et `id: "abc"` \(sans cet outil : cerebro-backlog --done abc\)/,
  );
});

// [SPEC-TP-5] A session that takes a task linked to topics follows them, with nothing received yet.
test('la session qui rattache une tâche liée à des topics les suit, depuis l’agent comme depuis l’interface', () =>
  withProject(async ({ app, db, project, session, send, makeSession }) => {
    const store = new TopicStore(db);
    const linked = db.createTask(project.id, 'Liée', null);
    const free = db.createTask(project.id, 'Libre', null);
    const topic = store.createTopic({ title: 'Migration', sources: [{ kind: 'task', ref: linked.id }] });
    const archived = store.createTopic({ title: 'Rangé', sources: [{ kind: 'task', ref: linked.id }] });
    store.updateTopic(archived.id, { status: 'archived' });
    const unrelated = store.createTopic({ title: 'Autre', sources: [{ kind: 'branch', ref: linked.id }] });

    await send('POST', '/claim', { ids: [free.id] });
    assert.deepEqual(store.subscribersOf(topic.id), [], 'a task with no topic follows none');

    const refused = await send('POST', '/claim', { ids: [linked.id, 'absente'] });
    assert.equal(refused.statusCode >= 400, true);
    assert.deepEqual(store.subscribersOf(topic.id), [], 'a refused claim follows nothing');

    assert.equal((await send('POST', '/claim', { ids: [linked.id] })).statusCode, 200);
    assert.deepEqual(
      store.subscribersOf(topic.id).map((entry) => [entry.sessionId, entry.lastVersion]),
      [[session.id, 0]],
    );
    assert.deepEqual(store.subscribersOf(archived.id), []);
    assert.deepEqual(store.subscribersOf(unrelated.id), []);

    const other = makeSession('token-ui');
    const second = db.createTask(project.id, 'Liée aussi', null);
    const more = store.createTopic({ title: 'Agenda', sources: [{ kind: 'task', ref: second.id }] });
    const ui = await app.inject({
      method: 'POST',
      url: `/api/sessions/${other.id}/claim`,
      payload: { ids: [second.id] },
    });
    assert.equal(ui.statusCode, 200);
    assert.deepEqual(
      store.subscribersOf(more.id).map((entry) => entry.sessionId),
      [other.id],
    );
  }));
