import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

// [SPEC-TP-5] The relay of the hooks (`bin/cerebro-hook.mjs`) runs for every event of every session of an instance: it
// writes on its output only what Claude reads from `UserPromptSubmit` — the two fields of the answer, rebuilt — and
// never anything else, whatever the server answers or does not. The relay is a real process; the server is a stub.
const TEXT = '[Topic « Agenda » · synthèse]\nLe point.';
const accepted = { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: TEXT } };

let server;
let url;
let seen = [];
/** What the stub does with the next request. */
let behaviour = () => {};

before(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, token: request.headers['x-cerebro-token'], body });
      behaviour(response);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));

function relay(args, { stdin = '{"prompt":"Continue"}', env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CEREBRO_')));
    const child = spawn(process.execPath, ['bin/cerebro-hook.mjs', ...args], {
      env: { ...clean, CEREBRO_SESSION_ID: 's 1', CEREBRO_TOKEN: 'secret', CEREBRO_URL: url, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const started = Date.now();
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
    child.stdin.end(stdin);
  });
}

const answer = (status, body, headers = { 'content-type': 'application/json' }) => {
  behaviour = (response) => {
    response.writeHead(status, headers);
    response.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  };
};
const silent = (result) => {
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  assert.equal(result.code, 0);
};

test('the server has nothing to add: the relay writes nothing and still sends the event as before', async () => {
  seen = [];
  answer(204);
  const result = await relay(['claude', 'UserPromptSubmit']);
  silent(result);
  assert.equal(seen.length, 1);
  assert.deepEqual(
    [seen[0].method, seen[0].url, seen[0].token, JSON.parse(seen[0].body)],
    [
      'POST',
      '/api/hook/s%201',
      'secret',
      { agent: 'claude', event: 'UserPromptSubmit', payload: { prompt: 'Continue' } },
    ],
  );
});

test('the server adds the news: the relay writes the answer Claude reads, on one line', async () => {
  answer(200, accepted);
  const result = await relay(['claude', 'UserPromptSubmit']);
  assert.equal(result.code, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, `${JSON.stringify(accepted)}\n`);
  assert.deepEqual(JSON.parse(result.stdout), accepted);
});

test('only the two fields are passed on, whatever else the answer holds', async () => {
  answer(200, {
    decision: 'block',
    reason: 'nope',
    continue: false,
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: TEXT,
      permissionDecision: 'deny',
      updatedInput: { prompt: 'autre chose' },
    },
  });
  const result = await relay(['claude', 'UserPromptSubmit']);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, `${JSON.stringify(accepted)}\n`);
});

test('an answer that is not what the relay expects adds nothing', async () => {
  for (const body of [
    '',
    'pas du JSON',
    '<html>proxy</html>',
    'null',
    '[]',
    '42',
    {},
    { hookSpecificOutput: null },
    { hookSpecificOutput: 'texte' },
    { hookSpecificOutput: { hookEventName: 'UserPromptSubmit' } },
    { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 3 } },
    { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: TEXT } },
    { hookSpecificOutput: { additionalContext: TEXT } },
    { additionalContext: TEXT },
  ]) {
    answer(200, body);
    silent(await relay(['claude', 'UserPromptSubmit']));
  }
});

test('an answer in error, a redirect or a refusal adds nothing', async () => {
  for (const status of [201, 400, 403, 404, 500, 503]) {
    answer(status, accepted);
    silent(await relay(['claude', 'UserPromptSubmit']));
  }
  answer(302, undefined, { location: `${url}/ailleurs` });
  silent(await relay(['claude', 'UserPromptSubmit']));
});

test('only Claude at the start of a turn reads an answer: not another event, not another agent', async () => {
  answer(200, accepted);
  for (const event of ['Stop', 'PostToolUse', 'Notification', 'SessionStart', 'PreToolUse', 'userpromptsubmit']) {
    silent(await relay(['claude', event]));
  }
  silent(await relay(['grok', 'UserPromptSubmit']));
  silent(await relay(['gemini', 'UserPromptSubmit']));
  // Codex gives its payload as the last argument and has no such event.
  silent(await relay(['codex', 'UserPromptSubmit', '{"prompt":"x"}'], { stdin: '' }));
  silent(await relay(['codex', 'notify', '{"type":"agent-turn-complete"}'], { stdin: '' }));
});

// [SPEC-MCP-1] The first turn of an agy process, cut before the model.
test('agy ends its turn when the server asks for it at PreInvocation, and only then', async () => {
  answer(200, { terminationBehavior: 'terminate', injectSteps: [{ userMessage: 'autre chose' }] });
  const result = await relay(['gemini', 'PreInvocation']);
  assert.equal(result.code, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, '{"terminationBehavior":"terminate"}\n');
  for (const args of [
    ['gemini', 'Stop'],
    ['gemini', 'PostToolUse'],
    ['claude', 'UserPromptSubmit'],
    ['grok', 'PreInvocation'],
  ])
    silent(await relay(args));
  for (const body of ['', 'null', '[]', {}, { terminationBehavior: 'force_continue' }]) {
    answer(200, body);
    silent(await relay(['gemini', 'PreInvocation']));
  }
  answer(204);
  silent(await relay(['gemini', 'PreInvocation']));
});

test('a server that is late adds nothing and the relay does not wait for it more than a moment', async () => {
  // Headers late, then body late: both stay inside the delay of the relay.
  behaviour = (response) => {
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(accepted));
    }, 3_500);
  };
  const late = relay(['claude', 'UserPromptSubmit']);
  const slow = (async () => {
    // Another stub answer for the second case, on a second server.
    const second = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.write(JSON.stringify(accepted).slice(0, 20));
        setTimeout(() => response.end(JSON.stringify(accepted).slice(20)), 3_500);
      });
    });
    await new Promise((resolve) => second.listen(0, '127.0.0.1', resolve));
    try {
      return await relay(['claude', 'UserPromptSubmit'], {
        env: { CEREBRO_URL: `http://127.0.0.1:${second.address().port}` },
      });
    } finally {
      second.closeAllConnections();
      await new Promise((resolve) => second.close(resolve));
    }
  })();
  const [headersLate, bodyLate] = await Promise.all([late, slow]);
  for (const result of [headersLate, bodyLate]) {
    silent(result);
    assert.ok(result.ms >= 1_800 && result.ms < 3_400, `${result.ms} ms`);
  }
  behaviour = () => {};
});

test('a server that cannot be reached adds nothing and does not fail the hook', async () => {
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  silent(await relay(['claude', 'UserPromptSubmit'], { env: { CEREBRO_URL: `http://127.0.0.1:${port}` } }));
  silent(await relay(['claude', 'UserPromptSubmit'], { env: { CEREBRO_URL: 'pas une adresse' } }));
});

test('a payload the relay cannot read is sent as an empty one, and outside a Cerebro session nothing happens', async () => {
  seen = [];
  answer(204);
  silent(await relay(['claude', 'UserPromptSubmit'], { stdin: 'pas du JSON' }));
  silent(await relay(['claude', 'UserPromptSubmit'], { stdin: '[1,2]' }));
  assert.deepEqual(
    seen.map((entry) => JSON.parse(entry.body).payload),
    [{}, {}],
  );
  seen = [];
  silent(await relay(['claude', 'UserPromptSubmit'], { env: { CEREBRO_SESSION_ID: '' } }));
  silent(await relay(['claude', 'UserPromptSubmit'], { env: { CEREBRO_URL: '' } }));
  assert.deepEqual(seen, []);
});
