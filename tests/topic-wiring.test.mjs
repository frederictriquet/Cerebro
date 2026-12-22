import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, mock, test } from 'node:test';

// [SPEC-TP-2] The server wires what it observes to the topics: the end of a turn (hook Stop), the prompts of the hooks and
// of the input route, a task that is done. The simulated terminal accepts every input.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-topic-wiring-'));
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
const { PipelineWatcher } = await import('../server/pipeline-watches.ts');
const { buildServer } = await import('../server/index.ts');
const { markComposed } = await import('../server/composed-texts.ts');
const { TopicStore } = await import('../server/topic-store.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
mock.method(SessionManager.prototype, 'writeUserInput', () => true);
mock.method(SessionManager.prototype, 'writeInput', () => true);
// The watcher of the pipelines is read by hand: its timer is not started, and the instance is kept.
const pipelineWatchers = [];
mock.method(PipelineWatcher.prototype, 'start', function () {
  pipelineWatchers.push(this);
});
// The manager tells the collector of the prompt of each launch: its listener is kept here to call it.
const launchListeners = [];
const setListener = SessionManager.prototype.setLaunchPromptListener;
mock.method(SessionManager.prototype, 'setLaunchPromptListener', function (listener) {
  launchListeners.push(listener);
  return setListener.call(this, listener);
});
mock.method(SessionManager.prototype, 'terminalSnapshot', () => '');
mock.method(SessionManager.prototype, 'onTerminalEvent', () => () => {});

let app;
let db;
let store;
let project;
const sessions = {};

const session = (id, agent) =>
  db.createSession(
    {
      id,
      projectId: project.id,
      agent,
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: id,
      status: 'idle',
      agentSessionId: 'fake',
    },
    `token-${id}`,
  );

before(async () => {
  app = await buildServer();
  db = new CerebroDatabase();
  store = new TopicStore(db);
  project = db.createProject('Demo', root);
  for (const [name, agent] of [
    ['claude', 'claude'],
    ['codex', 'codex'],
  ]) {
    sessions[name] = session(`${name}-1`, agent);
  }
});

beforeEach(() => {
  for (const topic of store.listTopics()) store.deleteTopic(topic.id);
  db.connection.prepare('DELETE FROM topic_items').run();
});

after(async () => {
  await app.close();
  db.close();
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const items = () => db.connection.prepare('SELECT * FROM topic_items ORDER BY collected_at').all();
async function until(ready, message) {
  for (let i = 0; i < 300; i++) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(message);
}
const hook = (id, agent, event, payload) =>
  app.inject({
    method: 'POST',
    url: `/api/hook/${id}`,
    headers: { 'x-cerebro-token': `token-${id}` },
    payload: { agent, event, payload },
  });
const input = (id, payload) => app.inject({ method: 'POST', url: `/api/sessions/${id}/input`, payload });

test('the end of a turn of a subscribed session is a contribution of its topic', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'claude-1', 0);
  const response = await hook('claude-1', 'claude', 'Stop', { last_assistant_message: 'Le flux est lu.' });
  assert.equal(response.statusCode, 204);
  await until(() => items().length === 1, 'the turn end');
  assert.deepEqual(
    items().map((row) => [row.source, row.text, row.topic_id, row.attach_mode, row.session_id]),
    [['turn', 'Le flux est lu.', topic.id, 'session', 'claude-1']],
  );
});

test('the end of a turn of a session subscribed to nothing is not kept', async () => {
  await hook('claude-1', 'claude', 'Stop', { last_assistant_message: 'Fini.' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(items(), []);
});

test('a prompt reported by the hook of Claude is an item to classify, unless Cerebro typed it', async () => {
  await hook('claude-1', 'claude', 'UserPromptSubmit', { prompt: 'Ajoute le flux ICS' });
  markComposed('claude-1', '[Réponse Slack] oui');
  await hook('claude-1', 'claude', 'UserPromptSubmit', { prompt: '[Réponse Slack] oui' });
  await until(() => items().length === 1, 'the prompt');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(
    items().map((row) => [row.source, row.text, row.topic_id, row.session_id]),
    [['prompt', 'Ajoute le flux ICS', null, 'claude-1']],
  );
});

test('the field of the interface sends a prompt for Codex when it says so, and never for Claude, nor a key of the terminal', async () => {
  assert.equal((await input('codex-1', { data: 'une touche' })).statusCode, 204);
  assert.equal((await input('codex-1', { data: 'sans drapeau', prompt: false })).statusCode, 204);
  assert.equal((await input('claude-1', { data: 'pour Claude', prompt: true })).statusCode, 204);
  assert.deepEqual(items(), []);
  assert.equal((await input('codex-1', { data: 'dit à Codex', prompt: true })).statusCode, 204);
  assert.deepEqual(
    items().map((row) => [row.source, row.text, row.session_id]),
    [['prompt', 'dit à Codex', 'codex-1']],
  );
});

test('the field of the interface sends its prompt through the terminal socket the same way', async () => {
  const send = async (id, message) => {
    const socket = await app.injectWS(`/ws/term/${id}`);
    socket.send(JSON.stringify(message));
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.terminate();
  };
  await send('codex-1', { type: 'input', data: 'une touche' });
  await send('claude-1', { type: 'input', data: 'pour Claude', prompt: true });
  assert.deepEqual(items(), []);
  await send('codex-1', { type: 'input', data: 'dit à Codex', prompt: true });
  await until(() => items().length === 1, 'the prompt');
  assert.deepEqual(
    items().map((row) => [row.source, row.text, row.session_id]),
    [['prompt', 'dit à Codex', 'codex-1']],
  );
});

test('the server hands the prompt of each launch to the topics', () => {
  const [listener] = launchListeners;
  assert.equal(typeof listener, 'function');
  listener(sessions.codex, 'composé', false);
  assert.deepEqual(items(), [], 'composed by Cerebro: not collected');
  listener(sessions.codex, 'écrit au formulaire', true);
  assert.deepEqual(
    items().map((row) => [row.source, row.text, row.session_id]),
    [['prompt', 'écrit au formulaire', 'codex-1']],
  );
});

test('the end of a watched pipeline joins the topic that follows its branch', async () => {
  const topic = store.createTopic({
    title: 'Agenda',
    projectId: project.id,
    sources: [{ kind: 'branch', ref: 'feat/agenda' }],
  });
  const [watcher] = pipelineWatchers;
  const run = (status, conclusion) => ({
    id: 5,
    name: 'CI',
    status,
    conclusion,
    head_branch: 'feat/agenda',
    html_url: 'https://github.com/o/r/actions/runs/5',
    run_started_at: '2026-12-22T10:00:00Z',
    updated_at: '2026-12-22T10:01:00Z',
  });
  let current = run('in_progress', null);
  watcher.run = async (tool, args) => {
    assert.equal(tool, 'gh');
    assert.deepEqual(args, ['api', '--hostname', 'github.com', 'repos/o/r/actions/runs/5']);
    return { stdout: JSON.stringify(current), stderr: '' };
  };
  const added = await watcher.add('claude-1', { url: 'https://github.com/o/r/actions/runs/5' });
  assert.equal(added.finished, false);
  watcher.polledAt.clear();
  await watcher.poll();
  assert.deepEqual(items(), [], 'still running: nothing to tell');
  current = run('completed', 'success');
  watcher.polledAt.clear();
  await watcher.poll();
  assert.deepEqual(
    items().map((row) => [row.source, row.topic_id, row.attach_mode, row.session_id, row.url]),
    [['ci', topic.id, 'branch', 'claude-1', 'https://github.com/o/r/actions/runs/5']],
  );
  assert.match(items()[0].text, /réussi/);
});

test('a task that is done joins the topic it is linked to', async () => {
  const task = db.createTask(project.id, 'Lire le flux ICS', null);
  const topic = store.createTopic({
    title: 'Agenda',
    projectId: project.id,
    sources: [{ kind: 'task', ref: task.id }],
  });
  const response = await app.inject({ method: 'PATCH', url: `/api/tasks/${task.id}`, payload: { status: 'done' } });
  assert.equal(response.statusCode, 200);
  await until(() => items().length === 1, 'the task');
  assert.deepEqual(
    items().map((row) => [row.source, row.text, row.topic_id, row.attach_mode]),
    [['task', 'Tâche terminée : Lire le flux ICS', topic.id, 'task']],
  );
});
