import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-DEV-5] CEREBRO_VITE_PORT: one port for the Vite dev server, read by server/ports.ts and reused by
// server/origin.ts (trusted origins) and web/vite.config.ts (server.port), so a second instance can run next to
// the main one.
const dataDir = mkdtempSync(join(tmpdir(), 'cerebro-vite-port-'));
after(() => rmSync(dataDir, { recursive: true, force: true }));
process.env.CEREBRO_DATA_DIR = dataDir;
delete process.env.CEREBRO_VITE_PORT;
const { DEFAULT_VITE_DEV_PORT, VITE_DEV_PORT, parseVitePort } = await import('../server/ports.ts');

const originUrl = new URL('../server/origin.ts', import.meta.url).href;
const viteConfigPath = new URL('../web/vite.config.ts', import.meta.url).pathname;

// Runs `script` in a fresh process, so that the variable is read at import exactly as `npm run dev` does.
function inChild(script, viteVariable) {
  const env = { PATH: process.env.PATH, HOME: dataDir, CEREBRO_DATA_DIR: dataDir };
  if (viteVariable !== undefined) env.CEREBRO_VITE_PORT = viteVariable;
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], {
    env,
    encoding: 'utf8',
    cwd: new URL('..', import.meta.url).pathname,
  });
}

const trustedOrigins = `
  const { originPolicy } = await import(${JSON.stringify(originUrl)});
  const policy = originPolicy({ host: '127.0.0.1', port: 4318, publicUrl: 'http://127.0.0.1:4318', tokenProtected: false });
  console.log(JSON.stringify([...policy.trusted]));
`;
const vitePort = `
  const { loadConfigFromFile } = await import('vite');
  const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, ${JSON.stringify(viteConfigPath)});
  console.log(JSON.stringify(loaded.config.server.port));
`;

test('the Vite port defaults to 5173 and accepts an integer between 1 and 65535', () => {
  assert.equal(DEFAULT_VITE_DEV_PORT, 5173);
  assert.equal(VITE_DEV_PORT, 5173);
  assert.equal(parseVitePort(undefined), 5173);
  for (const [value, port] of [
    ['1', 1],
    ['5174', 5174],
    ['65535', 65535],
  ]) {
    assert.equal(parseVitePort(value), port, value);
  }
});

test('an invalid Vite port is refused with an explicit message', () => {
  for (const invalid of ['', ' ', 'abc', '0', '65536', '-1', '5173.5', '12abc', '0x10', '1e3', ' 5173']) {
    assert.throws(
      () => parseVitePort(invalid),
      /CEREBRO_VITE_PORT invalide.*entier entre 1 et 65535/,
      JSON.stringify(invalid),
    );
  }
});

test('the trusted origins follow CEREBRO_VITE_PORT, and stay on 5173 without it', () => {
  const moved = inChild(trustedOrigins, '5174');
  assert.equal(moved.status, 0, moved.stderr);
  const movedOrigins = JSON.parse(moved.stdout);
  assert.ok(movedOrigins.includes('http://127.0.0.1:5174'), moved.stdout);
  assert.ok(movedOrigins.includes('http://localhost:5174'), moved.stdout);
  assert.ok(!movedOrigins.some((origin) => origin.endsWith(':5173')), moved.stdout);

  const unset = inChild(trustedOrigins);
  assert.equal(unset.status, 0, unset.stderr);
  const unsetOrigins = JSON.parse(unset.stdout);
  assert.ok(unsetOrigins.includes('http://127.0.0.1:5173'), unset.stdout);
  assert.ok(!unsetOrigins.some((origin) => origin.endsWith(':5174')), unset.stdout);
});

test('web/vite.config.ts listens on CEREBRO_VITE_PORT, and on 5173 without it', () => {
  const moved = inChild(vitePort, '5174');
  assert.equal(moved.status, 0, moved.stderr);
  assert.equal(JSON.parse(moved.stdout), 5174);
  const unset = inChild(vitePort);
  assert.equal(unset.status, 0, unset.stderr);
  assert.equal(JSON.parse(unset.stdout), 5173);
});

test('an invalid CEREBRO_VITE_PORT stops the start with an explicit message', () => {
  const result = inChild(trustedOrigins, 'abc');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\[ports\] CEREBRO_VITE_PORT invalide : « abc » \(entier entre 1 et 65535 attendu\)/);
});
