import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC Comptes Claude] Comptes supplémentaires sous ~/.claude-accounts : choix automatique, environnement du PTY,
// reprise sous le même compte et confiance des dossiers dans le .claude.json du compte.
const root = mkdtempSync(join(tmpdir(), 'cerebro-claude-accounts-'));
const bin = join(root, 'bin');
const project = join(root, 'project');
const capture = join(root, 'env.json');
const accounts = join(root, '.claude-accounts');
const second = join(accounts, 'second');
mkdirSync(bin);
mkdirSync(project);
mkdirSync(second, { recursive: true });
writeFileSync(
  join(bin, 'claude'),
  `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ ...process.env, ARGV: process.argv.slice(2) }));
`,
  { mode: 0o755 },
);
// Sous macOS, les identifiants du compte principal se cherchent dans le trousseau : un faux `security` répond « introuvable »
// (code 44), si bien que le test ne lit jamais le trousseau réel de la machine.
writeFileSync(join(bin, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 });
// The real `agy`, signed out under this throwaway HOME, would open Google's sign-in page in the browser.
writeFileSync(join(bin, 'agy'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
// Compte principal sans identifiants (non connecté) ; compte « second » connecté, jeton d'accès expiré : aucun
// appel réseau, charge inconnue donc 0.
writeFileSync(
  join(second, '.credentials.json'),
  JSON.stringify({ claudeAiOauth: { accessToken: 'token', expiresAt: 1, refreshTokenExpiresAt: null } }),
);
writeFileSync(join(second, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'second@example.test' } }));
// Compte « third » dont la connexion a expiré (refreshTokenExpiresAt passé) : écarté du choix.
const third = join(accounts, 'third');
mkdirSync(third);
writeFileSync(
  join(third, '.credentials.json'),
  JSON.stringify({ claudeAiOauth: { accessToken: 'token', expiresAt: 1, refreshTokenExpiresAt: 1 } }),
);
delete process.env.CLAUDE_CONFIG_DIR;
Object.assign(process.env, {
  HOME: root,
  CEREBRO_DATA_DIR: join(root, 'data'),
  CEREBRO_CLAUDE_ACCOUNTS_DIR: accounts,
  PATH: `${bin}:${process.env.PATH}`,
});

const { CerebroDatabase } = await import('../server/db.ts');
(await import('../server/config.ts')).ensureDataDirs();
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { listClaudeAccounts, pickClaudeAccount, pickResumeClaudeAccount } = await import('../server/claude-accounts.ts');
const { UsageTracker } = await import('../server/usage.ts');

after(() => rmSync(root, { recursive: true, force: true }));

test('pickClaudeAccount : charge la plus basse, puis le moins de sessions en cours, comptes non connectés écartés', () => {
  const none = new Map();
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: 80 },
        { id: 'b', load: 20 },
      ],
      none,
    ),
    'b',
  );
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: 10 },
        { id: 'b', load: 20 },
      ],
      none,
    ),
    null,
  );
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: 0 },
        { id: 'b', load: 0 },
      ],
      new Map([
        [null, 2],
        ['b', 1],
      ]),
    ),
    'b',
  );
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: 0 },
        { id: 'b', load: 0 },
      ],
      none,
    ),
    null,
    'égalité : ordre de la liste',
  );
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: null },
        { id: 'b', load: 95 },
      ],
      none,
    ),
    'b',
  );
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: null },
        { id: 'b', load: null },
      ],
      none,
    ),
    null,
  );
});

test('pickClaudeAccount : sous 90 %, la semaine qui se réinitialise la première (à l’heure près, inconnue en dernier)', () => {
  const none = new Map();
  const now = Date.parse('2026-12-18T12:00:00Z');
  const day = 86_400_000;
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: 50, weeklyResetAt: now + day },
        { id: 'b', load: 10, weeklyResetAt: now + 5 * day },
      ],
      none,
    ),
    null,
    'la semaine du principal se perd plus tôt',
  );
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: 92, weeklyResetAt: now + day },
        { id: 'b', load: 10, weeklyResetAt: now + 5 * day },
      ],
      none,
    ),
    'b',
    'principal saturé',
  );
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: 95, weeklyResetAt: now + day },
        { id: 'b', load: 92, weeklyResetAt: now + 5 * day },
      ],
      none,
    ),
    'b',
    'tous saturés : le moins chargé',
  );
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: 40, weeklyResetAt: now + day },
        { id: 'b', load: 20, weeklyResetAt: now + day + 600_000 },
      ],
      none,
    ),
    'b',
    'même heure de réinitialisation : le moins chargé',
  );
  assert.equal(
    pickClaudeAccount(
      [
        { id: null, load: 10, weeklyResetAt: null },
        { id: 'b', load: 50, weeklyResetAt: now + 3 * day },
      ],
      none,
    ),
    'b',
    'réinitialisation inconnue en dernier',
  );
});

test('pickResumeClaudeAccount : garde le compte de la session sauf s’il est saturé, déconnecté ou disparu', () => {
  const none = new Map();
  const loads = (own) => [
    { id: null, load: 5 },
    { id: 'b', load: own },
  ];
  assert.equal(pickResumeClaudeAccount('b', loads(50), none), 'b');
  assert.equal(pickResumeClaudeAccount('b', loads(90), none), null);
  assert.equal(pickResumeClaudeAccount('b', loads(null), none), null);
  assert.equal(pickResumeClaudeAccount('gone', loads(50), none), null);
});

test('listClaudeAccounts : principal puis les dossiers de ~/.claude-accounts, libellé = adresse du compte', () => {
  mkdirSync(join(accounts, 'Not_valid'));
  assert.deepEqual(
    listClaudeAccounts().map(({ id, label, configDir }) => ({ id, label, configDir })),
    [
      { id: null, label: 'principal', configDir: null },
      { id: 'second', label: 'second@example.test', configDir: second },
      { id: 'third', label: 'third', configDir: third },
    ],
  );
});

test('UsageTracker.claudeLoads : non connecté ou connexion expirée → null, jeton d’accès expiré sans chiffres → 0', async () => {
  const tracker = new UsageTracker(null);
  await tracker.refreshClaude();
  assert.deepEqual(tracker.claudeLoads(), [
    { id: null, load: null, weeklyResetAt: null },
    { id: 'second', load: 0, weeklyResetAt: null },
    { id: 'third', load: null, weeklyResetAt: null },
  ]);
  const usage = await tracker.get();
  const claude = usage.filter((entry) => entry.agent === 'claude');
  assert.deepEqual(
    claude.map((entry) => entry.account),
    [
      { id: null, label: 'principal' },
      { id: 'second', label: 'second@example.test' },
      { id: 'third', label: 'third' },
    ],
  );
  assert.match(claude[1].error, /expiré/);
  // Linux lit un fichier absent (« Non connecté »), macOS cherche dans le trousseau et le dit.
  assert.equal(
    claude[0].error,
    process.platform === 'darwin'
      ? 'Identifiants Claude introuvables dans le trousseau macOS. Reconnexion : claude auth login'
      : 'Non connecté. Reconnexion : claude auth login',
  );
});

async function nextCapture() {
  const deadline = Date.now() + 10_000;
  while (!existsSync(capture) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  const env = JSON.parse(readFileSync(capture, 'utf8'));
  rmSync(capture);
  return env;
}

async function exited(db, id) {
  const deadline = Date.now() + 10_000;
  while (db.getSession(id)?.status !== 'exited' && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(db.getSession(id)?.status, 'exited');
}

test('session Claude : compte choisi, CLAUDE_CONFIG_DIR, reprise sous le même compte, choix forcé', async () => {
  const db = new CerebroDatabase(join(root, 'cerebro.db'));
  const manager = new SessionManager(db, createServices(db));
  try {
    const created = db.createProject('Projet', project);
    db.updateProject(created.id, { workspaceMode: 'shared' });
    const launch = (options) =>
      manager.create(
        db.getProject(created.id),
        { agent: 'claude', mode: 'default', prompt: 'env' },
        {
          rememberDefaults: false,
          ...options,
        },
      );

    const auto = await launch({});
    assert.equal(auto.claudeAccount, 'second', 'le principal n’est pas connecté');
    assert.equal((await nextCapture()).CLAUDE_CONFIG_DIR, second);
    const state = JSON.parse(readFileSync(join(second, '.claude.json'), 'utf8'));
    assert.ok(state.projects?.[project], 'confiance écrite dans le .claude.json du compte');
    assert.equal(state.oauthAccount.emailAddress, 'second@example.test');

    await exited(db, auto.id);
    await manager.resume(auto.id);
    const resumed = await nextCapture();
    assert.equal(resumed.CLAUDE_CONFIG_DIR, second, 'la reprise garde le compte');
    assert.equal(resumed.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG, '1', 'pas d’écran « belongs to another account »');
    const name = resumed.ARGV[resumed.ARGV.indexOf('--name') + 1];
    assert.match(name, /^projet-[0-9a-f]{4}$/, 'nom de pair court, repris à l’identique');
    assert.equal(db.getSession(auto.id).claudeAccount, 'second');

    const main = await launch({ claudeAccount: null });
    assert.equal(main.claudeAccount, null);
    assert.equal((await nextCapture()).CLAUDE_CONFIG_DIR, undefined);

    const chrome = await launch({ claudeOptions: { codeMode: false, chrome: true } });
    assert.equal(chrome.claudeAccount, 'second', 'Chrome coché : choix automatique, comme sans Chrome');
    const chromeEnv = await nextCapture();
    assert.equal(chromeEnv.CLAUDE_CONFIG_DIR, second);
    assert.ok(chromeEnv.ARGV.includes('--chrome'));

    const lapsed = await launch({ claudeAccount: 'third' });
    assert.equal((await nextCapture()).CLAUDE_CONFIG_DIR, third);
    await exited(db, lapsed.id);
    await manager.resume(lapsed.id);
    assert.equal((await nextCapture()).CLAUDE_CONFIG_DIR, second, 'connexion expirée : la reprise change de compte');
    assert.equal(db.getSession(lapsed.id).claudeAccount, 'second', 'nouveau compte enregistré');

    await assert.rejects(launch({ claudeAccount: 'absent' }), /introuvable/);
  } finally {
    await manager.shutdown();
    db.close();
  }
});
