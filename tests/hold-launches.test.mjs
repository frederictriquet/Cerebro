import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-PL-5] [SPEC-PL-11] [SPEC-AG-3] The command that holds the launches of the test instance: machine cap at 0 and the
// suspension on, every project « after my validation », nothing else of the files touched, no code of the server loaded.
const root = mkdtempSync(join(tmpdir(), 'cerebro-hold-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'unused');
mkdirSync(process.env.CEREBRO_DATA_DIR, { recursive: true });
const { CerebroDatabase } = await import('../server/db.ts');
const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
const { TopicSettingsStore, topicsHeld } = await import('../server/topic-settings.ts');
const { parseAutomationSettings } = await import('../shared/types.ts');
const { holdLaunches, parseArguments } = await import('../scripts/hold-launches.mjs');
const { Refusal } = await import('../scripts/refonte-guard.mjs');
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
/** A data directory of the test instance with two projects: one follows the defaults, one has its own settings. */
function instance() {
  const dataDir = join(root, `case-${counter++}`, '.cerebro-refonte');
  mkdirSync(dataDir, { recursive: true });
  const db = new CerebroDatabase(join(dataDir, 'cerebro.db'));
  const plain = db.createProject('Plain', root);
  const custom = db.createProject('Custom', root);
  db.setProjectAutomationSettings(custom.id, parseAutomationSettings({ threshold: 0.8, launch: 'auto' }));
  db.close();
  const read = () => {
    const reopened = new CerebroDatabase(join(dataDir, 'cerebro.db'));
    try {
      return { plain: reopened.getProject(plain.id), custom: reopened.getProject(custom.id) };
    } finally {
      reopened.close();
    }
  };
  return { dataDir, read };
}

test('the command puts the cap at 0, suspends the scheduler and puts every project after validation, and keeps the rest', () => {
  const { dataDir, read } = instance();
  writeFileSync(join(dataDir, 'scheduler.json'), JSON.stringify({ quotaPercent: 70, future: true }));
  const before = read();
  assert.equal(
    before.plain.automationSettings.launch,
    'auto',
    'a project that follows the defaults launches by itself',
  );
  const result = holdLaunches({ dataDir, check: false }, root);
  assert.equal(result.held, false, 'what it found');
  const after = read();
  assert.equal(after.plain.automationSettings.launch, 'validated');
  assert.equal(after.custom.automationSettings.launch, 'validated');
  assert.equal(after.custom.automationSettings.threshold, 0.8, 'the other settings of the project are kept');
  const file = JSON.parse(readFileSync(join(dataDir, 'scheduler.json'), 'utf8'));
  assert.deepEqual(file, { quotaPercent: 70, future: true, maxSessions: 0, suspended: true });
  assert.equal(statSync(join(dataDir, 'scheduler.json')).mode & 0o777, 0o600);
  // What the scheduler reads from its first start.
  const state = new SchedulerSettingsStore(dataDir).read();
  assert.equal(state.error, null);
  assert.equal(state.settings.maxSessions, 0);
  assert.equal(state.settings.quotaPercent, 70);
  assert.equal(state.settings.suspended, true, '« Suspendre » is what the agenda runs also respect');
});

test('run twice it changes nothing, and --check reports without writing', () => {
  const { dataDir } = instance();
  assert.equal(holdLaunches({ dataDir, check: true }, root).held, false);
  assert.equal(existsSync(join(dataDir, 'scheduler.json')), false, '--check writes nothing');
  holdLaunches({ dataDir, check: false }, root);
  const first = readFileSync(join(dataDir, 'scheduler.json'), 'utf8');
  const checked = holdLaunches({ dataDir, check: true }, root);
  assert.equal(checked.held, true);
  assert.deepEqual(
    checked.projects.map((project) => project.after),
    ['validated', 'validated'],
  );
  holdLaunches({ dataDir, check: false }, root);
  assert.equal(readFileSync(join(dataDir, 'scheduler.json'), 'utf8'), first);
});

test('a cap at 0 or a suspension alone is not held: --check wants both, the projects and the rest of the file stay', () => {
  for (const file of [
    { maxSessions: 0 },
    { suspended: true },
    { maxSessions: 0, suspended: false },
    { maxSessions: 1, suspended: true },
  ]) {
    const { dataDir } = instance();
    holdLaunches({ dataDir, check: false }, root);
    writeFileSync(join(dataDir, 'scheduler.json'), JSON.stringify(file));
    assert.equal(holdLaunches({ dataDir, check: true }, root).held, false, JSON.stringify(file));
    holdLaunches({ dataDir, check: false }, root);
    assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'scheduler.json'), 'utf8')), {
      maxSessions: 0,
      suspended: true,
    });
    assert.equal(holdLaunches({ dataDir, check: true }, root).held, true);
  }
});

test('it holds the batches of the topics: held goes to true in topics.json, the other keys stay, --check wants it', () => {
  const { dataDir } = instance();
  writeFileSync(join(dataDir, 'topics.json'), JSON.stringify({ batchMinutes: 5, model: 'sonnet' }));
  holdLaunches({ dataDir, check: false }, root);
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'topics.json'), 'utf8')), {
    batchMinutes: 5,
    model: 'sonnet',
    held: true,
  });
  assert.equal(statSync(join(dataDir, 'topics.json')).mode & 0o777, 0o600);
  const state = new TopicSettingsStore(dataDir).read();
  assert.equal(state.settings.batchMinutes, 5);
  assert.equal(topicsHeld(state), true, 'what the classifier reads');
  const result = holdLaunches({ dataDir, check: true }, root);
  assert.deepEqual([result.held, result.topics.held], [true, true]);
  for (const file of [{ batchMinutes: 5 }, { held: false }, { held: 'true' }]) {
    writeFileSync(join(dataDir, 'topics.json'), JSON.stringify(file));
    assert.equal(holdLaunches({ dataDir, check: true }, root).held, false, JSON.stringify(file));
  }
  const fresh = instance();
  assert.equal(holdLaunches({ dataDir: fresh.dataDir, check: false }, root).topics.held, true, 'no file yet: created');
  assert.deepEqual(JSON.parse(readFileSync(join(fresh.dataDir, 'topics.json'), 'utf8')), { held: true });
});

test('--check does not create topics.json, and an unreadable one is refused before anything is written', () => {
  const { dataDir, read } = instance();
  holdLaunches({ dataDir, check: true }, root);
  assert.equal(existsSync(join(dataDir, 'topics.json')), false);
  writeFileSync(join(dataDir, 'topics.json'), '{ not json');
  assert.throws(() => holdLaunches({ dataDir, check: false }, root), /topics\.json .* illisible/);
  assert.equal(read().plain.automationSettings.launch, 'auto', 'the projects were not touched');
  assert.equal(existsSync(join(dataDir, 'scheduler.json')), false);
  assert.equal(readFileSync(join(dataDir, 'topics.json'), 'utf8'), '{ not json', 'the file is left as it was');
});

test('it refuses the main data directory, a missing database and an unreadable scheduler.json, writing nothing', () => {
  assert.throws(() => holdLaunches({ dataDir: join(root, '.cerebro'), check: false }, root), Refusal);
  assert.throws(
    () => holdLaunches({ dataDir: join(root, 'nowhere', '.cerebro-refonte'), check: false }, root),
    /n'existe pas/,
  );
  const { dataDir, read } = instance();
  writeFileSync(join(dataDir, 'scheduler.json'), '{ not json');
  assert.throws(() => holdLaunches({ dataDir, check: false }, root), /scheduler\.json .* illisible/);
  assert.equal(read().plain.automationSettings.launch, 'auto', 'the projects were not touched');
  assert.throws(() => parseArguments(['--nope'], root), Refusal);
  assert.throws(() => parseArguments(['--data-dir'], root), Refusal);
});

test('run as a command it prints what it holds, and refuses the main data directory with exit code 1', () => {
  const { dataDir } = instance();
  const run = (...args) =>
    spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/hold-launches.mjs', ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: root },
      cwd: new URL('..', import.meta.url),
    });
  const held = run('--data-dir', dataDir);
  assert.equal(held.status, 0, held.stderr);
  assert.match(held.stdout, /"maxSessions":0,"suspended":true/);
  assert.match(held.stdout, /Plain : lancement auto \(défaut\) → validated/);
  assert.match(held.stdout, /lots de topics : retenus/);
  assert.match(held.stdout, /topics\.json : \{"held":true\}/);
  assert.equal(run('--data-dir', dataDir, '--check').status, 0);
  const loose = instance();
  const notHeld = run('--data-dir', loose.dataDir, '--check');
  assert.equal(notHeld.status, 1);
  assert.match(notHeld.stdout, /lots de topics : non retenus/);
  const refused = run('--data-dir', join(root, '.cerebro'));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^Refusé : /);
});
