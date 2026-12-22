import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, mock, test } from 'node:test';

// [SPEC-TP-2] [SPEC-TP-3] [SPEC-TP-10] The Slack messages of the watched threads and channels become items: the ones a
// session watches (still typed into the session) and the ones a topic follows (typed nowhere), read by one reader on
// one budget, attached by rule to the topic that follows their thread.
const root = mkdtempSync(join(tmpdir(), 'cerebro-topic-slack-'));
process.env.CEREBRO_DATA_DIR = root;
process.env.HOME = root;
process.env.CEREBRO_SLACK_TOKEN = 'bot-token';
process.env.CEREBRO_SLACK_USER = 'UFRED';
process.env.CEREBRO_SLACK_USER_TOKEN = 'user-token';
process.env.CEREBRO_SLACK_API_URL = 'http://slack.test/api';
const { DEFAULT_TOPIC_MACHINE_SETTINGS } = await import('../shared/topic-settings.ts');
const { CerebroDatabase } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { SlackNotifier } = await import('../server/slack.ts');
const { SlackState, newWatch, slackWatchFrom, watchKey } = await import('../server/slack-state.ts');
const { WATCH_CALLS_PER_MINUTE } = await import('../server/slack-watches.ts');
const { TopicCollector } = await import('../server/topic-collector.ts');
const { TopicStore } = await import('../server/topic-store.ts');

const db = new CerebroDatabase(':memory:');
const manager = new SessionManager(db, createServices(db));
const peers = { ready: Promise.resolve(), owns: () => true, setSlackPoster: () => {} };
const notifier = new SlackNotifier(manager, db, peers);
clearInterval(notifier.pollTimer);
const watcher = notifier.watcher;
const store = new TopicStore(db);
let machine = { ...DEFAULT_TOPIC_MACHINE_SETTINGS };
let changes = 0;
const logged = [];
const collector = new TopicCollector(db, store, {
  settings: () => machine,
  onChange: () => changes++,
  log: (cause, message) => logged.push({ cause, message }),
});
notifier.setTopicCollector(collector);
const project = db.createProject('Demo', root);
db.createSession(
  {
    id: 'live',
    projectId: project.id,
    agent: 'claude',
    mode: 'default',
    model: null,
    effort: null,
    prompt: '',
    title: 'live',
    status: 'idle',
    agentSessionId: null,
  },
  'token-live',
);

const threads = new Map();
const histories = new Map();
const calls = [];
mock.method(globalThis, 'fetch', async (url, init) => {
  const method = String(url).replace('http://slack.test/api/', '');
  const body = Object.fromEntries(new URLSearchParams(init.body));
  const token = init.headers.authorization.replace('Bearer ', '');
  calls.push({ method, body, token });
  const after = (messages) => messages.filter((message) => Number(message.ts) > Number(body.oldest ?? 0));
  const payload =
    method === 'auth.test'
      ? { ok: true, user_id: 'UCEREBRO', bot_id: 'BCEREBRO' }
      : method === 'conversations.replies'
        ? { ok: true, messages: after(threads.get(`${body.channel}:${body.ts}`) ?? []), has_more: false }
        : method === 'conversations.history'
          ? { ok: true, messages: after(histories.get(body.channel) ?? []).reverse(), has_more: false }
          : method === 'users.info'
            ? { ok: true, user: { name: body.user.toLowerCase(), profile: { display_name: `Nom ${body.user}` } } }
            : method === 'chat.getPermalink'
              ? { ok: true, permalink: `https://slack.test/${body.channel}/p${body.message_ts}` }
              : { ok: true, ts: `${Date.now() / 1000}`, channel: body.channel };
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
});
const typed = [];
// Cerebro types the text, then the Enter key: only the text is a message.
mock.method(manager, 'writeInput', (sessionId, data) => {
  if (data !== '\r') typed.push({ sessionId, data });
  return true;
});
const reads = () => calls.filter((call) => call.method.startsWith('conversations.') && call.token === 'user-token');

const ROOT = '1700000000.000100';
const ts = (i) => `1700000001.${String(i).padStart(6, '0')}`;
const topic = (title, fields = {}) =>
  store.createTopic({ title, projectId: project.id, sources: [{ kind: 'slack', ref: `C1:${ROOT}` }], ...fields });

beforeEach(async () => {
  notifier.state.watches.clear();
  for (const row of store.listTopics()) store.deleteTopic(row.id);
  db.connection.prepare('DELETE FROM topic_items').run();
  threads.clear();
  histories.clear();
  calls.length = 0;
  typed.length = 0;
  watcher.reads.length = 0;
  watcher.polledAt.clear();
  changes = 0;
  logged.length = 0;
  collector.errors.length = 0;
  machine = { ...DEFAULT_TOPIC_MACHINE_SETTINGS };
  assert.ok(notifier.updateSettings({ watchDeliveryLive: ['inject'], watchDeliveryEnded: ['dm'] }));
  await notifier.settingsSaved();
});
after(() => {
  notifier.stop();
  mock.restoreAll();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('a message of a thread a topic follows joins the topic, with its author, link and time, and nothing is typed anywhere', async () => {
  const followed = topic('Agenda');
  const { watch, renewed } = notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  assert.equal(renewed, false);
  assert.equal(watch.topicId, followed.id);
  assert.equal(watch.sessionId, '');
  threads.set(`C1:${ROOT}`, [
    { ts: ROOT, text: 'parent', user: 'UFRED' },
    { ts: ts(1), text: 'décidé : &lt;lundi&gt;', user: 'UALICE' },
  ]);
  const delivered = mock.method(watcher, 'deliver', async () => {});
  try {
    await watcher.poll();
  } finally {
    delivered.mock.restore();
  }
  assert.equal(delivered.mock.callCount(), 0, 'no session is a recipient of a topic watch');
  assert.deepEqual(typed, []);
  const [item] = store.topicItems(followed.id);
  assert.deepEqual(
    [item.source, item.sourceRef, item.author, item.text, item.url, item.occurredAt, item.attachMode],
    [
      'slack',
      `C1:${ts(1)}`,
      'Nom UALICE',
      'décidé : <lundi>',
      `https://slack.test/C1/p${ts(1)}`,
      1700000001000,
      'thread',
    ],
  );
  assert.deepEqual([item.projectId, item.sessionId, item.topicId], [project.id, null, followed.id]);
  assert.ok(changes > 0, 'the clients are told');
  assert.equal(store.getTopic(followed.id).lastContributionAt !== null, true);
});

test('the watch of a topic is kept by a poll, does not expire, and is read from where it stopped', async () => {
  const followed = topic('Agenda');
  const { watch } = notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  assert.equal(watch.expiresAt, Number.MAX_SAFE_INTEGER);
  assert.equal(watchKey(watch), `topic:${followed.id}`);
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'un', user: 'UALICE' }]);
  await watcher.poll();
  assert.equal(store.topicItems(followed.id).length, 1);
  assert.equal(notifier.topicWatches(followed.id).length, 1, 'still watched after a poll');
  assert.equal(watch.lastTs, ts(1));
  threads.get(`C1:${ROOT}`).push({ ts: ts(2), text: 'deux', user: 'UALICE' });
  watcher.polledAt.clear();
  await watcher.poll();
  assert.deepEqual(
    store.topicItems(followed.id).map((entry) => entry.text),
    ['deux', 'un'],
    'the message already read is not read again',
  );
});

test('the watch of a topic that no longer exists is dropped, and the watches of the others stay', async () => {
  const gone = topic('Disparu');
  const kept = topic('Gardé', { sources: [] });
  notifier.addTopicWatch(gone.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  notifier.addTopicWatch(kept.id, { channel: 'C2', threadTs: null, since: ROOT });
  store.deleteTopic(gone.id);
  await watcher.poll();
  assert.deepEqual(notifier.topicWatches(gone.id), []);
  assert.equal(notifier.topicWatches(kept.id).length, 1);
  assert.equal(notifier.state.watches.has(`topic:${gone.id}`), false);
});

test('a topic watch survives a restart of the state file and is dropped there when its topic is gone', () => {
  const followed = topic('Agenda');
  const gone = topic('Disparu', { sources: [] });
  const { watch } = notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  notifier.addTopicWatch(gone.id, { channel: 'C1', threadTs: '1700000000.000200', since: ROOT });
  store.deleteTopic(gone.id);
  notifier.state.save();
  const file = JSON.parse(readFileSync(join(root, 'slack-state.json'), 'utf8'));
  assert.deepEqual(Object.keys(file.watches).sort(), [`topic:${followed.id}`, `topic:${gone.id}`].sort());
  const reloaded = new SlackState(() => {});
  reloaded.load(db);
  assert.deepEqual([...reloaded.watches.keys()], [`topic:${followed.id}`]);
  const [back] = reloaded.watches.get(`topic:${followed.id}`);
  assert.deepEqual(
    [back.id, back.topicId, back.sessionId, back.channel, back.threadTs, back.lastTs],
    [watch.id, followed.id, '', 'C1', ROOT, watch.lastTs],
  );
});

test('an older state file, whose watches name a session and no topic, reads as before', () => {
  writeFileSync(
    join(root, 'slack-state.json'),
    JSON.stringify({
      threads: {},
      watches: {
        live: [
          {
            id: 'w1',
            sessionId: 'live',
            channel: 'C1',
            threadTs: ROOT,
            lastTs: ROOT,
            createdAt: 1,
            expiresAt: Date.now() + 1e9,
          },
        ],
      },
    }),
  );
  const reloaded = new SlackState(() => {});
  reloaded.load(db);
  const [watch] = reloaded.watches.get('live');
  assert.equal(watch.topicId, undefined);
  assert.equal(watchKey(watch), 'live');
});

test('a thread that a session watches and a topic follows delivers to the session and stores the message once', async () => {
  const followed = topic('Agenda');
  const session = newWatch({ sessionId: 'live', channel: 'C1', threadTs: ROOT, lastTs: ROOT }, 7);
  notifier.state.watches.set('live', [session]);
  notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'pour tous', user: 'UALICE' }]);
  await watcher.poll();
  assert.equal(typed.length, 1, 'the session got it');
  assert.match(typed[0].data, /pour tous/);
  const items = store.unclassifiedItems();
  assert.deepEqual(items, [], 'it is not left to classify');
  assert.equal(store.topicItems(followed.id).length, 1, 'and it is one contribution of the topic');
  assert.equal(db.connection.prepare('SELECT COUNT(*) AS n FROM topic_items').get().n, 1, 'read twice, stored once');
});

test('the message of a thread that no topic follows is stored for a batch, with its session and its project', async () => {
  const session = newWatch({ sessionId: 'live', channel: 'C9', threadTs: ROOT, lastTs: ROOT }, 7);
  notifier.state.watches.set('live', [session]);
  threads.set(`C9:${ROOT}`, [{ ts: ts(1), text: 'à classer', user: 'UALICE' }]);
  await watcher.poll();
  assert.equal(typed.length, 1);
  const [item] = store.pendingItems(10);
  assert.deepEqual(
    [item.source, item.text, item.sessionId, item.projectId, item.topicId, item.attachMode, item.lotId],
    ['slack', 'à classer', 'live', project.id, null, null, null],
  );
});

test('with the rule of the threads switched off, the message of a followed thread waits for a batch', async () => {
  machine = { ...machine, ruleThread: false };
  const followed = topic('Agenda');
  notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'attend', user: 'UALICE' }]);
  await watcher.poll();
  assert.equal(store.topicItems(followed.id).length, 0);
  assert.deepEqual(
    store.pendingItems(10).map((item) => item.text),
    ['attend'],
  );
});

test('a channel followed by a topic gives it the messages of its top level, not the replies of its threads', async () => {
  const followed = topic('Canal', { sources: [{ kind: 'slack', ref: 'C2' }] });
  notifier.addTopicWatch(followed.id, { channel: 'C2', threadTs: null, since: ROOT });
  histories.set('C2', [
    { ts: ts(1), text: 'haut', user: 'UALICE' },
    { ts: ts(2), text: 'réponse', user: 'UALICE', thread_ts: ts(1) },
    { ts: ts(3), text: 'autre haut', user: 'UBOB' },
  ]);
  await watcher.poll();
  assert.deepEqual(
    store.topicItems(followed.id).map((item) => item.text),
    ['autre haut', 'haut'],
  );
});

test('the messages of the user and of Cerebro are no contribution, as they are no delivery', async () => {
  const followed = topic('Agenda');
  notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  threads.set(`C1:${ROOT}`, [
    { ts: ts(1), text: 'moi', user: 'UFRED' },
    { ts: ts(2), text: 'le bot', user: 'UCEREBRO', bot_id: 'BCEREBRO' },
    { ts: ts(3), text: 'quelqu’un', user: 'UALICE' },
    { ts: ts(4), subtype: 'channel_join', text: 'a rejoint', user: 'UBOB' },
  ]);
  await watcher.poll();
  assert.deepEqual(
    store.topicItems(followed.id).map((item) => item.text),
    ['quelqu’un'],
  );
});

test('the watches of the topics and of the sessions share one budget of reads', async () => {
  const followed = topic('Agenda', { sources: [] });
  for (let i = 0; i < WATCH_CALLS_PER_MINUTE + 5; i++)
    notifier.addTopicWatch(followed.id, {
      channel: `C${i + 10}`,
      threadTs: `1700000000.${String(i).padStart(6, '0')}`,
      since: ROOT,
    });
  await watcher.poll();
  assert.equal(reads().length, WATCH_CALLS_PER_MINUTE, 'no more than the minute allows, whoever the watches are for');
});

test('the watches of the topics are not counted in the sessions’ limit and are not in the list of the sessions’ watches', async () => {
  const followed = topic('Agenda');
  notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  const mine = newWatch({ sessionId: 'live', channel: 'C5', threadTs: null }, 7);
  notifier.state.watches.set('live', [mine]);
  assert.deepEqual(
    notifier.allWatches().watches.map((watch) => watch.id),
    [mine.id],
    'the list of the interface knows sessions only',
  );
  assert.equal(notifier.topicWatches(followed.id).length, 1);
  assert.deepEqual(
    notifier.topicWatches().map((watch) => watch.topicId),
    [followed.id],
    'without a topic: the watches of all the topics, not the sessions’',
  );
});

test('watching a followed thread again renews the watch and removing it by thread or channel stops it', () => {
  const followed = topic('Agenda');
  const first = notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  const again = notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT });
  assert.equal(again.renewed, true);
  assert.equal(again.watch.id, first.watch.id);
  assert.equal(notifier.topicWatches(followed.id).length, 1);
  const sibling = notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: '1700000000.000900', since: ROOT });
  assert.equal(sibling.renewed, false, 'another thread of the same channel is another watch');
  assert.equal(notifier.topicWatches(followed.id).length, 2);
  notifier.removeTopicWatches(followed.id, sibling.watch.id);
  assert.deepEqual(notifier.removeTopicWatches(followed.id, 'C9'), []);
  assert.deepEqual(
    notifier.removeTopicWatches(followed.id, ROOT).map((watch) => watch.id),
    [first.watch.id],
  );
  assert.deepEqual(notifier.topicWatches(followed.id), []);
  assert.equal(notifier.state.watches.has(`topic:${followed.id}`), false);
});

test('a watch of a topic is removed by its id, and a top level by its channel', () => {
  const followed = topic('Agenda');
  const thread = notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT, since: ROOT }).watch;
  const channel = notifier.addTopicWatch(followed.id, { channel: 'C2', threadTs: null, since: ROOT }).watch;
  const third = notifier.addTopicWatch(followed.id, { channel: 'C3', threadTs: null, since: ROOT }).watch;
  assert.deepEqual(
    notifier.removeTopicWatches(followed.id, channel.id).map((watch) => watch.id),
    [channel.id],
  );
  assert.deepEqual(
    notifier.removeTopicWatches(followed.id, 'C3').map((watch) => watch.id),
    [third.id],
  );
  assert.deepEqual(
    notifier.removeTopicWatches(followed.id, 'C1'),
    [],
    'a channel name does not stop the watch of a thread of that channel',
  );
  assert.deepEqual(
    notifier.topicWatches(followed.id).map((watch) => watch.id),
    [thread.id],
  );
});

test('a store that fails does not stop the delivery to the session, and the failure is kept for the screen', async () => {
  const session = newWatch({ sessionId: 'live', channel: 'C1', threadTs: ROOT, lastTs: ROOT }, 7);
  notifier.state.watches.set('live', [session]);
  const failing = mock.method(store, 'addItem', () => {
    throw new Error('base verrouillée');
  });
  try {
    threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'quand même', user: 'UALICE' }]);
    await watcher.poll();
  } finally {
    failing.mock.restore();
  }
  assert.equal(typed.length, 1);
  assert.match(typed[0].data, /quand même/);
  assert.equal(collector.errors.length, 1);
  assert.deepEqual([collector.errors[0].source, collector.errors[0].message], ['slack', 'base verrouillée']);
});

test('a collector that throws does not stop the delivery to the session, and the failure is logged', async () => {
  const session = newWatch({ sessionId: 'live', channel: 'C1', threadTs: ROOT, lastTs: ROOT }, 7);
  notifier.state.watches.set('live', [session]);
  const failures = [];
  const logging = mock.method(watcher.reader, 'logError', (error) => failures.push(error));
  notifier.setTopicCollector({
    slackMessage: () => {
      throw new Error('collecteur cassé');
    },
  });
  try {
    threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'quand même', user: 'UALICE' }]);
    await watcher.poll();
  } finally {
    notifier.setTopicCollector(collector);
    logging.mock.restore();
  }
  assert.equal(typed.length, 1);
  assert.match(typed[0].data, /quand même/);
  assert.deepEqual(
    failures.map((error) => error.message),
    ['collecteur cassé'],
  );
});

test('a failed collection is logged with its source, and kept for the screen', async () => {
  const session = newWatch({ sessionId: 'live', channel: 'C1', threadTs: ROOT, lastTs: ROOT }, 7);
  notifier.state.watches.set('live', [session]);
  const failing = mock.method(store, 'addItem', () => {
    throw new Error('base verrouillée');
  });
  try {
    threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'x', user: 'UALICE' }]);
    await watcher.poll();
  } finally {
    failing.mock.restore();
  }
  assert.equal(logged.length, 1);
  assert.equal(logged[0].cause.message, 'base verrouillée');
  assert.match(logged[0].message, /slack/);
  assert.ok(changes > 0, 'the screen is told of the failure');
});

test('two topics that follow the same thread: the oldest one takes the message', async () => {
  const old = store.createTopic(
    { title: 'Ancien', projectId: project.id, sources: [{ kind: 'slack', ref: `C1:${ROOT}` }] },
    1000,
  );
  const young = store.createTopic(
    { title: 'Récent', projectId: project.id, sources: [{ kind: 'slack', ref: `C1:${ROOT}` }] },
    2000,
  );
  notifier.addTopicWatch(young.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'qui ?', user: 'UALICE' }]);
  await watcher.poll();
  assert.equal(store.topicItems(old.id).length, 1);
  assert.equal(store.topicItems(young.id).length, 0);
});

test('a session watch that expired is dropped by a poll, a topic watch is not', async () => {
  const followed = topic('Agenda');
  notifier.addTopicWatch(followed.id, { channel: 'C1', threadTs: ROOT, since: ROOT });
  const session = newWatch({ sessionId: 'live', channel: 'C7', threadTs: null }, 7);
  session.expiresAt = Date.now() - 1000;
  notifier.state.watches.set('live', [session]);
  await watcher.poll();
  assert.equal(notifier.state.watches.has('live'), false);
  assert.equal(notifier.topicWatches(followed.id).length, 1);
});

test('slackWatchFrom reads a topic watch, and rejects the ones that name no recipient or two', () => {
  const base = { id: 'w1', channel: 'C1', threadTs: ROOT, lastTs: ROOT, createdAt: 1, expiresAt: 2 };
  assert.deepEqual(slackWatchFrom({ ...base, sessionId: '', topicId: 't1' }), {
    ...base,
    sessionId: '',
    topicId: 't1',
  });
  assert.equal(slackWatchFrom({ ...base, sessionId: 'live' })?.topicId, undefined);
  for (const broken of [
    { ...base, sessionId: '' },
    { ...base, sessionId: 'live', topicId: 't1' },
    { ...base, sessionId: '', topicId: '' },
    { ...base, sessionId: '', topicId: 5 },
  ])
    assert.equal(slackWatchFrom(broken), null, JSON.stringify(broken));
});
