import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
  assertNotMainDatabase,
  assertRefonteDataDirectory,
  assertRefonteTarget,
  canonicalPath,
  mainDataDirectories,
  parsePortFlag,
  Refusal,
  refonteDataDirectory,
  refonteEnvironment,
} from '../scripts/refonte-guard.mjs';

// [SPEC-DEV-3] [SPEC-DEV-5] The scripts of the test instance refuse before they spawn, delete or open anything that
// belongs to the main instance. Every case runs against a scratch home: the real ~/.cerebro is never looked at.
const root = mkdtempSync(join(tmpdir(), 'cerebro-refonte-guard-'));
after(() => rmSync(root, { recursive: true, force: true }));

let homes = 0;
function scratchHome() {
  const home = join(root, `home-${homes++}`);
  mkdirSync(join(home, '.cerebro'), { recursive: true });
  writeFileSync(join(home, '.cerebro', 'cerebro.db'), 'main database');
  return home;
}

test('the main instance data directory is refused in every spelling', () => {
  const home = scratchHome();
  symlinkSync(join(home, '.cerebro'), join(home, 'alias'));
  for (const dataDir of [
    join(home, '.cerebro'),
    `${join(home, '.cerebro')}/`,
    join(home, '.cerebro', '..', '.cerebro'),
    '~/.cerebro',
    join(home, 'alias'),
    join(home, '.cerebro', 'refonte'),
    join(home, 'alias', 'refonte'),
    home,
  ]) {
    assert.throws(() => assertRefonteTarget({ dataDir, port: 4318 }, home), Refusal, dataDir);
  }
});

test('another letter case of the main data directory is refused where the volume ignores case', (t) => {
  const home = scratchHome();
  const variant = join(home, '.CEREBRO');
  if (!existsSync(variant)) return t.skip('this volume tells .cerebro and .CEREBRO apart');
  assert.throws(() => assertRefonteTarget({ dataDir: variant, port: 4318 }, home), Refusal);
  assert.throws(() => assertRefonteDataDirectory(join(variant, 'sub'), home), Refusal);
  assert.throws(() => assertNotMainDatabase(join(variant, 'CEREBRO.DB'), home), Refusal);
});

test('a data directory named by the main env file is refused too', () => {
  const home = scratchHome();
  const custom = join(home, 'custom-main');
  mkdirSync(custom);
  writeFileSync(join(home, '.cerebro', 'env'), `CEREBRO_DATA_DIR=${custom}\n`);
  assert.deepEqual(mainDataDirectories(home).sort(), [join(home, '.cerebro'), custom].sort());
  assert.throws(() => assertRefonteTarget({ dataDir: custom, port: 4318 }, home), Refusal);
  assert.throws(() => assertRefonteTarget({ dataDir: join(custom, 'x'), port: 4318 }, home), Refusal);
});

test('the main instance port is refused', () => {
  const home = scratchHome();
  assert.throws(() => assertRefonteTarget({ dataDir: refonteDataDirectory(home), port: 4317 }, home), /4317/);
});

test('a remotes.json in the data directory is refused', () => {
  const home = scratchHome();
  const dataDir = refonteDataDirectory(home);
  mkdirSync(dataDir);
  assert.equal(assertRefonteTarget({ dataDir, port: 4318 }, home), canonicalPath(dataDir));
  writeFileSync(join(dataDir, 'remotes.json'), '[]');
  assert.throws(() => assertRefonteTarget({ dataDir, port: 4318 }, home), /remotes\.json/);
});

test('the data directory check alone ignores a remotes.json, so that a base can still be rebuilt', () => {
  const home = scratchHome();
  const dataDir = refonteDataDirectory(home);
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, 'remotes.json'), '[]');
  assert.equal(assertRefonteDataDirectory(dataDir, home), canonicalPath(dataDir));
  assert.throws(() => assertRefonteDataDirectory(join(home, '.cerebro'), home), Refusal);
});

test('the default target of the test instance is accepted, existing or not', () => {
  const home = scratchHome();
  const dataDir = refonteDataDirectory(home);
  assert.equal(assertRefonteTarget({ dataDir, port: 4318 }, home), canonicalPath(dataDir));
  mkdirSync(dataDir);
  assert.equal(assertRefonteTarget({ dataDir, port: 4318 }, home), canonicalPath(dataDir));
  assert.equal(assertRefonteTarget({ dataDir: '~/.cerebro-refonte', port: 4318 }, home), canonicalPath(dataDir));
});

test('port flags are strict integers between 1 and 65535', () => {
  assert.equal(parsePortFlag('--port', '4318'), 4318);
  for (const invalid of ['', ' ', 'abc', '0', '65536', '-1', '4318.5', '12abc', '0x10', '1e3']) {
    assert.throws(() => parsePortFlag('--port', invalid), /--port invalide.*entier entre 1 et 65535/, invalid);
  }
});

test('the environment of the test instance drops every CEREBRO_ variable and sets its own four', () => {
  const env = refonteEnvironment(
    {
      PATH: '/usr/bin',
      HOME: '/home/someone',
      CEREBRO_TOKEN: 'session-token',
      CEREBRO_URL: 'http://127.0.0.1:4317',
      CEREBRO_SESSION_ID: 'a-session',
      CEREBRO_BIND_TOKEN: 'bind-token',
      CEREBRO_SLACK_TOKEN: 'slack-token',
      CEREBRO_DATA_DIR: '/home/someone/.cerebro',
      CEREBRO_PORT: '4317',
      CEREBRO_HOST: '0.0.0.0',
    },
    { dataDir: '/scratch/data', port: 4318, vitePort: 5174 },
  );
  assert.deepEqual(env, {
    PATH: '/usr/bin',
    HOME: '/home/someone',
    CEREBRO_DATA_DIR: '/scratch/data',
    CEREBRO_PORT: '4318',
    CEREBRO_VITE_PORT: '5174',
    CEREBRO_SKIP_AGENT_HOOKS: '1',
  });
});

test('the main database is refused as a path, a symbolic link, a hard link or a neighbour', () => {
  const home = scratchHome();
  const database = join(home, '.cerebro', 'cerebro.db');
  const elsewhere = join(home, 'elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(database, join(elsewhere, 'symbolic.db'));
  linkSync(database, join(elsewhere, 'hard.db'));
  writeFileSync(join(home, '.cerebro', 'other.db'), 'another file of the main data directory');
  for (const file of [
    database,
    join(elsewhere, 'symbolic.db'),
    join(elsewhere, 'hard.db'),
    join(home, '.cerebro', 'other.db'),
  ]) {
    assert.throws(() => assertNotMainDatabase(file, home), Refusal, file);
  }
  writeFileSync(join(elsewhere, 'copy.db'), 'main database');
  assert.equal(assertNotMainDatabase(join(elsewhere, 'copy.db'), home), canonicalPath(join(elsewhere, 'copy.db')));
});
