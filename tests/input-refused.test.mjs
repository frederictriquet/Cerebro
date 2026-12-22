import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';

// [SPEC-UI-5] What the server answers when it could not write what a person typed into a session: on the terminal socket
// a message that carries the cause, on the route a 409 with the same cause. Nothing is held for the sessions here, so
// every write is refused as it is after the process of a session stopped.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-input-refused-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
delete process.env.CEREBRO_SLACK_USER_TOKEN;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { buildServer } = await import('../server/index.ts');
const { parseTermServerMessage } = await import('../shared/types.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
// The socket opens on a session that has a snapshot: the process stopped after that.
mock.method(SessionManager.prototype, 'terminalSnapshot', () => '');
mock.method(SessionManager.prototype, 'onTerminalEvent', () => () => {});

let app;
let db;
before(async () => {
  app = await buildServer();
  await app.ready();
  db = new CerebroDatabase();
  const project = db.createProject('Demo', root);
  for (const [id, status] of [
    ['idle-1', 'idle'],
    ['gone-1', 'exited'],
  ]) {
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
        agentSessionId: 'fake',
      },
      `token-${id}`,
    );
  }
});

after(async () => {
  await app.close();
  db.close();
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

async function sendOnSocket(id, messages, expected) {
  const received = [];
  const socket = await app.injectWS(
    `/ws/term/${id}`,
    {},
    { onInit: (ws) => ws.on('message', (data) => received.push(JSON.parse(data.toString()))) },
  );
  for (const message of messages) socket.send(JSON.stringify(message));
  const deadline = Date.now() + 3_000;
  while (received.filter((m) => m.type === 'input-refused').length < expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  socket.terminate();
  return received.filter((message) => message.type === 'input-refused');
}

test('the terminal socket tells why a message of the field was not written, and a key too', async () => {
  const refused = await sendOnSocket(
    'idle-1',
    [
      { type: 'input', data: 'bonjour', prompt: true },
      { type: 'input', data: 'x' },
    ],
    2,
  );
  assert.equal(refused.length, 2);
  for (const message of refused) {
    assert.equal(
      message.reason,
      'le terminal de la session n’est plus actif (processus arrêté, session terminée ou serveur redémarré)',
    );
    assert.deepEqual(parseTermServerMessage(message), message);
  }
});

test('nothing is told when what is typed was written, nor for a resize', async () => {
  const write = mock.method(SessionManager.prototype, 'writeUserInput', () => true);
  try {
    const refused = await sendOnSocket(
      'idle-1',
      [
        { type: 'input', data: 'bonjour', prompt: true },
        { type: 'resize', cols: 100, rows: 30 },
      ],
      1,
    );
    assert.deepEqual(refused, []);
    assert.equal(write.mock.calls.length, 1);
  } finally {
    write.mock.restore();
  }
});

test('the route answers 409 with the cause for a session whose terminal is gone, and its own words for an exited one', async () => {
  const input = (id) =>
    app.inject({ method: 'POST', url: `/api/sessions/${id}/input`, payload: { data: 'bonjour', prompt: true } });
  const lost = await input('idle-1');
  assert.equal(lost.statusCode, 409);
  assert.equal(
    lost.json().error,
    'Non envoyé : le terminal de la session n’est plus actif (processus arrêté, session terminée ou serveur redémarré).',
  );
  const exited = await input('gone-1');
  assert.equal(exited.statusCode, 409);
  assert.equal(exited.json().error, "La session n'est pas active");
});

test('a terminal that is held but whose link to its process is down says so', () => {
  const sessions = new SessionManager(db, { gate: { deferInput: () => false } });
  assert.match(sessions.inputRefusal('idle-1'), /n’est plus actif/);
  sessions.runtimes.set('idle-1', { socket: null });
  assert.equal(sessions.inputRefusal('idle-1'), 'le lien avec le processus du terminal est coupé');
  assert.equal(sessions.writeInput('idle-1', 'x'), false);
});

test('the client only takes a refusal that carries a cause', () => {
  assert.deepEqual(parseTermServerMessage({ type: 'input-refused', reason: 'parce que' }), {
    type: 'input-refused',
    reason: 'parce que',
  });
  assert.equal(parseTermServerMessage({ type: 'input-refused', reason: '' }), null);
  assert.equal(parseTermServerMessage({ type: 'input-refused' }), null);
  assert.equal(parseTermServerMessage({ type: 'input-refused', reason: 3 }), null);
});
