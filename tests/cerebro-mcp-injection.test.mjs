import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, mock, test } from 'node:test';

// [SPEC-MCP-1] Launch configurations really written for the holder, captured before any agent is started.
const root = realpathSync(mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'cerebro-mcp-')));
process.env.HOME = join(root, 'home');
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CODEX_HOME = join(root, 'codex');
process.env.GROK_HOME = join(root, 'grok');
delete process.env.CLAUDE_CONFIG_DIR;
for (const key of ['HOME', 'CEREBRO_DATA_DIR', 'CODEX_HOME', 'GROK_HOME']) mkdirSync(process.env[key]);
const repo = join(root, 'project');
mkdirSync(repo);
writeFileSync(join(repo, 'index.js'), '');

(await import('../server/config.ts')).ensureDataDirs();
const { INTERNAL_URL, SESSIONS_DIR } = await import('../server/config.ts');
const { CerebroDatabase } = await import('../server/db.ts');
const { holderPaths } = await import('../server/holder-protocol.ts');
const {
  builtinCerebroMcpExtension,
  cleanupSessionExtensions,
  mergeTomlChanges,
  prepareSessionExtensions,
  sessionExtensionsDir,
  withoutMcpServers,
} = await import('../server/mcp.ts');
const { createServices } = await import('../server/services.ts');
const { SessionManager } = await import('../server/sessions.ts');

const AGENTS = ['claude', 'codex', 'gemini', 'grok'];
const grokConfig = join(process.env.GROK_HOME, 'config.toml');

after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  mock.restoreAll();
  rmSync(grokConfig, { force: true });
});

/** What each agent will read about its MCP servers, in one shape: `{name: {url, token} | {command}}`, in order. */
function mcpServers(agent, id, config) {
  const ext = sessionExtensionsDir(SESSIONS_DIR, id);
  const shape = (server, token) => (server.url ? { url: server.url, token } : { command: server.command });
  if (agent === 'claude' || agent === 'gemini') {
    const file =
      agent === 'claude'
        ? config.args[config.args.indexOf('--mcp-config') + 1]
        : join(
            config.args[config.args.indexOf('--add-dir') + 1],
            '.agents',
            'plugins',
            'cerebro-mcp',
            'mcp_config.json',
          );
    assert.ok(file.startsWith(ext), file);
    const { mcpServers: servers } = JSON.parse(readFileSync(file, 'utf8'));
    return Object.fromEntries(
      Object.entries(servers).map(([name, server]) => [name, shape(server, server.headers?.['x-cerebro-token'])]),
    );
  }
  if (agent === 'codex') {
    return Object.fromEntries(
      config.args.flatMap((arg) => {
        const [, name, fields] = /^mcp_servers\.([^=]+)=\{(.*)\}$/.exec(arg) ?? [];
        if (name === undefined) return [];
        const url = /url="([^"]+)"/.exec(fields)?.[1];
        const variable = /x-cerebro-token="([^"]+)"/.exec(fields)?.[1];
        return [[name, shape({ url, command: /command="([^"]+)"/.exec(fields)?.[1] }, config.env[variable])]];
      }),
    );
  }
  assert.equal(config.env.GROK_HOME, join(ext, 'grok-home'));
  const toml = readFileSync(join(config.env.GROK_HOME, 'config.toml'), 'utf8');
  return Object.fromEntries(
    [...toml.matchAll(/^\[mcp_servers\.([^.\]]+)\]\n([^[]*)(?:\[mcp_servers\.\1\.headers\]\n([^[]*))?/gm)].map(
      ([, name, fields, headers = '']) => [
        name,
        shape(
          { url: /url = "([^"]+)"/.exec(fields)?.[1], command: /command = "([^"]+)"/.exec(fields)?.[1] },
          /x-cerebro-token = "([^"]+)"/.exec(headers)?.[1],
        ),
      ],
    ),
  );
}

function setup(t) {
  const db = new CerebroDatabase(':memory:');
  const manager = new SessionManager(db, createServices(db));
  const launches = [];
  mock.method(manager, 'spawnHolder', (configPath) => {
    const id = db.listSessions().find((item) => holderPaths(SESSIONS_DIR, item.id).config === configPath).id;
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    launches.push({ config, servers: mcpServers(db.getSession(id).agent, id, config) });
    const holder = new EventEmitter();
    holder.unref = () => {};
    holder.kill = () => true;
    setImmediate(() => holder.emit('spawn'));
    return holder;
  });
  mock.method(manager, 'connectOnce', async () => true);
  t.after(async () => {
    await manager.shutdown();
    db.close();
  });
  const project = db.createProject('Projet', repo, 'shared');
  const extension = (name) =>
    db.createExtension({
      name,
      description: '',
      kind: 'mcp',
      transport: { type: 'stdio', command: `run-${name.toLowerCase()}`, args: [], env: {} },
    });
  const create = (agent, extensionIds) =>
    manager.create(project, { agent, mode: 'default', model: null, effort: null, prompt: 'Bonjour' }, { extensionIds });
  return { db, manager, launches, extension, create };
}

for (const agent of AGENTS) {
  test(`${agent} : cerebro injecté à la création et à la reprise, à côté de l’extension du projet`, async (t) => {
    const { db, manager, launches, extension, create } = setup(t);
    const local = extension('local-mcp');
    const session = await create(agent, [local.id]);
    const expected = (token) => ({
      cerebro: { url: `${INTERNAL_URL}/api/mcp/${session.id}`, token },
      'local-mcp': { command: 'run-local-mcp' },
    });
    const check = (token) => {
      const { config, servers } = launches.at(-1);
      assert.deepEqual(servers, expected(token));
      assert.equal(Object.keys(servers)[0], 'cerebro', 'le serveur intégré passe avant les extensions choisies');
      assert.equal(config.env.CEREBRO_TOKEN, token);
      assert.ok(!config.args.join('\n').includes(token), 'jeton absent des arguments');
      assert.deepEqual(db.getSession(session.id).extensionIds, [local.id]);
      assert.deepEqual(
        db.listExtensions().map((ext) => ext.name),
        ['local-mcp'],
      );
    };
    check(db.getHookToken(session.id));

    manager.finishSession(session.id, 0);
    // The rebuilt configuration follows the stored token: another value shows that it is read, not remembered.
    db.setHookToken(session.id, `stored-${agent}`);
    db.updateSession(session.id, { agentSessionId: `conversation-${agent}` });
    await manager.resume(session.id, 'La suite');
    assert.equal(launches.length, 2);
    check(`stored-${agent}`);
    // [SPEC-BR-7] The prompt of a resumed conversation leaves with the command line, last.
    assert.equal(launches[1].config.args.at(-1), 'La suite');
    assert.equal(db.getHookToken(session.id), `stored-${agent}`, 'aucune rotation à la reprise');

    manager.finishSession(session.id, 0);
    assert.equal(existsSync(sessionExtensionsDir(SESSIONS_DIR, session.id)), false);
    assert.deepEqual(readdirSync(repo), ['index.js'], 'dépôt du projet intact');
  });

  test(`${agent} : une extension « Cerebro » déjà en base cède la place à l’intégrée, avec un avertissement`, async (t) => {
    const { launches, extension, create } = setup(t);
    const warn = mock.method(console, 'warn', () => {});
    const ids = [extension('Cerebro').id, extension('local-mcp').id];
    const session = await create(agent, ids);
    assert.equal(session.status, 'running');
    assert.deepEqual(Object.keys(launches[0].servers), ['cerebro', 'local-mcp']);
    assert.ok(launches[0].servers.cerebro.url.endsWith(`/api/mcp/${session.id}`));
    const warnings = warn.mock.calls
      .map((call) => String(call.arguments[0]))
      .filter((text) => text.startsWith('[mcp]'));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /« Cerebro » ignorée/);
  });
}

test('codex : hors du serveur partagé, délai d’outil de cerebro seul, en-têtes des extensions décalés', async (t) => {
  const { db, manager, launches, create } = setup(t);
  const remote = db.createExtension({
    name: 'distant',
    description: '',
    kind: 'mcp',
    transport: { type: 'http', url: 'https://mcp.example/mcp', headers: { Authorization: 'Bearer secret-distant' } },
  });
  const session = await create('codex', [remote.id]);
  manager.finishSession(session.id, 0);
  db.updateSession(session.id, { agentSessionId: 'conversation' });
  await manager.resume(session.id);
  assert.equal(launches.length, 2);
  for (const { config } of launches) {
    const { args, env } = config;
    assert.equal(args.filter((arg) => arg === '--no-daemon').length, 1);
    assert.deepEqual(
      args.filter((arg) => arg.startsWith('mcp_servers.')),
      [
        `mcp_servers.cerebro={url="${INTERNAL_URL}/api/mcp/${session.id}",env_http_headers={x-cerebro-token="CEREBRO_MCP_HDR_0"},tool_timeout_sec=120}`,
        'mcp_servers.distant={url="https://mcp.example/mcp",env_http_headers={Authorization="CEREBRO_MCP_HDR_1"}}',
      ],
    );
    assert.equal(env.CEREBRO_MCP_HDR_0, db.getHookToken(session.id));
    assert.equal(env.CEREBRO_MCP_HDR_1, 'Bearer secret-distant');
    assert.ok(!args.join('\n').includes('secret-distant'));
  }
  const { args } = launches[1].config;
  assert.ok(args.indexOf('--no-daemon') < args.indexOf('resume'), 'option de codex, pas de sa sous-commande');
});

test('builtinCerebroMcpExtension : identifiant encodé, en-tête du jeton, adresse choisie', () => {
  const { name, transport } = builtinCerebroMcpExtension('a/b c', 'secret', 'http://127.0.0.1:4318');
  assert.equal(name, 'cerebro');
  assert.deepEqual(transport, {
    type: 'http',
    url: 'http://127.0.0.1:4318/api/mcp/a%2Fb%20c',
    headers: { 'x-cerebro-token': 'secret' },
  });
});

test('Grok : les tables cerebro déjà présentes dans config.toml sont remplacées, le reste est gardé', async (t) => {
  writeFileSync(
    grokConfig,
    `[ui]
theme = "dark"

[mcp_servers.cerebro]
url = "http://127.0.0.1:1/api/mcp/parent"
enabled = true

[mcp_servers.cerebro.headers]
x-cerebro-token = "parent-token"

[mcp_servers.autre]
command = "run-autre"
`,
  );
  const { db, launches, create } = setup(t);
  const session = await create('grok', []);
  assert.deepEqual(launches[0].servers, {
    autre: { command: 'run-autre' },
    cerebro: { url: `${INTERNAL_URL}/api/mcp/${session.id}`, token: db.getHookToken(session.id) },
  });
  const toml = readFileSync(join(launches[0].config.env.GROK_HOME, 'config.toml'), 'utf8');
  assert.match(toml, /^\[ui\]\ntheme = "dark"\n/);
  assert.doesNotMatch(toml, /parent/);
  assert.match(readFileSync(grokConfig, 'utf8'), /parent-token/, 'le fichier de l’utilisateur n’est pas modifié');
});

test('Grok : le GROK_HOME isolé d’une session parente ne laisse aucune table en double', () => {
  const extensions = (id) => [
    builtinCerebroMcpExtension(id, `token-${id}`),
    { id: 'e1', kind: 'mcp', name: 'local', transport: { type: 'stdio', command: 'x', args: [], env: { A: '1' } } },
  ];
  const parent = prepareSessionExtensions('grok', extensions('parent'), SESSIONS_DIR, 'parent');
  const child = prepareSessionExtensions('grok', extensions('child'), SESSIONS_DIR, 'child', parent.env.GROK_HOME);
  const toml = readFileSync(join(child.env.GROK_HOME, 'config.toml'), 'utf8');
  const headers = toml.match(/^\[.*\]$/gm);
  assert.deepEqual(headers, [
    '[mcp_servers.cerebro]',
    '[mcp_servers.cerebro.headers]',
    '[mcp_servers.local]',
    '[mcp_servers.local.env]',
  ]);
  assert.match(toml, /token-child/);
  assert.doesNotMatch(toml, /token-parent/);
});

test('grok : sans leader partagé, outils de cerebro seuls approuvés, délai d’outil de cerebro seul', async (t) => {
  const { db, manager, launches, create } = setup(t);
  const remote = db.createExtension({
    name: 'distant',
    description: '',
    kind: 'mcp',
    transport: { type: 'http', url: 'https://mcp.example/mcp', headers: {} },
  });
  const session = await create('grok', [remote.id]);
  const configs = [launches[0].config.env.GROK_HOME].map((home) => readFileSync(join(home, 'config.toml'), 'utf8'));
  manager.finishSession(session.id, 0);
  await manager.resume(session.id);
  configs.push(readFileSync(join(launches[1].config.env.GROK_HOME, 'config.toml'), 'utf8'));
  for (const [index, { config }] of launches.entries()) {
    assert.equal(config.args[0], '--no-leader');
    assert.ok(!config.args.includes('--leader-socket'));
    assert.deepEqual(
      config.args.filter((arg) => arg.startsWith('--allow')),
      ['--allow=MCPTool(cerebro__*)'],
    );
    const [cerebro, distant] = configs[index].split('[mcp_servers.distant]');
    assert.match(cerebro, /\ntool_timeout_sec = 120\n/);
    assert.doesNotMatch(distant, /tool_timeout_sec/);
  }
  assert.equal(launches[0].config.args.at(-1), 'Bonjour');
  assert.equal(launches[1].config.args[launches[1].config.args.indexOf('--resume') + 1], session.agentSessionId);
});

test('Grok : les réglages changés dans deux sessions simultanées survivent, sans le serveur ni le jeton', async (t) => {
  const own = `# réglages de l’utilisateur
[ui]
permission_mode = "ask" # à garder

[models]
default = "grok-4.7"

[mcp_servers.cerebro]
command = "le-mien"
`;
  writeFileSync(grokConfig, own, { mode: 0o640 });
  const { manager, launches, create } = setup(t);
  const sessions = [await create('grok', []), await create('grok', [])];
  const [first, second] = launches.map(({ config }) => join(config.env.GROK_HOME, 'config.toml'));
  const change = (path, from, to) => {
    const text = readFileSync(path, 'utf8');
    assert.ok(text.includes(from));
    // Grok drops the comments when it saves a setting.
    writeFileSync(path, text.replace(/ ?#.*$/gm, '').replace(from, to));
  };
  change(first, 'permission_mode = "ask"', 'permission_mode = "ask"\ntheme = "grokday"');
  change(second, '"grok-4.7"', '"grok-4.6"');
  manager.finishSession(sessions[0].id, 0);
  manager.finishSession(sessions[1].id, 0);
  assert.equal(
    readFileSync(grokConfig, 'utf8'),
    own.replace('# à garder\n', '# à garder\ntheme = "grokday"\n').replace('grok-4.7', 'grok-4.6'),
  );
  assert.equal(statSync(grokConfig).mode & 0o777, 0o640);
});

test('Grok : sans changement, le fichier de l’utilisateur n’est ni réécrit ni créé ; un lien reste un lien', () => {
  const launch = (id) => {
    const { env } = prepareSessionExtensions('grok', [builtinCerebroMcpExtension(id, 'secret')], SESSIONS_DIR, id);
    return join(env.GROK_HOME, 'config.toml');
  };
  launch('absent');
  cleanupSessionExtensions(SESSIONS_DIR, 'absent');
  assert.equal(existsSync(grokConfig), false);

  const dotfile = join(root, 'dotfile.toml');
  writeFileSync(dotfile, 'a = 1');
  symlinkSync(dotfile, grokConfig);
  const { ino } = statSync(dotfile);
  launch('identique');
  cleanupSessionExtensions(SESSIONS_DIR, 'identique');
  assert.equal(statSync(dotfile).ino, ino);
  assert.equal(readFileSync(dotfile, 'utf8'), 'a = 1');

  const config = launch('lien');
  writeFileSync(config, readFileSync(config, 'utf8').replace('a = 1', 'a = 2'));
  cleanupSessionExtensions(SESSIONS_DIR, 'lien');
  assert.ok(lstatSync(grokConfig).isSymbolicLink());
  assert.equal(readFileSync(dotfile, 'utf8'), 'a = 2\n');
});

test('Grok : une copie illisible est signalée et n’empêche ni la fin de la session ni le retrait du jeton', () => {
  const { env } = prepareSessionExtensions('grok', [builtinCerebroMcpExtension('x', 'secret')], SESSIONS_DIR, 'casse');
  rmSync(join(env.GROK_HOME, 'config.toml'));
  const error = mock.method(console, 'error', () => {});
  cleanupSessionExtensions(SESSIONS_DIR, 'casse');
  assert.match(String(error.mock.calls[0].arguments[0]), /session casse non conservés : ENOENT/);
  assert.equal(existsSync(sessionExtensionsDir(SESSIONS_DIR, 'casse')), false);
});

test('mergeTomlChanges : seules les valeurs changées sont reportées, sans jamais définir deux fois une table', () => {
  const cases = [
    // [user's file now, at launch, after the session, expected]
    ['[t]\na = 1\n', '[t]\na = 1\n', '[t]\n  a = 1\n', '[t]\na = 1\n'],
    ['[t]\na = 1\nb = 2\n', '[t]\na = 1\nb = 2\n', '[t]\nb = 2\n', '[t]\nb = 2\n'],
    ['[t]\na = 1\n', '[t]\na = 1\n', 'l = [\n  1,\n]\n[t]\na = 1\n', 'l = [\n  1,\n]\n[t]\na = 1\n'],
    ['a = 1', 'a = 1\n', 'a = 1\n[h]\n"x y" = true\n', 'a = 1\n\n[h]\n"x y" = true\n'],
    [
      '[[s]]\nn = 1\n[z]\nk = 1\n',
      '[[s]]\nn = 1\n',
      '[[s]]\nn = 1\n[[s]]\nn = 2\n',
      '[[s]]\nn = 1\n[[s]]\nn = 2\n[z]\nk = 1\n',
    ],
    ['ui = { a = 1 }\n', 'ui = { a = 1 }\n', '[ui]\na = 2\n', '\n[ui]\na = 2\n'],
    ['[ui]\na = 1\n', 'ui = { a = 1 }\n', 'ui = { a = 2 }\n', 'ui = { a = 2 }\n'],
  ];
  for (const [current, before, after, expected] of cases)
    assert.equal(mergeTomlChanges(current, before, after), expected, after);
});

test('withoutMcpServers : toutes les écritures TOML d’un serveur, sans toucher aux voisins ni aux textes', () => {
  const names = new Set(['cerebro']);
  const kept = `note = """
[mcp_servers.cerebro]
"""
list = [
  "[mcp_servers.cerebro]",
]

[mcp_servers.cerebro-bis]
command = "a" # [mcp_servers.cerebro]

[mcp_servers.CEREBRO]
command = "b"

[other.mcp_servers.cerebro]
command = "c"
`;
  assert.equal(withoutMcpServers(kept, names), kept);
  for (const removed of [
    '[mcp_servers.cerebro]\nargs = [\n  "x",\n]\n[mcp_servers.cerebro.env]\nA = "1"\n',
    '  [ mcp_servers . "cerebro" ] # note\r\n  command = "x"\r\n',
    "[mcp_servers.'cerebro']\ncommand = 'x'",
    '[[mcp_servers.cerebro.items]]\nid = 1\n',
  ])
    assert.equal(withoutMcpServers(`${kept}${removed}`, names), kept, removed);
  assert.equal(
    withoutMcpServers('[mcp_servers]\ncerebro = { command = "x" }\ncerebro.url = "y"\nz = { command = "z" }\n', names),
    '[mcp_servers]\nz = { command = "z" }\n',
  );
  assert.equal(withoutMcpServers('mcp_servers.cerebro.url = "y"\na = 1\n', names), 'a = 1\n');
});
