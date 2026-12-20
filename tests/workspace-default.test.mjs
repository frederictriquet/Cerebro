import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, mock, test } from 'node:test';
import { createFromTemplate } from './fixtures/schema-templates.mjs';

// [SPEC-WS-1] A project created without a mode starts in the project folder ('shared'). 'isolated' stays available
// through the explicit argument or field, an unknown value is still refused, and reopening an existing database
// changes no stored mode.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-workspace-default-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { parseProject } = await import('../shared/types.ts');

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

const modesByName = (projects) => Object.fromEntries(projects.map((project) => [project.name, project.workspaceMode]));

test('createProject starts a project in the project folder unless isolation is asked for', () => {
  const db = new CerebroDatabase(join(root, 'create.db'));
  try {
    assert.equal(db.createProject('Without mode', root).workspaceMode, 'shared');
    assert.equal(db.createProject('Explicit isolated', root, 'isolated').workspaceMode, 'isolated');
    assert.equal(db.createProject('Explicit shared', root, 'shared').workspaceMode, 'shared');
    assert.deepEqual(modesByName(db.listProjects()), {
      'Without mode': 'shared',
      'Explicit isolated': 'isolated',
      'Explicit shared': 'shared',
    });
  } finally {
    db.close();
  }
});

test('POST /api/projects: no mode gives shared, isolated is kept, an unknown value is refused with a 400', async () => {
  const app = await buildServer();
  try {
    const create = (payload) =>
      app.inject({ method: 'POST', url: '/api/projects', payload: { path: root, ...payload } });

    const bare = await create({ name: 'Bare' });
    assert.equal(bare.statusCode, 201);
    assert.equal(bare.json().workspaceMode, 'shared');
    const isolated = await create({ name: 'Isolated', workspaceMode: 'isolated' });
    assert.equal(isolated.statusCode, 201);
    assert.equal(isolated.json().workspaceMode, 'isolated');
    const shared = await create({ name: 'Shared', workspaceMode: 'shared' });
    assert.equal(shared.statusCode, 201);
    assert.equal(shared.json().workspaceMode, 'shared');

    for (const value of [null, 'unknown', '', 1, true]) {
      const refused = await create({ name: 'Refused', workspaceMode: value });
      assert.equal(refused.statusCode, 400, JSON.stringify(value));
      assert.deepEqual(refused.json(), { error: 'Mode de travail invalide' });
    }

    const listed = (await app.inject({ method: 'GET', url: '/api/projects' })).json();
    assert.deepEqual(modesByName(listed), { Bare: 'shared', Isolated: 'isolated', Shared: 'shared' });
  } finally {
    await app.close();
  }
});

test('a project received without a mode, from a machine older than the change, is still read as isolated', () => {
  const db = new CerebroDatabase(join(root, 'parse.db'));
  try {
    const sent = JSON.parse(JSON.stringify(db.createProject('From an older machine', root)));
    assert.equal(parseProject(sent).workspaceMode, 'shared');
    delete sent.workspaceMode;
    assert.equal(parseProject(sent).workspaceMode, 'isolated');
  } finally {
    db.close();
  }
});

let counter = 0;
for (const kind of ['real', 'fresh']) {
  test(`reopening a database with the ${kind} schema leaves every stored workspace mode as it was`, () => {
    const file = join(root, `${kind}-${counter++}.db`);
    createFromTemplate(kind, file);
    const insert = (db, id, name, mode) =>
      db
        .prepare(
          `INSERT INTO projects (id, name, path, created_at, sort_order${mode === null ? '' : ', workspace_mode'})
           VALUES (?, ?, ?, ?, ?${mode === null ? '' : ', ?'})`,
        )
        .run(...[id, name, root, 1, counter, ...(mode === null ? [] : [mode])]);
    const rawModes = () => {
      const raw = new DatabaseSync(file, { readOnly: true });
      try {
        return modesByName(raw.prepare('SELECT name, workspace_mode AS workspaceMode FROM projects').all());
      } finally {
        raw.close();
      }
    };

    const raw = new DatabaseSync(file);
    try {
      insert(raw, 'stored-isolated', 'Stored isolated', 'isolated');
      insert(raw, 'stored-shared', 'Stored shared', 'shared');
      // The SQL default of the column stays 'isolated': a row written without a mode is isolated.
      insert(raw, 'stored-unset', 'Stored without mode', null);
    } finally {
      raw.close();
    }
    const expected = { 'Stored isolated': 'isolated', 'Stored shared': 'shared', 'Stored without mode': 'isolated' };
    assert.deepEqual(rawModes(), expected);

    new CerebroDatabase(file).close();
    assert.deepEqual(rawModes(), expected, 'the first opening by the new code changes no mode');
    const db = new CerebroDatabase(file);
    try {
      assert.deepEqual(modesByName(db.listProjects()), expected);
    } finally {
      db.close();
    }
    assert.deepEqual(rawModes(), expected, 'a second opening changes no mode either');
  });
}
