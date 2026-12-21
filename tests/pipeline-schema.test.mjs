import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, mock, test } from 'node:test';
import { createFromTemplate } from './fixtures/schema-templates.mjs';

// [SPEC-PL-13] [SPEC-PL-15] The runs of the tasks and the columns the queue and the scheduler keep reach a database
// written by master's code and one written by the analysis of the tasks (lot 4); a second opening changes nothing.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-pipeline-schema-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { DEFAULT_PLANNING_SETTINGS } = await import('../shared/scheduler.ts');
const { parseProject, parseSession, parseTask } = await import('../shared/types.ts');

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
const columnsOf = (file, table) => rowsOf(file, `PRAGMA table_info(${table})`).map((column) => column.name);

const ADDED = [
  ['tasks', 'queue_rank'],
  ['tasks', 'subtasks_edited_at'],
  ['sessions', 'subtask_id'],
  ['projects', 'planning_settings'],
];

/** The database of the analysis of the tasks, without what the scheduler adds: the lot 5 additions are dropped. */
function lot4Database(file) {
  new CerebroDatabase(file).close();
  const raw = new DatabaseSync(file);
  try {
    raw.exec('DROP TABLE task_runs; DROP INDEX sessions_subtask_id;');
    for (const [table, column] of ADDED) raw.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  } finally {
    raw.close();
  }
}

let counter = 0;
for (const kind of ['real', 'fresh', 'lot4']) {
  test(`a database with the ${kind} schema gains the runs and the scheduler columns, and a second opening changes nothing`, () => {
    const file = join(root, `${kind}-${counter++}.db`);
    if (kind === 'lot4') lot4Database(file);
    else createFromTemplate(kind, file);
    const raw = new DatabaseSync(file);
    try {
      raw
        .prepare('INSERT INTO projects (id, name, path, created_at, sort_order) VALUES (?, ?, ?, ?, ?)')
        .run('p1', 'Premier', root, 1, 0);
      raw
        .prepare(
          "INSERT INTO tasks (id, project_id, text, status, created_at, updated_at) VALUES (?, ?, ?, 'todo', 1, 1)",
        )
        .run('t1', 'p1', 'Une tâche d’avant');
    } finally {
      raw.close();
    }
    const tables = rowsOf(file, "SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name);
    assert.equal(tables.includes('task_runs'), false, 'task_runs absent d’abord');
    for (const [table, column] of ADDED) assert.equal(columnsOf(file, table).includes(column), false, column);

    const db = new CerebroDatabase(file);
    try {
      const task = db.getTask('t1');
      assert.equal(task.queueRank, null);
      assert.equal(task.subtasksEditedAt, null);
      assert.deepEqual(db.getProject('p1').planningSettings, DEFAULT_PLANNING_SETTINGS);
      const created = db.createProject('Après', root);
      assert.equal(
        rowsOf(file, `SELECT planning_settings AS value FROM projects WHERE id = '${created.id}'`)[0].value,
        null,
        'a project that follows the defaults keeps a null column',
      );
    } finally {
      db.close();
    }
    for (const [table, column] of ADDED) assert.ok(columnsOf(file, table).includes(column), `${table}.${column}`);
    assert.equal(rowsOf(file, 'SELECT COUNT(*) AS n FROM task_runs')[0].n, 0);
    assert.ok(rowsOf(file, "SELECT name FROM sqlite_master WHERE name = 'task_runs_open'").length === 1);
    assert.equal(
      rowsOf(
        file,
        "SELECT launch FROM (SELECT json_extract(automation_settings, '$.launch') AS launch FROM projects WHERE id = 'p1')",
      )[0].launch,
      kind === 'lot4' ? null : 'validated',
    );

    const schema = schemaOf(file);
    new CerebroDatabase(file).close();
    assert.deepEqual(schemaOf(file), schema);
  });
}

test('a run is unique while it is open, and follows its task and its session', () => {
  const db = new CerebroDatabase(join(root, 'runs.db'));
  try {
    const project = db.createProject('Exécutions', root);
    const task = db.createTask(project.id, 'Texte', null);
    const sql = db.connection;
    const run = (status, id = `r-${Math.random()}`) =>
      sql
        .prepare('INSERT INTO task_runs (id, task_id, status, started_at, updated_at) VALUES (?, ?, ?, 1, 1)')
        .run(id, task.id, status);
    assert.throws(() => run('paused'));
    run('done');
    run('cancelled');
    run('active', 'open');
    for (const status of ['launching', 'active', 'failed', 'to-validate'])
      assert.throws(() => run(status), /UNIQUE/, `${status} beside an open run`);
    sql.prepare("UPDATE task_runs SET status = 'done' WHERE id = 'open'").run();
    run('launching');
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM task_runs').get().n, 4);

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
    sql.prepare("UPDATE task_runs SET kept_session_id = ? WHERE status = 'launching'").run(session.id);
    sql.prepare('DELETE FROM sessions WHERE id = ?').run(session.id);
    assert.equal(sql.prepare("SELECT kept_session_id AS k FROM task_runs WHERE status = 'launching'").get().k, null);
    assert.equal(db.deleteTask(task.id), true);
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM task_runs').get().n, 0, 'the runs follow their task');
  } finally {
    db.close();
  }
});

test('a session keeps its sub-task, and the sub-task going away does not take the session', () => {
  const db = new CerebroDatabase(join(root, 'session-subtask.db'));
  try {
    const project = db.createProject('Sous-tâches', root);
    const task = db.createTask(project.id, 'Texte', null);
    db.connection
      .prepare(
        "INSERT INTO task_subtasks (id, task_id, position, title, status, created_at, updated_at) VALUES ('st', ?, 1, 'Étape', 'todo', 1, 1)",
      )
      .run(task.id);
    const input = {
      id: 's2',
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Session de sous-tâche',
      status: 'running',
      agentSessionId: null,
    };
    assert.equal(db.createSession({ ...input, subtaskId: 'st' }, 'token').subtaskId, 'st');
    assert.equal(db.getSession('s2').subtaskId, 'st');
    assert.equal(db.createSession({ ...input, id: 's3' }, 'token').subtaskId, null);
    db.connection.prepare("DELETE FROM task_subtasks WHERE id = 'st'").run();
    assert.equal(db.getSession('s2').subtaskId, null);
    const wire = JSON.parse(JSON.stringify(db.getSession('s3')));
    delete wire.subtaskId;
    assert.equal(parseSession(wire).subtaskId, null, 'an older server sends no sub-task');
  } finally {
    db.close();
  }
});

test('updateTask keeps the queue rank and the hand-edited splitting, and an older server reads them as defaults', () => {
  const db = new CerebroDatabase(join(root, 'task-fields.db'));
  try {
    const project = db.createProject('Champs', root);
    const task = db.createTask(project.id, 'Texte', null);
    const changed = db.updateTask(task.id, { queueRank: 3, subtasksEditedAt: 99 });
    assert.equal(changed.queueRank, 3);
    assert.equal(db.getTask(task.id).subtasksEditedAt, 99);
    db.updateTask(task.id, { text: 'Autre texte' });
    assert.equal(db.getTask(task.id).queueRank, 3, 'an unrelated change leaves them as they are');
    assert.equal(db.updateTask(task.id, { queueRank: null }).queueRank, null);
    const wire = JSON.parse(JSON.stringify(db.getTask(task.id)));
    delete wire.queueRank;
    delete wire.subtasksEditedAt;
    const older = parseTask(wire);
    assert.equal(older.queueRank, null);
    assert.equal(older.subtasksEditedAt, null);
  } finally {
    db.close();
  }
});

test('the planning settings of a project are written apart, and an older server reads the defaults', () => {
  const db = new CerebroDatabase(join(root, 'planning.db'));
  try {
    const project = db.createProject('Planification', root);
    assert.deepEqual(project.planningSettings, DEFAULT_PLANNING_SETTINGS);
    const settings = {
      window: { start: '22:00', end: '06:00' },
      parallel: 1,
      notifyOnFailure: false,
      proposeSessionOnQuota: true,
    };
    assert.deepEqual(db.setProjectPlanningSettings(project.id, settings).planningSettings, settings);
    assert.deepEqual(db.getProject(project.id).planningSettings, settings);
    assert.deepEqual(db.setProjectPlanningSettings(project.id, null).planningSettings, DEFAULT_PLANNING_SETTINGS);
    const wire = JSON.parse(JSON.stringify(db.getProject(project.id)));
    delete wire.planningSettings;
    assert.deepEqual(parseProject(wire).planningSettings, DEFAULT_PLANNING_SETTINGS);
  } finally {
    db.close();
  }
});
