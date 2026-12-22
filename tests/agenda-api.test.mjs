import assert from 'node:assert/strict';
import { test } from 'node:test';

// [SPEC-AG-9] `getAgenda` reads `GET /api/agenda` of the machine the interface looks at. A machine of an earlier version
// has no such route: it answers « none » (null), so that the screen falls back on its calendar. Any other failure is an
// error that the screen writes.
globalThis.window = { location: { hash: '' } };
const asked = [];
const answer = { status: 200, body: null, failure: null };
globalThis.fetch = async (url, init) => {
  asked.push([init?.method ?? 'GET', String(url)]);
  if (answer.failure !== null) throw answer.failure;
  return new Response(JSON.stringify(answer.body), { status: answer.status });
};
const api = await import('../web/src/api.ts');

const view = {
  from: 100,
  to: 200,
  calendar: { enabled: false, error: null, fetchedAt: null, windowFrom: null, windowTo: null },
  meetings: [],
  items: [],
  occurrences: [],
  spans: [],
  truncated: [],
  todos: [],
};
const reset = (patch) => {
  asked.length = 0;
  Object.assign(answer, { status: 200, body: view, failure: null }, patch);
};

test('the agenda of a period is read from the route of the machine, by its two bounds', async () => {
  reset();
  assert.deepEqual(await api.getAgenda(100, 200), view);
  assert.deepEqual(asked, [['GET', '/api/agenda?from=100&to=200']]);
});

test('a machine without the route gives none, so that the screen shows its calendar', async () => {
  reset({ status: 404, body: { error: 'Not found' } });
  assert.equal(await api.getAgenda(100, 200), null);
});

test('every other failure is an error: a server that fails, a machine that does not answer, an answer out of the contract', async () => {
  reset({ status: 500, body: { error: 'Base de données verrouillée' } });
  await assert.rejects(api.getAgenda(100, 200), (cause) => {
    assert.equal(cause.status, 500);
    assert.equal(cause.message, 'Base de données verrouillée');
    return true;
  });
  reset({ status: 502, body: { error: 'Machine injoignable' } });
  await assert.rejects(api.getAgenda(100, 200), { status: 502 });
  reset({ failure: new TypeError('fetch failed') });
  await assert.rejects(api.getAgenda(100, 200), { name: 'TypeError', message: 'fetch failed' });
  reset({ body: { from: 100 } });
  await assert.rejects(api.getAgenda(100, 200), /Réponse du serveur invalide \(\/api\/agenda\?from=100&to=200\)/);
});
