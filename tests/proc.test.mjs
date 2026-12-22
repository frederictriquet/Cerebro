import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-DEV-6] Process discovery: /proc on Linux, one `ps` call per reading elsewhere (macOS). The parser of the `ps`
// output runs everywhere; the readings of real processes run on both platforms.
const {
  environmentOf,
  findProcessesByArgument,
  findProcessesByArgumentAndEnvironment,
  isAlive,
  parseEnvironment,
  parsePsOutput,
  processTree,
  signalProcesses,
} = await import('../server/proc.ts');

const children = [];
after(() => {
  for (const child of children) child.kill('SIGKILL');
});

const SLEEPER = 'setInterval(() => {}, 1000)';
/** A node process with a marker among its arguments, and a grandchild with another one. */
function launch(marker, { detached = false, env = process.env } = {}) {
  const parent = `const { spawn } = require('node:child_process'); spawn(process.execPath, ['-e', ${JSON.stringify(SLEEPER)}, '${marker}-grandchild']); ${SLEEPER}`;
  const child = spawn(process.execPath, ['-e', parent, `${marker}-child`], { stdio: 'ignore', detached, env });
  children.push(child);
  return child;
}
const until = async (condition, what) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(what);
};
const exited = (child) =>
  new Promise((resolve) =>
    child.exitCode !== null || child.signalCode !== null ? resolve() : child.once('exit', resolve),
  );

test('parsePsOutput reads pid, parent, group, start and arguments, and skips what is not a process line', () => {
  const output = [
    '    1     0     1 Fri Dec 18 11:05:09 2026 /sbin/launchd',
    '52608 19497 52608 Tue Dec  8 13:28:08 2026 node -e console.log(1) /Users/x/dossier avec espaces/a.json',
    '  330     1   330 Fri Dec 18 11:05:26 2026 ',
    '22489 22488 22485 Tue Dec 22 13:39:44 2026     /bin/sleep 60   ',
    'une suite de ligne qui ne commence pas par un pid',
    '',
  ].join('\n');
  assert.deepEqual(parsePsOutput(output), [
    { info: { pid: 1, ppid: 0, sid: 1, startTime: 'Fri Dec 18 11:05:09 2026' }, args: '/sbin/launchd' },
    {
      info: { pid: 52608, ppid: 19497, sid: 52608, startTime: 'Tue Dec 8 13:28:08 2026' },
      args: 'node -e console.log(1) /Users/x/dossier avec espaces/a.json',
    },
    { info: { pid: 330, ppid: 1, sid: 330, startTime: 'Fri Dec 18 11:05:26 2026' }, args: '' },
    { info: { pid: 22489, ppid: 22488, sid: 22485, startTime: 'Tue Dec 22 13:39:44 2026' }, args: '/bin/sleep 60' },
  ]);
});

test('a process is found by one of its arguments, the caller excluded, and its tree holds its descendants', async () => {
  const marker = `proc-test-${process.pid}-a`;
  const child = launch(marker);
  await until(() => findProcessesByArgument(`${marker}-grandchild`).length === 1, 'grandchild never found');
  const found = findProcessesByArgument(`${marker}-child`);
  assert.equal(found.length, 1);
  assert.equal(found[0].pid, child.pid);
  assert.equal(found[0].ppid, process.pid);
  assert.notEqual(found[0].startTime, '');
  assert.deepEqual(findProcessesByArgument(`${marker}-child-but-longer`), []);
  assert.deepEqual(findProcessesByArgument(marker), [], 'an argument is matched whole, not as a part of one');

  const tree = processTree(child.pid);
  const grandchild = findProcessesByArgument(`${marker}-grandchild`)[0];
  assert.deepEqual(tree.map((info) => info.pid).sort(), [child.pid, grandchild.pid].sort());
  assert.equal(grandchild.ppid, child.pid);
  assert.deepEqual(processTree(2 ** 22 - 3), [], 'no process, no tree');
});

test('signalProcesses ends a tree, and isAlive tells the process that was read from a reused pid', async () => {
  const marker = `proc-test-${process.pid}-b`;
  const child = launch(marker);
  await until(() => findProcessesByArgument(`${marker}-grandchild`).length === 1, 'grandchild never found');
  const tree = processTree(child.pid);
  assert.equal(tree.length, 2);
  assert.equal(tree.every(isAlive), true);

  // Same pid, other start time: that is not the process that was read, and it is not signalled.
  const other = { ...tree[0], startTime: 'Mon Jan  1 00:00:00 2001' };
  assert.equal(isAlive(other), false);
  signalProcesses([other], 'SIGKILL');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(isAlive(tree[0]), true, 'a signal sent by mistake would have ended it by now');

  signalProcesses(tree, 'SIGKILL');
  await exited(child);
  await until(() => tree.every((info) => !isAlive(info)), 'the tree was not ended');
  assert.deepEqual(findProcessesByArgument(`${marker}-child`), []);
  assert.deepEqual(findProcessesByArgument(`${marker}-grandchild`), []);
});

test('a process that leads its own group takes the processes of that group into its tree', async () => {
  const marker = `proc-test-${process.pid}-c`;
  const child = launch(marker, { detached: true });
  await until(() => findProcessesByArgument(`${marker}-grandchild`).length === 1, 'grandchild never found');
  const [leader] = findProcessesByArgument(`${marker}-child`);
  assert.equal(leader.sid, child.pid, 'a detached process leads its session and its group');
  assert.equal(findProcessesByArgument(`${marker}-grandchild`)[0].sid, child.pid);
  assert.equal(processTree(child.pid).length, 2);
});

test('parseEnvironment cuts the text of `ps -E` into entries, a value that holds spaces included', () => {
  assert.deepEqual(parseEnvironment('A=1 B=deux mots C= D=x=y'), ['A=1', 'B=deux mots', 'C=', 'D=x=y']);
  assert.deepEqual(parseEnvironment('PATH=/a:/b HOME=/Users/x/Application Support/Cerebro LANG=fr'), [
    'PATH=/a:/b',
    'HOME=/Users/x/Application Support/Cerebro',
    'LANG=fr',
  ]);
  assert.deepEqual(parseEnvironment('A=a  double'), ['A=a  double'], 'the spaces of a value are kept as they are');
  assert.deepEqual(parseEnvironment('A=ver 2=3 B=1'), ['A=ver 2=3', 'B=1'], 'a name does not start with a digit');
  assert.deepEqual(parseEnvironment('LESS=-R --opt=y B=1'), ['LESS=-R --opt=y', 'B=1'], 'nor with a dash');
  assert.deepEqual(parseEnvironment(''), []);
  assert.deepEqual(parseEnvironment('seul'), ['seul'], 'a word before any entry is kept, not lost');
});

test('the environment of a process is read, and only an entry that is there makes a process match', async () => {
  const marker = `proc-test-${process.pid}-d`;
  const entry = `CEREBRO_PROC_PROBE=${marker}`;
  const child = launch(marker, {
    env: { ...process.env, CEREBRO_PROC_PROBE: marker, PROC_PROBE_SPACES: 'a b c', PROC_PROBE_NEXT: '1' },
  });
  await until(() => findProcessesByArgument(`${marker}-child`).length === 1, 'child never found');
  const environment = environmentOf(child.pid);
  assert.ok(environment.includes(entry));
  assert.ok(environment.includes('PROC_PROBE_SPACES=a b c'), 'a value with spaces is one entry');
  assert.ok(environment.includes('PROC_PROBE_NEXT=1'));
  assert.deepEqual(
    findProcessesByArgumentAndEnvironment(`${marker}-child`, entry).map((info) => info.pid),
    [child.pid],
  );
  assert.deepEqual(findProcessesByArgumentAndEnvironment(`${marker}-child`, `${entry}x`), [], 'the whole entry');
  assert.deepEqual(findProcessesByArgumentAndEnvironment(`${marker}-child`, 'CEREBRO_PROC_PROBE'), []);
  assert.deepEqual(findProcessesByArgumentAndEnvironment(`${marker}-child`, 'HOME=/nonexistent'), []);
  assert.deepEqual(findProcessesByArgumentAndEnvironment(`${marker}-nobody`, entry), []);
  // The grandchild got the same environment from its parent.
  await until(() => findProcessesByArgument(`${marker}-grandchild`).length === 1, 'grandchild never found');
  assert.equal(findProcessesByArgumentAndEnvironment(`${marker}-grandchild`, entry).length, 1);
});

test('the environment of a process that is gone cannot be read', async () => {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
  await exited(child);
  assert.equal(environmentOf(child.pid), null);
});

test(
  'a system binary shows no environment on macOS (SIP): it is never matched',
  { skip: process.platform === 'linux' && 'Linux : /proc donne l’environnement de tout processus de l’utilisateur' },
  async () => {
    const sleeper = spawn('/bin/sleep', ['60'], { stdio: 'ignore', env: { ...process.env, PROC_PROBE_SYSTEM: '1' } });
    children.push(sleeper);
    await until(
      () => findProcessesByArgument('/bin/sleep').some((info) => info.pid === sleeper.pid),
      'sleep never found',
    );
    assert.deepEqual(environmentOf(sleeper.pid), []);
    assert.deepEqual(
      findProcessesByArgumentAndEnvironment('/bin/sleep', 'PROC_PROBE_SYSTEM=1').filter(
        (info) => info.pid === sleeper.pid,
      ),
      [],
    );
  },
);

test('the process that reads is never in its own result', async () => {
  const marker = `proc-test-${process.pid}-self`;
  const script = `const { findProcessesByArgument } = await import(${JSON.stringify(new URL('../server/proc.ts', import.meta.url).href)}); process.stdout.write(JSON.stringify(findProcessesByArgument(${JSON.stringify(marker)}).map((info) => info.pid)));`;
  const reader = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script, marker],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  children.push(reader);
  let output = '';
  reader.stdout.on('data', (chunk) => (output += chunk));
  await exited(reader);
  assert.deepEqual(JSON.parse(output), [], 'its own arguments carry the marker, it is not found');
});

test('an argument is found at the start of the command line too, and only whole', async () => {
  const sleeper = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  children.push(sleeper);
  await until(
    () => findProcessesByArgument('/bin/sleep').some((info) => info.pid === sleeper.pid),
    'sleep never found',
  );
  assert.equal(
    findProcessesByArgument('/bin/slee').some((info) => info.pid === sleeper.pid),
    false,
  );
  assert.equal(
    findProcessesByArgument('bin/sleep').some((info) => info.pid === sleeper.pid),
    false,
  );
});

test(
  'a `ps` that fails finds nothing and says so once; a pid that is gone is not a failure',
  { skip: process.platform === 'linux' && 'Linux : pas de ps, /proc est lu' },
  async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    assert.equal(isAlive({ pid: 2 ** 22 - 3, ppid: 1, sid: 1, startTime: 'Mon Jan 1 00:00:00 2001' }), false);
    assert.equal(errors.mock.calls.length, 0, 'ps exits 1 when no pid matches: that is an answer');

    const bin = mkdtempSync(join(tmpdir(), 'cerebro-proc-ps-'));
    writeFileSync(join(bin, 'ps'), '#!/bin/sh\necho "ps: panne simulée" >&2\nexit 2\n', { mode: 0o755 });
    const previous = process.env.PATH;
    process.env.PATH = `${bin}:${previous}`;
    try {
      assert.deepEqual(findProcessesByArgument('anything'), []);
      assert.deepEqual(findProcessesByArgument('anything else'), []);
      assert.equal(errors.mock.calls.length, 1, 'the same failure is logged once');
      assert.match(String(errors.mock.calls[0].arguments[0]), /\[proc\].*ps.*panne simulée/);
    } finally {
      process.env.PATH = previous;
      rmSync(bin, { recursive: true, force: true });
    }
  },
);

test(
  'the environment of a process is unreadable, not empty, when the `ps` that gives it fails',
  { skip: process.platform === 'linux' && 'Linux : pas de ps, /proc est lu' },
  async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    const sleeper = spawn(process.execPath, ['-e', SLEEPER], {
      stdio: 'ignore',
      env: { ...process.env, PROC_PROBE_FAIL: '1' },
    });
    children.push(sleeper);
    await until(() => environmentOf(sleeper.pid)?.includes('PROC_PROBE_FAIL=1'), 'environment never read');
    // A `ps` that fails only when it is asked for the environment, and gives the arguments as usual.
    const bin = mkdtempSync(join(tmpdir(), 'cerebro-proc-ps-env-'));
    const real = execFileSync('which', ['ps'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(bin, 'ps'),
      `#!/bin/sh\ncase "$1" in -wwE) echo "ps: panne de l'environnement" >&2; exit 2;; esac\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
    const previous = process.env.PATH;
    process.env.PATH = `${bin}:${previous}`;
    try {
      assert.equal(environmentOf(sleeper.pid), null);
      assert.match(String(errors.mock.calls.at(-1).arguments[0]), /\[proc\].*panne de l'environnement/);
    } finally {
      process.env.PATH = previous;
      rmSync(bin, { recursive: true, force: true });
    }
  },
);
