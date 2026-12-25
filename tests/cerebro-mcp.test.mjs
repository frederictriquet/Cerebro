import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';

const root = mkdtempSync(join(os.tmpdir(), 'cerebro-mcp-'));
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
