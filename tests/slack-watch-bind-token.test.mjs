import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

const root = mkdtempSync(join(os.tmpdir(), 'cerebro-slack-watch-bind-token-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CEREBRO_BIND_TOKEN = 'browser-token';
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
delete process.env.CEREBRO_SLACK_USER_TOKEN;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { SESSION_TOKEN_ROUTE_PREFIXES, buildServer, sessionTokenRoute } = await import('../server/index.ts');
const { SLACK_WATCH_UNCONFIGURED } = await import('../server/config.ts');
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

test('avec un jeton de liaison, cerebro-slack-watch passe par le seul jeton de session', async () => {
  const app = await buildServer();
  const db = new CerebroDatabase();
  try {
    const project = db.createProject('Demo', root);
    const session = db.createSession(
      {
        id: randomUUID(),
        projectId: project.id,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Session',
        status: 'idle',
        agentSessionId: 'fake',
      },
      'token',
    );
    const list = (token) =>
      app.inject({ method: 'GET', url: `/api/slack-watch/${session.id}`, headers: { 'x-cerebro-token': token } });
    // Le jeton de session franchit le contrôle global : la route répond elle-même (ici, surveillance non configurée).
    const accepted = await list('token');
    assert.equal(accepted.statusCode, 503);
    assert.equal(accepted.json().error, SLACK_WATCH_UNCONFIGURED);
    assert.equal((await list('wrong')).statusCode, 403);
    // Les routes de l'interface restent protégées par le jeton de liaison.
    assert.equal((await app.inject({ method: 'GET', url: '/api/slack/watches' })).statusCode, 401);
  } finally {
    db.close();
    await app.close();
  }
});

test('avec un jeton de liaison, /api/topic-session/:id passe par le seul jeton de session', async () => {
  const app = await buildServer();
  const db = new CerebroDatabase();
  try {
    const project = db.createProject('Demo topic', join(root, 'topic'));
    const session = db.createSession(
      {
        id: randomUUID(),
        projectId: project.id,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Session topic',
        status: 'idle',
        agentSessionId: 'fake-topic',
      },
      'token',
    );
    const getTopics = (headers = {}) => app.inject({ method: 'GET', url: `/api/topic-session/${session.id}`, headers });
    const accepted = await getTopics({ 'x-cerebro-token': 'token' });
    assert.equal(accepted.statusCode, 200);
    assert.deepEqual(accepted.json(), { topics: [] });
    assert.equal((await getTopics({ 'x-cerebro-token': 'wrong' })).statusCode, 403);
    // Sans jeton de liaison ni jeton de session, le contrôle global ne répond pas 401 : la route répond 403.
    const withoutTokens = await getTopics();
    assert.notEqual(withoutTokens.statusCode, 401);
    assert.equal(withoutTokens.statusCode, 403);
  } finally {
    db.close();
    await app.close();
  }
});

test('avec un jeton de liaison, /api/mcp/:id passe par le seul jeton de session et les routes UI restent en 401', async () => {
  assert.deepEqual(SESSION_TOKEN_ROUTE_PREFIXES, [
    '/api/hook/',
    '/api/notify/',
    '/api/session-tasks/',
    '/api/session-usage/',
    '/api/slack-watch/',
    '/api/pipeline-watch/',
    '/api/backlog/',
    '/api/topic-session/',
    '/api/mcp/',
  ]);
  assert.equal(sessionTokenRoute('/api/mcp/session-1'), true);
  assert.equal(sessionTokenRoute('/api/topic-session/session-1'), true);
  assert.equal(sessionTokenRoute('/api/mcp'), false);
  assert.equal(sessionTokenRoute('/api/projects'), false);

  const app = await buildServer();
  const db = new CerebroDatabase();
  try {
    const project = db.createProject('Demo MCP', join(root, 'mcp'));
    const session = db.createSession(
      {
        id: randomUUID(),
        projectId: project.id,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Session MCP',
        status: 'idle',
        agentSessionId: 'fake-mcp',
      },
      'token',
    );
    const postPing = (headers = {}) =>
      app.inject({
        method: 'POST',
        url: `/api/mcp/${session.id}`,
        headers,
        payload: { jsonrpc: '2.0', id: 1, method: 'ping' },
      });

    // Le jeton de session franchit le contrôle global CEREBRO_BIND_TOKEN : la route MCP répond elle-même.
    const accepted = await postPing({ 'x-cerebro-token': 'token' });
    assert.equal(accepted.statusCode, 200);
    assert.deepEqual(accepted.json(), { jsonrpc: '2.0', id: 1, result: {} });
    assert.equal(
      (await app.inject({ method: 'GET', url: `/api/mcp/${session.id}`, headers: { 'x-cerebro-token': 'token' } }))
        .statusCode,
      405,
    );

    // Jeton de session faux ou absent : la route répond 403 (et non 401 du jeton de liaison).
    assert.equal((await postPing({ 'x-cerebro-token': 'wrong' })).statusCode, 403);
    assert.equal((await postPing()).statusCode, 403);

    // Une route d'interface reste protégée par CEREBRO_BIND_TOKEN (401 même avec x-cerebro-token).
    assert.equal((await app.inject({ method: 'GET', url: '/api/projects' })).statusCode, 401);
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/projects', headers: { 'x-cerebro-token': 'token' } })).statusCode,
      401,
    );
  } finally {
    db.close();
    await app.close();
  }
});
