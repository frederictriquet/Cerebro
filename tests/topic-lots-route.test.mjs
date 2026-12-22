import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';

// [SPEC-TP-3] [SPEC-TP-9] `GET /api/topic-lots` on a server whose classifier is there: the timer, the lots, and the
// errors of the collection and of the batches in one list.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-topic-lots-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
process.env.CEREBRO_SLACK_TOKEN = 'bot';
process.env.CEREBRO_SLACK_USER = 'UFRED';
process.env.CEREBRO_SLACK_USER_TOKEN = 'user';
process.env.CEREBRO_SLACK_API_URL = 'http://slack.test/api';
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { SlackNotifier } = await import('../server/slack.ts');
const { buildServer } = await import('../server/index.ts');
const { TopicStore } = await import('../server/topic-store.ts');
const { TopicClassifier } = await import('../server/topic-classifier.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
mock.method(SlackNotifier.prototype, 'poll', async () => {});
mock.method(SlackNotifier.prototype, 'addTopicWatch', () => {
  throw new Error('Slack ne répond pas');
});
// The classifier the server built, to run a pass by hand instead of waiting for its timer.
const started = [];
const start = TopicClassifier.prototype.start;
mock.method(TopicClassifier.prototype, 'start', function () {
  started.push(this);
  return start.call(this);
});

let app;
let db;
let store;
const agent = { calls: 0, fail: null };

before(async () => {
  mkdirSync(process.env.CEREBRO_DATA_DIR, { recursive: true });
  const seed = new CerebroDatabase();
  new TopicStore(seed).createTopic({ title: 'Surveillé', sources: [{ kind: 'slack', ref: 'C0SEEDED' }] });
  seed.close();
  app = await buildServer({
    classifier: {
      pickAccount: async () => ({ account: 'second', load: 0 }),
      run: async () => {
        agent.calls++;
        if (agent.fail !== null) throw agent.fail;
        return { items: [], proposals: [] };
      },
    },
  });
  db = new CerebroDatabase();
  store = new TopicStore(db);
});

after(async () => {
  await app.close();
  db.close();
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const lots = async () => (await app.inject({ method: 'GET', url: '/api/topic-lots' })).json();

test('the timer is read from the classifier, and the lots and the errors of both come in one answer', async () => {
  assert.equal(started.length, 1, 'the server starts its classifier');
  const classifier = started[0];
  const first = await lots();
  assert.equal(first.status.running, false);
  assert.equal(typeof first.status.nextPassAt, 'number', 'the first pass is scheduled');
  assert.deepEqual(
    first.errors.map((entry) => [entry.source, entry.message]),
    [['slack', 'Slack ne répond pas']],
    'what the collection could not do at start-up',
  );
  assert.deepEqual(first.lots, []);

  store.addItem({ source: 'prompt', text: 'un texte', occurredAt: 1000 }, Date.now());
  agent.fail = new Error('quota atteint');
  assert.equal(await classifier.pass(), 'failed');
  const failed = await lots();
  assert.equal(failed.status.failures, 1);
  assert.deepEqual(
    failed.lots.map((lot) => [lot.error, lot.items]),
    [['quota atteint', 0]],
  );
  assert.deepEqual(
    failed.errors.map((entry) => entry.source).sort(),
    ['batch', 'slack'],
    'the errors of the batches join those of the collection',
  );
  assert.equal(failed.errors[0].source, 'batch', 'the latest first');

  agent.fail = null;
  assert.equal(await classifier.pass(), 'classified');
  const done = await lots();
  assert.equal(done.status.failures, 0);
  assert.deepEqual(
    done.lots.map((lot) => [lot.error, lot.items]),
    [
      [null, 1],
      ['quota atteint', 0],
    ],
  );
  assert.equal(agent.calls, 2);
});
