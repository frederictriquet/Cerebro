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
  const outcome = {
    standing: { blocks: [], fingerprint: 'f1' },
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
