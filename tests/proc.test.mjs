import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-DEV-6] Process discovery: /proc on Linux, one `ps` call per reading elsewhere (macOS). The parser of the `ps`
// output runs everywhere; the readings of real processes run on both platforms.
const {
  findProcessesByArgument,
  findProcessesByArgumentAndEnvironment,
  isAlive,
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
function launch(marker, { detached = false } = {}) {
  const parent = `const { spawn } = require('node:child_process'); spawn(process.execPath, ['-e', ${JSON.stringify(SLEEPER)}, '${marker}-grandchild']); ${SLEEPER}`;
  const child = spawn(process.execPath, ['-e', parent, `${marker}-child`], { stdio: 'ignore', detached });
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

test(
  'the environment of a process is read on Linux only: ps does not give it',
  { skip: process.platform === 'linux' && 'Linux : /proc donne l’environnement, couvert par vscode.test.mjs' },
  async () => {
    const marker = `proc-test-${process.pid}-d`;
    launch(marker);
    await until(() => findProcessesByArgument(`${marker}-child`).length === 1, 'child never found');
    assert.deepEqual(findProcessesByArgumentAndEnvironment(`${marker}-child`, 'HOME=/nonexistent'), []);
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
