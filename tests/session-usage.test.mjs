import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, mock, test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'cerebro-session-usage-'));
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CEREBRO_BIND_TOKEN = 'browser-token';
process.env.TZ = 'UTC';
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
const { CerebroDatabase } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { usageTracker } = await import('../server/usage.ts');
const { GEMINI_NOT_INSTALLED, buildSessionUsageReport, formatSessionUsage } = await import('../server/usage-report.ts');
const { buildServer } = await import('../server/index.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
mock.method(SessionManager.prototype, 'launch', async () => {
  throw new Error('No agent should be started');
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

const window = (label, percent, resetsAt = '2026-12-17T16:00:00.000Z') => ({ label, percent, minutes: 300, resetsAt });
const auth = { loginExpiresAt: null, accessExpiresAt: null, renewedAt: null, error: null };
const USAGE = [
  {
    agent: 'claude',
    account: { id: null, label: 'principal@example.com' },
    windows: [window('5 h', 80)],
    auth,
    updatedAt: '2026-12-17T13:00:00.000Z',
    error: null,
  },
  {
    agent: 'claude',
    account: { id: 'compte-2', label: 'second@example.com' },
    windows: [window('5 h', 10)],
    auth,
    updatedAt: '2026-12-17T13:00:00.000Z',
    error: null,
  },
  { agent: 'codex', windows: [window('Semaine', 42)], auth, updatedAt: '2026-12-16T10:00:00.000Z', error: null },
  { agent: 'grok', windows: [], auth, updatedAt: null, error: "Compte d'équipe xAI : aucun quota publié" },
];

test('GET /api/session-usage/:id: session token only, every account, Gemini entry when agy is missing', async () => {
  mock.method(usageTracker, 'get', async () => USAGE);
  const app = await buildServer();
  const db = new CerebroDatabase();
  const project = db.createProject('Usage', root);
  const base = {
    projectId: project.id,
    mode: 'auto',
    model: null,
    effort: null,
    prompt: '',
    status: 'exited',
    agentSessionId: null,
  };
  db.createSession(
    { ...base, id: 'on-second', agent: 'claude', title: 'a', claudeAccount: 'compte-2' },
    'second-token',
  );
  db.createSession({ ...base, id: 'codex-one', agent: 'codex', title: 'b' }, 'codex-token');
  try {
    const get = (id, headers) => app.inject({ method: 'GET', url: `/api/session-usage/${id}`, headers });
    assert.equal((await get('on-second', {})).statusCode, 403);
    assert.equal((await get('on-second', { 'x-cerebro-token': 'codex-token' })).statusCode, 403);
    assert.equal((await get('on-second', { authorization: 'Bearer browser-token' })).statusCode, 403);
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/usage', headers: { 'x-cerebro-token': 'second-token' } }))
        .statusCode,
      401,
    );

    const claude = await get('on-second', { 'x-cerebro-token': 'second-token' });
    assert.equal(claude.statusCode, 200);
    const body = claude.json();
    assert.equal(body.agent, 'claude');
    assert.equal(body.claudeAccount, 'compte-2');
    assert.deepEqual(body.usage.slice(0, 4), USAGE);
    assert.equal(body.usage[4].agent, 'gemini');
    assert.match(body.usage[4].error, /non installé/);

    const codex = (await get('codex-one', { 'x-cerebro-token': 'codex-token' })).json();
    assert.equal(codex.agent, 'codex');
    assert.equal(codex.claudeAccount, null);
  } finally {
    await app.close();
    db.close?.();
  }
});

const CLI = join(import.meta.dirname, '..', 'bin', 'cerebro-usage');

function runCli(args, url) {
  const env = { ...process.env, CEREBRO_SESSION_ID: 'on-second', CEREBRO_TOKEN: 'jeton', CEREBRO_URL: url, TZ: 'UTC' };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('cerebro-usage lists every account per agent and marks the session one', async () => {
  const requests = [];
  const gemini = {
    agent: 'gemini',
    windows: [],
    auth: null,
    updatedAt: null,
    error: 'agy (Gemini) non installé sur cette machine',
  };
  const server = createServer((request, response) => {
    requests.push({ url: request.url, token: request.headers['x-cerebro-token'] });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ agent: 'claude', claudeAccount: 'compte-2', usage: [gemini, ...USAGE] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const { code, stdout, stderr } = await runCli([], url);
    assert.equal(stderr, '');
    assert.equal(code, 0);
    assert.deepEqual(requests, [{ url: '/api/session-usage/on-second', token: 'jeton' }]);
    const blocks = stdout.split('\n').filter((line) => !line.startsWith('  '));
    assert.deepEqual(blocks, [
      'Claude · compte principal@example.com',
      'Claude · compte second@example.com (cette session)',
      'Codex',
      'Gemini',
      'Grok',
      '',
    ]);
    assert.match(stdout, /5 h : 80 % utilisés, réinitialisation 17\/12\/2026 16:00/);
    assert.match(stdout, /Semaine : 42 % utilisés/);
    assert.match(stdout, /indisponible : agy \(Gemini\) non installé/);
    assert.match(stdout, /indisponible : Compte d'équipe xAI/);
    assert.equal(formatSessionUsage({ agent: 'claude', claudeAccount: 'compte-2', usage: [gemini, ...USAGE] }), stdout);

    const json = await runCli(['--json'], url);
    assert.equal(JSON.parse(json.stdout).claudeAccount, 'compte-2');
    const bad = await runCli(['--oops'], url);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /Arguments inattendus/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('buildSessionUsageReport and formatSessionUsage cover every quota state and session marker', async () => {
  const withoutGemini = await buildSessionUsageReport(
    { agent: 'codex', claudeAccount: 'ignored-on-codex' },
    { get: async () => USAGE },
  );
  assert.equal(withoutGemini.agent, 'codex');
  assert.equal(withoutGemini.claudeAccount, null);
  assert.deepEqual(withoutGemini.usage, [...USAGE, GEMINI_NOT_INSTALLED]);

  const installedGemini = {
    agent: 'gemini',
    windows: [{ label: 'Gemini 5 h', percent: 42.6, minutes: 300, resetsAt: null }],
    auth: {
      loginExpiresAt: '2026-12-20T09:30:00.000Z',
      accessExpiresAt: null,
      renewedAt: null,
      error: null,
    },
    updatedAt: '2026-12-17T14:05:00.000Z',
    error: 'délai dépassé',
  };
  const withGemini = await buildSessionUsageReport(
    { agent: 'gemini', claudeAccount: null },
    { get: async () => [...USAGE, installedGemini] },
  );
  assert.equal(withGemini.usage.filter((entry) => entry.agent === 'gemini').length, 1);
  assert.deepEqual(withGemini.usage.at(-1), installedGemini);

  const rawUsage = [
    { agent: 'grok', windows: [], auth: null, updatedAt: null, error: null },
    installedGemini,
    {
      agent: 'codex',
      windows: [window('Semaine', 12.2, '2026-12-19T08:00:00.000Z')],
      auth: {
        loginExpiresAt: '2026-12-25T00:00:00.000Z',
        accessExpiresAt: null,
        renewedAt: null,
        error: 'jeton expiré',
      },
      updatedAt: '2026-12-16T10:00:00.000Z',
      error: null,
    },
    USAGE[0],
    USAGE[1],
  ];
  const snapshot = [...rawUsage];
  const formatted = formatSessionUsage({ agent: 'gemini', claudeAccount: null, usage: rawUsage });
  assert.deepEqual(rawUsage, snapshot);
  assert.equal(
    formatted,
    [
      'Claude · compte principal@example.com',
      '  5 h : 80 % utilisés, réinitialisation 17/12/2026 16:00',
      '  relevé le 17/12/2026 13:00',
      'Claude · compte second@example.com',
      '  5 h : 10 % utilisés, réinitialisation 17/12/2026 16:00',
      '  relevé le 17/12/2026 13:00',
      'Codex',
      '  Semaine : 12 % utilisés, réinitialisation 19/12/2026 08:00',
      '  relevé le 16/12/2026 10:00',
      '  connexion : jeton expiré',
      'Gemini (cette session)',
      '  Gemini 5 h : 43 % utilisés',
      '  relevé non actualisé : délai dépassé',
      '  relevé le 17/12/2026 14:05',
      '  reconnexion requise avant le 20/12/2026 09:30',
      'Grok',
      '  aucune limite relevée',
      '',
    ].join('\n'),
  );

  const mainClaude = formatSessionUsage({ agent: 'claude', claudeAccount: null, usage: [USAGE[0], USAGE[1]] });
  assert.match(mainClaude, /^Claude · compte principal@example\.com \(cette session\)\n/m);
  assert.doesNotMatch(mainClaude, /second@example\.com \(cette session\)/);

  const singleClaude = formatSessionUsage({
    agent: 'claude',
    claudeAccount: null,
    usage: [{ agent: 'claude', windows: [], auth: null, updatedAt: null, error: 'hors ligne' }],
  });
  assert.equal(singleClaude, 'Claude (cette session)\n  indisponible : hors ligne\n');
});
