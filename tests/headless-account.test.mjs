import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runHeadless } from '../server/headless.ts';

// [SPEC-PL-2] A caller that has chosen the Claude account itself (to check its load before it runs) passes it to
// `runHeadless`, which then runs on that account and does not choose another.
test('runHeadless runs Claude on the account the caller chose, the main one for null', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cerebro-headless-account-'));
  const accounts = join(directory, 'accounts');
  const bin = join(directory, 'bin');
  const capture = join(directory, 'capture.json');
  const injected = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: directory,
    CEREBRO_CLAUDE_ACCOUNTS_DIR: accounts,
  };
  const previous = Object.fromEntries(Object.keys(injected).map((key) => [key, process.env[key]]));
  try {
    await mkdir(bin);
    await mkdir(join(accounts, 'second'), { recursive: true });
    await mkdir(join(accounts, 'third'), { recursive: true });
    await writeFile(
      join(bin, 'claude'),
      `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
readFileSync(0, 'utf8');
writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ config: process.env.CLAUDE_CONFIG_DIR ?? null }));
console.log(JSON.stringify({ answer: 'ok' }));
`,
      { mode: 0o755 },
    );
    Object.assign(process.env, injected);
    const run = (options) =>
      runHeadless({
        agent: 'claude',
        model: null,
        effort: null,
        prompt: 'Answer ok.',
        cwd: directory,
        access: 'none',
        schema: { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } },
        timeoutMs: 10_000,
        signal: new AbortController().signal,
        ...options,
      });
    const config = async () => JSON.parse(await readFile(capture, 'utf8')).config;

    await run({ claudeAccount: 'third' });
    assert.equal(await config(), join(accounts, 'third'));
    await run({ claudeAccount: 'second' });
    assert.equal(await config(), join(accounts, 'second'));
    await run({ claudeAccount: null });
    assert.equal(await config(), null, 'null is the main account: no CLAUDE_CONFIG_DIR');
    await assert.rejects(run({ claudeAccount: 'absent' }), /introuvable/);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
