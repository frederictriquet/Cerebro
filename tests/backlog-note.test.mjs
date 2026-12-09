import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { promisify } from 'node:util';

const root = mkdtempSync(join(os.tmpdir(), 'cerebro-backlog-note-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { CommandExecutor } = await import('../server/commands.ts');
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

function createSession(db, projectId, token) {
  return db.createSession(
    {
      id: randomUUID(),
      projectId,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: token,
      status: 'idle',
      agentSessionId: token,
    },
    token,
  );
}

const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

test('a session appends dated notes to a task of its project, nowhere else', async () => {
  const app = await buildServer();
  const db = new CerebroDatabase();
  try {
    const home = db.createProject('Home', root);
    const other = db.createProject('Other', root);
    const session = createSession(db, home.id, 'note-token');
    const stranger = createSession(db, other.id, 'other-token');
    const task = db.createTask(home.id, 'Titre de la tâche\ndétails', null);
    const foreign = db.createTask(other.id, 'Ailleurs', null);
    const send = (taskId, payload, token = 'note-token', sessionId = session.id) =>
      app.inject({
        method: 'POST',
        url: `/api/backlog/${sessionId}/tasks/${taskId}/note`,
        headers: token === null ? {} : { 'x-cerebro-token': token },
        payload,
      });

    let response = await send(task.id, { text: '  Première remarque  ' });
    assert.equal(response.statusCode, 200);
    response = await send(task.id, { text: 'Seconde\nsur deux lignes' });
    assert.equal(response.statusCode, 200);
    const expected = `Titre de la tâche\ndétails\n\nNote du ${today()} : Première remarque\n\nNote du ${today()} : Seconde\nsur deux lignes`;
    assert.deepEqual(response.json(), { id: task.id, text: expected });
    assert.equal(db.getTask(task.id).text, expected);
    assert.equal(db.getTask(task.id).text.split('\n', 1)[0], 'Titre de la tâche', 'the title line is unchanged');

    for (const payload of [{}, { text: '' }, { text: '   ' }, { text: 12 }]) {
      assert.equal((await send(task.id, payload)).statusCode, 400, JSON.stringify(payload));
    }
    const tooLong = await send(task.id, { text: 'x'.repeat(20_000) });
    assert.equal(tooLong.statusCode, 400);
    assert.match(tooLong.json().error, /il reste \d+ caractères/);
    assert.equal((await send(foreign.id, { text: 'Intrus' })).statusCode, 404, "another project's task");
    assert.equal((await send('missing', { text: 'Intrus' })).statusCode, 404);
    assert.equal((await send(task.id, { text: 'Intrus' }, null)).statusCode, 403);
    assert.equal((await send(task.id, { text: 'Intrus' }, 'other-token')).statusCode, 403);
    assert.equal((await send(task.id, { text: 'Intrus' }, 'other-token', stranger.id)).statusCode, 404);
    const running = mock.method(CommandExecutor.prototype, 'active', () => true);
    assert.equal((await send(task.id, { text: 'Pendant la commande' })).statusCode, 409);
    running.mock.restore();
    assert.equal(db.getTask(task.id).text, expected, 'refused notes change nothing');
    assert.equal(db.getTask(foreign.id).text, 'Ailleurs');
  } finally {
    db.close();
    await app.close();
  }
});

test('cerebro-backlog --note adds a note and refuses misuse', async () => {
  const app = await buildServer();
  const db = new CerebroDatabase();
  try {
    const project = db.createProject('CLI note', root);
    const session = createSession(db, project.id, 'cli-note-token');
    const task = db.createTask(project.id, 'Tâche CLI', null);
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const env = { ...process.env, CEREBRO_URL: url, CEREBRO_SESSION_ID: session.id, CEREBRO_TOKEN: 'cli-note-token' };
    const run = async (...args) =>
      (await promisify(execFile)(process.execPath, ['bin/cerebro-backlog', ...args], { env })).stdout;
    assert.match(await run('--help'), /--note <id> "texte"/);
    assert.equal(await run('--note', task.id, 'Vu en revue'), `Note ajoutée à ${task.id}  Tâche CLI\n`);
    assert.equal(db.getTask(task.id).text, `Tâche CLI\n\nNote du ${today()} : Vu en revue`);
    for (const args of [
      ['--note'],
      ['--note', task.id],
      ['--note', task.id, ' '],
      ['--note', task.id, 'a', 'b'],
      ['--note', 'missing', 'texte'],
      ['--project', 'CLI note', '--note', task.id, 'texte'],
    ]) {
      await assert.rejects(run(...args), undefined, args.join(' '));
    }
    assert.equal(db.getTask(task.id).text, `Tâche CLI\n\nNote du ${today()} : Vu en revue`);
  } finally {
    db.close();
    await app.close();
  }
});
