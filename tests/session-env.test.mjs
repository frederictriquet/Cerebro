import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { writtenBy } from './fixtures/fake-agent-output.mjs';

// Un faux « claude » relève l'environnement réellement reçu par le PTY de la session, ainsi que celui de son parent
// direct (le holder), que l'agent peut lire dans /proc/$PPID/environ sous Linux et par `ps -wwE` sous macOS.
const root = mkdtempSync(join(tmpdir(), 'cerebro-session-env-'));
const bin = join(root, 'bin');
const project = join(root, 'project');
const capture = join(root, 'env.json');
mkdirSync(bin);
mkdirSync(project);
writeFileSync(
  join(bin, 'claude'),
  `#!/usr/bin/env node
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const ps = (flags, field) =>
  execFileSync('ps', [flags, '-o', field + '=', '-p', String(process.ppid)], { encoding: 'utf8' }).trim();
const holder = process.platform === 'linux'
  ? { entries: fs.readFileSync('/proc/' + process.ppid + '/environ', 'utf8').split('\\0').filter(Boolean) }
  : { args: ps('-ww', 'args'), command: ps('-wwE', 'command') };
fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ env: process.env, args: process.argv.slice(2), holder }));
`,
  { mode: 0o755 },
);
const secrets = {
  CEREBRO_BIND_TOKEN: 'bind-token-sentinel',
  CEREBRO_SLACK_TOKEN: 'slack-token-sentinel',
  CEREBRO_SLACK_USER: 'slack-user-sentinel',
  CEREBRO_FUTURE_SECRET: 'future-secret-sentinel',
};
// A session of an extra Claude account exports CLAUDE_CONFIG_DIR: without this, folder trust would land in that
// account's real .claude.json instead of the scratch HOME. [SPEC Comptes Claude]
delete process.env.CLAUDE_CONFIG_DIR;
Object.assign(process.env, secrets, {
  HOME: root,
  CEREBRO_DATA_DIR: join(root, 'data'),
  PATH: `${bin}:${process.env.PATH}`,
  CEREBRO_SESSION_ID: 'parent-session',
  CEREBRO_AGENT: 'gemini',
  CEREBRO_TOKEN: 'parent-token',
  CEREBRO_URL: 'http://parent.invalid',
});

const { CerebroDatabase } = await import('../server/db.ts');
// config.ts n'écrit rien à l'import : les dossiers de données sont créés explicitement.
(await import('../server/config.ts')).ensureDataDirs();
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { INTERNAL_URL, ROOT } = await import('../server/config.ts');
const { parseEnvironment } = await import('../server/proc.ts');

after(() => rmSync(root, { recursive: true, force: true }));

/** Lance une session de « claude » sur une base neuve et rend ce que le faux agent a relevé. */
async function withSession(check) {
  rmSync(capture, { force: true });
  const db = new CerebroDatabase(join(root, `cerebro-${randomUUID()}.db`));
  const manager = new SessionManager(db, createServices(db));
  try {
    const created = db.createProject('Projet', project);
    db.updateProject(created.id, { workspaceMode: 'shared' });
    const session = await manager.create(
      db.getProject(created.id),
      { agent: 'claude', mode: 'default', prompt: 'env' },
      undefined,
      undefined,
      undefined,
      { rememberDefaults: false },
    );
    const { env, args, holder } = JSON.parse(await writtenBy(capture));
    await check({ db, session, env, args, holder });
  } finally {
    await manager.shutdown();
    db.close();
  }
}

test('le PTY d’une session ne reçoit que les variables Cerebro de la liste blanche', () =>
  withSession(({ db, session, env }) => {
    const cerebro = Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith('CEREBRO_')));
    assert.deepEqual(cerebro, {
      CEREBRO_SESSION_ID: session.id,
      // L'agent lancé, pas celui de la session parente : les hooks d'agy s'en servent comme garde.
      CEREBRO_AGENT: 'claude',
      CEREBRO_TOKEN: db.getHookToken(session.id),
      CEREBRO_URL: INTERNAL_URL,
      CEREBRO_NOTIFY: join(ROOT, 'bin', 'cerebro-notify'),
      CEREBRO_BACKLOG: join(ROOT, 'bin', 'cerebro-backlog'),
    });
    for (const value of Object.values(secrets)) assert.ok(!JSON.stringify(env).includes(value));
    for (const [key, value] of Object.entries(secrets))
      assert.equal(process.env[key], value, 'L’environnement du serveur reste intact.');
  }));

// [SPEC-MCP-1]
test('claude reçoit le MCP cerebro par un fichier 0600 : ni jeton dans ses arguments, ni variable d’en-tête', () =>
  withSession(({ db, session, env, args }) => {
    const token = db.getHookToken(session.id);
    const file = args[args.indexOf('--mcp-config') + 1];
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).mcpServers, {
      cerebro: {
        type: 'http',
        url: `${INTERNAL_URL}/api/mcp/${session.id}`,
        headers: { 'x-cerebro-token': token },
      },
    });
    assert.ok(!args.join('\n').includes(token));
    assert.deepEqual(
      Object.keys(env).filter((key) => key.startsWith('CEREBRO_MCP_HDR_')),
      [],
    );
  }));

test('le holder, parent direct de l’agent, ne porte aucune variable Cerebro', () =>
  withSession(({ holder }) => {
    const entries = holder.entries ?? parseEnvironment(holder.command.slice(holder.args.length).trimStart());
    assert.ok(entries.includes(`HOME=${root}`), 'L’environnement relevé est bien celui du holder.');
    assert.deepEqual(
      entries.filter((entry) => entry.startsWith('CEREBRO_')),
      [],
      'Le holder ne porte aucune variable Cerebro.',
    );
  }));
