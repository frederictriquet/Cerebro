import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

// [SPEC-DEV-3] scripts/refonte-rehearse.mjs opens a copy of a real database with the code of the worktree and checks
// the result. The databases here are built by that same code in a scratch folder; the real ~/.cerebro is never
// looked at, and the scripts run with a scratch home whose .cerebro stands for the main instance.
const root = mkdtempSync(join(tmpdir(), 'cerebro-refonte-rehearse-'));
process.env.HOME = join(root, 'importer-home');
process.env.CEREBRO_DATA_DIR = join(root, 'importer-data');
for (const name of Object.keys(process.env)) {
  if (name.startsWith('CEREBRO_') && name !== 'CEREBRO_DATA_DIR') delete process.env[name];
}
const { CerebroDatabase } = await import('../server/db.ts');
const { LOT_INVARIANTS, TOPIC_TABLES, compareSchemas, extractChecks, fingerprint, lostRows, snapshot } =
  await import('../scripts/refonte-rehearse.mjs');
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
const next = (prefix) => join(root, `${prefix}-${counter++}`);

/** A database built by the worktree code, with a few rows; `edit` may then change it through a plain connection. */
function makeDatabase(edit) {
  const dir = next('db');
  mkdirSync(dir);
  const file = join(dir, 'cerebro.db');
  const db = new CerebroDatabase(file);
  const project = db.createProject('Boulangerie', join(dir, 'repo'));
  const epic = db.createEpic(project.id, 'Livraisons', 'Tournées', null);
  const first = db.createTask(project.id, 'Première étape', null, epic.id);
  const second = db.createTask(project.id, 'Seconde étape', null, epic.id);
  db.setTaskDependencies(second.id, [first.id]);
  db.createTodo('Appeler le fournisseur');
  db.close();
  if (edit !== undefined) {
    const raw = new DatabaseSync(file);
    try {
      edit(raw);
    } finally {
      raw.close();
    }
  }
  return file;
}

const script = new URL('../scripts/refonte-rehearse.mjs', import.meta.url).pathname;
function scratchHome() {
  const home = next('home');
  mkdirSync(join(home, '.cerebro'), { recursive: true });
  writeFileSync(join(home, '.cerebro', 'cerebro.db'), 'the main database');
  return home;
}
function run(home, ...args) {
  const tmp = next('tmp');
  mkdirSync(tmp);
  const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], {
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: tmp },
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { ...result, leftovers: readdirSync(tmp) };
}
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

test('a database built by the same code passes, unchanged, with nothing left behind', () => {
  const file = makeDatabase();
  const before = sha(file);
  const result = run(scratchHome(), file);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /ok {5}ouverture avec le code du worktree/);
  assert.match(result.stdout, /ok {5}integrity_check : ok/);
  assert.match(result.stdout, /ok {5}foreign_key_check : aucune violation \(avant : 0\)/);
  assert.match(result.stdout, /ok {5}lignes : aucune perdue/);
  assert.match(result.stdout, /ok {5}seconde ouverture : aucune modification/);
  assert.match(result.stdout, /ok {5}schéma identique à celui d'une base neuve : \d+ tables/);
  assert.match(result.stdout, /résultat : RÉUSSITE/);
  assert.doesNotMatch(result.stdout, /ordre des colonnes|texte SQL/);
  assert.equal(sha(file), before, 'the given copy is only read');
  assert.deepEqual(result.leftovers, [], 'the private working copy is deleted');
});

test('an older schema is upgraded without losing a row, the column order being information only', () => {
  const file = makeDatabase((raw) => raw.exec('ALTER TABLE projects DROP COLUMN paused'));
  const result = run(scratchHome(), file);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /ok {5}lignes : aucune perdue/);
  assert.match(result.stdout, /info {3}ordre des colonnes différent : projects/);
  assert.match(result.stdout, /résultat : RÉUSSITE/);
});

/** What a database written before the lot 7 lacks: the tables of the topics and the setting column of the projects. */
function dropTopics(raw) {
  for (const table of [...TOPIC_TABLES].reverse()) raw.exec(`DROP TABLE ${table}`);
  raw.exec('ALTER TABLE projects DROP COLUMN topic_settings');
}

test('a database from before the topics gets their tables empty, and the invariant of the lot says so [SPEC-TP-10]', () => {
  const file = makeDatabase(dropTopics);
  const result = run(scratchHome(), file);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /ok {5}invariants du lot : \d+ vérifiés/);
  assert.match(result.stdout, /ok {5}lignes : aucune perdue/);
  assert.match(result.stdout, /ok {5}schéma identique à celui d'une base neuve/);
  assert.match(result.stdout, /résultat : RÉUSSITE/);
});

test('the tables the invariant of the topics looks at are all those the code creates for them [SPEC-TP-10]', () => {
  const handle = new DatabaseSync(makeDatabase(), { readOnly: true });
  try {
    const created = handle
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'topic%' OR name = 'meeting_notes')")
      .all()
      .map((row) => row.name);
    assert.deepEqual([...TOPIC_TABLES].sort(), created.sort());
  } finally {
    handle.close();
  }
});

test('the invariant of the topics names what the migration alone would have filled [SPEC-TP-10]', () => {
  const invariant = LOT_INVARIANTS.at(-1);
  const file = makeDatabase((raw) => {
    raw.exec(
      `INSERT INTO topic_lots (started_at, items, by_rule, classified, unclassified, proposals) VALUES (1, 0, 0, 0, 0, 0)`,
    );
    raw.exec(`UPDATE projects SET topic_settings = '{}'`);
  });
  const handle = new DatabaseSync(file, { readOnly: true });
  try {
    const lines = invariant({ before: {}, db: handle });
    assert.deepEqual(lines, [
      'topic_lots contient 1 ligne(s) après la seule migration',
      '1 projet(s) existant(s) avec des réglages de topics',
    ]);
    assert.deepEqual(
      invariant({ before: { topics: 0 }, db: handle }),
      [],
      'a copy already migrated holds what was collected since',
    );
  } finally {
    handle.close();
  }
});

// Rebuilds `table` with its first column definition moved last, every constraint kept as the code wrote it.
function rotateColumns(raw, table) {
  const { sql } = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  const open = sql.indexOf('(');
  const close = sql.lastIndexOf(')');
  const parts = [];
  let depth = 0;
  let start = open + 1;
  for (let index = open + 1; index < close; index += 1) {
    if (sql[index] === '(') depth += 1;
    else if (sql[index] === ')') depth -= 1;
    else if (sql[index] === ',' && depth === 0) {
      parts.push(sql.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(sql.slice(start, close));
  const rotated = [...parts.slice(1), parts[0]];
  const names = rotated.map((part) => part.trim().split(/\s+/)[0]).join(', ');
  raw.exec(`ALTER TABLE ${table} RENAME TO ${table}_old; CREATE TABLE ${table} (${rotated.join(',')});`);
  raw.exec(`INSERT INTO ${table} (${names}) SELECT ${names} FROM ${table}_old; DROP TABLE ${table}_old;`);
}

test('a rebuilt table with its columns in another order is information, not a failure', () => {
  const file = makeDatabase((raw) => rotateColumns(raw, 'todos'));
  const result = run(scratchHome(), file);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /info {3}ordre des colonnes différent : todos/);
  assert.match(result.stdout, /ok {5}lignes : aucune perdue/);
  assert.match(result.stdout, /résultat : RÉUSSITE/);
});

test('a column, an index or a table that a fresh database lacks is a failure', () => {
  const file = makeDatabase((raw) => {
    raw.exec('ALTER TABLE todos ADD COLUMN stray TEXT');
    raw.exec('CREATE INDEX stray_index ON todos(text)');
    raw.exec('CREATE TABLE stray_table (id TEXT PRIMARY KEY)');
  });
  const result = run(scratchHome(), file);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /ÉCHEC {2}schéma : todos : colonne en trop stray/);
  assert.match(result.stdout, /ÉCHEC {2}schéma : index en trop : stray_index/);
  assert.match(result.stdout, /ÉCHEC {2}schéma : table en trop \(absente d'une base neuve\) : stray_table/);
  assert.match(result.stdout, /résultat : ÉCHEC \(3 problèmes\)/);
});

test('a foreign key violation is a failure, and says it was already there', () => {
  const file = makeDatabase((raw) => {
    raw.exec('PRAGMA foreign_keys = OFF');
    raw.exec(
      "INSERT INTO tasks (id, project_id, text, status, created_at, updated_at, execution) VALUES ('orphan', 'no-such-project', 'Orpheline', 'todo', 1, 1, '{\"type\":\"llm\"}')",
    );
  });
  const result = run(scratchHome(), file);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /ÉCHEC {2}foreign_key_check : 1 violation\(s\) dans tasks \(avant : 1\)/);
});

test('it refuses the main database, a missing file, a directory, a foreign file and a bad command line', () => {
  const home = scratchHome();
  const mainDatabase = join(home, '.cerebro', 'cerebro.db');
  const before = sha(mainDatabase);
  const foreign = join(next('foreign'));
  writeFileSync(foreign, 'not a database at all, but long enough to read a header from');
  const directory = next('directory');
  mkdirSync(directory);
  for (const [args, message] of [
    [[mainDatabase], /refus : .*(dossier de données|base de l'instance principale)/],
    [[join(home, '.cerebro', 'other.db')], /refus : .*dossier de données/],
    [[next('missing')], /refus : .* n'est pas un fichier/],
    [[directory], /refus : .* n'est pas un fichier/],
    [[foreign], /refus : .* n'est pas une base SQLite/],
    [[], /refus : Usage/],
    [['--help'], /refus : Usage/],
    [[foreign, 'extra'], /refus : Usage/],
  ]) {
    const result = run(home, ...args);
    assert.equal(result.status, 1, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, message, args.join(' '));
    assert.deepEqual(result.leftovers, [], `${args.join(' ')}: nothing was created`);
  }
  assert.equal(sha(mainDatabase), before, 'the main database is untouched');
});

test('lost rows are named, unless a lot lists the table as allowed to shrink', () => {
  assert.deepEqual(lostRows({ a: 3, b: 2, c: 0 }, { a: 3, b: 3, c: 0, d: 5 }), []);
  assert.deepEqual(lostRows({ a: 3, b: 2 }, { a: 1, b: 2 }), ['a : 3 lignes avant, 1 après']);
  assert.deepEqual(lostRows({ a: 3, b: 2 }, { a: 3 }), ['b supprimée (2 lignes)']);
  assert.deepEqual(lostRows({ a: 3 }, { a: 1 }, new Set(['a'])), []);
});

test('schema comparison separates real differences from column order and SQL text', () => {
  const build = (sql) => {
    const db = new DatabaseSync(':memory:');
    db.exec(sql);
    const result = snapshot(db);
    db.close();
    return result;
  };
  const base = build(`
    CREATE TABLE parent (id TEXT PRIMARY KEY);
    CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'a' CHECK (kind IN ('a', 'b')), UNIQUE (parent_id, kind));
    CREATE INDEX child_parent ON child(parent_id);
    CREATE TRIGGER child_touch AFTER INSERT ON child BEGIN SELECT 1; END;
  `);
  const quotedAndReordered = build(`
    CREATE TABLE "parent" (id TEXT PRIMARY KEY);
    CREATE TABLE "child" (kind TEXT NOT NULL DEFAULT 'a' CHECK (kind IN ('a',  'b')), id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE CASCADE, UNIQUE (parent_id, kind));
    CREATE INDEX child_parent ON child(parent_id);
    CREATE TRIGGER child_touch AFTER INSERT ON child BEGIN SELECT 1; END;
  `);
  assert.deepEqual(compareSchemas(quotedAndReordered, base), {
    problems: [],
    notes: ['ordre des colonnes différent : child', 'texte SQL différent : child'],
  });
  const changed = build(`
    CREATE TABLE parent (id TEXT PRIMARY KEY);
    CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE SET NULL,
      kind TEXT NOT NULL DEFAULT 'a' CHECK (kind IN ('a', 'c')), UNIQUE (kind));
    CREATE TRIGGER child_touch AFTER INSERT ON child BEGIN SELECT 2; END;
  `);
  const { problems } = compareSchemas(changed, base);
  assert.deepEqual(problems, [
    'child : clés étrangères différentes (1 au lieu de 1)',
    'child : contraintes CHECK différentes (1 au lieu de 1)',
    'child : contraintes UNIQUE différentes (1 au lieu de 1)',
    'index manquant : child_parent',
    'déclencheur différent : child_touch',
  ]);
  assert.deepEqual(extractChecks("CREATE TABLE t (a TEXT CHECK (a IN ('x)', 'y')), b INT CHECK(b > (1 + 2)))"), [
    "a IN ('x)', 'y')",
    'b > (1 + 2)',
  ]);
});

test('the fingerprint of a database changes with one row and names the table that changed', () => {
  const original = makeDatabase();
  const copy = next('copy');
  copyFileSync(original, copy);
  const read = (file) => {
    const db = new DatabaseSync(file);
    try {
      return fingerprint(db);
    } finally {
      db.close();
    }
  };
  const before = read(original);
  assert.ok(Object.keys(before.perTable).length > 20);
  assert.deepEqual(read(copy), before, 'identical files give the same fingerprint');
  const raw = new DatabaseSync(copy);
  raw.exec("UPDATE todos SET text = 'Une autre ligne'");
  raw.close();
  const after = read(copy);
  assert.notEqual(after.all, before.all);
  assert.deepEqual(
    Object.keys(after.perTable).filter((name) => after.perTable[name] !== before.perTable[name]),
    ['todos'],
  );
});
