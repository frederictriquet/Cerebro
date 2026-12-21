import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-PL-11] The Automatisation settings of a project: what a patch merges, what it refuses, and the defaults.
const root = mkdtempSync(join(tmpdir(), 'cerebro-automation-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { DEFAULT_AUTOMATION_SETTINGS } = await import('../shared/types.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

async function serve(t) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dataDir, `cerebro.db${suffix}`), { force: true });
  const seed = new CerebroDatabase();
  const fresh = seed.createProject('Neuf', root);
  const migrated = seed.createProject('Ancien', root);
  seed.connection
    .prepare(`UPDATE projects SET automation_settings = '{"launch":"validated"}' WHERE id = ?`)
    .run(migrated.id);
  seed.close();
  const app = await buildServer();
  t.after(() => app.close());
  const patch = (id, automationSettings) =>
    app.inject({ method: 'PATCH', url: `/api/projects/${id}`, payload: { automationSettings } });
  const read = async (id) =>
    (await app.inject({ method: 'GET', url: '/api/projects' })).json().find((p) => p.id === id);
  return { fresh, migrated, patch, read };
}

test('a new project follows the defaults, a project of before the lot waits for its owner’s validation', async (t) => {
  const { fresh, migrated, read } = await serve(t);
  assert.deepEqual((await read(fresh.id)).automationSettings, DEFAULT_AUTOMATION_SETTINGS);
  assert.equal(DEFAULT_AUTOMATION_SETTINGS.threshold, 0.9);
  assert.deepEqual((await read(migrated.id)).automationSettings, {
    ...DEFAULT_AUTOMATION_SETTINGS,
    launch: 'validated',
  });
});

test('a patch merges into the settings the project has, and returns them whole', async (t) => {
  const { migrated, patch, read } = await serve(t);
  const flags = await patch(migrated.id, { analysis: { onCreate: false } });
  assert.equal(flags.statusCode, 200);
  assert.deepEqual(flags.json().automationSettings.analysis, {
    onCreate: false,
    onDependencyDone: true,
    onDescriptionChange: true,
  });
  assert.equal(flags.json().automationSettings.launch, 'validated', 'what the patch does not name is kept');
  const launch = await patch(migrated.id, { launch: 'auto', threshold: 0.75 });
  assert.equal(launch.json().automationSettings.launch, 'auto');
  assert.equal(launch.json().automationSettings.threshold, 0.75);
  assert.equal((await read(migrated.id)).automationSettings.analysis.onCreate, false, 'the first patch is still there');
  const effort = await patch(migrated.id, { split: { effort: 'low' } });
  assert.deepEqual(effort.json().automationSettings.split, { agent: 'claude', model: 'sonnet', effort: 'low' });
  const agent = await patch(migrated.id, { split: { agent: 'codex' } });
  assert.equal(agent.statusCode, 200, agent.body);
  assert.equal(agent.json().automationSettings.split.agent, 'codex');
  assert.notEqual(
    agent.json().automationSettings.split.model,
    'sonnet',
    'another agent does not keep the Claude model',
  );
  assert.notEqual(agent.json().automationSettings.split.effort, 'low', 'nor the effort chosen for Claude');
});

test('a patch with an unknown key, a wrong type or a value out of range is refused and changes nothing', async (t) => {
  const { fresh, patch, read } = await serve(t);
  const refused = [
    [{ nope: 1 }, /invalides/],
    [{ analysis: { onCreate: 'oui' } }, /Déclencheurs/],
    [{ analysis: { autre: true } }, /Déclencheurs/],
    [{ threshold: 1.5 }, /entre 0 et 1/],
    [{ threshold: '0,9' }, /entre 0 et 1/],
    [{ launch: 'jamais' }, /Lancement|lancement/],
    [{ split: { agent: 'inconnu' } }, /découpage/],
    [{ split: { effort: 'énorme' } }, /effort invalide/],
    ['texte', /invalides/],
  ];
  for (const [body, message] of refused) {
    const response = await patch(fresh.id, body);
    assert.equal(response.statusCode, 400, JSON.stringify(body));
    assert.match(response.json().error, message);
  }
  assert.deepEqual((await read(fresh.id)).automationSettings, DEFAULT_AUTOMATION_SETTINGS);
});

test('null gives the project the defaults again', async (t) => {
  const { migrated, patch, read } = await serve(t);
  const reset = await patch(migrated.id, null);
  assert.equal(reset.statusCode, 200);
  assert.deepEqual((await read(migrated.id)).automationSettings, DEFAULT_AUTOMATION_SETTINGS);
  const db = new CerebroDatabase();
  try {
    assert.equal(
      db.connection.prepare('SELECT automation_settings AS value FROM projects WHERE id = ?').get(migrated.id).value,
      null,
    );
  } finally {
    db.close();
  }
});
