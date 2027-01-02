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
const { buildPipeline, startLabel } = await import('../server/pipeline.ts');
const { parseAutomationSettings } = await import('../shared/types.ts');
const { DEFAULT_PLANNING_SETTINGS } = await import('../shared/scheduler.ts');
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function fixture({ maxSessions = 4, quotaPercent = 90 } = {}) {
  const directory = join(root, `case-${counter++}`);
  mkdirSync(directory, { recursive: true });
  const db = new CerebroDatabase(join(directory, 'db.sqlite'));
  const settings = new SchedulerSettingsStore(join(directory, 'settings'));
  settings.update({ maxSessions, quotaPercent });
  const scheduler = new Scheduler(
    db,
    settings,
    {
      describe: () => null,
      launchOptions: (taskId) => ({ isolateForTask: taskId }),
      readUpdate: async () => ({ answer: { status: 'unchanged' }, head: 'h1', fingerprint: 'f1' }),
    },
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
      waiting = null,
    } = {},
  ) => {
    const created = db.createTask(owner.id, text, null);
    if (analysis !== null)
      sql
        .prepare(
          `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, error, waiting, created_at) VALUES (?, ?, 'created', ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          created.id,
          analysis,
          analysis === 'done' ? verdict : null,
          error,
          waiting === null ? null : JSON.stringify(waiting),
          Date.now(),
        );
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

test('[SPEC-PL-2] [SPEC-PL-10] a queued analysis held by the quota says why on its card and over the column', async () => {
  const { parsePipelineView } = await import('../shared/pipeline.ts');
  const f = fixture();
  const owner = f.project();
  const waiting = { kind: 'quota', name: 'claude 2', percent: 91, cap: 90 };
  const held = f.task(owner, { analysis: 'queued', waiting });
  const plain = f.task(owner, { analysis: 'queued' });
  const running = f.task(owner, { analysis: 'running', waiting });
  const view = await f.view();
  const detail = (task) => f.find(view, task.id).find((c) => c.column === 'analysis').detail;
  assert.equal(detail(held), 'En attente : quota 91 %');
  assert.equal(detail(plain), 'Analyse en file', 'no reason known: the card keeps saying what it said');
  assert.equal(detail(running), 'Analyse en cours', 'an analysis at work waits for nothing');
  assert.deepEqual(view.analysisWaiting, waiting);
  assert.equal(parsePipelineView(JSON.parse(JSON.stringify(view)))?.analysisWaiting?.percent, 91);

  const quiet = fixture();
  quiet.task(quiet.project(), { analysis: 'queued' });
  assert.equal((await quiet.view()).analysisWaiting, null);
  // An older machine sends no such field: its view is still read.
  const { analysisWaiting: _left, ...older } = JSON.parse(JSON.stringify(await quiet.view()));
  assert.notEqual(parsePipelineView(older), null);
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
  const cut = f.running(owner, 'idle');
  f.db.updateSession(cut.session.id, { attentionReason: 'Arrêt sur erreur : 400 faux refus' });
  const failed = f.running(owner, 'exited', {
    runStatus: 'failed',
    reason: 'Sous-tâche 1 : session sortie avec le code 3',
  });
  const again = f.running(owner, 'running', { runStatus: 'failed', reason: 'Suppression refusée' });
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
  assert.equal(only(cut).detail, 'Arrêt sur erreur : 400 faux refus');
  assert.deepEqual([only(failed).column, only(failed).waits], ['answer', 'you']);
  assert.match(only(failed).detail, /code 3/);
  // Its owner answered the session of a failed run: it asks nothing while it works.
  assert.deepEqual([only(again).column, only(again).waits], ['running', 'session']);
  assert.doesNotMatch(only(again).detail, /refusée/);
  // The list, the Carte and the inspector read the same reason from the task ([SPEC-PL-7]).
  const told = (task) => f.db.withTriage([f.db.getTask(task.id)])[0].failedRun;
  assert.deepEqual([told(failed)?.reason, told(working)], [only(failed).detail, null]);
  assert.deepEqual([only(toRead).column, only(toRead).detail], ['validate', 'Relecture demandée']);
  assert.equal(view.waitingForYou, 5, 'asking, dialog, ended, cut, failed: what is to validate has its own count');
  assert.deepEqual(
    [only(working).label, only(again).label].filter((name) => !view.nextPlace.includes(name)),
    [],
    'both sessions at work hold a place',
  );
});

test('what the owner can settle now has a card; an action too early waits with its task; a finished task asks nothing', async () => {
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 9 });
  const ask = (id, task, kind, subtask = null) => {
    f.sql
      .prepare(
        `INSERT INTO task_questions (id, task_id, kind, text, options, status, created_at) VALUES (?, ?, ?, ?, '[]', 'open', ?)`,
      )
      .run(id, task.id, kind, `Texte ${id}`, Date.now());
    if (subtask !== null) need(subtask, 'question', id);
  };
  const need = (subtask, kind, ref) =>
    f.sql.prepare('INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES (?, ?, ?)').run(subtask, kind, ref);
  const upstream = f.task(owner, { text: 'Amont' });
  const early = f.task(owner, { subtasks: ['todo', 'todo'] });
  need(early.subtasks[1], 'subtask', early.subtasks[0]);
  ask('q-early', early, 'action', early.subtasks[1]);
  f.db.updateTask(early.id, { dependsOn: [upstream.id] });
  const finished = f.task(owner);
  ask('q-done', finished, 'action', finished.subtasks[0]);
  f.db.updateTask(finished.id, { status: 'done' });
  const working = f.running(owner, 'running');
  ask('q-now', working, 'question');

  const view = await f.view();
  const columns = (task) => f.find(view, task.id).map((card) => card.column);
  assert.deepEqual(columns(early), ['task']);
  assert.deepEqual(columns(working).sort(), ['answer', 'running'], 'its session works, its question still shows');
  assert.deepEqual(view.decisions.map((entry) => entry.question.id).sort(), ['q-early', 'q-now']);
  assert.deepEqual(
    view.decisions.find((entry) => entry.question.id === 'q-early').after.map((step) => step.label),
    [upstream.id.slice(0, 4), `${early.id.slice(0, 4)}·1`],
  );
  assert.equal(view.waitingForYou, 1);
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
  const f = fixture({ maxSessions: 4, quotaPercent: 72.5 });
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
  assert.equal(view.places.quotaPercent, 72.5, 'the quota ceiling of scheduler.json');
  const { parsePipelineView } = await import('../shared/pipeline.ts');
  assert.equal(parsePipelineView(view).places.quotaPercent, 72.5, 'the contract keeps it');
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

/** Tomorrow at 18:30, local time: never the day of the test, whatever the hour it runs at. */
const tomorrow = () => {
  const day = new Date();
  day.setDate(day.getDate() + 1);
  day.setHours(18, 30, 0, 0);
  return day.getTime();
};
const tomorrowLabel = () => {
  const day = new Date(tomorrow());
  return `${String(day.getDate()).padStart(2, '0')}/${String(day.getMonth() + 1).padStart(2, '0')} à 18:30`;
};

test('an hour is « 18:30 » today and « 23/12 à 18:30 » another day, in local time [SPEC-PL-10]', () => {
  const at = (day, hour, minute) => new Date(2026, 11, day, hour, minute).getTime();
  assert.equal(startLabel(at(22, 18, 30), at(22, 8, 0)), '18:30');
  assert.equal(startLabel(at(22, 9, 5), at(22, 23, 59)), '09:05', 'an hour of today that is past is still « today »');
  assert.equal(startLabel(at(23, 18, 30), at(22, 8, 0)), '23/12 à 18:30');
  assert.equal(startLabel(at(5, 9, 5), at(22, 8, 0)), '05/12 à 09:05');
});

test('an epic given to a session at an hour has a card per sub-task in « En file », without rank, and its tasks leave the queue [SPEC-PL-10] [SPEC-AG-11]', async () => {
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 5 });
  const other = f.project('Beta', { parallel: 5 });
  const epic = f.db.createEpic(owner.id, 'Poser les étagères', '', null);
  const first = f.task(owner, { subtasks: ['todo', 'todo'], text: 'Tracer' });
  const second = f.task(owner, { subtasks: ['todo'], text: 'Percer' });
  const bare = f.task(owner, { analysis: null, subtasks: [], text: 'Poncer' });
  const outside = f.task(owner, { text: 'Hors epic' });
  for (const made of [first, second, bare]) f.db.updateTask(made.id, { epicId: epic.id });
  f.db.updateTask(second.id, { dependsOn: [first.id] });
  f.db.updateTask(bare.id, { dependsOn: [second.id] });
  // A command task of the epic is a step of the run, not a sub-task of a session: it has no card here.
  const step = f.db.createTask(owner.id, 'Compiler', null);
  f.sql
    .prepare('UPDATE tasks SET execution = ?, epic_id = ? WHERE id = ?')
    .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'manual' }), epic.id, step.id);
  const imposed = f.session(owner, 'idle');
  const store = f.scheduler.agenda.store;
  const planned = store.createItem({
    kind: 'epic',
    projectId: null,
    taskId: null,
    epicId: epic.id,
    title: '',
    instructions: '',
    recurrence: { kind: 'once', at: tomorrow() },
    maxMinutes: null,
    execution: { type: 'imposed-session', sessionId: imposed.id },
    guards: {},
    enabled: true,
  });
  const view = await f.view();
  const cards = view.columns.queue;
  assert.deepEqual(
    cards.map((card) => [card.taskId, card.rank]),
    [
      [outside.id, 1],
      [first.id, null],
      [first.id, null],
      [second.id, null],
      [bare.id, null],
    ],
    'the task outside the epic keeps rank 1: the epic’s tasks do not take a rank, nor a card of the queue each',
  );
  const label = (card) => card.label;
  assert.deepEqual(cards.slice(1).map(label), [
    `${first.id.slice(0, 4)}·1`,
    `${first.id.slice(0, 4)}·2`,
    second.id.slice(0, 4),
    bare.id.slice(0, 4),
  ]);
  assert.deepEqual(
    cards.slice(1).map((card) => card.detail),
    [
      `${tomorrowLabel()} · 1re de la session de l’epic`,
      `après ${first.id.slice(0, 4)}·1`,
      `après ${first.id.slice(0, 4)}·2`,
      `après ${second.id.slice(0, 4)}`,
    ],
  );
  assert.deepEqual(
    cards.slice(1).map((card) => card.waits),
    ['window', 'task', 'task', 'task'],
  );
  assert.deepEqual(
    cards.slice(1).map((card) => (card.subtask === null ? null : [card.subtask.position, card.subtask.total])),
    [[1, 2], [2, 2], [1, 1], null],
  );
  assert.equal(f.find(view, step.id).length, 0);
  assert.equal(new Set(cards.map((card) => card.key)).size, cards.length, 'the keys stay distinct');
  assert.ok(cards.slice(1).every((card) => card.at === tomorrow() && card.sessionId === null && card.runId === null));
  assert.equal(f.find(view, outside.id).length, 1);

  // Another project does not see it; a sub-task that is done is not listed; an item turned off is not listed.
  assert.deepEqual((await f.view(other.id)).columns.queue, []);
  f.sql.prepare('UPDATE task_subtasks SET status = ? WHERE id = ?').run('done', first.subtasks[0]);
  const progressed = await f.view();
  assert.deepEqual(progressed.columns.queue.slice(1).map(label), [
    `${first.id.slice(0, 4)}·2`,
    second.id.slice(0, 4),
    bare.id.slice(0, 4),
  ]);
  assert.equal(progressed.columns.queue[1].detail, `${tomorrowLabel()} · 1re de la session de l’epic`);
  store.updateItem(planned.id, { enabled: false });
  const off = await f.view();
  assert.deepEqual(
    off.columns.queue.map((card) => card.rank),
    [1, 2],
    'the tasks that the queue can start are back in it, with ranks',
  );
  assert.deepEqual(new Set(off.columns.queue.map((card) => card.taskId)), new Set([outside.id, first.id]));
});

test('an epic whose hour is reached shows why it waits, and one that cannot start says so on its first card [SPEC-PL-10]', async () => {
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 5 });
  const epic = f.db.createEpic(owner.id, 'Un epic', '', null);
  const only = f.task(owner, { subtasks: ['todo'] });
  f.db.updateTask(only.id, { epicId: epic.id });
  const imposed = f.session(owner, 'running');
  const store = f.scheduler.agenda.store;
  const at = Date.now() - 60_000;
  const planned = store.createItem(
    {
      kind: 'epic',
      projectId: null,
      taskId: null,
      epicId: epic.id,
      title: '',
      instructions: '',
      recurrence: { kind: 'once', at },
      maxMinutes: null,
      execution: { type: 'imposed-session', sessionId: imposed.id },
      guards: {},
      enabled: true,
    },
    at - 3_600_000,
  );
  const run = store.insertRun({
    itemId: planned.id,
    dueAt: at,
    originalDueAt: at,
    status: 'pending',
    reason: 'Attend la fin du tour de la session imposée',
  });
  let card = (await f.view()).columns.queue[0];
  assert.deepEqual([card.waits, card.rank], ['session', null]);
  assert.match(card.detail, /1re de la session de l’epic · Attend la fin du tour de la session imposée$/);
  store.updateRun(run.id, { status: 'waiting-place', reason: 'Plafond de sessions atteint (4/4)' });
  card = (await f.view()).columns.queue[0];
  assert.deepEqual(card.waits, 'place');
  assert.match(card.detail, /· Plafond de sessions atteint \(4\/4\)$/);

  // Two tasks that wait for each other: the run would refuse the epic, the first card says so (the screen still loads).
  const loop = f.task(owner, { subtasks: ['todo'] });
  f.db.updateTask(loop.id, { epicId: epic.id, dependsOn: [only.id] });
  f.db.updateTask(only.id, { dependsOn: [loop.id] });
  const stuck = await f.view();
  assert.equal(stuck.columns.queue.length, 2);
  assert.deepEqual([stuck.columns.queue[0].waits, stuck.columns.queue[1].waits], ['you', 'task']);
  assert.match(stuck.columns.queue[0].detail, /1re de la session de l’epic · Cycle de dépendances\.$/);
});

test('a task of a planned epic that already has a run or a session gets no card of the epic [SPEC-PL-10]', async () => {
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 5 });
  const epic = f.db.createEpic(owner.id, 'Un epic', '', null);
  const going = f.running(owner, 'running');
  const free = f.task(owner, { subtasks: ['todo'] });
  // A run that has no session yet, a session that has no run, a task the owner took over: no card of the epic either.
  const launching = f.task(owner, { subtasks: ['todo'] });
  f.sql
    .prepare(
      `INSERT INTO task_runs (id, task_id, status, review, reason, started_at, updated_at) VALUES (?, ?, 'launching', 0, NULL, ?, ?)`,
    )
    .run(randomUUID(), launching.id, Date.now(), Date.now());
  const attached = f.task(owner, { subtasks: ['todo'] });
  f.db.updateTask(attached.id, { sessionId: f.session(owner, 'idle').id });
  const manual = f.task(owner, { subtasks: ['todo'] });
  f.db.updateTask(manual.id, { automation: 'manual' });
  for (const made of [going, free, launching, attached, manual]) f.db.updateTask(made.id, { epicId: epic.id });
  const imposed = f.session(owner, 'idle');
  f.scheduler.agenda.store.createItem({
    kind: 'epic',
    projectId: null,
    taskId: null,
    epicId: epic.id,
    title: '',
    instructions: '',
    recurrence: { kind: 'once', at: tomorrow() },
    maxMinutes: null,
    execution: { type: 'imposed-session', sessionId: imposed.id },
    guards: {},
    enabled: true,
  });
  const view = await f.view();
  assert.deepEqual(
    view.columns.queue.map((card) => card.taskId),
    [free.id],
    'the others are not listed as sub-tasks to come',
  );
  assert.equal(f.find(view, manual.id).length, 0, 'a task the owner took over is not in the pipeline at all');
  assert.equal(f.find(view, going.id).length, 1, 'the task at work has its card of the run, and that one only');
  assert.equal(f.find(view, going.id)[0].column, 'running');
});

test('a command task planned at an hour has a card in « En file » that says so, until the hour; a recurring one says its next hour [SPEC-PL-10]', async () => {
  const f = fixture();
  const owner = f.project('Alpha', { parallel: 5 });
  const make = (text) => {
    const created = f.db.createTask(owner.id, text, null);
    f.sql
      .prepare('UPDATE tasks SET execution = ? WHERE id = ?')
      .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'manual' }), created.id);
    return created;
  };
  const backup = make('Sauvegarder la base');
  const nightly = make('Nettoyer le cache');
  const unplanned = make('Sans heure');
  const finished = make('Déjà faite');
  f.db.updateTask(finished.id, { status: 'done' });
  const store = f.scheduler.agenda.store;
  const plan = (task, recurrence) =>
    store.createItem({
      kind: 'task',
      projectId: null,
      taskId: task.id,
      epicId: null,
      title: '',
      instructions: '',
      recurrence,
      maxMinutes: null,
      execution: { type: 'backlog' },
      guards: {},
      enabled: true,
    });
  plan(backup, { kind: 'once', at: tomorrow() });
  plan(nightly, { kind: 'daily', time: '03:00', end: null });
  plan(finished, { kind: 'once', at: tomorrow() });
  const view = await f.view();
  const cards = view.columns.queue;
  // The cards are in the order of their hour: the next 03:00 comes before tomorrow evening.
  assert.deepEqual(
    cards.map((card) => [card.taskId, card.rank, card.waits, card.label]),
    [
      [nightly.id, null, 'window', nightly.id.slice(0, 4)],
      [backup.id, null, 'window', backup.id.slice(0, 4)],
    ],
  );
  assert.match(cards[0].detail, /^(\d\d\/\d\d à )?03:00 · commande$/);
  assert.equal(cards[1].detail, `${tomorrowLabel()} · commande`);
  assert.equal(cards[1].key, `${backup.id}:planned`);
  assert.equal(cards[1].title, 'Sauvegarder la base');
  assert.equal(f.find(view, unplanned.id).length, 0);
  assert.equal(f.find(view, finished.id).length, 0, 'a task that is done leaves the queue');
  assert.deepEqual((await f.view('inconnu-hors-portee')).columns.queue, []);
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

test('« Dernières analyses »: what each finished analysis found, newest first, only the tasks of the scope', async () => {
  const { analysisLine } = await import('../server/pipeline.ts');
  const f = fixture();
  const alpha = f.project('Alpha');
  const beta = f.project('Beta');
  const insert = (owner, over) => {
    const made = f.task(owner, { analysis: null });
    f.sql
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, confidence, result, error, created_at, finished_at)
         VALUES (?, ?, 'created', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        made.id,
        over.status ?? 'done',
        over.confidence ?? null,
        over.result ?? null,
        over.error ?? null,
        over.at,
        over.at,
      );
    return made;
  };
  const dependency = randomUUID();
  const none = insert(alpha, { at: 1_000, confidence: 0.95 });
  const split = insert(alpha, {
    at: 3_000,
    confidence: 0.8,
    result: JSON.stringify({ dependsOn: [dependency], subtasks: [{}, {}, {}], questions: [{}] }),
  });
  const failed = insert(alpha, { at: 2_000, status: 'failed', error: 'Délai dépassé' });
  const elsewhere = insert(beta, { at: 4_000 });
  f.task(alpha, { analysis: 'running' });
  f.task(alpha, { analysis: 'queued' });
  f.task(alpha, { analysis: 'obsolete' });
  const lines = (await f.view('' + alpha.id)).recentAnalyses;
  assert.deepEqual(
    lines.map((line) => [line.label, line.at, line.text]),
    [
      [split.id.slice(0, 4), 3_000, `attend ${dependency.slice(0, 4)} · 3 sous-tâches · 1 question · 0,80`],
      [failed.id.slice(0, 4), 2_000, 'échec : Délai dépassé'],
      [none.id.slice(0, 4), 1_000, 'aucun prérequis · 0,95'],
    ],
    'an analysis that is running, queued or replaced is not listed, nor a task of another project',
  );
  assert.ok(!lines.some((line) => line.label === elsewhere.id.slice(0, 4)));
  assert.equal((await f.view()).recentAnalyses.length, 4, 'in « Tous » every project is listed');
  for (let index = 0; index < 15; index++) insert(alpha, { at: 10_000 + index });
  const long = (await f.view()).recentAnalyses;
  assert.equal(long.length, 12, 'the screen keeps the twelve latest');
  assert.equal(long[0].at, 10_014);
  assert.equal(
    analysisLine({ status: 'done', error: null, confidence: 0.9, result: 'pas du JSON' }),
    'aucun prérequis · 0,90',
  );
  assert.equal(
    analysisLine({ status: 'failed', error: null, confidence: null, result: null }),
    'échec : raison inconnue',
  );
  assert.equal(
    analysisLine({ status: 'done', error: null, confidence: null, result: JSON.stringify({ subtasks: [{}] }) }),
    'aucun prérequis',
    'a single sub-task is not worth saying',
  );
  assert.equal(
    analysisLine({ status: 'done', error: null, confidence: null, result: JSON.stringify({ questions: [{}, {}] }) }),
    '2 questions',
  );
});

test('« Répondues aujourd’hui »: the questions answered since midnight, with the answer, newest first', async () => {
  const f = fixture();
  const owner = f.project('Alpha');
  const other = f.project('Beta');
  const asked = f.task(owner, { analysis: null });
  const away = f.task(other, { analysis: null });
  const now = Date.now();
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const insert = (taskId, id, text, answer, answeredAt, status = 'answered') =>
    f.sql
      .prepare(
        `INSERT INTO task_questions (id, task_id, kind, text, options, status, answer, created_at, answered_at)
         VALUES (?, ?, 'question', ?, '[]', ?, ?, ?, ?)`,
      )
      .run(id, taskId, text, status, answer, midnight - 1_000, answeredAt);
  insert(asked.id, 'old', 'Hier ?', 'Oui', midnight - 60_000);
  insert(asked.id, 'a', 'Quel jour ?', 'Samedi matin', now - 120_000);
  insert(asked.id, 'b', 'Quelle heure ?', 'À 9 h', now - 60_000);
  insert(asked.id, 'open', 'Encore ?', null, null, 'open');
  insert(away.id, 'c', 'Autre projet ?', 'Oui', now - 30_000);
  const lines = (await f.view(owner.id)).answeredToday;
  assert.deepEqual(
    lines.map((line) => [line.label, line.text]),
    [
      [asked.id.slice(0, 4), 'À 9 h · Quelle heure ?'],
      [asked.id.slice(0, 4), 'Samedi matin · Quel jour ?'],
    ],
    'yesterday, the open question and the other project are left out',
  );
  assert.equal((await f.view()).answeredToday.length, 3);
});

test('a running card says which agent works, with which model, since when, and how far the task is', async () => {
  const f = fixture();
  const owner = f.project('Alpha');
  const made = f.running(owner, 'running');
  f.sql.prepare('UPDATE sessions SET model = ?, created_at = ? WHERE id = ?').run('Opus 5.5', 123_456, made.session.id);
  const extra = (status) =>
    f.sql
      .prepare(
        `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
         VALUES (?, ?, ?, 'Suite', '', 'Fait', 0.9, ?, 1, 1)`,
      )
      .run(randomUUID(), made.id, status === 'done' ? 2 : status === 'cancelled' ? 3 : 4, status);
  extra('done');
  extra('cancelled');
  extra('todo');
  const [running] = (await f.view()).columns.running.filter((card) => card.taskId === made.id);
  assert.equal(running.agent, 'claude');
  assert.equal(running.model, 'Opus 5.5');
  assert.equal(running.at, 123_456, 'the time is the start of the session');
  assert.deepEqual(running.progress, { done: 1, total: 3 }, 'the cancelled sub-task is not counted');
  const alone = f.running(owner, 'running');
  const [single] = (await f.view()).columns.running.filter((card) => card.taskId === alone.id);
  assert.equal(single.progress ?? null, null, 'a task of one sub-task shows no progress');
});

test('an older machine that sends no history is still read: the new fields are optional', async () => {
  const { parsePipelineView } = await import('../shared/pipeline.ts');
  const f = fixture();
  f.task(f.project('Alpha'), { subtasks: ['todo'] });
  const view = JSON.parse(JSON.stringify(await f.view()));
  delete view.recentAnalyses;
  delete view.answeredToday;
  assert.ok(parsePipelineView(view) !== null);
  assert.equal(
    parsePipelineView({ ...view, recentAnalyses: [{ at: 1, label: 'a' }] }),
    null,
    'a malformed line is refused',
  );
  assert.equal(parsePipelineView({ ...view, answeredToday: 'non' }), null);
  const card = view.columns.queue[0];
  assert.ok(card !== undefined, 'the fixture has a card to carry the new fields');
  const withCard = (extra) => ({ ...view, columns: { ...view.columns, running: [{ ...card, ...extra }] } });
  assert.ok(parsePipelineView(withCard({ agent: 'claude', model: null, progress: { done: 1, total: 3 } })) !== null);
  assert.equal(parsePipelineView(withCard({ progress: { done: 1 } })), null, 'a progress without total is refused');
  assert.equal(parsePipelineView(withCard({ agent: 4 })), null);
});

test('[SPEC-PL-7] [SPEC-PL-10] the card of a task held by the update of its copy says why, and whose turn it is', async () => {
  const { parsePipelineView } = await import('../shared/pipeline.ts');
  const f = fixture();
  const owner = f.project();
  const made = f.task(owner, { subtasks: ['done', 'todo', 'todo'] });
  const run = f.scheduler.runs.start(made.id, false);
  f.db.updateTask(made.id, { status: 'started' });
  const resolver = f.session(owner, 'running');
  const card = async (copyUpdate, reason = 'la raison') => {
    f.scheduler.runs.update(run.id, { status: 'active', copyUpdate, reason });
    const view = await f.view();
    assert.notEqual(parsePipelineView(JSON.parse(JSON.stringify(view))), null);
    const cards = f.find(view, made.id).filter((entry) => !entry.optional);
    assert.equal(cards.length, 1);
    const [{ column, waits, detail, sessionId, subtask }] = cards;
    assert.equal(subtask.position, 2, 'the sub-task that waits');
    return { place: [column, waits, detail], sessionId, view, update: cards[0].copyUpdate };
  };
  const conflict = (resolution) => ({ status: 'conflict', head: 'h1', ...(resolution ? { resolution } : {}) });
  const launched = conflict({ status: 'launched', sessionId: resolver.id });
  const blocked = (kind) => ({ status: 'blocked', kind, head: 'h1', fingerprint: 'f1' });

  const working = await card(launched);
  assert.deepEqual(working.place, ['running', 'session', 'Conflits en cours de résolution']);
  assert.equal(working.sessionId, resolver.id);
  assert.equal(working.view.columns.running.length, 1, 'its session has no card of its own');
  assert.equal(working.view.waitingForYou, 0);
  assert.deepEqual((await card(conflict({ status: 'launching' }))).place, working.place);

  const turn = async (fields) => {
    f.db.updateSession(resolver.id, fields);
    const { place, view } = await card(launched);
    assert.deepEqual(place.slice(0, 2), ['answer', 'you']);
    assert.equal(view.waitingForYou, 1);
    return place[2];
  };
  assert.match(await turn({ status: 'waiting' }), /^À toi : « Session » attend ta réponse/);
  assert.match(
    await turn({ status: 'idle' }),
    /^À toi : relis la résolution des conflits, puis termine la mise à jour/,
  );
  assert.match(
    await turn({ status: 'idle', attentionReason: 'Arrêt sur erreur : 400' }),
    /^À toi : .* s’est arrêtée \(Arrêt sur erreur : 400\)/,
  );
  assert.match(await turn({ status: 'exited' }), /^À toi : .* est fermée/);
  assert.deepEqual((await card(conflict({ status: 'failed' }), 'Lancement impossible')).place, [
    'answer',
    'you',
    'À toi : Lancement impossible',
  ]);

  for (const kind of [
    'missing',
    'target',
    'starting-content',
    'copy-dirty',
    'operation',
    'unfinished',
    'git',
    'abandoned',
  ]) {
    const held = await card(blocked(kind));
    assert.deepEqual(held.place, ['answer', 'you', 'la raison']);
    assert.deepEqual(held.update, { state: 'blocked', kind, reason: 'la raison' });
  }

  // Nothing is expected from the owner: the update goes on by itself.
  assert.deepEqual((await card({ status: 'running' })).place, ['queue', 'none', 'la raison']);
  assert.deepEqual((await card(blocked('busy'))).place, ['queue', 'session', 'la raison']);
  assert.deepEqual((await card(conflict())).place, ['queue', 'none', 'la raison']);
  f.settings.update({ suspended: true });
  assert.deepEqual((await card(conflict())).place, ['queue', 'suspended', 'Planificateur suspendu · la raison']);
  const free = await card(null, null);
  assert.deepEqual([free.place[2], free.update], ['Planificateur suspendu', undefined], 'the queue says the rest');
});
