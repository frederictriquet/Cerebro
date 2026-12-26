import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, mock, test } from 'node:test';
import { promisify } from 'node:util';

const root = mkdtempSync(join(tmpdir(), 'cerebro-session-tasks-'));
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CEREBRO_BIND_TOKEN = 'browser-token';
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
const { CerebroDatabase, SessionProtectionError } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { buildAgentCommand } = await import('../server/agents.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
mock.method(SessionManager.prototype, 'launch', async () => {
  throw new Error('No agent should be started');
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

test('session tasks: CRUD, validation, authentication, persistence and lifecycle isolation', async () => {
  let app = await buildServer();
  let db = new CerebroDatabase();
  const project = db.createProject('Session tasks', root);
  for (const id of ['first', 'second']) {
    db.createSession(
      {
        id,
        projectId: project.id,
        agent: 'codex',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: id,
        status: 'exited',
        agentSessionId: id,
      },
      `${id}-token`,
    );
  }
  const send = (method, url, payload, headers = { 'x-cerebro-token': 'first-token' }) =>
    app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  const base = '/api/session-tasks/first';
  const browser = '/api/sessions/first/tasks';
  const auth = { authorization: 'Bearer browser-token' };
  try {
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      const url = ['PATCH', 'DELETE'].includes(method) ? `${base}/missing` : base;
      for (const headers of [{}, { 'x-cerebro-token': 'second-token' }, auth]) {
        assert.equal(
          (await send(method, url, method === 'POST' || method === 'PATCH' ? { title: 'No' } : undefined, headers))
            .statusCode,
          403,
        );
      }
    }
    assert.equal((await send('GET', browser)).statusCode, 401, 'session token is not browser authentication');
    assert.equal((await send('GET', '/api/sessions/missing/tasks', undefined, auth)).statusCode, 404);
    assert.deepEqual((await send('GET', base)).json(), []);
    for (const payload of [
      {},
      [],
      { title: '' },
      { title: ' ' },
      { title: 'x'.repeat(501) },
      { title: 'x', note: null },
      { title: 'x', note: 'x'.repeat(10001) },
      { title: 'x', status: 'started' },
      { title: 'x', sessionId: 'second' },
    ]) {
      assert.equal((await send('POST', base, payload)).statusCode, 400, JSON.stringify(payload).slice(0, 80));
    }
    let response = await send('POST', base, {
      title: '  Vérifier les cas limites  ',
      note: 'évaluation\nà poursuivre',
    });
    assert.equal(response.statusCode, 201);
    const first = response.json(),
      item = `${base}/${first.id}`;
    assert.equal(first.title, 'Vérifier les cas limites');
    assert.equal(first.status, 'todo');
    assert.equal(first.sessionId, 'first');
    assert.equal((await send('GET', item)).json().note, 'évaluation\nà poursuivre');
    assert.deepEqual((await send('GET', browser, undefined, auth)).json(), [first]);
    assert.equal((await send('GET', `${browser}/${first.id}`, undefined, auth)).json().id, first.id);
    for (const method of ['GET', 'PATCH', 'DELETE']) {
      assert.equal(
        (
          await send(
            method,
            `/api/session-tasks/second/${first.id}`,
            method === 'PATCH' ? { title: 'Hijack' } : undefined,
            { 'x-cerebro-token': 'second-token' },
          )
        ).statusCode,
        404,
      );
    }
    for (const payload of [
      {},
      { status: null },
      { status: 'unknown' },
      { title: 12 },
      { note: false },
      { id: 'replace' },
      { title: ' ' },
    ]) {
      assert.equal((await send('PATCH', item, payload)).statusCode, 400);
    }
    for (const status of ['in_progress', 'blocked', 'done', 'cancelled', 'todo']) {
      response = await send('PATCH', item, { status });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().status, status);
      assert.equal(response.json().note, first.note, 'partial updates preserve other fields');
    }
    response = await send(
      'PATCH',
      `${browser}/${first.id}`,
      { title: 'Vérification terminée', status: 'done', note: 'Tests passés' },
      auth,
    );
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().createdAt, first.createdAt);
    const second = (
      await send('POST', browser, { title: 'Objectif abandonné', status: 'cancelled', note: 'Hors périmètre' }, auth)
    ).json();
    const third = (await send('POST', base, { title: 'Encore à faire' })).json();
    db.updateSession('first', { status: 'idle' });
    db.updateSession('first', { status: 'exited' });
    const expected = (await send('GET', base)).json();
    assert.deepEqual(
      expected.map((task) => task.id),
      [first.id, second.id, third.id],
    );
    assert.deepEqual(
      expected.map((task) => task.status),
      ['done', 'cancelled', 'todo'],
      'session lifecycle does not complete tasks',
    );
    assert.deepEqual(db.listTasks(), [], 'project backlog is independent');
    assert.deepEqual(db.listEpics(), []);
    db.close();
    await app.close();
    app = await buildServer();
    db = new CerebroDatabase();
    assert.deepEqual((await send('GET', base)).json(), expected, 'all tasks survive restart, including completed ones');
    assert.equal((await send('PATCH', item, { note: '' })).json().note, '');
    assert.equal((await send('DELETE', `${browser}/${second.id}`, undefined, auth)).statusCode, 204);
    assert.equal((await send('DELETE', item)).statusCode, 204);
    assert.equal((await send('GET', item)).statusCode, 404);
    assert.equal((await send('DELETE', item)).statusCode, 404);
    const refused = await send('DELETE', '/api/sessions/first', undefined, auth);
    assert.equal(refused.statusCode, 409, 'an unfinished subtask forbids deleting the session');
    assert.match(refused.json().error, /1 sous-tâche non terminée/);
    assert.throws(() => db.deleteSession('first'), SessionProtectionError);
    db.connection.prepare(`UPDATE session_tasks SET status = 'cancelled' WHERE session_id = ?`).run('first');
    db.deleteSession('first');
    assert.equal(
      db.connection.prepare('SELECT count(*) AS n FROM session_tasks WHERE session_id = ?').get('first').n,
      0,
    );
    assert.equal((await send('GET', browser, undefined, auth)).statusCode, 404);
    const other = (
      await send('POST', '/api/session-tasks/second', { title: 'Other' }, { 'x-cerebro-token': 'second-token' })
    ).json();
    assert.ok(other.id);
    assert.throws(() => db.deleteProject(project.id), SessionProtectionError);
    db.connection.prepare(`UPDATE session_tasks SET status = 'done' WHERE id = ?`).run(other.id);
    db.deleteProject(project.id);
    assert.equal(db.connection.prepare('SELECT count(*) AS n FROM session_tasks').get().n, 0);
  } finally {
    db.close();
    await app.close();
  }
});

test('session tasks order: appended on creation, reordered in full, persisted and migrated', async () => {
  let app = await buildServer();
  let db = new CerebroDatabase();
  const project = db.createProject('Session tasks order', root);
  for (const id of ['order-a', 'order-b']) {
    db.createSession(
      {
        id,
        projectId: project.id,
        agent: 'codex',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: id,
        status: 'exited',
        agentSessionId: id,
      },
      `${id}-token`,
    );
  }
  const agent = { 'x-cerebro-token': 'order-a-token' };
  const auth = { authorization: 'Bearer browser-token' };
  const send = (method, url, payload, headers = agent) =>
    app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  const base = '/api/session-tasks/order-a';
  const browser = '/api/sessions/order-a/tasks';
  const ids = async () => (await send('GET', base)).json().map((task) => task.id);
  try {
    const created = [];
    for (const title of ['Un', 'Deux', 'Trois']) created.push((await send('POST', base, { title })).json().id);
    assert.deepEqual(await ids(), created);

    let response = await send('PUT', `${browser}/order`, { ids: [created[2], created[0], created[1]] }, auth);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(
      response.json().map((task) => task.id),
      [created[2], created[0], created[1]],
    );
    const fourth = (await send('POST', base, { title: 'Quatre' })).json().id;
    assert.deepEqual(await ids(), [created[2], created[0], created[1], fourth], 'a new subtask goes to the end');

    response = await send('PUT', `${base}/order`, { ids: [fourth, created[1], created[0], created[2]] });
    assert.equal(response.statusCode, 200, 'the agent route reorders too');
    const expected = [fourth, created[1], created[0], created[2]];

    for (const payload of [{}, { ids: 'x' }, { ids: [1] }, { ids: [fourth, fourth, created[0], created[1]] }]) {
      assert.equal((await send('PUT', `${base}/order`, payload)).statusCode, 400, JSON.stringify(payload));
    }
    for (const stale of [expected.slice(1), [...expected, 'missing'], [...expected.slice(1), 'missing']]) {
      assert.equal((await send('PUT', `${base}/order`, { ids: stale })).statusCode, 409);
    }
    assert.equal(
      (await send('PUT', '/api/session-tasks/order-a/order', { ids: expected }, { 'x-cerebro-token': 'order-b-token' }))
        .statusCode,
      403,
      "another session's token cannot reorder",
    );
    assert.equal(
      (await send('PUT', '/api/session-tasks/order-b/order', { ids: expected }, { 'x-cerebro-token': 'order-b-token' }))
        .statusCode,
      409,
      "another session's subtasks are not part of its list",
    );
    assert.equal((await send('PUT', `${browser}/order`, { ids: expected })).statusCode, 401);
    assert.deepEqual(await ids(), expected, 'refused orders change nothing');

    db.close();
    await app.close();
    app = await buildServer();
    db = new CerebroDatabase();
    assert.deepEqual(await ids(), expected, 'the order survives a restart');

    // A database created before the column keeps the creation order.
    db.connection.exec('ALTER TABLE session_tasks DROP COLUMN sort_order');
    db.close();
    await app.close();
    app = await buildServer();
    db = new CerebroDatabase();
    assert.deepEqual(await ids(), [...created, fourth]);
    const fifth = (await send('POST', base, { title: 'Cinq' })).json().id;
    assert.deepEqual(await ids(), [...created, fourth, fifth]);
  } finally {
    db.connection.prepare("UPDATE session_tasks SET status = 'done' WHERE session_id IN ('order-a', 'order-b')").run();
    db.deleteProject(project.id);
    db.close();
    await app.close();
  }
});

test('CLI uses existing session credentials and exposes the complete CRUD workflow', async () => {
  const app = await buildServer();
  const db = new CerebroDatabase();
  const project = db.createProject('CLI', root);
  db.createSession(
    {
      id: 'cli',
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'CLI',
      status: 'exited',
      agentSessionId: 'cli',
    },
    'cli-token',
  );
  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const env = { ...process.env, CEREBRO_URL: url, CEREBRO_SESSION_ID: 'cli', CEREBRO_TOKEN: 'cli-token' };
    const run = async (...args) =>
      (await promisify(execFile)(process.execPath, ['bin/cerebro-tasks', ...args], { env })).stdout;
    assert.match(await run('--help'), /cancelled/);
    assert.match(await run('list'), /Aucune sous-tâche/);
    const task = JSON.parse(await run('add', 'Vérifier émoji 🧠', '--note', 'Contrôler\nles accents'));
    assert.equal(task.title, 'Vérifier émoji 🧠');
    assert.equal(JSON.parse(await run('get', task.id)).note, 'Contrôler\nles accents');
    assert.equal(JSON.parse(await run('update', task.id, '--status', 'done', '--note', 'Vérifié')).status, 'done');
    assert.match(await run('list'), /\[done\].*Vérifier émoji 🧠/);
    assert.equal(JSON.parse(await run('list', '--json')).length, 1);
    for (const args of [
      ['update', task.id],
      ['list', '--unknown'],
      ['add', 'No', '--status', 'done'],
      ['delete'],
      ['update', task.id, '--status', 'bad'],
      ['get', 'missing'],
    ]) {
      await assert.rejects(run(...args));
    }
    assert.equal(JSON.parse(await run('list', '--json')).length, 1);
    assert.match(await run('delete', task.id), /supprimée/);
    assert.deepEqual(JSON.parse(await run('list', '--json')), []);

    const id = {};
    for (const title of ['A', 'B', 'C']) id[title] = JSON.parse(await run('add', title)).id;
    const titles = async () =>
      JSON.parse(await run('list', '--json'))
        .map((item) => item.title)
        .join('');
    assert.match(await run('move', id.C, '--first'), /3 sous-tâche\(s\)[\s\S]*C\n[\s\S]*A\n[\s\S]*B\n/);
    assert.equal(await titles(), 'CAB');
    await run('move', id.C, '--last');
    assert.equal(await titles(), 'ABC');
    await run('move', id.A, '--after', id.B);
    assert.equal(await titles(), 'BAC');
    await run('move', id.C, '--before', id.B);
    assert.equal(await titles(), 'CBA');
    for (const args of [
      ['move'],
      ['move', id.A],
      ['move', id.A, '--before'],
      ['move', id.A, '--before', id.A],
      ['move', id.A, '--after', 'missing'],
      ['move', 'missing', '--first'],
      ['move', id.A, '--first', 'extra'],
      ['move', id.A, '--middle'],
    ]) {
      await assert.rejects(run(...args), undefined, args.join(' '));
    }
    assert.equal(await titles(), 'CBA', 'refused moves change nothing');
  } finally {
    db.close();
    await app.close();
  }
});

test('new and resumed agent sessions receive instructions to maintain and reread the task list', () => {
  for (const agent of ['claude', 'codex', 'grok']) {
    for (const resume of [null, 'existing']) {
      const command = buildAgentCommand(agent, 'auto', '', 'generated', resume);
      const instructions = command.args.join(' ');
      assert.match(instructions, /`cerebro_tasks`\. Relis-la \(`list`\)/);
      assert.match(instructions, /compaction/);
      assert.match(instructions, /effectivement réalisé et vérifié/);
    }
  }
});

test('codex sessions run inline so the web terminal keeps mouse selection', () => {
  for (const resume of [null, 'existing']) {
    const { args } = buildAgentCommand('codex', 'auto', '', 'generated', resume);
    assert.ok(args.includes('--no-alt-screen'));
  }
});

test('bouton « Traiter » : consigne tapée seulement au tour terminé, pour une sous-tâche à faire ou bloquée', async () => {
  const app = await buildServer();
  const db = new CerebroDatabase();
  const { insertSessionTask, sessionTaskPrompt } = await import('../server/session-tasks.ts');
  const project = db.createProject('Traiter', root);
  const make = (id, status) =>
    db.createSession(
      {
        id,
        projectId: project.id,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: id,
        status,
        agentSessionId: id,
      },
      `${id}-token`,
    );
  const auth = { authorization: 'Bearer browser-token' };
  const prompt = (sessionId, taskId) =>
    app.inject({ method: 'POST', url: `/api/sessions/${sessionId}/tasks/${taskId}/prompt`, headers: auth });
  try {
    make('idle-session', 'idle');
    make('busy-session', 'running');
    const todo = insertSessionTask(db, 'idle-session', { title: 'À faire' });
    const done = insertSessionTask(db, 'idle-session', { title: 'Finie', status: 'done' });
    const busy = insertSessionTask(db, 'busy-session', { title: 'Pendant un tour' });

    assert.equal((await prompt('idle-session', 'inconnue')).statusCode, 404);
    assert.equal((await prompt('idle-session', done.id)).statusCode, 409);
    const running = await prompt('busy-session', busy.id);
    assert.equal(running.statusCode, 409);
    assert.match(running.json().error, /terminé son tour/);
    // Tour terminé mais aucun processus vivant ici : les contrôles passent, la saisie échoue.
    const idle = await prompt('idle-session', todo.id);
    assert.equal(idle.statusCode, 409);
    assert.match(idle.json().error, /pas active/);

    const text = sessionTaskPrompt({ id: 'x1', title: 'Titre', note: 'ligne 1\n\nligne 2' });
    assert.equal(text.includes('\n'), false);
    assert.match(text, /« Titre » \(id x1\)\. Note : « ligne 1 · ligne 2 »/);
    assert.match(
      text,
      /`cerebro_tasks` avec `action: "update"`, `id: "x1"` et `status: "in_progress"`[^]*cerebro-tasks update x1 --status in_progress/,
    );
  } finally {
    db.close();
    await app.close();
  }
});
