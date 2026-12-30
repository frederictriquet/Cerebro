import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { syncBuiltinESMExports } from 'node:module';

// [SPEC-PL-6] [SPEC-PL-7] [SPEC-PL-10] [SPEC-PL-12] The gestures of the Pipeline screen: the view, the order of the
// queue, « Classer », « Modifier » the splitting, « Ré-analyser » over an edited one.
const root = mkdtempSync(join(tmpdir(), 'cerebro-pipeline-actions-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { TaskAnalysisStore, taskVersion } = await import('../server/task-analysis-store.ts');
const { parseAnalysisResult } = await import('../shared/analysis.ts');
const { parseAutomationSettings } = await import('../shared/types.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

async function serve(t) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dataDir, `cerebro.db${suffix}`), { force: true });
  const app = await buildServer();
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const send = (method, url, payload) => app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
  const project = db.createProject('Alpha', root);
  db.setProjectAutomationSettings(project.id, parseAutomationSettings({ launch: 'validated', threshold: 0.9 }));
  let clock = 1_000;
  /** A ready task: analyzed, validated, `statuses` for its sub-tasks. */
  const ready = (statuses = ['todo'], text = 'Faire le travail') => {
    const task = db.createTask(project.id, text, null);
    db.connection
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at) VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
      )
      .run(randomUUID(), task.id);
    const subtasks = statuses.map((status, index) => {
      const id = randomUUID();
      db.connection
        .prepare(
          `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'Détail', 'Critère', 0.95, ?, 1, 1)`,
        )
        .run(id, task.id, index + 1, `Étape ${index + 1}`, status);
      return id;
    });
    db.updateTask(task.id, { validatedAt: 1 });
    db.connection.prepare('UPDATE tasks SET created_at = ? WHERE id = ?').run(clock++, task.id);
    return { id: task.id, subtasks };
  };
  const queue = async () => (await send('GET', '/api/pipeline')).json().columns.queue.map((card) => card.taskId);
  return { app, db, send, project, ready, queue };
}

test('GET /api/pipeline serves the columns, narrows to a project and refuses an unknown one', async (t) => {
  const { send, project, ready } = await serve(t);
  const task = ready();
  const view = (await send('GET', '/api/pipeline')).json();
  assert.deepEqual(Object.keys(view.columns), ['analysis', 'answer', 'task', 'queue', 'running', 'validate', 'done']);
  assert.equal(view.columns.queue[0].taskId, task.id);
  assert.equal(view.launch.state, 'on');
  assert.equal(view.places.machine.max, 4);
  const narrowed = (await send('GET', `/api/pipeline?projectId=${project.id}`)).json();
  assert.equal(narrowed.columns.queue.length, 1);
  assert.equal((await send('GET', '/api/pipeline?projectId=inconnu')).statusCode, 404);
});

test('dragging a card freezes the order shown up to its new place and puts it there', async (t) => {
  const { send, ready, queue, db } = await serve(t);
  const [first, second, third, fourth] = [ready(), ready(), ready(), ready()].map((task) => task.id);
  assert.deepEqual(await queue(), [first, second, third, fourth], 'oldest first');
  const moved = await send('POST', `/api/tasks/${third}/queue`, { before: second });
  assert.equal(moved.statusCode, 200);
  assert.deepEqual(moved.json().order, [first, third, second, fourth]);
  assert.deepEqual(await queue(), [first, third, second, fourth]);
  assert.deepEqual(
    [first, third, second, fourth].map((id) => db.getTask(id).queueRank),
    [1, 2, null, null],
  );
  assert.equal((await send('POST', `/api/tasks/${first}/queue`, { before: null })).statusCode, 200);
  assert.deepEqual(await queue(), [third, second, fourth, first], 'null: at the end');
  assert.deepEqual(
    [third, second, fourth, first].map((id) => db.getTask(id).queueRank).map((rank) => rank !== null),
    [true, true, true, true],
  );
  // What was ranked further down stays after the card, in its order.
  await send('POST', `/api/tasks/${fourth}/queue`, { before: third });
  assert.deepEqual(await queue(), [fourth, third, second, first]);
});

test('the queue refuses a task or a target that is not in it, and a body that is not an id', async (t) => {
  const { send, ready, db, project } = await serve(t);
  const inQueue = ready().id;
  const done = db.createTask(project.id, 'Autre', null);
  assert.equal((await send('POST', `/api/tasks/${done.id}/queue`, { before: inQueue })).statusCode, 409);
  assert.equal((await send('POST', `/api/tasks/${inQueue}/queue`, { before: done.id })).statusCode, 409);
  assert.equal((await send('POST', `/api/tasks/${inQueue}/queue`, { before: 5 })).statusCode, 400);
  assert.equal((await send('POST', `/api/tasks/${inQueue}/queue`, {})).statusCode, 400);
  assert.equal((await send('POST', '/api/tasks/inconnue/queue', { before: null })).statusCode, 404);
});

test('« Classer » sets an optional review aside, once', async (t) => {
  const { send, ready, db } = await serve(t);
  const task = ready(['done', 'todo']);
  assert.equal((await send('POST', `/api/subtasks/${task.subtasks[1]}/dismiss-review`)).statusCode, 409, 'not done');
  assert.equal((await send('POST', `/api/subtasks/${task.subtasks[0]}/dismiss-review`)).statusCode, 200);
  assert.notEqual(
    db.connection.prepare('SELECT review_dismissed_at AS at FROM task_subtasks WHERE id = ?').get(task.subtasks[0]).at,
    null,
  );
  assert.equal((await send('POST', `/api/subtasks/${task.subtasks[0]}/dismiss-review`)).statusCode, 409);
  assert.equal((await send('POST', '/api/subtasks/inconnue/dismiss-review')).statusCode, 404);
});

test('« Tout classer » sets the reviews it names aside together, and passes over one already gone', async (t) => {
  const { send, ready, db } = await serve(t);
  const [first, second] = [ready(['done', 'done', 'todo']), ready(['done'])];
  const at = (id) =>
    db.connection.prepare('SELECT review_dismissed_at AS at FROM task_subtasks WHERE id = ?').get(id).at;
  await send('POST', `/api/subtasks/${first.subtasks[0]}/dismiss-review`);
  const before = at(first.subtasks[0]);
  const ids = [...first.subtasks, 'inconnue'];
  const answer = await send('POST', '/api/subtasks/dismiss-reviews', { ids });
  assert.deepEqual([answer.statusCode, answer.json()], [200, { dismissed: 1 }]);
  assert.equal(at(first.subtasks[0]), before);
  assert.notEqual(at(first.subtasks[1]), null);
  assert.equal(at(first.subtasks[2]), null, 'not finished');
  assert.equal(at(second.subtasks[0]), null, 'not named: it ended after the click');
  for (const body of [{}, { ids: [] }, { ids: [5] }, { ids: 'x' }])
    assert.equal((await send('POST', '/api/subtasks/dismiss-reviews', body)).statusCode, 400);
});

test('« Modifier » rewrites, reorders, adds and cancels the sub-tasks still to do, and nothing else', async (t) => {
  const { send, ready, db } = await serve(t);
  const task = ready(['done', 'todo', 'todo', 'in_progress']);
  const rows = () =>
    db.connection
      .prepare(
        'SELECT id, position, title, detail, done_criterion, status, confidence FROM task_subtasks WHERE task_id = ? ORDER BY position',
      )
      .all(task.id);
  const [done, one, two] = task.subtasks;
  const edited = await send('PUT', `/api/tasks/${task.id}/subtasks`, {
    subtasks: [
      { id: two, title: 'Deuxième d’abord', detail: 'Nouveau détail', doneCriterion: 'Nouveau critère' },
      { title: 'Ajoutée', detail: '', doneCriterion: 'Fait' },
    ],
  });
  assert.equal(edited.statusCode, 200);
  const after = rows();
  const byId = Object.fromEntries(after.map((row) => [row.id, row]));
  assert.equal(byId[done].status, 'done');
  assert.equal(byId[task.subtasks[3]].status, 'in_progress', 'a sub-task at work is not touched');
  assert.equal(byId[one].status, 'cancelled', 'left out: cancelled');
  assert.equal(byId[two].title, 'Deuxième d’abord');
  assert.equal(byId[two].detail, 'Nouveau détail');
  assert.equal(byId[two].done_criterion, 'Nouveau critère');
  assert.equal(byId[two].confidence, 1);
  const added = after.find((row) => row.title === 'Ajoutée');
  assert.equal(added.status, 'todo');
  assert.ok(byId[two].position < added.position, 'the order of the list');
  assert.equal(new Set(after.map((row) => row.position)).size, after.length, 'positions stay unique');
  assert.notEqual(db.getTask(task.id).subtasksEditedAt, null);
  assert.match(db.listTaskEvents(task.id).at(-1).text, /Découpage modifié à la main/);
});

test('« Modifier » refuses a sub-task that started, a task that is not there and a body that does not fit', async (t) => {
  const { send, ready } = await serve(t);
  const task = ready(['in_progress', 'todo']);
  const url = `/api/tasks/${task.id}/subtasks`;
  const started = await send('PUT', url, {
    subtasks: [{ id: task.subtasks[0], title: 'Trop tard', doneCriterion: '' }],
  });
  assert.equal(started.statusCode, 409);
  assert.match(started.json().error, /déjà partie/);
  assert.equal((await send('PUT', url, { subtasks: [{ id: 'étrangère', title: 'x' }] })).statusCode, 404);
  assert.equal((await send('PUT', url, { subtasks: [{ title: '  ' }] })).statusCode, 400);
  assert.equal((await send('PUT', url, { subtasks: 'non' })).statusCode, 400);
  assert.equal((await send('PUT', url, { subtasks: [{ title: 'x'.repeat(201) }] })).statusCode, 400);
  assert.equal(
    (
      await send('PUT', url, {
        subtasks: [
          { id: task.subtasks[1], title: 'a' },
          { id: task.subtasks[1], title: 'b' },
        ],
      })
    ).statusCode,
    400,
  );
  assert.equal((await send('PUT', '/api/tasks/inconnue/subtasks', { subtasks: [] })).statusCode, 404);
});

test('an analysis applied to an edited splitting keeps it and brings its questions and dependencies only', async (t) => {
  const { send, ready, db } = await serve(t);
  const task = ready(['todo', 'todo']);
  await send('PUT', `/api/tasks/${task.id}/subtasks`, {
    subtasks: [
      { id: task.subtasks[0], title: 'Ma première', doneCriterion: 'Fait' },
      { id: task.subtasks[1], title: 'Ma seconde', doneCriterion: 'Fait' },
    ],
  });
  const store = new TaskAnalysisStore(db);
  const analysis = store.enqueue(task.id, 'manual');
  store.start(analysis.id, {
    version: taskVersion(db.getTask(task.id).text),
    agent: 'claude',
    model: null,
    effort: null,
  });
  const result = parseAnalysisResult({
    verdict: 'human',
    confidence: 0.5,
    reasons: [],
    files: [],
    subtasks: [
      {
        key: 'a',
        title: 'Autre découpage',
        detail: '',
        doneCriterion: 'Fait',
        confidence: 0.4,
        after: [],
        questions: ['q'],
      },
      {
        key: 'b',
        title: 'Encore un autre',
        detail: '',
        doneCriterion: 'Fait',
        confidence: 0.4,
        after: ['a'],
        questions: [],
      },
    ],
    questions: [{ key: 'q', kind: 'question', text: 'Quel format ?', options: [], blocks: ['a'] }],
    dependsOn: [],
  });
  store.apply(db.getTask(task.id), analysis, result, { threshold: 0.9, launch: 'auto' });
  const titles = db.connection
    .prepare('SELECT title FROM task_subtasks WHERE task_id = ? ORDER BY position')
    .all(task.id)
    .map((row) => row.title);
  assert.deepEqual(titles, ['Ma première', 'Ma seconde'], 'the splitting is the owner’s');
  const [question] = store.questions(task.id).filter((entry) => entry.kind === 'question');
  assert.equal(question.status, 'open', 'the question is brought');
  const blocked = db.connection
    .prepare(`SELECT subtask_id FROM subtask_prerequisites WHERE kind = 'question' AND ref = ?`)
    .all(question.id)
    .map((row) => row.subtask_id);
  assert.deepEqual(new Set(blocked), new Set(task.subtasks), 'it blocks every sub-task that remains');
  assert.equal(
    store.questions(task.id).filter((entry) => entry.kind === 'confirm').length,
    0,
    'the owner’s sub-tasks are sure and the task is validated',
  );
});

test('« Ré-analyser » asks for a confirmation before it replaces an edited splitting', async (t) => {
  const { send, ready, db } = await serve(t);
  const task = ready(['todo']);
  const plain = await send('POST', `/api/tasks/${task.id}/analyze`);
  assert.equal(plain.statusCode, 202, 'not edited: no question asked');
  await send('PUT', `/api/tasks/${task.id}/subtasks`, {
    subtasks: [{ id: task.subtasks[0], title: 'À moi', doneCriterion: '' }],
  });
  const refused = await send('POST', `/api/tasks/${task.id}/analyze`);
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /modifié à la main/);
  assert.notEqual(db.getTask(task.id).subtasksEditedAt, null);
  const confirmed = await send('POST', `/api/tasks/${task.id}/analyze`, { replaceEdited: true });
  assert.equal(confirmed.statusCode, 202);
  assert.equal(db.getTask(task.id).subtasksEditedAt, null, 'the next analysis owns the splitting again');
});
