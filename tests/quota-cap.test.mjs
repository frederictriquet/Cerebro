import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-PL-5] [SPEC-PL-2] [SPEC-TP-3] One quota cap for the machine: the `quotaPercent` of `scheduler.json`, the one the
// scheduler obeys, is also the one the analysis of the tasks and the batches of the topics obey, read again from the file
// at each look (a change from Réglages is followed without a restart). The server is the real one, on a data directory
// of its own; the agents and the accounts are simulated.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-quota-cap-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { TopicStore } = await import('../server/topic-store.ts');
const { TopicClassifier } = await import('../server/topic-classifier.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
// The classifier the server built, to run a pass by hand instead of waiting for its timer.
const classifiers = [];
const start = TopicClassifier.prototype.start;
mock.method(TopicClassifier.prototype, 'start', function () {
  classifiers.push(this);
  return start.call(this);
});
after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const scheduler = join(dataDir, 'scheduler.json');
const gate = { load: 0 };
const pickAccount = async () => ({ account: null, load: gate.load, name: 'claude 2' });

const analysisAnswer = {
  verdict: 'autonomous',
  confidence: 0.95,
  reasons: ['Rien ne manque.'],
  files: [],
  subtasks: [
    {
      key: 's1',
      title: 'Faire',
      detail: 'Le détail',
      doneCriterion: 'Fait',
      confidence: 0.95,
      after: [],
      questions: [],
    },
  ],
  questions: [],
  dependsOn: [],
};

async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`timeout: ${what}`);
}

/** A server with its analyzer and its classifier on simulated agents; `calls` counts what reached them. */
async function serve(t, fileText) {
  rmSync(scheduler, { force: true });
  if (fileText !== undefined) writeFileSync(scheduler, fileText);
  const calls = { analysis: 0, batch: 0 };
  const app = await buildServer({
    analyzer: {
      pickAccount,
      waitMs: 20,
      run: async () => {
        calls.analysis++;
        return analysisAnswer;
      },
    },
    classifier: {
      pickAccount: async () => ({ account: null, load: gate.load }),
      run: async () => {
        calls.batch++;
        return { items: [], proposals: [] };
      },
    },
  });
  t.after(() => app.close());
  await app.ready();
  const seed = new CerebroDatabase();
  const project = seed.createProject(`Quota ${Date.now()}`, root);
  seed.close();
  const api = async (method, url, payload) => {
    const response = await app.inject({ method, url, payload });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  const analysisWaiting = async () => (await api('GET', '/api/pipeline')).body.analysisWaiting;
  const task = async (text) => (await api('POST', `/api/projects/${project.id}/tasks`, { text })).body;
  return { app, api, calls, analysisWaiting, task, classifier: classifiers.at(-1) };
}

test('[SPEC-PL-5] the analysis obeys the quota cap of scheduler.json, and says that cap', async (t) => {
  const { api, calls, analysisWaiting, task } = await serve(t, JSON.stringify({ quotaPercent: 70 }));
  gate.load = 75;
  const created = await task('Sous le plafond de la machine');
  await until(async () => (await analysisWaiting()) !== null, 'the reason');
  assert.deepEqual(await analysisWaiting(), { kind: 'quota', name: 'claude 2', percent: 75, cap: 70 });
  assert.equal(calls.analysis, 0, 'held by 70 %, although 90 % would let it through');

  // The cap is changed where the owner changes it: the analysis follows at its next look, without a restart.
  const patched = await api('PATCH', '/api/scheduler', { quotaPercent: 80 });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  await until(() => calls.analysis === 1, 'the analysis once the cap is 80 %');
  await until(async () => (await analysisWaiting()) === null, 'the reason cleared');
  assert.ok(created.id);
});

test('[SPEC-PL-5] without a scheduler.json the cap is the default of the machine, 90 %', async (t) => {
  const { calls, analysisWaiting, task } = await serve(t);
  gate.load = 85;
  await task('Sans fichier, sous 90 %');
  await until(() => calls.analysis === 1, 'the analysis at 85 %');
  assert.equal(await analysisWaiting(), null);

  gate.load = 95;
  await task('Sans fichier, au-dessus de 90 %');
  await until(async () => (await analysisWaiting()) !== null, 'the reason at 95 %');
  assert.equal((await analysisWaiting()).cap, 90);
});

test('[SPEC-PL-5] a scheduler.json that cannot be read gives the default cap, and the scheduler says it is suspended', async (t) => {
  const { api, analysisWaiting, task } = await serve(t, '{ pas du json');
  gate.load = 95;
  await task('Fichier illisible');
  await until(async () => (await analysisWaiting()) !== null, 'the reason');
  assert.equal((await analysisWaiting()).cap, 90);
  const state = await api('GET', '/api/scheduler');
  assert.equal(state.body.suspended, true);
  assert.match(state.body.error, /scheduler\.json/);
});

test('[SPEC-TP-3] [SPEC-PL-5] the batches of the topics obey the same cap', async (t) => {
  const { api, calls, classifier } = await serve(t, JSON.stringify({ quotaPercent: 70 }));
  assert.ok(classifier, 'the server builds its classifier');
  const db = new CerebroDatabase();
  t.after(() => db.close());
  new TopicStore(db).addItem(
    { source: 'prompt', text: 'un texte à classer', occurredAt: Date.now() - 1000 },
    Date.now(),
  );

  gate.load = 75;
  assert.equal(await classifier.pass(), 'quota');
  assert.equal(classifier.status().waitingQuota, true);
  assert.equal(calls.batch, 0, 'held by 70 %');

  const patched = await api('PATCH', '/api/scheduler', { quotaPercent: 80 });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.notEqual(await classifier.pass(), 'quota');
  assert.equal(classifier.status().waitingQuota, false);
  assert.equal(calls.batch, 1, 'the batch goes once the cap is 80 %');
});
