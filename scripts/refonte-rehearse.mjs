#!/usr/bin/env node
// Rehearsal of the migrations on a copy of a real database. [SPEC-DEV-3]
//   sqlite3 -readonly ~/.cerebro/cerebro.db ".backup <temp dir>/cerebro.db"
//   node scripts/refonte-rehearse.mjs <temp dir>/cerebro.db
// Opening a database with CerebroDatabase runs every migration and seed of the constructor (server/db.ts), so the
// copy is never opened as given: it is copied once more to a private directory, which is deleted at the end, and
// the given file is only read. The script refuses the main instance's own database (scripts/refonte-guard.mjs).
// It checks, in this order: the row count of every table, the opening with the code of this worktree,
// PRAGMA integrity_check, PRAGMA foreign_key_check, that no row was lost, the invariants of the lots
// (LOT_INVARIANTS), that a second opening changes nothing, and that the schema equals the one of a fresh database
// built by the same code (tables, columns, foreign keys, CHECK constraints, indexes, triggers). A different column
// order or SQL text is reported as information only. The server never starts on the copy: its projects point at real
// folders, on which its background tasks would act.
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  closeSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertNotMainDatabase, Refusal } from './refonte-guard.mjs';

const USAGE = 'Usage : node scripts/refonte-rehearse.mjs <copie de la base>';
const SQLITE_HEADER = 'SQLite format 3\0';

const count = (db, sql) => Number(db.prepare(sql).get().n);

/** The tables `migrateTopics` creates ([SPEC-TP-10]). */
export const TOPIC_TABLES = [
  'topics',
  'topic_sources',
  'topic_lots',
  'topic_items',
  'topic_proposals',
  'topic_syntheses',
  'topic_subscriptions',
  'meeting_notes',
];

/**
 * Invariants of the lots, each `({ before, after, db }) => string[]` returning one line per violation, with `before`
 * and `after` the row counts per table and `db` a read-only handle on the migrated copy. A lot that changes the
 * data adds its own here (example: existing projects are « after my validation », no task is launched). None at lot 0:
 * the code is master's, which changes nothing.
 */
export const LOT_INVARIANTS = [
  // [SPEC-PL-11] [SPEC-PL-13] Lot 4: the projects of a copy written before the lot all existed before the migration
  // and wait for their owner's click; no task is analyzed, split, questioned or validated by the migration alone.
  ({ before, db }) => {
    // A copy already migrated by this lot's code holds projects created since: only a database from before checks.
    if (before.task_analyses !== undefined) return [];
    const lines = [];
    const notValidated = count(
      db,
      `SELECT COUNT(*) AS n FROM projects WHERE automation_settings IS NOT '{"launch":"validated"}'`,
    );
    if (notValidated > 0) lines.push(`${notValidated} projet(s) existant(s) hors de « launch: validated »`);
    const notAuto = count(db, `SELECT COUNT(*) AS n FROM tasks WHERE automation != 'auto' OR validated_at IS NOT NULL`);
    if (notAuto > 0) lines.push(`${notAuto} tâche(s) existante(s) hors de automation = 'auto' sans validation`);
    for (const table of ['task_analyses', 'task_subtasks', 'task_questions', 'subtask_prerequisites', 'task_events']) {
      const rows = count(db, `SELECT COUNT(*) AS n FROM ${table}`);
      if (rows > 0) lines.push(`${table} contient ${rows} ligne(s) après la seule migration`);
    }
    return lines;
  },
  // [SPEC-TP-10] Lot 7: a copy written before the lot gets the tables of the topics, all empty and with no project
  // carrying topic settings: nothing is collected, classified or synthesized by the migration alone.
  ({ before, db }) => {
    // A copy already migrated by this lot's code holds what was collected since: only a database from before checks.
    if (before.topics !== undefined) return [];
    const lines = [];
    for (const table of TOPIC_TABLES) {
      const rows = count(db, `SELECT COUNT(*) AS n FROM ${table}`);
      if (rows > 0) lines.push(`${table} contient ${rows} ligne(s) après la seule migration`);
    }
    const withSettings = count(db, 'SELECT COUNT(*) AS n FROM projects WHERE topic_settings IS NOT NULL');
    if (withSettings > 0) lines.push(`${withSettings} projet(s) existant(s) avec des réglages de topics`);
    return lines;
  },
];

/** Tables whose rows a lot removes on purpose; any other table may only keep or gain rows. None at lot 0. */
export const TABLES_ALLOWED_TO_SHRINK = new Set();

// Whitespace collapsed and plain identifiers unquoted: SQLite quotes a table name when it renames it during a table
// rebuild (`CREATE TABLE "epic_runs"`), which says nothing about the table.
const collapse = (sql) =>
  (sql ?? '')
    .replace(/"([A-Za-z_][A-Za-z0-9_]*)"/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

function userTables(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name);
}

export function tableCounts(db) {
  return Object.fromEntries(
    userTables(db).map((name) => [name, db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n]),
  );
}

/** One line per table that lost rows, or vanished, without being listed in TABLES_ALLOWED_TO_SHRINK. */
export function lostRows(before, after, allowedToShrink = TABLES_ALLOWED_TO_SHRINK) {
  const lost = [];
  for (const [name, count] of Object.entries(before)) {
    if (after[name] === undefined) lost.push(`${name} supprimée (${count} lignes)`);
    else if (after[name] < count && !allowedToShrink.has(name)) {
      lost.push(`${name} : ${count} lignes avant, ${after[name]} après`);
    }
  }
  return lost;
}

function foreignKeyViolations(db) {
  return db.prepare('PRAGMA foreign_key_check').all();
}

function integrityLines(db) {
  return db
    .prepare('PRAGMA integrity_check')
    .all()
    .map((row) => row.integrity_check);
}

// Rows as text, with what JSON cannot say (big integers, blobs) spelled out.
const rowText = (_key, value) =>
  typeof value === 'bigint' ? `${value}n` : value instanceof Uint8Array ? Buffer.from(value).toString('base64') : value;

/** Hash of the whole logical content: the schema rows of sqlite_master and every row of every table. */
export function fingerprint(db) {
  const perTable = {};
  const all = createHash('sha256');
  const feed = (hash, text) => {
    hash.update(text);
    hash.update('\n');
  };
  for (const row of db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all()) {
    feed(all, JSON.stringify(row));
  }
  for (const name of userTables(db)) {
    const hash = createHash('sha256');
    const statement = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`);
    statement.setReadBigInts(true);
    for (const row of statement.iterate()) feed(hash, JSON.stringify(row, rowText));
    perTable[name] = hash.digest('hex');
    feed(all, `${name} ${perTable[name]}`);
  }
  return { all: all.digest('hex'), perTable };
}

/** Text of each `CHECK (…)` of a CREATE TABLE statement, balanced and whitespace-collapsed, sorted. */
export function extractChecks(sql) {
  const checks = [];
  const pattern = /\bCHECK\s*\(/gi;
  for (let match = pattern.exec(sql ?? ''); match !== null; match = pattern.exec(sql)) {
    let depth = 1;
    let quote = null;
    let index = pattern.lastIndex;
    for (; index < sql.length && depth > 0; index += 1) {
      const character = sql[index];
      if (quote !== null) {
        if (character === quote) quote = null;
      } else if (character === "'" || character === '"') quote = character;
      else if (character === '(') depth += 1;
      else if (character === ')') depth -= 1;
    }
    checks.push(collapse(sql.slice(pattern.lastIndex, index - 1)));
    pattern.lastIndex = index;
  }
  return checks.sort();
}

/** The structure of a database: what the comparison looks at, keyed by name. */
export function snapshot(db) {
  const tables = {};
  for (const { name, sql } of db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()) {
    const info = db.prepare(`PRAGMA table_info("${name}")`).all();
    const uniques = db
      .prepare(`PRAGMA index_list("${name}")`)
      .all()
      .filter((index) => index.unique === 1 && index.origin !== 'pk')
      .map((index) =>
        db
          .prepare(`PRAGMA index_info("${index.name}")`)
          .all()
          .map((column) => column.name)
          .join(','),
      )
      .sort();
    tables[name] = {
      order: info.map((column) => column.name),
      columns: Object.fromEntries(
        info.map((column) => [
          column.name,
          `${column.type} notnull=${column.notnull} default=${column.dflt_value} pk=${column.pk}`,
        ]),
      ),
      foreignKeys: db
        .prepare(`PRAGMA foreign_key_list("${name}")`)
        .all()
        .map((fk) => `${fk.from} -> ${fk.table}.${fk.to} update=${fk.on_update} delete=${fk.on_delete}`)
        .sort(),
      checks: extractChecks(sql),
      uniques,
      sql: collapse(sql),
    };
  }
  const named = (type) =>
    Object.fromEntries(
      db
        .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%'")
        .all(type)
        .map((row) => [row.name, `${row.tbl_name}: ${collapse(row.sql)}`]),
    );
  return { tables, indexes: named('index'), triggers: named('trigger') };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * `actual` against `fresh`, two snapshots. `problems` are real differences; `notes` are the differences that do not
 * change what the code reads or writes: the order of the columns and the text of a CREATE TABLE.
 */
export function compareSchemas(actual, fresh) {
  const problems = [];
  const notes = [];
  const names = [...new Set([...Object.keys(actual.tables), ...Object.keys(fresh.tables)])].sort();
  const reorder = [];
  const reword = [];
  for (const name of names) {
    const [a, f] = [actual.tables[name], fresh.tables[name]];
    if (a === undefined) {
      problems.push(`table manquante : ${name}`);
      continue;
    }
    if (f === undefined) {
      problems.push(`table en trop (absente d'une base neuve) : ${name}`);
      continue;
    }
    for (const column of Object.keys(f.columns)) {
      if (a.columns[column] === undefined) problems.push(`${name} : colonne manquante ${column}`);
      else if (a.columns[column] !== f.columns[column]) {
        problems.push(`${name}.${column} : « ${a.columns[column]} » au lieu de « ${f.columns[column]} »`);
      }
    }
    for (const column of Object.keys(a.columns)) {
      if (f.columns[column] === undefined) problems.push(`${name} : colonne en trop ${column}`);
    }
    for (const [label, key] of [
      ['clés étrangères', 'foreignKeys'],
      ['contraintes CHECK', 'checks'],
      ['contraintes UNIQUE', 'uniques'],
    ]) {
      if (!same(a[key], f[key]))
        problems.push(`${name} : ${label} différentes (${a[key].length} au lieu de ${f[key].length})`);
    }
    if (!same([...a.order].sort(), [...f.order].sort())) continue;
    if (!same(a.order, f.order)) reorder.push(name);
    if (a.sql !== f.sql) reword.push(name);
  }
  for (const [label, key] of [
    ['index', 'indexes'],
    ['déclencheur', 'triggers'],
  ]) {
    for (const name of [...new Set([...Object.keys(actual[key]), ...Object.keys(fresh[key])])].sort()) {
      if (actual[key][name] === undefined) problems.push(`${label} manquant : ${name}`);
      else if (fresh[key][name] === undefined) problems.push(`${label} en trop : ${name}`);
      else if (actual[key][name] !== fresh[key][name]) problems.push(`${label} différent : ${name}`);
    }
  }
  if (reorder.length > 0) notes.push(`ordre des colonnes différent : ${reorder.join(', ')}`);
  if (reword.length > 0) notes.push(`texte SQL différent : ${reword.join(', ')}`);
  return { problems, notes };
}

function readHeader(file) {
  const descriptor = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(16);
    readSync(descriptor, buffer, 0, 16, 0);
    return buffer.toString('latin1');
  } finally {
    closeSync(descriptor);
  }
}

// config.ts reads CEREBRO_* and the personal folder at import: both are set to the private directory first.
async function loadDatabaseClass(scratch) {
  for (const name of Object.keys(process.env)) if (name.startsWith('CEREBRO_')) delete process.env[name];
  process.env.HOME = scratch;
  process.env.CEREBRO_DATA_DIR = join(scratch, 'data');
  return (await import(new URL('../server/db.ts', import.meta.url).href)).CerebroDatabase;
}

/**
 * Runs the rehearsal on `copy`; returns `{ ok, lines }`. Throws a Refusal for a path it must not open. Meant for a
 * process of its own (the command line): it replaces HOME and the CEREBRO_* variables before loading server/db.ts.
 */
export async function rehearse(copy, home = homedir()) {
  const source = assertNotMainDatabase(resolve(copy), home);
  if (!statSync(source, { throwIfNoEntry: false })?.isFile()) throw new Refusal(`${source} n'est pas un fichier`);
  if (readHeader(source) !== SQLITE_HEADER) throw new Refusal(`${source} n'est pas une base SQLite`);

  const lines = [];
  const failures = [];
  const ok = (text) => lines.push(`  ok     ${text}`);
  const info = (text) => lines.push(`  info   ${text}`);
  const fail = (text) => {
    lines.push(`  ÉCHEC  ${text}`);
    failures.push(text);
  };

  const scratch = mkdtempSync(join(tmpdir(), 'cerebro-rehearse-'));
  chmodSync(scratch, 0o700);
  try {
    mkdirSync(join(scratch, 'data'));
    mkdirSync(join(scratch, 'fresh'));
    const work = join(scratch, 'work.db');
    const freshPath = join(scratch, 'fresh', 'cerebro.db');
    copyFileSync(source, work);
    lines.push(`copie de travail jetable (supprimée à la fin) : ${work}`);

    const readOnly = (path) => new DatabaseSync(path, { readOnly: true });
    let handle = readOnly(work);
    const before = tableCounts(handle);
    const violationsBefore = foreignKeyViolations(handle).length;
    handle.close();
    const rowsBefore = Object.values(before).reduce((sum, n) => sum + n, 0);
    lines.push(`avant : ${Object.keys(before).length} tables, ${rowsBefore} lignes`);

    const CerebroDatabase = await loadDatabaseClass(scratch);
    new CerebroDatabase(work).close();
    ok('ouverture avec le code du worktree : migrations et semis exécutés');

    handle = readOnly(work);
    const after = tableCounts(handle);
    const integrity = integrityLines(handle);
    if (integrity.length === 1 && integrity[0] === 'ok') ok('integrity_check : ok');
    else fail(`integrity_check : ${integrity.slice(0, 5).join(' | ')}`);
    const violations = foreignKeyViolations(handle);
    if (violations.length === 0) ok(`foreign_key_check : aucune violation (avant : ${violationsBefore})`);
    else {
      const tables = [...new Set(violations.map((row) => row.table))].join(', ');
      fail(`foreign_key_check : ${violations.length} violation(s) dans ${tables} (avant : ${violationsBefore})`);
    }

    const lost = lostRows(before, after);
    if (lost.length === 0) ok('lignes : aucune perdue');
    else fail(`lignes perdues : ${lost.join(' ; ')}`);
    const rowsAfter = Object.values(after).reduce((sum, n) => sum + n, 0);
    if (rowsAfter !== rowsBefore)
      info(`lignes après migration : ${rowsAfter} (${rowsAfter - rowsBefore} ajoutées par les semis)`);

    const invariants = LOT_INVARIANTS.flatMap((invariant) => invariant({ before, after, db: handle }));
    if (LOT_INVARIANTS.length === 0) info('invariants du lot : aucun (le code est celui de master)');
    else if (invariants.length === 0) ok(`invariants du lot : ${LOT_INVARIANTS.length} vérifiés`);
    else for (const line of invariants) fail(`invariant : ${line}`);

    const first = fingerprint(handle);
    const afterSchema = snapshot(handle);
    handle.close();
    new CerebroDatabase(work).close();
    handle = readOnly(work);
    const second = fingerprint(handle);
    handle.close();
    if (first.all === second.all) ok('seconde ouverture : aucune modification');
    else {
      const changed = Object.keys(first.perTable).filter((name) => first.perTable[name] !== second.perTable[name]);
      fail(`seconde ouverture : le contenu change (${changed.length > 0 ? changed.join(', ') : 'schéma'})`);
    }

    new CerebroDatabase(freshPath).close();
    handle = readOnly(freshPath);
    const freshSchema = snapshot(handle);
    handle.close();
    const { problems, notes } = compareSchemas(afterSchema, freshSchema);
    const tables = Object.keys(freshSchema.tables).length;
    if (problems.length === 0) {
      ok(
        `schéma identique à celui d'une base neuve : ${tables} tables, ${Object.keys(freshSchema.indexes).length} index, ${Object.keys(freshSchema.triggers).length} déclencheurs`,
      );
    } else for (const problem of problems) fail(`schéma : ${problem}`);
    for (const note of notes) info(note);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  lines.push(
    failures.length === 0
      ? 'résultat : RÉUSSITE'
      : `résultat : ÉCHEC (${failures.length} problème${failures.length > 1 ? 's' : ''})`,
  );
  return { ok: failures.length === 0, lines };
}

async function main() {
  const [copy, ...rest] = process.argv.slice(2);
  try {
    if (copy === undefined || rest.length > 0 || copy.startsWith('--')) throw new Refusal(USAGE);
    console.log(`[refonte] répétition de la migration sur une copie de ${resolve(copy)}`);
    const result = await rehearse(copy);
    for (const line of result.lines) console.log(line);
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error(
      error instanceof Refusal ? `[refonte] refus : ${error.message}` : `[refonte] échec : ${error.message}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) await main();
