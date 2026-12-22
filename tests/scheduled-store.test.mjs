import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-AG-8] The scheduled items and their runs as the server keeps them, and the place of a to-do item in the grid.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-scheduled-store-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { ScheduledStore } = await import('../server/scheduled-store.ts');

after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const ONCE = { kind: 'once', at: 1_800_000_000_000 };
const DAILY = { kind: 'daily', time: '08:30', end: null };
const entrusted = { type: 'imposed-session', sessionId: 's-imposed' };

let counter = 0;
/** A database with a project, a task and an epic, and the store over it. */
function planner() {
  const db = new CerebroDatabase(join(root, `store-${counter++}.db`));
  const project = db.createProject('Agenda', root);
  const task = db.createTask(project.id, 'Texte', null);
  const epic = db.createEpic(project.id, 'Epic', '', null);
  return { db, store: new ScheduledStore(db), project, task, epic };
}

const template = (over = {}) => ({
  kind: 'template',
  projectId: null,
  taskId: null,
  epicId: null,
  title: 'Revue du matin',
  instructions: 'Lire les messages',
  recurrence: DAILY,
  maxMinutes: 30,
  execution: { type: 'new-session', agent: 'claude', model: null },
  guards: { catchUp: false },
  enabled: true,
  ...over,
});
const taskItem = (taskId, over = {}) => ({
  kind: 'task',
  projectId: null,
  taskId,
  epicId: null,
  title: '',
  instructions: '',
  recurrence: ONCE,
  maxMinutes: null,
  execution: { type: 'backlog' },
  guards: {},
  enabled: true,
  ...over,
});
const epicItem = (epicId, over = {}) => ({
  ...taskItem(null),
  kind: 'epic',
  epicId,
  execution: entrusted,
  ...over,
});

test('an item is kept with its JSON, read back by id, by task and by epic, and listed in the order it was made', () => {
  const { db, store, project, task, epic } = planner();
  try {
    const made = store.createItem(template({ projectId: project.id }), 10);
    const ofTask = store.createItem(taskItem(task.id, { guards: { notifyOnFailure: false }, enabled: false }), 20);
    const ofEpic = store.createItem(epicItem(epic.id), 30);

    assert.deepEqual(
      { ...made, id: 'x' },
      {
        id: 'x',
        kind: 'template',
        projectId: project.id,
        taskId: null,
        epicId: null,
        title: 'Revue du matin',
        instructions: 'Lire les messages',
        recurrence: DAILY,
        maxMinutes: 30,
        execution: { type: 'new-session', agent: 'claude', model: null },
        guards: { catchUp: false },
        enabled: true,
        problem: null,
        createdAt: 10,
        updatedAt: 10,
      },
    );
    assert.deepEqual(store.getItem(made.id), made);
    assert.deepEqual(
      [ofTask.taskId, ofTask.recurrence, ofTask.execution, ofTask.guards, ofTask.enabled, ofTask.maxMinutes],
      [task.id, ONCE, { type: 'backlog' }, { notifyOnFailure: false }, false, null],
    );
    assert.deepEqual([ofEpic.epicId, ofEpic.execution], [epic.id, entrusted]);
    assert.deepEqual(
      store.listItems().map((item) => item.id),
      [made.id, ofTask.id, ofEpic.id],
    );
    assert.equal(store.itemOfTask(task.id).id, ofTask.id);
    assert.equal(store.itemOfEpic(epic.id).id, ofEpic.id);
    assert.equal(store.itemOfTask(epic.id), null);
    assert.equal(store.itemOfEpic(task.id), null);
    assert.equal(store.getItem('missing'), null);
  } finally {
    db.close();
  }
});

test('a task or an epic is planned once, and an item needs the project, the task or the epic it names', () => {
  const { db, store, task, epic } = planner();
  try {
    store.createItem(taskItem(task.id));
    store.createItem(epicItem(epic.id));
    assert.throws(() => store.createItem(taskItem(task.id, { recurrence: { kind: 'once', at: 5 } })), /UNIQUE/);
    assert.throws(() => store.createItem(epicItem(epic.id)), /UNIQUE/);
    assert.throws(() => store.createItem(template({ projectId: 'no-such-project' })), /FOREIGN KEY/);
    assert.throws(() => store.createItem(taskItem('no-such-task')), /FOREIGN KEY/);
    assert.throws(() => store.createItem(epicItem('no-such-epic')), /FOREIGN KEY/);
    assert.equal(store.listItems().length, 2, 'the refused ones left nothing');
  } finally {
    db.close();
  }
});

test('an update changes the keys it is given, stamps the time, and says when the item does not exist', () => {
  const { db, store, project } = planner();
  try {
    const made = store.createItem(template({ projectId: project.id }), 10);
    const changes = [
      ['title', 'Autre titre'],
      ['instructions', 'Autre consigne'],
      ['recurrence', { kind: 'weekdays', time: '09:00', end: '2027-06-30' }],
      ['maxMinutes', null],
      ['execution', entrusted],
      ['guards', { confirmBefore: true }],
      ['enabled', false],
      ['projectId', null],
    ];
    let expected = made;
    let now = 100;
    for (const [key, value] of changes) {
      now += 10;
      expected = { ...expected, [key]: value, updatedAt: now };
      assert.deepEqual(store.updateItem(made.id, { [key]: value }, now), expected, key);
    }
    assert.deepEqual(store.getItem(made.id), expected);
    assert.equal(expected.createdAt, 10, 'created time is kept');
    const together = store.updateItem(made.id, { title: 'Titre', enabled: true, maxMinutes: 5 }, 500);
    assert.deepEqual(
      [together.title, together.enabled, together.maxMinutes, together.updatedAt],
      ['Titre', true, 5, 500],
    );
    assert.equal(store.updateItem('missing', { title: 'x' }), null);
  } finally {
    db.close();
  }
});

test('deleting an item takes its runs along, and says when there was nothing to delete', () => {
  const { db, store } = planner();
  try {
    const made = store.createItem(template());
    const kept = store.createItem(template({ title: 'Autre' }));
    const run = store.insertRun({ itemId: made.id, dueAt: 100, originalDueAt: 100, status: 'pending' });
    const other = store.insertRun({ itemId: kept.id, dueAt: 100, originalDueAt: 100, status: 'pending' });
    assert.equal(store.deleteItem(made.id), true);
    assert.equal(store.getItem(made.id), null);
    assert.equal(store.getRun(run.id), null);
    assert.ok(store.getRun(other.id), 'the runs of the other item stay');
    assert.equal(store.deleteItem(made.id), false);
  } finally {
    db.close();
  }
});

test('a row that no longer reads is listed with the reason, and the others are still listed', () => {
  const { db, store } = planner();
  try {
    const good = store.createItem(template(), 10);
    const insert = (recurrence, execution, guards) => {
      const id = randomUUID();
      db.connection
        .prepare(
          `INSERT INTO scheduled_items (id, kind, recurrence, execution, guards, enabled, created_at, updated_at)
          VALUES (?, 'template', ?, ?, ?, 1, 50, 50)`,
        )
        .run(id, recurrence, execution, guards);
      return id;
    };
    const valid = [JSON.stringify(DAILY), JSON.stringify({ type: 'new-session' }), '{}'];
    const rows = [
      ['not json', 1, 'Récurrence : JSON illisible'],
      ['{"kind":"monthly"}', 1, 'Récurrence : type « monthly » inconnu'],
      ['{"kind":"cron","expression":"0 0 31 2 *"}', 1, 'aucun jour du calendrier'],
      ['{}', 1, 'type « undefined » inconnu'],
      ['{"type":"command"}', 2, 'Exécution : type « command » inconnu'],
      ['[', 2, 'Exécution : JSON illisible'],
      ['{"catchup":true}', 3, 'Garde-fous : « catchup » inconnu'],
      ['nope', 3, 'Garde-fous : JSON illisible'],
    ].map(([broken, position, reason]) => {
      const parts = [...valid];
      parts[position - 1] = broken;
      return { id: insert(...parts), reason };
    });
    const listed = store.listItems();
    assert.equal(listed.length, 1 + rows.length);
    assert.equal(listed[0].id, good.id);
    assert.equal(listed[0].problem, null);
    for (const { id, reason } of rows) {
      const item = listed.find((candidate) => candidate.id === id);
      assert.ok(item.problem?.includes(reason), `${reason} : « ${item.problem} »`);
      assert.deepEqual([item.recurrence, item.execution, item.guards], [null, null, null]);
      assert.deepEqual([item.kind, item.enabled, item.createdAt], ['template', true, 50]);
    }
  } finally {
    db.close();
  }
});

test('a run is kept once for each time the recurrence gave, and runs started by hand have none', () => {
  const { db, store } = planner();
  try {
    const item = store.createItem(template());
    const run = store.insertRun({ itemId: item.id, dueAt: 150, originalDueAt: 100, status: 'pending' });
    assert.deepEqual(run, {
      id: run.id,
      itemId: item.id,
      dueAt: 150,
      originalDueAt: 100,
      status: 'pending',
      reason: null,
      sessionId: null,
      taskRunId: null,
      startedAt: null,
      finishedAt: null,
      summary: null,
    });
    assert.deepEqual(store.getRun(run.id), run);
    assert.equal(store.getRun('missing'), null);
    assert.equal(store.runOfOccurrence(item.id, 100).id, run.id);
    assert.equal(store.runOfOccurrence(item.id, 150), null, 'by the original time, not the moved one');
    assert.equal(store.runOfOccurrence('other', 100), null);
    assert.throws(
      () => store.insertRun({ itemId: item.id, dueAt: 100, originalDueAt: 100, status: 'pending' }),
      /UNIQUE/,
    );
    assert.equal(
      store.insertRun({ itemId: item.id, dueAt: 100, originalDueAt: null, status: 'pending' }).originalDueAt,
      null,
    );
    assert.equal(
      store.insertRun({ itemId: item.id, dueAt: 200, originalDueAt: null, status: 'pending', reason: 'à la main' })
        .reason,
      'à la main',
    );
    assert.throws(() => store.insertRun({ itemId: item.id, dueAt: 1, originalDueAt: 1, status: 'done' }), /CHECK/);
    assert.throws(
      () => store.insertRun({ itemId: 'missing', dueAt: 1, originalDueAt: 1, status: 'pending' }),
      /FOREIGN KEY/,
    );
  } finally {
    db.close();
  }
});

test('the runs of a period are those due in it, or those whose occurrence fell in it, wherever they were moved', () => {
  const { db, store } = planner();
  try {
    const item = store.createItem(template());
    const make = (dueAt, originalDueAt) =>
      store.insertRun({ itemId: item.id, dueAt, originalDueAt, status: 'pending' }).id;
    const early = make(99, 99);
    const first = make(100, 100);
    const movedOut = make(500, 150);
    const movedIn = make(120, 400);
    const manual = make(110, null);
    const last = make(199, 199);
    const end = make(200, 200);
    assert.deepEqual(
      store.runsDueBetween(100, 200).map((run) => run.id),
      [first, manual, movedIn, last],
      'by due time, from included, to excluded',
    );
    assert.deepEqual(
      store.runsPlannedBetween(100, 200).map((run) => run.id),
      [first, last, movedOut],
      'by original time, in due order, without manual runs',
    );
    assert.deepEqual(store.runsDueBetween(0, 99), []);
    assert.deepEqual([early, end].length, 2);
  } finally {
    db.close();
  }
});

test('the runs that wait are cancelled with a reason, and only those of the item', () => {
  const { db, store } = planner();
  try {
    const item = store.createItem(template());
    const other = store.createItem(template({ title: 'Autre' }));
    const at = (n) => 1_000 + n;
    const make = (owner, status, n) =>
      store.insertRun({ itemId: owner.id, dueAt: at(n), originalDueAt: at(n), status });
    const waiting = ['pending', 'waiting-confirm', 'waiting-place'].map((status, n) => make(item, status, n));
    const started = ['launching', 'running', 'succeeded', 'failed', 'missed', 'skipped', 'cancelled'].map((status, n) =>
      make(item, status, 10 + n),
    );
    const elsewhere = make(other, 'pending', 20);

    assert.equal(store.cancelWaitingRuns(item.id, 'Élément désactivé', 5_000), 3);
    for (const run of waiting) {
      const now = store.getRun(run.id);
      assert.deepEqual([now.status, now.reason, now.finishedAt], ['cancelled', 'Élément désactivé', 5_000]);
    }
    for (const run of started) assert.deepEqual(store.getRun(run.id), run, `${run.status} is left as it was`);
    assert.deepEqual(store.getRun(elsewhere.id), elsewhere, 'the runs of another item are left');
    assert.equal(store.cancelWaitingRuns(item.id, 'Encore', 6_000), 0, 'nothing is left to cancel');
    assert.equal(store.getRun(waiting[0].id).finishedAt, 5_000);
  } finally {
    db.close();
  }
});

test('a run is updated key by key, and says when it does not exist', () => {
  const { db, store, project, task } = planner();
  try {
    const item = store.createItem(template({ projectId: project.id }));
    const run = store.insertRun({ itemId: item.id, dueAt: 100, originalDueAt: 100, status: 'pending' });
    const session = db.createSession(
      {
        id: 's1',
        projectId: project.id,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Session',
        status: 'running',
        agentSessionId: null,
      },
      'token',
    );
    db.connection
      .prepare("INSERT INTO task_runs (id, task_id, status, started_at, updated_at) VALUES ('tr1', ?, 'done', 1, 1)")
      .run(task.id);
    const changes = [
      ['dueAt', 300],
      ['status', 'running'],
      ['reason', 'machine en veille'],
      ['sessionId', session.id],
      ['taskRunId', 'tr1'],
      ['startedAt', 310],
      ['finishedAt', 320],
      ['summary', 'Fini'],
    ];
    let expected = run;
    for (const [key, value] of changes) {
      expected = { ...expected, [key]: value };
      assert.deepEqual(store.updateRun(run.id, { [key]: value }), expected, key);
    }
    assert.deepEqual(store.updateRun(run.id, { reason: null, sessionId: null }), {
      ...expected,
      reason: null,
      sessionId: null,
    });
    assert.deepEqual(store.updateRun(run.id, {}), store.getRun(run.id), 'an empty change reads the run');
    assert.equal(store.updateRun('missing', { status: 'failed' }), null);
    assert.throws(() => store.updateRun(run.id, { status: 'done' }), /CHECK/);
  } finally {
    db.close();
  }
});

test('[SPEC-AG-5] the last occurrence looked at is the latest one that has a run, whatever became of it', () => {
  const { store } = planner();
  const item = store.createItem(template(), 1);
  assert.equal(store.lastOccurrence(item.id), null);
  store.insertRun({ itemId: item.id, dueAt: 100, originalDueAt: 100, status: 'missed', finishedAt: 500 });
  store.insertRun({ itemId: item.id, dueAt: 300, originalDueAt: 300, status: 'pending' });
  store.insertRun({ itemId: item.id, dueAt: 900, originalDueAt: 200, status: 'cancelled' });
  store.insertRun({ itemId: item.id, dueAt: 50, originalDueAt: null, status: 'pending' });
  assert.equal(store.lastOccurrence(item.id), 300, 'the hour of the recurrence, not where the run was moved');
  const other = store.createItem(template({ title: 'Autre' }), 1);
  assert.equal(store.lastOccurrence(other.id), null, 'each item has its own');
});

test('[SPEC-AG-9] a run written already over keeps its end, and one that waits has none', () => {
  const { store } = planner();
  const item = store.createItem(template(), 1);
  const over = store.insertRun({
    itemId: item.id,
    dueAt: 100,
    originalDueAt: 100,
    status: 'missed',
    reason: 'Machine en veille',
    finishedAt: 777,
  });
  const waiting = store.insertRun({ itemId: item.id, dueAt: 200, originalDueAt: 200, status: 'pending' });
  assert.deepEqual([store.getRun(over.id).finishedAt, store.getRun(over.id).reason], [777, 'Machine en veille']);
  assert.equal(store.getRun(waiting.id).finishedAt, null);
});

test('the runs due are those that wait for their hour or a place, oldest first, and the others are read by status', () => {
  const { store } = planner();
  const item = store.createItem(template(), 1);
  const run = (dueAt, status) => store.insertRun({ itemId: item.id, dueAt, originalDueAt: null, status }).id;
  const later = run(300, 'pending');
  const first = run(100, 'waiting-place');
  const second = run(200, 'pending');
  const future = run(900, 'pending');
  const held = run(100, 'waiting-confirm');
  const going = run(50, 'running');
  assert.deepEqual(
    store.dueRuns(300).map((entry) => entry.id),
    [first, second, later],
  );
  assert.deepEqual(store.dueRuns(99), [], 'nothing before the hour');
  assert.equal(store.dueRuns(900).at(-1).id, future);
  assert.deepEqual(
    store.runsWithStatus('running', 'waiting-confirm').map((entry) => entry.id),
    [going, held],
  );
  assert.deepEqual(store.runsWithStatus('failed'), []);
});

test('[SPEC-AG-3] a session has a run on it only while that run is launching or going', () => {
  const { db, store, project } = planner();
  const item = store.createItem(template(), 1);
  for (const id of ['s-1', 's-2'])
    db.createSession(
      {
        id,
        projectId: project.id,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: id,
        status: 'idle',
        agentSessionId: null,
      },
      `token-${id}`,
    );
  const onSession = (status) => {
    const run = store.insertRun({ itemId: item.id, dueAt: 1, originalDueAt: null, status });
    store.updateRun(run.id, { sessionId: 's-1' });
    return run;
  };
  onSession('succeeded');
  assert.equal(store.sessionHasRun('s-1'), false, 'a run that ended no longer holds the session');
  const going = onSession('running');
  assert.equal(store.sessionHasRun('s-1'), true);
  assert.equal(store.sessionHasRun('s-2'), false, 'another session is free');
  const launching = onSession('launching');
  store.updateRun(going.id, { status: 'cancelled' });
  assert.equal(store.sessionHasRun('s-1'), true, 'a launching run holds it too');
  store.updateRun(launching.id, { status: 'failed' });
  assert.equal(store.sessionHasRun('s-1'), false);
});

test('[SPEC-PL-5] the runs going in a project are those of its « new session » templates, launching or running', () => {
  const { db, store, project } = planner();
  const other = db.createProject('Autre', root);
  const open = store.createItem(template({ projectId: project.id }), 1);
  const imposed = store.createItem(template({ projectId: project.id, title: 'Imposée', execution: entrusted }), 1);
  const elsewhere = store.createItem(template({ projectId: other.id, title: 'Ailleurs' }), 1);
  const run = (item, status) => store.insertRun({ itemId: item.id, dueAt: 1, originalDueAt: null, status });
  run(open, 'running');
  run(open, 'launching');
  run(open, 'succeeded');
  run(open, 'waiting-place');
  run(imposed, 'running');
  run(elsewhere, 'running');
  assert.equal(store.runsGoingInProject(project.id), 2, 'a session typed into is not a place of its own');
  assert.equal(store.runsGoingInProject(other.id), 1);
  assert.equal(store.runsGoingInProject('nope'), 0);
});

test('a to-do item is placed in the grid with a length, keeps its place through other changes, and leaves it with its length', () => {
  const { db } = planner();
  try {
    const item = db.createTodo('Appeler');
    assert.deepEqual([item.plannedAt, item.plannedMinutes], [null, null]);
    assert.deepEqual(
      db.listTodos().map((todo) => [todo.plannedAt, todo.plannedMinutes]),
      [[null, null]],
    );

    const placed = db.updateTodo(item.id, { plannedAt: 1_800_000_000_000 });
    assert.deepEqual(
      [placed.plannedAt, placed.plannedMinutes],
      [1_800_000_000_000, 30],
      'a start alone gets the default length',
    );
    assert.deepEqual(
      [db.updateTodo(item.id, { plannedMinutes: 90 }).plannedAt, db.getTodo(item.id).plannedMinutes],
      [1_800_000_000_000, 90],
    );
    const text = db.updateTodo(item.id, { text: 'Appeler le garage', done: true });
    assert.deepEqual(
      [text.text, text.done, text.plannedAt, text.plannedMinutes],
      ['Appeler le garage', true, 1_800_000_000_000, 90],
    );
    const moved = db.updateTodo(item.id, { plannedAt: 1_800_003_600_000, plannedMinutes: 45 });
    assert.deepEqual([moved.plannedAt, moved.plannedMinutes], [1_800_003_600_000, 45]);
    assert.equal(
      db.updateTodo(item.id, { plannedAt: 1_800_007_200_000 }).plannedMinutes,
      45,
      'its length stays when it moves',
    );
    assert.equal(
      db.updateTodo(item.id, { plannedMinutes: null }).plannedMinutes,
      45,
      'no length given: a placed item keeps the one it had',
    );
    db.connection.prepare('UPDATE todos SET planned_minutes = NULL WHERE id = ?').run(item.id);
    assert.equal(
      db.updateTodo(item.id, { text: 'Appeler encore' }).plannedMinutes,
      30,
      'a placed item that has no length gets the default one',
    );

    const off = db.updateTodo(item.id, { plannedAt: null });
    assert.deepEqual([off.plannedAt, off.plannedMinutes], [null, null]);
    const lengthAlone = db.updateTodo(item.id, { plannedMinutes: 60 });
    assert.deepEqual(
      [lengthAlone.plannedAt, lengthAlone.plannedMinutes],
      [null, null],
      'a length without a start is dropped',
    );

    assert.equal(db.getTodo('missing'), null);
    assert.equal(db.updateTodo('missing', { plannedAt: 1 }), null);
  } finally {
    db.close();
  }
});

test('[SPEC-AG-6] the runs going on in a period include those that started before it and were not over', () => {
  const { db, store } = planner();
  try {
    const item = store.createItem(template());
    const make = (dueAt, status, startedAt, finishedAt) => {
      const created = store.insertRun({ itemId: item.id, dueAt, originalDueAt: null, status: 'pending' });
      store.updateRun(created.id, { status, startedAt, finishedAt });
      return created.id;
    };
    // The period is [1000, 2000).
    const straddling = make(900, 'succeeded', 950, 1100);
    const stillGoing = make(500, 'running', 600, null);
    const launching = make(990, 'launching', 995, null);
    const insideOnly = make(1200, 'succeeded', 1200, 1300);
    const overBefore = make(100, 'succeeded', 100, 999);
    const endsAtStart = make(100, 'succeeded', 100, 1000);
    // Due in the period but started when it is over: the runs due in it say so, not these.
    const startsAtEnd = make(1500, 'succeeded', 2000, 2100);
    const neverStarted = make(900, 'missed', null, 950);
    const waiting = make(500, 'pending', null, null);
    const going = (now) => store.runsGoingBetween(1000, 2000, now).map((run) => run.id);
    assert.deepEqual(going(1500).sort(), [launching, straddling, stillGoing, insideOnly].sort());
    assert.deepEqual(going(1500).includes(overBefore), false, 'over before the period');
    assert.deepEqual(going(1500).includes(endsAtStart), false, 'its end is the start of the period, not in it');
    assert.deepEqual(going(1500).includes(startsAtEnd), false, 'starts when the period is over');
    assert.deepEqual(going(1500).includes(neverStarted), false, 'a run that never started covers only its hour');
    assert.deepEqual(going(1500).includes(waiting), false);
    // A run that goes on ends now: asked after the period, it still covers it.
    assert.deepEqual(going(5000).includes(stillGoing), true);
    // ... but not a period that was over before any of them started.
    assert.deepEqual(store.runsGoingBetween(0, 50, 5000), []);
  } finally {
    db.close();
  }
});
