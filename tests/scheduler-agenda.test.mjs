import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-AG-2] [SPEC-AG-3] [SPEC-PL-11] The agenda inside the scheduler: what one pass of the real `Scheduler` starts
// when scheduled items are due, the suspension that holds all of them, and the hour posed on a task in the queue. The
// sessions, the epics and the commands are simulated; the clock is Wednesday 10 March 2027, Paris.
process.env.TZ = 'Europe/Paris';
const root = mkdtempSync(join(tmpdir(), 'cerebro-scheduler-agenda-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
const { CerebroDatabase } = await import('../server/db.ts');
const { Scheduler } = await import('../server/scheduler.ts');
const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
const { buildPipeline } = await import('../server/pipeline.ts');
const { parseAutomationSettings } = await import('../shared/types.ts');
const { DEFAULT_PLANNING_SETTINGS, compareQueueEntries } = await import('../shared/scheduler.ts');
after(() => rmSync(root, { recursive: true, force: true }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const local = (day, hour = 0, minute = 0, second = 0) => new Date(2027, 2, day, hour, minute, second).getTime();
const ONCE_AT_830 = { kind: 'once', at: local(10, 8, 30) };

let counter = 0;
function fixture({ maxSessions = 4, suspended = false, threshold = 0.9 } = {}) {
  const directory = join(root, `case-${counter++}`);
  mkdirSync(directory, { recursive: true });
  const db = new CerebroDatabase(join(directory, 'db.sqlite'));
  const settings = new SchedulerSettingsStore(join(directory, 'settings'));
  settings.update({ maxSessions, quotaPercent: 90, suspended });
  const clock = { at: local(10, 8, 0) };
  const load = { percent: 0 };
  const calls = { create: [], type: [], resume: [], entrust: [], command: [], notify: [], logged: [] };
  const epicRuns = [];
  const commandRuns = [];
  const scheduler = new Scheduler(
    db,
    settings,
    {
      describe: () => null,
      launchOptions: (taskId) => ({ isolateForTask: taskId }),
      readUpdate: async () => ({ answer: { status: 'unchanged' }, head: 'h1', fingerprint: 'f1' }),
    },
    {
      createSession: async (project, overrides, options) => {
        calls.create.push({ project: project.name, overrides, options });
        return db.createSession(
          {
            id: randomUUID(),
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
      kill: () => true,
      deleteSession: async () => {},
      alert: () => {},
      type: async (id, text) => {
        calls.type.push([id, text]);
        return true;
      },
      resume: async (id) => {
        calls.resume.push(id);
      },
      entrust: async (epicId, sessionId) => {
        calls.entrust.push([epicId, sessionId]);
        epicRuns.push({ startedAt: clock.at, status: 'running', error: null });
      },
      startCommand: async (taskId) => {
        calls.command.push(taskId);
        commandRuns.push({ startedAt: clock.at, status: 'running', exitCode: null, error: null, output: '' });
      },
      epicRuns: () => epicRuns,
      commandRuns: () => commandRuns,
      notify: (text) => calls.notify.push(text),
      now: () => clock.at,
      pickAccount: async () => ({ account: 'second', load: load.percent }),
      retryWaitMs: 1,
      log: (cause, message) => calls.logged.push(`${message} ${cause?.message ?? cause}`),
    },
  );
  const store = scheduler.agenda.store;
  const sql = db.connection;
  const project = (name = 'Atelier', planning = {}) => {
    const created = db.createProject(name, join(directory, name));
    db.setProjectAutomationSettings(created.id, parseAutomationSettings({ launch: 'validated', threshold }));
    db.setProjectPlanningSettings(created.id, { ...DEFAULT_PLANNING_SETTINGS, ...planning });
    return db.getProject(created.id);
  };
  /** A task with an analysis and one sub-task per entry: a confidence, or `[confidence, status]`. */
  const task = (owner, confidences = [0.95], { validated = true, text = 'Faire le travail', ...fields } = {}) => {
    const created = db.createTask(owner.id, text, null);
    sql
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at)
         VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
      )
      .run(randomUUID(), created.id);
    confidences.forEach((entry, index) => {
      const [confidence, status = 'todo'] = Array.isArray(entry) ? entry : [entry];
      sql
        .prepare(
          `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'Le détail', 'Le critère', ?, ?, 1, 1)`,
        )
        .run(randomUUID(), created.id, index + 1, `Étape ${index + 1}`, confidence, status);
    });
    db.updateTask(created.id, { ...(validated ? { validatedAt: 1 } : {}), ...fields });
    return db.getTask(created.id);
  };
  const session = (owner, status = 'idle') =>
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
  const asCommand = (taskRow) =>
    sql
      .prepare('UPDATE tasks SET execution = ? WHERE id = ?')
      .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'manual' }), taskRow.id);
  const item = (input, created = local(10, 7)) =>
    store.createItem(
      {
        kind: 'template',
        projectId: null,
        taskId: null,
        epicId: null,
        title: 'Revue du matin',
        instructions: 'Lire les messages',
        recurrence: { kind: 'daily', time: '08:30', end: null },
        maxMinutes: 30,
        execution: { type: 'new-session' },
        guards: {},
        enabled: true,
        ...input,
      },
      created,
    );
  /** A task planned once, at `at`. */
  const plan = (taskRow, at = local(10, 8, 30), created = local(10, 7)) =>
    item(
      {
        kind: 'task',
        taskId: taskRow.id,
        title: '',
        instructions: '',
        maxMinutes: null,
        recurrence: { kind: 'once', at },
        execution: { type: 'backlog' },
      },
      created,
    );
  const runsOf = (itemId) =>
    store
      .runsWithStatus(
        'pending',
        'waiting-confirm',
        'waiting-place',
        'launching',
        'running',
        'succeeded',
        'failed',
        'missed',
        'skipped',
        'cancelled',
      )
      .filter((run) => run.itemId === itemId);
  const only = (itemId) => {
    const found = runsOf(itemId);
    assert.equal(found.length, 1, JSON.stringify(found.map((run) => [run.status, run.reason])));
    return found[0];
  };
  return {
    db,
    settings,
    scheduler,
    store,
    clock,
    load,
    calls,
    epicRuns,
    commandRuns,
    sql,
    project,
    task,
    session,
    asCommand,
    item,
    plan,
    runsOf,
    only,
    tick: () => scheduler.tick(),
    held: async () => Object.fromEntries((await scheduler.plan()).items.map((entry) => [entry.taskId, entry.hold])),
  };
}

/** One item of each kind, all due at 08:30, in a fixture whose clock is at 08:30:10. */
function fiveKindsDue(f) {
  const owner = f.project();
  const idleForTemplate = f.session(owner, 'idle');
  const idleForEpic = f.session(owner, 'idle');
  const epic = f.db.createEpic(owner.id, 'Poser les étagères', '', null);
  const commandTask = f.task(owner, [0.95], { text: 'Sauvegarder la base' });
  f.asCommand(commandTask);
  const queued = f.task(owner, [0.95], { text: 'Régler la pendule' });
  const items = {
    newSession: f.item({ projectId: owner.id, title: 'Nouvelle session' }),
    imposed: f.item({
      projectId: owner.id,
      title: 'Dans ma session',
      execution: { type: 'imposed-session', sessionId: idleForTemplate.id },
    }),
    epic: f.item(
      {
        kind: 'epic',
        epicId: epic.id,
        title: '',
        instructions: '',
        maxMinutes: null,
        recurrence: ONCE_AT_830,
        execution: { type: 'imposed-session', sessionId: idleForEpic.id },
      },
      local(10, 7),
    ),
    command: f.plan(commandTask),
    task: f.plan(queued),
  };
  f.clock.at = local(10, 8, 30, 10);
  return { owner, idleForTemplate, idleForEpic, epic, commandTask, queued, items };
}

test('[SPEC-PL-11] the lock of the permanent instance: five kinds of items due, nothing starts, nothing is typed, nothing is entrusted', async () => {
  // The two figures `hold-launches` writes: no place at all and the suspension.
  const f = fixture({ maxSessions: 0, suspended: true });
  const { items, queued } = fiveKindsDue(f);
  const before = JSON.stringify(
    f.sql.prepare('SELECT id, status, session_id, updated_at FROM tasks ORDER BY id').all(),
  );
  await f.tick();
  await f.tick();
  f.clock.at += 40 * MINUTE;
  await f.tick();
  assert.deepEqual(
    [f.calls.create, f.calls.type, f.calls.resume, f.calls.entrust, f.calls.command],
    [[], [], [], [], []],
    'not one session opened, typed into, resumed, entrusted with an epic, nor one command started',
  );
  assert.deepEqual(f.calls.logged, []);
  for (const kind of ['newSession', 'imposed', 'epic', 'command']) {
    const run = f.only(items[kind].id);
    assert.deepEqual(
      [run.status, run.reason, run.startedAt, run.sessionId],
      ['missed', 'Planificateur suspendu', null, null],
      kind,
    );
  }
  const taskRun = f.only(items.task.id);
  assert.equal(taskRun.status, 'pending', 'the queue holds the task, it is not given up');
  assert.equal(taskRun.reason, 'En retard : Planificateur suspendu');
  assert.equal(f.scheduler.runs.listOpen().length, 0, 'no run of a task opened');
  assert.equal(f.db.getTask(queued.id).sessionId, null);
  assert.equal(
    JSON.stringify(f.sql.prepare('SELECT id, status, session_id, updated_at FROM tasks ORDER BY id').all()),
    before,
  );
  assert.deepEqual(f.calls.notify, [], 'the owner asked for the suspension: nothing to tell');
});

test('[SPEC-PL-11] « Lancer maintenant » is a gesture of the owner: it goes through the lock', async () => {
  const f = fixture({ maxSessions: 0, suspended: true });
  const { items } = fiveKindsDue(f);
  // The occurrences of 08:30 are not the subject: only the gesture, made just now, is.
  for (const kind of ['newSession', 'imposed', 'epic', 'command'])
    f.store.insertRun({ itemId: items[kind].id, dueAt: f.clock.at, originalDueAt: null, status: 'pending' });
  await f.tick();
  assert.equal(f.calls.create.length, 1, 'the new session');
  assert.deepEqual(
    f.calls.type.map((call) => call[1]),
    ['Lire les messages'],
  );
  assert.equal(f.calls.entrust.length, 1);
  assert.equal(f.calls.command.length, 1);
});

test('[SPEC-PL-11] a request of « Lancer maintenant » left by a stopped server is not played after the restart, locked or not', async () => {
  const f = fixture({ maxSessions: 0, suspended: true });
  const { items } = fiveKindsDue(f);
  const requests = Object.values(items).map((entry) =>
    f.store.insertRun({ itemId: entry.id, dueAt: f.clock.at - 3 * HOUR, originalDueAt: null, status: 'pending' }),
  );
  f.scheduler.recover();
  await f.tick();
  await f.tick();
  assert.deepEqual(
    [f.calls.create, f.calls.type, f.calls.resume, f.calls.entrust, f.calls.command],
    [[], [], [], [], []],
  );
  for (const run of requests) {
    const abandoned = f.store.getRun(run.id);
    assert.deepEqual(
      [abandoned.status, abandoned.reason],
      ['cancelled', 'Demande abandonnée : le serveur a redémarré'],
    );
  }
  f.settings.update({ suspended: false, maxSessions: 4 });
  await f.tick();
  assert.equal(f.store.getRun(requests[0].id).status, 'cancelled', 'lifting the lock does not bring it back');
});

test('[SPEC-PL-11] the same five items start when nothing holds them (the lock test can fail)', async () => {
  const f = fixture({ maxSessions: 4, suspended: false });
  const { items, idleForTemplate, idleForEpic, epic, commandTask, queued } = fiveKindsDue(f);
  await f.tick();
  assert.equal(f.calls.create.length, 2, 'the new session and the first sub-task of the task');
  assert.deepEqual(f.calls.type, [[idleForTemplate.id, 'Lire les messages']]);
  assert.deepEqual(f.calls.entrust, [[epic.id, idleForEpic.id]]);
  assert.deepEqual(f.calls.command, [commandTask.id]);
  assert.match(
    f.calls.create.find((call) => call.overrides.prompt.includes('Étape 1')).overrides.prompt,
    /Régler la pendule|Étape 1/,
  );
  await f.tick();
  for (const kind of ['newSession', 'imposed', 'epic', 'command', 'task'])
    assert.equal(f.only(items[kind].id).status, 'running', kind);
  assert.equal(f.db.getTask(queued.id).sessionId !== null, true, 'the task of the queue went');
});

test('[SPEC-PL-11] the suspension that is lifted lets the next occurrence run at its hour', async () => {
  const f = fixture({ maxSessions: 0, suspended: true });
  const { items } = fiveKindsDue(f);
  await f.tick();
  f.settings.update({ maxSessions: 4, suspended: false });
  await f.tick();
  assert.equal(f.calls.create.length, 1, 'the task of the queue goes at once: it was only waiting for the suspension');
  assert.deepEqual([f.calls.type, f.calls.entrust, f.calls.command], [[], [], []], 'what was given up stays given up');
  f.clock.at = local(11, 8, 30, 5);
  await f.tick();
  assert.equal(f.calls.create.length, 2, 'the daily template runs again the next day');
  assert.equal(f.runsOf(items.newSession.id).length, 2);
});

test('[SPEC-AG-2] a task with an hour posed waits for it in the queue, and the Pipeline shows why', async () => {
  const f = fixture();
  const owner = f.project();
  const waiting = f.task(owner, [0.95], { text: 'Huiler les gonds' });
  const planned = f.plan(waiting, local(10, 9, 0));
  const plain = f.task(owner, [0.95], { text: 'Vider le grenier' });
  await f.tick();
  assert.equal(f.calls.create.length, 1, 'the other task goes, the planned one waits');
  assert.match(f.calls.create[0].overrides.prompt, /Vider le grenier/);
  const plan = await f.scheduler.plan();
  const held = plan.items.find((entry) => entry.taskId === waiting.id);
  assert.deepEqual([held.hold, held.holdKind], ['Heure posée : 10/03 à 09:00', 'hour']);
  assert.equal(plan.startable.length, 0);
  assert.equal(f.runsOf(planned.id).length, 0, 'the occurrence is not due yet');

  const view = await buildPipeline(f.db, f.scheduler, null);
  const card = view.columns.queue.find((entry) => entry.taskId === waiting.id);
  assert.deepEqual([card.waits, card.detail], ['window', 'Heure posée : 10/03 à 09:00']);

  f.clock.at = local(10, 9, 0, 2);
  await f.tick();
  assert.equal(f.calls.create.length, 2, 'at its hour the task starts in the same pass');
  assert.match(f.calls.create[1].overrides.prompt, /Huiler les gonds/);
  assert.equal(f.only(planned.id).status, 'pending');
  await f.tick();
  const run = f.only(planned.id);
  assert.deepEqual([run.status, run.reason], ['running', null]);
  assert.notEqual(run.taskRunId, null);
  assert.equal(plain.id === waiting.id, false);
});

test('[SPEC-AG-2] a task nobody validated stays held at its hour, and its run says so', async () => {
  // The route that poses an hour validates the task; a task that reaches its hour without it waits for the owner.
  const f = fixture();
  const owner = f.project();
  const unvalidated = f.task(owner, [0.5], { validated: false, text: 'Une tâche pas sûre' });
  const planned = f.plan(unvalidated, local(10, 9, 0));
  f.clock.at = local(10, 9, 0, 1);
  await f.tick();
  assert.equal(f.calls.create.length, 0);
  assert.deepEqual(
    [f.only(planned.id).status, f.only(planned.id).reason],
    ['pending', 'En retard : Attend ta validation'],
  );
  f.db.updateTask(unvalidated.id, { validatedAt: 1 });
  await f.tick();
  assert.equal(f.calls.create.length, 1, 'validated, it goes');
});

test('[SPEC-AG-2] [SPEC-PL-6] a task whose hour is reached comes before the manual ranks, after the one that goes on', async () => {
  const f = fixture({ maxSessions: 1 });
  const owner = f.project('Atelier', { parallel: 3 });
  const ranked = f.task(owner, [0.95], { text: 'Rangée en premier', queueRank: 1 });
  const posed = f.task(owner, [0.95], { text: 'À son heure' });
  f.plan(posed, local(10, 8, 30));
  f.clock.at = local(10, 8, 30, 3);
  await f.tick();
  assert.equal(f.calls.create.length, 1);
  assert.match(f.calls.create[0].overrides.prompt, /À son heure/);
  const queue = (await f.scheduler.plan()).items;
  assert.deepEqual(
    queue.map((entry) => entry.taskId),
    [ranked.id],
  );
  assert.equal(queue[0].hold, 'Plafond de sessions atteint (1/1)');
  const entry = (extra) => ({
    continuing: false,
    manualRank: null,
    unblocks: 0,
    taskCreatedAt: 1,
    position: 1,
    ...extra,
  });
  const order = [
    entry({ postedAt: null, manualRank: 1, id: 'rank' }),
    entry({ postedAt: local(10, 9), id: 'late' }),
    entry({ postedAt: local(10, 8), id: 'early' }),
    entry({ continuing: true, id: 'going' }),
  ]
    .sort(compareQueueEntries)
    .map((candidate) => candidate.id);
  assert.deepEqual(order, ['going', 'early', 'late', 'rank']);
});

test('[SPEC-AG-2] a posed hour reached with no place free waits at the head of the queue and starts when one frees', async () => {
  const f = fixture({ maxSessions: 1 });
  const owner = f.project();
  const busy = f.session(owner, 'running');
  const posed = f.task(owner, [0.95], { text: 'À son heure' });
  const planned = f.plan(posed, local(10, 8, 30));
  f.clock.at = local(10, 8, 30, 3);
  await f.tick();
  assert.equal(f.calls.create.length, 0);
  let run = f.only(planned.id);
  assert.deepEqual([run.status, run.reason], ['waiting-place', 'Plafond de sessions atteint (1/1)']);
  f.db.updateSession(busy.id, { status: 'idle' });
  await f.tick();
  assert.equal(f.calls.create.length, 1);
  await f.tick();
  run = f.only(planned.id);
  assert.deepEqual([run.status, run.reason], ['running', null]);
});

test('[SPEC-AG-2] a posed hour reached on a task that cannot start says why on its run', async () => {
  const f = fixture();
  const owner = f.project();
  const base = f.task(owner, [0.95], { text: 'Poser le socle' });
  const after = f.task(owner, [0.95], { text: 'Poser le mur', dependsOn: [base.id] });
  const mine = f.task(owner, [0.95], { text: 'Je m’en charge', automation: 'manual' });
  const dependent = f.plan(after, local(10, 8, 30));
  const taken = f.plan(mine, local(10, 8, 30));
  f.clock.at = local(10, 8, 30, 3);
  await f.tick();
  assert.deepEqual(
    [f.only(dependent.id).status, f.only(dependent.id).reason],
    ['pending', 'En retard : Attend 1 tâche(s) dont elle dépend'],
  );
  assert.deepEqual(
    [f.only(taken.id).status, f.only(taken.id).reason],
    ['pending', 'En retard : La tâche est hors de l’automatisation'],
  );
  assert.equal(f.calls.create.length, 1, 'only the base task started');
  f.db.updateTask(base.id, { status: 'done' });
  await f.tick();
  assert.equal(f.calls.create.length, 2, 'once what it waits for is done, the planned task goes');
});

test('[SPEC-AG-2] « Lancer » starts a task before its posed hour, and the run of the item follows the task', async () => {
  const f = fixture();
  const owner = f.project();
  const early = f.task(owner, [0.95, 0.95], { text: 'Avant l’heure' });
  const planned = f.plan(early, local(10, 11, 0));
  assert.equal((await f.scheduler.plan()).items[0].holdKind, 'hour');
  const result = await f.scheduler.launch(early.id);
  assert.equal(result.started, true);
  assert.equal(f.calls.create.length, 1);
  f.clock.at = local(10, 11, 0, 2);
  await f.tick();
  assert.equal(f.only(planned.id).status, 'running', 'the run of the item follows the task that is going');
});

test('[SPEC-AG-2] a task that already went is not held back for its hour', async () => {
  const f = fixture();
  const owner = f.project();
  const goes = f.task(owner, [[0.95, 'done'], [0.95]], { text: 'En cours' });
  f.scheduler.runs.start(goes.id, false);
  f.scheduler.runs.update(f.scheduler.runs.open(goes.id).id, { status: 'active' });
  f.db.updateTask(goes.id, { status: 'started' });
  f.plan(goes, local(10, 11, 0));
  const plan = await f.scheduler.plan();
  assert.deepEqual(
    plan.items.map((entry) => [entry.taskId, entry.hold]),
    [[goes.id, null]],
  );
  assert.equal(plan.startable.length, 1);
});

test('[SPEC-AG-2] a posed hour reached while the project is full waits for a place of the project', async () => {
  const f = fixture();
  const owner = f.project('Atelier', { parallel: 1 });
  const busy = f.task(owner, [[0.95, 'done'], [0.95]], { text: 'Déjà en cours' });
  f.scheduler.runs.start(busy.id, false);
  f.scheduler.runs.update(f.scheduler.runs.open(busy.id).id, { status: 'active' });
  f.db.updateTask(busy.id, { status: 'started' });
  const posed = f.task(owner, [0.95], { text: 'À son heure' });
  const planned = f.plan(posed, local(10, 8, 30));
  f.clock.at = local(10, 8, 30, 3);
  await f.tick();
  assert.deepEqual(
    [f.only(planned.id).status, f.only(planned.id).reason],
    ['waiting-place', 'Plafond du projet atteint (1/1)'],
  );
});

test('[SPEC-AG-2] a task that is done before its hour ends the run of its item when the hour comes', async () => {
  const f = fixture();
  const owner = f.project();
  const done = f.task(owner, [0.95], { text: 'Déjà faite' });
  const planned = f.plan(done, local(10, 9, 0));
  f.db.updateTask(done.id, { status: 'done' });
  f.clock.at = local(10, 9, 0, 3);
  await f.tick();
  assert.deepEqual([f.only(planned.id).status, f.only(planned.id).finishedAt], ['succeeded', f.clock.at]);
  assert.equal(f.calls.create.length, 0);
});

test('[SPEC-AG-2] a task whose hour is exactly now starts in that pass', async () => {
  const f = fixture();
  const owner = f.project();
  const posed = f.task(owner, [0.95], { text: 'Pile à l’heure' });
  const planned = f.plan(posed, local(10, 9, 0));
  f.clock.at = local(10, 9, 0, 0);
  await f.tick();
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.only(planned.id).status, 'pending', 'its run follows at the next pass');
});

test('[SPEC-AG-2] a posed hour reached on an account over the quota waits with the reason of the queue', async () => {
  const f = fixture();
  const owner = f.project();
  const posed = f.task(owner, [0.95], { text: 'Au plafond' });
  const planned = f.plan(posed, local(10, 8, 30));
  f.load.percent = 95;
  f.clock.at = local(10, 8, 30, 3);
  await f.tick();
  assert.equal(f.calls.create.length, 0);
  assert.deepEqual(
    [f.only(planned.id).status, f.only(planned.id).reason],
    ['waiting-place', 'Quota atteint (95 % sur 90 %)'],
  );
  f.load.percent = 10;
  await f.tick();
  assert.equal(f.calls.create.length, 1);
});

test('[SPEC-AG-2] a task held for its hour does not go ahead of the others in the queue', async () => {
  const f = fixture({ maxSessions: 0 });
  const owner = f.project();
  const plain = f.task(owner, [0.95], { text: 'Sans heure' });
  f.db.connection.prepare('UPDATE tasks SET created_at = 1 WHERE id = ?').run(plain.id);
  const held = f.task(owner, [0.95], { text: 'À son heure' });
  f.plan(held, local(10, 9, 0));
  const items = (await f.scheduler.plan()).items;
  assert.deepEqual(
    items.map((entry) => entry.taskId),
    [plain.id, held.id],
  );
});
