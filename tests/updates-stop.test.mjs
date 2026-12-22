import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { writtenBy } from './fixtures/fake-agent-output.mjs';

// [SPEC-OUT] Closing the server ends the version checks under way: a `<cli> --version` started by the hourly check
// must not outlive it (on a machine where the real CLIs are installed it wrote into the folders of whoever had
// closed the server: a test removing its temporary home failed with ENOTEMPTY when `grok` was still writing there).
const root = mkdtempSync(join(tmpdir(), 'cerebro-updates-stop-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
mkdirSync(process.env.CEREBRO_DATA_DIR, { recursive: true });
const { UpdateManager } = await import('../server/updates.ts');

const previousPath = process.env.PATH;
after(() => {
  process.env.PATH = previousPath;
  rmSync(root, { recursive: true, force: true });
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('stop() ends a version check under way and returns once its process has exited', async () => {
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const pidFile = join(root, 'claude.pid');
  // A CLI that never answers: it gives its pid, then sleeps as the same process.
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho $$ > '${pidFile}'\nexec /bin/sleep 60\n`, { mode: 0o755 });
  // Only the fake CLI is found: no real agent is started by this test.
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  const manager = new UpdateManager();
  manager.start();
  const pid = Number((await writtenBy(pidFile)).trim());
  assert.ok(alive(pid), 'the check started the fake CLI');

  const began = Date.now();
  await manager.stop();
  assert.equal(alive(pid), false, 'the process of the check is gone when stop() returns');
  assert.ok(Date.now() - began < 10_000, 'stop() does not wait for the end of the command');
  await manager.stop();
});
