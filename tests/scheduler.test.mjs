import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-PL-5] [SPEC-PL-6] [SPEC-PL-7] The queue of the scheduler: which sub-task is ready, in which order, what holds it
// back (caps, quota, window, suspension) and what a launch records. The sessions are simulated.
const root = mkdtempSync(join(tmpdir(), 'cerebro-scheduler-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
const { CerebroDatabase } = await import('../server/db.ts');
const { Scheduler } = await import('../server/scheduler.ts');
const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
const { PROJECT_CHANGED } = await import('../server/provenance.ts');
const { parseAutomationSettings } = await import('../shared/types.ts');
const { DEFAULT_TOPIC_MACHINE_SETTINGS } = await import('../shared/topic-settings.ts');
const { TopicCollector } = await import('../server/topic-collector.ts');
const { TopicStore } = await import('../server/topic-store.ts');
const { DEFAULT_PLANNING_SETTINGS, compareQueueEntries } = await import('../shared/scheduler.ts');
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function fixture({ maxSessions = 4, quota = 90, topics = false } = {}) {
  const directory = join(root, `case-${counter++}`);
  mkdirSync(directory, { recursive: true });
  const db = new CerebroDatabase(join(directory, 'db.sqlite'));
  const settings = new SchedulerSettingsStore(join(directory, 'settings'));
  settings.update({ maxSessions, quotaPercent: quota });
  const launched = [];
  let load = 0;
  let failures = [];
  const clock = { at: new Date(2026, 11, 21, 12, 0).getTime() };
  const workspaces = {
    describe: () => null,
    launchOptions: (taskId) => ({ isolateForTask: taskId }),
    readUpdate: async () => ({ answer: { status: 'unchanged' }, head: 'h1', fingerprint: 'f1' }),
  };
  const topicStore = new TopicStore(db);
  const collector = new TopicCollector(db, topicStore, { settings: () => ({ ...DEFAULT_TOPIC_MACHINE_SETTINGS }) });
  const scheduler = new Scheduler(db, settings, workspaces, {
    ...(topics ? { topics: collector } : {}),
    createSession: async (project, overrides, options) => {
      launched.push({ project, overrides, options });
      if (failures.length) {
        const failure = failures.shift();
        throw failure instanceof Error ? failure : new Error(failure);
      }
      const id = randomUUID();
      return db.createSession(
        {
          id,
          projectId: project.id,
          agent: overrides.agent ?? 'claude',
          mode: 'auto',
          model: null,
          effort: null,
          prompt: overrides.prompt ?? '',
          title: options.title ?? 'Session',
          status: 'running',
          agentSessionId: null,
          subtaskId: options.subtaskId ?? null,
        },
        'token',
      );
    },
    now: () => clock.at,
    pickAccount: async () => ({ account: 'second', load }),
    retryWaitMs: 1,
  });
  const project = (name = 'Alpha', configure = {}) => {
    const created = db.createProject(name, join(directory, name));
    db.setProjectAutomationSettings(
      created.id,
      parseAutomationSettings({ launch: 'validated', threshold: 0.9, ...configure.automation }),
    );
    return db.getProject(created.id);
  };
  const sql = db.connection;
  /** A task with an analysis and sub-tasks: `[confidence, status]` each. */
  const task = (owner, subtasks = [[0.95]], { validated = true, text = 'Faire le travail', ...fields } = {}) => {
    const created = db.createTask(owner.id, text, null);
    sql
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at)
         VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
      )
      .run(randomUUID(), created.id);
    const ids = subtasks.map(([confidence, status = 'todo'], index) => {
      const id = randomUUID();
      sql
        .prepare(
          `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'Le détail', 'Le critère', ?, ?, 1, 1)`,
        )
        .run(id, created.id, index + 1, `Étape ${index + 1}`, confidence, status);
      return id;
    });
    db.updateTask(created.id, { ...(validated ? { validatedAt: 1 } : {}), ...fields });
    return { id: created.id, subtasks: ids };
  };
  const session = (owner, status = 'running') =>
    db.createSession(
      {
        id: randomUUID(),
        projectId: owner.id,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'À la main',
        status,
        agentSessionId: null,
      },
      'token',
    );
  return {
    db,
    topicStore,
    collector,
    settings,
    scheduler,
    launched,
    clock,
    project,
    task,
    session,
    sql,
    setLoad: (value) => {
      load = value;
    },
    failNext: (...messages) => {
      failures = [...messages];
    },
    items: async () => (await scheduler.plan()).items,
    held: async () => Object.fromEntries((await scheduler.plan()).items.map((item) => [item.taskId, item.hold])),
  };
}

test('a validated task with a ready sub-task starts, and the run, the sub-task and the task record it', async () => {
  const f = fixture();
  const alpha = f.project();
  const { id, subtasks } = f.task(alpha, [[0.95], [0.95]]);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 1);
  const { overrides, options } = f.launched[0];
  assert.match(overrides.prompt, /Étape 1/);
  // [SPEC-MCP-1] The MCP tools first, then the commands for a session without them.
  assert.match(overrides.prompt, /`cerebro_backlog` avec `action: "step_done"`[^]*cerebro-backlog --step-done/);
  assert.match(overrides.prompt, /`cerebro_notify` avec `ask: true`[^]*cerebro-notify --ask/);
  assert.match(overrides.prompt, /`action: "step_fail"`[^]*cerebro-backlog --step-fail/);
  assert.match(overrides.prompt, /L’action `done` est refusée dans cette session/);
  assert.equal(options.title, 'Faire le travail ·1');
  assert.equal(options.subtaskId, subtasks[0]);
  assert.equal(options.rememberDefaults, false);
  assert.equal(options.isolateForTask, id, 'the first sub-task makes the copy of the task');
  assert.equal(options.claudeAccount, 'second');

  const run = f.scheduler.runs.open(id);
  assert.equal(run.status, 'active');
  const row = f.sql.prepare('SELECT status, session_id FROM task_subtasks WHERE id = ?').get(subtasks[0]);
  assert.equal(row.status, 'in_progress');
  const stored = f.db.getTask(id);
  assert.equal(stored.status, 'started');
  assert.equal(stored.sessionId, row.session_id);
  assert.equal(f.db.listTaskEvents?.(id)?.some?.((event) => event.kind === 'launched') ?? true, true);
  // The next tick starts nothing more for this task: its sub-task is in progress.
  await f.scheduler.tick();
  assert.equal(f.launched.length, 1);
});

test('what keeps a task out of the queue', async () => {
  const f = fixture();
  const alpha = f.project();
  const base = f.task(alpha);
  const manual = f.task(alpha, [[0.95]], { automation: 'manual' });
  const finished = f.task(alpha, [[0.95]], { status: 'done' });
  const analyzing = f.task(alpha, [[0.95]]);
  f.sql
    .prepare(
      `INSERT INTO task_analyses (id, task_id, "trigger", status, created_at) VALUES (?, ?, 'manual', 'queued', 2)`,
    )
    .run(randomUUID(), analyzing.id);
  const command = f.task(alpha, [[0.95]], { execution: { type: 'command', command: 'echo' } });
  const dependent = f.task(alpha, [[0.95]]);
  f.db.updateTask(dependent.id, { dependsOn: [base.id] });
  const waiting = f.task(alpha, [[0.95]]);
  f.sql
    .prepare(
      "INSERT INTO task_questions (id, task_id, kind, text, created_at) VALUES ('q', ?, 'question', 'Quoi ?', 1)",
    )
    .run(waiting.id);
  const notAnalyzed = f.db.createTask(alpha.id, 'Jamais analysée', null);
  const unvalidated = f.task(alpha, [[0.95]], { validated: false });
  const inEpic = f.task(alpha, [[0.95]]);
  const epic = f.db.createEpic(alpha.id, 'Epic', '', null, null, null);
  f.sql
    .prepare('INSERT INTO epic_runs (id, epic_id, data) VALUES (?, ?, ?)')
    .run(
      'r',
      epic.id,
      JSON.stringify({ id: 'r', epicId: epic.id, projectId: alpha.id, status: 'running', members: [inEpic.id] }),
    );

  const queued = (await f.items()).map((item) => item.taskId);
  assert.deepEqual(queued, [base.id]);
  for (const excluded of [manual, finished, analyzing, command, dependent, waiting, unvalidated, inEpic])
    assert.equal(queued.includes(excluded.id), false, excluded.id);
  assert.equal(queued.includes(notAnalyzed.id), false);
  // « Lancer » leaves out the owner's validation and the dependencies, not these.
  assert.equal((await f.scheduler.launch(manual.id)).reason, 'La tâche est hors de l’automatisation');
  assert.equal((await f.scheduler.launch(command.id)).reason, 'Une commande se lance sans validation');
  assert.equal((await f.scheduler.launch(analyzing.id)).reason, 'Analyse en cours');
  assert.equal((await f.scheduler.launch(inEpic.id)).reason, 'Un epic en cours la traite');
  assert.equal((await f.scheduler.launch(waiting.id)).reason, 'Aucune sous-tâche prête');
  assert.equal(f.launched.length, 0);
});

test('a sub-task waits for the sub-task it follows, and the next one is ready once that one is done', async () => {
  const f = fixture();
  const alpha = f.project();
  const { id, subtasks } = f.task(alpha, [[0.95], [0.95]]);
  f.sql
    .prepare("INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES (?, 'subtask', ?)")
    .run(subtasks[1], subtasks[0]);
  assert.equal((await f.items())[0].subtaskId, subtasks[0]);
  // The first one is done and its run is open: the second continues the task.
  f.sql.prepare("UPDATE task_subtasks SET status = 'done', summary = 'Fait ainsi' WHERE id = ?").run(subtasks[0]);
  f.scheduler.runs.start(id, false);
  f.scheduler.runs.update(f.scheduler.runs.open(id).id, { status: 'active' });
  f.db.updateTask(id, { status: 'started' });
  const items = await f.items();
  assert.equal(items.length, 1);
  assert.equal(items[0].subtaskId, subtasks[1]);
  await f.scheduler.tick();
  assert.match(f.launched[0].overrides.prompt, /Résumé de la sous-tâche précédente : Fait ainsi/);
  assert.match(f.launched[0].overrides.prompt, /- 1\. Étape 1/);
});

test('a task that is not validated starts alone only when the project launches by itself and every sub-task is sure', async () => {
  const f = fixture();
  const manual = f.project('Manuel');
  const auto = f.project('Auto', { automation: { launch: 'auto' } });
  const waitsForOwner = f.task(manual, [[0.99]], { validated: false });
  const sure = f.task(auto, [[0.95], [0.9]], { validated: false });
  const unsure = f.task(auto, [[0.95], [0.89]], { validated: false });
  const unscored = f.task(auto, [[null]], { validated: false });
  const queued = (await f.items()).map((item) => item.taskId);
  assert.deepEqual(queued, [sure.id]);
  assert.equal(queued.includes(waitsForOwner.id) || queued.includes(unsure.id) || queued.includes(unscored.id), false);
});

test('the queue follows the continuing task, the manual rank, what a sub-task unblocks, the age and the rank in the task', async () => {
  const entry = (overrides) => ({
    continuing: false,
    manualRank: null,
    unblocks: 0,
    taskCreatedAt: 10,
    position: 1,
    ...overrides,
  });
  const order = [
    entry({ continuing: true, taskCreatedAt: 99 }),
    entry({ manualRank: 1, taskCreatedAt: 99 }),
    entry({ manualRank: 2 }),
    entry({ unblocks: 3, taskCreatedAt: 99 }),
    entry({ unblocks: 1 }),
    entry({ taskCreatedAt: 5 }),
    entry({ taskCreatedAt: 10, position: 1 }),
    entry({ taskCreatedAt: 10, position: 2 }),
  ];
  for (let i = 0; i < order.length; i++)
    for (let j = 0; j < order.length; j++)
      assert.equal(Math.sign(compareQueueEntries(order[i], order[j])), Math.sign(i - j), `${i} before ${j}`);

  const f = fixture();
  const alpha = f.project();
  const first = f.task(alpha, [[0.95]], { text: 'Première' });
  const second = f.task(alpha, [[0.95]], { text: 'Deuxième' });
  const third = f.task(alpha, [[0.95]], { text: 'Troisième' });
  const waiting = f.task(alpha, [[0.95], [0.95]], { text: 'Dépend de la troisième' });
  f.db.updateTask(waiting.id, { dependsOn: [third.id] });
  assert.deepEqual(
    (await f.items()).map((item) => item.taskId).filter((id) => id !== waiting.id),
    [third.id, first.id, second.id],
    'the third task unblocks two sub-tasks',
  );
  f.db.updateTask(second.id, { queueRank: 1 });
  assert.equal((await f.items())[0].taskId, second.id, 'a manual rank comes first');
});

test('the machine cap counts every session at work, those opened by hand included, and the idle ones do not count', async () => {
  const f = fixture({ maxSessions: 2 });
  const alpha = f.project();
  const beta = f.project('Beta');
  f.settings.update({ maxSessions: 2 });
  f.session(alpha);
  f.session(beta, 'idle');
  f.session(beta, 'exited');
  const one = f.task(alpha, [[0.95]], { text: 'Une' });
  const two = f.task(beta, [[0.95]], { text: 'Deux' });
  const held = await f.held();
  assert.equal(held[one.id], null);
  assert.match(held[two.id], /Plafond de sessions atteint \(2\/2\)/);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 1);
  assert.equal(f.launched[0].project.id, alpha.id);
});

test('the project cap lets the next project go, and a task that goes on does not take a second place', async () => {
  const f = fixture({ maxSessions: 10 });
  const alpha = f.project();
  const beta = f.project('Beta');
  f.db.setProjectPlanningSettings(alpha.id, { ...DEFAULT_PLANNING_SETTINGS, parallel: 1 });
  const a1 = f.task(alpha, [[0.95]], { text: 'A1' });
  const a2 = f.task(alpha, [[0.95]], { text: 'A2' });
  const b1 = f.task(beta, [[0.95]], { text: 'B1' });
  const held = await f.held();
  assert.equal(held[a1.id], null);
  assert.match(held[a2.id], /Plafond du projet atteint \(1\/1\)/);
  assert.equal(held[b1.id], null);
  await f.scheduler.tick();
  assert.deepEqual(f.launched.map((launch) => launch.project.name).sort(), ['Alpha', 'Beta']);
  // The task of Alpha that is between two sub-tasks keeps its place: its next sub-task is not held by the cap.
  const g = fixture({ maxSessions: 10 });
  const gamma = g.project('Gamma');
  g.db.setProjectPlanningSettings(gamma.id, { ...DEFAULT_PLANNING_SETTINGS, parallel: 1 });
  const goes = g.task(gamma, [[0.95, 'done'], [0.95]]);
  g.scheduler.runs.start(goes.id, false);
  g.scheduler.runs.update(g.scheduler.runs.open(goes.id).id, { status: 'active' });
  g.db.updateTask(goes.id, { status: 'started' });
  assert.equal((await g.held())[goes.id], null);
});

test('a cap of zero launches nothing, at start-up or after a validation: only « Lancer » starts a task', async () => {
  const f = fixture({ maxSessions: 0 });
  const alpha = f.project();
  const ready = f.task(alpha, [[0.95]], { validated: false });
  const validated = f.task(alpha, [[0.95]]);
  // The state of the user's instance: caps written by hand, tasks waiting.
  for (let i = 0; i < 3; i++) await f.scheduler.tick();
  assert.equal(f.launched.length, 0, 'start-up');
  f.db.updateTask(ready.id, { validatedAt: Date.now() });
  await f.scheduler.tick();
  assert.equal(f.launched.length, 0, 'after a validation');
  assert.equal(f.scheduler.runs.listOpen().length, 0);
  assert.match((await f.held())[validated.id], /Plafond de sessions atteint \(0\/0\)/);

  const result = await f.scheduler.launch(validated.id);
  assert.equal(result.started, true, result.reason);
  assert.equal(f.launched.length, 1, '« Lancer » starts outside the caps');
  await f.scheduler.tick();
  assert.equal(f.launched.length, 1, 'and nothing else with it');

  // The file is read again each pass: raising the cap by hand lets the other task go.
  writeFileSync(f.settings.path, JSON.stringify({ maxSessions: 3 }));
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2);
});

test('the quota of the account holds a launch, the planning window and the suspension too', async () => {
  const f = fixture();
  const alpha = f.project();
  const { id } = f.task(alpha);
  f.setLoad(90);
  assert.match((await f.held())[id], /Quota atteint \(90 % sur 90 %\)/);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 0);
  f.setLoad(89);
  assert.equal((await f.held())[id], null);

  f.db.setProjectPlanningSettings(alpha.id, { ...DEFAULT_PLANNING_SETTINGS, window: { start: '22:00', end: '06:00' } });
  assert.match((await f.held())[id], /Hors de la fenêtre de planification \(22:00–06:00\)/);
  f.clock.at = new Date(2026, 11, 21, 23, 30).getTime();
  assert.equal((await f.held())[id], null);

  f.settings.update({ suspended: true });
  assert.equal((await f.held())[id], 'Planificateur suspendu');
  await f.scheduler.tick();
  assert.equal(f.launched.length, 0);
  f.settings.update({ suspended: false });
  writeFileSync(f.settings.path, '{ not json');
  assert.match((await f.held())[id], /illisible/);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 0, 'a settings file that cannot be read starts nothing');

  const paused = f.project('Pause');
  f.db.setProjectPaused(paused.id, true);
  const tasked = f.task(paused);
  writeFileSync(f.settings.path, JSON.stringify({ maxSessions: 4 }));
  assert.equal((await f.held())[tasked.id], undefined, 'a paused project starts nothing by itself');
  assert.equal((await f.scheduler.launch(tasked.id)).started, true, 'but « Lancer » still starts its tasks');
});

test('« Lancer » starts the first ready sub-task outside the caps and says why when it cannot', async () => {
  const f = fixture({ maxSessions: 0 });
  const alpha = f.project();
  const base = f.task(alpha, [[0.95]], { text: 'Base' });
  const dependent = f.task(alpha, [[0.95]], { text: 'Dépendante' });
  f.db.updateTask(dependent.id, { dependsOn: [base.id] });
  f.setLoad(100);

  const refused = await f.scheduler.launch(dependent.id);
  assert.deepEqual([refused.started, refused.reason], [false, 'Attend 1 tâche(s) dont elle dépend']);
  assert.equal(f.launched.length, 0);
  const anyway = await f.scheduler.launch(dependent.id, true);
  assert.equal(anyway.started, true, anyway.reason);
  assert.equal(f.launched.length, 1, 'quota and caps are left out too');
  assert.equal((await f.scheduler.launch(dependent.id, true)).reason, 'Une sous-tâche est en cours');
  assert.equal((await f.scheduler.launch('absent')).reason, 'Tâche introuvable');
  const unanalyzed = f.db.createTask(alpha.id, 'Sans analyse', null);
  assert.equal((await f.scheduler.launch(unanalyzed.id)).reason, 'Tâche pas encore analysée');
  const finished = f.task(alpha, [[0.95]], { status: 'done' });
  assert.equal((await f.scheduler.launch(finished.id)).reason, 'Tâche déjà terminée');
});

test('a launch that fails is recorded on the run and never repeated by itself', async () => {
  const f = fixture();
  const alpha = f.project();
  const { id, subtasks } = f.task(alpha);
  f.failNext('Agent introuvable');
  await f.scheduler.tick();
  const run = f.scheduler.runs.list(id)[0];
  assert.equal(run.status, 'failed');
  assert.equal(run.reason, 'Agent introuvable');
  assert.equal(f.sql.prepare('SELECT status FROM task_subtasks WHERE id = ?').get(subtasks[0]).status, 'todo');
  assert.equal(f.db.getTask(id).status, 'todo');
  await f.scheduler.tick();
  assert.equal(f.launched.length, 1, 'no automatic retry');
  assert.equal((await f.held())[id], undefined, 'the task leaves the queue until its owner decides');
  assert.equal((await f.scheduler.launch(id)).reason, 'Une exécution a échoué : relancez-la ou annulez-la');
});

test('[SPEC-PL-7] a launch that failed, first or between two sub-tasks, is told with the task and starts again by « Relancer »', async () => {
  const f = fixture();
  const { id, subtasks } = f.task(f.project(), [[0.95], [0.95]]);
  const status = (index) => f.sql.prepare('SELECT status FROM task_subtasks WHERE id = ?').get(subtasks[index]).status;
  const sent = () => f.db.withTriage([f.db.getTask(id)])[0];
  f.failNext('Agent introuvable');
  await f.scheduler.tick();
  const [run] = f.scheduler.runs.list(id);
  assert.deepEqual(sent().failedRun, { id: run.id, reason: 'Agent introuvable' });
  assert.equal((await f.scheduler.execution.retry(run.id)).started, true);
  assert.equal(status(0), 'in_progress');
  assert.equal(sent().failedRun, null);

  // The first sub-task is done; the launch of the next one hits a fault of the code.
  f.scheduler.runs.setSubtask(subtasks[0], { status: 'done' });
  f.db.updateTask(id, { sessionId: null });
  f.failNext(new ReferenceError('settledActions is not defined'));
  await f.scheduler.tick();
  assert.deepEqual([status(0), status(1), sent().status], ['done', 'todo', 'started']);
  assert.equal(sent().failedRun.reason, 'Erreur interne de Cerebro au lancement : settledActions is not defined');
  assert.equal((await f.scheduler.execution.retry(run.id)).started, true);
  assert.equal(status(1), 'in_progress');
  assert.equal(f.scheduler.runs.list(id).length, 1, 'the same run');
});

test('a copy refused because the project changed is tried again before the run is classed as failed', async () => {
  const f = fixture();
  const alpha = f.project();
  const { id } = f.task(alpha);
  f.failNext(`${PROJECT_CHANGED} : relancez la session.`, `${PROJECT_CHANGED} : relancez la session.`);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 3);
  assert.equal(f.scheduler.runs.open(id).status, 'active');

  const g = fixture();
  const beta = g.project();
  const lost = g.task(beta);
  g.failNext(...Array(3).fill(`${PROJECT_CHANGED} : relancez la session.`));
  await g.scheduler.tick();
  assert.equal(g.launched.length, 3);
  assert.equal(g.scheduler.runs.list(lost.id)[0].status, 'failed');
  assert.match(g.scheduler.runs.list(lost.id)[0].reason, /Le projet a changé pendant son isolation/);
});

test('two passes at once start a task once', async () => {
  const f = fixture();
  const alpha = f.project();
  f.task(alpha);
  await Promise.all([f.scheduler.tick(), f.scheduler.tick(), f.scheduler.launch(f.db.listTasks()[0].id)]);
  assert.equal(f.launched.length, 1);

  // A task that goes on with its next sub-task already has its open run: only the exclusion keeps two passes apart.
  const g = fixture();
  const beta = g.project();
  const goes = g.task(beta, [[0.95, 'done'], [0.95]]);
  g.scheduler.runs.start(goes.id, false);
  g.scheduler.runs.update(g.scheduler.runs.open(goes.id).id, { status: 'active' });
  g.db.updateTask(goes.id, { status: 'started' });
  await Promise.all([g.scheduler.tick(), g.scheduler.tick()]);
  assert.equal(g.launched.length, 1);
});

test('the preview of the launch message is the text the scheduler sends: the sub-task in progress, else the first one ready', async () => {
  const f = fixture({ maxSessions: 0 });
  const alpha = f.project();
  const epic = f.db.createEpic(alpha.id, 'Refonte du formulaire', 'Contexte de l’epic', null, null, null);
  const made = f.task(alpha, [[0.95, 'done'], [0.95], [0.95]], { text: 'Refondre le formulaire', epicId: epic.id });
  f.sql.prepare('UPDATE task_subtasks SET summary = ? WHERE id = ?').run('Le champ est en place', made.subtasks[0]);

  const preview = f.scheduler.previewLaunchMessage(made.id);
  assert.deepEqual(preview.subtask, { position: 2, title: 'Étape 2' });
  assert.match(preview.message, /## Sous-tâche 2 sur 3 : Étape 2/);
  assert.match(preview.message, /Critère de fin : Le critère/);
  assert.match(preview.message, /## Epic : Refonte du formulaire\nContexte de l’epic/);
  assert.match(preview.message, /Résumé de la sous-tâche précédente : Le champ est en place/);

  const started = await f.scheduler.launch(made.id);
  assert.equal(started.started, true, started.reason);
  assert.equal(f.launched[0].overrides.prompt, preview.message, 'the session receives the text that was previewed');

  // Once the sub-task runs the preview still names it; a sub-task that waits for another one is the last choice.
  assert.equal(f.scheduler.previewLaunchMessage(made.id).subtask.position, 2);
  f.sql.prepare("UPDATE task_subtasks SET status = 'done' WHERE id IN (?, ?)").run(made.subtasks[1], made.subtasks[2]);
  assert.equal(f.scheduler.previewLaunchMessage(made.id), null, 'nothing is left to start');
  assert.equal(f.scheduler.previewLaunchMessage('absent'), null);

  // A sub-task that waits for another one is not the one the preview shows while a free one is left; a cancelled one
  // is not counted in « sur N ».
  const waiting = f.task(alpha, [[0.95], [0.95], [0.95, 'cancelled']], { text: 'Avec une attente' });
  f.sql
    .prepare("INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES (?, 'subtask', ?)")
    .run(waiting.subtasks[0], waiting.subtasks[1]);
  const free = f.scheduler.previewLaunchMessage(waiting.id);
  assert.deepEqual(free.subtask, { position: 2, title: 'Étape 2' });
  assert.match(free.message, /## Sous-tâche 2 sur 2 : Étape 2/);
  const unanalyzed = f.db.createTask(alpha.id, 'Sans analyse', null);
  assert.equal(f.scheduler.previewLaunchMessage(unanalyzed.id), null, 'no analysis, no sub-task');
});

// [SPEC-TP-5] A session launched for a task linked to topics reads their synthesis in its message and follows them.
const linkedTopic = (f, taskId, title, synthesisText) => {
  const topic = f.topicStore.createTopic({ title, sources: [{ kind: 'task', ref: taskId }] }, 1);
  if (synthesisText !== undefined)
    f.topicStore.saveSynthesis(
      topic.id,
      { synthesis: { text: synthesisText, decisions: [], questions: [], facts: [], actions: [] }, added: [] },
      [],
      2,
    );
  return topic;
};

test('the launch message carries the synthesis of the topics of the task, and the session follows them at that version', async () => {
  const f = fixture({ topics: true });
  const alpha = f.project();
  const made = f.task(alpha);
  const topic = linkedTopic(f, made.id, 'Migration', 'Le point de la migration.');
  await f.scheduler.tick();
  assert.equal(f.launched.length, 1);
  const { prompt } = f.launched[0].overrides;
  assert.match(prompt, /## Sujets liés\n\[Topic « Migration » · synthèse\]\nLe point de la migration\./);
  const [session] = f.db.listSessions();
  assert.deepEqual(f.topicStore.subscribersOf(topic.id), [
    { sessionId: session.id, lastVersion: 1, createdAt: f.topicStore.subscribersOf(topic.id)[0].createdAt },
  ]);
});

test('a version made after the message was composed goes to the session as news, not lost', async () => {
  const f = fixture({ topics: true });
  const alpha = f.project();
  const made = f.task(alpha);
  const topic = linkedTopic(f, made.id, 'Migration', 'Le point.');
  const create = f.scheduler.options.createSession;
  f.scheduler.options.createSession = async (...args) => {
    // The synthesis moves on while the session is being opened.
    f.topicStore.saveSynthesis(
      topic.id,
      {
        synthesis: { text: 'Le point, après.', decisions: [], questions: [], facts: [], actions: [] },
        added: [{ kind: 'decision', ref: 'D1', text: 'Oui' }],
      },
      [],
      3,
    );
    return create(...args);
  };
  await f.scheduler.tick();
  const [session] = f.db.listSessions();
  assert.match(f.launched[0].overrides.prompt, /Le point\./);
  assert.doesNotMatch(f.launched[0].overrides.prompt, /après/);
  assert.equal(f.topicStore.receivedVersion(topic.id, session.id), 1);
  assert.match(f.collector.takeNews(session.id), /- D1 : Oui/);
});

test('the preview of the Carte shows the same text as the launch, and nothing is subscribed by looking', async () => {
  const f = fixture({ topics: true });
  const alpha = f.project();
  const made = f.task(alpha);
  const topic = linkedTopic(f, made.id, 'Migration', 'Le point.');
  const preview = f.scheduler.previewLaunchMessage(made.id);
  assert.match(preview.message, /## Sujets liés\n\[Topic « Migration » · synthèse\]\nLe point\./);
  assert.deepEqual(f.topicStore.subscribersOf(topic.id), []);
  await f.scheduler.tick();
  assert.equal(f.launched[0].overrides.prompt, preview.message);
});

test('a task with no topic, or a scheduler with no topics, launches as before', async () => {
  const f = fixture({ topics: true });
  f.task(f.project());
  await f.scheduler.tick();
  assert.doesNotMatch(f.launched[0].overrides.prompt, /Sujets liés/);
  const g = fixture();
  const made = g.task(g.project());
  linkedTopic(g, made.id, 'Migration', 'Le point.');
  await g.scheduler.tick();
  assert.doesNotMatch(g.launched[0].overrides.prompt, /Sujets liés/);
  assert.equal(g.topicStore.subscribersOf(g.topicStore.listTopics()[0].id).length, 0);
});

test('a launch that fails leaves nothing subscribed', async () => {
  const f = fixture({ topics: true });
  const made = f.task(f.project());
  const topic = linkedTopic(f, made.id, 'Migration', 'Le point.');
  f.failNext('plus de place');
  await f.scheduler.tick();
  assert.deepEqual(f.topicStore.subscribersOf(topic.id), []);
});
