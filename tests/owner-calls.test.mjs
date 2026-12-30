import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, mock, test } from 'node:test';

// [SPEC-PL-3] A task that begins to wait for its owner is told to the open pages, which beep and notify. The agent is
// simulated; the server, its analyzer and its WebSocket are the real ones.
const root = mkdtempSync(join(tmpdir(), 'cerebro-owner-calls-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { OwnerCalls } = await import('../server/owner-calls.ts');
const { parseEventsMessage } = await import('../shared/types.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await pause(20);
  }
  assert.fail(`still waiting for ${what}`);
}
const analysis = (confidence, questions = []) => ({
  verdict: 'autonomous',
  confidence,
  reasons: [],
  files: [],
  subtasks: [{ key: 's1', title: 'Faire', detail: '', doneCriterion: 'Fait', confidence, after: [], questions: [] }],
  questions,
  dependsOn: [],
});
const QUESTION = {
  key: 'q1',
  kind: 'question',
  text: 'Quel seuil de latence retenir ?',
  options: [
    { label: '150 ms', detail: '', proposed: true },
    { label: '300 ms', detail: '', proposed: false },
  ],
  blocks: ['s1'],
};

test('the pages are told when an analysis asks, and again when the answer leaves a confirmation to give', async (t) => {
  const seed = new CerebroDatabase();
  const project = seed.createProject('Serveur', root);
  seed.close();
  const results = [analysis(0.68, [QUESTION]), analysis(0.88), analysis(0.88)];
  const app = await buildServer({
    analyzer: {
      run: async () => {
        await pause(400);
        return results.shift();
      },
      pickAccount: async () => ({ account: null, load: 0 }),
      waitMs: 20,
    },
    scheduler: { intervalMs: 3_600_000 },
  });
  await app.ready();
  const messages = [];
  const socket = await app.injectWS(
    '/ws/events',
    {},
    { onInit: (ws) => ws.on('message', (data) => messages.push(JSON.parse(data.toString()))) },
  );
  t.after(async () => {
    socket.terminate();
    await app.close();
  });
  const calls = () => messages.filter(({ type }) => type === 'owner-call').map(({ call }) => call);

  const created = await app.inject({
    method: 'POST',
    url: `/api/projects/${project.id}/tasks`,
    payload: { text: 'Un saut met plus de 150 ms\nDétails' },
  });
  const task = created.json();
  await until(() => calls().length === 1, 'the call of the first analysis');
  assert.deepEqual(calls()[0], {
    taskId: task.id,
    projectId: project.id,
    projectName: 'Serveur',
    title: 'Un saut met plus de 150 ms',
    kind: 'question',
    text: 'Quel seuil de latence retenir ?',
    count: 2,
  });

  // The case of 30/12/2026: the question answered, the analysis runs again and only the confirmation is left.
  const { questions } = (await app.inject({ url: `/api/tasks/${task.id}/decision` })).json();
  const asked = questions.find(({ kind }) => kind === 'question');
  const answered = await app.inject({
    method: 'POST',
    url: `/api/task-questions/${asked.id}/answer`,
    payload: { answer: '150 ms' },
  });
  assert.equal(answered.statusCode, 200, answered.body);
  await until(() => calls().length === 2, 'the call of the confirmation left');
  const { kind, text, count } = calls()[1];
  assert.deepEqual([kind, count], ['confirm', 1]);
  assert.match(text, /^Confiance de 0,88, sous le seuil de 0,90/);

  // Analysed again with the same confidence: its owner was waiting for the end of it, and is told.
  assert.equal(
    (await app.inject({ method: 'POST', url: `/api/tasks/${task.id}/analyze`, payload: {} })).statusCode,
    202,
  );
  await until(() => calls().length === 3, 'the call after « Ré-analyser »');
  await pause(500);
  assert.equal(calls().length, 3, 'told once each time');
});

/** What the Pipeline shows, by hand; `calls` holds what was told. */
function fixture(t) {
  const db = new CerebroDatabase(':memory:');
  t.after(() => db.close());
  const project = db.createProject('Alpha', root);
  const task = db.createTask(project.id, 'Page de paiement', null);
  const view = { columns: { answer: [] }, decisions: [] };
  const calls = [];
  const logged = [];
  const reader = { fail: null };
  const watcher = new OwnerCalls(db, {
    view: async () => {
      if (reader.fail) throw reader.fail;
      return view;
    },
    onCall: (call) => calls.push(call),
    log: (cause, message) => logged.push(message),
  });
  const pending = (id, over = {}, after = []) => ({
    question: { id, taskId: task.id, kind: 'question', text: `Question ${id} ?`, status: 'open', ...over },
    projectId: project.id,
    taskTitle: 'Page de paiement',
    blockedSubtasks: 1,
    after,
  });
  const card = (over = {}) => ({
    key: `${task.id}:run`,
    runId: 'r1',
    taskId: task.id,
    projectId: project.id,
    title: 'Page de paiement',
    detail: 'settledActions is not defined',
    sessionId: null,
    questionId: null,
    ...over,
  });
  return { db, project, view, calls, logged, reader, watcher, pending, card };
}

test('what waited at the start is not told; an action is told when its turn comes, once', async (t) => {
  const f = fixture(t);
  f.view.decisions = [f.pending('old')];
  await f.watcher.look();
  assert.deepEqual(f.calls, []);
  const action = { kind: 'action', text: 'Essayer l’application' };
  f.view.decisions = [f.pending('old'), f.pending('try', action, [{ label: 'c2d8·1', title: 'Construire' }])];
  await f.watcher.look();
  assert.deepEqual(f.calls, [], '« Plus tard » asks nothing yet');
  f.view.decisions = [f.pending('old'), f.pending('try', action)];
  await f.watcher.look();
  await f.watcher.look();
  assert.deepEqual(
    f.calls.map(({ kind, text, count }) => ({ kind, text, count })),
    [{ kind: 'action', text: 'Essayer l’application', count: 1 }],
  );
});

test('work that stopped is told unless its session tells it or the project asks for no notice of failures', async (t) => {
  const f = fixture(t);
  await f.watcher.look();
  f.view.columns.answer = [f.card({ sessionId: 's1' })];
  f.view.decisions = [f.pending('typed', { kind: 'session' })];
  await f.watcher.look();
  assert.deepEqual(f.calls, [], 'the alert of the session tells both');
  f.view.decisions = [];
  f.view.columns.answer = [f.card()];
  await f.watcher.look();
  assert.equal(f.calls.length, 1);
  assert.deepEqual([f.calls[0].kind, f.calls[0].text], ['stopped', 'settledActions is not defined']);
  f.db.setProjectPlanningSettings(f.project.id, { ...f.project.planningSettings, notifyOnFailure: false });
  f.view.columns.answer = [f.card({ runId: 'r2' })];
  await f.watcher.look();
  assert.equal(f.calls.length, 1);
});

test('a reading that fails is logged, and what began to wait meanwhile is told by the next one', async (t) => {
  const f = fixture(t);
  await f.watcher.look();
  f.reader.fail = new Error('base verrouillée');
  f.view.decisions = [f.pending('q')];
  await f.watcher.look();
  assert.equal(f.logged.length, 1);
  f.reader.fail = null;
  await f.watcher.look();
  assert.equal(f.calls.length, 1);
});

test('the event is read by the page, and one that does not follow the contract is refused', () => {
  const call = {
    taskId: 't',
    projectId: 'p',
    projectName: 'A',
    title: 'T',
    kind: 'confirm',
    text: 'Lancer ?',
    count: 1,
  };
  assert.deepEqual(parseEventsMessage({ type: 'owner-call', call }), { type: 'owner-call', call });
  assert.equal(parseEventsMessage({ type: 'owner-call', call: { ...call, kind: 'autre' } }), null);
  assert.equal(parseEventsMessage({ type: 'owner-call' }), null);
});
