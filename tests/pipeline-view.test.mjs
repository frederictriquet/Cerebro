import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-PL-10] The columns of the Pipeline screen, computed from the rows: what each card waits for and who it waits for.
const root = mkdtempSync(join(tmpdir(), 'cerebro-pipeline-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
const { CerebroDatabase } = await import('../server/db.ts');
const { Scheduler } = await import('../server/scheduler.ts');
const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
const { buildPipeline } = await import('../server/pipeline.ts');
const { parseAutomationSettings } = await import('../shared/types.ts');
const { DEFAULT_PLANNING_SETTINGS } = await import('../shared/scheduler.ts');
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function fixture({ maxSessions = 4 } = {}) {
  const directory = join(root, `case-${counter++}`);
  mkdirSync(directory, { recursive: true });
  const db = new CerebroDatabase(join(directory, 'db.sqlite'));
  const settings = new SchedulerSettingsStore(join(directory, 'settings'));
  settings.update({ maxSessions, quotaPercent: 90 });
  const scheduler = new Scheduler(
    db,
    settings,
    { describe: () => null, launchOptions: (taskId) => ({ isolateForTask: taskId }) },
    {
      createSession: async () => {
        throw new Error('no launch in this test');
      },
      kill: () => true,
      deleteSession: async () => {},
      alert: () => {},
      type: async () => true,
      pickAccount: async () => ({ account: null, load: 0 }),
    },
  );
  const sql = db.connection;
  const project = (name = 'Alpha', planning = {}) => {
    const created = db.createProject(name, join(directory, name));
    db.setProjectAutomationSettings(created.id, parseAutomationSettings({ launch: 'validated', threshold: 0.9 }));
    db.setProjectPlanningSettings(created.id, { ...DEFAULT_PLANNING_SETTINGS, ...planning });
    return db.getProject(created.id);
  };
  /** A task; `analysis` is the status of its only analysis (null: none), `subtasks` the statuses of its sub-tasks. */
  const task = (
    owner,
    {
      analysis = 'done',
      verdict = 'autonomous',
      subtasks = ['todo'],
      validated = true,
      text = 'Faire le travail',
      error = null,
    } = {},
  ) => {
    const created = db.createTask(owner.id, text, null);
    if (analysis !== null)
      sql
        .prepare(
          `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, error, created_at) VALUES (?, ?, 'created', ?, ?, ?, ?)`,
        )
        .run(randomUUID(), created.id, analysis, analysis === 'done' ? verdict : null, error, Date.now());
    const ids = subtasks.map((status, index) => {
      const id = randomUUID();
      sql
        .prepare(
          `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', 'Fait', 0.95, ?, ?, ?)`,
        )
        .run(id, created.id, index + 1, `Étape ${index + 1}`, status, Date.now(), Date.now());
      return id;
    });
    if (validated) db.updateTask(created.id, { validatedAt: 1 });
    return { id: created.id, subtasks: ids };
  };
  const session = (owner, status, subtaskId = null, extra = {}) => {
    const created = db.createSession(
      {
        id: randomUUID(),
        projectId: owner.id,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Session',
        status,
        agentSessionId: null,
        subtaskId,
      },
      'token',
    );
    if (extra.reason) db.updateSession(created.id, { attentionReason: extra.reason });
    return created;
  };
  /** An active run on the first sub-task of `owner`'s task, that session working on it. */
  const running = (owner, status, { runStatus = 'active', review = 0, reason = null } = {}) => {
    const made = task(owner, { subtasks: ['in_progress'] });
    const worker = session(owner, status, made.subtasks[0]);
    sql.prepare('UPDATE task_subtasks SET session_id = ? WHERE id = ?').run(worker.id, made.subtasks[0]);
    const runId = randomUUID();
    sql
      .prepare(
        `INSERT INTO task_runs (id, task_id, status, review, reason, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(runId, made.id, runStatus, review, reason, Date.now(), Date.now());
    db.updateTask(made.id, { status: 'started', sessionId: worker.id });
    return { ...made, runId, session: worker };
  };
  const view = (projectId = null) => buildPipeline(db, scheduler, projectId);
  const find = (pipeline, taskId) =>
    Object.values(pipeline.columns)
      .flat()
      .filter((card) => card.taskId === taskId);
  return { db, scheduler, settings, sql, project, task, session, running, view, find };
}

test('the analysis column holds the tasks never analyzed, in line, running or failed, each with who it waits for', async () => {
  const f = fixture();
  const owner = f.project();
  const never = f.task(owner, { analysis: null });
  const queued = f.task(owner, { analysis: 'queued' });
  const running = f.task(owner, { analysis: 'running' });
  const failed = f.task(owner, { analysis: 'failed', error: 'Délai dépassé' });
  const view = await f.view();
  const card = (task) => f.find(view, task.id).filter((c) => c.column === 'analysis');
  assert.deepEqual(
    card(never).map((c) => [c.waits, c.detail]),
    [['analysis', 'Jamais analysée']],
  );
  assert.deepEqual(
    card(queued).map((c) => c.detail),
    ['Analyse en file'],
  );
  assert.deepEqual(
    card(running).map((c) => c.detail),
    ['Analyse en cours'],
  );
  assert.deepEqual(
    card(failed).map((c) => [c.waits, c.detail]),
    [['you', 'Analyse en échec : Délai dépassé']],
  );
  assert.equal(view.columns.analysis.length, 4);
});

test('a task that waits for an answer, for another task or for a place sits in its column', async () => {
  const f = fixture({ maxSessions: 0 });
  const owner = f.project();
  const asked = f.task(owner, { subtasks: ['todo'] });
  const question = randomUUID();
  f.sql
    .prepare(
      `INSERT INTO task_questions (id, task_id, kind, text, options, status, created_at) VALUES (?, ?, 'question', 'Quel format ?', '[]', 'open', ?)`,
    )
    .run(question, asked.id, Date.now());
  f.sql
    .prepare(`INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES (?, 'question', ?)`)
    .run(asked.subtasks[0], question);
  const first = f.task(owner);
  const dependent = f.task(owner);
  f.db.updateTask(dependent.id, { dependsOn: [first.id] });
  const view = await f.view();
  const [answer] = f.find(view, asked.id);
  assert.equal(answer.column, 'answer');
  assert.equal(answer.waits, 'you');
  assert.equal(answer.questionId, question);
  assert.match(answer.detail, /Quel format/);
  const [after] = f.find(view, dependent.id);
  assert.equal(after.column, 'task');
  assert.equal(after.waits, 'task');
  assert.match(after.detail, new RegExp(`Attend ${first.id.slice(0, 4)}`));
  const [queued] = f.find(view, first.id);
  assert.equal(queued.column, 'queue');
  assert.equal(queued.rank, 1);
  assert.equal(queued.waits, 'place', 'the machine has no place: the cap is 0');
  assert.match(queued.detail, /Plafond de sessions atteint/);
  assert.deepEqual(
    view.decisions.map((entry) => entry.question.id),
    [question],
  );
});

test('the queue is numbered from 1 in the order of the scheduler, one card per task, and says when nothing holds it', async () => {
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 5 });
  const a = f.task(owner, { subtasks: ['todo', 'todo'] });
  const b = f.task(owner);
  f.db.updateTask(b.id, { queueRank: 1 });
  const view = await f.view();
  assert.deepEqual(
    view.columns.queue.map((card) => [card.taskId, card.rank]),
    [
      [b.id, 1],
      [a.id, 2],
    ],
  );
  assert.equal(view.columns.queue[0].waits, 'none');
  assert.equal(view.columns.queue[0].detail, 'Part au prochain passage');
  assert.equal(view.columns.queue[1].subtask.total, 2);
  f.settings.update({ suspended: true });
  const held = await f.view();
  assert.deepEqual(new Set(held.columns.queue.map((card) => card.waits)), new Set(['suspended']));
  assert.equal(held.launch.state, 'suspended');
});

test('a run shows where its session stands: at work, asking, waiting, ended its turn, failed or to validate', async () => {
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 9 });
  const working = f.running(owner, 'running');
  const asking = f.running(owner, 'waiting');
  f.sql
    .prepare(
      `INSERT INTO task_questions (id, task_id, kind, text, options, status, session_id, created_at) VALUES (?, ?, 'session', 'Quel nom ?', '[]', 'open', ?, ?)`,
    )
    .run('q-session', asking.id, asking.session.id, Date.now());
  const dialog = f.running(owner, 'waiting');
  f.db.updateSession(dialog.session.id, { attentionReason: 'Autorisation demandée' });
  const ended = f.running(owner, 'idle');
  const failed = f.running(owner, 'exited', {
    runStatus: 'failed',
    reason: 'Sous-tâche 1 : session sortie avec le code 3',
  });
  const toRead = f.running(owner, 'idle', { runStatus: 'to-validate', review: 1 });
  const view = await f.view();
  const only = (task) => {
    const cards = f.find(view, task.id);
    assert.equal(cards.length, 1, task.id);
    return cards[0];
  };
  assert.deepEqual(
    [only(working).column, only(working).waits, only(working).sessionId],
    ['running', 'session', working.session.id],
  );
  const question = only(asking);
  assert.deepEqual([question.column, question.waits, question.questionId], ['answer', 'you', 'q-session']);
  assert.match(question.detail, /Quel nom/);
  assert.equal(only(dialog).detail, 'Autorisation demandée');
  assert.equal(only(ended).detail, 'Tour terminé sans clôture de la sous-tâche');
  assert.deepEqual([only(failed).column, only(failed).waits], ['answer', 'you']);
  assert.match(only(failed).detail, /code 3/);
  assert.deepEqual([only(toRead).column, only(toRead).detail], ['validate', 'Relecture demandée']);
  assert.equal(view.waitingForYou, 5, 'asking, dialog, ended, failed, to validate');
  assert.equal(view.nextPlace, `fin de ${only(working).label}`);
});

test('a task whose answer waits to be typed gets a card at the head of the queue', async () => {
  const f = fixture();
  const owner = f.project();
  const asking = f.running(owner, 'waiting');
  f.sql
    .prepare(
      `INSERT INTO task_questions (id, task_id, kind, text, options, status, answer, session_id, created_at, answered_at) VALUES ('q1', ?, 'session', 'Quel nom ?', '[]', 'answered', 'Dupont', ?, ?, ?)`,
    )
    .run(asking.id, asking.session.id, Date.now(), Date.now());
  const view = await f.view();
  const cards = f.find(view, asking.id);
  const typed = cards.find((card) => card.column === 'queue');
  assert.equal(typed.rank, 0);
  assert.equal(typed.detail, 'Réponse à taper dans la session');
  assert.ok(!cards.some((card) => card.column === 'answer'), 'its question is answered');
});

test('finished tasks stay 48 hours, sessions opened by hand show as « à la main », places and projects are counted', async () => {
  const f = fixture({ maxSessions: 4 });
  const alpha = f.project('Alpha', { parallel: 2 });
  const beta = f.project('Beta', { parallel: 3 });
  const recent = f.task(alpha, { subtasks: ['done'] });
  f.db.updateTask(recent.id, { status: 'done' });
  const old = f.task(alpha, { subtasks: ['done'] });
  f.db.updateTask(old.id, { status: 'done' });
  f.sql.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(Date.now() - 49 * 3_600_000, old.id);
  f.session(beta, 'running');
  f.running(alpha, 'running');
  const view = await f.view();
  assert.deepEqual(
    view.columns.done.map((card) => card.taskId),
    [recent.id],
  );
  const hand = view.columns.running.find((card) => card.byHand);
  assert.equal(hand.taskId, null);
  assert.equal(hand.detail, 'à la main');
  assert.equal(view.places.machine.used, 2, 'the session by hand counts');
  assert.deepEqual(
    view.places.projects.map((p) => [p.name, p.used, p.max]),
    [
      ['Alpha', 1, 2],
      ['Beta', 0, 3],
    ],
  );
  const narrowed = await f.view(beta.id);
  assert.deepEqual(
    narrowed.places.projects.map((p) => p.name),
    ['Beta'],
  );
  assert.deepEqual(narrowed.columns.done, []);
  assert.equal(narrowed.columns.running.length, 1);
});

test('a sub-task that is done and was worked on in a session is offered for an optional review for 48 hours', async () => {
  const f = fixture();
  const owner = f.project();
  const finished = f.task(owner, { subtasks: ['done', 'todo'] });
  const worker = f.session(owner, 'exited', finished.subtasks[0]);
  f.sql.prepare('UPDATE task_subtasks SET session_id = ? WHERE id = ?').run(worker.id, finished.subtasks[0]);
  let view = await f.view();
  const review = view.columns.validate.find((card) => card.optional);
  assert.equal(review.waits, 'you');
  assert.equal(review.detail, 'Relecture facultative');
  assert.equal(review.subtask.id, finished.subtasks[0]);
  assert.equal(view.waitingForYou, 0, 'an optional review does not count as waiting for the owner');
  f.sql
    .prepare('UPDATE task_subtasks SET updated_at = ? WHERE id = ?')
    .run(Date.now() - 49 * 3_600_000, finished.subtasks[0]);
  view = await f.view();
  assert.equal(view.columns.validate.length, 0, 'withdrawn after 48 hours');
  f.sql
    .prepare('UPDATE task_subtasks SET updated_at = ?, review_dismissed_at = ? WHERE id = ?')
    .run(Date.now(), Date.now(), finished.subtasks[0]);
  assert.equal((await f.view()).columns.validate.length, 0, '« Classer » removes it');
});

test('tasks the owner took over leave the pipeline, and the header says when the scheduler cannot read its file', async () => {
  const f = fixture();
  const owner = f.project();
  const mine = f.task(owner);
  f.db.updateTask(mine.id, { automation: 'manual' });
  assert.deepEqual(f.find(await f.view(), mine.id), []);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(f.settings.path, '{ pas du JSON');
  const view = await f.view();
  assert.equal(view.launch.state, 'error');
  assert.match(view.launch.error, /./);
});

test('a task held by the cap of its project waits for a place, and the next place names every session that works', async () => {
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 1 });
  const first = f.running(owner, 'running');
  const second = f.running(owner, 'running');
  const held = f.task(owner);
  const view = await f.view();
  const [card] = f.find(view, held.id);
  assert.equal(card.column, 'queue');
  assert.equal(card.waits, 'place');
  assert.match(card.detail, /Plafond du projet atteint/);
  const labels = [first, second].map((made) => made.id.slice(0, 4));
  assert.match(view.nextPlace, /^fin de \w{4} ou de \w{4}$/);
  assert.deepEqual(new Set(view.nextPlace.replace('fin de ', '').split(' ou de ')), new Set(labels));
});

test('the tasks of an epic entrusted to a session are shown as the run’s, kept out of the queue, and its session is not « à la main »', async () => {
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 5 });
  const epic = f.db.createEpic(owner.id, 'Epic', '', null);
  const working = f.task(owner, { subtasks: ['in_progress', 'todo'] });
  const waiting = f.task(owner, { subtasks: ['todo'] });
  const outside = f.task(owner);
  for (const made of [working, waiting]) f.db.updateTask(made.id, { epicId: epic.id });
  const mine = f.session(owner, 'running');
  const store = (patch) => {
    const run = {
      id: randomUUID(),
      epicId: epic.id,
      projectId: owner.id,
      status: 'running',
      order: [working.id, waiting.id],
      members: [working.id, waiting.id],
      versions: {},
      results: {},
      currentTaskId: working.id,
      currentSubtaskId: working.subtasks[0],
      sessionId: mine.id,
      epicSessionId: mine.id,
      singleSession: true,
      bySubtask: true,
      imposed: true,
      commandRunId: null,
      stepStartedAt: 1,
      contextRoot: '/tmp',
      options: {},
      error: null,
      startedAt: 1,
      updatedAt: Date.now(),
      ...patch,
    };
    f.sql.prepare('DELETE FROM epic_runs').run();
    f.sql
      .prepare('INSERT INTO epic_runs (id, epic_id, data) VALUES (?, ?, ?)')
      .run(run.id, epic.id, JSON.stringify(run));
  };
  store({});
  const plan = await f.scheduler.plan();
  assert.deepEqual(
    plan.items.map((item) => item.taskId),
    [outside.id],
    'the queue leaves the run’s tasks alone',
  );
  let view = await f.view();
  const only = (id) => {
    const cards = f.find(view, id);
    assert.equal(cards.length, 1, id);
    return cards[0];
  };
  assert.deepEqual(
    [only(working.id).column, only(working.id).waits, only(working.id).sessionId],
    ['running', 'session', mine.id],
  );
  assert.equal(only(working.id).subtask.id, working.subtasks[0]);
  assert.deepEqual([only(waiting.id).column, only(waiting.id).waits], ['task', 'task']);
  assert.equal(only(outside.id).column, 'queue');
  assert.ok(!view.columns.running.some((card) => card.byHand), 'the session of the run is not « à la main »');

  store({ status: 'waiting-validation', error: 'Tour terminé sans clôture de la sous-tâche' });
  view = await f.view();
  assert.deepEqual([only(working.id).column, only(working.id).waits], ['answer', 'you']);
  assert.equal(only(working.id).detail, 'Tour terminé sans clôture de la sous-tâche');
  assert.equal(view.waitingForYou, 1);

  const question = randomUUID();
  f.sql
    .prepare(
      `INSERT INTO task_questions (id, task_id, kind, text, options, status, created_at) VALUES (?, ?, 'question', 'Quel format ?', '[]', 'open', 1)`,
    )
    .run(question, waiting.id);
  store({
    status: 'blocked',
    blockReason: 'question',
    currentTaskId: null,
    currentSubtaskId: null,
    error: 'Attend ta réponse : « Quel format ? »',
  });
  f.sql.prepare('UPDATE task_subtasks SET status = ? WHERE id = ?').run('done', working.subtasks[0]);
  f.sql.prepare('UPDATE task_subtasks SET status = ? WHERE id = ?').run('done', working.subtasks[1]);
  f.db.updateTask(working.id, { status: 'done' });
  view = await f.view();
  const held = only(waiting.id);
  assert.deepEqual([held.column, held.waits, held.questionId], ['answer', 'you', question]);
  assert.match(held.detail, /Attend ta réponse/);
});

test('the view the server computes follows the contract the interface reads', async () => {
  const { parsePipelineView } = await import('../shared/pipeline.ts');
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 5 });
  f.task(owner, { analysis: null });
  f.task(owner, { analysis: 'failed', error: 'Délai dépassé' });
  f.task(owner, { subtasks: ['todo', 'todo'] });
  const asking = f.running(owner, 'waiting');
  f.sql
    .prepare(
      `INSERT INTO task_questions (id, task_id, kind, text, options, status, session_id, created_at) VALUES ('q1', ?, 'session', 'Quel nom ?', '[]', 'open', ?, ?)`,
    )
    .run(asking.id, asking.session.id, Date.now());
  f.session(owner, 'running');
  const view = await f.view();
  assert.deepEqual(parsePipelineView(JSON.parse(JSON.stringify(view))), JSON.parse(JSON.stringify(view)));
  assert.ok(view.columns.queue.length > 0 && view.columns.answer.length > 0 && view.columns.analysis.length > 0);
  const broken = JSON.parse(JSON.stringify(view));
  broken.columns.queue[0].waits = 'personne';
  assert.equal(parsePipelineView(broken), null, 'a card that waits for nobody known is refused');
  assert.equal(parsePipelineView({ ...view, decisions: 'non' }), null);
  assert.equal(parsePipelineView({ ...view, launch: { state: 'on' } }), null);
  assert.equal(parsePipelineView(null), null);
});
