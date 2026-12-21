import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-PL-2] [SPEC-PL-14] The analyzer: what starts an analysis, what never does, one at a time, quota, obsolete
// results, failures, and what a restart replays. The agent is simulated: no real session or call.
const root = mkdtempSync(join(tmpdir(), 'cerebro-analysis-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { TaskAnalyzer, ANALYSIS_TIMEOUT_MS } = await import('../server/task-analysis.ts');
const { TaskAnalysisStore } = await import('../server/task-analysis-store.ts');
const { DEFAULT_AUTOMATION_SETTINGS } = await import('../shared/types.ts');
const { REVIEW_TASK_TITLE } = await import('../shared/epic-review.ts');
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

let counter = 0;
const open = () => new CerebroDatabase(join(root, `analysis-${counter++}.db`));

const answer = (title = 'Faire', overrides = {}) => ({
  verdict: 'autonomous',
  confidence: 0.95,
  reasons: ['Rien ne manque.'],
  files: ['src/a.ts'],
  subtasks: [
    { key: 's1', title, detail: 'Le détail', doneCriterion: 'Fait', confidence: 0.95, after: [], questions: [] },
  ],
  questions: [],
  dependsOn: [],
  ...overrides,
});

/** A simulated agent: records its calls and answers with what `handler(options, callNumber)` returns or throws. */
function fakeAgent(handler = () => answer()) {
  const calls = [];
  return {
    calls,
    run: async (options) => {
      calls.push(options);
      return handler(options, calls.length);
    },
  };
}

const gate = { load: 0 };
const pickAccount = async () => ({ account: null, load: gate.load });

async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`still waiting for ${what}`);
}
const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms));

/** A database, an analyzer started on it with the simulated agent, and what a test needs to look inside. */
async function withAnalyzer(t, setup, { handler, options = {} } = {}) {
  const db = open();
  gate.load = 0;
  const agent = fakeAgent(handler);
  const project = db.createProject('Alpha', root);
  const seeded = setup?.(db, project);
  const analyzer = new TaskAnalyzer(db, { run: agent.run, pickAccount, waitMs: 20, ...options });
  analyzer.start();
  t.after(async () => {
    await analyzer.stop();
    db.close();
  });
  return { db, project, agent, analyzer, store: analyzer.store, seeded };
}

const statuses = (store, id) => store.list(id).map((analysis) => analysis.status);
const done = (store, id) => () => store.list(id).some((analysis) => analysis.status === 'done');

test('a created task is analyzed once, on the project’s Découpage settings, and the result is applied', async (t) => {
  const { db, project, agent, store } = await withAnalyzer(t);
  const task = db.createTask(project.id, 'Ajouter une page d’accueil\nAvec un titre.', null);
  await until(done(store, task.id), 'the analysis');
  assert.equal(agent.calls.length, 1);
  const [call] = agent.calls;
  assert.equal(call.agent, 'claude');
  assert.equal(call.model, 'sonnet');
  assert.equal(call.effort, 'high');
  assert.equal(call.cwd, root);
  assert.equal(call.access, 'read-only');
  assert.equal(call.web, false);
  assert.equal(call.timeoutMs, ANALYSIS_TIMEOUT_MS);
  assert.equal(call.claudeAccount, null, 'the account the analyzer chose is the one the agent runs on');
  assert.match(call.prompt, /Ajouter une page d’accueil/);
  const [analysis] = store.list(task.id);
  assert.equal(analysis.trigger, 'created');
  assert.equal(analysis.verdict, 'autonomous');
  assert.equal(analysis.agent, 'claude');
  assert.ok(analysis.taskVersion);
  assert.ok(analysis.startedAt && analysis.finishedAt);
  assert.deepEqual(
    store.subtasks(task.id).map((subtask) => [subtask.title, subtask.status, subtask.position]),
    [['Faire', 'todo', 1]],
  );
});

test('a changed text and a finished dependency each queue the analysis their project setting allows', async (t) => {
  const { db, project, agent, store } = await withAnalyzer(t);
  const waiting = db.createTask(project.id, 'Attendre', null);
  const first = db.createTask(project.id, 'Première', null);
  await until(() => agent.calls.length === 2 && store.list(first.id).every((a) => a.status === 'done'), 'creations');
  db.updateTask(waiting.id, { dependsOn: [first.id] });
  db.updateTask(waiting.id, { text: 'Attendre, autrement' });
  await until(() => store.list(waiting.id).filter((a) => a.status === 'done').length === 2, 'text analysis');
  db.updateTask(first.id, { status: 'done' });
  await until(() => store.list(waiting.id).filter((a) => a.status === 'done').length === 3, 'dependency analysis');
  assert.deepEqual(
    store.list(waiting.id).map((analysis) => analysis.trigger),
    ['created', 'description-changed', 'dependency-done'],
  );
  assert.equal(store.list(first.id).length, 1, 'a finished task is not analyzed again');

  db.setProjectAutomationSettings(project.id, {
    ...DEFAULT_AUTOMATION_SETTINGS,
    analysis: { onCreate: false, onDependencyDone: false, onDescriptionChange: false },
  });
  const quiet = db.createTask(project.id, 'Silencieuse', null);
  db.updateTask(quiet.id, { text: 'Silencieuse, modifiée' });
  await settle();
  assert.equal(store.list(quiet.id).length, 0, 'every trigger is off');
  assert.equal(agent.calls.length, 4);
});

test('commands, review tasks, started tasks, delegation sources and tasks taken over are not analyzed on their own', async (t) => {
  const { db, project, agent, store } = await withAnalyzer(t);
  const other = db.createProject('Beta', root);
  const command = db.createTask(project.id, 'npm test', null, null, {
    type: 'command',
    commandId: 'c',
    completion: 'manual',
  });
  const review = db.createTask(project.id, `${REVIEW_TASK_TITLE}\nLire.`, null);
  const started = db.createTask(project.id, 'Déjà en cours', null);
  const source = db.createTask(project.id, 'À confier', null);
  const taken = db.createTask(project.id, 'Je m’en charge', null);
  // The three that can be analyzed are, at creation; the command and the review task never enter the queue.
  await until(() => agent.calls.length === 3, 'the analyses of the three tasks that are analyzed');
  await settle();
  db.updateTask(started.id, { status: 'started' });
  db.updateTask(taken.id, { automation: 'manual' });
  const copy = db.createTask(other.id, 'À confier', null, null, { type: 'llm' }, source.id);
  db.updateTask(source.id, { text: 'À confier, précisé' });
  db.updateTask(started.id, { text: 'Déjà en cours, précisé' });
  db.updateTask(taken.id, { text: 'Je m’en charge, précisé' });
  await until(done(store, copy.id), 'the analysis of the copy');
  await settle();
  assert.deepEqual(store.list(command.id), [], 'a command is never queued');
  assert.deepEqual(store.list(review.id), [], 'an epic review task is never queued');
  assert.deepEqual(
    store.list(source.id).map((a) => a.trigger),
    ['created'],
    'the source of a delegation is no longer analyzed: its copy is',
  );
  assert.equal(store.list(started.id).length, 1, 'a started task is not analyzed again');
  assert.equal(store.list(taken.id).length, 1, 'a task taken over ignores the automatic triggers');
});

test('the check at the start closes an analysis whose task is no longer eligible, without calling the agent', async (t) => {
  const { db, project, agent, store } = await withAnalyzer(t);
  gate.load = 95;
  const task = db.createTask(project.id, 'Reprise', null);
  const second = db.createTask(project.id, 'Reprise aussi', null);
  await settle();
  db.updateTask(task.id, { automation: 'manual' });
  db.updateTask(second.id, { status: 'done' });
  gate.load = 10;
  await until(
    () => statuses(store, task.id)[0] === 'obsolete' && statuses(store, second.id)[0] === 'obsolete',
    'closing',
  );
  assert.equal(agent.calls.length, 0);
  assert.match(store.list(task.id)[0].error, /automatisation/);
  assert.match(store.list(second.id)[0].error, /plus à faire/);
});

test('a manual analysis runs for a task taken over and for a project in pause, which holds its automatic ones', async (t) => {
  const { db, project, agent, analyzer, store } = await withAnalyzer(t);
  gate.load = 95;
  const held = db.createTask(project.id, 'Retenue', null);
  const asked = db.createTask(project.id, 'Demandée', null);
  db.updateTask(asked.id, { automation: 'manual' });
  // The owner asks for an analysis of the second one: its own queue entry is replaced by a manual one.
  store.close(store.list(asked.id)[0].id, 'obsolete', 'remplacée');
  assert.ok(store.enqueue(asked.id, 'manual'));
  db.setProjectPaused(project.id, true);
  gate.load = 0;
  await until(done(store, asked.id), 'the manual analysis');
  await settle();
  assert.equal(agent.calls.length, 1, 'the pause held the automatic analysis of the other task');
  assert.deepEqual(statuses(store, held.id), ['queued']);
  db.setProjectPaused(project.id, false);
  analyzer.poke();
  await until(done(store, held.id), 'the analysis once the project resumes');
});

test('the analyses run one at a time, in the order they were queued, and a task is queued once', async (t) => {
  let running = 0;
  let peak = 0;
  const order = [];
  const { db, project, agent, store } = await withAnalyzer(t, null, {
    handler: async (options) => {
      running++;
      peak = Math.max(peak, running);
      order.push(JSON.parse(options.prompt.slice(options.prompt.indexOf('{'))).task.text);
      await settle(30);
      running--;
      return answer();
    },
  });
  const a = db.createTask(project.id, 'Un', null);
  const b = db.createTask(project.id, 'Deux', null);
  const c = db.createTask(project.id, 'Trois', null);
  db.updateTask(c.id, { text: 'Trois bis' });
  db.updateTask(c.id, { text: 'Trois ter' });
  await until(() => [a, b, c].every((task) => store.list(task.id).every((x) => x.status === 'done')), 'the queue');
  assert.equal(peak, 1);
  assert.deepEqual(order.slice(0, 3), ['Un', 'Deux', 'Trois ter']);
  assert.equal(store.list(c.id).length, 1, 'two edits while one is queued add no analysis');
  assert.equal(agent.calls.length, order.length);
});

test('above the quota the analysis waits queued, and runs once the load drops', async (t) => {
  const { db, project, agent, store } = await withAnalyzer(t);
  gate.load = 95;
  const task = db.createTask(project.id, 'Quota', null);
  await settle(150);
  assert.equal(agent.calls.length, 0);
  assert.deepEqual(statuses(store, task.id), ['queued']);
  gate.load = 89;
  await until(done(store, task.id), 'the analysis once under the cap');
  assert.equal(agent.calls.length, 1);
});

test('a text changed while the agent reads makes the result obsolete, and the task is analyzed again on the new text', async (t) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const { db, project, agent, store } = await withAnalyzer(t, null, {
    handler: async (options, call) => {
      if (call === 1) await held;
      return answer(call === 1 ? 'Ancien découpage' : 'Nouveau découpage');
    },
  });
  db.setProjectAutomationSettings(project.id, {
    ...DEFAULT_AUTOMATION_SETTINGS,
    analysis: { onCreate: true, onDependencyDone: true, onDescriptionChange: false },
  });
  const task = db.createTask(project.id, 'Avant', null);
  await until(() => agent.calls.length === 1, 'the first call');
  db.updateTask(task.id, { text: 'Après' });
  release();
  await until(done(store, task.id), 'the second analysis');
  assert.deepEqual(statuses(store, task.id), ['obsolete', 'done']);
  assert.deepEqual(
    store.list(task.id).map((analysis) => analysis.trigger),
    ['created', 'created'],
    'replayed with the same trigger, even where text changes do not queue an analysis',
  );
  assert.match(agent.calls[1].prompt, /Après/);
  assert.deepEqual(
    store.subtasks(task.id).map((subtask) => subtask.title),
    ['Nouveau découpage'],
  );
});

test('an invalid answer fails the analysis with its message, keeps the previous split and is not retried', async (t) => {
  const { db, project, agent, store } = await withAnalyzer(t, null, {
    handler: (options, call) => (call === 1 ? answer('Découpage valable') : answer('x', { verdict: 'peut-être' })),
  });
  const task = db.createTask(project.id, 'Ça va rater', null);
  await until(done(store, task.id), 'the first analysis');
  db.updateTask(task.id, { text: 'Ça va rater, modifiée' });
  await until(() => statuses(store, task.id).includes('failed'), 'the failure');
  assert.match(store.list(task.id)[1].error, /verdict/);
  await settle(150);
  assert.equal(agent.calls.length, 2, 'a failure is never retried by itself');
  assert.deepEqual(
    store.subtasks(task.id).map((subtask) => subtask.title),
    ['Découpage valable'],
  );
});

test('an agent that throws, and a project folder that is gone, fail the analysis with a readable message', async (t) => {
  const { db, project, store } = await withAnalyzer(t, null, {
    handler: () => {
      throw new Error('L’analyse a dépassé trois minutes.');
    },
  });
  const slow = db.createTask(project.id, 'Trop long', null);
  await until(() => statuses(store, slow.id)[0] === 'failed', 'the failure');
  assert.equal(store.list(slow.id)[0].error, 'L’analyse a dépassé trois minutes.');

  const lost = db.createProject('Perdu', join(root, 'does-not-exist'));
  const orphan = db.createTask(lost.id, 'Sans dossier', null);
  await until(() => statuses(store, orphan.id)[0] === 'failed', 'the missing folder');
  assert.match(store.list(orphan.id)[0].error, /dossier du projet/);
});

test('nothing starts from the rows already there: only an analysis that was running or waiting is replayed', async (t) => {
  const { db, agent, store, seeded } = await withAnalyzer(
    t,
    (db, project) => {
      // What the sample data of the test base holds: tasks never analyzed, analyses ended every way, open questions.
      const never = db.createTask(project.id, 'Jamais analysée', null);
      const ended = ['done', 'failed', 'obsolete', 'interrupted'].map((status, index) => {
        const task = db.createTask(project.id, `Terminée ${index}`, null);
        const row = new TaskAnalysisStore(db);
        const analysis = row.enqueue(task.id, 'created');
        row.start(analysis.id, { version: 'v', agent: 'claude', model: null, effort: null });
        if (status !== 'done') row.close(analysis.id, status, 'x');
        else db.connection.prepare(`UPDATE task_analyses SET status = 'done' WHERE id = ?`).run(analysis.id);
        return task;
      });
      db.connection
        .prepare(
          `INSERT INTO task_questions (id, task_id, kind, text, options, status, created_at) VALUES ('q', ?, 'question', 'Quoi ?', '[]', 'open', 1)`,
        )
        .run(ended[0].id);
      return { never, ended };
    },
    {},
  );
  await settle(250);
  assert.equal(agent.calls.length, 0);
  assert.deepEqual(statuses(store, seeded.never.id), []);
  assert.equal(
    db.connection.prepare(`SELECT COUNT(*) AS n FROM task_analyses WHERE status IN ('queued', 'running')`).get().n,
    0,
  );
});

test('a restart puts an analysis that was running back in the queue, once, and replays a queued one', async () => {
  const db = open();
  gate.load = 0;
  const project = db.createProject('Alpha', root);
  const running = db.createTask(project.id, 'Interrompue', null);
  const queued = db.createTask(project.id, 'En file', null);
  const store = new TaskAnalysisStore(db);
  const interrupted = store.enqueue(running.id, 'description-changed');
  store.start(interrupted.id, { version: 'v', agent: 'claude', model: 'sonnet', effort: 'high' });
  store.enqueue(queued.id, 'created');
  const agent = fakeAgent();
  const analyzer = new TaskAnalyzer(db, { run: agent.run, pickAccount, waitMs: 20 });
  analyzer.start();
  try {
    await until(() => done(analyzer.store, running.id)() && done(analyzer.store, queued.id)(), 'the replays');
    assert.deepEqual(statuses(analyzer.store, running.id), ['interrupted', 'done']);
    assert.deepEqual(
      analyzer.store.list(running.id).map((a) => a.trigger),
      ['description-changed', 'description-changed'],
    );
    assert.equal(agent.calls.length, 2, 'one call for each, none twice');
  } finally {
    await analyzer.stop();
  }
  // A second restart replays nothing.
  const again = fakeAgent();
  const next = new TaskAnalyzer(db, { run: again.run, pickAccount, waitMs: 20 });
  next.start();
  await settle(200);
  await next.stop();
  assert.equal(again.calls.length, 0);
  db.close();
});

test('stopping the analyzer during an analysis leaves it running for the next start, and writes nothing more', async () => {
  const db = open();
  gate.load = 0;
  const project = db.createProject('Alpha', root);
  const agent = fakeAgent(
    (options) =>
      new Promise((resolve, reject) =>
        options.signal.addEventListener('abort', () => reject(new Error('Analyse annulée.'))),
      ),
  );
  const analyzer = new TaskAnalyzer(db, { run: agent.run, pickAccount, waitMs: 20 });
  analyzer.start();
  const task = db.createTask(project.id, 'Fermeture', null);
  await until(() => agent.calls.length === 1, 'the call');
  await analyzer.stop();
  assert.deepEqual(statuses(analyzer.store, task.id), ['running'], 'neither failed nor ended');

  const replay = fakeAgent();
  const next = new TaskAnalyzer(db, { run: replay.run, pickAccount, waitMs: 20 });
  next.start();
  await until(done(next.store, task.id), 'the replay');
  await next.stop();
  assert.deepEqual(statuses(next.store, task.id), ['interrupted', 'done']);
  assert.equal(replay.calls.length, 1);
  db.close();
});

function dataDb() {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dataDir, `cerebro.db${suffix}`), { force: true });
}

test('buildServer analyzes nothing unless it is given an analyzer, then analyzes what the routes create', async () => {
  dataDb();
  gate.load = 0;
  const seed = new CerebroDatabase();
  const project = seed.createProject('Serveur', root);
  seed.close();
  const countAnalyses = () => {
    const db = new CerebroDatabase();
    try {
      return db.connection.prepare('SELECT COUNT(*) AS n FROM task_analyses').get().n;
    } finally {
      db.close();
    }
  };

  const plain = await buildServer();
  try {
    const created = await plain.inject({
      method: 'POST',
      url: `/api/projects/${project.id}/tasks`,
      payload: { text: 'Sans analyseur' },
    });
    assert.equal(created.statusCode, 201);
    await settle(200);
    assert.equal(countAnalyses(), 0);
  } finally {
    await plain.close();
  }

  const agent = fakeAgent();
  const app = await buildServer({ analyzer: { run: agent.run, pickAccount, waitMs: 20 } });
  try {
    await settle(200);
    assert.equal(agent.calls.length, 0, 'starting with a task never analyzed does not analyze it');
    const created = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.id}/tasks`,
      payload: { text: 'Avec analyseur' },
    });
    assert.equal(created.statusCode, 201);
    await until(() => agent.calls.length === 1, 'the analysis of the created task');
    await until(() => countAnalyses() === 1, 'its row');
  } finally {
    await app.close();
  }
});
