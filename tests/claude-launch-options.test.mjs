import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC UI web › Vue projet] Cases « Mode code » et « Chrome » d'un lancement Claude.
const root = mkdtempSync(join(tmpdir(), 'cerebro-claude-options-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mkdirSync(process.env.CEREBRO_DATA_DIR, { recursive: true });

const { buildAgentCommand } = await import('../server/agents.ts');
const { Catalog } = await import('../server/catalog.ts');
const { CerebroDatabase } = await import('../server/db.ts');
const { buildServer } = await import('../server/index.ts');
const { PeerSync } = await import('../server/peers.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { MODES, parseSession } = await import('../shared/types.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});

const catalog = new Catalog({
  claude: {
    models: [{ value: 'claude-sonnet-4-6', label: 'Sonnet', description: '', efforts: ['high'] }],
    efforts: ['high'],
    defaultModel: 'claude-sonnet-4-6',
  },
  codex: {
    models: [{ value: 'gpt-5', label: 'GPT-5', description: '', efforts: ['high'] }],
    efforts: ['high'],
    defaultModel: 'gpt-5',
  },
});

// Lancements capturés sans PTY : les options reçues par SessionManager.launch, puis la session enregistrée.
const launched = [];
mock.method(SessionManager.prototype, 'launch', async function (project, options) {
  const { agent, mode, tuning, prompt, existingId = null, claudeOptions } = options;
  const id = existingId ?? `sess-${launched.length + 1}`;
  launched.push({ agent, existingId, claudeOptions });
  if (existingId !== null) return this.db.updateSession(existingId, { status: 'exited', exitCode: 0 });
  return this.db.createSession(
    {
      id,
      projectId: project.id,
      agent,
      mode,
      ...tuning,
      prompt,
      title: prompt,
      status: 'exited',
      agentSessionId: `agent-${id}`,
      claudeOptions: agent === 'claude' ? (claudeOptions ?? null) : null,
    },
    'hook-token',
  );
});

after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

const settingsOf = (args) => JSON.parse(args[args.indexOf('--settings') + 1]);

test('buildAgentCommand : mode code par --settings, Chrome par --chrome / --no-chrome', () => {
  const tuning = { model: null, effort: null };
  const plain = buildAgentCommand('claude', 'auto', '', 'id', null, tuning);
  assert.equal(settingsOf(plain.args).env, undefined, 'sans option : réglages de ~/.claude');
  assert.ok(!plain.args.includes('--chrome') && !plain.args.includes('--no-chrome'));
  assert.ok(settingsOf(plain.args).hooks.Stop, 'hooks conservés');

  for (const resume of [null, 'previous']) {
    const browser = buildAgentCommand('claude', 'auto', '', 'id', resume, tuning, {
      codeMode: false,
      chrome: true,
    });
    assert.deepEqual(settingsOf(browser.args).env, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '0' });
    assert.ok(settingsOf(browser.args).hooks.Stop, 'hooks conservés avec env');
    assert.ok(browser.args.includes('--chrome') && !browser.args.includes('--no-chrome'));

    const code = buildAgentCommand('claude', 'auto', '', 'id', resume, tuning, { codeMode: true, chrome: false });
    assert.deepEqual(settingsOf(code.args).env, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' });
    assert.ok(code.args.includes('--no-chrome') && !code.args.includes('--chrome'));
  }
});

// [SPEC-MCP-1]
test('buildAgentCommand : outils du seul serveur cerebro approuvés pour Claude, prompt laissé en dernier', () => {
  const tuning = { model: 'claude-sonnet-4-6', effort: 'high' };
  const allowed = (args) => args.filter((arg) => /^--allowed-?tools/i.test(arg));
  for (const mode of MODES) {
    for (const resume of [null, 'previous']) {
      for (const options of [null, { codeMode: true, chrome: false }]) {
        const { args } = buildAgentCommand('claude', mode, 'Corrige le test', 'id', resume, tuning, options, 'demo-1');
        const label = `${mode}, ${resume === null ? 'création' : 'reprise'}`;
        // One argument holding its only value: nothing after it can be read as another tool.
        assert.deepEqual(allowed(args), ['--allowedTools=mcp__cerebro__*'], label);
        assert.ok(!args.some((arg) => arg !== '--allowedTools=mcp__cerebro__*' && arg.includes('mcp__')), label);
        assert.ok(args[args.indexOf('--allowedTools=mcp__cerebro__*') + 1].startsWith('--'), label);
        if (resume === null) {
          assert.equal(args.at(-1), 'Corrige le test', label);
          assert.equal(args.at(-3), '--append-system-prompt', label);
        } else assert.ok(!args.includes('Corrige le test'), label);
      }
    }
  }
  for (const agent of ['codex', 'gemini', 'grok'])
    assert.deepEqual(
      allowed(buildAgentCommand(agent, 'plan', 'x', 'id', null, { model: null, effort: null }).args),
      [],
    );
});

test('buildAgentCommand : outils du seul serveur cerebro approuvés pour Grok, dans tous les modes', () => {
  for (const mode of MODES) {
    for (const resume of [null, 'previous']) {
      const { args } = buildAgentCommand('grok', mode, 'Corrige le test', 'id', resume, { model: null, effort: null });
      assert.deepEqual(
        args.filter((arg) => arg.startsWith('--allow')),
        ['--allow=MCPTool(cerebro__*)'],
        mode,
      );
      assert.equal(args.includes('--always-approve'), false);
      assert.equal(args.at(-1) === 'Corrige le test', resume === null);
    }
  }
});

test('API : options transmises au lancement, gardées pour la reprise, validées, ignorées hors Claude', async () => {
  const app = await buildServer({ catalog });
  const projectDir = join(root, 'projet');
  mkdirSync(projectDir);
  try {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        payload: { name: 'Demo', path: projectDir, workspaceMode: 'shared' },
      })
    ).json();
    const launch = (payload) => app.inject({ method: 'POST', url: `/api/projects/${project.id}/sessions`, payload });

    let response = await launch({
      agent: 'claude',
      prompt: 'avec Chrome',
      claudeOptions: { codeMode: false, chrome: true },
    });
    assert.equal(response.statusCode, 201);
    const browser = response.json();
    assert.deepEqual(browser.claudeOptions, { codeMode: false, chrome: true });
    assert.deepEqual(parseSession(browser).claudeOptions, { codeMode: false, chrome: true });
    assert.deepEqual(launched.at(-1).claudeOptions, { codeMode: false, chrome: true });

    response = await app.inject({ method: 'POST', url: `/api/sessions/${browser.id}/resume` });
    assert.equal(response.statusCode, 200);
    assert.equal(launched.at(-1).existingId, browser.id);
    assert.deepEqual(
      launched.at(-1).claudeOptions,
      { codeMode: false, chrome: true },
      'reprise avec les mêmes options',
    );

    response = await launch({ agent: 'claude', prompt: 'sans option' });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().claudeOptions, null);
    assert.equal(launched.at(-1).claudeOptions, undefined);

    for (const claudeOptions of [{ codeMode: true, chrome: true }, { codeMode: 'non', chrome: false }, true]) {
      const before = launched.length;
      response = await launch({ agent: 'claude', prompt: 'refusé', claudeOptions });
      assert.equal(response.statusCode, 400, JSON.stringify(claudeOptions));
      assert.equal(launched.length, before, 'rien n’est lancé');
    }
    assert.match(
      (await launch({ agent: 'claude', claudeOptions: { codeMode: true, chrome: true } })).json().error,
      /Chrome/,
    );

    response = await launch({ agent: 'codex', prompt: 'codex', claudeOptions: { codeMode: false, chrome: true } });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().claudeOptions, null, 'sans effet hors Claude');

    // Jamais mémorisées dans les réglages du projet.
    const saved = (await app.inject({ method: 'GET', url: '/api/projects' })).json().find((p) => p.id === project.id);
    assert.equal(saved.sessionDefaults.claudeOptions, undefined);
  } finally {
    await app.close();
  }
  // Relues après redémarrage (même base).
  const db = new CerebroDatabase();
  try {
    assert.deepEqual(db.getSession('sess-1').claudeOptions, { codeMode: false, chrome: true });
  } finally {
    db.close();
  }
});

// [SPEC Lancement des agents] Nom de pair court imposé par --name, stable d'une reprise à l'autre.
test('claudePeerName : slug du projet et 4 caractères de la session ; --name seulement quand il est donné', async () => {
  const { claudePeerName } = await import('../server/agents.ts');
  assert.equal(claudePeerName('Cerebro', 'e5a1b2c3-0000-4000-8000-000000000000'), 'cerebro-e5a1');
  assert.equal(claudePeerName('Équipe Données & IA', 'ab12'), 'equipe-donne-ab12');
  assert.equal(claudePeerName('***', '9f8e7d'), 'session-9f8e');
  const tuning = { model: null, effort: null };
  const named = buildAgentCommand('claude', 'auto', '', 'id', null, tuning, null, 'cerebro-e5a1');
  assert.deepEqual(named.args.slice(named.args.indexOf('--name'), named.args.indexOf('--name') + 2), [
    '--name',
    'cerebro-e5a1',
  ]);
  assert.ok(!buildAgentCommand('claude', 'auto', '', 'id', null, tuning).args.includes('--name'));
  assert.ok(!buildAgentCommand('codex', 'auto', '', 'id', null, tuning, null, 'x').args.includes('--name'));
});
