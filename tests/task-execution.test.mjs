import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-PL-7] [SPEC-PL-14] How a run ends: the sub-task a session closes or fails, the session closed at the end of its
// turn, the commit and the merge that end the task, what the owner decides afterwards. Sessions and Git are simulated.
const root = mkdtempSync(join(tmpdir(), 'cerebro-execution-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
const { CerebroDatabase } = await import('../server/db.ts');
const { Scheduler } = await import('../server/scheduler.ts');
const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
const { ExecutionError, MAX_STEP_TEXT, CLOSED_SESSION_DAYS } = await import('../server/task-execution.ts');
const { pendingQuestions } = await import('../server/task-questions.ts');
const { ConflictSessionError } = await import('../server/conflict-sessions.ts');
const { parseAutomationSettings } = await import('../shared/types.ts');
const { DEFAULT_PLANNING_SETTINGS } = await import('../shared/scheduler.ts');
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function fixture() {
  const directory = join(root, `case-${counter++}`);
  mkdirSync(directory, { recursive: true });
  const db = new CerebroDatabase(join(directory, 'db.sqlite'));
  const settings = new SchedulerSettingsStore(join(directory, 'settings'));
  settings.update({ maxSessions: 4, quotaPercent: 90 });
  const launched = [];
  const killed = [];
  const deleted = [];
  const alerts = [];
  const typed = [];
  const notices = [];
  const changes = [];
  const behave = { typeOk: true, onType: null };
  const calls = [];
  const copyCalls = [];
  const resolvers = [];
  const outcome = {
    standing: { blocks: [], fingerprint: 'f1' },
    reading: { answer: { status: 'unchanged' }, head: 'h1', fingerprint: 'f1' },
    updating: async () => ({ status: 'updated' }),
    resolving: async () => {},
    update: { ok: true, resolver: null },
    commit: { ok: true, detail: 'abc' },
    integrate: { ok: true, detail: 'master', merged: true },
  };
  const clock = { at: new Date(2026, 11, 21, 12, 0).getTime() };
  const workspaces = {
    standing: async (taskId) => {
      calls.push(`standing ${taskId}`);
      return outcome.standing;
    },
    finishUpdate: async () => outcome.update,
    describe: () => null,
    launchOptions: (taskId) => ({ isolateForTask: taskId }),
    readUpdate: async () => {
      copyCalls.push('read');
      return { resolver: null, ...outcome.reading };
    },
    update: async () => {
      copyCalls.push('update');
      return outcome.updating();
    },
    commit: async (taskId) => {
      calls.push(`commit ${taskId}`);
      return outcome.commit;
    },
    integrate: async (taskId) => {
      calls.push(`integrate ${taskId}`);
      return outcome.integrate;
    },
    release: async (projectId) => {
      calls.push(`release ${projectId}`);
    },
  };
  /** A session « Conflits · … », idle once it has resolved them. */
  const resolver = (projectId) => {
    const session = db.createSession(
      {
        id: randomUUID(),
        projectId,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Conflits · Faire le travail',
        status: 'idle',
        agentSessionId: null,
      },
      'token',
    );
    resolvers.push(session.id);
    return session;
  };
  const scheduler = new Scheduler(db, settings, workspaces, {
    createSession: async (project, overrides, options) => {
      launched.push({ project, overrides, options });
      return db.createSession(
        {
          id: randomUUID(),
          projectId: project.id,
          agent: 'claude',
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
    kill: (id) => {
      killed.push(id);
      db.updateSession(id, { status: 'exited', exitCode: 0 });
      return true;
    },
    deleteSession: async (id) => {
      deleted.push(id);
    },
    alert: (id, reason) => alerts.push({ id, reason }),
    type: async (id, text) => {
      typed.push({ id, text });
      behave.onType?.(id);
      if (!behave.typeOk) return false;
      db.updateSession(id, { status: 'running' });
      return true;
    },
    resolveConflicts: async (taskId) => {
      copyCalls.push('resolve');
      await outcome.resolving();
      const { id } = resolver(db.getTask(taskId).projectId);
      return id;
    },
    notify: (text) => notices.push(text),
    now: () => clock.at,
    pickAccount: async () => ({ account: 'second', load: 0 }),
    retryWaitMs: 1,
    onChange: (taskId) => changes.push(taskId),
  });
  const project = (name = 'Alpha', planning = {}) => {
    const created = db.createProject(name, join(directory, name));
    db.setProjectAutomationSettings(created.id, parseAutomationSettings({ launch: 'validated', threshold: 0.9 }));
    db.setProjectPlanningSettings(created.id, { ...DEFAULT_PLANNING_SETTINGS, ...planning });
    return db.getProject(created.id);
  };
  const sql = db.connection;
  const task = (owner, count = 1, fields = {}) => {
    const created = db.createTask(owner.id, 'Faire le travail', null);
    sql
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at) VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
      )
      .run(randomUUID(), created.id);
    const ids = Array.from({ length: count }, (_, index) => {
      const id = randomUUID();
      sql
        .prepare(
          `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'Le détail', 'Le critère', 0.95, 'todo', 1, 1)`,
        )
        .run(id, created.id, index + 1, `Étape ${index + 1}`);
      return id;
    });
    db.updateTask(created.id, { validatedAt: 1, ...fields });
    return { id: created.id, subtasks: ids };
  };
  const subtask = (id) => sql.prepare('SELECT * FROM task_subtasks WHERE id = ?').get(id);
  /** The session that works on the first launched sub-task. */
  const sessionOf = (index = launched.length - 1) =>
    db.listSessions().find((s) => s.prompt === launched[index].overrides.prompt);
  const finish = (session, status = 'idle') => db.updateSession(session.id, { status });
  return {
    db,
    scheduler,
    execution: scheduler.execution,
    runs: scheduler.runs,
    launched,
    killed,
    deleted,
    alerts,
    typed,
    notices,
    changes,
    behave,
    settings,
    analyses: scheduler.analyses,
    calls,
    copyCalls,
    resolvers,
    resolver,
    outcome,
    clock,
    project,
    task,
    subtask,
    sessionOf,
    finish,
    sql,
  };
}

/** Starts the run of a task and returns its session. */
async function start(f, owner, count = 1, fields = {}) {
  const task = f.task(owner, count, fields);
  await f.scheduler.tick();
  const run = f.runs.open(task.id);
  assert.ok(run, 'the run is open');
  return { task, run, session: f.sessionOf() };
}

const reject = (run, status, pattern) =>
  assert.throws(
    run,
    (cause) => cause instanceof ExecutionError && cause.status === status && pattern.test(cause.message),
  );

const rejects = (promise, status, pattern) =>
  assert.rejects(
    promise,
    (cause) => cause instanceof ExecutionError && cause.status === status && pattern.test(cause.message),
  );

test('--step-done saves the summary, ends the sub-task and leaves the task to the next sub-task', async () => {
  const f = fixture();
  const { task, session } = await start(f, f.project(), 2);
  const result = f.execution.stepDone(session.id, '  Ajouté la fonction.  ');
  assert.deepEqual(result, { remaining: 1 });
  const first = f.subtask(task.subtasks[0]);
  assert.equal(first.status, 'done');
  assert.equal(first.summary, 'Ajouté la fonction.');
  assert.equal(f.db.getTask(task.id).sessionId, session.id, 'the task keeps its session until it is closed');
  assert.match(
    f.sql.prepare('SELECT text FROM task_events WHERE task_id = ?').all(task.id).at(-1).text,
    /Sous-tâche 1 terminée/,
  );
  // The session is not closed while its turn goes on, and the next sub-task waits for the end of the turn.
  await f.scheduler.tick();
  assert.deepEqual(f.killed, []);
  assert.equal(f.launched.length, 1);
});

test('the session of a sub-task is closed at the end of its turn, then the next sub-task starts with the summary', async () => {
  const f = fixture();
  const { task, session } = await start(f, f.project(), 2);
  f.execution.stepDone(session.id, 'Premier résumé distinctif');
  f.finish(session, 'idle');
  await f.scheduler.tick();
  assert.deepEqual(f.killed, [session.id]);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2, 'the second sub-task starts');
  assert.match(f.launched[1].overrides.prompt, /Étape 2/);
  assert.match(f.launched[1].overrides.prompt, /Premier résumé distinctif/);
  assert.equal(f.subtask(task.subtasks[1]).status, 'in_progress');
});

test('--step-done is refused outside a sub-task session, without text, too long, or when the sub-task is no longer in progress', async () => {
  const f = fixture();
  const owner = f.project();
  const { session } = await start(f, owner, 1);
  const manual = f.db.createSession(
    {
      id: randomUUID(),
      projectId: owner.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'À la main',
      status: 'running',
      agentSessionId: null,
    },
    'token',
  );
  reject(() => f.execution.stepDone(manual.id, 'fini'), 409, /ne traite aucune sous-tâche/);
  reject(() => f.execution.stepDone('inconnue', 'fini'), 404, /Session introuvable/);
  reject(() => f.execution.stepDone(session.id, '   '), 400, /résumé est requis/);
  reject(() => f.execution.stepDone(session.id, 'x'.repeat(MAX_STEP_TEXT + 1)), 400, /dépasse/);
  f.execution.stepDone(session.id, 'fini');
  reject(() => f.execution.stepDone(session.id, 'encore'), 409, /plus en cours/);
  reject(() => f.execution.stepFail(session.id, 'raison'), 409, /plus en cours/);
});

test('a task whose last sub-task is done is committed and merged at once, and frees what waited for it', async () => {
  const f = fixture();
  const owner = f.project();
  const { task, run, session } = await start(f, owner, 1);
  const waiting = f.task(owner, 1);
  f.db.updateTask(waiting.id, { dependsOn: [task.id] });
  f.execution.stepDone(session.id, 'fini');
  f.finish(session, 'idle');
  await f.scheduler.tick();
  await f.execution.stop();
  assert.deepEqual(f.calls, [`commit ${task.id}`, `integrate ${task.id}`, `release ${owner.id}`]);
  const after = f.runs.get(run.id);
  assert.equal(after.status, 'done');
  assert.notEqual(after.finishedAt, null);
  assert.equal(f.db.getTask(task.id).status, 'done');
  assert.match(
    f.sql.prepare("SELECT text FROM task_events WHERE kind = 'validated' AND task_id = ?").get(task.id).text,
    /réintégrée dans master/,
  );
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2, 'the dependant task starts');
  assert.equal(f.runs.open(waiting.id)?.status, 'active');
});

test('a task with nothing to merge ends without saying a copy was merged', async () => {
  const f = fixture();
  const { task, session } = await start(f, f.project(), 1);
  f.outcome.integrate = { ok: true, detail: null, merged: false };
  f.execution.stepDone(session.id, 'fini');
  f.finish(session, 'idle');
  await f.scheduler.tick();
  await f.execution.stop();
  assert.equal(f.db.getTask(task.id).status, 'done');
  assert.match(
    f.sql.prepare("SELECT text FROM task_events WHERE kind = 'validated' AND task_id = ?").get(task.id).text,
    /rien à réintégrer/,
  );
});

test('a review keeps the last session open, waits for « Valider », then merges and closes it', async () => {
  const f = fixture();
  const { task, run, session } = await start(f, f.project(), 1, { runSettings: { review: true } });
  f.execution.stepDone(session.id, 'fini');
  f.finish(session, 'idle');
  await f.scheduler.tick();
  await f.execution.stop();
  const waiting = f.runs.get(run.id);
  assert.equal(waiting.status, 'to-validate');
  assert.equal(waiting.reason, null);
  assert.equal(waiting.keptSessionId, session.id);
  assert.deepEqual(f.calls, [`commit ${task.id}`], 'committed, not merged');
  assert.deepEqual(f.killed, [], 'the session stays for retouches');
  assert.equal(f.db.getTask(task.id).status, 'started');
  const validated = await f.execution.validate(run.id);
  assert.deepEqual(validated, { done: true, reason: null });
  assert.deepEqual(f.calls.slice(1), [
    `commit ${task.id}`,
    `integrate ${task.id}`,
    `release ${f.db.getTask(task.id).projectId}`,
  ]);
  assert.deepEqual(f.killed, [session.id]);
  assert.equal(f.db.getTask(task.id).status, 'done');
  await assert.rejects(
    f.execution.validate(run.id),
    (cause) => cause.status === 409 && /n’attend pas de validation/.test(cause.message),
  );
});

test('a refused commit or a blocked merge leaves the run to validate with the reason, and « Valider » tries again', async () => {
  const f = fixture();
  const { task, run, session } = await start(f, f.project(), 1);
  f.outcome.commit = { ok: false, reason: 'Fichier exclu : .env' };
  f.execution.stepDone(session.id, 'fini');
  f.finish(session, 'idle');
  await f.scheduler.tick();
  await f.execution.stop();
  assert.deepEqual(f.runs.get(run.id), {
    ...f.runs.get(run.id),
    status: 'to-validate',
    reason: 'Fichier exclu : .env',
  });
  assert.deepEqual(f.calls, [`commit ${task.id}`], 'no merge after a refused commit');
  f.outcome.commit = { ok: true, detail: null };
  f.outcome.integrate = { ok: false, reason: 'Conflit avec la branche du projet' };
  assert.deepEqual(await f.execution.validate(run.id), { done: false, reason: 'Conflit avec la branche du projet' });
  assert.equal(f.runs.get(run.id).status, 'to-validate');
  assert.equal(f.db.getTask(task.id).status, 'started');
  f.outcome.integrate = { ok: true, detail: 'master', merged: true };
  assert.deepEqual(await f.execution.validate(run.id), { done: true, reason: null });
});

test('two passes while a task is being merged merge it once', async () => {
  const f = fixture();
  const { task, session } = await start(f, f.project(), 1);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const integrate = f.scheduler.execution.deps.workspaces.integrate;
  f.scheduler.execution.deps.workspaces.integrate = async (id) => {
    await gate;
    return integrate(id);
  };
  f.execution.stepDone(session.id, 'fini');
  f.finish(session, 'idle');
  await f.scheduler.tick();
  await f.execution.supervise();
  await f.execution.supervise();
  release();
  await f.execution.stop();
  assert.equal(f.calls.filter((call) => call.startsWith('integrate')).length, 1);
  assert.equal(f.db.getTask(task.id).status, 'done');
});

test('--step-fail fails the run with its reason; nothing starts again by itself', async () => {
  const f = fixture();
  const { task, run, session } = await start(f, f.project(), 2);
  f.execution.stepFail(session.id, 'Le test ne passe pas');
  const failed = f.runs.get(run.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.reason, /Sous-tâche 1 : Le test ne passe pas/);
  assert.deepEqual(f.alerts, [], 'the end of its turn alerts by itself');
  f.finish(session, 'idle');
  for (let pass = 0; pass < 3; pass++) await f.scheduler.tick();
  assert.equal(f.launched.length, 1);
  assert.equal(f.runs.get(run.id).status, 'failed');
  assert.equal(f.subtask(task.subtasks[0]).status, 'in_progress');
});

test('a session that ends without --step-done fails the run, with its exit code, and raises the alert unless the project opted out', async () => {
  for (const [notify, expected] of [
    [true, 1],
    [false, 0],
  ]) {
    const f = fixture();
    const { run, session } = await start(f, f.project('Alpha', { notifyOnFailure: notify }), 1);
    f.db.updateSession(session.id, { status: 'exited', exitCode: 3 });
    await f.scheduler.tick();
    const failed = f.runs.get(run.id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.reason, /session sortie avec le code 3/);
    assert.equal(f.alerts.length, expected);
    if (notify) assert.match(f.alerts[0].reason, /^Sous-tâche en échec : Sous-tâche 1/);
  }
  const f = fixture();
  const { run, session } = await start(f, f.project(), 1);
  f.db.updateSession(session.id, { status: 'exited', exitCode: 0 });
  await f.scheduler.tick();
  assert.match(f.runs.get(run.id).reason, /terminée sans --step-done/);
});

test('a turn that ends without --step-done leaves the sub-task in progress and the run active', async () => {
  const f = fixture();
  const { task, run, session } = await start(f, f.project(), 1);
  f.finish(session, 'idle');
  await f.scheduler.tick();
  await f.scheduler.tick();
  assert.equal(f.runs.get(run.id).status, 'active');
  assert.equal(f.subtask(task.subtasks[0]).status, 'in_progress');
  assert.deepEqual(f.killed, []);
  f.execution.markDone(task.subtasks[0]);
  assert.equal(f.subtask(task.subtasks[0]).status, 'done');
  reject(() => f.execution.markDone(task.subtasks[0]), 409, /n’est pas en cours/);
  reject(() => f.execution.markDone('inconnue'), 404, /Sous-tâche introuvable/);
  await f.scheduler.tick();
  await f.execution.stop();
  assert.equal(f.runs.get(run.id).status, 'done', 'the task ends as after --step-done');
});

test('« Relancer » starts a new session for the same sub-task in the same run', async () => {
  const f = fixture();
  const { task, run, session } = await start(f, f.project(), 1);
  f.execution.stepFail(session.id, 'Bloqué');
  const result = await f.execution.retry(run.id);
  assert.equal(result.started, true);
  assert.equal(result.reason, null);
  assert.equal(result.runId, run.id, 'the same run');
  assert.deepEqual(f.killed, [session.id], 'the old session is closed');
  assert.equal(f.launched.length, 2);
  assert.match(f.launched[1].overrides.prompt, /Étape 1/);
  const again = f.runs.get(run.id);
  assert.equal(again.status, 'active');
  assert.equal(again.reason, null);
  assert.equal(f.subtask(task.subtasks[0]).status, 'in_progress');
  assert.notEqual(f.subtask(task.subtasks[0]).session_id, session.id);
  assert.equal(f.runs.list(task.id).length, 1, 'still one run');
  await assert.rejects(f.execution.retry('inconnue'), (cause) => cause.status === 404);
});

test('« Annuler » cancels the sub-tasks that remain, closes the sessions and gives the task to its owner', async () => {
  const f = fixture();
  const { task, run, session } = await start(f, f.project(), 3);
  f.execution.stepDone(session.id, 'fini');
  f.finish(session, 'idle');
  await f.scheduler.tick();
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2);
  f.execution.cancel(run.id);
  assert.deepEqual(
    task.subtasks.map((id) => f.subtask(id).status),
    ['done', 'cancelled', 'cancelled'],
  );
  assert.equal(f.killed.length, 2, 'the live session is closed too');
  assert.equal(f.runs.get(run.id).status, 'cancelled');
  const after = f.db.getTask(task.id);
  assert.equal(after.automation, 'manual');
  assert.equal(after.sessionId, null);
  assert.deepEqual(f.calls, [], 'the copy is kept: nothing merged or released');
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2, 'nothing starts again');
  reject(() => f.execution.cancel(run.id), 409, /terminée/);
});

test('a launch that was under way at a restart fails with its reason and is not repeated', async () => {
  const f = fixture();
  const owner = f.project();
  const task = f.task(owner, 1);
  const run = f.runs.start(task.id, false);
  assert.equal(run.status, 'launching');
  f.execution.recover();
  const failed = f.runs.get(run.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.reason, 'Lancement interrompu par un redémarrage');
  await f.scheduler.tick();
  assert.equal(f.launched.length, 0);
});

test('an active run whose session survived a restart goes on; one whose session is gone fails', async () => {
  const f = fixture();
  const owner = f.project();
  const alive = await start(f, owner, 1);
  const gone = await start(f, owner, 1);
  f.db.deleteSession(gone.session.id);
  f.execution.recover();
  await f.scheduler.tick();
  assert.equal(f.runs.get(alive.run.id).status, 'active');
  assert.equal(f.runs.get(gone.run.id).status, 'failed');
  assert.match(f.runs.get(gone.run.id).reason, /la session a disparu/);
});

test('the closed sessions of a task that ended long ago are deleted, the others are kept', async () => {
  const f = fixture();
  const owner = f.project();
  const old = await start(f, owner, 1);
  f.execution.stepDone(old.session.id, 'fini');
  f.finish(old.session, 'idle');
  await f.scheduler.tick();
  await f.execution.stop();
  assert.equal(f.runs.get(old.run.id).status, 'done');
  f.clock.at += (CLOSED_SESSION_DAYS - 1) * 86_400_000;
  await f.scheduler.tick();
  assert.deepEqual(f.deleted, [], 'kept before 30 days');
  f.clock.at += 2 * 86_400_000;
  f.sql.prepare('UPDATE task_runs SET finished_at = ? WHERE id = ?').run(f.clock.at - 31 * 86_400_000, old.run.id);
  await f.scheduler.tick();
  assert.deepEqual(f.deleted, [old.session.id]);
});

/** The agent asks with `cerebro-notify --ask` and its turn ends: the session waits. */
function ask(f, session, text = 'Quel format ?') {
  const question = f.execution.askQuestion(session.id, text);
  f.db.updateSession(session.id, { status: 'waiting', attention: true });
  return question;
}

test('[SPEC-PL-9] a question of a sub-task session is kept, stops its task only and frees its place', async () => {
  const f = fixture();
  const owner = f.project();
  const first = await start(f, owner, 1);
  const other = await start(f, owner, 1);
  const question = ask(f, first.session, 'Quel format ?');
  assert.equal(question.kind, 'session');
  assert.equal(question.status, 'open');
  assert.equal(question.sessionId, first.session.id);
  assert.equal(question.taskId, first.task.id);
  assert.match(
    f.sql.prepare('SELECT text FROM task_events WHERE task_id = ?').all(first.task.id).at(-1).text,
    /Question de la sous-tâche 1 : Quel format/,
  );
  assert.equal(f.runs.get(first.run.id).status, 'active', 'the run goes on');
  assert.equal(f.subtask(first.task.subtasks[0]).status, 'in_progress');
  assert.equal((await f.scheduler.plan()).sessionsAtWork, 1, 'only the other session works');
  assert.equal(f.runs.get(other.run.id).status, 'active', 'the other task is not touched');
  await f.scheduler.tick();
  assert.equal(f.runs.get(first.run.id).status, 'active', 'a waiting session does not fail its run');
  assert.equal(f.typed.length, 0, 'nothing is typed before the owner answers');
  // A second question of the same session replaces the first.
  const next = f.execution.askQuestion(first.session.id, 'Et le nom ?');
  assert.equal(f.analyses.getQuestion(question.id).status, 'dropped');
  assert.equal(f.analyses.getQuestion(next.id).status, 'open');
});

test('[SPEC-PL-9] only a session at work on a sub-task of an active run can ask', async () => {
  const f = fixture();
  const owner = f.project();
  const { session, run } = await start(f, owner, 1);
  const plain = f.db.createSession(
    {
      id: randomUUID(),
      projectId: owner.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'À la main',
      status: 'running',
      agentSessionId: null,
    },
    'token',
  );
  assert.equal(f.execution.askQuestion(plain.id, 'Question ?'), null);
  assert.equal(f.execution.askQuestion('inconnue', 'Question ?'), null);
  f.execution.stepFail(session.id, 'Bloqué');
  assert.equal(f.runs.get(run.id).status, 'failed');
  assert.equal(f.execution.askQuestion(session.id, 'Question ?'), null, 'a failed run keeps no new question');
  assert.deepEqual(f.sql.prepare("SELECT id FROM task_questions WHERE kind = 'session'").all(), []);
});

test('[SPEC-PL-18] a Slack copy of a question that is not sent is noted in the history of its task', async () => {
  const f = fixture();
  const owner = f.project();
  const { task, session } = await start(f, owner, 1);
  ask(f, session, 'Quel format ?');
  f.changes.length = 0;
  f.execution.noteSlackFailure(task.id, new Error('channel_not_found'));
  assert.equal(
    f.sql.prepare('SELECT text FROM task_events WHERE task_id = ?').all(task.id).at(-1).text,
    'Le message Slack n’a pas pu être envoyé : channel_not_found',
  );
  assert.deepEqual(f.changes, [task.id], 'the interface reads the task again');
  // A task deleted since: nothing to note, nothing thrown.
  f.db.deleteTask(task.id);
  f.changes.length = 0;
  assert.doesNotThrow(() => f.execution.noteSlackFailure(task.id, new Error('canal archivé')));
  assert.deepEqual(f.changes, []);
});

test('[SPEC-PL-9] the answer is typed into the session at the first free place, once, and the session works again', async () => {
  const f = fixture();
  const { task, session } = await start(f, f.project(), 1);
  const question = ask(f, session);
  f.analyses.markAnswered(question.id, 'CSV\nsans en-tête', null);
  assert.equal(f.analyses.getQuestion(question.id).deliveredAt, null, 'answered, not typed yet');
  await f.scheduler.tick();
  assert.equal(f.typed.length, 1);
  assert.equal(f.typed[0].id, session.id);
  assert.match(f.typed[0].text, /^\[Réponse de l’utilisateur à ta question\] CSV sans en-tête$/);
  const typed = f.analyses.getQuestion(question.id);
  assert.notEqual(typed.deliveredAt, null);
  assert.equal(typed.answer, 'CSV\nsans en-tête', 'the answer is kept');
  assert.equal(f.db.getSession(session.id).status, 'running');
  assert.match(
    f.sql.prepare('SELECT text FROM task_events WHERE task_id = ?').all(task.id).at(-1).text,
    /Réponse tapée dans la session/,
  );
  await f.scheduler.tick();
  assert.equal(f.typed.length, 1, 'typed once');
});

test('[SPEC-PL-9] answers come before launches and wait for a free place or the end of a suspension', async () => {
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 3 });
  const { session } = await start(f, owner, 1);
  const question = ask(f, session);
  f.analyses.markAnswered(question.id, 'Oui', null);
  const waiting = f.task(owner, 1);
  // One place for the machine, taken by a session working by hand: neither the answer nor the launch goes.
  f.settings.update({ maxSessions: 1 });
  const busy = f.db.createSession(
    {
      id: randomUUID(),
      projectId: owner.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'À la main',
      status: 'running',
      agentSessionId: null,
    },
    'token',
  );
  await f.scheduler.tick();
  assert.equal(f.typed.length, 0, 'no place');
  assert.equal(f.launched.length, 1, 'no launch either');
  f.db.updateSession(busy.id, { status: 'idle' });
  f.settings.update({ suspended: true });
  await f.scheduler.tick();
  assert.equal(f.typed.length, 0, 'suspended');
  f.settings.update({ suspended: false });
  await f.scheduler.tick();
  assert.equal(f.typed.length, 1, 'the answer takes the only place');
  assert.equal(f.runs.open(waiting.id), null, 'the launch that was waiting finds no place left');
});

test('[SPEC-PL-9] a prompt typed by hand answers the question without a text and cancels the answer waiting to be typed', async () => {
  const f = fixture();
  const owner = f.project();
  const open = await start(f, owner, 1);
  const handQuestion = ask(f, open.session);
  f.execution.answeredByHand(open.session.id);
  const byHand = f.analyses.getQuestion(handQuestion.id);
  assert.equal(byHand.status, 'answered');
  assert.equal(byHand.answer, null, 'no text: a hand-typed answer is never kept');
  assert.notEqual(byHand.deliveredAt, null);

  const late = await start(f, owner, 1);
  const lateQuestion = ask(f, late.session);
  f.analyses.markAnswered(lateQuestion.id, 'Oui', null);
  f.execution.answeredByHand(late.session.id);
  await f.scheduler.tick();
  assert.equal(f.typed.length, 0, 'the answer typed by the owner meanwhile is not typed again');
  assert.equal(f.analyses.getQuestion(lateQuestion.id).answer, 'Oui');
  f.execution.answeredByHand('inconnue');
});

test('[SPEC-PL-9] the prompt Cerebro types is not taken for a hand-typed one', async () => {
  const f = fixture();
  const { session } = await start(f, f.project(), 1);
  const question = ask(f, session);
  f.analyses.markAnswered(question.id, 'Oui', null);
  f.behave.onType = (id) => f.execution.answeredByHand(id);
  await f.scheduler.tick();
  assert.equal(f.typed.length, 1);
  assert.equal(f.analyses.getQuestion(question.id).answer, 'Oui');
});

test('[SPEC-PL-9] an answer that cannot be typed fails the run and is kept with its question', async () => {
  const f = fixture();
  const { run, session } = await start(f, f.project(), 1);
  const question = ask(f, session);
  f.analyses.markAnswered(question.id, 'Oui', null);
  f.behave.typeOk = false;
  await f.scheduler.tick();
  const failed = f.runs.get(run.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.reason, /n’a pas pu être tapée/);
  const kept = f.analyses.getQuestion(question.id);
  assert.equal(kept.answer, 'Oui');
  assert.equal(kept.deliveredAt, null);
  f.behave.typeOk = true;
  await f.scheduler.tick();
  assert.equal(f.typed.length, 2, 'it is typed again once the run is retried or the session takes it');
});

/** A finished task whose integration was refused, the clock past the next look. */
async function held(f, fields = {}, reason = 'Le dossier cible doit être propre') {
  const started = await start(f, f.project(), 1, fields);
  f.outcome.integrate = { ok: false, reason };
  f.execution.stepDone(started.session.id, 'fini');
  f.finish(started.session, 'idle');
  await f.scheduler.tick();
  await Promise.all([...f.execution.finishing.values()]);
  assert.equal(f.runs.get(started.run.id).status, 'to-validate');
  f.calls.length = 0;
  return started;
}
/** One pass of the scheduler `ms` later, waited for to its end. */
async function look(f, ms = 5000) {
  f.clock.at += ms;
  await f.execution.supervise();
  await Promise.all([...f.execution.watched.values()].map((entry) => entry.looking));
}
const dirty = { blocks: [{ kind: 'target-dirty', text: '54 fichiers' }], fingerprint: 'f1' };

test('[SPEC-PL-7] a held integration goes by itself once nothing holds it, and is looked at every five seconds', async () => {
  const f = fixture();
  const { task, run } = await held(f);
  f.outcome.standing = dirty;
  await look(f);
  assert.deepEqual(f.calls, [`standing ${task.id}`], 'nothing is attempted while the folder is not clean');
  await look(f, 1000);
  assert.equal(f.calls.length, 1, 'not looked at again so soon');
  f.outcome.standing = { blocks: [], fingerprint: 'f2' };
  f.outcome.integrate = { ok: true, detail: 'master', merged: true };
  await look(f);
  assert.equal(f.runs.get(run.id).status, 'done');
  assert.equal(f.db.getTask(task.id).status, 'done');
  assert.deepEqual(f.notices, []);
});

test('[SPEC-PL-7] an attempt refused although nothing held it is not repeated on the same state', async () => {
  const f = fixture();
  const { run } = await held(f);
  f.outcome.integrate = { ok: false, reason: 'pre-merge hook refused' };
  await look(f);
  const attempts = () => f.calls.filter((call) => call.startsWith('integrate')).length;
  assert.equal(attempts(), 1);
  await look(f);
  await look(f);
  assert.equal(attempts(), 1, 'the same refusal is not asked for in a loop');
  assert.equal(f.runs.get(run.id).reason, 'pre-merge hook refused');
  f.outcome.standing = { blocks: [], fingerprint: 'f2' };
  await look(f);
  assert.equal(attempts(), 2, 'something changed: it is worth another attempt');
});

test('[SPEC-PL-7] conflicts stop the integration and tell the owner once', async () => {
  const f = fixture();
  const { run } = await held(f);
  f.outcome.standing = { blocks: [{ kind: 'conflicts', text: 'x', files: ['a'] }], fingerprint: 'f1' };
  await look(f);
  await look(f);
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0], /conflits.*« Faire le travail » \(Alpha\).*Résoudre les conflits/);
  assert.match(f.runs.get(run.id).reason, /conflits sont prévus/);
  assert.equal(
    f.calls.some((call) => call.startsWith('integrate')),
    false,
  );
});

test('[SPEC-PL-7] a task to read waits for « Valider »; validated while held, it goes by itself afterwards', async () => {
  const f = fixture();
  const { run } = await held(f, { runSettings: { review: true } });
  await look(f);
  assert.deepEqual(f.calls, [], 'never integrated without its owner');
  assert.deepEqual(await f.execution.validate(run.id), { done: false, reason: 'Le dossier cible doit être propre' });
  assert.equal(f.runs.get(run.id).review, false, 'the review is given once');
  f.outcome.integrate = { ok: true, detail: 'master', merged: true };
  await look(f);
  assert.equal(f.runs.get(run.id).status, 'done');
});

test('[SPEC-WS-2] « Valider » finishes the update first, says why it cannot, and closes the session that resolved it', async () => {
  const f = fixture();
  const { run, session } = await held(f);
  f.outcome.update = { ok: false, reason: 'Des marqueurs restent dans a.txt' };
  assert.deepEqual(await f.execution.validate(run.id), { done: false, reason: 'Des marqueurs restent dans a.txt' });
  assert.deepEqual(f.calls, [], 'neither commit nor merge');
  f.db.updateSession(session.id, { status: 'idle' });
  f.killed.length = 0;
  f.outcome.update = { ok: true, resolver: session.id };
  f.outcome.integrate = { ok: true, detail: 'master', merged: true };
  assert.deepEqual(await f.execution.validate(run.id), { done: true, reason: null });
  assert.deepEqual(f.killed, [session.id]);
});

/** A task between two sub-tasks: the first one is done and its session closed, the second one ready. */
async function between(f, count = 2, planning = {}) {
  const started = await start(f, f.project('Alpha', planning), count);
  f.execution.stepDone(started.session.id, 'fini');
  f.finish(started.session, 'idle');
  await f.execution.supervise();
  await f.execution.supervise();
  assert.equal(f.db.getTask(started.task.id).sessionId, null);
  assert.deepEqual(f.copyCalls, [], 'the first sub-task of a run has no copy to update');
  return started;
}
const behind = (fingerprint = 'f1', head = 'h1') => ({ answer: null, head, fingerprint });
const upToDate = { answer: { status: 'unchanged' }, head: 'h2', fingerprint: 'f9' };
const refused = (kind, fingerprint = 'f1', head = 'h1') => ({
  answer: { status: 'blocked', kind, reason: `refus ${kind}`, fingerprint },
  head,
  fingerprint,
});
const conflict = { answer: { status: 'conflict', files: ['a', 'b'] }, head: 'h1', fingerprint: 'f2' };
/** The updates in progress are over, and the resolution sessions they led to are launched. */
async function updated(f) {
  while (f.execution.finishing.size > 0) {
    await Promise.all(f.execution.finishing.values());
    await new Promise(setImmediate);
  }
}
const notesOf = (f, task) =>
  f.sql
    .prepare('SELECT text FROM task_events WHERE task_id = ? ORDER BY rowid')
    .all(task.id)
    .map(({ text }) => text);

test('[SPEC-PL-7] the update of a copy stops neither the queue nor its own cancellation rules, and takes no place', async () => {
  const f = fixture();
  f.settings.update({ maxSessions: 1 });
  const { task, run } = await between(f);
  const other = f.task(f.project('Beta'), 1);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  f.outcome.reading = behind();
  f.outcome.updating = async () => {
    await gate;
    f.outcome.reading = upToDate;
    return { status: 'updated' };
  };
  await f.scheduler.tick();
  assert.deepEqual(f.copyCalls, ['read', 'update']);
  const updating = f.runs.get(run.id);
  assert.equal(updating.status, 'active', 'not launching: a restart would fail it');
  assert.deepEqual(updating.copyUpdate, { status: 'running' });
  assert.match(updating.reason, /Mise à jour de la copie en cours/);
  assert.match((await f.scheduler.launch(task.id)).reason, /Mise à jour de la copie en cours/);
  reject(() => f.execution.cancel(run.id), 409, /copie de la tâche est en cours de mise à jour/);
  await f.scheduler.tick();
  assert.equal(f.runs.open(other.id)?.status, 'active', 'the only place goes to another task meanwhile');
  assert.equal(f.launched.length, 2);
  release();
  await updated(f);
  assert.deepEqual([f.runs.get(run.id).copyUpdate, f.runs.get(run.id).reason], [null, null]);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2, 'the place is taken');
  f.settings.update({ maxSessions: 2 });
  await f.scheduler.tick();
  assert.equal(f.launched.length, 3);
  assert.match(f.launched[2].overrides.prompt, /Étape 2/);
  assert.equal(f.copyCalls.filter((call) => call === 'update').length, 1);
  assert.ok(notesOf(f, task).includes('Copie mise à jour avec les commits reçus par sa cible.'));
});

test('[SPEC-PL-7] a stop waits for the update of a copy and launches nothing after it', async () => {
  const f = fixture();
  await between(f);
  let over = false;
  f.outcome.reading = behind();
  f.outcome.updating = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    over = true;
    return { status: 'updated' };
  };
  await f.scheduler.tick();
  await f.scheduler.stop();
  assert.equal(over, true);
  assert.equal(f.launched.length, 1);
});

test('[SPEC-PL-7] « Relancer » does not wait for the update, then starts outside the caps', async () => {
  const f = fixture();
  const { run, session } = await start(f, f.project(), 1);
  f.execution.stepFail(session.id, 'raté');
  f.settings.update({ maxSessions: 0 });
  // The session being closed is still at work in the copy: the update waits for it, then goes on by itself.
  f.outcome.reading = refused('busy');
  const answer = await f.execution.retry(run.id);
  assert.deepEqual([answer.started, answer.reason], [false, 'refus busy']);
  assert.equal(f.runs.get(run.id).copyUpdate.kind, 'busy');
  await look(f);
  assert.equal(f.launched.length, 1);
  f.outcome.reading = behind();
  f.outcome.updating = async () => {
    f.outcome.reading = upToDate;
    return { status: 'updated' };
  };
  await look(f);
  for (let turn = 0; turn < 50 && f.launched.length < 2; turn++) await new Promise(setImmediate);
  assert.equal(f.launched.length, 2, 'no place is needed for a launch of the owner');
  assert.equal(f.runs.get(run.id).status, 'active');
  assert.equal(f.runs.get(run.id).copyUpdate, null);
});

test('[SPEC-PL-7] an update that is refused is tried again only when the state of Git changes, or on « Réessayer »', async () => {
  const f = fixture();
  const { task, run } = await between(f);
  f.outcome.reading = behind('f1');
  f.outcome.updating = async () => refused('copy-dirty').answer;
  await f.scheduler.tick();
  await updated(f);
  assert.deepEqual(f.runs.get(run.id).copyUpdate, {
    status: 'blocked',
    kind: 'copy-dirty',
    head: 'h1',
    fingerprint: 'f1',
  });
  assert.equal((await f.scheduler.launch(task.id)).reason, 'refus copy-dirty');
  f.copyCalls.length = 0;
  for (let second = 0; second < 10; second++) {
    f.clock.at += 1000;
    await f.scheduler.tick();
    await Promise.all([...f.execution.watched.values()].map((entry) => entry.looking));
  }
  assert.deepEqual(f.copyCalls, ['read', 'read'], 'every five seconds, and nothing but a reading');
  assert.equal(notesOf(f, task).filter((text) => text.includes('refus copy-dirty')).length, 1);

  f.outcome.reading = behind('f2');
  await look(f);
  assert.equal(f.runs.get(run.id).copyUpdate, null, 'what it was refused on has changed');
  await f.scheduler.tick();
  await updated(f);
  assert.equal(f.copyCalls.filter((call) => call === 'update').length, 1);
  assert.equal(f.runs.get(run.id).copyUpdate.status, 'blocked');
  assert.equal(notesOf(f, task).filter((text) => text.includes('refus copy-dirty')).length, 1, 'told once');

  // The update takes no place: tried again at once on a full, then suspended machine, unlike the sub-task.
  f.settings.update({ maxSessions: 0 });
  assert.match(await f.scheduler.retryUpdate(run.id), /Mise à jour de la copie en cours/);
  await updated(f);
  assert.equal(f.copyCalls.filter((call) => call === 'update').length, 2);
  assert.equal(f.runs.get(run.id).copyUpdate.kind, 'copy-dirty', 'refused again');
  assert.equal(notesOf(f, task).filter((text) => text.includes('refus copy-dirty')).length, 1);
  f.settings.update({ suspended: true });
  f.outcome.updating = async () => {
    f.outcome.reading = upToDate;
    return { status: 'updated' };
  };
  await f.scheduler.retryUpdate(run.id);
  await updated(f);
  assert.equal(f.runs.get(run.id).copyUpdate, null);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 1, 'the sub-task waits for its place');
  f.settings.update({ maxSessions: 4, suspended: false });
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2);
  await rejects(f.scheduler.retryUpdate(run.id), 409, /Aucune mise à jour/);
  await rejects(f.scheduler.retryUpdate('inconnue'), 404, /introuvable/);
});

test('[SPEC-PL-7] conflicts hold the sub-task until the merge is finished; a merge given up is not started again', async () => {
  const f = fixture();
  const { run } = await between(f);
  f.outcome.reading = behind();
  f.outcome.updating = async () => {
    f.outcome.reading = conflict;
    return conflict.answer;
  };
  await f.scheduler.tick();
  await updated(f);
  assert.deepEqual(f.runs.get(run.id).copyUpdate, {
    status: 'conflict',
    head: 'h1',
    resolution: { status: 'launched', sessionId: f.resolvers[0] },
  });
  assert.match(f.runs.get(run.id).reason, /2 fichier\(s\) en conflit/);
  for (const reading of [conflict, refused('busy'), refused('unfinished', 'f3')]) {
    f.outcome.reading = reading;
    await look(f);
    assert.equal(f.runs.get(run.id).copyUpdate.status, 'conflict');
  }
  await rejects(f.scheduler.retryUpdate(run.id), 409, /Aucune mise à jour/);

  f.outcome.reading = behind('f4', 'h1');
  await look(f);
  assert.equal(f.runs.get(run.id).copyUpdate.kind, 'abandoned');
  f.scheduler.recover();
  await look(f);
  await f.scheduler.tick();
  assert.equal(f.copyCalls.filter((call) => call === 'update').length, 1, 'held, a restart included');
  await f.scheduler.retryUpdate(run.id);
  await f.scheduler.tick();
  await updated(f);
  assert.equal(f.copyCalls.filter((call) => call === 'update').length, 2);
  assert.equal(f.resolvers.length, 2, 'tried again by the owner, the merge is a new one');
  // Finished this time: the commit of the merge is in the copy.
  f.outcome.reading = upToDate;
  await look(f);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2);
});

/** A task whose next sub-task is held by conflicts that have just appeared in its copy. */
async function inConflict(f, count = 2, planning = {}) {
  const started = await between(f, count, planning);
  f.outcome.reading = behind();
  f.outcome.updating = async () => {
    f.outcome.reading = conflict;
    return conflict.answer;
  };
  await f.scheduler.tick();
  await updated(f);
  return { ...started, resolution: () => f.runs.get(started.run.id).copyUpdate?.resolution };
}

test('[SPEC-PL-7] conflicts launch one session, closed once the merge is finished, before the next sub-task', async () => {
  const f = fixture();
  const { task, resolution } = await inConflict(f);
  const [first] = f.resolvers;
  assert.deepEqual(resolution(), { status: 'launched', sessionId: first });
  assert.ok(notesOf(f, task).includes('Conflits avec la cible : session de résolution lancée dans la copie.'));
  assert.deepEqual(f.notices, [], 'nothing is asked of the owner yet');
  f.outcome.reading = { ...conflict, resolver: first };
  await look(f);
  f.scheduler.recover();
  await look(f);
  // Stopped, or even deleted, it is not replaced for the same merge.
  f.db.updateSession(first, { status: 'exited' });
  await look(f);
  f.db.updateSession(first, { status: 'idle' });
  await f.scheduler.tick();
  assert.deepEqual([f.resolvers.length, f.launched.length], [1, 1]);
  assert.equal(f.killed.includes(first), false);

  f.outcome.reading = upToDate;
  await look(f);
  assert.equal(f.killed.filter((id) => id === first).length, 1);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2);
});

test('[SPEC-PL-7] a resolution session that cannot be launched is told once and left to « Résoudre avec l’IA »', async () => {
  const f = fixture();
  f.outcome.resolving = async () => {
    throw new ConflictSessionError(400, 'modèle retiré');
  };
  const { task, run, resolution } = await inConflict(f);
  assert.deepEqual(resolution(), { status: 'failed' });
  assert.match(f.runs.get(run.id).reason, /n’a pas pu être lancée : modèle retiré/);
  assert.match((await f.scheduler.launch(task.id)).reason, /modèle retiré/);
  await look(f);
  f.scheduler.recover();
  await look(f);
  assert.equal(f.copyCalls.filter((call) => call === 'resolve').length, 1, 'never tried again by itself');
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0], /« Faire le travail » \(Alpha\).*modèle retiré.*« Résoudre avec l’IA »/);
  assert.equal(notesOf(f, task).filter((text) => text.includes('modèle retiré')).length, 1);

  // The owner launches it from the copy: it is the one that is closed in the end.
  const { id } = f.resolver(f.db.getTask(task.id).projectId);
  f.outcome.reading = { ...conflict, resolver: id };
  await look(f);
  assert.deepEqual(resolution(), { status: 'launched', sessionId: id });
  assert.match(f.runs.get(run.id).reason, /2 fichier\(s\) en conflit/);
  f.outcome.reading = upToDate;
  await look(f);
  assert.ok(f.killed.includes(id));

  const quiet = fixture();
  quiet.outcome.resolving = f.outcome.resolving;
  const silent = await inConflict(quiet, 2, { notifyOnFailure: false });
  assert.deepEqual([silent.resolution(), quiet.notices], [{ status: 'failed' }, []]);
});

test('[SPEC-PL-7] a session the owner is launching for the same conflicts is not a failure', async () => {
  const f = fixture();
  f.outcome.resolving = async () => {
    throw new ConflictSessionError(409, 'déjà en cours de lancement', true);
  };
  const { task, resolution } = await inConflict(f);
  assert.equal(resolution(), undefined);
  const { id } = f.resolver(f.db.getTask(task.id).projectId);
  f.outcome.reading = { ...conflict, resolver: id };
  await look(f);
  assert.deepEqual(resolution(), { status: 'launched', sessionId: id });
  assert.equal(f.copyCalls.filter((call) => call === 'resolve').length, 1);
  assert.deepEqual(f.notices, []);
});

test('[SPEC-PL-7] a restart launches the missing resolution session, but never a second one', async () => {
  const f = fixture();
  const { run, resolution } = await inConflict(f);
  const hold = (more) => f.runs.update(run.id, { copyUpdate: { status: 'conflict', head: 'h1', ...more } });
  hold({ resolution: { status: 'launching' } });
  f.scheduler.recover();
  assert.deepEqual(resolution(), { status: 'failed' }, 'it may exist: another one is for the owner to ask');
  assert.match(f.runs.get(run.id).reason, /interrompu par un redémarrage/);
  await look(f);
  assert.equal(f.resolvers.length, 1);

  // The server stopped between the conflict and the launch.
  hold({});
  f.settings.update({ suspended: true });
  await look(f);
  assert.equal(f.resolvers.length, 1, 'a suspended scheduler launches nothing by itself');
  f.settings.update({ suspended: false });
  await look(f);
  await updated(f);
  assert.equal(f.resolvers.length, 2);
  assert.deepEqual(resolution(), { status: 'launched', sessionId: f.resolvers[1] });
});

test('[SPEC-PL-7] a stop waits for the launch of a resolution session; cancelling the run closes that session', async () => {
  const f = fixture();
  let release;
  f.outcome.resolving = () => new Promise((resolve) => (release = resolve));
  const { run, resolution } = await inConflictLaunching(f);
  assert.deepEqual(resolution(), { status: 'launching' });
  reject(() => f.execution.cancel(run.id), 409, /en cours de lancement/);
  release();
  await updated(f);
  f.execution.cancel(run.id);
  assert.deepEqual([f.killed.includes(f.resolvers[0]), f.runs.get(run.id).status], [true, 'cancelled']);

  const stopped = fixture();
  stopped.outcome.resolving = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    throw new Error('Serveur en cours d’arrêt.');
  };
  const cut = await inConflictLaunching(stopped);
  await stopped.scheduler.stop();
  assert.equal(cut.resolution(), undefined, 'launched at the next start');
  assert.deepEqual(stopped.notices, []);
});

/** `inConflict`, seen while the resolution session is being launched. */
async function inConflictLaunching(f) {
  const started = await between(f);
  f.outcome.reading = behind();
  f.outcome.updating = async () => {
    f.outcome.reading = conflict;
    return conflict.answer;
  };
  await f.scheduler.tick();
  const resolution = () => f.runs.get(started.run.id).copyUpdate?.resolution;
  for (let turn = 0; turn < 50 && resolution() === undefined; turn++) await new Promise(setImmediate);
  return { ...started, resolution };
}

test('[SPEC-PL-7] a restart resumes an update, tries a refusal once more and leaves conflicts to their owner', async () => {
  const f = fixture();
  const { run } = await between(f);
  const after = (copyUpdate) => {
    f.runs.update(run.id, { copyUpdate });
    f.scheduler.recover();
    const { status, copyUpdate: kept } = f.runs.get(run.id);
    assert.equal(status, 'active');
    return kept;
  };
  const block = (kind, more = {}) => ({ status: 'blocked', kind, head: 'h1', fingerprint: 'f1', ...more });
  assert.deepEqual(after({ status: 'running' }), { status: 'interrupted' });
  assert.deepEqual(after({ status: 'interrupted' }), { status: 'interrupted' });
  assert.deepEqual(after(block('busy', { interrupted: true })), { status: 'interrupted' });
  assert.equal(after(block('busy')), null);
  assert.equal(after(block('copy-dirty')), null);
  assert.deepEqual(after({ status: 'conflict', head: 'h1' }), { status: 'conflict', head: 'h1' });
  const launched = { status: 'conflict', head: 'h1', resolution: { status: 'launched', sessionId: 's' } };
  assert.deepEqual(after(launched), launched);
  assert.deepEqual(after(block('unfinished')), block('unfinished'), 'its commit was refused: the owner finishes it');

  // A clean merge the server left uncommitted, in a copy that is busy at first.
  f.runs.update(run.id, { copyUpdate: { status: 'interrupted' } });
  f.outcome.reading = refused('busy');
  await f.scheduler.tick();
  assert.equal(f.runs.get(run.id).copyUpdate.interrupted, true);
  f.outcome.reading = refused('unfinished');
  await look(f);
  assert.deepEqual(f.runs.get(run.id).copyUpdate, { status: 'interrupted' });
  let finished = 0;
  f.scheduler.workspaces.finishUpdate = async () => {
    finished++;
    f.outcome.reading = upToDate;
    return { ok: true, resolver: null };
  };
  f.outcome.updating = async () => ({ status: 'unchanged' });
  await f.scheduler.tick();
  await updated(f);
  await f.scheduler.tick();
  assert.equal(finished, 1);
  assert.equal(f.launched.length, 2);
});

test('[SPEC-PL-7] a copy that is gone holds the task only when the work of a sub-task went with it', async () => {
  const lost = fixture();
  const { run } = await between(lost);
  lost.outcome.reading = { ...refused('missing', null), head: null };
  await lost.scheduler.tick();
  await look(lost);
  assert.equal(lost.launched.length, 1);
  assert.equal(lost.runs.get(run.id).copyUpdate.kind, 'missing');

  const f = fixture();
  const first = await start(f, f.project(), 1);
  f.execution.stepFail(first.session.id, 'raté');
  f.outcome.reading = { ...refused('missing', null), head: null };
  assert.equal((await f.execution.retry(first.run.id)).started, true, 'its session makes a new copy');
});

test('[SPEC-PL-7] a held task whose remaining sub-tasks are cancelled ends, and one that is deleted leaves nothing', async () => {
  const f = fixture();
  const { task, run } = await between(f);
  f.outcome.reading = refused('target');
  await f.scheduler.tick();
  assert.equal(f.runs.get(run.id).copyUpdate.kind, 'target');
  f.runs.setSubtask(task.subtasks[1], { status: 'cancelled' });
  await f.scheduler.tick();
  await updated(f);
  assert.equal(f.runs.get(run.id).status, 'done');
  assert.equal(f.runs.get(run.id).copyUpdate, null);

  const gone = fixture();
  const deleted = await between(gone);
  gone.outcome.reading = behind();
  gone.outcome.updating = async () => {
    gone.db.deleteTask(deleted.task.id);
    return conflict.answer;
  };
  await gone.scheduler.tick();
  await updated(gone);
  assert.equal(gone.runs.get(deleted.run.id), null);
});

/**
 * The case of the report: the analysis planned « choose the effects » for after the first sub-task, whose session asks it
 * too and gets the answer in its terminal.
 */
async function planned(f) {
  const started = await start(f, f.project(), 2);
  const [first, second] = started.task.subtasks;
  const action = f.analyses.openAction(
    started.task.id,
    'Une fois les vidéos livrées, choisis les effets.',
    'Fait',
    second,
  );
  f.sql.prepare(`UPDATE task_questions SET options = '[]', created_at = 1 WHERE id = ?`).run(action.id);
  f.sql
    .prepare(`INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES (?, 'subtask', ?)`)
    .run(second, first);
  return { ...started, action, pending: () => pendingQuestions(f.db, f.analyses) };
}

test('[SPEC-PL-3] what the owner already answered to a sub-task is not asked again by the action planned after it', async () => {
  const f = fixture();
  const { task, session, action, pending } = await planned(f);
  assert.equal(pending()[0].after.length, 1, 'its turn has not come');
  f.execution.askQuestion(session.id, 'Quels effets gardes-tu ?');
  f.execution.answeredByHand(session.id);
  const name = action.id.slice(0, 8);
  reject(() => f.execution.stepDone(session.id, 'Livré.'), 409, new RegExp(`${name} : Une fois les vidéos livrées`));
  assert.equal(f.subtask(task.subtasks[0]).status, 'in_progress', 'a refusal writes nothing');

  f.execution.stepDone(session.id, 'Livré.', [{ id: name, answer: 'Le flou et le halo' }]);
  assert.deepEqual(pending(), []);
  assert.equal(f.analyses.getQuestion(action.id).answer, 'Le flou et le halo');
  f.finish(session);
  await f.scheduler.tick();
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2, 'the next sub-task starts by itself');
  assert.match(f.launched[1].overrides.prompt, /Réponse : Le flou et le halo/);
});

test('[SPEC-PL-3] a planned action still useful is rewritten by the session that leads to it', async () => {
  const f = fixture();
  const { session, action, pending } = await planned(f);
  f.execution.askQuestion(session.id, 'Puis-je écrire les scripts ?');
  f.execution.answeredByHand(session.id);
  const refused = (requests, status, pattern) =>
    reject(() => f.execution.stepDone(session.id, 'Livré.', requests), status, pattern);
  refused([{ id: 'inconnue', answer: 'x' }], 400, /Demande prévue inconnue/);
  refused([{ id: action.id }], 400, /answer ou text/);
  refused([{ id: action.id, answer: 'a', text: 'b' }], 400, /answer ou text/);
  refused('tout', 400, /doit être une liste/);
  f.execution.stepDone(session.id, 'Livré.', [
    { id: action.id, text: 'Quels effets gardes-tu ?\n\nRegarde apercu.mp4.' },
  ]);
  const [item] = pending();
  assert.equal(item.question.text, 'Quels effets gardes-tu ?\n\nRegarde apercu.mp4.');
  assert.deepEqual(item.after, []);
  assert.equal(item.earlier, null, 'the answer given before is not an answer to what is asked now');
});

test('[SPEC-PL-3] a sub-task its owner closes settles nothing: the action says what was already answered', async () => {
  const f = fixture();
  const { task, session, pending } = await planned(f);
  f.execution.askQuestion(session.id, 'Quels effets gardes-tu ?');
  f.execution.answeredByHand(session.id);
  f.finish(session);
  f.execution.markDone(task.subtasks[0]);
  const [item] = pending();
  assert.deepEqual(item.after, []);
  assert.equal(item.earlier.label, `${task.id.slice(0, 4)}·1`);
  assert.equal(item.earlier.answer, null);
  assert.ok(item.earlier.at > 0);
});

test('[SPEC-PL-7] the launch message names the requests planned for after the sub-task', async () => {
  const f = fixture();
  const { task, action } = await planned(f);
  const { message } = f.scheduler.previewLaunchMessage(task.id);
  assert.match(message, /## Demandes prévues pour l’utilisateur/);
  assert.match(message, new RegExp(`- ${action.id.slice(0, 8)} \\(à la fin de cette sous-tâche\\) : Une fois`));
  assert.match(message, /--answered <id>/);
});
