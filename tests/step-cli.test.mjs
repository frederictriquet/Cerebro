import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';

// [SPEC-PL-7] [SPEC-PL-12] `cerebro-backlog --step-done` and `--step-fail` report the sub-task of the session.
async function withServer(answer, run) {
  const requests = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      requests.push({ method: request.method, url: request.url, body, token: request.headers['x-cerebro-token'] });
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answer.body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}`, requests);
  } finally {
    server.close();
  }
}

function runBacklog(args, url) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['bin/cerebro-backlog', ...args], {
      env: { ...process.env, CEREBRO_SESSION_ID: 'source', CEREBRO_TOKEN: 'test', CEREBRO_URL: url },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end('');
  });
}

test('--step-done and --step-fail send the text with the session token and say what happened', () =>
  withServer({ status: 200, body: { ok: true } }, async (url, requests) => {
    const done = await runBacklog(['--step-done', 'Fonction ajoutée, tests verts'], url);
    assert.equal(done.code, 0);
    assert.match(done.stdout, /Sous-tâche terminée/);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].url, '/api/backlog/source/step');
    assert.equal(requests[0].token, 'test');
    assert.deepEqual(JSON.parse(requests[0].body), { action: 'done', text: 'Fonction ajoutée, tests verts' });

    const failed = await runBacklog(['--step-fail', 'Le dépôt est illisible'], url);
    assert.equal(failed.code, 0);
    assert.match(failed.stdout, /Échec de la sous-tâche signalé/);
    assert.deepEqual(JSON.parse(requests[1].body), { action: 'fail', text: 'Le dépôt est illisible' });
  }));

test('[SPEC-PL-3] --step-done says what becomes of the planned requests', () =>
  withServer({ status: 200, body: { ok: true } }, async (url, requests) => {
    const args = ['--step-done', 'Livré', '--answered', '2c238c94', 'Le flou', '--request', 'aaaa1111', 'Choisis.'];
    assert.equal((await runBacklog(args, url)).code, 0);
    assert.deepEqual(JSON.parse(requests[0].body).requests, [
      { id: '2c238c94', answer: 'Le flou' },
      { id: 'aaaa1111', text: 'Choisis.' },
    ]);
    for (const wrong of [args.slice(0, 4), ['--step-fail', 'Non', ...args.slice(2, 5)]])
      assert.equal((await runBacklog(wrong, url)).code, 1);
    assert.equal(requests.length, 1);
  }));

test('--step-done without text is refused before any request', () =>
  withServer({ status: 200, body: { ok: true } }, async (url, requests) => {
    for (const args of [['--step-done'], ['--step-done', '  '], ['--step-fail'], ['--step-done', 'un', 'deux']]) {
      const result = await runBacklog(args, url);
      assert.equal(result.code, 1, args.join(' '));
      assert.match(result.stderr, /--step-(done|fail) "(résumé|raison)"/);
    }
    assert.equal(requests.length, 0);
  }));

test('a refusal of the server reaches the agent as an error with its message', () =>
  withServer(
    {
      status: 409,
      body: {
        error:
          'Cette session ne traite aucune sous-tâche : --step-done et --step-fail ne servent que dans une session lancée par la file des tâches.',
      },
    },
    async (url) => {
      const result = await runBacklog(['--step-done', 'fini'], url);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /ne traite aucune sous-tâche/);
    },
  ));
