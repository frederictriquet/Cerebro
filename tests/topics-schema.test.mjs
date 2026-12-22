import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, mock, test } from 'node:test';
import { createFromTemplate } from './fixtures/schema-templates.mjs';
import { makeSession } from './fixtures/topic-fixtures.mjs';

// [SPEC-TP-10] [SPEC-DEV-4] The tables of the topics and the settings column of the projects reach a database
// written by master's code and one written by the planner (lot 6); a second opening changes nothing.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-topics-schema-'));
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

const TABLES = [
  'topics',
  'topic_sources',
  'topic_items',
  'topic_proposals',
  'topic_syntheses',
  'topic_subscriptions',
  'topic_lots',
  'meeting_notes',
];

/** The database of the planner, without what the topics add: the lot 7 tables and column are dropped. */
function lot6Database(file) {
  new CerebroDatabase(file).close();
  const raw = new DatabaseSync(file);
  try {
    raw.exec('PRAGMA foreign_keys = OFF');
    for (const table of [...TABLES].reverse()) raw.exec(`DROP TABLE ${table}`);
    raw.exec('ALTER TABLE projects DROP COLUMN topic_settings');
  } finally {
    raw.close();
  }
}

let counter = 0;
for (const kind of ['real', 'fresh', 'lot6']) {
  test(`a database with the ${kind} schema gains the topic tables and the project column, its projects read the default settings, and a second opening changes nothing`, () => {
    const file = join(root, `${kind}-${counter++}.db`);
    if (kind === 'lot6') lot6Database(file);
    else createFromTemplate(kind, file);
    const raw = new DatabaseSync(file);
    try {
      raw.prepare("INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'Avant', '/tmp/avant', 1)").run();
    } finally {
      raw.close();
    }
    for (const table of TABLES) assert.equal(tablesOf(file).includes(table), false, `${table} absent d’abord`);
    assert.equal(columnsOf(file, 'projects').includes('topic_settings'), false);

    const db = new CerebroDatabase(file);
    try {
      const project = db.getProject('p1');
      assert.deepEqual(project.topicSettings, {
        sources: ['slack', 'ci', 'prompt', 'turn', 'meeting'],
        threshold: 0.75,
        keepUnclassifiedDays: 30,
        injectNews: true,
      });
      assert.equal(project.name, 'Avant');
    } finally {
      db.close();
    }
    for (const table of TABLES) {
      assert.ok(tablesOf(file).includes(table), table);
      assert.equal(rowsOf(file, `SELECT COUNT(*) AS n FROM ${table}`)[0].n, 0, `${table} starts empty`);
    }
    assert.ok(columnsOf(file, 'projects').includes('topic_settings'));
    assert.equal(rowsOf(file, 'SELECT topic_settings AS s FROM projects')[0].s, null, 'no value is written for it');

    const schema = schemaOf(file);
    new CerebroDatabase(file).close();
    assert.deepEqual(schemaOf(file), schema);
  });
}

test('a source remembers when it was followed, 0 when nobody said, and a table written without the column gets it', () => {
  const file = join(root, 'sources-since.db');
  const first = topics('sources-since.db');
  try {
    const id = first.topic();
    first.sql.prepare("INSERT INTO topic_sources (topic_id, kind, ref) VALUES (?, 'file', 'A.md')").run(id);
    first.sql
      .prepare("INSERT INTO topic_sources (topic_id, kind, ref, created_at) VALUES (?, 'file', 'B.md', 7)")
      .run(id);
    assert.deepEqual(
      first.sql
        .prepare('SELECT ref, created_at FROM topic_sources ORDER BY ref')
        .all()
        .map((row) => ({ ...row })),
      [
        { ref: 'A.md', created_at: 0 },
        { ref: 'B.md', created_at: 7 },
      ],
    );
    first.sql.exec('DROP INDEX topic_sources_ref; ALTER TABLE topic_sources DROP COLUMN created_at');
  } finally {
    first.db.close();
  }
  assert.equal(columnsOf(file, 'topic_sources').includes('created_at'), false);
  new CerebroDatabase(file).close();
  assert.equal(columnsOf(file, 'topic_sources').includes('created_at'), true);
  assert.deepEqual(
    rowsOf(file, 'SELECT ref, created_at FROM topic_sources ORDER BY ref').map((row) => ({ ...row })),
    [
      { ref: 'A.md', created_at: 0 },
      { ref: 'B.md', created_at: 0 },
    ],
  );
});

/** A database with a project and a session, and the rows of the topics added by hand. */
function topics(name) {
  const db = new CerebroDatabase(join(root, name));
  const project = db.createProject('Topics', root);
  const sql = db.connection;
  let n = 0;
  const topic = (over = {}) => {
    const row = { id: `t${++n}`, slug: `slug-${n}`, title: 'Titre', project_id: null, ...over };
    sql
      .prepare('INSERT INTO topics (id, slug, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)')
      .run(row.id, row.slug, row.project_id, row.title);
    return row.id;
  };
  const item = (over = {}) => {
    const row = {
      id: `i${++n}`,
      source: 'slack',
      source_ref: null,
      topic_id: null,
      session_id: null,
      project_id: null,
      lot_id: null,
      ...over,
    };
    sql
      .prepare(
        `INSERT INTO topic_items (id, source, source_ref, topic_id, session_id, project_id, lot_id, text, occurred_at, collected_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'texte', 1, 1)`,
      )
      .run(row.id, row.source, row.source_ref, row.topic_id, row.session_id, row.project_id, row.lot_id);
    return row.id;
  };
  const count = (table) => sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  return { db, sql, project, topic, item, count };
}

test('a topic has a unique slug, a known status and a threshold in ]0, 1], and defaults to followed and 0.75', () => {
  const { db, sql, project, topic } = topics('topics.db');
  try {
    const first = topic({ slug: 'agenda' });
    assert.throws(() => topic({ slug: 'agenda' }), /UNIQUE/, 'a slug names one topic');
    assert.throws(
      () => sql.prepare("UPDATE topics SET status = 'paused' WHERE id = ?").run(first),
      /CHECK/,
      'active or archived',
    );
    assert.throws(() => sql.prepare('UPDATE topics SET threshold = 0 WHERE id = ?').run(first), /CHECK/);
    assert.throws(() => sql.prepare('UPDATE topics SET threshold = 1.5 WHERE id = ?').run(first), /CHECK/);
    sql.prepare('UPDATE topics SET threshold = 1 WHERE id = ?').run(first);
    assert.throws(() => sql.prepare('UPDATE topics SET followed = 2 WHERE id = ?').run(first), /CHECK/);
    const row = sql.prepare('SELECT * FROM topics WHERE slug = ?').get('agenda');
    assert.equal(row.status, 'active');
    assert.equal(row.followed, 1);
    assert.equal(row.synthesis_version, 0);
    assert.equal(row.keywords, '[]');
    assert.equal(row.accepts, '["slack","ci","prompt","turn","meeting"]');
    const own = topic({ project_id: project.id });
    assert.equal(db.deleteProject(project.id), true);
    assert.equal(
      sql.prepare('SELECT project_id AS p FROM topics WHERE id = ?').get(own).p,
      null,
      'a topic outlives its project, as one without project',
    );
  } finally {
    db.close();
  }
});

test('what a topic follows has a known kind, is stored once and goes with its topic', () => {
  const { db, sql, topic, count } = topics('sources.db');
  try {
    const id = topic();
    const follow = (kind, ref, topicId = id) =>
      sql.prepare('INSERT INTO topic_sources (topic_id, kind, ref) VALUES (?, ?, ?)').run(topicId, kind, ref);
    for (const kind of ['slack', 'branch', 'file', 'task', 'meeting']) follow(kind, `ref-${kind}`);
    assert.throws(() => follow('mail', 'x'), /CHECK/);
    assert.throws(() => follow('slack', 'ref-slack'), /UNIQUE/);
    follow('slack', 'ref-slack', topic());
    assert.equal(count('topic_sources'), 6);
    sql.prepare('DELETE FROM topics WHERE id = ?').run(id);
    assert.equal(count('topic_sources'), 1, 'its sources went with it');
    assert.throws(() => follow('slack', 'orphan', 'nobody'), /FOREIGN KEY/);
  } finally {
    db.close();
  }
});

test('an item has a known source and attach mode, a reference stored once, and leaves with its topic or stays without its session', () => {
  const { db, sql, project, topic, item, count } = topics('items.db');
  try {
    const id = topic();
    assert.throws(() => item({ source: 'mail' }), /CHECK/);
    assert.throws(() => sql.prepare("UPDATE topic_items SET attach_mode = 'guess' WHERE id = ?").run(item()), /CHECK/);
    for (const mode of ['thread', 'branch', 'session', 'file', 'task', 'meeting', 'classified', 'manual'])
      sql.prepare('UPDATE topic_items SET attach_mode = ? WHERE id = ?').run(mode, item());
    item({ source: 'slack', source_ref: 'C1:1.1' });
    assert.throws(() => item({ source: 'slack', source_ref: 'C1:1.1' }), /UNIQUE/, 'the same message is stored once');
    item({ source: 'ci', source_ref: 'C1:1.1' });
    item({ source: 'slack', source_ref: null });
    item({ source: 'slack', source_ref: null });
    assert.equal(count('topic_items'), 13, 'items without a reference are never the same item');

    const attached = item({ topic_id: id });
    const near = sql.prepare('UPDATE topic_items SET nearest_topic_id = ? WHERE id = ?');
    const waiting = item();
    near.run(id, waiting);
    sql.prepare('DELETE FROM topics WHERE id = ?').run(id);
    assert.equal(
      sql.prepare('SELECT 1 FROM topic_items WHERE id = ?').get(attached),
      undefined,
      'a contribution goes with its topic',
    );
    assert.equal(
      sql.prepare('SELECT nearest_topic_id AS n FROM topic_items WHERE id = ?').get(waiting).n,
      null,
      'an item « À classer » stays and forgets the topic that was nearest',
    );

    assert.throws(() => item({ session_id: 'nobody' }), /FOREIGN KEY/);
    const session = makeSession(db, project);
    const spoken = item({ session_id: session.id });
    sql.prepare('DELETE FROM sessions WHERE id = ?').run(session.id);
    assert.equal(
      sql.prepare('SELECT session_id AS s FROM topic_items WHERE id = ?').get(spoken).s,
      null,
      'an item outlives the session that produced it',
    );
    assert.throws(() => item({ project_id: 'nobody' }), /FOREIGN KEY/);
    const owned = item({ project_id: project.id });
    db.deleteProject(project.id);
    assert.equal(sql.prepare('SELECT project_id AS p FROM topic_items WHERE id = ?').get(owned).p, null);
  } finally {
    db.close();
  }
});

test('a batch that is deleted leaves its items waiting again, and the proposals, versions and subscriptions have their keys', () => {
  const { db, sql, project, topic, item, count } = topics('lots.db');
  try {
    sql.prepare('INSERT INTO topic_lots (started_at) VALUES (5)').run();
    const lot = sql.prepare('SELECT id FROM topic_lots').get().id;
    const tried = item({ lot_id: lot });
    sql.prepare('DELETE FROM topic_lots WHERE id = ?').run(lot);
    assert.equal(sql.prepare('SELECT lot_id AS l FROM topic_items WHERE id = ?').get(tried).l, null);

    assert.throws(
      () =>
        sql
          .prepare(
            "INSERT INTO topic_proposals (id, title, score, status, created_at) VALUES ('x', 'T', 0.9, 'maybe', 1)",
          )
          .run(),
      /CHECK/,
    );
    sql.prepare("INSERT INTO topic_proposals (id, title, score, created_at) VALUES ('x', 'T', 0.9, 1)").run();
    const proposal = sql.prepare("SELECT * FROM topic_proposals WHERE id = 'x'").get();
    assert.equal(proposal.status, 'open');
    assert.equal(proposal.item_ids, '[]');
    assert.equal(proposal.notified_at, null);

    const id = topic();
    const version = sql.prepare(
      "INSERT INTO topic_syntheses (topic_id, version, content, created_at) VALUES (?, ?, '{}', 1)",
    );
    version.run(id, 1);
    assert.throws(() => version.run(id, 1), /UNIQUE|PRIMARY/, 'one row per version');
    version.run(id, 2);
    assert.throws(() => version.run('nobody', 1), /FOREIGN KEY/);
    assert.throws(
      () =>
        sql
          .prepare("INSERT INTO topic_subscriptions (topic_id, session_id, created_at) VALUES (?, 'nobody', 1)")
          .run(id),
      /FOREIGN KEY/,
      'only a session that exists can subscribe',
    );
    const owner = makeSession(db, project);
    sql
      .prepare('INSERT INTO topic_subscriptions (topic_id, session_id, created_at) VALUES (?, ?, 1)')
      .run(id, owner.id);
    assert.equal(sql.prepare('SELECT last_version AS v FROM topic_subscriptions').get().v, 0);
    assert.throws(
      () =>
        sql
          .prepare('INSERT INTO topic_subscriptions (topic_id, session_id, created_at) VALUES (?, ?, 1)')
          .run(id, owner.id),
      /UNIQUE|PRIMARY/,
      'a session subscribes once',
    );
    sql.prepare('DELETE FROM sessions WHERE id = ?').run(owner.id);
    assert.equal(count('topic_subscriptions'), 0, 'a deleted session loses its subscriptions');
    sql.prepare('DELETE FROM topics WHERE id = ?').run(id);
    assert.equal(count('topic_syntheses'), 0, 'the versions go with the topic');
  } finally {
    db.close();
  }
});

test('a note is kept once for a meeting and takes the time it was written', () => {
  const { db, sql, count } = topics('notes.db');
  try {
    const add = (key) =>
      sql
        .prepare(
          'INSERT INTO meeting_notes (id, event_key, title, start, text, created_at, updated_at) VALUES (?, ?, ?, 1, ?, 2, 2)',
        )
        .run(randomUUID(), key, 'Point', 'texte');
    add('a');
    assert.throws(() => add('a'), /UNIQUE.*event_key/, 'a second note for the same event');
    add('b');
    assert.equal(count('meeting_notes'), 2);
  } finally {
    db.close();
  }
});

test('a contribution is unread by default, and a table written without the column gets it with every contribution unread', () => {
  const file = join(root, 'synthesized.db');
  const first = topics('synthesized.db');
  try {
    const id = first.topic();
    first.sql
      .prepare(
        "INSERT INTO topic_items (id, source, text, occurred_at, collected_at, topic_id) VALUES ('i1', 'slack', 't', 1, 1, ?)",
      )
      .run(id);
    assert.equal(first.sql.prepare("SELECT synthesized AS s FROM topic_items WHERE id = 'i1'").get().s, 0);
    first.sql.prepare("UPDATE topic_items SET synthesized = 1 WHERE id = 'i1'").run();
    first.sql.exec('DROP INDEX topic_items_unread; ALTER TABLE topic_items DROP COLUMN synthesized');
  } finally {
    first.db.close();
  }
  assert.equal(columnsOf(file, 'topic_items').includes('synthesized'), false);
  new CerebroDatabase(file).close();
  assert.equal(columnsOf(file, 'topic_items').includes('synthesized'), true);
  assert.equal(rowsOf(file, "SELECT synthesized AS s FROM topic_items WHERE id = 'i1'")[0].s, 0);
  assert.equal(
    rowsOf(file, "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'topic_items_unread'").length,
    1,
  );
});
