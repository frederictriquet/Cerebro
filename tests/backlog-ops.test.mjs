import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { working } from './fixtures/working-subtask.mjs';

const root = mkdtempSync(join(os.tmpdir(), 'cerebro-backlog-ops-'));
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
const { registerCerebroMcpTool } = await import('../server/cerebro-mcp.ts');
const ops = await import('../server/backlog-ops.ts');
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

const WORDING = {
  stepDone: "l'action step_done",
  steps: 'step_done et step_fail',
  newEpic: "action add avec 'epic'",
};
const CLI_COMMAND = /cerebro-backlog|--[a-z]/;

// Runs `operation(ctx, session)` with the context the server gives to an MCP tool.
async function throughMcp(app, session, operation) {
  let result;
  const dispose = registerCerebroMcpTool({
    name: 'backlog_ops_probe',
    description: 'probe',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: (_args, call) => {
      result = operation(call.ctx, call.session);
      return 'ok';
    },
  });
  try {
    const response = await app.inject({
      method: 'POST',
      url: `/api/mcp/${session.id}`,
      headers: { 'x-cerebro-token': 'token' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'backlog_ops_probe', arguments: {} } },
    });
    assert.equal(response.json().result?.content[0].text, 'ok', response.body);
  } finally {
    dispose();
  }
  return result;
}

test('a refusal names the commands of its caller, those of the CLI by default', async (t) => {
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  const other = db.createProject('Beta', root);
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
  const foreign = db.createTask(other.id, 'Ailleurs', null);
  const step = working(db, project);

  const cases = [
    {
      status: 409,
      session: step.session,
      run: (ctx, s, wording) => ops.closeTask(ctx, s, step.task.id, wording),
      cli: /cerebro-backlog --step-done "résumé"/,
      mcp: /clos la sous-tâche avec l'action step_done :/,
    },
    {
      status: 409,
      session,
      run: (ctx, s, wording) => ops.closeStep(ctx, s, 'fini', wording),
      cli: /: --step-done et --step-fail ne servent/,
      mcp: /: step_done et step_fail ne servent/,
    },
    {
      status: 409,
      session,
      run: (ctx, s, wording) => ops.failStep(ctx, s, 'raté', wording),
      cli: /: --step-done et --step-fail ne servent/,
      mcp: /: step_done et step_fail ne servent/,
    },
    {
      status: 400,
      session,
      run: (ctx, s, wording) => ops.addEpic(ctx, s, 'Beta', { title: 'Epic', taskIds: [foreign.id] }, wording),
      cli: /\(--new-epic\)$/,
      mcp: /\(action add avec 'epic'\)$/,
    },
  ];
  for (const { status, session: acting, run, cli, mcp } of cases) {
    const byDefault = await throughMcp(app, acting, (ctx, s) => run(ctx, s));
    assert.equal(byDefault.ok, false);
    assert.equal(byDefault.status, status);
    assert.match(byDefault.message, cli);
    const reworded = await throughMcp(app, acting, (ctx, s) => run(ctx, s, WORDING));
    assert.equal(reworded.status, status);
    assert.match(reworded.message, mcp);
    assert.doesNotMatch(reworded.message, CLI_COMMAND);
  }
  assert.equal(db.getTask(step.task.id).status, 'started');
  assert.deepEqual(db.listEpics(), []);
});
