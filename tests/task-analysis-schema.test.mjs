import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, mock, test } from 'node:test';
import { createFromTemplate } from './fixtures/schema-templates.mjs';

// [SPEC-PL-13] [SPEC-PL-11] [SPEC-PL-15] The tables and columns of the analysis of the tasks reach a database written
// by master's code, existing projects wait for their owner's click and a second opening changes nothing.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-analysis-schema-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { DEFAULT_AUTOMATION_SETTINGS, parseAutomationSettings, parseProject, parseTask } =
  await import('../shared/types.ts');

after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const NEW_TABLES = ['task_analyses', 'task_subtasks', 'task_questions', 'subtask_prerequisites', 'task_events'];

const schemaOf = (file) => {
  const raw = new DatabaseSync(file, { readOnly: true });
  try {
    return raw
      .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
      .all();
  } finally {
    raw.close();
  }
};
const columnsOf = (file, table) => {
  const raw = new DatabaseSync(file, { readOnly: true });
  try {
    return raw
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((column) => column.name);
  } finally {
    raw.close();
  }
};
const rowsOf = (file, sql) => {
  const raw = new DatabaseSync(file, { readOnly: true });
  try {
    return raw.prepare(sql).all();
  } finally {
    raw.close();
  }
};

let counter = 0;
for (const kind of ['real', 'fresh']) {
  test(`a database with the ${kind} schema gains the analysis tables, and its projects wait for their owner`, () => {
    const file = join(root, `${kind}-${counter++}.db`);
    createFromTemplate(kind, file);
    const raw = new DatabaseSync(file);
    try {
      for (const [id, name, order] of [
        ['p1', 'Premier', 0],
        ['p2', 'Second', 1],
      ])
        raw
          .prepare('INSERT INTO projects (id, name, path, created_at, sort_order) VALUES (?, ?, ?, ?, ?)')
          .run(id, name, root, 1, order);
      raw
        .prepare(
          "INSERT INTO tasks (id, project_id, text, status, created_at, updated_at) VALUES (?, ?, ?, 'todo', 1, 1)",
        )
        .run('t1', 'p1', 'Une tâche d’avant');
      raw
        .prepare(
          "INSERT INTO tasks (id, project_id, text, status, created_at, updated_at) VALUES (?, ?, ?, 'done', 1, 1)",
        )
        .run('t2', 'p2', 'Une tâche terminée');
    } finally {
      raw.close();
    }
    const tablesBefore = rowsOf(file, "SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name);
    for (const table of NEW_TABLES) assert.equal(tablesBefore.includes(table), false, `${table} absent d’abord`);

    const db = new CerebroDatabase(file);
    try {
      for (const project of db.listProjects()) {
        assert.equal(project.automationSettings.launch, 'validated');
        assert.equal(project.automationSettings.threshold, 0.9);
        assert.deepEqual(project.automationSettings.split, DEFAULT_AUTOMATION_SETTINGS.split);
      }
      for (const task of db.listTasks()) {
        assert.equal(task.automation, 'auto');
        assert.equal(task.validatedAt, null);
        assert.equal(task.runSettings, null);
      }
      // A project created later follows the defaults: its column stays null.
      const created = db.createProject('Après', root);
      assert.equal(created.automationSettings.launch, 'auto');
      assert.equal(
        rowsOf(file, `SELECT automation_settings AS value FROM projects WHERE id = '${created.id}'`)[0].value,
        null,
      );
    } finally {
      db.close();
    }
    for (const table of NEW_TABLES) {
      assert.equal(rowsOf(file, `SELECT COUNT(*) AS n FROM ${table}`)[0].n, 0, `${table} reste vide`);
    }
    assert.deepEqual(
      rowsOf(file, "SELECT automation_settings AS value FROM projects WHERE id IN ('p1', 'p2')").map((r) => r.value),
      ['{"launch":"validated"}', '{"launch":"validated"}'],
    );

    // A second opening writes nothing and changes no schema.
    const schema = schemaOf(file);
    const projects = rowsOf(file, 'SELECT id, automation_settings FROM projects ORDER BY id');
    const again = new CerebroDatabase(file);
    again.close();
    assert.deepEqual(schemaOf(file), schema);
    assert.deepEqual(rowsOf(file, 'SELECT id, automation_settings FROM projects ORDER BY id'), projects);
    // The columns of the analysis keep their order; the scheduler's (tests/pipeline-schema.test.mjs) come after them.
    const columns = columnsOf(file, 'tasks');
    assert.deepEqual(columns.slice(columns.indexOf('automation')).slice(0, 3), [
      'automation',
      'run_settings',
      'validated_at',
    ]);
  });
}

test('the analysis tables refuse a wrong value, hold one queued analysis per task and follow their task', () => {
  const db = new CerebroDatabase(join(root, 'constraints.db'));
  try {
    const project = db.createProject('Contraintes', root);
    const task = db.createTask(project.id, 'Texte', null);
    const sql = db.connection;
    const analysis = (status, trigger = 'manual', id = `a-${Math.random()}`) =>
      sql
        .prepare('INSERT INTO task_analyses (id, task_id, "trigger", status, created_at) VALUES (?, ?, ?, ?, 1)')
        .run(id, task.id, trigger, status);

    assert.throws(() => analysis('unknown'));
    assert.throws(() => analysis('queued', 'unknown'));
    analysis('queued');
    assert.throws(() => analysis('queued'), /UNIQUE/);
    analysis('running');
    analysis('done');
    analysis('done');
    assert.throws(() =>
      sql
        .prepare(
          "INSERT INTO task_analyses (id, task_id, \"trigger\", status, verdict, created_at) VALUES ('v', ?, 'manual', 'done', 'maybe', 1)",
        )
        .run(task.id),
    );

    const subtask = (id, position, status = 'todo') =>
      sql
        .prepare(
          'INSERT INTO task_subtasks (id, task_id, position, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)',
        )
        .run(id, task.id, position, `Étape ${position}`, status);
    subtask('s1', 1);
    assert.throws(() => subtask('s1bis', 1), /UNIQUE/);
    assert.throws(() => subtask('s2', 2, 'late'));
    subtask('s2', 2);
    sql.prepare("INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES ('s2', 'subtask', 's1')").run();
    assert.throws(() =>
      sql.prepare("INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES ('s2', 'subtask', 's1')").run(),
    );
    assert.throws(() =>
      sql.prepare("INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES ('s2', 'task', 'x')").run(),
    );

    sql
      .prepare(
        "INSERT INTO task_questions (id, task_id, kind, text, created_at) VALUES ('q1', ?, 'question', 'Quoi ?', 1)",
      )
      .run(task.id);
    assert.throws(() =>
      sql
        .prepare(
          "INSERT INTO task_questions (id, task_id, kind, text, created_at) VALUES ('q2', ?, 'poll', 'Quoi ?', 1)",
        )
        .run(task.id),
    );
    assert.equal(sql.prepare("SELECT status FROM task_questions WHERE id = 'q1'").get().status, 'open');
    sql.prepare("INSERT INTO task_events (id, task_id, at, kind, text) VALUES ('e1', ?, 1, 'note', 'x')").run(task.id);
    assert.throws(() =>
      sql.prepare("INSERT INTO task_events (id, task_id, at, kind) VALUES ('e2', ?, 1, 'other')").run(task.id),
    );

    assert.equal(db.deleteTask(task.id), true);
    for (const table of NEW_TABLES) assert.equal(sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
  } finally {
    db.close();
  }
});

test('updateTask keeps the automation, the validation and the run settings of a task', () => {
  const db = new CerebroDatabase(join(root, 'task-fields.db'));
  try {
    const project = db.createProject('Champs', root);
    const task = db.createTask(project.id, 'Texte', null);
    assert.equal(task.automation, 'auto');
    const changed = db.updateTask(task.id, {
      automation: 'manual',
      validatedAt: 1234,
      runSettings: { agent: 'codex', model: null, review: true },
    });
    assert.equal(changed.automation, 'manual');
    assert.deepEqual(db.getTask(task.id).runSettings, { agent: 'codex', model: null, review: true });
    assert.equal(db.getTask(task.id).validatedAt, 1234);
    // An unrelated change leaves them as they are.
    db.updateTask(task.id, { text: 'Autre texte' });
    assert.equal(db.getTask(task.id).automation, 'manual');
    assert.equal(db.getTask(task.id).validatedAt, 1234);
    assert.equal(db.updateTask(task.id, { runSettings: null }).runSettings, null);
  } finally {
    db.close();
  }
});

test('setProjectAutomationSettings writes the settings apart from the other project fields', () => {
  const db = new CerebroDatabase(join(root, 'project-settings.db'));
  try {
    const project = db.createProject('Réglages', root);
    const settings = parseAutomationSettings({ launch: 'validated', threshold: 0.8 });
    assert.equal(db.setProjectAutomationSettings(project.id, settings).automationSettings.threshold, 0.8);
    db.updateProject(project.id, { name: 'Renommé' });
    assert.equal(db.getProject(project.id).automationSettings.launch, 'validated');
    assert.equal(db.setProjectAutomationSettings('missing', settings), null);
    // A project that follows the defaults keeps a null column when another field changes.
    const plain = db.createProject('Défauts', root);
    db.updateProject(plain.id, { name: 'Défauts 2' });
    assert.equal(
      db.connection.prepare('SELECT automation_settings AS value FROM projects WHERE id = ?').get(plain.id).value,
      null,
    );
  } finally {
    db.close();
  }
});

test('a payload from a machine without analysis reads as defaults ([SPEC-PL-15])', () => {
  const project = parseProject({
    id: 'p',
    name: 'Ancien',
    path: '/x',
    createdAt: 1,
    sessionDefaults: { agent: 'claude', mode: 'auto', model: null, effort: null, prompt: '' },
  });
  assert.deepEqual(project.automationSettings, DEFAULT_AUTOMATION_SETTINGS);
  const task = parseTask({
    id: 't',
    projectId: 'p',
    text: 'x',
    status: 'todo',
    sessionId: null,
    sourceSessionId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  assert.equal(task.automation, 'auto');
  assert.equal(task.validatedAt, null);
  assert.equal(task.runSettings, null);
  assert.equal(
    parseTask({ ...task, automation: 'manual', validatedAt: 5, runSettings: { review: true, agent: 'nope' } })
      .automation,
    'manual',
  );
  assert.deepEqual(parseTask({ ...task, runSettings: { review: true, agent: 'nope' } }).runSettings, { review: true });
});

test('parseAutomationSettings fills what is missing and refuses what is invalid', () => {
  assert.equal(parseAutomationSettings({ launch: 'validated' }).threshold, 0.9);
  assert.equal(parseAutomationSettings({ launch: 'later' }).launch, 'auto');
  assert.equal(parseAutomationSettings({ threshold: 1.5 }).threshold, 0.9);
  assert.equal(parseAutomationSettings({ threshold: 0 }).threshold, 0);
  assert.deepEqual(parseAutomationSettings({ analysis: { onCreate: false } }).analysis, {
    onCreate: false,
    onDependencyDone: true,
    onDescriptionChange: true,
  });
  // Another agent does not inherit Claude's model and effort; an explicit null is kept.
  assert.deepEqual(parseAutomationSettings({ split: { agent: 'codex' } }).split, {
    agent: 'codex',
    model: null,
    effort: null,
  });
  assert.deepEqual(parseAutomationSettings({ split: { agent: 'claude', model: null, effort: 'low' } }).split, {
    agent: 'claude',
    model: null,
    effort: 'low',
  });
  assert.deepEqual(parseAutomationSettings('nope'), DEFAULT_AUTOMATION_SETTINGS);
});
