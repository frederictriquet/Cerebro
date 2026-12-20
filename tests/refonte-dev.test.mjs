import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseArguments, planInstance } from '../scripts/refonte-dev.mjs';
import { Refusal } from '../scripts/refonte-guard.mjs';

// [SPEC-DEV-5] `npm run dev:refonte` starts scripts/dev.mjs on ~/.cerebro-refonte, 4318 and 5174, and refuses the
// main instance's data directory, the main instance's port and a data directory holding a remotes.json. Nothing here
// starts a server: every run of the script is a --dry-run, which stops after the refusals and the plan.
const root = mkdtempSync(join(tmpdir(), 'cerebro-refonte-dev-'));
after(() => rmSync(root, { recursive: true, force: true }));

let homes = 0;
function scratchHome() {
  const home = join(root, `home-${homes++}`);
  mkdirSync(join(home, '.cerebro'), { recursive: true });
  return home;
}

const script = new URL('../scripts/refonte-dev.mjs', import.meta.url).pathname;
// Always --dry-run: the guard runs before the flag is looked at, so a refusal still shows, and a guard that regressed
// prints a plan instead of starting scripts/dev.mjs (a server and Vite) from inside the test run.
function run(home, ...args) {
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script, '--dry-run', ...args], {
    // No CEREBRO_ variable: what the script sets, it sets itself.
    env: { PATH: process.env.PATH, HOME: home },
    encoding: 'utf8',
    timeout: 30_000,
  });
}

test('the flags default to the test instance and parse strictly', () => {
  const home = scratchHome();
  assert.deepEqual(parseArguments([], home), {
    dataDir: join(home, '.cerebro-refonte'),
    port: 4318,
    vitePort: 5174,
    dryRun: false,
  });
  assert.deepEqual(parseArguments(['--data-dir', '/x', '--port', '4400', '--vite-port', '5200', '--dry-run'], home), {
    dataDir: '/x',
    port: 4400,
    vitePort: 5200,
    dryRun: true,
  });
  assert.throws(() => parseArguments(['--nope'], home), /argument inconnu : --nope/);
  assert.throws(() => parseArguments(['--port'], home), /--port attend une valeur/);
  assert.throws(() => parseArguments(['--port', 'abc'], home), /--port invalide/);
});

test('the plan names the test instance environment and drops the parent CEREBRO_ variables', () => {
  const home = scratchHome();
  const plan = planInstance([], { PATH: '/bin', CEREBRO_TOKEN: 'session-token', CEREBRO_URL: 'http://x' }, home);
  assert.equal(plan.dataDir, join(home, '.cerebro-refonte'));
  assert.deepEqual(plan.env, {
    PATH: '/bin',
    CEREBRO_DATA_DIR: plan.dataDir,
    CEREBRO_PORT: '4318',
    CEREBRO_VITE_PORT: '5174',
    CEREBRO_SKIP_AGENT_HOOKS: '1',
  });
});

test('dev:refonte refuses the main data directory, the main port and a remotes.json', () => {
  const home = scratchHome();
  const withRemotes = join(home, 'with-remotes');
  mkdirSync(withRemotes);
  writeFileSync(join(withRemotes, 'remotes.json'), '[]');
  for (const [args, message] of [
    [['--data-dir', join(home, '.cerebro')], /instance principale/],
    [['--data-dir', '~/.cerebro'], /instance principale/],
    [['--port', '4317'], /port 4317/],
    [['--data-dir', withRemotes], /remotes\.json/],
  ]) {
    const result = run(home, ...args);
    assert.equal(result.status, 1, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, /^\[refonte\] refus : /, args.join(' '));
    assert.match(result.stderr, message, args.join(' '));
    assert.equal(result.stdout, '', `${args.join(' ')}: nothing is announced`);
  }
  assert.deepEqual(readdirSync(join(home, '.cerebro')), [], 'the main data directory is untouched');
  assert.deepEqual(readdirSync(home).sort(), ['.cerebro', 'with-remotes']);
});

test('dev:refonte --dry-run prints the plan of the test instance without starting it', () => {
  const home = scratchHome();
  const result = run(home);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`données\\s+${join(home, '.cerebro-refonte').replaceAll('.', '\\.')}`));
  assert.match(result.stdout, /API\s+http:\/\/127\.0\.0\.1:4318/);
  assert.match(result.stdout, /interface\s+http:\/\/127\.0\.0\.1:5174/);
  assert.match(result.stdout, /CEREBRO_SKIP_AGENT_HOOKS/);
  assert.doesNotMatch(result.stdout, /\[server\]|\[web\]/);
  assert.deepEqual(readdirSync(home).sort(), ['.cerebro'], 'the dry run creates nothing');
});

test('refusals are Refusal errors, not crashes', () => {
  assert.throws(() => planInstance(['--port', '4317'], {}, scratchHome()), Refusal);
});
