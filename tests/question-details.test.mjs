import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-PL-3] « Demander des détails »: an agent explains an open question and its options, the question stays open, and
// the answer carries what the owner read.
const root = mkdtempSync(join(tmpdir(), 'cerebro-details-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { TaskAnalysisStore, taskVersion } = await import('../server/task-analysis-store.ts');
const { analysisPrompt } = await import('../server/task-analysis.ts');
const { parseAnalysisResult } = await import('../shared/analysis.ts');
const { parseTaskDecision, parseTaskQuestion } = await import('../shared/task-decision.ts');
const { MAX_TASK_LENGTH } = await import('../server/task-routes.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

const RESULT = {
  verdict: 'human',
  confidence: 0.65,
  reasons: [],
  files: [],
  subtasks: [
    { key: 'a', title: 'Filtrer', detail: '', doneCriterion: 'Fait', confidence: 0.65, after: [], questions: ['q'] },
  ],
  questions: [
    {
      key: 'q',
      kind: 'question',
      text: 'Jusqu’où corriger ?',
      options: [
        { label: 'Toutes les connexions', detail: 'Complet', proposed: true },
        { label: 'Soumission seulement', detail: 'Partiel', proposed: false },
      ],
      blocks: ['a'],
    },
  ],
  dependsOn: [],
};
const EXPLAINED = {
  text: 'Aujourd’hui, un nom de domaine peut mener à une adresse interne.',
  options: [
    { letter: 'B', detail: 'Le contrôle a lieu\nune seule fois.' },
    { letter: 'A', detail: 'Chaque connexion est contrôlée.' },
    { letter: 'Z', detail: 'Inventée' },
  ],
};

/** A task with an open question and its confirmation, behind a server whose agent is `run`. */
async function setup(t, run, text = 'Protéger l’instance') {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dataDir, `cerebro.db${suffix}`), { force: true });
  const db = new CerebroDatabase();
  const project = db.createProject('Alpha', root);
  const store = new TaskAnalysisStore(db);
  const task = db.createTask(project.id, text, null);
  const analysis = store.enqueue(task.id, 'created');
  store.start(analysis.id, { version: taskVersion(task.text), agent: 'claude', model: null, effort: null });
  store.apply(db.getTask(task.id), analysis, parseAnalysisResult(RESULT), { threshold: 0.9, launch: 'auto' });
  const automationSettings = db.getProject(project.id).automationSettings;
  db.updateProject(project.id, {
    automationSettings: {
      ...automationSettings,
      analysis: { onCreate: false, onDependencyDone: false, onDescriptionChange: false },
    },
  });
  const [question, confirm] = store.questions(task.id);
  db.close();
  const calls = [];
  const app = await buildServer({
    analyzer: {
      run: (options) => {
        calls.push(options);
        return run(options, calls.length);
      },
      // Over the quota cap: what the owner asks for himself is not held back.
      pickAccount: async () => ({ account: null, load: 100 }),
    },
  });
  t.after(() => app.close());
  const send = (method, url, payload) => app.inject({ method, url, payload });
  const read = async (id = question.id) =>
    parseTaskDecision((await send('GET', `/api/tasks/${task.id}/decision`)).json()).questions.find((q) => q.id === id);
  const ended = async (id) => {
    for (let i = 0; i < 400; i++) {
      const current = await read(id);
      if (current.details.status !== 'running') return current;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return assert.fail('the details never ended');
  };
  const ask = (id, payload = {}) => send('POST', `/api/task-questions/${id}/details`, payload);
  return { app, send, read, ended, ask, calls, task, question, confirm };
}

test('the owner asks for details: the question stays open, explained, and its answer says what was read', async (t) => {
  let release;
  const f = await setup(t, () => new Promise((resolve) => (release = () => resolve(EXPLAINED))));
  assert.equal((await f.read()).details, null, 'null, not absent: this machine can explain');
  const events = [];
  const socket = await f.app.injectWS('/ws/events');
  t.after(() => socket.terminate());
  socket.on('message', (data) => events.push(JSON.parse(data.toString()).type));

  const asked = await f.ask(f.question.id, { asked: ' C’est quoi une adresse privée ? ' });
  assert.equal(asked.statusCode, 202);
  assert.deepEqual(
    [asked.json().question.details.status, asked.json().question.details.asked],
    ['running', 'C’est quoi une adresse privée ?'],
  );
  assert.equal((await f.ask(f.question.id)).statusCode, 409, 'one request at a time');
  for (let i = 0; i < 200 && release === undefined; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const [call] = f.calls;
  assert.deepEqual([call.access, call.web, call.cwd], ['read-only', false, root]);
  const data = JSON.parse(call.prompt.slice(call.prompt.indexOf('{\n')));
  assert.equal(data.ownerRequest, 'C’est quoi une adresse privée ?');
  assert.equal(data.question.text, 'Jusqu’où corriger ?');
  assert.deepEqual(
    data.question.options.map((option) => option.letter),
    ['A', 'B'],
  );
  assert.deepEqual([data.subtasks[0].confidence, data.subtasks[0].waitsForThisQuestion], [0.65, true]);

  events.length = 0;
  release();
  const explained = await f.ended();
  assert.equal(explained.status, 'open');
  assert.equal(explained.details.status, 'done');
  assert.equal(explained.details.text, EXPLAINED.text);
  // By letter, whatever the order; an option the question has not is left out.
  assert.deepEqual(explained.details.options, [
    'Chaque connexion est contrôlée.',
    'Le contrôle a lieu\nune seule fois.',
  ]);
  for (let i = 0; i < 200 && !events.includes('pipeline'); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(events.includes('pipeline'), 'the inspector is told to read again');

  const answered = await f.send('POST', `/api/task-questions/${f.question.id}/answer`, {
    answer: 'Soumission seulement',
    note: 'Pour la v1',
  });
  assert.equal(answered.statusCode, 200);
  assert.match(
    answered.json().task.text,
    /: Soumission seulement\. Sens de ce choix : Le contrôle a lieu une seule fois\. Précision : Pour la v1\.$/,
  );
  assert.equal((await f.ask(f.question.id)).statusCode, 409, 'an answered question is not explained');
  assert.equal((await f.ask('inconnue')).statusCode, 404);
});

test('a failure is told and keeps what was explained before; the confirmation can be explained too', async (t) => {
  const f = await setup(t, async (_, call) => {
    if (call === 2) throw new Error('Claude n’a pas pu détailler la question');
    if (call === 3) return { text: ' ', options: [] };
    return EXPLAINED;
  });
  await f.ask(f.question.id);
  await f.ended();
  await f.ask(f.question.id, { asked: 'Et le coût ?' });
  const failed = await f.ended();
  assert.deepEqual(
    [failed.details.status, failed.details.error, failed.details.text],
    ['failed', 'Claude n’a pas pu détailler la question', EXPLAINED.text],
  );
  assert.match(f.calls[1].prompt, /"previousExplanation": \{/, 'the agent knows what the owner already read');
  await f.ask(f.question.id);
  assert.equal((await f.ended()).details.error, 'L’agent n’a donné aucune explication.');
  assert.equal((await f.ask(f.confirm.id)).statusCode, 202);
  assert.equal((await f.ended(f.confirm.id)).details.status, 'done');
  assert.equal((await f.ask(f.question.id, { asked: 'x'.repeat(2001) })).statusCode, 400);
});

test('[SPEC-PL-4] a confirmation asked again with another confidence drops what was explained of the former one', (t) => {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dataDir, `cerebro.db${suffix}`), { force: true });
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const store = new TaskAnalysisStore(db);
  const task = db.createTask(db.createProject('Alpha', root).id, 'Protéger l’instance', null);
  const analyze = (confidence) => {
    const analysis = store.enqueue(task.id, 'manual');
    store.start(analysis.id, { version: taskVersion(task.text), agent: 'claude', model: null, effort: null });
    const subtasks = [{ ...RESULT.subtasks[0], confidence }];
    store.apply(db.getTask(task.id), analysis, parseAnalysisResult({ ...RESULT, subtasks }), {
      threshold: 0.9,
      launch: 'auto',
    });
    return store.questions(task.id).find((entry) => entry.kind === 'confirm');
  };
  const details = { status: 'done', asked: '', at: 1, text: 'Sa confiance est de 0,65.', options: [], error: null };
  store.setDetails(analyze(0.65).id, details);
  assert.equal(analyze(0.65).details.text, details.text, 'the same question keeps its explanation');
  const changed = analyze(0.78);
  assert.match(changed.text, /0,78/);
  assert.equal(changed.details, null);
  store.setDetails(changed.id, { ...details, status: 'running' });
  assert.equal(analyze(0.7).details.status, 'running', 'a search under way ends by itself');
});

test('an answer that fits without the details is not refused because of them', async (t) => {
  const long = { ...EXPLAINED, options: [{ letter: 'A', detail: 'd'.repeat(500) }] };
  const f = await setup(t, async () => long, 'T'.repeat(MAX_TASK_LENGTH - 200));
  await f.ask(f.question.id);
  await f.ended();
  const answered = await f.send('POST', `/api/task-questions/${f.question.id}/answer`, {
    answer: 'Toutes les connexions',
  });
  assert.equal(answered.statusCode, 200);
  assert.match(answered.json().task.text, /: Toutes les connexions\.$/);
});

test('a restart says the request was cut; an analysis keeps the wording of a question being detailed', async (t) => {
  const f = await setup(
    t,
    ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('abort')))),
  );
  await f.ask(f.question.id);
  await f.app.close();
  const db = new CerebroDatabase();
  const store = new TaskAnalysisStore(db);
  assert.equal(store.getQuestion(f.question.id).details.status, 'running');
  const task = db.getTask(f.task.id);
  const prompt = analysisPrompt(db, store, task, db.getProject(task.projectId));
  assert.deepEqual(JSON.parse(prompt.slice(prompt.indexOf('{\n'))).questionsBeingDetailed, ['Jusqu’où corriger ?']);
  assert.match(prompt, /L’utilisateur lit une question sans avoir le code ni la tâche en tête/);
  db.close();
  const app = await buildServer({ analyzer: { run: async () => EXPLAINED } });
  t.after(() => app.close());
  const decision = (await app.inject({ method: 'GET', url: `/api/tasks/${f.task.id}/decision` })).json();
  const { details } = decision.questions.find((question) => question.id === f.question.id);
  assert.deepEqual([details.status, details.error], ['failed', 'Cerebro a redémarré pendant la recherche.']);
});

test('an older machine sends no details at all, which is not « none asked »', () => {
  const base = { id: 'q', taskId: 't', text: 'x', kind: 'question', status: 'open', createdAt: 1 };
  assert.equal(parseTaskQuestion(base).details, undefined);
  assert.equal(parseTaskQuestion({ ...base, details: null }).details, null);
});
