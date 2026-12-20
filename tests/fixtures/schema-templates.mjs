import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// [SPEC-DEV-4] The two "old schemas" a migration test starts from, without data:
//   fresh: a database that master's code (56855f7) builds from nothing;
//   real:  the main instance's database, with the column order and SQL text its migrations left behind.
// A migration test creates the old schema, adds the rows the migration must carry, reopens the file with
// `new CerebroDatabase(path)` and checks tables, columns, filled values and a second opening.
//   createFromTemplate('real', file);
//   const raw = new DatabaseSync(file); raw.exec('INSERT INTO …'); raw.close();
//   new CerebroDatabase(file).close();
export const TEMPLATES = {
  fresh: new URL('./schema-master-fresh.sql', import.meta.url),
  real: new URL('./schema-real.sql', import.meta.url),
};

/** Creates `file` holding the empty schema of a template ('fresh' or 'real'). */
export function createFromTemplate(kind, file) {
  const template = TEMPLATES[kind];
  if (template === undefined) throw new Error(`unknown schema template: ${kind}`);
  const db = new DatabaseSync(file);
  try {
    db.exec(readFileSync(template, 'utf8'));
  } finally {
    db.close();
  }
}
