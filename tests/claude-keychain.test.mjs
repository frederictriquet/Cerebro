import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC Comptes Claude] The Keychain item of Claude Code's credentials. One service can hold several items, one per
// Keychain « account »: a CLI started without USER writes one under « unknown », with no `claudeAiOauth` key, and
// `security` without `-a` may return that one. The usage tracker reads the item of the user first.
const root = mkdtempSync(join(tmpdir(), 'cerebro-claude-keychain-'));
const bin = join(root, 'bin');
const accounts = join(root, '.claude-accounts');
const second = join(accounts, 'second');
const items = join(root, 'items.json');
const calls = join(root, 'calls.log');
mkdirSync(bin);
mkdirSync(second, { recursive: true });
// A fake `security` over a list of items: `-s` is required, `-a` narrows, and without `-a` the LAST item of the
// service answers (the one macOS returned: the more recent « unknown »), or fails with the item's `exit`. The real
// Keychain is never read.
writeFileSync(
  join(bin, 'security'),
  `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const service = value('-s');
const account = value('-a');
const found = JSON.parse(readFileSync(${JSON.stringify(items)}, 'utf8')).filter(
  (item) => item.service === service && (account === undefined || item.account === account),
);
if (args[0] !== 'find-generic-password' || !args.includes('-w') || found.length === 0) process.exit(44);
const answer = found[found.length - 1];
// An item that answers with an error: a locked Keychain (36), a timeout... anything but « not found » (44).
if (answer.exit !== undefined) {
  process.stderr.write('security: the Keychain says no\\n');
  process.exit(answer.exit);
}
process.stdout.write(answer.secret + '\\n');
`,
  { mode: 0o755 },
);
writeFileSync(join(second, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'second@example.test' } }));

// The code under test reads the Keychain on macOS only: the test runs the same way elsewhere.
Object.defineProperty(process, 'platform', { value: 'darwin' });
delete process.env.CLAUDE_CONFIG_DIR;
Object.assign(process.env, {
  HOME: root,
  CEREBRO_DATA_DIR: join(root, 'data'),
  CEREBRO_CLAUDE_ACCOUNTS_DIR: accounts,
  // Node and the system tools only: no real `claude`, `security` or `agy` can be reached from this test.
  PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
});
const user = process.env.USER;
after(() => {
  if (user === undefined) delete process.env.USER;
  else process.env.USER = user;
  rmSync(root, { recursive: true, force: true });
});

const { UsageTracker } = await import('../server/usage.ts');

const SERVICE = 'Claude Code-credentials';
const hashed = (dir) => `${SERVICE}-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`;
// An access token already expired: no network call, the tracker says so, which proves the item was read.
const signedIn = JSON.stringify({
  claudeAiOauth: { accessToken: 'token', expiresAt: 1, refreshTokenExpiresAt: null },
  mcpOAuth: {},
});
const mcpOnly = JSON.stringify({ mcpOAuth: {} });

function keychain(list) {
  writeFileSync(items, JSON.stringify(list));
  writeFileSync(calls, '');
}
/** The lookups of one service (the tracker reads the extra account too), as the arguments after the command. */
const lookups = (service = SERVICE) =>
  readFileSync(calls, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line).slice(1).join(' '))
    .filter((line) => line.startsWith(`-s ${service} `));

async function mainAccount() {
  const tracker = new UsageTracker(null);
  await tracker.refreshClaude();
  const load = tracker.claudeLoads().find((entry) => entry.id === null);
  const entry = (await tracker.get()).find((usage) => usage.agent === 'claude' && usage.account?.id === null);
  return { load: load.load, error: entry.error };
}

test('with two items under the service, the item of the user is read, not the one `security` returns first', async () => {
  process.env.USER = 'alice';
  keychain([
    { service: SERVICE, account: 'alice', secret: signedIn },
    { service: SERVICE, account: 'unknown', secret: mcpOnly },
  ]);
  const { load, error } = await mainAccount();
  // Signed in (load 0 for an expired token with no figures), not « Pas de connexion OAuth Claude ».
  assert.equal(load, 0);
  assert.match(error, /expiré/);
  assert.deepEqual(lookups(), [`-s ${SERVICE} -a alice -w`]);
});

test('the item without the key is what it is: the account says it has no OAuth connection', async () => {
  process.env.USER = 'alice';
  keychain([{ service: SERVICE, account: 'alice', secret: mcpOnly }]);
  const { load, error } = await mainAccount();
  assert.equal(load, null);
  assert.match(error, /Pas de connexion OAuth Claude/);
});

test('when the user has no item, the lookup falls back to the service alone', async () => {
  process.env.USER = 'alice';
  keychain([{ service: SERVICE, account: 'older-login', secret: signedIn }]);
  const { load, error } = await mainAccount();
  assert.equal(load, 0);
  assert.match(error, /expiré/);
  assert.deepEqual(lookups(), [`-s ${SERVICE} -a alice -w`, `-s ${SERVICE} -w`]);
});

for (const [name, value] of [
  ['absent', undefined],
  ['empty', ''],
]) {
  test(`with USER ${name}, the account is the one of the system user`, async () => {
    if (value === undefined) delete process.env.USER;
    else process.env.USER = value;
    keychain([
      { service: SERVICE, account: userInfo().username, secret: signedIn },
      { service: SERVICE, account: 'unknown', secret: mcpOnly },
    ]);
    const { load } = await mainAccount();
    assert.equal(load, 0);
    assert.deepEqual(lookups(), [`-s ${SERVICE} -a ${userInfo().username} -w`]);
  });
}

test('an extra account looks up its own hashed service, with the user first, and never the main one', async () => {
  process.env.USER = 'alice';
  const service = hashed(second);
  keychain([
    { service, account: 'alice', secret: signedIn },
    { service, account: 'unknown', secret: mcpOnly },
    { service: SERVICE, account: 'alice', secret: mcpOnly },
  ]);
  const tracker = new UsageTracker(null);
  await tracker.refreshClaude();
  assert.equal(tracker.claudeLoads().find((entry) => entry.id === 'second').load, 0);
  assert.deepEqual(lookups(service), [`-s ${service} -a alice -w`]);
  // Its own item answered: the item of the main account (no OAuth key here) was never taken for it.
});

test('a Keychain that fails for another reason than « not found » is reported, never read around', async () => {
  process.env.USER = 'alice';
  keychain([
    { service: SERVICE, account: 'alice', exit: 51 },
    { service: SERVICE, account: 'unknown', secret: mcpOnly },
  ]);
  const { load, error } = await mainAccount();
  // The lookup stops at the item of the user: no fall back to the other item, which has no OAuth key.
  assert.deepEqual(lookups(), [`-s ${SERVICE} -a alice -w`]);
  assert.match(error, /Lecture du trousseau macOS impossible/);
  assert.doesNotMatch(error, /introuvables|Pas de connexion OAuth/);
  // Not signed out: the figures the account had are kept and its place in the automatic choice too.
  assert.equal(load, 0);
});
