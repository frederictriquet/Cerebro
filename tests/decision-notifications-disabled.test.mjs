import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, mock, test } from 'node:test';

// [SPEC-SL-3] Without a Slack bot configured, the decisions of an analysis are read in Cerebro only: nothing is sent and
// nothing fails.
const root = mkdtempSync(join(tmpdir(), 'cerebro-decision-no-slack-'));
process.env.CEREBRO_DATA_DIR = root;
process.env.HOME = root;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
const { CerebroDatabase } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { SlackNotifier } = await import('../server/slack.ts');

const db = new CerebroDatabase(':memory:');
const manager = new SessionManager(db, createServices(db));
const notifier = new SlackNotifier(manager, db, {
  ready: Promise.resolve(),
  owns: () => true,
  setSlackPoster: () => {},
});
const fetched = mock.method(globalThis, 'fetch', async () => {
  throw new Error('no network call expected');
});
after(() => {
  notifier.stop();
  mock.restoreAll();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('without a Slack bot nothing is sent and nothing fails', async () => {
  const project = db.createProject('Alpha', root);
  const task = db.createTask(project.id, 'Tâche', null);
  const question = {
    id: 'q',
    taskId: task.id,
    kind: 'question',
    text: 'Quoi ?',
    options: [],
    status: 'open',
    answer: null,
    note: null,
    analysisId: null,
    sessionId: null,
    createdAt: 1,
    answeredAt: null,
    deliveredAt: null,
    notifiedAt: null,
  };
  assert.deepEqual(await notifier.notifyDecisions(task, [question]), []);
  assert.equal(fetched.mock.callCount(), 0);
});
