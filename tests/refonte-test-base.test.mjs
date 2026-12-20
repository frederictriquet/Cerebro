import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { MARKER, SCENARIO, deletableState, parseArguments } from '../scripts/refonte-test-base.mjs';
import { Refusal } from '../scripts/refonte-guard.mjs';

// [SPEC-DEV-5] scripts/refonte-test-base.mjs rebuilds ~/.cerebro-refonte: a fresh database filled with test projects on
// throwaway repositories, and an env file with the calendar URL only. Every run here has a scratch home, so the real
// ~/.cerebro is never read; its stand-in carries sentinel secrets that must not reach the test instance.
const root = mkdtempSync(join(tmpdir(), 'cerebro-refonte-base-'));
after(() => rmSync(root, { recursive: true, force: true }));

const ICS = 'https://calendar.example.invalid/feed.ics?token=ics-secret-sentinel';
let homes = 0;
function scratchHome() {
  const home = join(root, `home-${homes++}`);
  mkdirSync(join(home, '.cerebro'), { recursive: true });
  writeFileSync(
    join(home, '.cerebro', 'env'),
    `CEREBRO_CALENDAR_ICS_URL=${ICS}\nCEREBRO_SLACK_TOKEN=slack-secret-sentinel\nCEREBRO_BIND_TOKEN=bind-secret-sentinel\n`,
  );
  writeFileSync(join(home, '.cerebro', 'cerebro.db'), 'the main database');
  return home;
}

const script = new URL('../scripts/refonte-test-base.mjs', import.meta.url).pathname;
function run(home, ...args) {
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], {
    // Port 1: nothing listens there, so the "instance is running" check passes unless a test says otherwise.
    env: { PATH: process.env.PATH, HOME: home },
    encoding: 'utf8',
    timeout: 60_000,
    input: '',
  });
}
const withDefaults = (home, ...args) => run(home, '--yes', '--port', '1', ...args);
// Not spawnSync: the test process itself must keep answering the connection probe of the script.
function runAsync(home, ...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], {
      env: { PATH: process.env.PATH, HOME: home },
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('exit', (status) => resolve({ status, stderr }));
  });
}

function sha(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}
function mainState(home) {
  const dir = join(home, '.cerebro');
  return { listing: readdirSync(dir).sort(), db: sha(join(dir, 'cerebro.db')), env: sha(join(dir, 'env')) };
}
function count(db, table) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

const expected = {
  projects: SCENARIO.projects.length,
  epics: SCENARIO.projects.reduce((sum, project) => sum + project.epics.length, 0),
  tasks: SCENARIO.projects.reduce((sum, project) => sum + project.tasks.length, 0),
  dependencies: SCENARIO.projects.reduce(
    (sum, project) => sum + project.tasks.reduce((inner, task) => inner + (task.after?.length ?? 0), 0),
    0,
  ),
  todos: SCENARIO.todos.length,
};

test('the scenario is consistent: unique keys, dependencies inside the project, no cycle', () => {
  for (const project of SCENARIO.projects) {
    const keys = project.tasks.map((task) => task.key);
    assert.equal(new Set(keys).size, keys.length, project.name);
    const epics = new Set(project.epics.map((epic) => epic.key));
    const after = new Map(project.tasks.map((task) => [task.key, task.after ?? []]));
    for (const task of project.tasks) {
      if (task.epic !== undefined) assert.ok(epics.has(task.epic), `${project.name}: ${task.key} epic`);
      for (const key of task.after ?? []) assert.ok(after.has(key), `${project.name}: ${task.key} after ${key}`);
    }
    const visiting = new Set();
    const done = new Set();
    const visit = (key) => {
      assert.ok(!visiting.has(key), `${project.name}: cycle through ${key}`);
      if (done.has(key)) return;
      visiting.add(key);
      for (const next of after.get(key)) visit(next);
      visiting.delete(key);
      done.add(key);
    };
    for (const key of after.keys()) visit(key);
  }
});

test('the base is built with fresh tables, test projects on throwaway repositories, and an env without secrets', () => {
  const home = scratchHome();
  const before = mainState(home);
  const result = withDefaults(home);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.ok(!result.stdout.includes('ics-secret-sentinel'), 'the calendar URL is not printed');
  assert.deepEqual(mainState(home), before, 'the main data directory is untouched');

  const dataDir = join(home, '.cerebro-refonte');
  assert.ok(existsSync(join(dataDir, MARKER)));
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(count(db, 'projects'), expected.projects);
    assert.equal(count(db, 'epics'), expected.epics);
    assert.equal(count(db, 'tasks'), expected.tasks);
    assert.equal(count(db, 'task_dependencies'), expected.dependencies);
    assert.equal(count(db, 'todos'), expected.todos);
    assert.equal(count(db, 'sessions'), 0, 'no session: nothing is launched by the base');
    const paths = db.prepare('SELECT name, path FROM projects').all();
    assert.deepEqual(paths.map((row) => row.name).sort(), SCENARIO.projects.map((project) => project.name).sort());
    for (const { path } of paths) {
      assert.ok(path.startsWith(`${join(dataDir, 'repos')}/`), `${path} is under repos/`);
      const commits = execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: path, encoding: 'utf8' });
      assert.equal(commits.trim(), '1', `${path} is a repository with one commit`);
      assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: path, encoding: 'utf8' }), '');
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE status = 'done'").get().n > 0, true);
    assert.equal(db.prepare('SELECT paused FROM projects WHERE name = ?').get('Cadran').paused, 1);
  } finally {
    db.close();
  }

  const envFile = join(dataDir, 'env');
  assert.equal(readFileSync(envFile, 'utf8'), `CEREBRO_CALENDAR_ICS_URL="${ICS}"\n`);
  assert.equal(statSync(envFile).mode & 0o777, 0o600);
  assert.ok(!existsSync(join(dataDir, 'remotes.json')));
});

test('without a calendar URL in the main env the test instance gets no env file', () => {
  const home = scratchHome();
  writeFileSync(join(home, '.cerebro', 'env'), 'CEREBRO_SLACK_TOKEN=slack-secret-sentinel\n');
  const result = withDefaults(home);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(join(home, '.cerebro-refonte', 'env')));
});

test('a rebuild replaces everything: a stray file and an edited database are gone', () => {
  const home = scratchHome();
  assert.equal(withDefaults(home).status, 0);
  const dataDir = join(home, '.cerebro-refonte');
  writeFileSync(join(dataDir, 'stray.txt'), 'left behind');
  mkdirSync(join(dataDir, 'repos', 'fournil', 'extra'));
  const second = withDefaults(home);
  assert.equal(second.status, 0, second.stderr);
  assert.ok(!existsSync(join(dataDir, 'stray.txt')));
  assert.ok(!existsSync(join(dataDir, 'repos', 'fournil', 'extra')));
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    assert.equal(count(db, 'tasks'), expected.tasks);
  } finally {
    db.close();
  }
});

test('it refuses, deleting nothing, the main data directory, a foreign directory and a missing confirmation', () => {
  const home = scratchHome();
  const before = mainState(home);
  const main = withDefaults(home, '--data-dir', join(home, '.cerebro'));
  assert.equal(main.status, 1);
  assert.match(main.stderr, /^\[refonte\] refus : .*instance principale/);
  assert.deepEqual(mainState(home), before);

  const foreign = join(home, 'documents');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'thesis.txt'), 'not a test base');
  const other = withDefaults(home, '--data-dir', foreign);
  assert.equal(other.status, 1);
  assert.match(other.stderr, new RegExp(`refus : .*${MARKER}`));
  assert.equal(readFileSync(join(foreign, 'thesis.txt'), 'utf8'), 'not a test base');

  assert.equal(withDefaults(home).status, 0);
  const dataDir = join(home, '.cerebro-refonte');
  writeFileSync(join(dataDir, 'stray.txt'), 'kept when nobody confirms');
  const unconfirmed = run(home, '--port', '1');
  assert.equal(unconfirmed.status, 1);
  assert.match(unconfirmed.stderr, /refus : confirmation impossible sans terminal/);
  assert.ok(existsSync(join(dataDir, 'stray.txt')), 'nothing was deleted without confirmation');
});

test('it refuses to rebuild while something listens on the instance port', async () => {
  const home = scratchHome();
  assert.equal(withDefaults(home).status, 0);
  const dataDir = join(home, '.cerebro-refonte');
  writeFileSync(join(dataDir, 'stray.txt'), 'kept while the instance runs');
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runAsync(home, '--yes', '--port', String(server.address().port));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /refus : quelque chose écoute sur le port/);
    assert.ok(existsSync(join(dataDir, 'stray.txt')));
  } finally {
    server.close();
  }
});

test('deletable states and flags', () => {
  const home = scratchHome();
  const dataDir = join(home, '.cerebro-refonte');
  assert.equal(deletableState(dataDir, home), 'absent');
  mkdirSync(dataDir);
  assert.equal(deletableState(dataDir, home), 'empty');
  writeFileSync(join(dataDir, 'x'), '');
  assert.equal(deletableState(dataDir, home), 'default');
  const custom = join(home, 'custom');
  mkdirSync(custom);
  writeFileSync(join(custom, 'x'), '');
  assert.throws(() => deletableState(custom, home), Refusal);
  writeFileSync(join(custom, MARKER), '');
  assert.equal(deletableState(custom, home), 'marked');
  assert.deepEqual(parseArguments(['--yes', '--port', '9', '--data-dir', '/x'], home), {
    dataDir: '/x',
    port: 9,
    yes: true,
  });
  assert.deepEqual(parseArguments([], home), { dataDir, port: 4318, yes: false });
  assert.throws(() => parseArguments(['--force'], home), /argument inconnu/);
});
