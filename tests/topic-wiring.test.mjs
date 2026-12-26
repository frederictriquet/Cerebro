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
const managers = [];
const setListener = SessionManager.prototype.setLaunchPromptListener;
mock.method(SessionManager.prototype, 'setLaunchPromptListener', function (listener) {
  launchListeners.push(listener);
  managers.push(this);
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

// [SPEC-TP-5] The news of the topics a session follows go with its prompt: Claude's hook is answered with them.
const synthesis = (text = 'Le point.') => ({ text, decisions: [], questions: [], facts: [], actions: [] });
const publish = (topic, added, text) =>
  store.saveSynthesis(topic.id, { synthesis: synthesis(text), added }, [], Date.now());
const decided = (n, text) => ({ kind: 'decision', ref: `D${n}`, text });
const answerOf = (text) => ({
  hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text },
});
const submit = (id = 'claude-1', prompt = 'Continue') => hook(id, 'claude', 'UserPromptSubmit', { prompt });
const lastVersion = (topic, id = 'claude-1') => store.receivedVersion(topic.id, id);

test('the hook of Claude is answered with the synthesis at the first turn, then the news, then nothing', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'claude-1', 0);
  assert.equal((await submit()).statusCode, 204, 'nothing to say yet');
  publish(topic, [decided(1, 'Un')], 'Le point.');
  const first = await submit();
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json(), answerOf('[Topic « Agenda » · synthèse]\nLe point.'));
  assert.match(first.headers['content-type'], /application\/json/);
  assert.equal((await submit()).statusCode, 204, 'received once');
  publish(topic, [decided(2, 'Deux')]);
  assert.deepEqual(
    (await submit()).json(),
    answerOf(
      [
        '[Topic « Agenda » · nouveautés depuis ton dernier tour]',
        '- D2 : Deux',
        'Synthèse complète : `cerebro_topic` avec `action: "show"` et `slug: "agenda"` (sans cet outil : cerebro-topic show agenda)',
      ].join('\n'),
    ),
  );
  assert.equal(lastVersion(topic), 2);
});

test('the prompt is collected as before, and the news that answer it are not a contribution', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'claude-1', 0);
  publish(topic, [decided(1, 'Un')]);
  assert.equal((await submit('claude-1', 'Ajoute le flux ICS')).statusCode, 200);
  await until(() => items().length === 1, 'the prompt');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(
    items().map((row) => [row.source, row.text]),
    [['prompt', 'Ajoute le flux ICS']],
  );
});

test('only the start of a turn of Claude carries the news: not another event, not another agent', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'claude-1', 0);
  store.subscribe(topic.id, 'codex-1', 0);
  publish(topic, [decided(1, 'Un')]);
  for (const event of ['Stop', 'PostToolUse', 'Notification', 'SessionStart', 'PreToolUse']) {
    const answer = await hook('claude-1', 'claude', event, { last_assistant_message: 'fini', tool_name: 'Read' });
    assert.equal(answer.statusCode, 204, event);
  }
  assert.equal((await hook('codex-1', 'codex', 'UserPromptSubmit', { prompt: 'x' })).statusCode, 204);
  assert.equal(lastVersion(topic), 0, 'nothing was received by those');
  assert.equal(lastVersion(topic, 'codex-1'), 0);
});

test('with the injection switched off for the project the hook adds nothing and the session is not moved on', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'claude-1', 0);
  publish(topic, [decided(1, 'Un')]);
  db.setProjectTopicSettings(project.id, {
    sources: ['slack'],
    threshold: 0.75,
    keepUnclassifiedDays: 30,
    injectNews: false,
  });
  try {
    assert.equal((await submit()).statusCode, 204);
    assert.equal(lastVersion(topic), 0);
  } finally {
    db.setProjectTopicSettings(project.id, null);
  }
  assert.equal((await submit()).statusCode, 200);
});

test('a failure while the news are made never blocks the prompt, and shows on the screen of the lots', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'claude-1', 0);
  publish(topic, [decided(1, 'Un')]);
  const stub = mock.method(TopicStore.prototype, 'pendingNews', () => {
    throw new Error('lecture impossible');
  });
  try {
    assert.equal((await submit()).statusCode, 204);
  } finally {
    stub.mock.restore();
  }
  const lots = (await app.inject({ method: 'GET', url: '/api/topic-lots' })).json();
  assert.ok(lots.errors.some((entry) => entry.source === 'news' && /lecture impossible/.test(entry.message)));
  assert.equal(lastVersion(topic), 0);
  assert.equal((await submit()).statusCode, 200, 'the next turn is served');
});

const asSession = (id, url) => app.inject({ method: 'GET', url, headers: { 'x-cerebro-token': `token-${id}` } });

test('cerebro-topic list: the active topics, whether the session follows each and what it has received', async () => {
  const followed = store.createTopic({ title: 'Suivi', projectId: project.id });
  store.createTopic({ title: 'Zèbre', projectId: null });
  store.createTopic({ title: 'Alpha', projectId: null });
  store.createTopic({ title: 'Libre', projectId: null });
  store.createTopic({ title: 'Éclair', projectId: project.id });
  const archived = store.createTopic({ title: 'Rangé', projectId: project.id });
  store.updateTopic(archived.id, { status: 'archived' });
  publish(followed, [], 'Le point.');
  store.subscribe(followed.id, 'claude-1', 1);
  const answer = await asSession('claude-1', '/api/topic-session/claude-1');
  assert.equal(answer.statusCode, 200);
  assert.deepEqual(
    answer.json().topics.map((entry) => [entry.slug, entry.title, entry.version, entry.subscribed, entry.received]),
    [
      ['suivi', 'Suivi', 1, true, 1],
      ['alpha', 'Alpha', 0, false, null],
      ['eclair', 'Éclair', 0, false, null],
      ['libre', 'Libre', 0, false, null],
      ['zebre', 'Zèbre', 0, false, null],
    ],
  );
  assert.equal(typeof answer.json().topics[0].updatedAt, 'number');
});

test('cerebro-topic show: the whole synthesis; reading it is receiving it for a session that follows the topic', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'claude-1', 0);
  publish(topic, [decided(1, 'Un')], 'Le point.');
  publish(topic, [decided(2, 'Deux')], 'Le point, mis à jour.');
  const answer = await asSession('claude-1', '/api/topic-session/claude-1?slug=agenda');
  assert.equal(answer.statusCode, 200);
  assert.equal(answer.json().text, 'Le point, mis à jour.');
  assert.deepEqual(
    [answer.json().topic.slug, answer.json().topic.version, answer.json().topic.received],
    ['agenda', 2, 2],
  );
  assert.equal(lastVersion(topic), 2);
  assert.equal((await submit()).statusCode, 204, 'nothing left to tell at the next turn');
});

test('cerebro-topic show leaves a session that does not follow the topic unsubscribed, and a topic with no synthesis unread', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  const bare = await asSession('claude-1', '/api/topic-session/claude-1?slug=agenda');
  assert.equal(bare.json().text, null);
  assert.equal(bare.json().topic.subscribed, false);
  publish(topic, [], 'Le point.');
  assert.equal((await asSession('claude-1', '/api/topic-session/claude-1?slug=agenda')).json().text, 'Le point.');
  assert.equal(lastVersion(topic), null, 'no subscription is made by reading');
  store.subscribe(topic.id, 'codex-1', 0);
  const other = await asSession('codex-1', '/api/topic-session/codex-1?slug=agenda');
  assert.equal(other.json().topic.received, 1);
});

test('cerebro-topic: unknown or archived topics are not found, and the session token is required', async () => {
  const archived = store.createTopic({ title: 'Rangé', projectId: project.id });
  store.updateTopic(archived.id, { status: 'archived' });
  assert.equal((await asSession('claude-1', '/api/topic-session/claude-1?slug=absent')).statusCode, 404);
  assert.equal((await asSession('claude-1', '/api/topic-session/claude-1?slug=range')).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/topic-session/claude-1' })).statusCode, 403);
  const wrong = await app.inject({
    method: 'GET',
    url: '/api/topic-session/claude-1',
    headers: { 'x-cerebro-token': 'token-codex-1' },
  });
  assert.equal(wrong.statusCode, 403);
});

// [SPEC-TP-5] The field « Envoyer un message » and the mobile instruction: the agents whose hook cannot add context get the
// news of their topics in front of the message, and the topics collect the message alone.
const writtenSince = (count) =>
  SessionManager.prototype.writeUserInput.mock.calls.slice(count).map((call) => call.arguments);

test("the field of the interface puts the news in front of what the user writes for Codex, and the prompt stays the user's", async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'codex-1', 0);
  publish(topic, [decided(1, 'Un')], 'Le point.');
  const written = SessionManager.prototype.writeUserInput.mock.calls.length;
  assert.equal((await input('codex-1', { data: 'dit à Codex', prompt: true })).statusCode, 204);
  assert.deepEqual(writtenSince(written), [['codex-1', '[Topic « Agenda » · synthèse] Le point. dit à Codex']]);
  assert.deepEqual(
    items().map((row) => [row.source, row.text]),
    [['prompt', 'dit à Codex']],
  );
  assert.equal(lastVersion(topic, 'codex-1'), 1, 'moved on once the text is written');
  assert.equal((await input('codex-1', { data: 'encore', prompt: true })).statusCode, 204);
  assert.deepEqual(writtenSince(written).slice(1), [['codex-1', 'encore']], 'nothing new, nothing in front');
});

test('the field of the interface leaves a key of the terminal, and Claude, with the text as it is', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'codex-1', 0);
  store.subscribe(topic.id, 'claude-1', 0);
  publish(topic, [decided(1, 'Un')], 'Le point.');
  const written = SessionManager.prototype.writeUserInput.mock.calls.length;
  assert.equal((await input('codex-1', { data: 'une touche' })).statusCode, 204);
  assert.equal((await input('codex-1', { data: 'sans drapeau', prompt: false })).statusCode, 204);
  assert.equal((await input('claude-1', { data: 'pour Claude', prompt: true })).statusCode, 204);
  assert.deepEqual(writtenSince(written), [
    ['codex-1', 'une touche'],
    ['codex-1', 'sans drapeau'],
    ['claude-1', 'pour Claude'],
  ]);
  assert.equal(lastVersion(topic, 'codex-1'), 0);
  assert.equal(lastVersion(topic, 'claude-1'), 0, 'its hook gives the news');
});

test('a message that could not be written does not move the session on, and is not collected', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'codex-1', 0);
  publish(topic, [decided(1, 'Un')], 'Le point.');
  SessionManager.prototype.writeUserInput.mock.mockImplementationOnce(() => false);
  assert.equal((await input('codex-1', { data: 'perdu', prompt: true })).statusCode, 409);
  assert.equal(lastVersion(topic, 'codex-1'), 0);
  assert.deepEqual(items(), []);
  assert.equal((await input('codex-1', { data: 'reçu', prompt: true })).statusCode, 204);
  assert.equal(lastVersion(topic, 'codex-1'), 1);
});

test('the news given to a text of the manager never exceed the room it is told it has', () => {
  const [manager] = managers;
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'codex-1', 1);
  publish(topic, [], 'Le point.');
  const added = Array.from({ length: 30 }, (_, n) => decided(n + 1, `Décision numéro ${n + 1} ${'é'.repeat(80)}`));
  publish(topic, added);
  const news = manager.promptNews('codex-1', 1200);
  assert.ok(news.text.length <= 1200);
  assert.match(news.text, /Suite coupée \(1200 caractères\)/);
  assert.equal(lastVersion(topic, 'codex-1'), 1, 'asking is not receiving');
});

test('the terminal socket puts the news in front of a message of the user the same way', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'codex-1', 0);
  publish(topic, [decided(1, 'Un')], 'Le point.');
  const send = async (id, message) => {
    const socket = await app.injectWS(`/ws/term/${id}`);
    socket.send(JSON.stringify(message));
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.terminate();
  };
  const written = SessionManager.prototype.writeUserInput.mock.calls.length;
  await send('codex-1', { type: 'input', data: 'une touche' });
  assert.equal(lastVersion(topic, 'codex-1'), 0);
  await send('codex-1', { type: 'input', data: 'dit à Codex', prompt: true });
  await until(() => items().length === 1, 'the prompt');
  assert.deepEqual(writtenSince(written), [
    ['codex-1', 'une touche'],
    ['codex-1', '[Topic « Agenda » · synthèse] Le point. dit à Codex'],
  ]);
  assert.equal(items()[0].text, 'dit à Codex');
  assert.equal(lastVersion(topic, 'codex-1'), 1);
});

test('the terminal socket does not move the session on when the message could not be written', async () => {
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'codex-1', 0);
  publish(topic, [decided(1, 'Un')], 'Le point.');
  SessionManager.prototype.writeUserInput.mock.mockImplementationOnce(() => false);
  const socket = await app.injectWS('/ws/term/codex-1');
  socket.send(JSON.stringify({ type: 'input', data: 'perdu', prompt: true }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  socket.terminate();
  assert.equal(lastVersion(topic, 'codex-1'), 0);
  assert.deepEqual(items(), [], 'a message that was not written is not a prompt');
});

test('the manager hands the news to what Cerebro types for the other agents, and never to Claude', () => {
  const [manager] = managers;
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'claude-1', 0);
  store.subscribe(topic.id, 'codex-1', 0);
  publish(topic, [decided(1, 'Un')], 'Le point.');
  assert.equal(manager.promptNews('claude-1'), null, 'Claude has its hook');
  assert.equal(lastVersion(topic), 0);
  assert.equal(manager.promptNews('absent'), null);
  const news = manager.promptNews('codex-1');
  assert.equal(news.text, '[Topic « Agenda » · synthèse]\nLe point.');
  assert.equal(lastVersion(topic, 'codex-1'), 0, 'not moved on until the text is written');
  news.commit();
  assert.equal(lastVersion(topic, 'codex-1'), 1);
  assert.equal(manager.promptNews('codex-1'), null);
});

test('what the manager hands the other agents never exceeds what is typed into a terminal, while the hook may give more', async () => {
  const [manager] = managers;
  const topic = store.createTopic({ title: 'Agenda', projectId: project.id });
  store.subscribe(topic.id, 'claude-1', 1);
  store.subscribe(topic.id, 'codex-1', 1);
  publish(topic, [], 'Le point.');
  const added = Array.from({ length: 60 }, (_, n) => decided(n + 1, `Décision numéro ${n + 1} ${'é'.repeat(80)}`));
  publish(topic, added);
  assert.ok(manager.promptNews('codex-1').text.length <= 3000);
  const answer = await submit();
  assert.equal(answer.statusCode, 200);
  assert.ok(answer.json().hookSpecificOutput.additionalContext.length > 3000);
  assert.ok(answer.json().hookSpecificOutput.additionalContext.length <= 8000);
});
