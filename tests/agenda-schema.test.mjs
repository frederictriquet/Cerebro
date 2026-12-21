import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, mock, test } from 'node:test';
import { createFromTemplate } from './fixtures/schema-templates.mjs';

// [SPEC-AG-8] [SPEC-DEV-4] The tables of the planner and the columns of the to-do list reach a database written by
// master's code and one written by the scheduler (lot 5); a second opening changes nothing.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-agenda-schema-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');

after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const rowsOf = (file, sql) => {
  const raw = new DatabaseSync(file, { readOnly: true });
  try {
    return raw.prepare(sql).all();
  } finally {
    raw.close();
  }
};
const schemaOf = (file) =>
  rowsOf(file, "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name");
const tablesOf = (file) => rowsOf(file, "SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name);
const columnsOf = (file, table) => rowsOf(file, `PRAGMA table_info(${table})`).map((column) => column.name);

const TABLES = ['scheduled_items', 'scheduled_runs', 'calendar_reminders'];
const PLANNED = ['planned_at', 'planned_minutes'];

/** The database of the scheduler, without what the planner adds: the lot 6 additions are dropped. */
function lot5Database(file) {
  new CerebroDatabase(file).close();
  const raw = new DatabaseSync(file);
  try {
    raw.exec('DROP TABLE scheduled_runs; DROP TABLE scheduled_items; DROP TABLE calendar_reminders;');
    for (const column of PLANNED) raw.exec(`ALTER TABLE todos DROP COLUMN ${column}`);
  } finally {
    raw.close();
  }
}

let counter = 0;
for (const kind of ['real', 'fresh', 'lot5']) {
  test(`a database with the ${kind} schema gains the planner tables and the planned columns, its to-do items stay unplanned, and a second opening changes nothing`, () => {
    const file = join(root, `${kind}-${counter++}.db`);
    if (kind === 'lot5') lot5Database(file);
    else createFromTemplate(kind, file);
    const raw = new DatabaseSync(file);
    try {
      raw
        .prepare('INSERT INTO todos (id, text, done, created_at, updated_at) VALUES (?, ?, 0, 1, 2)')
        .run('td1', 'Une todo d’avant');
    } finally {
      raw.close();
    }
    for (const table of TABLES) assert.equal(tablesOf(file).includes(table), false, `${table} absent d’abord`);
    for (const column of PLANNED) assert.equal(columnsOf(file, 'todos').includes(column), false, column);

    const db = new CerebroDatabase(file);
    try {
      const [before] = db.listTodos();
      assert.deepEqual(
        [before.id, before.text, before.done, before.createdAt, before.updatedAt],
        ['td1', 'Une todo d’avant', false, 1, 2],
      );
      db.createTodo('Une todo d’après');
    } finally {
      db.close();
    }
    for (const table of TABLES) {
      assert.ok(tablesOf(file).includes(table), table);
      assert.equal(rowsOf(file, `SELECT COUNT(*) AS n FROM ${table}`)[0].n, 0, `${table} starts empty`);
    }
    for (const column of PLANNED) assert.ok(columnsOf(file, 'todos').includes(column), column);
    assert.deepEqual(
      rowsOf(file, 'SELECT planned_at AS at, planned_minutes AS minutes FROM todos').map((row) => [
        row.at,
        row.minutes,
      ]),
      [
        [null, null],
        [null, null],
      ],
      'no to-do item holds a time in the grid',
    );

    const schema = schemaOf(file);
    new CerebroDatabase(file).close();
    assert.deepEqual(schemaOf(file), schema);
  });
}

/** A database with a project, a task and an epic, and a way to add items and runs by hand. */
function planner(name) {
  const db = new CerebroDatabase(join(root, name));
  const project = db.createProject('Agenda', root);
  const task = db.createTask(project.id, 'Texte', null);
  const epic = db.createEpic(project.id, 'Epic', '', null);
  const sql = db.connection;
  const item = (over = {}) => {
    const row = { id: randomUUID(), kind: 'template', project_id: null, task_id: null, epic_id: null, ...over };
    sql
      .prepare(
        `INSERT INTO scheduled_items (id, kind, project_id, task_id, epic_id, recurrence, execution, guards, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, '{}', '{}', '{}', 1, 1)`,
      )
      .run(row.id, row.kind, row.project_id, row.task_id, row.epic_id);
    return row.id;
  };
  const run = (itemId, status, original, extra = {}) => {
    const id = randomUUID();
    sql
      .prepare(
        'INSERT INTO scheduled_runs (id, item_id, due_at, original_due_at, status, session_id, task_run_id) VALUES (?, ?, 5, ?, ?, ?, ?)',
      )
      .run(id, itemId, original, status, extra.session ?? null, extra.taskRun ?? null);
    return id;
  };
  const count = (table) => sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  return { db, sql, project, task, epic, item, run, count };
}

test('an item has a known kind and what its kind needs, and a task or an epic is planned once', () => {
  const { db, sql, project, task, epic, item, count } = planner('items.db');
  try {
    assert.throws(() => item({ kind: 'todo' }), /CHECK/, 'the kinds are template, task and epic');
    assert.throws(() => item({ kind: 'task' }), /CHECK/, 'a task item names its task');
    assert.throws(() => item({ kind: 'epic' }), /CHECK/, 'an epic item names its epic');
    assert.throws(
      () => sql.prepare('UPDATE scheduled_items SET enabled = 2 WHERE id = ?').run(item()),
      /CHECK/,
      'enabled is 0 or 1',
    );
    const template = item({ kind: 'template' });
    item({ kind: 'template', project_id: project.id });
    item({ kind: 'task', task_id: task.id, project_id: project.id });
    item({ kind: 'epic', epic_id: epic.id });
    assert.throws(() => item({ kind: 'task', task_id: task.id }), /UNIQUE/, 'a task is planned once');
    assert.throws(() => item({ kind: 'epic', epic_id: epic.id }), /UNIQUE/, 'an epic is planned once');
    assert.equal(count('scheduled_items'), 5, 'the refused ones left nothing behind (one enabled test row)');
    assert.equal(sql.prepare('SELECT enabled FROM scheduled_items WHERE id = ?').get(template).enabled, 1);
    assert.equal(sql.prepare('SELECT max_minutes AS m FROM scheduled_items WHERE id = ?').get(template).m, null);
  } finally {
    db.close();
  }
});

test('a run is unique for its item and its planned time, the « Lancer maintenant » runs are not, and the statuses are known', () => {
  const { db, sql, item, run, count } = planner('runs.db');
  try {
    const first = item();
    const second = item();
    run(first, 'pending', 1000);
    assert.throws(() => run(first, 'failed', 1000), /UNIQUE/, 'one run per occurrence');
    run(first, 'pending', 2000);
    run(second, 'pending', 1000);
    run(first, 'running', null);
    run(first, 'running', null);
    assert.equal(count('scheduled_runs'), 5, 'a run started by hand has no planned time and does not collide');
    const statuses = [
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
    ];
    statuses.forEach((status, index) => run(second, status, 100_000 + index));
    assert.throws(() => run(second, 'paused', 99), /CHECK/);
    assert.equal(sql.prepare('DELETE FROM scheduled_items WHERE id = ?').run(first).changes, 1);
    assert.equal(
      sql.prepare('SELECT COUNT(*) AS n FROM scheduled_runs WHERE item_id = ?').get(first).n,
      0,
      'the runs go with their item',
    );
    assert.equal(count('scheduled_runs'), 11);
  } finally {
    db.close();
  }
});

test('items and runs follow what they point at: the project, the task and the epic take them along, a session or a task run only unlinks', () => {
  const { db, sql, project, task, epic, item, run, count } = planner('links.db');
  try {
    const other = db.createProject('Autre', root);
    const ofProject = item({ kind: 'template', project_id: project.id });
    const ofTask = item({ kind: 'task', task_id: task.id });
    const ofEpic = item({ kind: 'epic', epic_id: epic.id });
    const alone = item({ kind: 'template', project_id: other.id });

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
    sql
      .prepare("INSERT INTO task_runs (id, task_id, status, started_at, updated_at) VALUES ('tr1', ?, 'done', 1, 1)")
      .run(task.id);
    const linked = run(ofProject, 'running', 10, { session: session.id, taskRun: 'tr1' });
    const link = () =>
      sql.prepare('SELECT session_id AS s, task_run_id AS t FROM scheduled_runs WHERE id = ?').get(linked);
    assert.deepEqual({ ...link() }, { s: 's1', t: 'tr1' });
    sql.prepare('DELETE FROM sessions WHERE id = ?').run(session.id);
    assert.deepEqual({ ...link() }, { s: null, t: 'tr1' }, 'a deleted session leaves the run');
    sql.prepare("DELETE FROM task_runs WHERE id = 'tr1'").run();
    assert.deepEqual({ ...link() }, { s: null, t: null }, 'a deleted task run leaves the run');

    run(ofTask, 'pending', 1);
    run(ofEpic, 'pending', 1);
    run(alone, 'pending', 1);
    assert.equal(db.deleteTask(task.id), true);
    assert.equal(count('scheduled_items'), 3, 'the task takes its item along');
    assert.equal(db.deleteEpic(epic.id), true);
    assert.equal(count('scheduled_items'), 2, 'the epic takes its item along');
    assert.equal(db.deleteProject(project.id), true);
    assert.deepEqual(
      sql
        .prepare('SELECT id FROM scheduled_items')
        .all()
        .map((row) => row.id),
      [alone],
      'the project takes its templates along, not those of another project',
    );
    assert.equal(count('scheduled_runs'), 1, 'and the runs of the items that went');
  } finally {
    db.close();
  }
});

test('the reminders sent more than a week ago are purged when the database opens, the others are kept', () => {
  const file = join(root, 'reminders.db');
  new CerebroDatabase(file).close();
  const day = 86_400_000;
  const now = Date.now();
  const raw = new DatabaseSync(file);
  try {
    const add = raw.prepare('INSERT INTO calendar_reminders (event_key, sent_at) VALUES (?, ?)');
    add.run('long ago', now - 30 * day);
    add.run('just over a week', now - 7 * day - 60_000);
    add.run('just under a week', now - 7 * day + 60_000);
    add.run('yesterday', now - day);
    add.run('now', now);
    assert.throws(() => add.run('now', now), /UNIQUE|PRIMARY/, 'a meeting is reminded once');
  } finally {
    raw.close();
  }
  new CerebroDatabase(file).close();
  assert.deepEqual(
    rowsOf(file, 'SELECT event_key FROM calendar_reminders ORDER BY sent_at').map((row) => row.event_key),
    ['just under a week', 'yesterday', 'now'],
  );
});
