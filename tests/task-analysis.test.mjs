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

const gate = { load: 0, name: undefined };
const pickAccount = async () => ({
  account: null,
  load: gate.load,
  ...(gate.name === undefined ? {} : { name: gate.name }),
});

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
  gate.name = undefined;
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
  assert.match(call.prompt, /deux sous-tâches n’ont jamais la même clé/);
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

/** The task as it leaves the server, with its triage. */
const withTriage = (db, id) => db.withTriage([db.getTask(id)])[0];
/** The reason the triage of a task gives for its queued analysis. */
const reasonOf = (db, id) => withTriage(db, id).triage?.analysis?.waiting ?? null;

test('[SPEC-PL-2] a queued analysis says why it waits, tells the interface once, and stops saying it when it starts', async (t) => {
  const changes = [];
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const { db, project, store, agent } = await withAnalyzer(t, null, {
    options: { onChange: (id) => changes.push(id) },
    handler: async (options, call) => {
      if (call === 1) await held;
      return answer();
    },
  });
  t.after(() => release());
  gate.load = 91.4;
  gate.name = 'claude 2';
  const first = db.createTask(project.id, 'Première', null);
  const second = db.createTask(project.id, 'Seconde', null);
  await until(() => reasonOf(db, first.id) !== null && reasonOf(db, second.id) !== null, 'the reason on both tasks');
  // The reason is the one of the queue: the account as the interface names it, the load rounded, the cap in force.
  assert.deepEqual(reasonOf(db, first.id), { kind: 'quota', name: 'claude 2', percent: 91, cap: 90 });
  assert.deepEqual(reasonOf(db, second.id), reasonOf(db, first.id));
  assert.deepEqual(statuses(store, first.id), ['queued']);

  // The queue looks again every 20 ms here: the interface is told when the line changes, not at each look.
  const told = changes.length;
  await settle(150);
  assert.equal(changes.length, told, 'no change event while the reason stays the same');

  // A new figure is a new reason, told for each task that waits.
  gate.load = 93;
  await until(() => reasonOf(db, first.id)?.percent === 93, 'the new figure');
  assert.ok(changes.includes(first.id) && changes.includes(second.id));

  gate.load = 10;
  gate.name = undefined;
  // The first analysis runs and lasts: the one queued behind it no longer waits for the quota, and stops saying so.
  await until(() => agent.calls.length === 1, 'the first analysis at work');
  assert.deepEqual(statuses(store, second.id), ['queued']);
  assert.equal(reasonOf(db, second.id), null, 'the quota lets the queue through');
  release();
  await until(() => done(store, first.id)() && done(store, second.id)(), 'both analyses once under the cap');
  assert.equal(reasonOf(db, first.id), null, 'an analysis that ran has no reason left');
  assert.equal(withTriage(db, first.id).triage.analysis.waiting, null);
});

test('[SPEC-PL-2] the ceiling shown is the one in force, and an account without a name is named by its agent', async (t) => {
  const { db, project } = await withAnalyzer(t, null, { options: { quotaCapPercent: () => 70 } });
  gate.load = 72;
  const task = db.createTask(project.id, 'Plafond réglé', null);
  await until(() => reasonOf(db, task.id) !== null, 'the reason');
  assert.deepEqual(reasonOf(db, task.id), { kind: 'quota', name: 'claude', percent: 72, cap: 70 });
});

test('[SPEC-PL-2] the reason is not given to an analysis that waits for something else: a project in pause', async (t) => {
  const { db, project } = await withAnalyzer(t);
  const other = db.createProject('Autre', root);
  db.setProjectPaused(other.id, true);
  gate.load = 95;
  const paused = db.createTask(other.id, 'En pause', null);
  const active = db.createTask(project.id, 'Active', null);
  await until(() => reasonOf(db, active.id) !== null, 'the reason on the active project');
  assert.equal(reasonOf(db, paused.id), null);
  assert.equal(
    withTriage(db, paused.id).triage?.analysis?.status,
    'queued',
    'it stays queued until the project resumes',
  );
});

test('[SPEC-PL-2] the reason goes when nothing holds the queue any more, here a project put in pause', async (t) => {
  const { db, project } = await withAnalyzer(t);
  gate.load = 95;
  const task = db.createTask(project.id, 'Mise en pause', null);
  await until(() => reasonOf(db, task.id) !== null, 'the reason');
  db.setProjectPaused(project.id, true);
  // The analyzer takes nothing now: what it said about the quota is no longer what holds this analysis.
  await until(() => reasonOf(db, task.id) === null, 'the reason cleared');
  assert.equal(withTriage(db, task.id).triage.analysis.status, 'queued');
});

test('[SPEC-PL-2] a reason written before a restart is cleared at once, before the queue looks at the quota', async (t) => {
  const { db, project, store, analyzer } = await withAnalyzer(t);
  gate.load = 95;
  const task = db.createTask(project.id, 'Avant le redémarrage', null);
  await until(() => reasonOf(db, task.id) !== null, 'the reason');
  await analyzer.stop();
  assert.notEqual(reasonOf(db, task.id), null, 'left behind by the first analyzer');
  // The second one is slow to name the account (the usage figures are being read): the old reason must not show meanwhile.
  let answerAccount;
  const slow = new Promise((resolve) => (answerAccount = resolve));
  const next = new TaskAnalyzer(db, {
    run: fakeAgent().run,
    pickAccount: () => slow,
    waitMs: 20,
  });
  next.start();
  t.after(async () => {
    answerAccount({ account: null, load: 0 });
    await next.stop();
  });
  assert.equal(reasonOf(db, task.id), null);
  answerAccount({ account: null, load: 0 });
  await until(done(store, task.id), 'the analysis once the account is known');
});

test('[SPEC-PL-2] a reason written before a restart is not believed: the queue says it again or clears it', async (t) => {
  const { db, project, store, analyzer } = await withAnalyzer(t);
  gate.load = 95;
  const task = db.createTask(project.id, 'Redémarrage', null);
  await until(() => reasonOf(db, task.id) !== null, 'the reason');
  await analyzer.stop();
  gate.load = 0;
  // A second analyzer on the same database: its start clears what the first left, then it runs the analysis.
  const next = new TaskAnalyzer(db, { run: fakeAgent().run, pickAccount, waitMs: 20 });
  next.start();
  t.after(() => next.stop());
  await until(done(store, task.id), 'the analysis after the restart');
  assert.equal(reasonOf(db, task.id), null);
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

test('[SPEC-PL-3] an analysis reads the actions already answered, and starts again when one is answered meanwhile', async (t) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const ask = (text) =>
    answer('Signer', { questions: [{ key: 'q', kind: 'action', text, options: [], blocks: ['s1'] }] });
  const { db, project, agent, analyzer, store } = await withAnalyzer(t, null, {
    handler: async (options, call) => {
      if (call === 1) return ask('Crée le certificat.');
      if (call === 2) {
        await held;
        return ask('Créez le certificat s’il n’existe pas encore.');
      }
      return answer('Signer');
    },
  });
  const read = (call) => JSON.parse(call.prompt.slice(call.prompt.indexOf('{\n'))).actionsAlreadyAnswered;
  const task = db.createTask(project.id, 'Signer l’application', null);
  await until(done(store, task.id), 'the first analysis');
  assert.deepEqual(read(agent.calls[0]), []);
  const [question] = store.questions(task.id);
  analyzer.store.enqueue(task.id, 'dependency-done');
  analyzer.poke();
  await until(() => agent.calls.length === 2, 'the second call');
  store.markAnswered(question.id, 'créé mais build KO', 'module introuvable');
  release();
  await until(() => agent.calls.length === 3 && statuses(store, task.id).at(-1) === 'done', 'the third analysis');
  assert.equal(store.list(task.id).filter((analysis) => analysis.status === 'obsolete').length, 1);
  assert.deepEqual(
    read(agent.calls[2]).map(({ request, answer: said, note }) => [request, said, note]),
    [['Crée le certificat.', 'créé mais build KO', 'module introuvable']],
  );
  assert.match(agent.calls[2].prompt, /Ne redemande jamais une action qu’il dit avoir faite/);
  assert.deepEqual(
    store.questions(task.id).filter((q) => q.status === 'open'),
    [],
    'the reworded request was not opened',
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

test('[SPEC-PL-2] the server tells the interface the reason an analysis waits, on the socket, in the list and in the pipeline', async () => {
  dataDb();
  gate.load = 91;
  gate.name = 'claude 2';
  const seed = new CerebroDatabase();
  const project = seed.createProject('Serveur', root);
  seed.close();
  const agent = fakeAgent();
  const app = await buildServer({ analyzer: { run: agent.run, pickAccount, waitMs: 20 } });
  let socket;
  try {
    await app.ready();
    const messages = [];
    socket = await app.injectWS(
      '/ws/events',
      {},
      { onInit: (ws) => ws.on('message', (data) => messages.push(JSON.parse(data.toString()))) },
    );
    const created = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.id}/tasks`,
      payload: { text: 'Tenue par le quota' },
    });
    assert.equal(created.statusCode, 201);
    const id = created.json().id;
    const reason = { kind: 'quota', name: 'claude 2', percent: 91, cap: 90 };
    const told = () => messages.filter((m) => m.type === 'task' && m.task.id === id);

    // The task leaves with its triage the moment the analyzer says why it waits (not only at the next read).
    await until(
      () =>
        told().some((m) => m.task.triage?.analysis?.waiting !== null && m.task.triage?.analysis?.waiting !== undefined),
      'the event of the reason',
    );
    assert.deepEqual(told().at(-1).task.triage.analysis.waiting, reason);
    const listed = (await app.inject({ method: 'GET', url: '/api/tasks' })).json().find((task) => task.id === id);
    assert.deepEqual(listed.triage.analysis.waiting, reason);
    const view = (await app.inject({ method: 'GET', url: '/api/pipeline' })).json();
    assert.deepEqual(view.analysisWaiting, reason);
    assert.equal(view.columns.analysis[0].detail, 'En attente : quota 91 %');

    // Under the cap the analysis runs: the reason goes, and the interface is told.
    gate.load = 10;
    await until(() => agent.calls.length === 1, 'the analysis');
    await until(() => told().at(-1).task.triage?.analysis?.waiting === null, 'the event that clears the reason');
    assert.equal((await app.inject({ method: 'GET', url: '/api/pipeline' })).json().analysisWaiting, null);
  } finally {
    socket?.terminate();
    await app.close();
    gate.name = undefined;
  }
});

test('[SPEC-PL-2] a database from before the reason gains its column and reads its analyses without one', () => {
  const file = join(root, `before-waiting-${counter++}.db`);
  const first = new CerebroDatabase(file);
  const project = first.createProject('Ancien', root);
  const task = first.createTask(project.id, 'Déjà en file', null);
  first.connection
    .prepare(
      `INSERT INTO task_analyses (id, task_id, "trigger", status, created_at) VALUES ('old', ?, 'created', 'queued', 1)`,
    )
    .run(task.id);
  first.connection.exec('ALTER TABLE task_analyses DROP COLUMN waiting');
  first.close();

  const reopened = new CerebroDatabase(file);
  try {
    const columns = reopened.connection
      .prepare('PRAGMA table_info(task_analyses)')
      .all()
      .map((column) => column.name);
    assert.ok(columns.includes('waiting'));
    assert.equal(reopened.withTriage([reopened.getTask(task.id)])[0].triage.analysis.waiting, null);
    assert.deepEqual(
      new TaskAnalysisStore(reopened).setWaiting({ kind: 'quota', name: 'claude', percent: 95, cap: 90 }),
      [task.id],
    );
  } finally {
    reopened.close();
  }
});
