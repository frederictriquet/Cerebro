import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

const root = mkdtempSync(join(os.tmpdir(), 'cerebro-dependencies-'));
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

// [SPEC-DP-2] Two projects of the machine, and a third one to delegate to: a task may wait for a task of another project.
async function withProjects(fn) {
  const app = await buildServer();
  const db = new CerebroDatabase();
  try {
    const atelier = db.createProject('Atelier', root);
    const labo = db.createProject('Labo', root);
    const serre = db.createProject('Serre', root);
    const send = (method, url, payload) => app.inject({ method, url, payload });
    await fn({ app, db, atelier, labo, serre, send });
  } finally {
    db.close();
    await app.close();
  }
}

// What `cerebro-backlog` sends: the token of a session of `project`.
function asSession(app, db, project) {
  const session = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: 'travail',
      title: `Session ${project.name}`,
      status: 'idle',
      agentSessionId: 'fake',
    },
    'token',
  );
  return (method, path, payload) =>
    app.inject({
      method,
      url: `/api/backlog/${session.id}${path}`,
      headers: { 'x-cerebro-token': 'token' },
      ...(payload === undefined ? {} : { payload }),
    });
}

test('PATCH /api/tasks/:id accepts a dependency on a task of another project of the machine', () =>
  withProjects(async ({ db, atelier, labo, send }) => {
    const mine = db.createTask(atelier.id, 'Pétrir la pâte', null);
    const theirs = db.createTask(labo.id, 'Régler le four', null);
    const response = await send('PATCH', `/api/tasks/${mine.id}`, { dependsOn: [theirs.id] });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().dependsOn, [theirs.id]);
    assert.deepEqual(db.getTask(mine.id).dependsOn, [theirs.id]);
    assert.deepEqual(db.getTask(theirs.id).dependsOn, [], 'the task of the other project is not touched');
  }));

test('PATCH refuses an unknown task, the task itself and a cycle, and a cycle across projects names where to look', () =>
  withProjects(async ({ db, atelier, labo, send }) => {
    const petrir = db.createTask(atelier.id, 'Pétrir la pâte', null);
    const cuire = db.createTask(atelier.id, 'Cuire les pains', null);
    const four = db.createTask(labo.id, 'Régler le four', null);
    const patch = (task, dependsOn) => send('PATCH', `/api/tasks/${task.id}`, { dependsOn });

    const unknown = await patch(petrir, ['inconnue']);
    assert.equal(unknown.statusCode, 400);
    assert.equal(unknown.json().error, 'Dépendance introuvable sur cette machine');
    const itself = await patch(petrir, [petrir.id]);
    assert.equal(itself.statusCode, 400);
    assert.equal(itself.json().error, "Une tâche ne peut pas dépendre d'elle-même");
    const notAList = await patch(petrir, 'pas une liste');
    assert.equal(notAList.statusCode, 400);
    assert.equal(notAList.json().error, "dependsOn doit être une liste d'identifiants");

    // A cycle inside one project keeps its short message.
    assert.equal((await patch(cuire, [petrir.id])).statusCode, 200);
    const inside = await patch(petrir, [cuire.id]);
    assert.equal(inside.statusCode, 400);
    assert.equal(inside.json().error, 'Cette dépendance créerait un cycle');
    db.setTaskDependencies(cuire.id, []);

    // Across two projects: the task that already waits for this one is named with its project.
    assert.equal((await patch(petrir, [four.id])).statusCode, 200);
    const across = await patch(four, [petrir.id]);
    assert.equal(across.statusCode, 400);
    assert.equal(
      across.json().error,
      'Cette dépendance créerait un cycle : « Pétrir la pâte » (projet Atelier) dépend déjà de cette tâche',
    );
    assert.deepEqual(db.getTask(four.id).dependsOn, [], 'nothing is saved');

    // Through a chain: the dependency and every task between it and this one are named.
    db.setTaskDependencies(petrir.id, []);
    db.setTaskDependencies(cuire.id, [four.id]);
    db.setTaskDependencies(four.id, [petrir.id]);
    const chain = await patch(petrir, [cuire.id]);
    assert.equal(chain.statusCode, 400);
    assert.equal(
      chain.json().error,
      'Cette dépendance créerait un cycle : « Cuire les pains » (projet Atelier) dépend déjà de cette tâche, par « Régler le four » (projet Labo)',
    );
  }));

test('a long chain is named in part: four tasks at most, then an ellipsis', () =>
  withProjects(async ({ db, atelier, labo, send }) => {
    const tasks = [atelier, labo, atelier, labo, atelier, labo].map((project, index) =>
      db.createTask(project.id, `Maillon ${index + 1}`, null),
    );
    // Maillon 1 waits for 2, which waits for 3 ... 6, which waits for the last one: the edited task.
    const edited = db.createTask(atelier.id, 'Tâche modifiée', null);
    for (let index = 0; index < tasks.length; index += 1) {
      db.setTaskDependencies(tasks[index].id, [index + 1 < tasks.length ? tasks[index + 1].id : edited.id]);
    }
    const response = await send('PATCH', `/api/tasks/${edited.id}`, { dependsOn: [tasks[0].id] });
    assert.equal(response.statusCode, 400);
    assert.equal(
      response.json().error,
      'Cette dépendance créerait un cycle : « Maillon 1 » (projet Atelier) dépend déjà de cette tâche, par « Maillon 2 » (projet Labo), « Maillon 3 » (projet Atelier), « Maillon 4 » (projet Labo), …',
    );
  }));

test('a long first line of a task is cut in the message of a cycle', () =>
  withProjects(async ({ db, atelier, labo, send }) => {
    const long = `${'Très long titre '.repeat(6)}\nSeconde ligne`;
    const theirs = db.createTask(labo.id, long, null);
    const mine = db.createTask(atelier.id, 'Courte', null);
    db.setTaskDependencies(theirs.id, [mine.id]);
    const response = await send('PATCH', `/api/tasks/${mine.id}`, { dependsOn: [theirs.id] });
    assert.equal(response.statusCode, 400);
    const message = response.json().error;
    assert.ok(message.includes('« Très long titre Très long titre Très long titre T… » (projet Labo)'), message);
    assert.ok(!message.includes('Seconde ligne'), message);
  }));

test('cerebro-backlog --depends accepts a task of another project and refuses a cycle across two projects', () =>
  withProjects(async ({ app, db, atelier, labo }) => {
    const send = asSession(app, db, atelier);
    const mine = db.createTask(atelier.id, 'Pétrir la pâte', null);
    const theirs = db.createTask(labo.id, 'Régler le four', null);
    const accepted = await send('PATCH', `/tasks/${mine.id}`, { dependsOn: [theirs.id] });
    assert.equal(accepted.statusCode, 200);
    assert.deepEqual(accepted.json().dependsOn, [theirs.id]);
    assert.deepEqual(db.getTask(theirs.id).dependsOn, []);

    const unknown = await send('PATCH', `/tasks/${mine.id}`, { dependsOn: ['inconnue'] });
    assert.equal(unknown.statusCode, 400);
    assert.equal(unknown.json().error, 'Dépendance introuvable sur cette machine');

    // The other project's task already waits for this one: the session cannot close the loop.
    const loop = db.createTask(atelier.id, 'Cuire les pains', null);
    const away = db.createTask(labo.id, 'Nettoyer le four', null);
    db.setTaskDependencies(away.id, [loop.id]);
    const refused = await send('PATCH', `/tasks/${loop.id}`, { dependsOn: [away.id] });
    assert.equal(refused.statusCode, 400);
    assert.match(refused.json().error, /^Cette dépendance créerait un cycle : « Nettoyer le four » \(projet Labo\)/);
    assert.deepEqual(db.getTask(loop.id).dependsOn, []);

    // The task to edit stays one of the session's project.
    assert.equal((await send('PATCH', `/tasks/${theirs.id}`, { dependsOn: [mine.id] })).statusCode, 404);
  }));

test('the add route accepts after: on a task of another project and refuses an unknown identifier', () =>
  withProjects(async ({ app, db, atelier, labo }) => {
    const send = asSession(app, db, atelier);
    const theirs = db.createTask(labo.id, 'Régler le four', null);
    const added = await send('POST', '', { tasks: ['Première', { text: 'Seconde', dependsOn: [1, theirs.id] }] });
    assert.equal(added.statusCode, 201);
    const { tasks } = added.json();
    assert.deepEqual(tasks[1].dependsOn, [tasks[0].id, theirs.id]);
    assert.ok(tasks.every((task) => db.getTask(task.id).projectId === atelier.id));

    const unknown = await send('POST', '', { tasks: [{ text: 'x', dependsOn: ['inconnue'] }] });
    assert.equal(unknown.statusCode, 400);
    assert.match(unknown.json().error, /identifiant d'une tâche de cette machine/);
  }));

test('deleting the project of a prerequisite removes the dependency', () =>
  withProjects(async ({ db, atelier, labo, send }) => {
    const mine = db.createTask(atelier.id, 'Pétrir la pâte', null);
    const theirs = db.createTask(labo.id, 'Régler le four', null);
    assert.equal((await send('PATCH', `/api/tasks/${mine.id}`, { dependsOn: [theirs.id] })).statusCode, 200);
    assert.equal((await send('DELETE', `/api/projects/${labo.id}`)).statusCode, 204);
    assert.deepEqual(db.getTask(mine.id).dependsOn, []);
    const listed = (await send('GET', '/api/tasks')).json();
    assert.deepEqual(listed.find((task) => task.id === mine.id).dependsOn, []);
  }));

test('a task whose prerequisite lives in another project is neither started nor delegated until it is done', () =>
  withProjects(async ({ db, atelier, labo, serre, send }) => {
    const mine = db.createTask(atelier.id, 'Pétrir la pâte', null);
    const theirs = db.createTask(labo.id, 'Régler le four', null);
    db.setTaskDependencies(mine.id, [theirs.id]);

    const started = await send('POST', `/api/tasks/${mine.id}/start`, {});
    assert.equal(started.statusCode, 409);
    assert.match(started.json().error, /bloquée/);
    const refused = await send('POST', `/api/tasks/${mine.id}/delegate`, { projectId: serre.id });
    assert.equal(refused.statusCode, 409);
    assert.match(refused.json().error, /dépendances ouvertes/);

    db.updateTask(theirs.id, { status: 'done' });
    const delegated = await send('POST', `/api/tasks/${mine.id}/delegate`, { projectId: serre.id });
    assert.equal(delegated.statusCode, 201);
    assert.equal(delegated.json().projectId, serre.id);
  }));

test('a command task waits for a prerequisite of another project too', () =>
  withProjects(async ({ db, atelier, labo, send }) => {
    const command = {
      type: 'command',
      commandId: 'absente',
      completion: 'manual',
    };
    const mine = db.createTask(atelier.id, 'Lancer la fournée', null, null, command);
    const theirs = db.createTask(labo.id, 'Régler le four', null);
    db.setTaskDependencies(mine.id, [theirs.id]);
    const started = await send('POST', `/api/tasks/${mine.id}/start`, {});
    assert.equal(started.statusCode, 409);
    assert.match(started.json().error, /bloquée/);
  }));
