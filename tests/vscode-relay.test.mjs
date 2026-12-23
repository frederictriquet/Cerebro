import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import Fastify from 'fastify';

// [SPEC-VS-1] The relay of VS Code always asks the server for English and drops the cookie of the display language:
// the translations a browser loads for another language come from the CDN of Microsoft, which publishes them for the
// latest version only, and with an older server the labels shift. The token of Cerebro still stays on our side.

const root = mkdtempSync(join(tmpdir(), 'cerebro-vscode-relay-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
const { registerVscodeRelay } = await import('../server/vscode.ts');

// A VS Code server that reports the headers it received.
const upstream = createServer((request, response) => {
  response.setHeader('content-type', 'application/json');
  response.end(
    JSON.stringify({ language: request.headers['accept-language'] ?? null, cookie: request.headers.cookie ?? null }),
  );
});
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const port = upstream.address().port;

const app = Fastify();
registerVscodeRelay(app, { ensure: async () => ({ port, token: 'x' }) });
await app.listen({ port: 0, host: '127.0.0.1' });
const base = `http://127.0.0.1:${app.server.address().port}`;

after(async () => {
  await app.close();
  upstream.close();
  rmSync(root, { recursive: true, force: true });
});

const seenBy = async (headers) => (await fetch(`${base}/vscode/?folder=%2Fwork`, { headers })).json();

test('the browser asks for French: the server is asked for English', async () => {
  const seen = await seenBy({ 'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8' });
  assert.equal(seen.language, 'en');
});

test('a browser that sends no language gets English too', async () => {
  assert.equal((await seenBy({})).language, 'en');
});

test('the cookie of the display language is dropped, the others and the token are handled as before', async () => {
  const seen = await seenBy({ cookie: 'cerebro_token=secret; vscode.nls.locale=fr; vscode-tkn=abc' });
  assert.equal(seen.cookie, 'vscode-tkn=abc');
});

test('without any other cookie, none is sent', async () => {
  assert.equal((await seenBy({ cookie: 'vscode.nls.locale=fr' })).cookie, null);
});
