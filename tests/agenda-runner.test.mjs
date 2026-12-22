import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-AG-2] [SPEC-AG-3] [SPEC-AG-5] [SPEC-AG-9] The runner of the agenda: what a pass starts when an occurrence is due,
// how a run ends, what a sleeping machine, a busy session, a cap, a quota or the suspension do to it. The sessions, the
// epics and the commands are simulated; the clock is the one of the test (Wednesday 10 March 2027, Paris).
process.env.TZ = 'Europe/Paris';
const root = mkdtempSync(join(tmpdir(), 'cerebro-agenda-runner-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
const { CerebroDatabase } = await import('../server/db.ts');
const { AgendaRunner, BUSY_WAIT_MS, MISSED_ROWS_MAX } = await import('../server/agenda-runner.ts');
const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
const { HEURISTIC_IDLE_REASON, UNCONFIRMED_IDLE_REASON } = await import('../shared/sessions.ts');
const { TaskRunStore } = await import('../server/task-runs.ts');
after(() => rmSync(root, { recursive: true, force: true }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const local = (day, hour = 0, minute = 0, second = 0) => new Date(2027, 2, day, hour, minute, second).getTime();
const DAILY = { kind: 'daily', time: '08:30', end: null };
const HOURLY = { kind: 'cron', expression: '0 * * * *', end: null };

let counter = 0;
/** A runner over its own database, whose collaborators write down what they are asked. */
function fixture({ maxSessions = 4, quota = 90, catchUpHours = 2, suspended = false, without = [] } = {}) {
  const directory = join(root, `case-${counter++}`);
  mkdirSync(directory, { recursive: true });
  const db = new CerebroDatabase(join(directory, 'db.sqlite'));
  const settings = new SchedulerSettingsStore(join(directory, 'settings'));
  settings.update({ maxSessions, quotaPercent: quota, catchUpHours, suspended });
  const clock = { at: local(10, 8, 30, 10) };
  const calls = {
    create: [],
    resume: [],
    type: [],
    kill: [],
    entrust: [],
    command: [],
    notify: [],
    logged: [],
    changes: 0,
  };
  const loads = new Map();
  const epicRuns = [];
  const commandRuns = [];
  const failures = { create: null, resume: null, entrust: null, type: false };
  const taskRuns = new TaskRunStore(db);
  const runner = new AgendaRunner(db, settings, taskRuns, {
    now: () => clock.at,
    createSession: async (project, overrides, options) => {
      calls.create.push({ project: project.name, overrides, options });
      if (failures.create !== null) throw new Error(failures.create);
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
          claudeAccount: options.claudeAccount ?? null,
        },
        'token',
      );
    },
    ...(without.includes('resume')
      ? {}
      : {
          resume: async (id) => {
            calls.resume.push(id);
            if (failures.resume !== null) throw new Error(failures.resume);
            db.updateSession(id, { status: 'starting' });
          },
        }),
    type: async (id, text) => {
      calls.type.push([id, text]);
      return !failures.type;
    },
    kill: (id) => {
      calls.kill.push(id);
      db.updateSession(id, { status: 'exited', exitCode: 143 });
      return true;
    },
    pickAccount: async (agent, wanted) => ({
      account: wanted === undefined ? 'second' : wanted,
      load: loads.get(`${agent}:${wanted === undefined ? 'auto' : wanted}`) ?? loads.get(agent) ?? 0,
    }),
    ...(without.includes('entrust')
      ? {}
      : {
          entrust: async (epicId, sessionId) => {
            calls.entrust.push([epicId, sessionId]);
            if (failures.entrust !== null) throw new Error(failures.entrust);
            epicRuns.push({ startedAt: clock.at, status: 'running', error: null });
          },
        }),
    ...(without.includes('startCommand')
      ? {}
      : {
          startCommand: async (taskId) => {
            calls.command.push(taskId);
            commandRuns.push({ startedAt: clock.at, status: 'running', exitCode: null, error: null, output: '' });
          },
        }),
    epicRuns: () => epicRuns,
    commandRuns: () => commandRuns,
    notify: (text) => calls.notify.push(text),
    onChange: () => calls.changes++,
    log: (cause, message) => calls.logged.push(`${message} ${cause.message}`),
  });
  const store = runner.store;
  const project = (name = 'Atelier', parallel) => {
    const created = db.createProject(name, join(directory, name));
    if (parallel !== undefined)
      db.connection
        .prepare('UPDATE projects SET planning_settings = ? WHERE id = ?')
        .run(JSON.stringify({ parallel }), created.id);
    return db.getProject(created.id);
  };
  const session = (owner, status = 'idle', extra = {}) =>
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
        ...extra,
      },
      'token',
    );
  /** The session is at its prompt after a turn its agent reported ended `at`, with its last message. */
  const endTurn = (sessionId, message, at = clock.at + 1) => {
    db.updateSession(sessionId, {
      status: 'idle',
      attentionReason: 'Tour terminé',
      attentionDetail: { kind: 'turn', message },
    });
    db.connection.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(at, sessionId);
  };
  const item = (input, created = local(9, 12)) =>
    store.createItem(
      {
        kind: 'template',
        projectId: null,
        taskId: null,
        epicId: null,
        title: 'Revue du matin',
        instructions: 'Lire les messages',
        recurrence: DAILY,
        maxMinutes: 30,
        execution: { type: 'new-session' },
        guards: {},
        enabled: true,
        ...input,
      },
      created,
    );
  const runs = (itemId) =>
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
    const found = runs(itemId);
    assert.equal(
      found.length,
      1,
      `${found.length} runs: ${JSON.stringify(found.map((run) => [run.status, run.reason]))}`,
    );
    return found[0];
  };
  return {
    db,
    settings,
    runner,
    store,
    clock,
    calls,
    loads,
    epicRuns,
    commandRuns,
    failures,
    taskRuns,
    project,
    session,
    endTurn,
    item,
    runs,
    only,
    tick: () => runner.tick(),
    setSettings: (patch) => settings.update(patch),
  };
}

test('a template due at its hour opens a new session with its instructions, and its run follows the session to its end', async () => {
  const f = fixture();
  const owner = f.project();
  const template = f.item({
    projectId: owner.id,
    execution: { type: 'new-session', agent: 'claude', model: 'sonnet', effort: 'high', account: 'work' },
  });
  await f.tick();
  assert.equal(f.calls.create.length, 1);
  const [call] = f.calls.create;
  assert.equal(call.project, 'Atelier');
  assert.deepEqual(call.overrides, { prompt: 'Lire les messages', agent: 'claude', model: 'sonnet', effort: 'high' });
  assert.deepEqual(call.options, { rememberDefaults: false, title: 'Revue du matin', claudeAccount: 'work' });
  const run = f.only(template.id);
  assert.deepEqual(
    [run.status, run.originalDueAt, run.dueAt, run.startedAt, run.reason],
    ['running', local(10, 8, 30), local(10, 8, 30), f.clock.at, null],
  );
  assert.notEqual(run.sessionId, null);
  assert.ok(f.calls.changes > 0, 'the agenda was announced');

  const changes = f.calls.changes;
  await f.tick();
  assert.equal(f.calls.create.length, 1, 'one run per occurrence');
  assert.equal(f.calls.changes, changes, 'a pass that changes nothing says nothing');

  f.clock.at += 5 * MINUTE;
  f.endTurn(run.sessionId, 'Rien de neuf : 3 messages lus.');
  await f.tick();
  const done = f.store.getRun(run.id);
  assert.deepEqual(
    [done.status, done.reason, done.summary, done.finishedAt],
    ['succeeded', null, 'Rien de neuf : 3 messages lus.', f.clock.at],
  );
  assert.deepEqual(f.calls.notify, [], 'a run that went well says nothing');

  f.clock.at = local(11, 8, 30, 5);
  await f.tick();
  assert.equal(f.calls.create.length, 2, 'the next occurrence opens its own session');
  assert.equal(f.runs(template.id).length, 2);
});

test('a session that is at its prompt before the text was sent does not end the run', async () => {
  const f = fixture();
  const owner = f.project();
  const imposed = f.session(owner, 'idle');
  const template = f.item({ projectId: owner.id, execution: { type: 'imposed-session', sessionId: imposed.id } });
  f.db.connection.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(f.clock.at - HOUR, imposed.id);
  await f.tick();
  assert.deepEqual(f.calls.type, [[imposed.id, 'Lire les messages']]);
  assert.equal(f.only(template.id).status, 'running');
  await f.tick();
  assert.equal(f.only(template.id).status, 'running', 'idle since before the send: the turn has not been played yet');
  f.clock.at += MINUTE;
  f.endTurn(imposed.id, 'Fait');
  await f.tick();
  assert.equal(f.only(template.id).status, 'succeeded');
});

test('[SPEC-AG-2] the maximum duration stops the session a run opened, and only notes the imposed one', async () => {
  const f = fixture();
  const owner = f.project();
  const own = f.item({ projectId: owner.id, title: 'Veille', maxMinutes: 30 });
  const unlimited = f.item({ projectId: owner.id, title: 'Sans limite', maxMinutes: null });
  const imposed = f.session(owner, 'idle');
  const typed = f.item({
    projectId: owner.id,
    title: 'Dans ma session',
    maxMinutes: 10,
    execution: { type: 'imposed-session', sessionId: imposed.id },
  });
  f.db.connection.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(f.clock.at - HOUR, imposed.id);
  await f.tick();
  const [ownRun, freeRun, typedRun] = [own, unlimited, typed].map((entry) => f.only(entry.id));
  assert.deepEqual([ownRun.status, freeRun.status, typedRun.status], ['running', 'running', 'running']);

  f.clock.at += 9 * MINUTE;
  await f.tick();
  assert.deepEqual(
    [own, unlimited, typed].map((entry) => f.only(entry.id).status),
    ['running', 'running', 'running'],
  );

  f.clock.at += MINUTE;
  await f.tick();
  assert.deepEqual(
    [f.only(typed.id).status, f.only(typed.id).reason],
    ['failed', 'Durée maximale dépassée (10 min) : la session imposée n’est pas arrêtée'],
  );
  assert.deepEqual(f.calls.kill, [], 'the session of the owner stays');

  f.clock.at += 20 * MINUTE;
  await f.tick();
  assert.deepEqual(
    [f.only(own.id).status, f.only(own.id).reason],
    ['failed', 'Durée maximale dépassée (30 min) : session arrêtée'],
  );
  assert.deepEqual(f.calls.kill, [ownRun.sessionId]);
  assert.equal(f.only(unlimited.id).status, 'running', 'no limit, no end');
  assert.ok(f.calls.notify.some((text) => text.includes('« Veille » a échoué : Durée maximale dépassée')));
});

test('[SPEC-AG-3] a new session without a place goes to the head of the queue and takes the first one that frees', async () => {
  const f = fixture({ maxSessions: 1 });
  const owner = f.project();
  const busy = f.session(owner, 'running');
  const template = f.item({ projectId: owner.id });
  await f.tick();
  assert.equal(f.calls.create.length, 0);
  let run = f.only(template.id);
  assert.deepEqual([run.status, run.reason], ['waiting-place', 'Plafond de sessions atteint (1/1)']);
  const changes = f.calls.changes;
  await f.tick();
  assert.equal(f.calls.changes, changes, 'waiting again says nothing again');

  f.clock.at += 20 * MINUTE;
  f.db.updateSession(busy.id, { status: 'waiting' });
  await f.tick();
  assert.equal(f.calls.create.length, 1, 'a session that waits for an answer takes no place');
  run = f.only(template.id);
  assert.deepEqual([run.status, run.reason], ['running', null]);
  assert.equal(run.startedAt, f.clock.at, 'its duration counts from the start, not from the hour');
});

test('[SPEC-PL-5] the cap of the project counts the sessions of the templates and the runs of the tasks', async () => {
  const f = fixture();
  const owner = f.project('Atelier', 2);
  const first = f.item({ projectId: owner.id, title: 'Premier' });
  const second = f.item({ projectId: owner.id, title: 'Deuxième' });
  const third = f.item({ projectId: owner.id, title: 'Troisième' });
  const task = f.db.createTask(owner.id, 'Une tâche en cours', null);
  f.taskRuns.update(f.taskRuns.start(task.id, false).id, { status: 'active' });
  await f.tick();
  assert.equal(f.calls.create.length, 1, 'the run of the task already takes one of the two');
  assert.deepEqual(
    [first, second, third].map((entry) => f.only(entry.id).status),
    ['running', 'waiting-place', 'waiting-place'],
  );
  assert.equal(f.only(second.id).reason, 'Plafond du projet atteint (2/2)');
  const other = f.project('Autre atelier', 2);
  const elsewhere = f.item({ projectId: other.id, title: 'Ailleurs' });
  await f.tick();
  assert.equal(f.only(elsewhere.id).status, 'running', 'another project has its own cap');
});

test('[SPEC-AG-3] a new session on an account over the quota is not run, and says which account', async () => {
  const f = fixture({ quota: 90 });
  const owner = f.project();
  f.loads.set('claude', 95);
  const template = f.item({ projectId: owner.id });
  await f.tick();
  assert.equal(f.calls.create.length, 0);
  const run = f.only(template.id);
  assert.deepEqual([run.status, run.reason], ['missed', 'Quota : claude second à 95 %, plafond 90 %']);
  assert.equal(run.finishedAt, f.clock.at);
  assert.deepEqual(f.calls.notify, [
    '« Revue du matin » n’a pas été lancée : Quota : claude second à 95 %, plafond 90 %',
  ]);
});

test('a session that cannot be opened fails the run with the reason, and a template without a project says so', async () => {
  const f = fixture();
  const owner = f.project();
  f.failures.create = 'Le dossier du projet a disparu';
  const opened = f.item({ projectId: owner.id });
  const homeless = f.item({ title: 'Sans projet' });
  await f.tick();
  assert.deepEqual([f.only(opened.id).status, f.only(opened.id).reason], ['failed', 'Le dossier du projet a disparu']);
  assert.deepEqual(
    [f.only(homeless.id).status, f.only(homeless.id).reason],
    ['failed', 'Ce modèle n’a pas de projet : une nouvelle session s’ouvre dans un projet'],
  );
  assert.equal(f.calls.notify.length, 2);
  const quiet = f.item({ projectId: owner.id, title: 'Discret', guards: { notifyOnFailure: false } });
  await f.tick();
  assert.equal(f.only(quiet.id).status, 'failed');
  assert.equal(f.calls.notify.length, 2, 'the guard turns the notification off, the run still says why');
});

test('[SPEC-AG-3] a run typed into an imposed session waits for its turn, 30 minutes at most', async () => {
  const f = fixture();
  const owner = f.project();
  const imposed = f.session(owner, 'running');
  const template = f.item({ projectId: owner.id, execution: { type: 'imposed-session', sessionId: imposed.id } });
  await f.tick();
  let run = f.only(template.id);
  assert.deepEqual([run.status, run.reason], ['pending', 'Attend la fin du tour de la session imposée']);
  assert.deepEqual(f.calls.type, []);
  const changes = f.calls.changes;
  f.clock.at += 10 * MINUTE;
  await f.tick();
  assert.equal(f.calls.changes, changes, 'waiting again says nothing again');

  f.db.updateSession(imposed.id, { status: 'idle' });
  await f.tick();
  assert.deepEqual(f.calls.type, [[imposed.id, 'Lire les messages']]);
  run = f.only(template.id);
  assert.deepEqual([run.status, run.sessionId, run.reason], ['running', imposed.id, null]);

  const late = f.item({
    projectId: owner.id,
    title: 'Trop tard',
    recurrence: { kind: 'daily', time: '08:30', end: null },
    execution: { type: 'imposed-session', sessionId: f.session(owner, 'starting').id },
  });
  await f.tick();
  assert.equal(f.only(late.id).status, 'pending');
  f.clock.at = local(10, 9, 0, 11);
  await f.tick();
  const missed = f.only(late.id);
  assert.deepEqual(
    [missed.status, missed.reason],
    ['missed', 'Attend la fin du tour de la session imposée depuis plus de 30 min'],
  );
  assert.ok(f.calls.notify.some((text) => text.includes('« Trop tard » n’a pas été lancée')));
  assert.equal(BUSY_WAIT_MS, 30 * MINUTE);
});

test('[SPEC-AG-3] an imposed session that waits for an answer gets nothing, and the owner is told', async () => {
  const f = fixture();
  const owner = f.project();
  const imposed = f.session(owner, 'waiting');
  const template = f.item({ projectId: owner.id, execution: { type: 'imposed-session', sessionId: imposed.id } });
  await f.tick();
  assert.deepEqual(f.calls.type, []);
  const run = f.only(template.id);
  assert.deepEqual(
    [run.status, run.reason],
    ['missed', 'Session imposée en attente d’une réponse : rien n’a été envoyé'],
  );
  assert.equal(f.calls.notify.length, 1);
  f.clock.at = local(11, 8, 30, 4);
  f.db.updateSession(imposed.id, { status: 'idle' });
  await f.tick();
  assert.equal(f.calls.type.length, 1, 'the next occurrence goes at its hour');
});

test('[SPEC-AG-3] an imposed session that has exited is resumed, and the text is typed once it is back at its prompt', async () => {
  const f = fixture();
  const owner = f.project();
  const imposed = f.session(owner, 'exited');
  const template = f.item({ projectId: owner.id, execution: { type: 'imposed-session', sessionId: imposed.id } });
  await f.tick();
  assert.deepEqual(f.calls.resume, [imposed.id]);
  assert.deepEqual(f.calls.type, []);
  assert.equal(f.only(template.id).status, 'pending');
  await f.tick();
  assert.deepEqual(f.calls.resume, [imposed.id], 'resumed once');
  f.db.updateSession(imposed.id, { status: 'idle' });
  await f.tick();
  assert.deepEqual(f.calls.type, [[imposed.id, 'Lire les messages']]);
  assert.equal(f.only(template.id).status, 'running');
});

test('[SPEC-AG-3] a session that is deleted or cannot be resumed is replaced by a new one with the settings of the project', async () => {
  const f = fixture();
  const owner = f.project();
  const gone = f.session(owner, 'idle');
  const deleted = f.item({
    projectId: owner.id,
    title: 'Supprimée',
    execution: { type: 'imposed-session', sessionId: gone.id },
  });
  const stuck = f.session(owner, 'exited');
  f.failures.resume = 'Rien à reprendre';
  const unresumable = f.item({
    projectId: owner.id,
    title: 'Sans reprise',
    execution: { type: 'imposed-session', sessionId: stuck.id },
  });
  f.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(gone.id);
  await f.tick();
  assert.equal(f.calls.create.length, 2);
  for (const call of f.calls.create) assert.deepEqual(call.overrides.prompt, 'Lire les messages');
  assert.deepEqual([f.only(deleted.id).status, f.only(unresumable.id).status], ['running', 'running']);
  assert.ok(
    f.calls.notify.includes('« Supprimée » s’exécute dans une nouvelle session : la session imposée a été supprimée'),
  );
  assert.ok(
    f.calls.notify.some((text) =>
      text.startsWith(
        '« Sans reprise » s’exécute dans une nouvelle session : la reprise de la session est impossible : Rien à reprendre',
      ),
    ),
  );
  const noProject = f.item({ title: 'Sans projet', execution: { type: 'imposed-session', sessionId: 'inconnue' } });
  await f.tick();
  assert.equal(f.only(noProject.id).status, 'failed');
  assert.match(f.only(noProject.id).reason, /le modèle n’a pas de projet/);
});

test('[SPEC-AG-3] one run at a time per imposed session unless the guard is off', async () => {
  const f = fixture();
  const owner = f.project();
  const imposed = f.session(owner, 'idle');
  const target = { type: 'imposed-session', sessionId: imposed.id };
  const first = f.item({ projectId: owner.id, title: 'Premier', execution: target });
  f.db.connection.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(f.clock.at - HOUR, imposed.id);
  await f.tick();
  assert.equal(f.only(first.id).status, 'running');
  const second = f.item({ projectId: owner.id, title: 'Deuxième', execution: target });
  const careless = f.item({
    projectId: owner.id,
    title: 'Sans garde',
    execution: target,
    guards: { oneAtATime: false },
  });
  await f.tick();
  assert.equal(f.only(second.id).reason, 'Une exécution est déjà en cours dans cette session');
  assert.equal(f.only(careless.id).status, 'running');
  assert.equal(f.calls.type.length, 2);
});

test('[SPEC-AG-3] an imposed session over the quota gives way to a new session on the least loaded account, or the run is not run', async () => {
  const f = fixture({ quota: 90 });
  const owner = f.project();
  const imposed = f.session(owner, 'idle', { claudeAccount: 'work' });
  f.loads.set('claude:work', 100);
  f.loads.set('claude:auto', 20);
  const target = { type: 'imposed-session', sessionId: imposed.id };
  const fallback = f.item({ projectId: owner.id, title: 'Repli', execution: target });
  const strict = f.item({
    projectId: owner.id,
    title: 'Strict',
    execution: target,
    guards: { newSessionOverQuota: false },
  });
  await f.tick();
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.calls.create[0].options.claudeAccount, 'second', 'the least loaded account');
  assert.equal(f.only(fallback.id).status, 'running');
  assert.notEqual(f.only(fallback.id).sessionId, imposed.id);
  assert.deepEqual(
    [f.only(strict.id).status, f.only(strict.id).reason],
    ['missed', 'Quota : claude work à 100 %, plafond 90 %'],
  );
  assert.deepEqual(f.calls.type, []);
  f.loads.set('claude:auto', 99);
  f.clock.at = local(11, 8, 30, 3);
  await f.tick();
  assert.equal(f.calls.create.length, 1, 'no account under the cap: nothing opens');
  assert.equal(f.runs(fallback.id).at(-1).status, 'missed');
});

test('[SPEC-AG-5] an occurrence late by more than a minute is a catch-up, within the window of the machine', async () => {
  const f = fixture({ catchUpHours: 2 });
  const owner = f.project();
  const eager = f.item({ projectId: owner.id, title: 'Rattrapable' });
  const strict = f.item({ projectId: owner.id, title: 'Sans rattrapage', guards: { catchUp: false } });
  f.clock.at = local(10, 8, 30, 59);
  await f.tick();
  assert.deepEqual(
    [f.only(eager.id).status, f.only(strict.id).status],
    ['running', 'running'],
    '59 seconds late is on time',
  );

  const later = fixture({ catchUpHours: 2 });
  const place = later.project();
  const woke = later.item({ projectId: place.id, title: 'Rattrapable' });
  const noCatchUp = later.item({ projectId: place.id, title: 'Sans rattrapage', guards: { catchUp: false } });
  later.clock.at = local(10, 9, 29);
  await later.tick();
  assert.equal(later.only(woke.id).status, 'running', 'an hour late, inside two');
  assert.equal(later.only(woke.id).startedAt, later.clock.at);
  assert.deepEqual(
    [later.only(noCatchUp.id).status, later.only(noCatchUp.id).reason],
    ['missed', 'Machine en veille : le rattrapage est décoché'],
  );
  assert.ok(later.calls.notify.some((text) => text.includes('« Sans rattrapage » n’a pas été lancée')));

  const long = fixture({ catchUpHours: 2 });
  const home = long.project();
  const asleep = long.item({ projectId: home.id, title: 'Endormie' });
  long.clock.at = local(10, 10, 31);
  await long.tick();
  assert.deepEqual(
    [long.only(asleep.id).status, long.only(asleep.id).reason],
    ['missed', 'Machine en veille depuis plus de 2 h'],
  );
  assert.equal(long.calls.create.length, 0);
});

test('[SPEC-AG-5] several occurrences missed in a sleep make one run, the latest, and the others are noted, once each', async () => {
  const f = fixture({ catchUpHours: 2 });
  const owner = f.project();
  const hourly = f.item({ projectId: owner.id, title: 'Chaque heure', recurrence: HOURLY }, local(10, 0, 5));
  f.clock.at = local(10, 5, 20);
  await f.tick();
  const found = f.runs(hourly.id);
  assert.deepEqual(
    found.map((run) => [run.originalDueAt, run.status]),
    [
      [local(10, 1), 'missed'],
      [local(10, 2), 'missed'],
      [local(10, 3), 'missed'],
      [local(10, 4), 'missed'],
      [local(10, 5), 'running'],
    ],
  );
  assert.equal(found[0].reason, 'Machine en veille : seule la dernière occurrence est rattrapée');
  assert.equal(found[0].finishedAt, f.clock.at);
  assert.equal(f.calls.create.length, 1);
  await f.tick();
  assert.equal(f.runs(hourly.id).length, 5, 'looked at once');

  const many = fixture({ catchUpHours: 2 });
  const place = many.project();
  const everyMinute = many.item(
    { projectId: place.id, title: 'Chaque minute', recurrence: { kind: 'cron', expression: '* * * * *', end: null } },
    local(9, 12),
  );
  many.clock.at = local(10, 8, 0, 20);
  await many.tick();
  const rows = many.runs(everyMinute.id);
  assert.equal(rows.length, MISSED_ROWS_MAX + 1, 'a bounded number of rows');
  assert.equal(rows.at(-1).status, 'running', 'the latest runs');
  assert.equal(rows.at(-1).originalDueAt, local(10, 8, 0));
  const oldest = rows[0];
  assert.equal(oldest.originalDueAt, local(10, 7, 40), 'the twenty before the latest');
  const total = (local(10, 8, 0) - local(9, 12)) / MINUTE;
  assert.match(oldest.reason, new RegExp(`\\(${total - 1 - MISSED_ROWS_MAX} autres avant celle-ci\\)$`));
  assert.ok(!rows.slice(1).some((run) => (run.reason ?? '').includes('autres avant')));
});

test('[SPEC-AG-5] an occurrence is counted once the item has its present form, and a run is written once', async () => {
  const f = fixture();
  const owner = f.project();
  const edited = f.item({ projectId: owner.id }, local(10, 8, 30, 5));
  await f.tick();
  assert.deepEqual(f.runs(edited.id), [], 'the hour came before the item was written');
  const off = f.item({ projectId: owner.id, title: 'Éteint', enabled: false });
  const broken = f.item({ projectId: owner.id, title: 'Cassé' });
  f.db.connection.prepare('UPDATE scheduled_items SET recurrence = ? WHERE id = ?').run('{', broken.id);
  await f.tick();
  assert.deepEqual(
    [f.runs(off.id).length, f.runs(broken.id).length],
    [0, 0],
    'a disabled item and an unreadable one never run',
  );
  assert.equal(f.calls.create.length, 0);
  assert.deepEqual(f.calls.logged, []);
});

test('[SPEC-AG-9] a « Lancer maintenant » nobody picked up before a restart is abandoned; an occurrence keeps waiting', async () => {
  const f = fixture();
  const owner = f.project();
  const template = f.item({ projectId: owner.id });
  const old = f.clock.at - 3 * HOUR;
  const request = f.store.insertRun({ itemId: template.id, dueAt: old, originalDueAt: null, status: 'pending' });
  const waiting = f.store.insertRun({ itemId: template.id, dueAt: old, originalDueAt: null, status: 'waiting-place' });
  const occurrence = f.store.insertRun({
    itemId: template.id,
    dueAt: f.clock.at + HOUR,
    originalDueAt: f.clock.at + HOUR,
    status: 'pending',
  });
  const waitingOccurrence = f.store.insertRun({
    itemId: template.id,
    dueAt: old,
    originalDueAt: old,
    status: 'waiting-place',
    reason: 'Plafond de sessions atteint (1/1)',
  });
  const changes = f.calls.changes;
  f.runner.recover();
  assert.equal(f.calls.changes, changes + 1, 'the agenda is announced once');
  for (const run of [request, waiting]) {
    const abandoned = f.store.getRun(run.id);
    assert.deepEqual(
      [abandoned.status, abandoned.reason, abandoned.finishedAt],
      ['cancelled', 'Demande abandonnée : le serveur a redémarré', f.clock.at],
    );
  }
  assert.equal(f.store.getRun(occurrence.id).status, 'pending');
  assert.equal(f.store.getRun(waitingOccurrence.id).status, 'waiting-place');
  assert.deepEqual(f.calls.notify, [], 'nothing to tell: the owner restarted the server');
  await f.tick();
  assert.equal(f.calls.create.length, 1, 'only the occurrence that waited for a place starts');
});

test('[SPEC-AG-9] a launch that was under way when the server stopped has failed and is never started again', async () => {
  const f = fixture();
  const owner = f.project();
  const template = f.item({ projectId: owner.id });
  const interrupted = f.store.insertRun({
    itemId: template.id,
    dueAt: local(10, 8, 30),
    originalDueAt: local(10, 8, 30),
    status: 'launching',
  });
  const going = f.session(owner, 'running');
  const reattached = f.store.insertRun({
    itemId: template.id,
    dueAt: local(9, 8, 30),
    originalDueAt: local(9, 8, 30),
    status: 'running',
  });
  f.store.updateRun(reattached.id, { sessionId: going.id, startedAt: f.clock.at - 5 * MINUTE });
  f.runner.recover();
  const failed = f.store.getRun(interrupted.id);
  assert.deepEqual(
    [failed.status, failed.reason, failed.finishedAt],
    ['failed', 'Lancement interrompu par un redémarrage', f.clock.at],
  );
  assert.ok(f.calls.notify.some((text) => text.includes('Lancement interrompu par un redémarrage')));
  await f.tick();
  assert.equal(f.calls.create.length, 0, 'the interrupted occurrence is not run again');
  assert.equal(f.store.getRun(reattached.id).status, 'running', 'a run that went is picked up again');
  f.endTurn(going.id, 'Terminé malgré le redémarrage', f.clock.at);
  await f.tick();
  assert.deepEqual(
    [f.store.getRun(reattached.id).status, f.store.getRun(reattached.id).summary],
    ['succeeded', 'Terminé malgré le redémarrage'],
  );
});

test('[SPEC-AG-3] « Demander confirmation avant de lancer » holds the run until it is confirmed, or until the next occurrence', async () => {
  const f = fixture();
  const owner = f.project();
  const template = f.item({ projectId: owner.id, guards: { confirmBefore: true } });
  await f.tick();
  assert.equal(f.calls.create.length, 0);
  let run = f.only(template.id);
  assert.deepEqual([run.status, run.reason], ['waiting-confirm', 'Attend une confirmation']);
  assert.deepEqual(f.calls.notify, ['« Revue du matin » attend une confirmation avant de se lancer']);
  await f.tick();
  assert.equal(f.calls.notify.length, 1, 'asked once');

  f.clock.at += 3 * HOUR;
  assert.equal(f.runner.confirm('inconnue'), null);
  const confirmed = f.runner.confirm(run.id);
  assert.deepEqual([confirmed.status, confirmed.reason], ['pending', 'Confirmée']);
  assert.equal(f.runner.confirm(run.id), null, 'a run that no longer waits cannot be confirmed');
  await f.tick();
  assert.equal(f.calls.create.length, 1, 'confirmed three hours late: it goes, it is neither late nor asked again');
  run = f.only(template.id);
  assert.deepEqual([run.status, run.startedAt], ['running', f.clock.at]);

  const again = fixture();
  const place = again.project();
  const unanswered = again.item({ projectId: place.id, guards: { confirmBefore: true } });
  await again.tick();
  again.clock.at = local(11, 8, 29);
  await again.tick();
  assert.equal(again.only(unanswered.id).status, 'waiting-confirm', 'until the next occurrence');
  again.clock.at = local(11, 8, 30);
  await again.tick();
  const rows = again.runs(unanswered.id);
  assert.deepEqual(
    rows.map((row) => [row.status, row.reason]),
    [
      ['missed', 'Non confirmée avant l’occurrence suivante'],
      ['waiting-confirm', 'Attend une confirmation'],
    ],
  );
  const once = fixture();
  const alone = once.project();
  const single = once.item(
    { projectId: alone.id, recurrence: { kind: 'once', at: local(10, 8, 30) }, guards: { confirmBefore: true } },
    local(10, 8),
  );
  await once.tick();
  once.clock.at = local(14, 8, 30);
  await once.tick();
  assert.equal(once.only(single.id).status, 'waiting-confirm', 'a one-time item has no next occurrence to wait for');
});

test('[SPEC-PL-11] [SPEC-AG-3] the suspension of the machine starts nothing, writes what comes during it « non lancée », and follows what goes', async () => {
  const f = fixture({ suspended: true });
  const owner = f.project();
  const imposed = f.session(owner, 'idle');
  const fresh = f.item({ projectId: owner.id, title: 'Nouvelle session' });
  const typed = f.item({
    projectId: owner.id,
    title: 'Dans ma session',
    execution: { type: 'imposed-session', sessionId: imposed.id },
  });
  const epic = f.db.createEpic(owner.id, 'Un epic', '', null);
  const entrusted = f.item(
    {
      kind: 'epic',
      epicId: epic.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: imposed.id },
    },
    local(10, 8),
  );
  const task = f.db.createTask(owner.id, 'Une commande', null);
  f.db.connection
    .prepare('UPDATE tasks SET execution = ? WHERE id = ?')
    .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'manual' }), task.id);
  const command = f.item(
    {
      kind: 'task',
      taskId: task.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'backlog' },
    },
    local(10, 8),
  );
  await f.tick();
  for (const entry of [fresh, typed, entrusted, command]) {
    const run = f.only(entry.id);
    assert.deepEqual([run.status, run.reason], ['missed', 'Planificateur suspendu'], entry.kind);
  }
  assert.deepEqual(
    [f.calls.create, f.calls.type, f.calls.resume, f.calls.entrust, f.calls.command, f.calls.kill],
    [[], [], [], [], [], []],
  );
  assert.deepEqual(f.calls.notify, [], 'the owner asked for the suspension: nothing to tell');

  // « Lancer maintenant » is a gesture of the owner, and what went before the suspension goes on to its end.
  const now = f.store.insertRun({ itemId: fresh.id, dueAt: f.clock.at, originalDueAt: null, status: 'pending' });
  const going = f.session(owner, 'running');
  const before = f.store.insertRun({
    itemId: typed.id,
    dueAt: local(9, 8, 30),
    originalDueAt: local(9, 8, 30),
    status: 'running',
  });
  f.store.updateRun(before.id, { sessionId: going.id, startedAt: f.clock.at - 5 * MINUTE });
  f.endTurn(going.id, 'Fini', f.clock.at);
  await f.tick();
  assert.equal(f.store.getRun(now.id).status, 'running');
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.store.getRun(before.id).status, 'succeeded');

  f.setSettings({ suspended: false });
  f.clock.at = local(11, 8, 30, 3);
  await f.tick();
  assert.equal(f.calls.create.length, 2, 'once resumed, the next occurrence runs at its hour');
});

test('[SPEC-PL-11] a run that waits for a place or a session keeps waiting while the machine is suspended', async () => {
  const f = fixture({ maxSessions: 1 });
  const owner = f.project();
  const busy = f.session(owner, 'running');
  const waiting = f.item({ projectId: owner.id });
  await f.tick();
  assert.equal(f.only(waiting.id).status, 'waiting-place');
  f.db.updateSession(busy.id, { status: 'idle' });
  f.setSettings({ suspended: true });
  await f.tick();
  assert.equal(f.only(waiting.id).status, 'waiting-place');
  assert.equal(f.calls.create.length, 0);
  f.setSettings({ suspended: false });
  await f.tick();
  assert.equal(f.only(waiting.id).status, 'running');
});

test('[SPEC-PL-10] the starts to come are the epics given to a session and the command tasks, each at the hour it waits for', async () => {
  const f = fixture();
  const owner = f.project();
  const imposed = f.session(owner, 'idle');
  const commandTask = (text) => {
    const created = f.db.createTask(owner.id, text, null);
    f.db.connection
      .prepare('UPDATE tasks SET execution = ? WHERE id = ?')
      .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'manual' }), created.id);
    return created;
  };
  const planned = (kind, ids, recurrence, extra = {}) =>
    f.item(
      {
        kind,
        title: '',
        instructions: '',
        maxMinutes: null,
        recurrence,
        execution: kind === 'epic' ? { type: 'imposed-session', sessionId: imposed.id } : { type: 'backlog' },
        ...ids,
        ...extra,
      },
      local(10, 8),
    );
  const epic = f.db.createEpic(owner.id, 'Un epic', '', null);
  // Created in the opposite order of their hours, so that the order of the list is the one of the hours.
  const task = commandTask('Sauvegarder');
  const night = planned('task', { taskId: task.id }, { kind: 'daily', time: '08:15', end: null });
  const evening = planned('epic', { epicId: epic.id }, { kind: 'once', at: local(10, 18, 30) });
  // An hour that came while nobody looked (the machine slept): the item still waits for its run, at that hour.
  const missed = commandTask('Ratée');
  const late = planned('task', { taskId: missed.id }, { kind: 'once', at: local(10, 8, 15) });
  // Not listed: a task of the queue (the scheduler holds it), a model, an item turned off, a command that went already.
  const ordinary = f.db.createTask(owner.id, 'Une tâche', null);
  planned('task', { taskId: ordinary.id }, { kind: 'once', at: local(10, 19) });
  f.item({ title: 'Revue', recurrence: { kind: 'once', at: local(10, 19) } }, local(10, 8));
  const off = commandTask('Éteinte');
  planned('task', { taskId: off.id }, { kind: 'once', at: local(10, 20) }, { enabled: false });
  const gone = commandTask('Déjà partie');
  const went = planned('task', { taskId: gone.id }, { kind: 'once', at: local(10, 8, 30) });
  f.store.insertRun({ itemId: went.id, dueAt: local(10, 8, 30), originalDueAt: local(10, 8, 30), status: 'running' });

  const summary = () =>
    f.runner
      .plannedStarts()
      .map((start) => [start.itemId, start.kind, start.taskId, start.epicId, start.at, start.waiting]);
  assert.deepEqual(summary(), [
    [late.id, 'task', missed.id, null, local(10, 8, 15), null],
    [evening.id, 'epic', null, epic.id, local(10, 18, 30), null],
    [night.id, 'task', task.id, null, local(11, 8, 15), null],
  ]);

  // A run that waits for its session or a place: its hour is the one of the run, and it says why.
  const waiting = f.store.insertRun({
    itemId: evening.id,
    dueAt: local(10, 8, 20),
    originalDueAt: local(10, 18, 30),
    status: 'pending',
    reason: 'Attend la fin du tour de la session imposée',
  });
  const ofEvening = () => summary().find((start) => start[0] === evening.id);
  assert.deepEqual(ofEvening().slice(1, 6), [
    'epic',
    null,
    epic.id,
    local(10, 8, 20),
    { status: 'pending', reason: 'Attend la fin du tour de la session imposée' },
  ]);
  f.store.updateRun(waiting.id, { status: 'waiting-place', reason: 'Plafond de sessions atteint (4/4)' });
  assert.deepEqual(ofEvening()[5], { status: 'waiting-place', reason: 'Plafond de sessions atteint (4/4)' });
  f.store.updateRun(waiting.id, { status: 'running' });
  assert.deepEqual(
    summary().map((start) => start[0]),
    [late.id, night.id],
    'a run that started is in progress, no longer to come',
  );
  f.store.updateRun(waiting.id, { status: 'succeeded', finishedAt: local(10, 8, 40) });
  assert.deepEqual(
    summary().map((start) => start[0]),
    [late.id, night.id],
    'nor is the occurrence that has gone, whatever came of it',
  );
});

test('[SPEC-PL-8] an epic given to a session starts at its hour and ends with the run of the epic', async () => {
  const f = fixture({ maxSessions: 2 });
  const owner = f.project();
  const imposed = f.session(owner, 'idle');
  const epic = f.db.createEpic(owner.id, 'Poser les étagères', '', null);
  const entry = f.item(
    {
      kind: 'epic',
      epicId: epic.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: imposed.id },
    },
    local(10, 8),
  );
  await f.tick();
  assert.deepEqual(f.calls.entrust, [[epic.id, imposed.id]]);
  let run = f.only(entry.id);
  assert.deepEqual([run.status, run.sessionId, run.startedAt], ['running', imposed.id, f.clock.at]);
  await f.tick();
  assert.equal(f.calls.entrust.length, 1);
  f.epicRuns[0].status = 'waiting-validation';
  await f.tick();
  assert.equal(f.only(entry.id).status, 'running', 'an epic that waits for a validation is still going');
  f.epicRuns[0].status = 'blocked';
  await f.tick();
  assert.equal(f.only(entry.id).status, 'running', 'an epic that waits for the owner is still going');
  f.epicRuns[0].status = 'succeeded';
  await f.tick();
  run = f.only(entry.id);
  assert.deepEqual([run.status, run.finishedAt], ['succeeded', f.clock.at]);

  const refused = fixture();
  const home = refused.project();
  const session = refused.session(home, 'idle');
  const other = refused.db.createEpic(home.id, 'Un autre', '', null);
  const bad = refused.item(
    {
      kind: 'epic',
      epicId: other.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: session.id },
    },
    local(10, 8),
  );
  refused.failures.entrust = 'Cette session traite déjà un epic.';
  await refused.tick();
  assert.deepEqual(
    [refused.only(bad.id).status, refused.only(bad.id).reason],
    ['failed', 'Cette session traite déjà un epic.'],
  );
  assert.equal(refused.calls.notify.length, 1);
});

test('[SPEC-PL-8] an epic takes a place like any other run, waits for its session, and stops when its run fails', async () => {
  const f = fixture({ maxSessions: 1 });
  const owner = f.project();
  const worker = f.session(owner, 'running');
  const imposed = f.session(owner, 'running');
  const epic = f.db.createEpic(owner.id, 'Poser les étagères', '', null);
  const entry = f.item(
    {
      kind: 'epic',
      epicId: epic.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: imposed.id },
    },
    local(10, 8),
  );
  await f.tick();
  assert.equal(f.only(entry.id).reason, 'Attend la fin du tour de la session imposée', 'the session works first');
  f.db.updateSession(imposed.id, { status: 'idle' });
  await f.tick();
  assert.deepEqual(
    [f.only(entry.id).status, f.only(entry.id).reason],
    ['waiting-place', 'Plafond de sessions atteint (1/1)'],
  );
  assert.deepEqual(f.calls.entrust, []);
  f.db.updateSession(worker.id, { status: 'idle' });
  await f.tick();
  assert.equal(f.only(entry.id).status, 'running');
  f.epicRuns[0].status = 'failed';
  f.epicRuns[0].error = 'Une étape a échoué';
  await f.tick();
  assert.deepEqual([f.only(entry.id).status, f.only(entry.id).reason], ['failed', 'Une étape a échoué']);
});

test('[SPEC-AG-2] a command task starts its command at its hour, with no session and no place, and ends with the command', async () => {
  const f = fixture({ maxSessions: 0 });
  const owner = f.project();
  const task = f.db.createTask(owner.id, 'Sauvegarder la base', null);
  f.db.connection
    .prepare('UPDATE tasks SET execution = ? WHERE id = ?')
    .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'exit-zero' }), task.id);
  const entry = f.item(
    {
      kind: 'task',
      taskId: task.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'backlog' },
    },
    local(10, 8),
  );
  await f.tick();
  assert.deepEqual(f.calls.command, [task.id], 'no cap stops it: it takes no place');
  assert.equal(f.calls.create.length, 0);
  assert.equal(f.only(entry.id).status, 'running');
  await f.tick();
  assert.equal(f.calls.command.length, 1);
  Object.assign(f.commandRuns[0], { status: 'succeeded', exitCode: 0, output: 'copie…\n12 fichiers sauvegardés\n' });
  await f.tick();
  const run = f.only(entry.id);
  assert.deepEqual([run.status, run.summary], ['succeeded', '12 fichiers sauvegardés']);

  const bad = fixture();
  const place = bad.project();
  const broken = bad.db.createTask(place.id, 'Nettoyer', null);
  bad.db.connection
    .prepare('UPDATE tasks SET execution = ? WHERE id = ?')
    .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'manual' }), broken.id);
  const failing = bad.item(
    {
      kind: 'task',
      taskId: broken.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'backlog' },
    },
    local(10, 8),
  );
  await bad.tick();
  Object.assign(bad.commandRuns[0], { status: 'failed', exitCode: 2, output: 'erreur : disque plein\n' });
  await bad.tick();
  assert.deepEqual(
    [bad.only(failing.id).status, bad.only(failing.id).reason, bad.only(failing.id).summary],
    ['failed', 'Commande failed (code 2)', 'erreur : disque plein'],
  );
});

test('« Lancer maintenant » runs outside the caps, the quota and the hours, and is not asked to confirm', async () => {
  const f = fixture({ maxSessions: 0, quota: 50 });
  const owner = f.project();
  f.loads.set('claude', 99);
  const template = f.item({
    projectId: owner.id,
    guards: { confirmBefore: true },
    recurrence: { kind: 'once', at: local(20, 8, 30) },
  });
  const run = f.store.insertRun({
    itemId: template.id,
    dueAt: f.clock.at - 10 * HOUR,
    originalDueAt: null,
    status: 'pending',
  });
  await f.tick();
  assert.equal(f.calls.create.length, 1);
  assert.deepEqual([f.store.getRun(run.id).status, f.store.getRun(run.id).reason], ['running', null]);
});

test('[SPEC-AG-2] the run of a task the queue starts follows what the queue says and does of the task', async () => {
  const f = fixture();
  const owner = f.project();
  const task = f.db.createTask(owner.id, 'Huiler les gonds', null);
  const entry = f.item(
    {
      kind: 'task',
      taskId: task.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'backlog' },
    },
    local(10, 8),
  );
  await f.tick();
  assert.equal(f.only(entry.id).status, 'pending', 'the queue starts a task, the runner only writes its run');
  assert.deepEqual([f.calls.create, f.calls.command], [[], []]);

  f.runner.syncTasks(() => ({ reason: 'Attend 1 tâche(s) dont elle dépend', place: false }));
  assert.deepEqual(
    [f.only(entry.id).status, f.only(entry.id).reason],
    ['pending', 'En retard : Attend 1 tâche(s) dont elle dépend'],
  );
  f.runner.syncTasks(() => ({ reason: 'Plafond de sessions atteint (4/4)', place: true }));
  assert.deepEqual(
    [f.only(entry.id).status, f.only(entry.id).reason],
    ['waiting-place', 'Plafond de sessions atteint (4/4)'],
  );
  const changes = f.calls.changes;
  f.runner.syncTasks(() => ({ reason: 'Plafond de sessions atteint (4/4)', place: true }));
  assert.equal(f.calls.changes, changes, 'the same standing says nothing again');

  const started = f.taskRuns.start(task.id, false);
  f.runner.syncTasks(() => null);
  let run = f.only(entry.id);
  assert.deepEqual([run.status, run.taskRunId, run.reason, run.startedAt], ['running', started.id, null, f.clock.at]);
  f.taskRuns.update(started.id, { status: 'failed', reason: 'La sous-tâche 1 a échoué' });
  f.runner.syncTasks(() => null);
  run = f.only(entry.id);
  assert.deepEqual([run.status, run.reason], ['failed', 'La sous-tâche 1 a échoué']);
  assert.ok(f.calls.notify.some((text) => text.includes('« Huiler les gonds » a échoué : La sous-tâche 1 a échoué')));
});

test('[SPEC-AG-2] the run of a planned task ends with the task: done, or cancelled with its run', async () => {
  const f = fixture();
  const owner = f.project();
  const done = f.db.createTask(owner.id, 'Finie', null);
  const dropped = f.db.createTask(owner.id, 'Abandonnée', null);
  const entries = [done, dropped].map((task) =>
    f.item(
      {
        kind: 'task',
        taskId: task.id,
        title: '',
        instructions: '',
        maxMinutes: null,
        recurrence: { kind: 'once', at: local(10, 8, 30) },
        execution: { type: 'backlog' },
      },
      local(10, 8),
    ),
  );
  await f.tick();
  const [first, second] = [done, dropped].map((task) => f.taskRuns.start(task.id, false));
  f.runner.syncTasks(() => null);
  assert.deepEqual(
    entries.map((entry) => f.only(entry.id).status),
    ['running', 'running'],
  );
  f.taskRuns.update(first.id, { status: 'done' });
  f.db.updateTask(done.id, { status: 'done' });
  f.taskRuns.update(second.id, { status: 'cancelled' });
  f.runner.syncTasks(() => null);
  assert.equal(f.only(entries[0].id).status, 'succeeded');
  assert.deepEqual(
    [f.only(entries[1].id).status, f.only(entries[1].id).reason],
    ['cancelled', 'L’exécution de la tâche a été annulée'],
  );
});

test('[SPEC-AG-5] 60 seconds late is on time, 61 is a catch-up that the guard can refuse', async () => {
  for (const [late, expected] of [
    [60, 'running'],
    [61, 'missed'],
  ]) {
    const f = fixture();
    const owner = f.project();
    const template = f.item({ projectId: owner.id, guards: { catchUp: false } });
    f.clock.at = local(10, 8, 30, late);
    await f.tick();
    assert.equal(f.only(template.id).status, expected, `${late} s`);
  }
});

test('[SPEC-AG-5] a very long sleep counts « or more » occurrences when there are too many to count', async () => {
  const f = fixture({ catchUpHours: 2 });
  const owner = f.project();
  const everyMinute = f.item(
    { projectId: owner.id, title: 'Chaque minute', recurrence: { kind: 'cron', expression: '* * * * *', end: null } },
    local(2, 12),
  );
  f.clock.at = local(10, 8, 0, 20);
  await f.tick();
  const rows = f.runs(everyMinute.id);
  assert.equal(rows.length, MISSED_ROWS_MAX + 1);
  assert.match(rows[0].reason, /\(10000 ou plus autres avant celle-ci\)$/);
  assert.equal(rows.at(-1).status, 'running');
});

test('the summary of a run is the last message of the turn, cut at 400 characters, and empty when the turn said nothing', async () => {
  const f = fixture();
  const owner = f.project();
  const long = f.item({ projectId: owner.id, title: 'Longue' });
  const silent = f.item({ projectId: owner.id, title: 'Muette' });
  await f.tick();
  const [longRun, silentRun] = [long, silent].map((entry) => f.only(entry.id));
  f.clock.at += MINUTE;
  f.endTurn(longRun.sessionId, 'x'.repeat(600));
  f.db.updateSession(silentRun.sessionId, {
    status: 'idle',
    attentionDetail: { kind: 'permission', message: 'Autoriser ?' },
  });
  f.db.connection.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(f.clock.at + 1, silentRun.sessionId);
  f.clock.at += MINUTE;
  await f.tick();
  assert.equal(f.store.getRun(longRun.id).summary, `${'x'.repeat(399)}…`);
  assert.deepEqual([f.store.getRun(silentRun.id).status, f.store.getRun(silentRun.id).summary], ['succeeded', null]);
});

test('a session that is back at its prompt at the very instant the run began has not played its turn', async () => {
  const f = fixture();
  const owner = f.project();
  const template = f.item({ projectId: owner.id });
  await f.tick();
  const run = f.only(template.id);
  f.endTurn(run.sessionId, 'Trop tôt', run.startedAt);
  await f.tick();
  assert.equal(f.only(template.id).status, 'running');
  f.endTurn(run.sessionId, 'Fait', run.startedAt + 1);
  await f.tick();
  assert.equal(f.only(template.id).status, 'succeeded');
});

test('[SPEC-AG-2] a screen gone quiet is not the end of a turn: only an end the agent reported counts', async () => {
  const f = fixture();
  const owner = f.project();
  const template = f.item({ projectId: owner.id });
  await f.tick();
  const run = f.only(template.id);
  for (const reason of [HEURISTIC_IDLE_REASON, UNCONFIRMED_IDLE_REASON]) {
    f.db.updateSession(run.sessionId, { status: 'idle', attentionReason: reason });
    f.db.connection.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(run.startedAt + 5000, run.sessionId);
    await f.tick();
    assert.equal(f.only(template.id).status, 'running', `idle for the reason « ${reason} »`);
  }
  f.endTurn(run.sessionId, 'Fait', run.startedAt + 9000);
  await f.tick();
  assert.deepEqual([f.only(template.id).status, f.only(template.id).summary], ['succeeded', 'Fait']);
});

test('a run in a session ends with the session: exit code 0 succeeds, another code or none fails, a deleted session fails', async () => {
  const f = fixture();
  const owner = f.project('Atelier', 10);
  const templates = ['Sortie nette', 'Sortie en erreur', 'Fermée', 'Disparue'].map((title) =>
    f.item({ projectId: owner.id, title }),
  );
  await f.tick();
  const [clean, broken, closed, gone] = templates.map((entry) => f.only(entry.id));
  f.clock.at += MINUTE;
  f.db.updateSession(clean.sessionId, {
    status: 'exited',
    exitCode: 0,
    attentionDetail: { kind: 'turn', message: 'Tout est dit' },
  });
  f.db.updateSession(broken.sessionId, { status: 'exited', exitCode: 3 });
  f.db.updateSession(closed.sessionId, { status: 'exited' });
  f.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(gone.sessionId);
  await f.tick();
  const after = (run) => [f.store.getRun(run.id).status, f.store.getRun(run.id).reason, f.store.getRun(run.id).summary];
  assert.deepEqual(after(clean), ['succeeded', null, 'Tout est dit']);
  assert.deepEqual(after(broken), ['failed', 'Session sortie avec le code 3', null]);
  assert.deepEqual(after(closed), ['failed', 'Session fermée avant la fin du tour', null]);
  assert.deepEqual(after(gone), ['failed', 'La session de l’exécution a disparu', null]);
});

test('two templates due in one pass share the places of the machine in the order of their hours', async () => {
  const f = fixture({ maxSessions: 1 });
  const first = f.project('Premier');
  const second = f.project('Second');
  const early = f.item({ projectId: first.id, title: 'Tôt', recurrence: { kind: 'daily', time: '08:00', end: null } });
  const late = f.item({ projectId: second.id, title: 'Tard' });
  await f.tick();
  assert.deepEqual([f.only(early.id).status, f.only(late.id).status], ['running', 'waiting-place']);
  assert.equal(f.only(late.id).reason, 'Plafond de sessions atteint (1/1)');
  assert.equal(f.calls.create.length, 1);
});

test('[SPEC-AG-3] the quota is a cap that the load reaches, and a session of another agent is not opened on a claude account', async () => {
  const f = fixture({ quota: 90 });
  const owner = f.project();
  f.loads.set('claude', 90);
  const reached = f.item({ projectId: owner.id, title: 'Au plafond' });
  await f.tick();
  assert.equal(f.only(reached.id).status, 'missed', 'a load equal to the cap is over it');

  const g = fixture({ quota: 90 });
  const home = g.project();
  g.loads.set('claude', 89.4);
  g.loads.set('codex', 95);
  const under = g.item({ projectId: home.id, title: 'Sous le plafond' });
  const other = g.item({
    projectId: home.id,
    title: 'Autre agent',
    execution: { type: 'new-session', agent: 'codex' },
  });
  await g.tick();
  assert.equal(g.only(under.id).status, 'running');
  assert.deepEqual(
    [g.only(other.id).status, g.only(other.id).reason],
    ['missed', 'Quota : codex à 95 %, plafond 90 %'],
  );
  const opened = g.calls.create.map((call) => call.options.claudeAccount);
  assert.deepEqual(opened, ['second'], 'the account only goes with a claude session');

  const h = fixture();
  const place = h.project();
  const cheap = h.item({ projectId: place.id, execution: { type: 'new-session', agent: 'codex' } });
  await h.tick();
  assert.equal(h.only(cheap.id).status, 'running');
  assert.equal('claudeAccount' in h.calls.create[0].options, false);
});

test('a run waits 30 minutes for a busy session, to the second, and a machine that cannot do what the run asks says so', async () => {
  const f = fixture();
  const owner = f.project();
  const imposed = f.session(owner, 'running');
  const template = f.item({ projectId: owner.id, execution: { type: 'imposed-session', sessionId: imposed.id } });
  await f.tick();
  f.clock.at = local(10, 9, 0, 0);
  await f.tick();
  assert.equal(f.only(template.id).status, 'pending', 'at exactly 30 minutes it still waits');
  f.clock.at = local(10, 9, 0, 1);
  await f.tick();
  assert.equal(f.only(template.id).status, 'missed');

  const refused = fixture();
  const home = refused.project();
  const target = refused.session(home, 'idle');
  refused.failures.type = true;
  const typed = refused.item({ projectId: home.id, execution: { type: 'imposed-session', sessionId: target.id } });
  await refused.tick();
  assert.deepEqual(
    [refused.only(typed.id).status, refused.only(typed.id).reason],
    ['failed', 'Le texte n’a pas pu être tapé dans la session'],
  );

  const bare = fixture({ without: ['resume', 'entrust', 'startCommand'] });
  const place = bare.project();
  const closed = bare.session(place, 'exited');
  const reopened = bare.item({
    projectId: place.id,
    title: 'Reprise',
    execution: { type: 'imposed-session', sessionId: closed.id },
  });
  const epic = bare.db.createEpic(place.id, 'Un epic', '', null);
  const idle = bare.session(place, 'idle');
  const entrust = bare.item(
    {
      kind: 'epic',
      epicId: epic.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: idle.id },
    },
    local(10, 8),
  );
  const task = bare.db.createTask(place.id, 'Une commande', null);
  bare.db.connection
    .prepare('UPDATE tasks SET execution = ? WHERE id = ?')
    .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'manual' }), task.id);
  const command = bare.item(
    {
      kind: 'task',
      taskId: task.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'backlog' },
    },
    local(10, 8),
  );
  await bare.tick();
  assert.equal(
    bare.only(reopened.id).status,
    'running',
    'a new session took the place of the one that cannot be reopened',
  );
  assert.ok(
    bare.calls.notify.includes(
      '« Reprise » s’exécute dans une nouvelle session : cette machine ne reprend pas les sessions',
    ),
  );
  assert.deepEqual(
    [bare.only(entrust.id).status, bare.only(entrust.id).reason],
    ['failed', 'Cette machine ne confie pas d’epic à une session'],
  );
  assert.deepEqual(
    [bare.only(command.id).status, bare.only(command.id).reason],
    ['failed', 'Cette machine ne lance pas de commande'],
  );
});

test('an epic or a command that cannot be found when the run follows it fails the run, and the 1 s of slack finds the one that began just before', async () => {
  const f = fixture();
  const owner = f.project();
  const imposed = f.session(owner, 'idle');
  const epic = f.db.createEpic(owner.id, 'Un epic', '', null);
  const entry = f.item(
    {
      kind: 'epic',
      epicId: epic.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: imposed.id },
    },
    local(10, 8),
  );
  const task = f.db.createTask(owner.id, 'Une commande', null);
  f.db.connection
    .prepare('UPDATE tasks SET execution = ? WHERE id = ?')
    .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'manual' }), task.id);
  const command = f.item(
    {
      kind: 'task',
      taskId: task.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'backlog' },
    },
    local(10, 8),
  );
  await f.tick();
  f.epicRuns[0].startedAt -= 500;
  f.commandRuns.length = 0;
  await f.tick();
  assert.equal(f.only(entry.id).status, 'running', 'an epic run that began 0.5 s before is the one');
  assert.deepEqual(
    [f.only(command.id).status, f.only(command.id).reason],
    ['failed', 'L’exécution de la commande a disparu'],
  );
  f.epicRuns.length = 0;
  await f.tick();
  assert.deepEqual([f.only(entry.id).status, f.only(entry.id).reason], ['failed', 'L’exécution de l’epic a disparu']);

  const g = fixture();
  const home = g.project();
  const target = g.session(home, 'idle');
  const other = g.db.createEpic(home.id, 'Autre', '', null);
  const slow = g.item(
    {
      kind: 'epic',
      epicId: other.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: target.id },
    },
    local(10, 8),
  );
  const job = g.db.createTask(home.id, 'Une commande', null);
  g.db.connection
    .prepare('UPDATE tasks SET execution = ? WHERE id = ?')
    .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'manual' }), job.id);
  const ran = g.item(
    {
      kind: 'task',
      taskId: job.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'backlog' },
    },
    local(10, 8),
  );
  await g.tick();
  g.epicRuns[0].startedAt -= 1500;
  await g.tick();
  assert.equal(g.only(slow.id).status, 'failed', 'an epic run that began 1.5 s before is not the one');
  Object.assign(g.commandRuns[0], { status: 'failed', exitCode: null, error: null, output: '' });
  await g.tick();
  assert.deepEqual([g.only(ran.id).status, g.only(ran.id).reason], ['failed', 'Commande failed']);
});

test('a pass whose epic cannot be entrusted fails that run, logs it, and still starts the other items', async () => {
  const f = fixture();
  const owner = f.project();
  const imposed = f.session(owner, 'idle');
  const epic = f.db.createEpic(owner.id, 'Un epic', '', null);
  f.failures.entrust = 'Cette session traite déjà un epic.';
  const refused = f.item(
    {
      kind: 'epic',
      epicId: epic.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: imposed.id },
    },
    local(10, 8),
  );
  const fine = f.item({
    projectId: owner.id,
    title: 'Tranquille',
    recurrence: { kind: 'daily', time: '08:30', end: null },
  });
  await f.tick();
  assert.deepEqual(
    [f.only(refused.id).status, f.only(refused.id).reason],
    ['failed', 'Cette session traite déjà un epic.'],
  );
  assert.equal(f.only(fine.id).status, 'running');
  assert.equal(f.calls.logged.length, 1);
  assert.match(f.calls.logged[0], /Agenda : exécution interrompue\./);
});

test('[SPEC-AG-2] the run of a planned task that is moved to a later hour is left alone until that hour', async () => {
  const f = fixture();
  const owner = f.project();
  const task = f.db.createTask(owner.id, 'Huiler les gonds', null);
  const entry = f.item(
    {
      kind: 'task',
      taskId: task.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'backlog' },
    },
    local(10, 8),
  );
  await f.tick();
  f.store.updateRun(f.only(entry.id).id, { dueAt: local(10, 14) });
  const changes = f.calls.changes;
  f.runner.syncTasks(() => ({ reason: 'Plafond de sessions atteint (4/4)', place: true }));
  assert.deepEqual([f.only(entry.id).status, f.only(entry.id).reason], ['pending', null]);
  assert.equal(f.calls.changes, changes);
  f.clock.at = local(10, 14);
  f.runner.syncTasks(() => ({ reason: 'Plafond de sessions atteint (4/4)', place: true }));
  assert.equal(f.only(entry.id).status, 'waiting-place');
});

test('[SPEC-PL-11] several occurrences that came during the suspension are all written as the suspension', async () => {
  const f = fixture({ suspended: true });
  const owner = f.project();
  const hourly = f.item({ projectId: owner.id, title: 'Chaque heure', recurrence: HOURLY }, local(10, 0, 5));
  f.clock.at = local(10, 3, 20);
  await f.tick();
  assert.deepEqual(
    f.runs(hourly.id).map((run) => [run.originalDueAt, run.status, run.reason]),
    [
      [local(10, 1), 'missed', 'Planificateur suspendu'],
      [local(10, 2), 'missed', 'Planificateur suspendu'],
      [local(10, 3), 'missed', 'Planificateur suspendu'],
    ],
  );
  assert.deepEqual(f.calls.notify, []);
});

test('a run that was written for an item that has since been turned off does not start', async () => {
  const f = fixture({ maxSessions: 1 });
  const owner = f.project();
  const busy = f.session(owner, 'running');
  const template = f.item({ projectId: owner.id });
  await f.tick();
  assert.equal(f.only(template.id).status, 'waiting-place');
  f.store.updateItem(template.id, { enabled: false }, f.clock.at);
  f.db.updateSession(busy.id, { status: 'idle' });
  await f.tick();
  assert.equal(f.calls.create.length, 0);
  assert.equal(f.only(template.id).status, 'waiting-place');
});

test('[SPEC-AG-5] a run is judged for lateness once: one that waited for a place keeps waiting beyond the window', async () => {
  const f = fixture({ maxSessions: 1, catchUpHours: 2 });
  const owner = f.project();
  const busy = f.session(owner, 'running');
  const template = f.item({ projectId: owner.id });
  await f.tick();
  assert.equal(f.only(template.id).status, 'waiting-place');
  f.clock.at += 3 * HOUR;
  f.db.updateSession(busy.id, { status: 'idle' });
  await f.tick();
  assert.equal(f.only(template.id).status, 'running', 'three hours late for the place, not for the hour');

  const exact = fixture({ catchUpHours: 2 });
  const home = exact.project();
  const at = exact.item({ projectId: home.id });
  exact.clock.at = local(10, 10, 30);
  await exact.tick();
  assert.equal(exact.only(at.id).status, 'running', 'late by exactly the window is inside it');
  const over = fixture({ catchUpHours: 2 });
  const place = over.project();
  const beyond = over.item({ projectId: place.id });
  over.clock.at = local(10, 10, 30, 1);
  await over.tick();
  assert.equal(over.only(beyond.id).status, 'missed');
});

test('a template that names no agent uses the one of its project', async () => {
  const f = fixture();
  const owner = f.project();
  f.db.updateProject(owner.id, { sessionDefaults: { ...owner.sessionDefaults, agent: 'codex' } });
  const template = f.item({ projectId: owner.id, execution: { type: 'new-session' } });
  await f.tick();
  assert.equal(f.calls.create[0].overrides.agent, 'codex');
  assert.equal(f.only(template.id).status, 'running');
});

test('a text typed into an imposed session takes a place for the rest of the pass', async () => {
  const f = fixture({ maxSessions: 1 });
  const first = f.project('Premier');
  const second = f.project('Second');
  const idle = f.session(first, 'idle');
  const typed = f.item({
    projectId: first.id,
    title: 'Tapée',
    recurrence: { kind: 'daily', time: '08:00', end: null },
    execution: { type: 'imposed-session', sessionId: idle.id },
  });
  const fresh = f.item({ projectId: second.id, title: 'Neuve' });
  f.db.connection.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(f.clock.at - HOUR, idle.id);
  await f.tick();
  assert.equal(f.only(typed.id).status, 'running');
  assert.deepEqual(
    [f.only(fresh.id).status, f.only(fresh.id).reason],
    ['waiting-place', 'Plafond de sessions atteint (1/1)'],
  );
});

test('the quota of the main account is told without a name', async () => {
  const f = fixture({ quota: 90 });
  const owner = f.project();
  f.loads.set('claude', 95);
  const template = f.item({ projectId: owner.id, execution: { type: 'new-session', account: null } });
  await f.tick();
  assert.equal(f.only(template.id).reason, 'Quota : claude à 95 %, plafond 90 %');
});

test('an epic whose account is over the quota is not run', async () => {
  const f = fixture({ quota: 90 });
  const owner = f.project();
  const tired = f.session(owner, 'idle', { claudeAccount: 'work' });
  const epic = f.db.createEpic(owner.id, 'Deux', '', null);
  const over = f.item(
    {
      kind: 'epic',
      epicId: epic.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: tired.id },
    },
    local(10, 8),
  );
  f.loads.set('claude:work', 100);
  await f.tick();
  assert.deepEqual(
    [f.only(over.id).status, f.only(over.id).reason],
    ['missed', 'Quota : claude work à 100 %, plafond 90 %'],
  );
  assert.deepEqual(f.calls.entrust, []);
  assert.deepEqual(f.calls.create, []);
});

/** An epic given to `session` at 8:30, today. */
const epicItem = (f, owner, session, title = 'Poser les étagères') => {
  const epic = f.db.createEpic(owner.id, title, '', null);
  const entry = f.item(
    {
      kind: 'epic',
      epicId: epic.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: session.id },
    },
    local(10, 8),
  );
  return { epic, entry };
};

test('[SPEC-AG-3] an epic whose session is deleted or cannot be resumed gets a new session, and is entrusted to it at its prompt [SPEC-AG-11]', async () => {
  const f = fixture();
  const owner = f.project();
  const gone = f.session(owner, 'idle');
  const stuck = f.session(owner, 'exited');
  const lost = epicItem(f, owner, gone, 'Supprimée');
  const unresumable = epicItem(f, owner, stuck, 'Sans reprise');
  f.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(gone.id);
  f.failures.resume = 'Rien à reprendre';
  await f.tick();
  assert.equal(f.calls.create.length, 2, 'one new session for each');
  for (const call of f.calls.create) {
    assert.equal(call.overrides.prompt, '', 'it opens at its prompt: the epic sends its steps');
    assert.equal(call.project, 'Atelier');
    assert.equal(call.options.rememberDefaults, false);
  }
  assert.deepEqual(
    f.calls.create.map((call) => call.options.title),
    ['Supprimée', 'Sans reprise'],
  );
  assert.ok(
    f.calls.notify.includes('« Supprimée » s’exécute dans une nouvelle session : la session imposée a été supprimée'),
  );
  assert.ok(
    f.calls.notify.some((text) =>
      text.startsWith(
        '« Sans reprise » s’exécute dans une nouvelle session : la reprise de la session est impossible : Rien à reprendre',
      ),
    ),
  );
  const first = f.only(lost.entry.id);
  const second = f.only(unresumable.entry.id);
  assert.deepEqual([first.status, second.status], ['pending', 'pending']);
  assert.deepEqual([first.reason, second.reason], Array(2).fill('Nouvelle session : attend son invite'));
  assert.deepEqual(f.calls.entrust, [], 'not before the new session is at its prompt');
  assert.notEqual(first.sessionId, second.sessionId);
  assert.equal(f.db.getSession(first.sessionId).projectId, owner.id);

  // The new sessions are at work: the epic waits for them, and no other session opens.
  await f.tick();
  assert.equal(f.calls.create.length, 2);
  assert.equal(f.only(lost.entry.id).reason, 'Attend la fin du tour de la session imposée');
  assert.deepEqual(f.calls.entrust, []);

  // At their prompt: the epic is entrusted to the session that was opened, not to the one that was imposed.
  f.db.updateSession(first.sessionId, { status: 'idle' });
  f.db.updateSession(second.sessionId, { status: 'idle' });
  await f.tick();
  assert.deepEqual(f.calls.entrust, [
    [lost.epic.id, first.sessionId],
    [unresumable.epic.id, second.sessionId],
  ]);
  assert.deepEqual(
    [f.only(lost.entry.id).status, f.only(lost.entry.id).sessionId, f.only(lost.entry.id).startedAt],
    ['running', first.sessionId, f.clock.at],
  );
  assert.equal(f.calls.create.length, 2, 'the session is replaced once');
  assert.equal(f.calls.notify.length, 2, 'and the owner is told once');
});

test('[SPEC-AG-3] an epic in a session that has exited resumes it, and is entrusted once it is back at its prompt', async () => {
  const f = fixture();
  const owner = f.project();
  const closed = f.session(owner, 'exited');
  const { epic, entry } = epicItem(f, owner, closed);
  await f.tick();
  assert.deepEqual(f.calls.resume, [closed.id]);
  assert.deepEqual(
    [f.only(entry.id).status, f.only(entry.id).reason],
    ['pending', 'Session reprise : attend son invite'],
  );
  assert.deepEqual([f.calls.entrust, f.calls.create], [[], []]);
  await f.tick();
  assert.deepEqual(f.calls.resume, [closed.id], 'resumed once');
  assert.deepEqual(f.calls.entrust, [], 'the session is starting: the epic waits');
  f.db.updateSession(closed.id, { status: 'idle' });
  await f.tick();
  assert.deepEqual(f.calls.entrust, [[epic.id, closed.id]]);
  assert.deepEqual([f.only(entry.id).status, f.only(entry.id).sessionId], ['running', closed.id]);
  assert.deepEqual(f.calls.notify, [], 'nothing was replaced: nobody is told');
});

test('[SPEC-AG-3] a machine that does not resume sessions replaces the closed session of an epic', async () => {
  const f = fixture({ without: ['resume'] });
  const owner = f.project();
  const closed = f.session(owner, 'exited');
  const { entry } = epicItem(f, owner, closed);
  await f.tick();
  assert.equal(f.calls.create.length, 1);
  assert.ok(f.calls.notify.some((text) => text.includes('cette machine ne reprend pas les sessions')));
  assert.equal(f.only(entry.id).status, 'pending');
});

test('the new session of an epic is resumed like any session, or the run fails with the reason [SPEC-AG-11]', async () => {
  const f = fixture();
  const owner = f.project();
  const gone = f.session(owner, 'idle');
  const { entry } = epicItem(f, owner, gone);
  f.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(gone.id);
  await f.tick();
  const opened = f.only(entry.id).sessionId;
  // The new session ends before the epic reaches it.
  f.db.updateSession(opened, { status: 'exited', exitCode: 1 });
  await f.tick();
  assert.deepEqual(f.calls.resume, [opened], 'it is resumed like any session');
  f.db.updateSession(opened, { status: 'exited', exitCode: 1 });
  f.failures.resume = 'Plus de transcript';
  await f.tick();
  assert.equal(f.only(entry.id).status, 'failed');
  assert.match(
    f.only(entry.id).reason,
    /^La nouvelle session de l’epic ne peut pas être reprise : la reprise de la session est impossible : Plus de transcript/,
  );
  assert.equal(f.calls.create.length, 1, 'no third session');

  // A new session that is deleted before the epic reaches it: the run lets go of it, and another one opens.
  const vanished = fixture();
  const home = vanished.project();
  const first = vanished.session(home, 'idle');
  const lost = epicItem(vanished, home, first);
  vanished.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(first.id);
  await vanished.tick();
  const second = vanished.only(lost.entry.id).sessionId;
  vanished.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(second);
  await vanished.tick();
  const third = vanished.only(lost.entry.id).sessionId;
  assert.deepEqual([vanished.only(lost.entry.id).status, vanished.calls.create.length], ['pending', 2]);
  assert.ok(third !== null && third !== second);
  assert.deepEqual(vanished.calls.entrust, []);
});

test('the new session of an epic waits for a place, and no session opens over the quota or past the caps [SPEC-AG-11]', async () => {
  const full = fixture({ maxSessions: 1 });
  const owner = full.project();
  const worker = full.session(owner, 'running');
  const gone = full.session(owner, 'idle');
  const { entry } = epicItem(full, owner, gone);
  full.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(gone.id);
  await full.tick();
  assert.deepEqual(
    [full.only(entry.id).status, full.only(entry.id).reason],
    ['waiting-place', 'Plafond de sessions atteint (1/1)'],
  );
  assert.deepEqual([full.calls.create, full.calls.notify], [[], []]);
  full.db.updateSession(worker.id, { status: 'idle' });
  await full.tick();
  assert.equal(full.calls.create.length, 1);
  assert.equal(full.only(entry.id).status, 'pending');

  // Two epics lose their session in the same pass: the first takes the only place, the second waits for it.
  const pair = fixture({ maxSessions: 1 });
  const shop = pair.project();
  const firstGone = pair.session(shop, 'idle');
  const secondGone = pair.session(shop, 'idle');
  const firstEpic = epicItem(pair, shop, firstGone, 'Premier');
  const secondEpic = epicItem(pair, shop, secondGone, 'Second');
  pair.db.connection.prepare('DELETE FROM sessions WHERE id IN (?, ?)').run(firstGone.id, secondGone.id);
  await pair.tick();
  assert.equal(pair.calls.create.length, 1, 'the place the first one took counts for the second');
  assert.deepEqual(
    [pair.only(firstEpic.entry.id).status, pair.only(secondEpic.entry.id).status],
    ['pending', 'waiting-place'],
  );

  const tired = fixture({ quota: 90 });
  const home = tired.project();
  const lost = tired.session(home, 'idle');
  const over = epicItem(tired, home, lost);
  tired.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(lost.id);
  tired.loads.set('claude', 100);
  await tired.tick();
  assert.deepEqual(
    [tired.only(over.entry.id).status, tired.only(over.entry.id).reason],
    ['missed', 'Quota : claude second à 100 %, plafond 90 %'],
  );
  assert.deepEqual(tired.calls.create, []);

  const broken = fixture();
  const base = broken.project();
  const missing = broken.session(base, 'idle');
  const failing = epicItem(broken, base, missing);
  broken.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(missing.id);
  broken.failures.create = 'Plus de place sur le disque';
  await broken.tick();
  assert.deepEqual(
    [broken.only(failing.entry.id).status, broken.only(failing.entry.id).reason],
    ['failed', 'Plus de place sur le disque'],
  );
  assert.deepEqual(broken.calls.logged, [], 'an expected failure is the reason of the run, not an interruption');

  // The project of the epic is gone (its row, with the foreign keys off): nothing can receive the epic.
  const orphan = fixture();
  const place = orphan.project();
  const vanishedSession = orphan.session(place, 'idle');
  const homeless = epicItem(orphan, place, vanishedSession);
  orphan.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(vanishedSession.id);
  orphan.db.connection.exec('PRAGMA foreign_keys = OFF');
  orphan.db.connection.prepare('DELETE FROM epics WHERE id = ?').run(homeless.epic.id);
  await orphan.tick();
  assert.deepEqual(
    [orphan.only(homeless.entry.id).status, orphan.only(homeless.entry.id).reason],
    [
      'failed',
      'Aucune session ne peut recevoir l’epic (la session imposée a été supprimée) et son projet est introuvable',
    ],
  );
  assert.deepEqual(orphan.calls.create, []);

  // The new session has the agent of the settings of the project.
  const other = fixture();
  const lab = other.project();
  other.db.connection
    .prepare('UPDATE projects SET session_defaults = ? WHERE id = ?')
    .run(JSON.stringify({ ...lab.sessionDefaults, agent: 'codex' }), lab.id);
  const away = other.session(lab, 'idle');
  epicItem(other, lab, away);
  other.db.connection.prepare('DELETE FROM sessions WHERE id = ?').run(away.id);
  await other.tick();
  assert.equal(other.calls.create[0].overrides.agent, 'codex');
  assert.equal(other.calls.create[0].options.claudeAccount, undefined, 'a claude account is for claude only');
});

test('an epic run is the first one that began since the item went, not a later one', async () => {
  const f = fixture();
  const owner = f.project();
  const imposed = f.session(owner, 'idle');
  const epic = f.db.createEpic(owner.id, 'Un epic', '', null);
  const entry = f.item(
    {
      kind: 'epic',
      epicId: epic.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 30) },
      execution: { type: 'imposed-session', sessionId: imposed.id },
    },
    local(10, 8),
  );
  await f.tick();
  f.epicRuns[0].status = 'succeeded';
  f.epicRuns.push({ startedAt: f.clock.at + 5 * MINUTE, status: 'running', error: null });
  await f.tick();
  assert.equal(f.only(entry.id).status, 'succeeded');
});

test('[SPEC-PL-5] a run of a task in another project takes no place of this project', async () => {
  const f = fixture();
  const here = f.project('Ici', 1);
  const there = f.project('Là', 1);
  const task = f.db.createTask(there.id, 'Ailleurs', null);
  f.taskRuns.update(f.taskRuns.start(task.id, false).id, { status: 'active' });
  const template = f.item({ projectId: here.id });
  await f.tick();
  assert.equal(f.only(template.id).status, 'running');
});

test('[SPEC-PL-8] an epic given to a session takes a place for the rest of the pass', async () => {
  const f = fixture({ maxSessions: 1 });
  const first = f.project('Premier');
  const second = f.project('Second');
  const imposed = f.session(first, 'idle');
  const epic = f.db.createEpic(first.id, 'Un epic', '', null);
  const entrusted = f.item(
    {
      kind: 'epic',
      epicId: epic.id,
      title: '',
      instructions: '',
      maxMinutes: null,
      recurrence: { kind: 'once', at: local(10, 8, 0) },
      execution: { type: 'imposed-session', sessionId: imposed.id },
    },
    local(10, 7),
  );
  const fresh = f.item({ projectId: second.id, title: 'Neuve' });
  await f.tick();
  assert.equal(f.only(entrusted.id).status, 'running');
  assert.deepEqual(
    [f.only(fresh.id).status, f.only(fresh.id).reason],
    ['waiting-place', 'Plafond de sessions atteint (1/1)'],
  );
});

test('a session that works is not at the end of its turn, whatever its last update says', async () => {
  const f = fixture();
  const owner = f.project();
  const template = f.item({ projectId: owner.id });
  await f.tick();
  const run = f.only(template.id);
  f.db.connection.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(run.startedAt + 5000, run.sessionId);
  await f.tick();
  assert.equal(f.only(template.id).status, 'running');
});

test('a run that is not run says nothing when the item asked for no notice', async () => {
  const f = fixture({ quota: 90 });
  const owner = f.project();
  f.loads.set('claude', 95);
  const template = f.item({ projectId: owner.id, guards: { notifyOnFailure: false } });
  await f.tick();
  assert.equal(f.only(template.id).status, 'missed');
  assert.deepEqual(f.calls.notify, []);
});

test('[SPEC-PL-11] a run moved to an hour that comes during the suspension is not run, and a confirmed one keeps waiting', async () => {
  const f = fixture({ suspended: true });
  const owner = f.project();
  const template = f.item({ projectId: owner.id }, local(9, 12));
  const moved = f.store.insertRun({
    itemId: template.id,
    dueAt: f.clock.at - 5 * MINUTE,
    originalDueAt: local(10, 8, 30),
    status: 'pending',
  });
  const confirmed = f.store.insertRun({
    itemId: template.id,
    dueAt: f.clock.at - 5 * MINUTE,
    originalDueAt: local(9, 8, 30),
    status: 'pending',
    reason: 'Confirmée',
  });
  await f.tick();
  assert.deepEqual(
    [f.store.getRun(moved.id).status, f.store.getRun(moved.id).reason],
    ['missed', 'Planificateur suspendu'],
  );
  assert.deepEqual(
    [f.store.getRun(confirmed.id).status, f.store.getRun(confirmed.id).reason],
    ['pending', 'Confirmée'],
  );
  assert.deepEqual(f.calls.notify, [], 'the owner asked for the suspension: nothing to tell');
  f.setSettings({ suspended: false });
  await f.tick();
  assert.equal(f.store.getRun(confirmed.id).status, 'running', 'once resumed, what was confirmed goes');
});
