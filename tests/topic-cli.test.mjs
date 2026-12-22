import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

// [SPEC-TP-5] `cerebro-topic list` and `show <slug>`: what an agent reads of the topics, through the token of its session.
let server;
let url;
let seen = [];
let reply = () => ({ status: 200, body: {} });

before(async () => {
  server = createServer((request, response) => {
    seen.push({ url: request.url, token: request.headers['x-cerebro-token'], method: request.method });
    const { status, body } = reply(request.url);
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));

const run = (args, { session = true } = {}) =>
  new Promise((resolve) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CEREBRO_')));
    execFile(
      process.execPath,
      ['bin/cerebro-topic', ...args],
      {
        env: { ...clean, ...(session ? { CEREBRO_SESSION_ID: 's1', CEREBRO_TOKEN: 'secret', CEREBRO_URL: url } : {}) },
      },
      (error, stdout, stderr) => resolve({ code: error === null ? 0 : error.code, stdout, stderr }),
    );
  });

const entry = (over = {}) => ({
  slug: 'agenda',
  title: 'Agenda',
  version: 2,
  updatedAt: 1,
  subscribed: true,
  received: 2,
  ...over,
});

test('the help is given outside a session too, with or without a word asking for it', async () => {
  for (const args of [[], ['--help'], ['-h'], ['help']]) {
    const result = await run(args, { session: false });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /^Usage : cerebro-topic <commande>/);
    assert.match(result.stdout, /list \[--json\]/);
    assert.match(result.stdout, /show <slug>/);
    assert.equal(result.stderr, '');
  }
});

test('outside a Cerebro session a command says so', async () => {
  const result = await run(['list'], { session: false });
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^cerebro-topic : uniquement dans une session Cerebro/);
});

test('list: one line per topic with its synthesis and whether the session follows it', async () => {
  seen = [];
  reply = () => ({
    status: 200,
    body: {
      topics: [entry(), entry({ slug: 'libre', title: 'Libre', version: 0, subscribed: false, received: null })],
    },
  });
  const result = await run(['list']);
  assert.equal(result.code, 0);
  assert.equal(
    result.stdout,
    'agenda  « Agenda » · synthèse v2 · abonnée\nlibre  « Libre » · pas encore de synthèse · non abonnée\n',
  );
  assert.deepEqual(seen, [{ url: '/api/topic-session/s1', token: 'secret', method: 'GET' }]);
  const json = await run(['list', '--json']);
  assert.equal(JSON.parse(json.stdout).length, 2);
  reply = () => ({ status: 200, body: { topics: [] } });
  assert.equal((await run(['list'])).stdout, 'Aucun topic actif sur cette machine.\n');
});

test('show: the header, then the whole synthesis; the slug is encoded', async () => {
  seen = [];
  reply = () => ({ status: 200, body: { topic: entry(), text: 'Le point.\nDécisions :\n- D1 (2026-12-20) : Oui' } });
  const result = await run(['show', 'a b/é']);
  assert.equal(result.code, 0);
  assert.equal(
    result.stdout,
    'agenda  « Agenda » · synthèse v2 · abonnée\n\nLe point.\nDécisions :\n- D1 (2026-12-20) : Oui\n',
  );
  assert.equal(seen[0].url, `/api/topic-session/s1?slug=${encodeURIComponent('a b/é')}`);
  const json = await run(['show', 'agenda', '--json']);
  assert.deepEqual(JSON.parse(json.stdout), {
    topic: entry(),
    text: 'Le point.\nDécisions :\n- D1 (2026-12-20) : Oui',
  });
});

test('show: a topic without synthesis says so', async () => {
  reply = () => ({
    status: 200,
    body: { topic: entry({ version: 0, subscribed: false, received: null }), text: null },
  });
  const result = await run(['show', 'agenda']);
  assert.equal(result.code, 0);
  assert.equal(
    result.stdout,
    "agenda  « Agenda » · pas encore de synthèse · non abonnée\nCe topic n'a pas encore de synthèse.\n",
  );
});

test('a refusal of the server is shown as it is, and a misuse of the command is refused', async () => {
  reply = () => ({ status: 404, body: { error: 'Topic introuvable' } });
  const missing = await run(['show', 'absent']);
  assert.deepEqual([missing.code, missing.stdout, missing.stderr], [1, '', 'cerebro-topic : Topic introuvable\n']);
  seen = [];
  for (const [args, message] of [
    [['show'], 'show <slug> [--json]'],
    [['show', 'a', 'b'], 'show <slug> [--json]'],
    [['list', 'extra'], 'list [--json]'],
    [['list', '--verbose'], 'option inconnue : --verbose'],
    [['show', 'a', '--slug'], 'option inconnue : --slug'],
    [['nope'], 'commande inconnue : nope (voir --help)'],
  ]) {
    const result = await run(args);
    assert.deepEqual(
      [result.code, result.stdout, result.stderr],
      [1, '', `cerebro-topic : ${message}\n`],
      String(args),
    );
  }
  assert.deepEqual(seen, [], 'nothing was asked of the server');
});
