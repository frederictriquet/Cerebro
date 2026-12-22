import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, beforeEach, mock, test } from 'node:test';

// [SPEC-SL-3] [SPEC-TP-3] The topics a batch proposes go out by direct message, one per project, once, with the link to
// the screen where the owner decides.
const root = mkdtempSync(join(tmpdir(), 'cerebro-topic-slack-'));
process.env.CEREBRO_DATA_DIR = root;
process.env.HOME = root;
process.env.CEREBRO_SLACK_TOKEN = 'test';
process.env.CEREBRO_SLACK_USER = 'test';
process.env.CEREBRO_SLACK_API_URL = 'http://slack.test/api';
process.env.CEREBRO_PUBLIC_URL = 'http://cerebro.test';
const { CerebroDatabase } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { SlackNotifier } = await import('../server/slack.ts');
const { TopicStore } = await import('../server/topic-store.ts');
const { notifyTopicProposals } = await import('../server/topic-notifications.ts');
const { proposalMessage, splitMessage, topicQuestionMessage, topicSummaryMessage } =
  await import('../server/slack-format.ts');

const db = new CerebroDatabase(':memory:');
const manager = new SessionManager(db, createServices(db));
const peers = { ready: Promise.resolve(), owns: () => true, setSlackPoster: () => {} };
const notifier = new SlackNotifier(manager, db, peers);
mock.method(notifier, 'poll', async () => {});
mock.method(notifier, 'logError', () => {});
notifier.alerts.transientRetryDelays = [5];

const calls = [];
const failures = new Map();
const json = (payload, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
mock.method(globalThis, 'fetch', async (url, init) => {
  const method = String(url).replace('http://slack.test/api/', '');
  const body = Object.fromEntries(new URLSearchParams(init.body));
  const failure = failures.get(method)?.shift();
  calls.push({ method, body, ok: failure === undefined });
  if (failure !== undefined) return failure();
  return json(
    method === 'conversations.open'
      ? { ok: true, channel: { id: 'DM' } }
      : { ok: true, ts: `${calls.length}.0`, channel: 'DM' },
  );
});
const posts = () => calls.filter((call) => call.method === 'chat.postMessage');

const store = new TopicStore(db);
const alpha = db.createProject('Alpha', root);
const beta = db.createProject('Beta & Co', root);
const notice = (title, projectId, over = {}) => {
  const row = store.createProposal({ projectId, title, description: '', itemIds: ['a', 'b', 'c'], score: 0.8 });
  return { id: row.id, projectId, title, items: 3, sources: 2, ...over };
};
const notifiedAt = (id) => store.getProposal(id).notifiedAt;
async function until(ready, message) {
  for (let i = 0; i < 300; i++) {
    if (ready()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(message);
}
beforeEach(() => {
  calls.length = 0;
  failures.clear();
  db.updateProject(alpha.id, { slackSettings: null });
  db.updateProject(beta.id, { slackSettings: null });
  notifier.updateSettings({ waiting: true });
});
after(() => {
  notifier.stop();
  mock.restoreAll();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('the message names the project, lists the proposals with what they gather, cuts a long list and links to the screen', () => {
  const proposals = Array.from({ length: 8 }, (_, index) => ({
    title: index === 2 ? `<b>${'x'.repeat(200)}</b>` : `Sujet ${index}`,
    items: index === 0 ? 1 : 4,
    sources: index === 0 ? 1 : 3,
  }));
  const lines = proposalMessage('Alpha & Co', 'p 1', proposals).split('\n');
  assert.equal(lines[0], ':bulb: *Alpha &amp; Co* · 8 topics proposés');
  assert.equal(lines[1], '• « Sujet 0 » : 1 élément, 1 source');
  assert.equal(lines[2], '• « Sujet 1 » : 4 éléments, 3 sources');
  assert.match(lines[3], /^• « &lt;b&gt;x+… » : 4 éléments, 3 sources$/, 'escaped, and cut with an ellipsis');
  assert.equal(lines.length, 1 + 6 + 1 + 1);
  assert.equal(lines[7], '… et 2 autres');
  assert.equal(lines[8], '<http://cerebro.test/#/p/p%201/topics|Ouvrir « À classer » dans Cerebro>');
  const alone = proposalMessage(null, null, [proposals[1]]).split('\n');
  assert.equal(alone[0], ':bulb: 1 topic proposé', 'a proposal of no project names none');
  assert.equal(alone.at(-1), '<http://cerebro.test/#/topics|Ouvrir « À classer » dans Cerebro>');
});

test('a batch that opens proposals in two projects and in none tells one message each, and marks what they told', async () => {
  const [one, two, three, four] = [
    notice('Un', alpha.id),
    notice('Deux', alpha.id),
    notice('Trois', beta.id),
    notice('Quatre', null),
  ];
  notifyTopicProposals(store, notifier, () => assert.fail('nothing failed'))([one, two, three, four]);
  await until(() => [one, two, three, four].every((entry) => notifiedAt(entry.id) !== null), 'propositions marquées');
  assert.equal(posts().length, 3);
  const texts = posts().map((call) => call.body.text);
  const forAlpha = texts.find((text) => text.includes('*Alpha*'));
  assert.match(forAlpha, /^:bulb: \*Alpha\* · 2 topics proposés\n• « Un » : 3 éléments, 2 sources\n• « Deux » /);
  assert.ok(forAlpha.endsWith(`<http://cerebro.test/#/p/${alpha.id}/topics|Ouvrir « À classer » dans Cerebro>`));
  assert.ok(texts.some((text) => text.startsWith(':bulb: *Beta &amp; Co* · 1 topic proposé\n• « Trois »')));
  assert.ok(texts.some((text) => text.startsWith(':bulb: 1 topic proposé\n• « Quatre »')));
  const before = posts().length;
  const marked = notifiedAt(one.id);
  assert.ok(marked > 0);
  notifyTopicProposals(store, { notifyProposals: async () => [] }, () => {})([one]);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(notifiedAt(one.id), marked, 'a proposal told is not marked again');
  assert.equal(posts().length, before);
});

test('nothing goes out for a project in « Aucun envoi », a project that is gone, or a scope the machine silences', async () => {
  const silent = notice('Muet', alpha.id);
  db.updateProject(alpha.id, { slackSettings: { mode: 'off' } });
  assert.deepEqual(await notifier.notifyProposals(alpha.id, [silent]), []);
  db.updateProject(alpha.id, { slackSettings: null });
  assert.deepEqual(await notifier.notifyProposals('gone', [notice('Orphelin', null, { projectId: 'gone' })]), []);
  assert.deepEqual(await notifier.notifyProposals(alpha.id, []), []);
  notifier.updateSettings({ waiting: false });
  assert.deepEqual(await notifier.notifyProposals(null, [notice('Machine', null)]), [], 'follows « Confirmations »');
  assert.equal(posts().length, 0);
  assert.equal(notifiedAt(silent.id), null);
  notifier.updateSettings({ waiting: true });
  assert.equal((await notifier.notifyProposals(alpha.id, [silent])).length, 1);
  assert.equal(posts().length, 1);
});

test('the proposals of this machine are told whoever leads the project: another machine does not hold them', async () => {
  peers.owns = () => false;
  try {
    const told = await notifier.notifyProposals(alpha.id, [notice('Locale', alpha.id)]);
    assert.equal(told.length, 1);
    assert.equal(posts().length, 1);
  } finally {
    peers.owns = () => true;
  }
});

test('a message that cannot be sent reaches the failure callback and the proposals stay untold, the others are told', async () => {
  const failing = notice('Échec', alpha.id);
  const fine = notice('Réussi', beta.id);
  failures.set('chat.postMessage', [() => json({ ok: false, error: 'channel_not_found' })]);
  const causes = [];
  notifyTopicProposals(store, notifier, (cause) => causes.push(String(cause.message)))([failing, fine]);
  await until(() => causes.length === 1 && notifiedAt(fine.id) !== null, 'échec signalé, autre message parti');
  assert.match(causes[0], /channel_not_found/);
  assert.equal(notifiedAt(failing.id), null);
  assert.equal(posts().filter((call) => call.ok).length, 1);
});

test('a notification with nothing opened sends nothing', async () => {
  notifyTopicProposals(store, notifier, () => assert.fail('no failure'))([]);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(posts().length, 0);
});

test('six proposals fit without a « et N autres » line, and the first date of notification is the one that stays', () => {
  const six = Array.from({ length: 6 }, (_, index) => ({ title: `Sujet ${index}`, items: 3, sources: 2 }));
  const lines = proposalMessage('Alpha', 'p1', six).split('\n');
  assert.equal(lines.length, 1 + 6 + 1);
  assert.ok(!lines.some((line) => line.startsWith('…')));
  const row = notice('Daté', alpha.id);
  store.markProposalsNotified([row.id], 5);
  store.markProposalsNotified([row.id], 9);
  assert.equal(notifiedAt(row.id), 5);
  store.markProposalsNotified(['absent'], 9);
});

test('nothing goes out once Slack is stopped, even when it stops while the message waits its turn', async () => {
  const client = notifier.alerts.client;
  client.stopped = true;
  try {
    assert.deepEqual(await notifier.notifyProposals(alpha.id, [notice('Arrêt', alpha.id)]), []);
  } finally {
    client.stopped = false;
  }
  const serial = client.serial.bind(client);
  const waiting = mock.method(client, 'serial', async (key, run) => {
    client.stopped = true;
    try {
      return await serial(key, run);
    } finally {
      client.stopped = false;
    }
  });
  try {
    assert.deepEqual(await notifier.notifyProposals(alpha.id, [notice('En route', alpha.id)]), []);
    assert.equal(waiting.mock.callCount(), 1);
  } finally {
    waiting.mock.restore();
  }
  assert.equal(posts().length, 0);
});

// [SPEC-TP-7] « Résumer sur Slack » and « Poser sur Slack » go to the direct message of the owner, in pieces Slack takes.
test('a message of the Topics screen goes to the direct message in as many pieces as Slack takes, and a refusal rejects', async () => {
  const line = 'x'.repeat(1000);
  await notifier.topicMessage(Array.from({ length: 9 }, () => line).join('\n'));
  assert.equal(posts().length, splitMessage(Array.from({ length: 9 }, () => line).join('\n')).length);
  assert.ok(posts().length > 1, 'cut in pieces');
  assert.ok(posts().every((post) => post.body.channel === 'DM' && post.body.text.length <= 4000));
  assert.equal(
    posts()
      .map((post) => post.body.text)
      .join('\n'),
    Array.from({ length: 9 }, () => line).join('\n'),
  );

  calls.length = 0;
  failures.set('chat.postMessage', [() => json({ ok: false, error: 'channel_not_found' })]);
  await assert.rejects(notifier.topicMessage('Bonjour'), /channel_not_found/);
});

test('a message of the Topics screen is not queued when Slack is stopped: it rejects', async () => {
  calls.length = 0;
  const stopped = new SlackNotifier(manager, db, peers);
  stopped.stop();
  await assert.rejects(stopped.topicMessage('Bonjour'), /s’arrête/);
  assert.deepEqual(calls, []);
});

test('the messages of a topic carry its title, its project and the address of its page, escaped', () => {
  const topic = { id: 't 1', projectId: 'p 1', title: '<A> & B' };
  assert.equal(
    topicSummaryMessage(topic, 'R&D', ['[Synthèse]', 'a < b']),
    [
      ':memo: *&lt;A&gt; &amp; B* · R&amp;D',
      '[Synthèse]',
      'a &lt; b',
      '<http://cerebro.test/#/p/p%201/topics/t%201|Ouvrir le topic dans Cerebro>',
    ].join('\n'),
  );
  assert.equal(
    topicQuestionMessage({ ...topic, projectId: null }, null, 'Qui <ici> ?\nQuand ?'),
    [
      ':question: *&lt;A&gt; &amp; B* · question ouverte',
      '> Qui &lt;ici&gt; ?\n> Quand ?',
      '<http://cerebro.test/#/topics/t%201|Ouvrir le topic dans Cerebro>',
    ].join('\n'),
  );
});
