import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, mock, test } from 'node:test';

// [SPEC-SL-3] The server wires the analyzer to Slack: a task analysed under its threshold produces one direct message
// with the link to the task. The agent and Slack are simulated.
const root = mkdtempSync(join(tmpdir(), 'cerebro-decision-wiring-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
process.env.CEREBRO_SLACK_TOKEN = 'test';
process.env.CEREBRO_SLACK_USER = 'test';
process.env.CEREBRO_SLACK_API_URL = 'http://slack.test/api';
process.env.CEREBRO_PUBLIC_URL = 'http://cerebro.test';

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
const posted = [];
const json = (payload) =>
  new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
const realFetch = globalThis.fetch;
mock.method(globalThis, 'fetch', async (url, init) => {
  const text = String(url);
  if (!text.startsWith('http://slack.test/api/')) return realFetch(url, init);
  const method = text.replace('http://slack.test/api/', '');
  if (method === 'chat.postMessage') posted.push(Object.fromEntries(new URLSearchParams(init.body)));
  return json(
    method === 'conversations.open' ? { ok: true, channel: { id: 'DM' } } : { ok: true, ts: '1.0', channel: 'DM' },
  );
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

async function until(check, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`still waiting for ${what}`);
}

test('a task analysed under its threshold is announced by one direct message with its link', async () => {
  const seed = new CerebroDatabase();
  const project = seed.createProject('Serveur', root);
  seed.close();
  const result = {
    verdict: 'autonomous',
    confidence: 0.6,
    reasons: [],
    files: [],
    subtasks: [
      { key: 's1', title: 'Faire', detail: '', doneCriterion: 'Fait', confidence: 0.6, after: [], questions: [] },
    ],
    questions: [],
    dependsOn: [],
  };
  const app = await buildServer({
    analyzer: { run: async () => result, pickAccount: async () => ({ account: null, load: 0 }), waitMs: 20 },
  });
  try {
    const created = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.id}/tasks`,
      payload: { text: 'Tâche à confirmer' },
    });
    assert.equal(created.statusCode, 201);
    const task = created.json();
    await until(() => posted.length === 1, 'the direct message');
    assert.match(posted[0].text, /^:question: \*Serveur\* · Tâche à confirmer : 1 décision à prendre/);
    assert.ok(
      posted[0].text.includes(`<http://cerebro.test/#/p/${project.id}/tasks/${task.id}|Ouvrir la tâche dans Cerebro>`),
    );
    await until(() => {
      const db = new CerebroDatabase();
      try {
        return (
          db.connection.prepare('SELECT COUNT(*) AS n FROM task_questions WHERE notified_at IS NOT NULL').get().n === 1
        );
      } finally {
        db.close();
      }
    }, 'the question marked as told');
  } finally {
    await app.close();
  }
});
