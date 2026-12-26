import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runHeadless } from '../server/headless.ts';
import { builtinCerebroMcpExtension, prepareSessionExtensions } from '../server/mcp.ts';
import { AGENT_COMMAND } from '../shared/types.ts';

// [SPEC-MCP-1]
test('a headless Grok call started inside a Grok session leaves that session its MCP server and token', async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cerebro-headless-grok-')));
  const previous = { PATH: process.env.PATH, GROK_HOME: process.env.GROK_HOME };
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const bin = join(directory, 'bin');
  const home = join(directory, 'grok');
  await mkdir(bin);
  await mkdir(home);
  await writeFile(
    join(bin, 'grok'),
    `#!/usr/bin/env node
console.log(JSON.stringify({ home: process.env.GROK_HOME }));
`,
    { mode: 0o755 },
  );
  const parent = prepareSessionExtensions(
    'grok',
    [builtinCerebroMcpExtension('parent', 'parent-token')],
    join(directory, 'sessions'),
    'parent',
    home,
  );
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const homeGiven = async (value) => {
    process.env.GROK_HOME = value;
    const { home: given } = await runHeadless({
      agent: 'grok',
      model: null,
      effort: null,
      prompt: 'Answer ok.',
      access: 'none',
      schema: { type: 'object', required: ['home'], properties: { home: { type: 'string' } } },
      timeoutMs: 10_000,
      signal: new AbortController().signal,
    });
    return given;
  };
  assert.match(await readFile(join(parent.env.GROK_HOME, 'config.toml'), 'utf8'), /parent-token/);
  assert.equal(await homeGiven(parent.env.GROK_HOME), home);
  assert.equal(await homeGiven(home), home);
});

test('headless spawns strip server secrets and retain CLI authentication in both access modes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'cerebro-headless-env-'));
  const bin = join(directory, 'bin');
  const project = join(directory, 'project');
  const capture = join(directory, 'capture.json');
  const credentials = {
    claude: { ANTHROPIC_API_KEY: 'anthropic-key-sentinel', ANTHROPIC_AUTH_TOKEN: 'anthropic-token-sentinel' },
    codex: { OPENAI_API_KEY: 'openai-key-sentinel' },
    grok: { XAI_API_KEY: 'xai-key-sentinel' },
    gemini: { GEMINI_API_KEY: 'gemini-key-sentinel' },
  };
  const injected = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: directory,
    CODEX_HOME: join(directory, 'codex'),
    CEREBRO_SESSION_ID: 'session-sentinel',
    CEREBRO_TOKEN: 'session-token-sentinel',
    CEREBRO_URL: 'http://cerebro.invalid',
    // [SPEC-MCP-1] What a server started inside a Codex session inherits from the MCP injected there.
    CEREBRO_MCP_HDR_0: 'session-token-sentinel',
    CEREBRO_BIND_TOKEN: 'bind-token-sentinel',
    CEREBRO_SLACK_TOKEN: 'slack-token-sentinel',
    CEREBRO_SLACK_APP_TOKEN: 'slack-app-token-sentinel',
    CEREBRO_SLACK_SIGNING_SECRET: 'slack-signing-secret-sentinel',
    CEREBRO_SLACK_USER: 'slack-user-sentinel',
    CEREBRO_DATA_DIR: 'server-data-sentinel',
    CEREBRO_FUTURE_SECRET: 'future-secret-sentinel',
    CLAUDECODE: 'nested-session-sentinel',
    ...Object.assign({}, ...Object.values(credentials)),
  };
  const previous = Object.fromEntries(Object.keys(injected).map((key) => [key, process.env[key]]));
  try {
    await mkdir(bin);
    await mkdir(project);
    const script = `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
const agent = basename(process.argv[1]) === 'agy' ? 'gemini' : basename(process.argv[1]);
const args = process.argv.slice(2);
readFileSync(0, 'utf8');
const keys = ${JSON.stringify(Object.fromEntries(Object.entries(credentials).map(([agent, values]) => [agent, Object.keys(values)])))}[agent];
writeFileSync(${JSON.stringify(capture)}, JSON.stringify({
  args, leaked: Object.keys(process.env).filter(key => key.startsWith('CEREBRO_') || key === 'CLAUDECODE'),
  credentials: Object.fromEntries(keys.map(key => [key, process.env[key]])),
  PATH: process.env.PATH, HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME,
}));
const result = { answer: 'ok' };
if (args[0] === 'exec') writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result));
else if (agent === 'gemini')
  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', structured_output: result } }));
else console.log(JSON.stringify(result));
`;
    for (const agent of Object.keys(credentials))
      await writeFile(join(bin, AGENT_COMMAND[agent]), script, { mode: 0o755 });
    Object.assign(process.env, injected);
    for (const [agent, authentication] of Object.entries(credentials)) {
      for (const access of ['none', 'read-only']) {
        await t.test(`${agent} / ${access}`, async () => {
          const result = await runHeadless({
            agent,
            model: null,
            effort: null,
            prompt: 'Answer ok.',
            cwd: project,
            access,
            schema: {
              type: 'object',
              required: ['answer'],
              properties: { answer: { type: 'string' } },
              additionalProperties: false,
            },
            timeoutMs: 10_000,
            signal: new AbortController().signal,
          });
          assert.deepEqual(result, { answer: 'ok' });
          const received = JSON.parse(await readFile(capture, 'utf8'));
          assert.deepEqual(received.leaked, [], 'Server variables must never reach the spawned CLI.');
          assert.deepEqual(received.credentials, authentication);
          // [SPEC-MCP-1] Interactive sessions only: a headless call gets neither Cerebro's MCP server nor its token.
          const given = received.args.join('\n');
          assert.doesNotMatch(given, /\/api\/mcp\/|mcp_servers|--add-dir|session-token-sentinel/);
          if (agent === 'claude') {
            assert.ok(received.args.includes('--strict-mcp-config'));
            assert.equal(received.args[received.args.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
          }
          for (const key of ['PATH', 'HOME', 'CODEX_HOME']) assert.equal(received[key], injected[key]);
          if (agent === 'codex' && access === 'read-only') assert.ok(!received.args.includes('shell_tool'));
          if (agent === 'codex')
            for (const flag of ['--ignore-user-config', '--ignore-rules'])
              assert.ok(received.args.includes(flag), 'Codex must load neither user nor project MCP servers.');
          for (const [key, value] of Object.entries(injected))
            assert.equal(process.env[key], value, 'The server environment must stay intact.');
        });
      }
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
