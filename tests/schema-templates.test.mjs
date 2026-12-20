import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { createFromTemplate } from './fixtures/schema-templates.mjs';

// [SPEC-DEV-4] The two schema templates of tests/fixtures are the starting point of every migration test. At lot 0 the
// code is master's: both must open with it, end up with the schema of a fresh database, and stay put on a second opening.
const root = mkdtempSync(join(tmpdir(), 'cerebro-schema-templates-'));
process.env.HOME = join(root, 'home');
process.env.CEREBRO_DATA_DIR = join(root, 'data');
for (const name of Object.keys(process.env)) {
  if (name.startsWith('CEREBRO_') && name !== 'CEREBRO_DATA_DIR') delete process.env[name];
}
const { CerebroDatabase } = await import('../server/db.ts');
const { compareSchemas, fingerprint, snapshot, tableCounts } = await import('../scripts/refonte-rehearse.mjs');
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function templateFile(kind) {
  const dir = join(root, `${kind}-${counter++}`);
  mkdirSync(dir);
  const file = join(dir, 'cerebro.db');
  createFromTemplate(kind, file);
  return file;
}
function inspect(file, read) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}
const freshSchema = (() => {
  const dir = join(root, 'fresh-current');
  mkdirSync(dir);
  new CerebroDatabase(join(dir, 'cerebro.db')).close();
  return inspect(join(dir, 'cerebro.db'), snapshot);
})();

for (const kind of ['fresh', 'real']) {
  test(`the ${kind} template holds no data, opens with the current code, reaches the current schema and stays put`, () => {
    const file = templateFile(kind);
    const counts = inspect(file, tableCounts);
    assert.ok(Object.keys(counts).length >= 27);
    assert.deepEqual(
      Object.entries(counts).filter(([, rows]) => rows > 0),
      [],
      'structure only',
    );

    new CerebroDatabase(file).close();
    const first = inspect(file, (db) => ({
      fingerprint: fingerprint(db),
      schema: snapshot(db),
      counts: tableCounts(db),
    }));
    assert.deepEqual(compareSchemas(first.schema, freshSchema).problems, []);
    assert.equal(
      inspect(file, (db) => db.prepare('PRAGMA integrity_check').get().integrity_check),
      'ok',
    );
    assert.deepEqual(
      inspect(file, (db) => db.prepare('PRAGMA foreign_key_check').all()),
      [],
    );

    new CerebroDatabase(file).close();
    assert.equal(
      inspect(file, (db) => fingerprint(db).all),
      first.fingerprint.all,
      'a second opening changes nothing',
    );
  });
}

test('the real template keeps the column order and SQL text that a fresh database does not have', () => {
  const real = inspect(templateFile('real'), snapshot);
  const fresh = inspect(templateFile('fresh'), snapshot);
  assert.deepEqual(compareSchemas(real, fresh).problems, [], 'same tables, columns, constraints, indexes, triggers');
  for (const table of ['projects', 'sessions', 'tasks']) {
    assert.notDeepEqual(real.tables[table].order, fresh.tables[table].order, `${table}: column order`);
  }
  for (const table of ['projects', 'session_tasks', 'sessions', 'tasks']) {
    assert.notEqual(real.tables[table].sql, fresh.tables[table].sql, `${table}: SQL text`);
  }
});
