import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, mock, test } from 'node:test';
import { working } from './fixtures/working-subtask.mjs';

const root = mkdtempSync(join(os.tmpdir(), 'cerebro-mcp-'));
const fakeCiBin = join(root, 'bin');
const fakeCiFixtureFile = join(root, 'ci-fixture.json');
mkdirSync(fakeCiBin);
const fakeCiScript = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { basename } = require('node:path');
const tool = basename(process.argv[1]);
const key = [tool, ...process.argv.slice(2)].join(' ');
const entry = JSON.parse(readFileSync(process.env.FAKE_CI_FIXTURE, 'utf8'))[key];
if (entry === undefined) {
  process.stdout.write('{"message":"404 Not found"}');
  process.stderr.write(tool + ': 404 Not found (HTTP 404)\\n');
  process.exit(1);
}
if (entry !== null && typeof entry === 'object' && '__exit' in entry) {
  process.stdout.write(entry.stdout ?? '');
  process.stderr.write(entry.stderr ?? '');
  process.exit(entry.__exit);
}
process.stdout.write(JSON.stringify(entry));
`;
for (const tool of ['glab', 'gh']) {
  writeFileSync(join(fakeCiBin, tool), fakeCiScript);
  chmodSync(join(fakeCiBin, tool), 0o755);
}
writeFileSync(fakeCiFixtureFile, '{}');
process.env.PATH = `${fakeCiBin}${delimiter}${process.env.PATH}`;
process.env.FAKE_CI_FIXTURE = fakeCiFixtureFile;
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CEREBRO_BIND_TOKEN = 'browser-token';
process.env.CEREBRO_SKIP_AGENT_HOOKS = '1';
process.env.TZ = 'UTC';
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
delete process.env.CEREBRO_SLACK_USER_TOKEN;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { TopicStore } = await import('../server/topic-store.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { usageTracker } = await import('../server/usage.ts');
const { GEMINI_NOT_INSTALLED, formatSessionUsage } = await import('../server/usage-report.ts');
const { VERSION_INFO } = await import('../server/version.ts');
const { SLACK_WATCH_UNCONFIGURED } = await import('../server/config.ts');
const { buildServer } = await import('../server/index.ts');
const {
  DEFAULT_MCP_PROTOCOL_VERSION,
  JSON_RPC_INVALID_PARAMS,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  McpInvalidParamsError,
  READ_ONLY_MCP_ANNOTATIONS,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  createMcpToolRegistry,
  describePipelineWatch,
  mcpTextResult,
  registerCerebroMcpTool,
} = await import('../server/cerebro-mcp.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
mock.method(SessionManager.prototype, 'launch', async () => {
  throw new Error('No agent should be started');
});

let app;
let db;
let project;
let session;
let codexSession;
const TOKEN = 'mcp-session-token';
const CODEX_TOKEN = 'other-session-token';

before(async () => {
  app = await buildServer();
  db = new CerebroDatabase();
  project = db.createProject('MCP Demo', root);
  session = db.createSession(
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
    TOKEN,
  );
  codexSession = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'codex',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Autre session',
      status: 'idle',
      agentSessionId: 'fake-other',
    },
    CODEX_TOKEN,
  );
});

after(async () => {
  db?.close();
  await app?.close();
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

function mcpPost(payload, { sessionId = session.id, token = TOKEN, headers = {} } = {}) {
  return app.inject({
    method: 'POST',
    url: `/api/mcp/${sessionId}`,
    headers: {
      ...(token === null ? {} : { 'x-cerebro-token': token }),
      ...headers,
    },
    payload,
  });
}

test('authentification /api/mcp/:id : jeton faux ou absent -> 403, session inconnue -> 404, GET/DELETE -> 405 Allow: POST', async () => {
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };

  for (const method of ['POST', 'GET', 'DELETE']) {
    const inject = (sessionId, headers = {}) =>
      app.inject({
        method,
        url: `/api/mcp/${sessionId}`,
        headers,
        ...(method === 'POST' ? { payload: ping } : {}),
      });

    assert.equal((await inject(session.id)).statusCode, 403, `${method} sans jeton`);
    assert.equal((await inject(session.id, { 'x-cerebro-token': 'wrong' })).statusCode, 403, `${method} jeton faux`);
    assert.equal(
      (await inject(session.id, { 'x-cerebro-token': 'other-session-token' })).statusCode,
      403,
      `${method} jeton d'une autre session`,
    );
    assert.equal(
      (await inject(session.id, { authorization: 'Bearer browser-token' })).statusCode,
      403,
      `${method} jeton navigateur refusé`,
    );
    assert.equal(
      (await inject('unknown-session', { 'x-cerebro-token': TOKEN })).statusCode,
      404,
      `${method} session inconnue`,
    );
    assert.equal((await inject('unknown-session')).statusCode, 404, `${method} session inconnue sans jeton`);
  }

  // Même un corps JSON invalide ne court-circuite pas le contrôle 403 / 404.
  const brokenUnauth = await app.inject({
    method: 'POST',
    url: `/api/mcp/${session.id}`,
    headers: { 'content-type': 'application/json', 'x-cerebro-token': 'wrong' },
    payload: '{broken',
  });
  assert.equal(brokenUnauth.statusCode, 403);

  const brokenMissing = await app.inject({
    method: 'POST',
    url: '/api/mcp/unknown-session',
    headers: { 'content-type': 'application/json', 'x-cerebro-token': TOKEN },
    payload: '{broken',
  });
  assert.equal(brokenMissing.statusCode, 404);

  for (const method of ['GET', 'DELETE']) {
    const res = await app.inject({
      method,
      url: `/api/mcp/${session.id}`,
      headers: { 'x-cerebro-token': TOKEN, 'content-type': 'application/json' },
    });
    assert.equal(res.statusCode, 405, method);
    assert.equal(res.headers.allow, 'POST', `${method} Allow header`);
  }
});

test('handshake initialize, notifications/initialized (202 sans corps), ping et tools/list avec outil factice', async (t) => {
  const dummyTool = {
    name: 'factice_echo',
    description: 'Outil factice de test pour le squelette MCP',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', minLength: 1 },
        repeat: { type: 'integer', minimum: 1, maximum: 5 },
      },
      required: ['message'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    handler: (args, call) => {
      const count = typeof args.repeat === 'number' ? args.repeat : 1;
      return `${call.session.id}:${Array.from({ length: count }, () => args.message).join('|')}`;
    },
  };
  const dispose = registerCerebroMcpTool(dummyTool);
  t.after(dispose);

  for (const version of SUPPORTED_MCP_PROTOCOL_VERSIONS) {
    const init = await mcpPost({
      jsonrpc: '2.0',
      id: `init-${version}`,
      method: 'initialize',
      params: {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: 'test-client', version: '0.1.0' },
      },
    });
    assert.equal(init.statusCode, 200);
    assert.equal(init.headers['mcp-session-id'], undefined, 'aucun en-tête Mcp-Session-Id');
    assert.deepEqual(init.json(), {
      jsonrpc: '2.0',
      id: `init-${version}`,
      result: {
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: { name: 'cerebro', version: VERSION_INFO.version },
      },
    });
  }

  // Version inconnue ou absente -> repli 2025-03-26.
  for (const params of [{ protocolVersion: '2099-01-01' }, {}]) {
    const fallback = await mcpPost({ jsonrpc: '2.0', id: 9, method: 'initialize', params });
    assert.equal(fallback.statusCode, 200);
    assert.equal(fallback.json().result.protocolVersion, DEFAULT_MCP_PROTOCOL_VERSION);
  }

  const initialized = await mcpPost({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(initialized.statusCode, 202);
  assert.equal(initialized.body, '');
  assert.equal(initialized.headers['mcp-session-id'], undefined);

  const cancelled = await mcpPost({
    jsonrpc: '2.0',
    method: 'notifications/cancelled',
    params: { requestId: 99, reason: 'timeout' },
  });
  assert.equal(cancelled.statusCode, 202);
  assert.equal(cancelled.body, '');

  const pong = await mcpPost({ jsonrpc: '2.0', id: 2, method: 'ping' });
  assert.equal(pong.statusCode, 200);
  assert.deepEqual(pong.json(), { jsonrpc: '2.0', id: 2, result: {} });

  const listed = await mcpPost({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.equal(listed.statusCode, 200);
  const body = listed.json();
  assert.equal(body.jsonrpc, '2.0');
  assert.equal(body.id, 3);
  assert.ok(Array.isArray(body.result.tools));
  const found = body.result.tools.find((entry) => entry.name === 'factice_echo');
  assert.deepEqual(found, {
    name: dummyTool.name,
    description: dummyTool.description,
    inputSchema: dummyTool.inputSchema,
    annotations: dummyTool.annotations,
  });

  const called = await mcpPost({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'factice_echo', arguments: { message: 'salut', repeat: 2 } },
  });
  assert.equal(called.statusCode, 200);
  assert.deepEqual(called.json(), {
    jsonrpc: '2.0',
    id: 4,
    result: { content: [{ type: 'text', text: `${session.id}:salut|salut` }] },
  });

  // Désenregistrement idempotent : l'outil disparaît immédiatement de tools/list.
  dispose();
  dispose();
  const afterDispose = await mcpPost({ jsonrpc: '2.0', id: 5, method: 'tools/list' });
  assert.equal(
    afterDispose.json().result.tools.find((entry) => entry.name === 'factice_echo'),
    undefined,
  );
});

test('batch JSON-RPC : lot de notifications -> 202 sans corps, lot mixte -> réponses des seules requêtes', async (t) => {
  const dispose = registerCerebroMcpTool({
    name: 'factice_noop',
    description: 'Outil sans argument',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => mcpTextResult('ok'),
  });
  t.after(dispose);

  const notifOnly = await mcpPost([
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } },
  ]);
  assert.equal(notifOnly.statusCode, 202);
  assert.equal(notifOnly.body, '');

  const mixed = await mcpPost([
    { jsonrpc: '2.0', id: 10, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'factice_noop' } },
    42,
  ]);
  assert.equal(mixed.statusCode, 200);
  const items = mixed.json();
  assert.equal(items.length, 3);
  assert.deepEqual(items[0], { jsonrpc: '2.0', id: 10, result: {} });
  assert.deepEqual(items[1], {
    jsonrpc: '2.0',
    id: 11,
    result: { content: [{ type: 'text', text: 'ok' }] },
  });
  assert.equal(items[2].id, null);
  assert.equal(items[2].error.code, JSON_RPC_INVALID_REQUEST);
});

test('erreurs JSON-RPC (-32600, -32601, -32602) et exception métier d’un handler (isError: true)', async (t) => {
  const dispose = registerCerebroMcpTool({
    name: 'factice_strict',
    description: 'Outil testant validation et exceptions',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['ok', 'boom', 'cross-invalid'] },
        count: { type: 'integer', minimum: 1 },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    handler: (args) => {
      if (args.mode === 'cross-invalid') throw new McpInvalidParamsError('count requis dans ce mode');
      if (args.mode === 'boom') throw new Error('Échec métier simulé');
      return 'succès';
    },
  });
  t.after(dispose);

  // -32600 : JSON invalide, corps vide, lot vide, primitives, enveloppe JSON-RPC invalide.
  for (const [rawPayload, contentType] of [
    ['{invalid-json', 'application/json'],
    ['{invalid-json', 'text/plain'],
    ['', 'application/json'],
    ['   ', 'application/json; charset=utf-8'],
  ]) {
    const res = await mcpPost(rawPayload, { headers: { 'content-type': contentType } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().error.code, JSON_RPC_INVALID_REQUEST);
    assert.equal(res.json().id, null);
  }
  for (const invalidEnvelope of [
    [],
    Array.from({ length: 101 }, (_, index) => ({ jsonrpc: '2.0', id: index, method: 'ping' })),
    null,
    123,
    'ping',
    {},
    { jsonrpc: '1.0', id: 1, method: 'ping' },
    { jsonrpc: '2.0', id: 1, method: '' },
    { jsonrpc: '2.0', id: 1, method: 42 },
    { jsonrpc: '2.0', id: { bad: true }, method: 'ping' },
    { jsonrpc: '2.0', id: true, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: 'primitive' },
  ]) {
    const res = await mcpPost(invalidEnvelope, { headers: { 'content-type': 'application/json' } });
    assert.equal(res.statusCode, 200, JSON.stringify(invalidEnvelope));
    assert.equal(res.json().error.code, JSON_RPC_INVALID_REQUEST, JSON.stringify(invalidEnvelope));
  }

  // -32601 : méthode inconnue.
  for (const method of ['prompts/list', 'resources/list', 'inconnue']) {
    const res = await mcpPost({ jsonrpc: '2.0', id: 'm1', method });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().id, 'm1');
    assert.equal(res.json().error.code, JSON_RPC_METHOD_NOT_FOUND);
  }

  // -32602 : paramètres de méthode invalides, outil inconnu, arguments invalides.
  for (const badParamsRequest of [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: 'bad' },
    { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: 123 } },
    { jsonrpc: '2.0', id: 3, method: 'ping', params: [1] },
    { jsonrpc: '2.0', id: 4, method: 'tools/list', params: { cursor: 42 } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call' },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: {} },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'outil_inconnu', arguments: {} } },
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'factice_strict', arguments: 'bad' } },
    { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'factice_strict', arguments: {} } },
    { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'factice_strict', arguments: { mode: 'nope' } } },
    {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'factice_strict', arguments: { mode: 'ok', count: 1.5 } },
    },
    {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'factice_strict', arguments: { mode: 'ok', count: 0 } },
    },
    {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'factice_strict', arguments: { mode: 'ok', tags: [123] } },
    },
    {
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'factice_strict', arguments: { mode: 'ok', extra: true } },
    },
    {
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: { name: 'factice_strict', arguments: { mode: 'cross-invalid' } },
    },
  ]) {
    const res = await mcpPost(badParamsRequest);
    assert.equal(res.statusCode, 200, `id=${badParamsRequest.id}`);
    assert.equal(res.json().id, badParamsRequest.id);
    assert.equal(res.json().error.code, JSON_RPC_INVALID_PARAMS, `id=${badParamsRequest.id}`);
  }

  // Exception d'un handler -> résultat MCP { content: [{ type: 'text', text }], isError: true }.
  const boom = await mcpPost({
    jsonrpc: '2.0',
    id: 20,
    method: 'tools/call',
    params: { name: 'factice_strict', arguments: { mode: 'boom' } },
  });
  assert.equal(boom.statusCode, 200);
  assert.deepEqual(boom.json(), {
    jsonrpc: '2.0',
    id: 20,
    result: {
      content: [{ type: 'text', text: 'Échec métier simulé' }],
      isError: true,
    },
  });
});

test('createMcpToolRegistry : refuse les noms vides ou dupliqués et permet la réinscription après suppression', () => {
  const registry = createMcpToolRegistry();
  const sample = {
    name: 'sample',
    description: 'Outil test',
    inputSchema: { type: 'object' },
    handler: () => 'ok',
  };
  assert.throws(() => registry.register({ ...sample, name: '   ' }), /vide/);
  const remove = registry.register(sample);
  assert.throws(() => registry.register(sample), /déjà enregistré/);
  assert.equal(registry.list().length, 1);
  remove();
  assert.equal(registry.list().length, 0);
  registry.register(sample);
  assert.equal(registry.unregister('sample'), true);
  assert.equal(registry.unregister('sample'), false);
});

test('tools/list annonce cerebro_usage et cerebro_topic avec leurs annotations en lecture seule', async () => {
  const expectedAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  assert.deepEqual(READ_ONLY_MCP_ANNOTATIONS, expectedAnnotations);

  const listed = await mcpPost({ jsonrpc: '2.0', id: 'list-builtins', method: 'tools/list' });
  assert.equal(listed.statusCode, 200);
  const { tools } = listed.json().result;

  const usageTool = tools.find((entry) => entry.name === 'cerebro_usage');
  assert.ok(usageTool, 'cerebro_usage présent dans tools/list');
  assert.deepEqual(usageTool.annotations, expectedAnnotations);
  assert.deepEqual(usageTool.inputSchema, {
    type: 'object',
    properties: {},
    additionalProperties: false,
  });

  const topicTool = tools.find((entry) => entry.name === 'cerebro_topic');
  assert.ok(topicTool, 'cerebro_topic présent dans tools/list');
  assert.deepEqual(topicTool.annotations, expectedAnnotations);
  assert.equal(topicTool.inputSchema.type, 'object');
  assert.deepEqual(topicTool.inputSchema.required, ['action']);
  assert.equal(topicTool.inputSchema.additionalProperties, false);
  assert.deepEqual(topicTool.inputSchema.properties.action.enum, ['list', 'show']);
  assert.equal(topicTool.inputSchema.properties.slug.type, 'string');

  const tasksTool = tools.find((entry) => entry.name === 'cerebro_tasks');
  assert.ok(tasksTool, 'cerebro_tasks présent dans tools/list');
  assert.deepEqual(tasksTool.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false });
  assert.equal(tasksTool.inputSchema.type, 'object');
  assert.deepEqual(tasksTool.inputSchema.required, ['action']);
  assert.equal(tasksTool.inputSchema.additionalProperties, false);
  assert.deepEqual(tasksTool.inputSchema.properties.action.enum, ['list', 'get', 'add', 'update', 'delete', 'move']);
  assert.deepEqual(tasksTool.inputSchema.properties.status.enum, [
    'todo',
    'in_progress',
    'blocked',
    'done',
    'cancelled',
  ]);
  assert.deepEqual(tasksTool.inputSchema.properties.position.enum, ['first', 'last']);
  for (const key of ['id', 'title', 'note', 'before', 'after']) {
    assert.equal(tasksTool.inputSchema.properties[key].type, 'string', key);
  }

  // cerebro_notify reste toujours annoncé dans tools/list même lorsque SLACK_ENABLED === false.
  const notifyTool = tools.find((entry) => entry.name === 'cerebro_notify');
  assert.ok(notifyTool, 'cerebro_notify toujours présent dans tools/list sans Slack');
  assert.deepEqual(notifyTool.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false });
  assert.equal(notifyTool.inputSchema.type, 'object');
  assert.deepEqual(notifyTool.inputSchema.required, ['text']);
  assert.equal(notifyTool.inputSchema.additionalProperties, false);
  assert.equal(notifyTool.inputSchema.properties.text.type, 'string');
  assert.equal(notifyTool.inputSchema.properties.ask.type, 'boolean');

  // cerebro_watch est toujours annoncé dans tools/list même sans CEREBRO_SLACK_USER_TOKEN.
  const watchTool = tools.find((entry) => entry.name === 'cerebro_watch');
  assert.ok(watchTool, 'cerebro_watch toujours présent dans tools/list sans jeton Slack utilisateur');
  assert.deepEqual(watchTool.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false });
  assert.equal(watchTool.inputSchema.type, 'object');
  assert.deepEqual(watchTool.inputSchema.required, ['target', 'action']);
  assert.equal(watchTool.inputSchema.additionalProperties, false);
  assert.deepEqual(watchTool.inputSchema.properties.target.enum, ['pipeline', 'slack']);
  assert.deepEqual(watchTool.inputSchema.properties.action.enum, ['add', 'list', 'remove']);
  assert.deepEqual(watchTool.inputSchema.properties.threadTs.type, ['string', 'null']);
  assert.equal(watchTool.inputSchema.properties.deliver.type, 'array');
  assert.deepEqual(watchTool.inputSchema.properties.deliver.items.enum, ['inject', 'dm', 'notify']);
  for (const key of ['url', 'permalink', 'channel', 'ref', 'label', 'since']) {
    assert.equal(watchTool.inputSchema.properties[key].type, 'string', key);
  }
});

test('cerebro_usage : texte compact, marqueur (cette session) selon agent et claudeAccount, validation stricte', async (t) => {
  const auth = { loginExpiresAt: null, accessExpiresAt: null, renewedAt: null, error: null };
  const sampleUsage = [
    {
      agent: 'claude',
      account: { id: null, label: 'principal@example.com' },
      windows: [{ label: '5 h', percent: 75, minutes: 300, resetsAt: '2026-12-24T22:00:00.000Z' }],
      auth,
      updatedAt: '2026-12-24T19:00:00.000Z',
      error: null,
    },
    {
      agent: 'claude',
      account: { id: 'compte-2', label: 'second@example.com' },
      windows: [{ label: '5 h', percent: 15, minutes: 300, resetsAt: '2026-12-24T23:00:00.000Z' }],
      auth,
      updatedAt: '2026-12-24T19:00:00.000Z',
      error: null,
    },
    {
      agent: 'codex',
      windows: [{ label: 'Semaine', percent: 40, minutes: 10_080, resetsAt: '2026-12-28T00:00:00.000Z' }],
      auth,
      updatedAt: '2026-12-24T18:30:00.000Z',
      error: null,
    },
    {
      agent: 'grok',
      windows: [],
      auth,
      updatedAt: null,
      error: "Compte d'équipe xAI : aucun quota publié",
    },
  ];

  const getMock = t.mock.method(usageTracker, 'get', async () => sampleUsage);

  const secondAccountToken = 'claude-second-token';
  const secondClaudeSession = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      claudeAccount: 'compte-2',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Session Claude compte 2',
      status: 'idle',
      agentSessionId: 'fake-claude-2',
    },
    secondAccountToken,
  );

  // Session Claude sur le compte principal (claudeAccount: null, sans arguments).
  const mainRes = await mcpPost({
    jsonrpc: '2.0',
    id: 'usage-main',
    method: 'tools/call',
    params: { name: 'cerebro_usage' },
  });
  assert.equal(mainRes.statusCode, 200);
  const mainBody = mainRes.json().result;
  assert.equal(mainBody.isError, undefined);
  assert.equal(
    mainBody.content[0].text,
    formatSessionUsage({
      agent: 'claude',
      claudeAccount: null,
      usage: [...sampleUsage, GEMINI_NOT_INSTALLED],
    }),
  );
  assert.match(mainBody.content[0].text, /^Claude · compte principal@example\.com \(cette session\)$/m);
  assert.doesNotMatch(mainBody.content[0].text, /second@example\.com \(cette session\)/);
  assert.throws(() => JSON.parse(mainBody.content[0].text), 'pas de JSON brut');

  // Session Claude sur compte-2 (arguments: {}).
  const secondRes = await mcpPost(
    {
      jsonrpc: '2.0',
      id: 'usage-second',
      method: 'tools/call',
      params: { name: 'cerebro_usage', arguments: {} },
    },
    { sessionId: secondClaudeSession.id, token: secondAccountToken },
  );
  assert.equal(secondRes.statusCode, 200);
  const secondText = secondRes.json().result.content[0].text;
  assert.match(secondText, /^Claude · compte second@example\.com \(cette session\)$/m);
  assert.doesNotMatch(secondText, /principal@example\.com \(cette session\)/);

  // Session Codex -> Codex (cette session).
  const codexRes = await mcpPost(
    {
      jsonrpc: '2.0',
      id: 'usage-codex',
      method: 'tools/call',
      params: { name: 'cerebro_usage' },
    },
    { sessionId: codexSession.id, token: CODEX_TOKEN },
  );
  assert.equal(codexRes.statusCode, 200);
  const codexText = codexRes.json().result.content[0].text;
  assert.match(codexText, /^Codex \(cette session\)$/m);
  assert.doesNotMatch(codexText, /Claude.*\(cette session\)/);
  assert.equal(getMock.mock.callCount(), 3);

  // Argument superflu refusé en -32602.
  const extraArg = await mcpPost({
    jsonrpc: '2.0',
    id: 'usage-bad-arg',
    method: 'tools/call',
    params: { name: 'cerebro_usage', arguments: { json: true } },
  });
  assert.equal(extraArg.statusCode, 200);
  assert.equal(extraArg.json().error.code, JSON_RPC_INVALID_PARAMS);
});

test('cerebro_topic : list (suivis en tête), show (avance markReceived), isError sur slug manquant/introuvable et -32602 sur action inconnue', async () => {
  const topicStore = new TopicStore(db);

  // Aucun topic actif au départ.
  const emptyList = await mcpPost({
    jsonrpc: '2.0',
    id: 'topic-empty',
    method: 'tools/call',
    params: { name: 'cerebro_topic', arguments: { action: 'list' } },
  });
  assert.equal(emptyList.statusCode, 200);
  assert.deepEqual(emptyList.json().result, {
    content: [{ type: 'text', text: 'Aucun topic actif sur cette machine.' }],
  });

  const zoulou = topicStore.createTopic({ title: 'Zoulou', projectId: project.id }, 100);
  const equipe = topicStore.createTopic({ title: 'Équipe', projectId: project.id }, 110);
  topicStore.createTopic({ title: 'Alpha', projectId: null }, 120);
  const zebre = topicStore.createTopic({ title: 'Zèbre', projectId: project.id }, 130);
  const archived = topicStore.createTopic({ title: 'Ancien', projectId: project.id }, 140);

  topicStore.saveSynthesis(
    zoulou.id,
    {
      synthesis: {
        text: 'Synthèse Zoulou v1.',
        decisions: [],
        questions: [],
        facts: [],
        actions: [],
      },
      added: [],
    },
    [],
    200,
  );
  topicStore.saveSynthesis(
    zoulou.id,
    {
      synthesis: {
        text: 'Synthèse Zoulou consolidée.',
        decisions: [{ id: 'D1', date: '2026-12-24', statement: 'Passer par MCP Streamable HTTP', itemIds: ['i1'] }],
        questions: ['Faut-il garder les binaires en repli ?'],
        facts: [{ label: 'Sandbox', text: '127.0.0.1 bloqué dans le terminal sandboxé', itemIds: ['i1'] }],
        actions: [{ kind: 'task', label: 'Action propriétaire masquée aux sessions' }],
      },
      added: [],
    },
    [],
    300,
  );
  topicStore.saveSynthesis(
    zebre.id,
    {
      synthesis: {
        text: 'Synthèse Zèbre hors abonnement.',
        decisions: [],
        questions: [],
        facts: [],
        actions: [],
      },
      added: [],
    },
    [],
    310,
  );

  topicStore.subscribe(zoulou.id, session.id, 1, 320);
  topicStore.subscribe(equipe.id, session.id, 0, 330);
  topicStore.subscribe(archived.id, session.id, 0, 340);
  topicStore.updateTopic(archived.id, { status: 'archived' }, 350);

  // list : suivis en tête (Équipe, Zoulou), puis non suivis par titre français (Alpha, Zèbre), sans les archivés.
  const listed = await mcpPost({
    jsonrpc: '2.0',
    id: 'topic-list-1',
    method: 'tools/call',
    params: { name: 'cerebro_topic', arguments: { action: 'list' } },
  });
  assert.equal(listed.statusCode, 200);
  const listResult = listed.json().result;
  assert.equal(listResult.isError, undefined);
  const listLines = listResult.content[0].text.split('\n');
  assert.deepEqual(listLines, [
    'equipe  « Équipe » · pas encore de synthèse (v0) · suivi (reçue v0)',
    'zoulou  « Zoulou » · synthèse v2 · suivi (reçue v1)',
    'alpha  « Alpha » · pas encore de synthèse (v0) · non suivi',
    'zebre  « Zèbre » · synthèse v1 · non suivi',
  ]);
  assert.throws(() => JSON.parse(listResult.content[0].text), 'pas de JSON brut');
  assert.equal(topicStore.receivedVersion(zoulou.id, session.id), 1, 'list ne modifie pas receivedVersion');

  // show sur un topic actif suivi : renvoie la synthèse texte et avance markReceived de 1 à 2.
  const shown = await mcpPost({
    jsonrpc: '2.0',
    id: 'topic-show-zoulou',
    method: 'tools/call',
    params: { name: 'cerebro_topic', arguments: { action: 'show', slug: 'zoulou' } },
  });
  assert.equal(shown.statusCode, 200);
  const showResult = shown.json().result;
  assert.equal(showResult.isError, undefined);
  assert.equal(
    showResult.content[0].text,
    [
      'zoulou  « Zoulou » · synthèse v2 · suivi (reçue v2)',
      '',
      'Synthèse Zoulou consolidée.',
      'Décisions :',
      '- D1 (2026-12-24) : Passer par MCP Streamable HTTP',
      'Questions ouvertes :',
      '- Faut-il garder les binaires en repli ?',
      'Faits :',
      '- Sandbox : 127.0.0.1 bloqué dans le terminal sandboxé',
    ].join('\n'),
  );
  assert.doesNotMatch(showResult.content[0].text, /Action propriétaire/);
  assert.equal(topicStore.receivedVersion(zoulou.id, session.id), 2, 'show avance markReceived dans topicStore');

  // Un second list reflète la version reçue avancée à v2.
  const relisted = await mcpPost({
    jsonrpc: '2.0',
    id: 'topic-list-2',
    method: 'tools/call',
    params: { name: 'cerebro_topic', arguments: { action: 'list' } },
  });
  assert.ok(
    relisted.json().result.content[0].text.split('\n').includes('zoulou  « Zoulou » · synthèse v2 · suivi (reçue v2)'),
  );

  // show sur un topic actif sans synthèse.
  const noSynth = await mcpPost({
    jsonrpc: '2.0',
    id: 'topic-show-equipe',
    method: 'tools/call',
    params: { name: 'cerebro_topic', arguments: { action: 'show', slug: 'equipe' } },
  });
  assert.equal(noSynth.json().result.isError, undefined);
  assert.equal(
    noSynth.json().result.content[0].text,
    "equipe  « Équipe » · pas encore de synthèse (v0) · suivi (reçue v0)\nCe topic n'a pas encore de synthèse.",
  );

  // show sur un topic actif non suivi : n'abonne pas la session.
  const unsubscribedShow = await mcpPost({
    jsonrpc: '2.0',
    id: 'topic-show-zebre',
    method: 'tools/call',
    params: { name: 'cerebro_topic', arguments: { action: 'show', slug: 'zebre' } },
  });
  assert.equal(unsubscribedShow.statusCode, 200);
  assert.equal(unsubscribedShow.json().result.isError, undefined);
  assert.equal(
    unsubscribedShow.json().result.content[0].text,
    'zebre  « Zèbre » · synthèse v1 · non suivi\n\nSynthèse Zèbre hors abonnement.',
  );
  assert.equal(topicStore.receivedVersion(zebre.id, session.id), null);

  // Slug manquant ou vide -> résultat MCP isError: true (pas -32602).
  for (const badShowArgs of [{ action: 'show' }, { action: 'show', slug: '' }, { action: 'show', slug: '   ' }]) {
    const missingSlug = await mcpPost({
      jsonrpc: '2.0',
      id: 'topic-missing-slug',
      method: 'tools/call',
      params: { name: 'cerebro_topic', arguments: badShowArgs },
    });
    assert.equal(missingSlug.statusCode, 200);
    const body = missingSlug.json();
    assert.equal(body.error, undefined);
    assert.equal(body.result.isError, true);
    assert.match(body.result.content[0].text, /slug/i);
  }

  // Topic introuvable ou archivé -> résultat MCP isError: true avec message exploitable.
  for (const unknownSlug of ['inexistant', 'ancien']) {
    const notFound = await mcpPost({
      jsonrpc: '2.0',
      id: `topic-404-${unknownSlug}`,
      method: 'tools/call',
      params: { name: 'cerebro_topic', arguments: { action: 'show', slug: unknownSlug } },
    });
    assert.equal(notFound.statusCode, 200);
    const body = notFound.json();
    assert.equal(body.error, undefined);
    assert.equal(body.result.isError, true);
    assert.match(body.result.content[0].text, /Topic introuvable/);
    assert.match(body.result.content[0].text, new RegExp(unknownSlug));
  }
  assert.equal(topicStore.receivedVersion(archived.id, session.id), 0, 'un topic archivé ne bouge pas');

  // Action inconnue, manquante ou arguments mal typés -> erreur JSON-RPC -32602.
  for (const invalidArgs of [
    {},
    { action: 'subscribe' },
    { action: 'delete', slug: 'zoulou' },
    { action: 123 },
    { action: 'show', slug: 42 },
    { action: 'list', extra: true },
  ]) {
    const invalid = await mcpPost({
      jsonrpc: '2.0',
      id: 'topic-invalid-params',
      method: 'tools/call',
      params: { name: 'cerebro_topic', arguments: invalidArgs },
    });
    assert.equal(invalid.statusCode, 200, JSON.stringify(invalidArgs));
    assert.equal(invalid.json().error.code, JSON_RPC_INVALID_PARAMS, JSON.stringify(invalidArgs));
  }
});

test('cerebro_tasks : CRUD, move, isolation entre sessions, erreurs (-32602 / isError) et diffusion /ws/events', async (t) => {
  const tokenA = 'tasks-session-a-token';
  const tokenB = 'tasks-session-b-token';
  const sessionA = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Session Tasks A',
      status: 'idle',
      agentSessionId: 'fake-tasks-a',
    },
    tokenA,
  );
  const sessionB = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'codex',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Session Tasks B',
      status: 'idle',
      agentSessionId: 'fake-tasks-b',
    },
    tokenB,
  );

  await app.ready();
  const wsMessages = [];
  let wsWaiters = [];
  const socket = await app.injectWS(
    '/ws/events',
    { headers: { authorization: 'Bearer browser-token' } },
    {
      onInit: (ws) =>
        ws.on('message', (data) => {
          const parsed = JSON.parse(data.toString());
          wsMessages.push(parsed);
          const remaining = [];
          for (const waiter of wsWaiters) {
            if (waiter.predicate(parsed)) waiter.resolve(parsed);
            else remaining.push(waiter);
          }
          wsWaiters = remaining;
        }),
    },
  );
  t.after(() => socket.terminate());

  const waitForWs = (fromIndex, predicate) => {
    const existing = wsMessages.slice(fromIndex).find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      wsWaiters.push({ predicate, resolve });
    });
  };

  await waitForWs(0, (msg) => msg.type === 'snapshot');
  const sessionBroadcastsFor = (targetId, fromIndex = 0) =>
    wsMessages.slice(fromIndex).filter((msg) => msg.type === 'session' && msg.session.id === targetId);

  const callTasks = (args, { sessionId = sessionA.id, token = tokenA } = {}) =>
    mcpPost(
      {
        jsonrpc: '2.0',
        id: 'tasks-call',
        method: 'tools/call',
        params: { name: 'cerebro_tasks', arguments: args },
      },
      { sessionId, token },
    );

  // 1. list à vide (aucune diffusion WebSocket).
  const beforeEmptyList = wsMessages.length;
  const emptyRes = await callTasks({ action: 'list' });
  assert.equal(emptyRes.statusCode, 200);
  assert.deepEqual(emptyRes.json().result, {
    content: [{ type: 'text', text: 'Aucune sous-tâche enregistrée.' }],
  });
  assert.equal(sessionBroadcastsFor(sessionA.id, beforeEmptyList).length, 0);

  // 2. add : crée à la fin, trim le titre, conserve la note multiligne et diffuse { type: 'session', session } relue en base.
  let mark = wsMessages.length;
  const add1 = await callTasks({
    action: 'add',
    title: '  Première étape 🧠  ',
    note: 'Ligne 1\nLigne 2',
  });
  assert.equal(add1.statusCode, 200);
  assert.equal(add1.json().result.isError, undefined);
  const text1 = add1.json().result.content[0].text;
  const match1 = /^Sous-tâche créée : \[todo\] ([0-9a-f-]+) — Première étape 🧠\n {2}Ligne 1\n {2}Ligne 2$/.exec(text1);
  assert.ok(match1, `format add inattendu : ${text1}`);
  const id1 = match1[1];
  const evAdd1 = await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);
  assert.equal(evAdd1.session.openSubtasks, 1);
  assert.deepEqual(evAdd1.session.subtasks, { done: 0, total: 1 });

  mark = wsMessages.length;
  const add2 = await callTasks({
    action: 'add',
    title: 'Deuxième étape',
    status: 'in_progress',
  });
  const text2 = add2.json().result.content[0].text;
  const match2 = /^Sous-tâche créée : \[in_progress\] ([0-9a-f-]+) — Deuxième étape$/.exec(text2);
  assert.ok(match2, `format add2 inattendu : ${text2}`);
  const id2 = match2[1];
  const evAdd2 = await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);
  assert.equal(evAdd2.session.openSubtasks, 2);
  assert.deepEqual(evAdd2.session.subtasks, { done: 0, total: 2 });

  mark = wsMessages.length;
  const add3 = await callTasks({ action: 'add', title: 'Troisième étape' });
  const match3 = /^Sous-tâche créée : \[todo\] ([0-9a-f-]+) — Troisième étape$/.exec(
    add3.json().result.content[0].text,
  );
  assert.ok(match3);
  const id3 = match3[1];
  const evAdd3 = await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);
  assert.equal(evAdd3.session.openSubtasks, 3);
  assert.deepEqual(evAdd3.session.subtasks, { done: 0, total: 3 });

  // 3. get et list : format texte compact printList, sans diffusion WebSocket.
  mark = wsMessages.length;
  const get1 = await callTasks({ action: 'get', id: id1 });
  assert.equal(get1.json().result.isError, undefined);
  assert.equal(get1.json().result.content[0].text, `[todo] ${id1} — Première étape 🧠\n  Ligne 1\n  Ligne 2`);

  const listAll = await callTasks({ action: 'list' });
  assert.equal(listAll.json().result.isError, undefined);
  assert.equal(
    listAll.json().result.content[0].text,
    [
      '3 sous-tâche(s) — 2 todo, 1 in_progress',
      `[todo] ${id1} — Première étape 🧠`,
      '  Ligne 1',
      '  Ligne 2',
      `[in_progress] ${id2} — Deuxième étape`,
      `[todo] ${id3} — Troisième étape`,
    ].join('\n'),
  );
  assert.equal(sessionBroadcastsFor(sessionA.id, mark).length, 0, 'get et list ne diffusent pas');

  // 4. update : modification partielle, effacement de note (note: '') et diffusion WebSocket avec compteurs relus en base.
  mark = wsMessages.length;
  const upd1 = await callTasks({
    action: 'update',
    id: id1,
    status: 'done',
    note: 'Vérifié\nOK',
  });
  assert.equal(upd1.json().result.isError, undefined);
  assert.equal(
    upd1.json().result.content[0].text,
    `Sous-tâche mise à jour : [done] ${id1} — Première étape 🧠\n  Vérifié\n  OK`,
  );
  const evUpd1 = await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);
  assert.equal(evUpd1.session.openSubtasks, 2);
  assert.deepEqual(evUpd1.session.subtasks, { done: 1, total: 3 });

  mark = wsMessages.length;
  const updClearNote = await callTasks({
    action: 'update',
    id: id1,
    title: '  Étape 1 terminée  ',
    note: '',
  });
  assert.equal(updClearNote.json().result.content[0].text, `Sous-tâche mise à jour : [done] ${id1} — Étape 1 terminée`);
  await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);

  for (const status of ['blocked', 'cancelled', 'todo']) {
    mark = wsMessages.length;
    const statusRes = await callTasks({ action: 'update', id: id3, status });
    assert.equal(
      statusRes.json().result.content[0].text,
      `Sous-tâche mise à jour : [${status}] ${id3} — Troisième étape`,
    );
    await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);
  }

  // 5. move : position 'first', 'last', 'after', 'before', rendu printList et diffusion WebSocket à chaque déplacement.
  mark = wsMessages.length;
  const moveFirst = await callTasks({ action: 'move', id: id3, position: 'first' });
  assert.equal(moveFirst.json().result.isError, undefined);
  assert.equal(
    moveFirst.json().result.content[0].text,
    [
      '3 sous-tâche(s) — 1 todo, 1 done, 1 in_progress',
      `[todo] ${id3} — Troisième étape`,
      `[done] ${id1} — Étape 1 terminée`,
      `[in_progress] ${id2} — Deuxième étape`,
    ].join('\n'),
  );
  await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);

  mark = wsMessages.length;
  const moveLast = await callTasks({ action: 'move', id: id3, position: 'last' });
  assert.equal(
    moveLast.json().result.content[0].text,
    [
      '3 sous-tâche(s) — 1 done, 1 in_progress, 1 todo',
      `[done] ${id1} — Étape 1 terminée`,
      `[in_progress] ${id2} — Deuxième étape`,
      `[todo] ${id3} — Troisième étape`,
    ].join('\n'),
  );
  await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);

  mark = wsMessages.length;
  const moveAfter = await callTasks({ action: 'move', id: id1, after: id2 });
  assert.equal(
    moveAfter.json().result.content[0].text,
    [
      '3 sous-tâche(s) — 1 in_progress, 1 done, 1 todo',
      `[in_progress] ${id2} — Deuxième étape`,
      `[done] ${id1} — Étape 1 terminée`,
      `[todo] ${id3} — Troisième étape`,
    ].join('\n'),
  );
  await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);

  mark = wsMessages.length;
  const moveBefore = await callTasks({ action: 'move', id: id3, before: id1 });
  const expectedMovedText = [
    '3 sous-tâche(s) — 1 in_progress, 1 todo, 1 done',
    `[in_progress] ${id2} — Deuxième étape`,
    `[todo] ${id3} — Troisième étape`,
    `[done] ${id1} — Étape 1 terminée`,
  ].join('\n');
  assert.equal(moveBefore.json().result.content[0].text, expectedMovedText);
  await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);
  assert.equal((await callTasks({ action: 'list' })).json().result.content[0].text, expectedMovedText);

  // 6. Isolation stricte entre sessions.
  assert.equal(
    (await callTasks({ action: 'list' }, { sessionId: sessionB.id, token: tokenB })).json().result.content[0].text,
    'Aucune sous-tâche enregistrée.',
  );
  mark = wsMessages.length;
  for (const crossCall of [
    { action: 'get', id: id1 },
    { action: 'update', id: id1, title: 'Piratage' },
    { action: 'delete', id: id1 },
    { action: 'move', id: id1, position: 'first' },
  ]) {
    const denied = await callTasks(crossCall, { sessionId: sessionB.id, token: tokenB });
    assert.equal(denied.statusCode, 200);
    assert.equal(denied.json().error, undefined);
    assert.equal(denied.json().result.isError, true, JSON.stringify(crossCall));
    assert.match(denied.json().result.content[0].text, /introuvable/i);
  }
  assert.equal(sessionBroadcastsFor(sessionA.id, mark).length, 0);
  assert.equal(sessionBroadcastsFor(sessionB.id, mark).length, 0);

  mark = wsMessages.length;
  const addB = await callTasks({ action: 'add', title: 'Tâche B' }, { sessionId: sessionB.id, token: tokenB });
  const idB = /^Sous-tâche créée : \[todo\] ([0-9a-f-]+) — Tâche B$/.exec(addB.json().result.content[0].text)[1];
  const evB = await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionB.id);
  assert.equal(evB.session.openSubtasks, 1);
  assert.deepEqual(evB.session.subtasks, { done: 0, total: 1 });
  assert.equal(sessionBroadcastsFor(sessionA.id, mark).length, 0, 'la session A ne reçoit rien quand B écrit');

  // move croisant une tâche de l'autre session comme cible before/after -> isError: true.
  const crossTarget = await callTasks(
    { action: 'move', id: idB, before: id1 },
    { sessionId: sessionB.id, token: tokenB },
  );
  assert.equal(crossTarget.json().result.isError, true);
  assert.equal((await callTasks({ action: 'list' })).json().result.content[0].text, expectedMovedText);

  // 7. delete : résumé court incluant l'id, diffusion WebSocket et isError si déjà supprimée.
  mark = wsMessages.length;
  const del2 = await callTasks({ action: 'delete', id: id2 });
  assert.equal(del2.json().result.isError, undefined);
  assert.equal(del2.json().result.content[0].text, `Sous-tâche supprimée : ${id2}`);
  const evDel2 = await waitForWs(mark, (msg) => msg.type === 'session' && msg.session.id === sessionA.id);
  assert.equal(evDel2.session.openSubtasks, 1);
  assert.deepEqual(evDel2.session.subtasks, { done: 1, total: 2 });

  mark = wsMessages.length;
  const delAgain = await callTasks({ action: 'delete', id: id2 });
  assert.equal(delAgain.json().result.isError, true);
  assert.equal((await callTasks({ action: 'get', id: id2 })).json().result.isError, true);
  assert.equal(sessionBroadcastsFor(sessionA.id, mark).length, 0);

  // 8. Arguments incohérents -> McpInvalidParamsError / schéma (-32602), sans diffusion WebSocket.
  mark = wsMessages.length;
  for (const invalidArgs of [
    {},
    { action: 'unknown' },
    { action: 'list', id: id1 },
    { action: 'list', title: 'X' },
    { action: 'list', extra: true },
    { action: 'get' },
    { action: 'get', id: '' },
    { action: 'get', id: '   ' },
    { action: 'get', id: id1, status: 'done' },
    { action: 'add' },
    { action: 'add', title: '' },
    { action: 'add', title: '   ' },
    { action: 'add', title: 'x'.repeat(501) },
    { action: 'add', title: 'Valide', note: 'x'.repeat(10_001) },
    { action: 'add', title: 'Valide', status: 'invalide' },
    { action: 'add', title: 'Valide', id: 'custom-id' },
    { action: 'add', title: 'Valide', position: 'first' },
    { action: 'update', status: 'done' },
    { action: 'update', id: '   ', status: 'done' },
    { action: 'update', id: id1 },
    { action: 'update', id: 'inexistant' },
    { action: 'update', id: id1, title: '   ' },
    { action: 'update', id: id1, status: 'done', position: 'last' },
    { action: 'delete' },
    { action: 'delete', id: '' },
    { action: 'delete', id: id1, title: 'Non' },
    { action: 'move', position: 'first' },
    { action: 'move', id: '' },
    { action: 'move', id: id1 },
    { action: 'move', id: id1, position: 'first', before: id3 },
    { action: 'move', id: id1, position: 'last', after: id3 },
    { action: 'move', id: id1, before: id3, after: id3 },
    { action: 'move', id: id1, position: 'first', before: id3, after: id3 },
    { action: 'move', id: id1, position: 'middle' },
    { action: 'move', id: id1, before: '   ' },
    { action: 'move', id: id1, after: '' },
    { action: 'move', id: id1, before: id1 },
    { action: 'move', id: id1, after: id1 },
    { action: 'move', id: `  ${id1}  `, before: id1 },
    { action: 'move', id: id1, position: 'first', note: 'Non' },
  ]) {
    const res = await callTasks(invalidArgs);
    assert.equal(res.statusCode, 200, JSON.stringify(invalidArgs));
    assert.equal(res.json().error?.code, JSON_RPC_INVALID_PARAMS, JSON.stringify(invalidArgs));
  }

  // 9. Identifiant introuvable avec arguments cohérents -> isError: true, sans diffusion WebSocket.
  for (const notFoundArgs of [
    { action: 'get', id: 'introuvable' },
    { action: 'update', id: 'introuvable', status: 'done' },
    { action: 'delete', id: 'introuvable' },
    { action: 'move', id: 'introuvable', position: 'first' },
    { action: 'move', id: id1, before: 'introuvable' },
    { action: 'move', id: id1, after: 'introuvable' },
  ]) {
    const res = await callTasks(notFoundArgs);
    assert.equal(res.statusCode, 200, JSON.stringify(notFoundArgs));
    assert.equal(res.json().error, undefined, JSON.stringify(notFoundArgs));
    assert.equal(res.json().result.isError, true, JSON.stringify(notFoundArgs));
    assert.match(res.json().result.content[0].text, /introuvable/i);
  }
  assert.equal(sessionBroadcastsFor(sessionA.id, mark).length, 0, 'aucune erreur ne diffuse de changement de session');
});

test('cerebro_notify sans Slack : notify (isError), ask classique (markAsked + isError), ask en sous-tâche ([SPEC-PL-9], [SPEC-PL-18]), trace hooks.jsonl et validation (-32602)', async () => {
  const hookLogPath = join(root, 'data', 'hooks.jsonl');
  const readNotifyLogs = (sessionId) => {
    try {
      return readFileSync(hookLogPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.event === 'cerebro-notify' && entry.session === sessionId);
    } catch {
      return [];
    }
  };

  const classicToken = 'notify-classic-token';
  const classicSession = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Session Notify Classique',
      status: 'running',
      agentSessionId: 'fake-notify-classic',
    },
    classicToken,
  );

  const callNotify = (args, { sessionId = classicSession.id, token = classicToken } = {}) =>
    mcpPost(
      {
        jsonrpc: '2.0',
        id: 'notify-call',
        method: 'tools/call',
        params: { name: 'cerebro_notify', arguments: args },
      },
      { sessionId, token },
    );

  // 1. notify (ask omis ou false) sans Slack en session classique -> isError: true avec le motif, sans markAsked.
  for (const args of [{ text: '  Point de contexte utile  ' }, { text: 'Second point', ask: false }]) {
    const res = await callNotify(args);
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.error, undefined);
    assert.equal(body.result.isError, true);
    assert.equal(body.result.content[0].text, "Slack n'est pas configuré");
  }
  assert.deepEqual(
    readNotifyLogs(classicSession.id).map((entry) => ({ agent: entry.agent, payload: entry.payload })),
    [
      { agent: 'claude', payload: { kind: 'notify', text: 'Point de contexte utile' } },
      { agent: 'claude', payload: { kind: 'notify', text: 'Second point' } },
    ],
  );
  const stopAfterNotify = await app.inject({
    method: 'POST',
    url: `/api/hook/${classicSession.id}`,
    headers: { 'x-cerebro-token': classicToken },
    payload: { agent: 'claude', event: 'Stop', payload: {} },
  });
  assert.equal(stopAfterNotify.statusCode, 204);
  assert.equal(db.getSession(classicSession.id).status, 'idle', 'notify sans ask ne marque pas de question');
  db.updateSession(classicSession.id, { status: 'running', attention: false, attentionReason: null });

  // 2. ask: true en session classique sans Slack -> markAsked dans l'UI puis isError: true invitant à terminer le tour.
  const classicAsk = await callNotify({ text: '  Quel environnement cible ?  ', ask: true });
  assert.equal(classicAsk.statusCode, 200);
  const classicAskBody = classicAsk.json();
  assert.equal(classicAskBody.error, undefined);
  assert.equal(classicAskBody.result.isError, true);
  assert.match(classicAskBody.result.content[0].text, /Slack n'est pas configuré/);
  assert.match(classicAskBody.result.content[0].text, /s'affichera dans Cerebro/);
  assert.match(classicAskBody.result.content[0].text, /termine ton tour/i);
  assert.equal(
    db.connection.prepare('SELECT count(*) AS n FROM task_questions WHERE session_id = ?').get(classicSession.id).n,
    0,
    'aucune TaskQuestion hors session de sous-tâche',
  );

  // La fin du tour affiche malgré tout la question dans Cerebro (markAsked).
  const stopAfterClassicAsk = await app.inject({
    method: 'POST',
    url: `/api/hook/${classicSession.id}`,
    headers: { 'x-cerebro-token': classicToken },
    payload: { agent: 'claude', event: 'Stop', payload: {} },
  });
  assert.equal(stopAfterClassicAsk.statusCode, 204);
  const waitingClassic = db.getSession(classicSession.id);
  assert.equal(waitingClassic.status, 'waiting');
  assert.equal(waitingClassic.attention, true);
  assert.equal(waitingClassic.attentionReason, 'Question : Quel environnement cible ?');

  // 3. Session de sous-tâche sans Slack ([SPEC-PL-9], [SPEC-PL-18]) : ask réussit et enregistre la TaskQuestion.
  const sub = working(db, project, { status: 'running' });
  const subAsk = await callNotify(
    { text: '  Quel format d’export préfères-tu ?  ', ask: true },
    { sessionId: sub.session.id, token: 'token' },
  );
  assert.equal(subAsk.statusCode, 200);
  const subAskBody = subAsk.json();
  assert.equal(subAskBody.error, undefined);
  assert.equal(subAskBody.result.isError, undefined);
  assert.equal(
    subAskBody.result.content[0].text,
    'Question enregistrée dans Cerebro : termine ton tour, la réponse sera tapée dans cette session.',
  );

  const openQuestions = db.connection
    .prepare("SELECT * FROM task_questions WHERE task_id = ? AND kind = 'session' AND status = 'open'")
    .all(sub.task.id);
  assert.equal(openQuestions.length, 1);
  assert.equal(openQuestions[0].session_id, sub.session.id);
  assert.equal(openQuestions[0].text, 'Quel format d’export préfères-tu ?');
  const taskEvents = db.connection
    .prepare('SELECT text FROM task_events WHERE task_id = ?')
    .all(sub.task.id)
    .map((row) => row.text);
  assert.ok(
    taskEvents.some((text) => text.includes('Question de la sous-tâche 1 : Quel format d’export préfères-tu ?')),
  );
  assert.ok(
    !taskEvents.some((text) => text.startsWith('Le message Slack')),
    "l'absence de configuration Slack n'est pas notée comme un échec d'envoi",
  );

  // En session de sous-tâche, notify sans ask exige toujours Slack -> isError: true.
  const subPlainNotify = await callNotify(
    { text: 'Simple avancement', ask: false },
    { sessionId: sub.session.id, token: 'token' },
  );
  assert.equal(subPlainNotify.statusCode, 200);
  assert.equal(subPlainNotify.json().result.isError, true);
  assert.equal(subPlainNotify.json().result.content[0].text, "Slack n'est pas configuré");

  // Borne exacte à 3 000 caractères après trim : acceptée.
  const maxText = 'q'.repeat(3_000);
  const maxAsk = await callNotify(
    { text: `   ${maxText}   `, ask: true },
    { sessionId: sub.session.id, token: 'token' },
  );
  assert.equal(maxAsk.statusCode, 200);
  assert.equal(maxAsk.json().result.isError, undefined);
  assert.equal(readNotifyLogs(sub.session.id).at(-1).payload.text.length, 3_000);

  const stopSub = await app.inject({
    method: 'POST',
    url: `/api/hook/${sub.session.id}`,
    headers: { 'x-cerebro-token': 'token' },
    payload: { agent: 'claude', event: 'Stop', payload: {} },
  });
  assert.equal(stopSub.statusCode, 204);
  assert.equal(db.getSession(sub.session.id).status, 'waiting');
  assert.equal(db.connection.prepare('SELECT status FROM task_runs WHERE id = ?').get(sub.runId).status, 'active');

  // 4. Validation des paramètres (-32602) : aucun appel à appendHookLog ni markAsked.
  const logsBeforeInvalid = readNotifyLogs(classicSession.id).length;
  for (const invalidArgs of [
    {},
    { text: '' },
    { text: '   \n\t  ' },
    { text: 'x'.repeat(3_001) },
    { text: `  ${'x'.repeat(3_001)}  ` },
    { text: 42 },
    { text: null },
    { text: 'Valide', ask: 'true' },
    { text: 'Valide', ask: 1 },
    { text: 'Valide', extra: true },
  ]) {
    const invalidRes = await callNotify(invalidArgs);
    assert.equal(invalidRes.statusCode, 200, JSON.stringify(invalidArgs));
    assert.equal(invalidRes.json().error?.code, JSON_RPC_INVALID_PARAMS, JSON.stringify(invalidArgs));
  }
  assert.equal(readNotifyLogs(classicSession.id).length, logsBeforeInvalid);
});

test('cerebro_watch : pipeline (glab/gh factices : actif, déjà terminé, list, remove, PipelineWatchError) et slack sans jeton utilisateur (SLACK_WATCH_UNCONFIGURED)', async (t) => {
  const gitlabAuth = {
    'glab auth status': {
      __exit: 0,
      stderr: 'git.test\n  ✓ Logged in to git.test as fred (keyring)\n',
    },
    'glab api --hostname git.test projects/grp%2Fapp': {
      id: 1,
      web_url: 'https://git-ci.test/grp/app',
    },
  };
  const setCiFixture = (entries) => {
    writeFileSync(fakeCiFixtureFile, JSON.stringify({ ...gitlabAuth, ...entries }));
  };
  const glabKey = (path) => `glab api --hostname git.test projects/grp%2Fapp/${path}`;
  const ghKey = (path) => `gh api --hostname github.com repos/o/r/${path}`;

  setCiFixture({
    [glabKey('pipelines/42')]: {
      id: 42,
      status: 'running',
      web_url: 'https://git-ci.test/grp/app/-/pipelines/42',
      created_at: '2026-12-25T10:00:00Z',
    },
    [glabKey('pipelines/43')]: {
      id: 43,
      status: 'failed',
      duration: 95,
      web_url: 'https://git-ci.test/grp/app/-/pipelines/43',
      created_at: '2026-12-25T10:05:00Z',
    },
    [glabKey('pipelines/43/jobs?scope[]=failed&per_page=100')]: [
      {
        name: 'unit',
        stage: 'test',
        status: 'failed',
        allow_failure: false,
        web_url: 'https://git-ci.test/grp/app/-/jobs/101',
      },
    ],
    [glabKey('pipelines/43/bridges?per_page=100')]: [],
    [ghKey('actions/runs/88')]: {
      id: 88,
      name: 'CI',
      status: 'in_progress',
      conclusion: null,
      html_url: 'https://github.com/o/r/actions/runs/88',
      run_started_at: '2026-12-25T10:10:00Z',
    },
    [ghKey('actions/runs/89')]: {
      id: 89,
      name: 'Release',
      status: 'completed',
      conclusion: 'success',
      html_url: 'https://github.com/o/r/actions/runs/89',
      run_started_at: '2026-12-25T10:12:00Z',
      updated_at: '2026-12-25T10:12:40Z',
    },
    [ghKey('pulls/4')]: {
      __exit: 4,
      stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
    },
  });
  t.after(() => writeFileSync(fakeCiFixtureFile, '{}'));

  await app.ready();
  const wsMessages = [];
  let wsWaiters = [];
  const socket = await app.injectWS(
    '/ws/events',
    { headers: { authorization: 'Bearer browser-token' } },
    {
      onInit: (ws) =>
        ws.on('message', (data) => {
          const parsed = JSON.parse(data.toString());
          wsMessages.push(parsed);
          const remaining = [];
          for (const waiter of wsWaiters) {
            if (waiter.predicate(parsed)) waiter.resolve(parsed);
            else remaining.push(waiter);
          }
          wsWaiters = remaining;
        }),
    },
  );
  t.after(() => socket.terminate());

  const waitForWs = (fromIndex, predicate) => {
    const existing = wsMessages.slice(fromIndex).find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      wsWaiters.push({ predicate, resolve });
    });
  };
  await waitForWs(0, (msg) => msg.type === 'snapshot');

  const callWatch = (args, { sessionId = session.id, token = TOKEN } = {}) =>
    mcpPost(
      {
        jsonrpc: '2.0',
        id: 'watch-call',
        method: 'tools/call',
        params: { name: 'cerebro_watch', arguments: args },
      },
      { sessionId, token },
    );

  const sessionPipelineWatches = async (sessionId = session.id, token = TOKEN) =>
    (
      await app.inject({
        method: 'GET',
        url: `/api/pipeline-watch/${sessionId}`,
        headers: { 'x-cerebro-token': token },
      })
    ).json().watches;

  // 1. list initial à vide.
  const emptyList = await callWatch({ target: 'pipeline', action: 'list' });
  assert.equal(emptyList.statusCode, 200);
  assert.deepEqual(emptyList.json().result, {
    content: [{ type: 'text', text: 'Aucune surveillance de pipeline pour cette session.' }],
  });

  // 2. add d'un pipeline GitLab actif (glab factice) + renouvellement + diffusion WebSocket.
  let mark = wsMessages.length;
  const gitlabUrl = 'https://git-ci.test/grp/app/-/pipelines/42';
  const addedGitlab = await callWatch({
    target: 'pipeline',
    action: 'add',
    url: `  ${gitlabUrl}  `,
    label: '  G131  ',
  });
  assert.equal(addedGitlab.statusCode, 200);
  assert.equal(addedGitlab.json().result.isError, undefined);
  await waitForWs(mark, (msg) => msg.type === 'pipeline-watches');
  const [gitlabWatch] = await sessionPipelineWatches();
  assert.equal(gitlabWatch.target.apiHost, 'git.test');
  assert.equal(gitlabWatch.label, 'G131');
  assert.equal(
    addedGitlab.json().result.content[0].text,
    `Surveillance ajoutée : ${describePipelineWatch(gitlabWatch)}`,
  );
  assert.match(
    addedGitlab.json().result.content[0].text,
    /^Surveillance ajoutée : \w{8} {2}https:\/\/git-ci\.test\/grp\/app\/-\/pipelines\/42 « G131 » : pipeline #42 : en cours, jusqu'au /,
  );

  const renewedGitlab = await callWatch({ target: 'pipeline', action: 'add', url: gitlabUrl });
  assert.equal(renewedGitlab.json().result.isError, undefined);
  const [gitlabWatchRenewed] = await sessionPipelineWatches();
  assert.equal(gitlabWatchRenewed.id, gitlabWatch.id);
  assert.equal(
    renewedGitlab.json().result.content[0].text,
    `Surveillance renouvelée : ${describePipelineWatch(gitlabWatchRenewed)}`,
  );

  // 3. add d'un run GitHub Actions actif (gh factice), list multi-entrées et isolation entre sessions.
  mark = wsMessages.length;
  const ghRunUrl = 'https://github.com/o/r/actions/runs/88';
  const addedGh = await callWatch({ target: 'pipeline', action: 'add', url: ghRunUrl });
  assert.equal(addedGh.json().result.isError, undefined);
  await waitForWs(mark, (msg) => msg.type === 'pipeline-watches');
  const activeWatches = await sessionPipelineWatches();
  assert.equal(activeWatches.length, 2);
  assert.equal(
    addedGh.json().result.content[0].text,
    `Surveillance ajoutée : ${describePipelineWatch(activeWatches[1])}`,
  );

  const listed = await callWatch({ target: 'pipeline', action: 'list' });
  assert.equal(listed.json().result.isError, undefined);
  assert.equal(listed.json().result.content[0].text, activeWatches.map(describePipelineWatch).join('\n'));

  const otherList = await callWatch(
    { target: 'pipeline', action: 'list' },
    { sessionId: codexSession.id, token: CODEX_TOKEN },
  );
  assert.equal(otherList.json().result.content[0].text, 'Aucune surveillance de pipeline pour cette session.');
  const crossRemove = await callWatch(
    { target: 'pipeline', action: 'remove', ref: gitlabWatch.id },
    { sessionId: codexSession.id, token: CODEX_TOKEN },
  );
  assert.equal(crossRemove.json().result.isError, true);
  assert.equal(crossRemove.json().result.content[0].text, 'Surveillance de pipeline introuvable pour cette session');

  // 4. Pipeline GitLab et run GitHub Actions déjà terminés : résumé immédiat, aucune surveillance ajoutée.
  const finishedGitlab = await callWatch({
    target: 'pipeline',
    action: 'add',
    url: 'https://git-ci.test/grp/app/-/pipelines/43',
    label: 'Vérif',
  });
  assert.equal(finishedGitlab.statusCode, 200);
  assert.equal(finishedGitlab.json().result.isError, undefined);
  assert.equal(
    finishedGitlab.json().result.content[0].text,
    [
      'Déjà terminé, aucune surveillance ajoutée :',
      '[Pipeline GitLab grp/app · pipeline #43 · Vérif] échec en 1 min 35 s',
      'https://git-ci.test/grp/app/-/pipelines/43',
      'Jobs en échec :',
      '- unit (test) https://git-ci.test/grp/app/-/jobs/101',
    ].join('\n'),
  );

  const finishedGh = await callWatch({
    target: 'pipeline',
    action: 'add',
    url: 'https://github.com/o/r/actions/runs/89',
  });
  assert.equal(finishedGh.json().result.isError, undefined);
  assert.equal(
    finishedGh.json().result.content[0].text,
    [
      'Déjà terminé, aucune surveillance ajoutée :',
      '[GitHub Actions o/r · run #89] réussi en 40 s',
      'https://github.com/o/r/actions/runs/89',
    ].join('\n'),
  );
  assert.equal((await sessionPipelineWatches()).length, 2, 'aucune surveillance ajoutée pour les cibles terminées');

  // 5. remove (par id dans ref puis par URL) et cas introuvable.
  mark = wsMessages.length;
  const removedFirst = await callWatch({ target: 'pipeline', action: 'remove', ref: gitlabWatch.id });
  assert.equal(removedFirst.json().result.isError, undefined);
  assert.equal(
    removedFirst.json().result.content[0].text,
    `Surveillance retirée : ${describePipelineWatch(activeWatches[0])}`,
  );
  await waitForWs(mark, (msg) => msg.type === 'pipeline-watches');

  mark = wsMessages.length;
  const removedSecond = await callWatch({ target: 'pipeline', action: 'remove', url: ghRunUrl });
  assert.equal(removedSecond.json().result.isError, undefined);
  assert.equal(
    removedSecond.json().result.content[0].text,
    `Surveillance retirée : ${describePipelineWatch(activeWatches[1])}`,
  );
  await waitForWs(mark, (msg) => msg.type === 'pipeline-watches');

  assert.equal(
    (await callWatch({ target: 'pipeline', action: 'list' })).json().result.content[0].text,
    'Aucune surveillance de pipeline pour cette session.',
  );
  const removeMissing = await callWatch({ target: 'pipeline', action: 'remove', ref: gitlabWatch.id });
  assert.equal(removeMissing.json().result.isError, true);
  assert.equal(removeMissing.json().result.content[0].text, 'Surveillance de pipeline introuvable pour cette session');

  // 6. PipelineWatchError -> isError: true (URL non reconnue, libellé trop long, 404, non authentifié).
  for (const [badPipelineArgs, pattern] of [
    [{ target: 'pipeline', action: 'add', url: 'https://github.com/o/r' }, /URL non reconnue/],
    [{ target: 'pipeline', action: 'add', url: gitlabUrl, label: 'x'.repeat(201) }, /Libellé invalide/],
    [{ target: 'pipeline', action: 'add', url: 'https://github.com/o/r/actions/runs/999' }, /Introuvable/],
    [{ target: 'pipeline', action: 'add', url: 'https://github.com/o/r/pull/4' }, /gh n'est pas authentifié/],
  ]) {
    const errRes = await callWatch(badPipelineArgs);
    assert.equal(errRes.statusCode, 200);
    assert.equal(errRes.json().error, undefined);
    assert.equal(errRes.json().result.isError, true);
    assert.match(errRes.json().result.content[0].text, pattern);
  }

  // 7. Slack sans CEREBRO_SLACK_USER_TOKEN -> SLACK_WATCH_UNCONFIGURED en isError: true sur add, list et remove.
  const slackPermalink = 'https://atelier.slack.com/archives/C0ATELIER01/p1700000000000100';
  for (const unconfiguredSlackArgs of [
    { target: 'slack', action: 'list' },
    { target: 'slack', action: 'add', permalink: slackPermalink, label: 'Fil PMO' },
    {
      target: 'slack',
      action: 'add',
      channel: 'C0ATELIER01',
      threadTs: '1700000000.000100',
      deliver: ['inject', 'dm'],
      since: '1699999000.000000',
    },
    { target: 'slack', action: 'add', channel: 'C0ATELIER01', threadTs: null },
    { target: 'slack', action: 'remove', ref: '1700000000.000100' },
    { target: 'slack', action: 'remove', ref: slackPermalink },
    { target: 'slack', action: 'remove', permalink: slackPermalink },
  ]) {
    const unconfRes = await callWatch(unconfiguredSlackArgs);
    assert.equal(unconfRes.statusCode, 200, JSON.stringify(unconfiguredSlackArgs));
    assert.equal(unconfRes.json().error, undefined, JSON.stringify(unconfiguredSlackArgs));
    assert.equal(unconfRes.json().result.isError, true, JSON.stringify(unconfiguredSlackArgs));
    assert.equal(unconfRes.json().result.content[0].text, SLACK_WATCH_UNCONFIGURED);
  }

  // 8. Validation du contrat d'entrée (schéma et inter-champs) -> JSON-RPC -32602.
  for (const invalidArgs of [
    {},
    { target: 'pipeline' },
    { action: 'list' },
    { target: 'jira', action: 'list' },
    { target: 'pipeline', action: 'pause' },
    { target: 'pipeline', action: 'list', extra: true },
    { target: 'pipeline', action: 'list', url: gitlabUrl },
    { target: 'pipeline', action: 'list', permalink: slackPermalink },
    { target: 'pipeline', action: 'add' },
    { target: 'pipeline', action: 'add', url: '   ' },
    { target: 'pipeline', action: 'add', url: gitlabUrl, ref: 'abc' },
    { target: 'pipeline', action: 'add', url: gitlabUrl, deliver: ['inject'] },
    { target: 'pipeline', action: 'add', url: gitlabUrl, channel: 'C0ATELIER01' },
    { target: 'pipeline', action: 'remove' },
    { target: 'pipeline', action: 'remove', ref: '   ' },
    { target: 'pipeline', action: 'remove', ref: 'abc', url: gitlabUrl },
    { target: 'pipeline', action: 'remove', ref: 'abc', label: 'Non' },
    { target: 'slack', action: 'list', url: gitlabUrl },
    { target: 'slack', action: 'list', channel: 'C0ATELIER01' },
    { target: 'slack', action: 'add' },
    { target: 'slack', action: 'add', threadTs: '1700000000.000100' },
    { target: 'slack', action: 'add', permalink: slackPermalink, channel: 'C0ATELIER01' },
    { target: 'slack', action: 'add', permalink: slackPermalink, threadTs: '1700000000.000100' },
    { target: 'slack', action: 'add', channel: 'C0ATELIER01', url: gitlabUrl },
    { target: 'slack', action: 'add', channel: 'C0ATELIER01', ref: 'abc' },
    { target: 'slack', action: 'add', channel: 'C0ATELIER01', deliver: ['email'] },
    { target: 'slack', action: 'add', channel: 'C0ATELIER01', deliver: 'inject' },
    { target: 'slack', action: 'add', channel: 'C0ATELIER01', threadTs: 123 },
    { target: 'slack', action: 'remove' },
    { target: 'slack', action: 'remove', ref: '   ' },
    { target: 'slack', action: 'remove', ref: 'abc', permalink: slackPermalink },
    { target: 'slack', action: 'remove', channel: 'C0ATELIER01' },
    { target: 'slack', action: 'remove', ref: 'abc', label: 'Non' },
  ]) {
    const invalidRes = await callWatch(invalidArgs);
    assert.equal(invalidRes.statusCode, 200, JSON.stringify(invalidArgs));
    assert.equal(invalidRes.json().error?.code, JSON_RPC_INVALID_PARAMS, JSON.stringify(invalidArgs));
  }
});

test('stateless : tools/call direct sur une nouvelle instance buildServer après fermeture de la première (même base, sans réinitialisation)', async (t) => {
  const dispose = registerCerebroMcpTool({
    name: 'factice_stateless',
    description: 'Vérifie la survie au redémarrage Fastify sans état en RAM',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: (_args, call) => `session:${call.session.id}`,
  });
  t.after(dispose);

  const auth = { loginExpiresAt: null, accessExpiresAt: null, renewedAt: null, error: null };
  t.mock.method(usageTracker, 'get', async () => [
    {
      agent: 'claude',
      account: { id: null, label: 'principal@example.com' },
      windows: [{ label: '5 h', percent: 33, minutes: 300, resetsAt: '2026-12-25T14:00:00.000Z' }],
      auth,
      updatedAt: '2026-12-25T09:00:00.000Z',
      error: null,
    },
  ]);

  // Handshake initial sur la première instance et préparation d'un topic suivi en base SQLite.
  const initRes = await mcpPost({
    jsonrpc: '2.0',
    id: 'init-before-restart',
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'agent-client', version: '1.0.0' },
    },
  });
  assert.equal(initRes.statusCode, 200);
  assert.equal(initRes.headers['mcp-session-id'], undefined);
  assert.equal((await mcpPost({ jsonrpc: '2.0', method: 'notifications/initialized' })).statusCode, 202);

  const storeBefore = new TopicStore(db);
  const restartTopic = storeBefore.createTopic({ title: 'Survie au redémarrage', projectId: project.id }, 500);
  storeBefore.saveSynthesis(
    restartTopic.id,
    {
      synthesis: {
        text: 'Synthèse conservée en base SQLite à travers le redémarrage Fastify.',
        decisions: [],
        questions: [],
        facts: [],
        actions: [],
      },
      added: [],
    },
    [],
    510,
  );
  storeBefore.subscribe(restartTopic.id, session.id, 0, 520);

  // Fermeture complète de la première instance Fastify et de la connexion SQLite auxiliaire.
  db.close();
  db = null;
  await app.close();
  app = null;

  // Nouvelle instance buildServer sur la même base CEREBRO_DATA_DIR, sans handshake initialize préalable.
  app = await buildServer();

  const directCustom = await mcpPost(
    {
      jsonrpc: '2.0',
      id: 77,
      method: 'tools/call',
      params: { name: 'factice_stateless' },
    },
    { headers: { 'mcp-session-id': 'stale-client-session-id' } },
  );
  assert.equal(directCustom.statusCode, 200);
  assert.equal(directCustom.headers['mcp-session-id'], undefined);
  assert.deepEqual(directCustom.json(), {
    jsonrpc: '2.0',
    id: 77,
    result: { content: [{ type: 'text', text: `session:${session.id}` }] },
  });

  const directUsage = await mcpPost({
    jsonrpc: '2.0',
    id: 78,
    method: 'tools/call',
    params: { name: 'cerebro_usage' },
  });
  assert.equal(directUsage.statusCode, 200);
  assert.match(
    directUsage.json().result.content[0].text,
    /^Claude · compte principal@example\.com \(cette session\)$/m,
  );

  const directTopicShow = await mcpPost({
    jsonrpc: '2.0',
    id: 79,
    method: 'tools/call',
    params: { name: 'cerebro_topic', arguments: { action: 'show', slug: restartTopic.slug } },
  });
  assert.equal(directTopicShow.statusCode, 200);
  const shownAfterRestart = directTopicShow.json().result;
  assert.equal(shownAfterRestart.isError, undefined);
  assert.equal(
    shownAfterRestart.content[0].text,
    `${restartTopic.slug}  « Survie au redémarrage » · synthèse v1 · suivi (reçue v1)\n\nSynthèse conservée en base SQLite à travers le redémarrage Fastify.`,
  );

  db = new CerebroDatabase();
  assert.equal(new TopicStore(db).receivedVersion(restartTopic.id, session.id), 1);
});
