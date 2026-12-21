import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, beforeEach, mock, test } from 'node:test';

// [SPEC-SL-3] The decisions an analysis asks of the owner go out by direct message, once, with the link to the task.
const root = mkdtempSync(join(tmpdir(), 'cerebro-decision-slack-'));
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
const { TaskAnalysisStore, taskVersion } = await import('../server/task-analysis-store.ts');
const { notifyAnalysisQuestions } = await import('../server/decision-notifications.ts');
const { decisionMessage } = await import('../server/slack-format.ts');
const { parseAnalysisResult } = await import('../shared/analysis.ts');

const db = new CerebroDatabase(':memory:');
const manager = new SessionManager(db, createServices(db));
const peers = { ready: Promise.resolve(), owns: () => true, setSlackPoster: () => {} };
const notifier = new SlackNotifier(manager, db, peers);
mock.method(notifier, 'poll', async () => {});
const logged = [];
mock.method(notifier, 'logError', (error) => logged.push(error instanceof Error ? error.message : String(error)));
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

const project = db.createProject('Alpha', root);
const store = new TaskAnalysisStore(db);
const subtask = (key, over = {}) => ({
  key,
  title: `Sous-tâche ${key}`,
  detail: '',
  doneCriterion: 'Fait',
  confidence: 0.95,
  after: [],
  questions: [],
  ...over,
});
const question = (key, over = {}) => ({
  key,
  kind: 'question',
  text: `Question ${key} ?`,
  options: [
    { label: 'Oui', detail: '', proposed: true },
    { label: 'Non', detail: '', proposed: false },
  ],
  blocks: [],
  ...over,
});
/** A task analysed under the threshold: its question and the confirmation Cerebro asks for itself. */
function analysed(text = 'Page de paiement\nDétails') {
  const task = db.createTask(project.id, text, null);
  const analysis = store.enqueue(task.id, 'created');
  store.start(analysis.id, { version: taskVersion(task.text), agent: 'claude', model: null, effort: null });
  const result = parseAnalysisResult({
    verdict: 'autonomous',
    confidence: 0.5,
    reasons: [],
    files: [],
    subtasks: [subtask('a', { confidence: 0.5, questions: ['p'] })],
    questions: [question('p', { blocks: ['a'] })],
    dependsOn: [],
  });
  const applied = store.apply(db.getTask(task.id), analysis, result, { threshold: 0.9, launch: 'auto' });
  return { task: db.getTask(task.id), questions: applied.questions };
}
const rows = (taskId) => store.questions(taskId);
async function until(ready, message) {
  for (let i = 0; i < 300; i++) {
    if (ready()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(message);
}
beforeEach(() => {
  calls.length = 0;
  logged.length = 0;
  failures.clear();
  peers.owns = () => true;
  db.updateProject(project.id, { slackSettings: null });
});
after(() => {
  notifier.stop();
  mock.restoreAll();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('the message names the project and the task, lists the decisions, cuts a long list and links to the task', () => {
  const decisions = Array.from({ length: 8 }, (_, index) => ({
    kind: index === 0 ? 'confirm' : index === 1 ? 'action' : 'question',
    text: index === 2 ? `<b>${'x'.repeat(200)}</b>` : `Décision ${index} ?`,
  }));
  const text = decisionMessage('Alpha & Co', 'Page de paiement', 'p 1', 't/1', decisions);
  const lines = text.split('\n');
  assert.equal(lines[0], ':question: *Alpha &amp; Co* · Page de paiement : 8 décisions à prendre');
  assert.equal(lines[1], '• Confirmation : Décision 0 ?');
  assert.equal(lines[2], '• Action : Décision 1 ?');
  assert.match(lines[3], /^• Question : &lt;b&gt;x+…$/, 'escaped, and cut with an ellipsis');
  assert.equal(lines.length, 1 + 6 + 1 + 1);
  assert.equal(lines[7], '… et 2 autres');
  assert.equal(lines[8], '<http://cerebro.test/#/p/p%201/tasks/t%2F1|Ouvrir la tâche dans Cerebro>');
  assert.match(decisionMessage('A', 'T', 'p', 't', [decisions[3]]), /: 1 décision à prendre\n/);
});

test('an analysis that asks is told by one direct message, and its questions are marked as told', async () => {
  const { task, questions } = analysed();
  assert.equal(questions.length, 2, 'the question and the confirmation');
  let changed = 0;
  notifyAnalysisQuestions(
    db,
    notifier,
    () => changed++,
    () => {},
  )(task, questions);
  await until(() => rows(task.id).every((row) => row.notifiedAt !== null), 'questions marquées');
  assert.equal(posts().length, 1);
  const text = posts()[0].body.text;
  assert.match(text, /^:question: \*Alpha\* · Page de paiement : 2 décisions à prendre/);
  assert.match(text, /• Question : Question p \?/);
  assert.match(text, /• Confirmation : /);
  assert.ok(text.includes(`<http://cerebro.test/#/p/${project.id}/tasks/${task.id}|Ouvrir la tâche dans Cerebro>`));
  assert.equal(changed, 0, 'nothing failed');
  // The same questions read again, now marked: nobody is told twice.
  notifyAnalysisQuestions(
    db,
    notifier,
    () => {},
    () => {},
  )(task, rows(task.id));
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(posts().length, 1);
});

test('nothing goes out for a project in « Aucun envoi », another machine’s project, a session question or an answered one', async () => {
  const silent = { ...analysed('Tâche muette') };
  db.updateProject(project.id, { slackSettings: { mode: 'off' } });
  assert.deepEqual(await notifier.notifyDecisions(silent.task, silent.questions), []);
  db.updateProject(project.id, { slackSettings: null });
  peers.owns = () => false;
  assert.deepEqual(await notifier.notifyDecisions(silent.task, silent.questions), []);
  peers.owns = () => true;
  const withoutOpen = silent.questions.map((item) => ({ ...item, status: 'answered' }));
  assert.deepEqual(await notifier.notifyDecisions(silent.task, withoutOpen), []);
  const session = silent.questions.map((item) => ({ ...item, kind: 'session' }));
  assert.deepEqual(await notifier.notifyDecisions(silent.task, session), []);
  assert.equal(posts().length, 0);
  assert.ok(rows(silent.task.id).every((row) => row.notifiedAt === null));
  // The machine setting « Confirmations » decides when the project follows it.
  const told = await notifier.notifyDecisions(silent.task, silent.questions);
  assert.equal(told.length, 2);
  assert.equal(posts().length, 1);
});

test('a message that cannot be sent is written in the history of the task and logged, and the questions stay untold', async () => {
  const { task, questions } = analysed('Tâche sans message');
  failures.set('chat.postMessage', [() => json({ ok: false, error: 'channel_not_found' })]);
  let changed = 0;
  const errors = [];
  notifyAnalysisQuestions(
    db,
    notifier,
    () => changed++,
    (cause, message) => errors.push([String(cause), message]),
  )(task, questions);
  await until(() => changed === 1, 'échec signalé');
  const events = db.listTaskEvents(task.id).filter((event) => event.kind === 'note');
  assert.equal(events.length, 1);
  assert.match(events[0].text, /^Le message Slack n’a pas pu être envoyé : .*channel_not_found/);
  assert.equal(errors.length, 1);
  assert.match(errors[0][1], /non envoyé/);
  assert.ok(rows(task.id).every((row) => row.notifiedAt === null));
});
