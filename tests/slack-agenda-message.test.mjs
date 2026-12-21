import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-AG-4] `SlackNotifier.agendaMessage`: the direct message of the owner carries the reminders and the notices of
// the agenda. Slack is a fake that writes down what it is asked.
const root = mkdtempSync(join(tmpdir(), 'cerebro-slack-agenda-'));
process.env.CEREBRO_DATA_DIR = root;
process.env.HOME = root;
process.env.CEREBRO_SLACK_TOKEN = 'test';
process.env.CEREBRO_SLACK_USER = 'U-OWNER';
process.env.CEREBRO_SLACK_API_URL = 'http://slack.test/api';
const { CerebroDatabase } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { SlackNotifier } = await import('../server/slack.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

const db = new CerebroDatabase(':memory:');
const manager = new SessionManager(db, createServices(db));
const peers = { ready: Promise.resolve(), owns: () => true, setSlackPoster: () => {} };
const notifier = new SlackNotifier(manager, db, peers);
mock.method(notifier, 'poll', async () => {});
mock.method(notifier, 'logError', () => {});

const calls = [];
const behaviour = { refuse: null, gate: null };
const json = (payload, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
mock.method(globalThis, 'fetch', async (url, init) => {
  const method = String(url).replace('http://slack.test/api/', '');
  const body = Object.fromEntries(new URLSearchParams(init.body));
  calls.push({ method, body });
  if (method === 'conversations.open') return json({ ok: true, channel: { id: 'DM-OWNER' } });
  if (behaviour.gate !== null && body.text === 'premier') await behaviour.gate;
  if (behaviour.refuse !== null) return json({ ok: false, error: behaviour.refuse });
  return json({ ok: true, ts: `${calls.length}.0`, channel: 'DM-OWNER' });
});

const posted = () => calls.filter((call) => call.method === 'chat.postMessage').map((call) => call.body);

test('a message of the agenda is posted in the direct message of the owner, without a preview of its links', async () => {
  await notifier.agendaMessage('Rendez-vous dans 5 min · 14:30–15:00 · Revue hebdomadaire');
  assert.deepEqual(
    calls.map((call) => call.method),
    ['conversations.open', 'chat.postMessage'],
  );
  assert.equal(calls[0].body.users, 'U-OWNER');
  assert.deepEqual(posted(), [
    {
      channel: 'DM-OWNER',
      text: 'Rendez-vous dans 5 min · 14:30–15:00 · Revue hebdomadaire',
      unfurl_links: 'false',
    },
  ]);
  await notifier.agendaMessage('deuxième');
  assert.equal(calls.filter((call) => call.method === 'conversations.open').length, 1, 'the channel is opened once');
});

test('messages of the agenda are posted in the order they were sent, each after the previous one', async () => {
  calls.length = 0;
  let release;
  behaviour.gate = new Promise((resolve) => {
    release = resolve;
  });
  const first = notifier.agendaMessage('premier');
  const second = notifier.agendaMessage('second');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(
    posted().map((body) => body.text),
    ['premier'],
    'the second waits for the first to settle',
  );
  release();
  await Promise.all([first, second]);
  behaviour.gate = null;
  assert.deepEqual(
    posted().map((body) => body.text),
    ['premier', 'second'],
  );
});

test('a message Slack refuses rejects with its reason, and the next one is tried', async () => {
  behaviour.refuse = 'channel_not_found';
  await assert.rejects(notifier.agendaMessage('refusé'), { message: 'channel_not_found' });
  behaviour.refuse = null;
  calls.length = 0;
  await notifier.agendaMessage('accepté');
  assert.deepEqual(
    posted().map((body) => body.text),
    ['accepté'],
  );
});

test('a notifier that is stopping posts nothing more', async () => {
  const stopping = new SlackNotifier(manager, db, peers);
  mock.method(stopping, 'poll', async () => {});
  stopping.stop();
  calls.length = 0;
  await assert.rejects(stopping.agendaMessage('trop tard'), { message: 'Le serveur s’arrête' });
  assert.deepEqual(calls, []);
});

test('the server sends its reminders through the direct message of the owner', async (t) => {
  calls.length = 0;
  const now = new Date(2027, 2, 10, 10, 10).getTime();
  const events = [{ title: 'Revue hebdomadaire', start: now + 3 * 60_000, end: now + 33 * 60_000 }];
  const calendar = { start() {}, stop() {}, status: () => ({ enabled: true, events, fetchedAt: null, error: null }) };
  const app = await buildServer({ calendar, now: () => now, reminders: { intervalMs: 20 } });
  t.after(() => app.close());
  const deadline = Date.now() + 5000;
  while (posted().length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(posted(), [
    {
      channel: 'DM-OWNER',
      text: 'Rendez-vous dans 3 min · 10:13–10:43 · Revue hebdomadaire',
      unfurl_links: 'false',
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(posted().length, 1, 'once');
});
