import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-PL-5] [SPEC-PL-11] [SPEC-PL-12] The settings of the scheduler: what a file and a patch may say, the store that
// reads the file whenever it changes, the routes, and the planning settings of a project.
const root = mkdtempSync(join(tmpdir(), 'cerebro-scheduler-settings-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const {
  DEFAULT_PLANNING_SETTINGS,
  DEFAULT_SCHEDULER_SETTINGS,
  inPlanningWindow,
  parsePlanningSettings,
  parseSchedulerSettings,
  patchPlanningSettings,
  patchSchedulerSettings,
} = await import('../shared/scheduler.ts');
const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
const { CerebroDatabase } = await import('../server/db.ts');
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

test('a file or a body is read field by field, and a patch is strict', () => {
  assert.deepEqual(parseSchedulerSettings(undefined), DEFAULT_SCHEDULER_SETTINGS);
  assert.deepEqual(parseSchedulerSettings({ maxSessions: 0, quotaPercent: 'x', suspended: true }), {
    ...DEFAULT_SCHEDULER_SETTINGS,
    maxSessions: 0,
    suspended: true,
  });
  assert.equal(patchSchedulerSettings(DEFAULT_SCHEDULER_SETTINGS, { maxSessions: 0 }).maxSessions, 0, '0 is a cap');
  for (const patch of [
    null,
    [],
    { other: 1 },
    { maxSessions: -1 },
    { maxSessions: 1.5 },
    { maxSessions: 65 },
    { maxSessions: '2' },
    { quotaPercent: 101 },
    { catchUpHours: 73 },
    { suspended: 'yes' },
    { oneEntrustedRunAtATime: false },
  ])
    assert.ok('error' in patchSchedulerSettings(DEFAULT_SCHEDULER_SETTINGS, patch), JSON.stringify(patch));
  assert.deepEqual(parsePlanningSettings(null), DEFAULT_PLANNING_SETTINGS);
  const planning = patchPlanningSettings(DEFAULT_PLANNING_SETTINGS, {
    window: { start: '22:00', end: '06:00' },
    parallel: 0,
  });
  assert.deepEqual(planning.window, { start: '22:00', end: '06:00' });
  assert.equal(planning.parallel, 0);
  assert.equal(patchPlanningSettings(planning, null), null);
  for (const patch of [
    { window: { start: '25:00', end: '06:00' } },
    { window: 'night' },
    { parallel: -1 },
    { x: 1 },
    'a',
  ])
    assert.ok('error' in patchPlanningSettings(DEFAULT_PLANNING_SETTINGS, patch), JSON.stringify(patch));
  assert.equal(patchPlanningSettings(planning, { window: null }).window, null);
});

test('a window ends before or after it starts, and crosses midnight when it ends first', () => {
  const at = (clock) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
  assert.equal(inPlanningWindow(null, at('03:00')), true);
  const day = { start: '09:00', end: '18:00' };
  assert.deepEqual(
    ['08:59', '09:00', '17:59', '18:00'].map((c) => inPlanningWindow(day, at(c))),
    [false, true, true, false],
  );
  const night = { start: '22:00', end: '06:00' };
  assert.deepEqual(
    ['21:59', '22:00', '03:00', '05:59', '06:00'].map((c) => inPlanningWindow(night, at(c))),
    [false, true, true, true, false],
  );
  assert.equal(inPlanningWindow({ start: '10:00', end: '10:00' }, at('03:00')), true, 'no width: all day');
});

test('the store reads the file whenever it changes, and a file it cannot read suspends the scheduler', () => {
  const directory = join(root, 'store');
  const store = new SchedulerSettingsStore(directory);
  assert.deepEqual(store.read(), { settings: DEFAULT_SCHEDULER_SETTINGS, error: null }, 'no file: the defaults');
  const updated = store.update({ maxSessions: 2, suspended: true });
  assert.equal(updated.settings.maxSessions, 2);
  assert.equal(statSync(store.path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(store.path, 'utf8')), {
    ...DEFAULT_SCHEDULER_SETTINGS,
    maxSessions: 2,
    suspended: true,
  });
  // Written by hand, between two reads: the next read sees it.
  writeFileSync(store.path, JSON.stringify({ maxSessions: 0, future: 1 }));
  assert.equal(store.read().settings.maxSessions, 0);
  assert.equal(store.read().settings.suspended, false, 'a field the file lacks takes its default');
  // A field the file has must be valid: it does not become the default of four sessions.
  writeFileSync(store.path, JSON.stringify({ maxSessions: 'zero' }));
  const invalid = store.read();
  assert.equal(invalid.settings.suspended, true);
  assert.match(invalid.error, /scheduler\.json .*sessions simultanées/);
  writeFileSync(store.path, '{ not json');
  assert.match(store.read().error, /scheduler\.json/);
  assert.equal(store.read().settings.suspended, true);
  assert.match(
    store.update({ maxSessions: 1 }).error,
    /illisible/,
    'nothing is written over a file that cannot be read',
  );
  assert.equal(readFileSync(store.path, 'utf8'), '{ not json');
  assert.deepEqual(store.update({ maxSessions: 1 }), store.update({ maxSessions: 1 }));
  writeFileSync(store.path, '{}');
  assert.deepEqual(store.update({ nope: 1 }), { error: 'Réglages du planificateur invalides' });
});

test('a file that still carries the retired « one run at a time » key stays readable and loses the key at the next write', async () => {
  const directory = join(root, 'legacy');
  const legacy = { maxSessions: 3, quotaPercent: 90, catchUpHours: 2, oneEntrustedRunAtATime: true, suspended: false };
  const store = new SchedulerSettingsStore(directory);
  mkdirSync(directory, { recursive: true });
  writeFileSync(store.path, JSON.stringify(legacy));
  const read = store.read();
  assert.equal(read.error, null, 'the key does not suspend the scheduler');
  assert.deepEqual(read.settings, { maxSessions: 3, quotaPercent: 90, catchUpHours: 2, suspended: false });
  // Whatever it holds, the retired key is not a reason to suspend: a value that was invalid is ignored too.
  writeFileSync(store.path, JSON.stringify({ ...legacy, oneEntrustedRunAtATime: 'sometimes' }));
  assert.equal(store.read().error, null);
  assert.equal(store.read().settings.suspended, false);
  const written = store.update({ maxSessions: 1 });
  assert.equal(written.settings.maxSessions, 1);
  assert.deepEqual(JSON.parse(readFileSync(store.path, 'utf8')), {
    maxSessions: 1,
    quotaPercent: 90,
    catchUpHours: 2,
    suspended: false,
  });
  assert.ok('error' in store.update({ oneEntrustedRunAtATime: true }), 'a patch cannot set the retired key');
});

test('GET and PATCH /api/scheduler, and the planning settings of a project through PATCH /api/projects', async () => {
  rmSync(join(dataDir, 'scheduler.json'), { force: true });
  const seed = new CerebroDatabase();
  const project = seed.createProject('Serveur', root);
  seed.close();
  const app = await buildServer();
  try {
    const first = await app.inject({ method: 'GET', url: '/api/scheduler' });
    assert.deepEqual(first.json(), { ...DEFAULT_SCHEDULER_SETTINGS, error: null });
    // A file written by the previous version answers without the retired key, and is not an error.
    writeFileSync(join(dataDir, 'scheduler.json'), JSON.stringify({ maxSessions: 2, oneEntrustedRunAtATime: true }));
    const previous = await app.inject({ method: 'GET', url: '/api/scheduler' });
    assert.deepEqual(previous.json(), { ...DEFAULT_SCHEDULER_SETTINGS, maxSessions: 2, error: null });
    rmSync(join(dataDir, 'scheduler.json'), { force: true });
    const patched = await app.inject({
      method: 'PATCH',
      url: '/api/scheduler',
      payload: { maxSessions: 0, suspended: true },
    });
    assert.equal(patched.statusCode, 200);
    assert.equal(patched.json().maxSessions, 0);
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'scheduler.json'), 'utf8')).maxSessions, 0);
    assert.equal((await app.inject({ method: 'GET', url: '/api/scheduler' })).json().suspended, true);
    const refused = await app.inject({ method: 'PATCH', url: '/api/scheduler', payload: { maxSessions: -3 } });
    assert.equal(refused.statusCode, 400);
    assert.match(refused.json().error, /entier de 0 à 64/);
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'scheduler.json'), 'utf8')).maxSessions, 0, 'nothing changed');
    // The file written by hand is read by the next request.
    writeFileSync(join(dataDir, 'scheduler.json'), '{ not json');
    const broken = (await app.inject({ method: 'GET', url: '/api/scheduler' })).json();
    assert.equal(broken.suspended, true);
    assert.match(broken.error, /scheduler\.json/);
    assert.equal(
      (await app.inject({ method: 'PATCH', url: '/api/scheduler', payload: { maxSessions: 1 } })).statusCode,
      400,
    );

    const planning = { window: { start: '22:00', end: '06:00' }, parallel: 1 };
    const set = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: { planningSettings: planning },
    });
    assert.equal(set.statusCode, 200);
    assert.deepEqual(set.json().planningSettings, { ...DEFAULT_PLANNING_SETTINGS, ...planning });
    const bad = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: { planningSettings: { parallel: 'many' } },
    });
    assert.equal(bad.statusCode, 400);
    const reset = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: { planningSettings: null },
    });
    assert.deepEqual(reset.json().planningSettings, DEFAULT_PLANNING_SETTINGS);
  } finally {
    await app.close();
  }
});
