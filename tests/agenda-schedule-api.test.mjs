import assert from 'node:assert/strict';
import { test } from 'node:test';

// [SPEC-AG-7] What the Agenda screen writes to the machine: an item (create, change, delete), « Lancer maintenant », and the
// run of an occurrence (move, skip, confirm). Each call says its method, its route and its body; an answer that is not an
// item or a run is refused where it is read, and the machine's refusal reaches the screen as it was written.
globalThis.window = { location: { hash: '' } };
const asked = [];
const answer = { status: 200, body: null };
globalThis.fetch = async (url, init) => {
  asked.push({
    method: init?.method ?? 'GET',
    url: String(url),
    headers: Object.fromEntries(new Headers(init?.headers ?? {})),
    body: init?.body ?? null,
  });
  return new Response(JSON.stringify(answer.body), { status: answer.status });
};
const write = await import('../web/src/agenda/schedule-api.ts');

const item = {
  id: 'i1',
  kind: 'template',
  projectId: 'p1',
  taskId: null,
  epicId: null,
  title: 'Sauvegarde',
  instructions: 'Copier la base',
  maxMinutes: 30,
  enabled: true,
  createdAt: 1000,
  updatedAt: 1000,
  problem: null,
  recurrence: { kind: 'daily', time: '09:00', end: null },
  execution: { type: 'new-session' },
  guards: {},
  label: 'Sauvegarde',
};
const run = {
  id: 'r1',
  itemId: 'i1',
  dueAt: 2000,
  originalDueAt: 1500,
  status: 'pending',
  reason: null,
  sessionId: null,
  taskRunId: null,
  startedAt: null,
  finishedAt: null,
  summary: null,
};
const reply = (body, status = 200) => {
  asked.length = 0;
  Object.assign(answer, { body, status });
};
const JSON_HEADERS = { 'content-type': 'application/json' };

test('an item is created with a POST of the form, and changed with a PATCH of what changed', async () => {
  reply(item);
  const input = { kind: 'template', title: 'Sauvegarde', recurrence: item.recurrence };
  assert.deepEqual(await write.createItem(input), item);
  assert.deepEqual(asked, [
    { method: 'POST', url: '/api/scheduled-items', headers: JSON_HEADERS, body: JSON.stringify(input) },
  ]);

  reply({ ...item, title: 'Sauvegarde du soir', label: 'Sauvegarde du soir' });
  const patch = { title: 'Sauvegarde du soir', enabled: false };
  assert.equal((await write.updateItem('i1', patch)).title, 'Sauvegarde du soir');
  assert.deepEqual(asked, [
    { method: 'PATCH', url: '/api/scheduled-items/i1', headers: JSON_HEADERS, body: JSON.stringify(patch) },
  ]);
});

test('an item is deleted by its route, and what the machine says of its past runs comes with the item', async () => {
  reply({});
  await write.deleteItem('i1');
  assert.deepEqual(asked, [{ method: 'DELETE', url: '/api/scheduled-items/i1', headers: {}, body: null }]);
  reply({ ...item, history: { succeeded: 3, total: 4 } });
  assert.deepEqual((await write.createItem({})).history, { succeeded: 3, total: 4 });
  reply({ ...item, history: { succeeded: 5, total: 4 } });
  await assert.rejects(write.createItem({}), /Réponse du serveur invalide/);
});

test('an identifier that holds a slash or a space is written in the route, not read as one', async () => {
  reply({});
  await write.deleteItem('a/b c');
  assert.equal(asked[0].url, '/api/scheduled-items/a%2Fb%20c');
  reply(run);
  await write.skipRun('i1@1766304000000');
  assert.equal(asked[0].url, '/api/scheduled-runs/i1%401766304000000');
});

test('« Lancer maintenant » is a POST on the item, with no body, and gives back the run it wrote', async () => {
  reply(run);
  assert.deepEqual(await write.runItemNow('i1'), run);
  assert.deepEqual(asked, [{ method: 'POST', url: '/api/scheduled-items/i1/run-now', headers: {}, body: null }]);
});

test('an occurrence is moved to an hour, skipped, or confirmed: one field, or none', async () => {
  reply({ ...run, dueAt: 9000 });
  assert.equal((await write.moveRun('r1', 9000)).dueAt, 9000);
  assert.deepEqual(asked, [
    { method: 'PATCH', url: '/api/scheduled-runs/r1', headers: JSON_HEADERS, body: JSON.stringify({ dueAt: 9000 }) },
  ]);
  reply({ ...run, status: 'skipped' });
  assert.equal((await write.skipRun('r1')).status, 'skipped');
  assert.deepEqual(asked, [
    {
      method: 'PATCH',
      url: '/api/scheduled-runs/r1',
      headers: JSON_HEADERS,
      body: JSON.stringify({ status: 'skipped' }),
    },
  ]);
  reply({ ...run, status: 'launching' });
  assert.equal((await write.confirmRun('r1')).status, 'launching');
  assert.deepEqual(asked, [{ method: 'POST', url: '/api/scheduled-runs/r1/confirm', headers: {}, body: null }]);
});

test('the refusal of the machine reaches the screen with its words, and an answer that is not an item or a run is refused', async () => {
  reply({ error: 'Cette tâche est déjà planifiée' }, 400);
  await assert.rejects(write.createItem({}), { status: 400, message: 'Cette tâche est déjà planifiée' });
  await assert.rejects(write.updateItem('i1', {}), { status: 400 });
  await assert.rejects(write.deleteItem('i1'), { status: 400 });
  await assert.rejects(write.runItemNow('i1'), { status: 400 });
  await assert.rejects(write.moveRun('r1', 5), { status: 400 });
  await assert.rejects(write.skipRun('r1'), { status: 400 });
  await assert.rejects(write.confirmRun('r1'), { status: 400 });
  reply({ id: 'r1' });
  await assert.rejects(write.runItemNow('i1'), /Réponse du serveur invalide \(\/api\/scheduled-items\/i1\/run-now\)/);
  await assert.rejects(write.createItem({}), /Réponse du serveur invalide \(\/api\/scheduled-items\)/);
});
