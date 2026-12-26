import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-PL-12] The web interface reads what the routes of the decision inspector answer: the parsers meet the real
// server's answers, so a change on one side shows on the other.
const root = mkdtempSync(join(tmpdir(), 'cerebro-decision-parsers-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { TaskAnalysisStore, taskVersion } = await import('../server/task-analysis-store.ts');
const { parseAnalysisResult } = await import('../shared/analysis.ts');
const {
  parseDecisionTask,
  parseLaunchAnswer,
  parsePendingQuestions,
  parseTaskDecision,
  parseTaskQuestion,
  parseTaskSubtask,
} = await import('../shared/task-decision.ts');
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

const answer = parseAnalysisResult({
  verdict: 'human',
  confidence: 0.6,
  reasons: ['Un choix de produit manque.'],
  files: ['src/a.js'],
  subtasks: [
    {
      key: 'a',
      title: 'Choisir',
      detail: 'Détail',
      doneCriterion: 'Fait',
      confidence: 0.4,
      after: [],
      questions: ['q'],
    },
    {
      key: 'b',
      title: 'Mettre en place',
      detail: '',
      doneCriterion: 'Fait',
      confidence: 0.9,
      after: ['a'],
      questions: [],
    },
  ],
  questions: [
    {
      key: 'q',
      kind: 'question',
      text: 'Quel prestataire ?',
      options: [
        { label: 'A', detail: 'Frais fixes', proposed: true },
        { label: 'B', detail: '', proposed: false },
      ],
      blocks: ['a'],
    },
  ],
  dependsOn: [],
});

async function seeded() {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dataDir, `cerebro.db${suffix}`), { force: true });
  const db = new CerebroDatabase();
  const project = db.createProject('Alpha', root);
  const task = db.createTask(project.id, 'Paiement\nPage de paiement', null, null, { type: 'llm' }, null, null);
  const store = new TaskAnalysisStore(db);
  const analysis = store.enqueue(task.id, 'created');
  store.start(analysis.id, { version: taskVersion(task.text), agent: 'claude', model: 'haiku', effort: 'low' });
  store.apply(db.getTask(task.id), analysis, answer, { threshold: 0.9, launch: 'auto' });
  store.recordCorrection(task.id, 'autonomous', 'Je valide', []);
  db.close();
  const app = await buildServer();
  return { app, task, project };
}

test('the decision of a task, as the server serves it, reads back whole', async (t) => {
  const { app, task } = await seeded();
  t.after(() => app.close());
  const body = (await app.inject({ method: 'GET', url: `/api/tasks/${task.id}/decision` })).json();
  const decision = parseTaskDecision(body);
  assert.ok(decision, 'the decision parses');
  assert.equal(decision.task.id, task.id);
  assert.equal(decision.task.triage.verdict, 'autonomous', 'the correction is the latest word');
  assert.equal(decision.analyses.length, 2);
  assert.deepEqual(
    decision.analyses.map((analysis) => [analysis.trigger, analysis.status]),
    [
      ['created', 'done'],
      ['correction', 'done'],
    ],
  );
  const [first, correction] = decision.analyses;
  assert.deepEqual(first.result, { reasons: ['Un choix de produit manque.'], files: ['src/a.js'] });
  assert.equal([first.agent, first.model, first.effort].join('/'), 'claude/haiku/low');
  assert.equal(first.verdict, 'human');
  assert.equal(first.confidence, 0.6);
  assert.deepEqual(correction.correction, { note: 'Je valide', dependsOn: [] });
  assert.equal(correction.result, null);
  assert.equal(decision.subtasks.length, 2);
  assert.deepEqual(
    decision.subtasks.map((subtask) => [subtask.position, subtask.title, subtask.confidence, subtask.status]),
    [
      [1, 'Choisir', 0.4, 'todo'],
      [2, 'Mettre en place', 0.9, 'todo'],
    ],
  );
  const confirm = decision.questions.find((question) => question.kind === 'confirm');
  assert.ok(confirm, 'a sub-task under the threshold asks « Lancer ? »');
  assert.deepEqual(decision.subtasks[0].prerequisites, [
    { kind: 'question', ref: decision.questions.find((question) => question.kind === 'question').id },
    { kind: 'question', ref: confirm.id },
  ]);
  assert.deepEqual(decision.subtasks[1].prerequisites, [{ kind: 'subtask', ref: decision.subtasks[0].id }]);
  const asked = decision.questions.find((question) => question.kind === 'question');
  assert.equal(asked.text, 'Quel prestataire ?');
  assert.deepEqual(asked.options, [
    { label: 'A', detail: 'Frais fixes', proposed: true },
    { label: 'B', detail: '', proposed: false },
  ]);
  assert.equal(asked.status, 'open');
});

test('the open questions list and the answer of a question read back', async (t) => {
  const { app, task, project } = await seeded();
  t.after(() => app.close());
  const list = parsePendingQuestions(
    (await app.inject({ method: 'GET', url: '/api/task-questions?status=open' })).json(),
  );
  assert.ok(list);
  const pending = list.find((entry) => entry.question.kind === 'question');
  assert.equal(pending.projectId, project.id);
  assert.equal(pending.taskTitle, 'Paiement');
  assert.equal(pending.blockedSubtasks, 2, 'the question holds a, and b which waits for a');
  assert.equal(new Set(pending.blockedIds).size, 2, 'and names them');
  assert.equal(pending.subtaskLabels.length, 1);
  const response = await app.inject({
    method: 'POST',
    url: `/api/task-questions/${pending.question.id}/answer`,
    payload: { answer: 'A', note: 'Pour la v1' },
  });
  assert.equal(response.statusCode, 200, response.body);
  const done = response.json();
  assert.equal(parseDecisionTask(done).id, task.id);
  assert.equal(parseTaskQuestion(done.question).status, 'answered');
  assert.equal(parseTaskQuestion(done.question).answer, 'A');
  assert.equal(parseTaskQuestion(done.question).note, 'Pour la v1');
});

test('a body that is not what the routes serve is refused, an unreadable item is dropped', () => {
  assert.equal(parsePendingQuestions({ not: 'a list' }), null);
  assert.equal(parsePendingQuestions(null), null);
  assert.deepEqual(parsePendingQuestions([{ question: 3 }, 'x']), []);
  assert.equal(parseTaskDecision('x'), null);
  assert.equal(parseTaskDecision({ task: 3 }), null);
  assert.equal(parseTaskSubtask({ id: 's', taskId: 't', title: 'x', status: 'inconnu', position: 1 }), null);
  assert.equal(
    parseTaskQuestion({ id: 'q', taskId: 't', text: 'x', kind: 'inconnue', status: 'open', createdAt: 1 }),
    null,
  );
  assert.equal(parseDecisionTask({}), null);
  assert.equal(parseLaunchAnswer({ task: {}, started: true }), null);
  assert.equal(parseLaunchAnswer(null), null);
});

test('the answer of « Lancer » says whether the task started and why not', async () => {
  const app = await buildServer();
  const db = new CerebroDatabase();
  try {
    const project = db.createProject('Alpha', root);
    const created = db.createTask(project.id, 'Une tâche non analysée', null);
    const response = await app.inject({ method: 'POST', url: `/api/tasks/${created.id}/launch`, payload: {} });
    assert.equal(response.statusCode, 200, response.body);
    const answer = parseLaunchAnswer(response.json());
    assert.equal(answer.task.id, created.id);
    assert.equal(answer.started, false);
    assert.equal(answer.reason, 'Tâche pas encore analysée');
    assert.equal(answer.sessionId, null);
    const started = { task: response.json().task, started: true, reason: null, sessionId: 's1' };
    assert.deepEqual((({ started: s, reason, sessionId }) => ({ s, reason, sessionId }))(parseLaunchAnswer(started)), {
      s: true,
      reason: null,
      sessionId: 's1',
    });
    assert.equal(parseLaunchAnswer({ ...started, reason: '' }).reason, null, 'an empty reason is no reason');
    assert.equal(parseLaunchAnswer({ ...started, started: 'yes' }), null);
  } finally {
    db.close();
    await app.close();
  }
});
