import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-PL-3] [SPEC-PL-4] [SPEC-PL-12] What the owner decides through the routes: answers, validation, taking over,
// correcting the verdict, asking for an analysis. Rows are seeded through the store, as an analysis writes them.
const root = mkdtempSync(join(tmpdir(), 'cerebro-decisions-'));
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
const { parseTask } = await import('../shared/types.ts');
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

const subtask = (key, overrides = {}) => ({
  key,
  title: `Sous-tâche ${key}`,
  detail: '',
  doneCriterion: 'Fait',
  confidence: 0.95,
  after: [],
  questions: [],
  ...overrides,
});
const question = (key, overrides = {}) => ({
  key,
  kind: 'question',
  text: `Question ${key} ?`,
  options: [
    { label: 'Oui', detail: '', proposed: true },
    { label: 'Non', detail: '', proposed: false },
  ],
  blocks: [],
  ...overrides,
});
const result = (overrides = {}) => ({
  verdict: 'autonomous',
  confidence: 0.95,
  reasons: [],
  files: [],
  subtasks: [subtask('a')],
  questions: [],
  dependsOn: [],
  ...overrides,
});

/** A fresh database holding a project and what `seed(db, project, analyze)` builds, then closed for the server. */
function seeded(seed) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dataDir, `cerebro.db${suffix}`), { force: true });
  const db = new CerebroDatabase();
  const project = db.createProject('Alpha', root);
  const store = new TaskAnalysisStore(db);
  const analyze = (task, answer, policy = { threshold: 0.9, launch: 'auto' }) => {
    const analysis = store.enqueue(task.id, 'created');
    store.start(analysis.id, { version: taskVersion(task.text), agent: 'claude', model: null, effort: null });
    return store.apply(db.getTask(task.id), analysis, parseAnalysisResult(answer), policy);
  };
  const made = seed(db, project, analyze, store);
  db.close();
  return { project, ...made };
}

async function serve(t, options) {
  const app = await buildServer(options);
  t.after(() => app.close());
  const send = (method, url, payload) => app.inject({ method, url, payload });
  return { app, send, decision: async (id) => (await send('GET', `/api/tasks/${id}/decision`)).json() };
}

const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

test('tasks leave the server with their triage, in the list and in the events', async (t) => {
  const { analyzed, plain } = seeded((db, project, analyze) => {
    const analyzed = db.createTask(project.id, 'Analysée', null);
    analyze(analyzed, result());
    return { analyzed, plain: db.createTask(project.id, 'Jamais analysée', null) };
  });
  const { app, send } = await serve(t);
  const tasks = (await send('GET', '/api/tasks')).json();
  const triage = tasks.find((task) => task.id === analyzed.id).triage;
  assert.equal(triage.verdict, 'autonomous');
  assert.equal(triage.subtasksTotal, 1);
  assert.equal(tasks.find((task) => task.id === plain.id).triage, null);

  const events = [];
  const socket = await app.injectWS('/ws/events');
  t.after(() => socket.terminate());
  socket.on('message', (data) => events.push(JSON.parse(data.toString())));
  await send('PATCH', `/api/tasks/${analyzed.id}`, { dueDate: '2027-02-03' });
  for (let i = 0; i < 200 && !events.some((event) => event.type === 'task'); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  const sent = events.find((event) => event.type === 'task' && event.task.id === analyzed.id);
  assert.equal(sent.task.triage.verdict, 'autonomous');
  assert.equal(sent.task.dueDate, '2027-02-03');
  assert.equal(parseTask(JSON.parse(JSON.stringify(sent.task))).triage.verdict, 'autonomous');
  assert.equal(parseTask({ ...tasks[0], triage: undefined }).triage, null, 'a machine without it reads null');
});

test('answering a question adds the decision to the task text and lifts the prerequisite at once', async (t) => {
  const { task } = seeded((db, project, analyze) => {
    const task = db.createTask(project.id, 'Exporter les données', null);
    analyze(
      task,
      result({
        verdict: 'human',
        subtasks: [subtask('a'), subtask('b', { questions: ['q'] })],
        questions: [question('q', { text: 'Quel format ?\nCSV ou JSON.', blocks: ['b'] })],
      }),
    );
    return { task };
  });
  const { send, decision } = await serve(t);
  const before = await decision(task.id);
  assert.equal(before.task.triage.verdict, 'human');
  assert.equal(before.task.triage.blockedSubtasks, 1);
  const [open] = before.questions;

  assert.equal((await send('POST', `/api/task-questions/${open.id}/answer`, {})).statusCode, 400);
  assert.equal((await send('POST', '/api/task-questions/inconnue/answer', { answer: 'x' })).statusCode, 404);
  const answered = await send('POST', `/api/task-questions/${open.id}/answer`, {
    answer: 'JSON',
    note: 'en minuscules',
  });
  assert.equal(answered.statusCode, 200);
  const after = await decision(task.id);
  assert.equal(
    after.task.text,
    `Exporter les données\n\nDécision du ${today()} (${task.id.slice(0, 4)}·2, Quel format ?) : JSON. Précision : en minuscules.`,
  );
  assert.deepEqual(
    [after.questions[0].status, after.questions[0].answer, after.questions[0].note],
    ['answered', 'JSON', 'en minuscules'],
  );
  assert.equal(after.task.triage.verdict, 'autonomous', 'the prerequisite is lifted');
  assert.equal(after.task.triage.blockedSubtasks, 0);
  const history = (await send('GET', `/api/tasks/${task.id}/history`)).json();
  assert.match(history.at(-1).text, /Réponse à « Quel format \? » : JSON\./);

  const again = await send('POST', `/api/task-questions/${open.id}/answer`, { answer: 'CSV' });
  assert.equal(again.statusCode, 409);
  assert.match(again.json().error, /plus ouverte/);
});

test('an answer that would push the text past its limit is refused and the question stays open', async (t) => {
  const { task } = seeded((db, project, analyze) => {
    const task = db.createTask(project.id, `Longue ${'x'.repeat(19_950)}`, null);
    analyze(
      task,
      result({ verdict: 'human', questions: [question('q')], subtasks: [subtask('a', { questions: ['q'] })] }),
    );
    return { task };
  });
  const { send, decision } = await serve(t);
  const [open] = (await decision(task.id)).questions;
  const refused = await send('POST', `/api/task-questions/${open.id}/answer`, { answer: 'y'.repeat(200) });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().error, /20000 caractères/);
  const after = await decision(task.id);
  assert.equal(after.questions[0].status, 'open');
  assert.equal(after.task.text.length, task.text.length);
});

test('an action is answered without touching the text, a confirmation validates, validates with a review, or takes over', async (t) => {
  const { action, launch, review, mine } = seeded((db, project, analyze) => {
    const action = db.createTask(project.id, 'Signer le paquet', null);
    analyze(
      action,
      result({
        verdict: 'human',
        subtasks: [subtask('a', { questions: ['k'] })],
        questions: [question('k', { kind: 'action', text: 'La clé de signature manque', options: [] })],
      }),
    );
    const sub = (text) => {
      const task = db.createTask(project.id, text, null);
      analyze(task, result({ subtasks: [subtask('a', { confidence: 0.8 })] }));
      return task;
    };
    return { action, launch: sub('À lancer'), review: sub('À relire'), mine: sub('À prendre') };
  });
  const { send, decision } = await serve(t);

  const [key] = (await decision(action.id)).questions;
  assert.equal((await send('POST', `/api/task-questions/${key.id}/answer`, {})).statusCode, 200);
  const done = await decision(action.id);
  assert.equal(done.task.text, 'Signer le paquet');
  assert.deepEqual([done.questions[0].status, done.questions[0].answer], ['answered', 'Fait']);
  const told = (await send('GET', `/api/tasks/${action.id}/history`)).json().at(-1);
  assert.match(told.text, /Réponse à « La clé de signature manque » : Fait/);
  // The session that follows reads what was answered: it is not in the text of the task.
  const preview = (await send('GET', `/api/tasks/${action.id}/launch-message`)).json();
  assert.match(preview.message, /Demandé : La clé de signature manque\n {2}Réponse : Fait/);

  const confirmOf = async (task) => (await decision(task.id)).questions.find((q) => q.kind === 'confirm');
  const answer = (confirm, label) => send('POST', `/api/task-questions/${confirm.id}/answer`, { answer: label });
  assert.equal((await answer(await confirmOf(launch), 'Autre chose')).statusCode, 400);
  assert.equal((await answer(await confirmOf(launch), 'Lancer')).statusCode, 200);
  const launched = await decision(launch.id);
  assert.ok(launched.task.validatedAt);
  assert.equal(launched.task.runSettings, null);
  assert.equal(launched.task.automation, 'auto');
  assert.equal(launched.task.text, 'À lancer', 'a confirmation adds nothing to the text');
  assert.equal(launched.task.triage.openQuestions, 0);

  assert.equal((await answer(await confirmOf(review), 'Lancer, relecture à la fin')).statusCode, 200);
  const reviewed = await decision(review.id);
  assert.ok(reviewed.task.validatedAt);
  assert.equal(reviewed.task.runSettings.review, true);

  assert.equal((await answer(await confirmOf(mine), 'Je m’en charge')).statusCode, 200);
  const taken = await decision(mine.id);
  assert.equal(taken.task.automation, 'manual');
  assert.equal(taken.task.validatedAt, null);
  const kinds = (id) => send('GET', `/api/tasks/${id}/history`).then((r) => r.json().map((event) => event.kind));
  assert.ok((await kinds(launch.id)).includes('validated'));
  assert.ok(!(await kinds(mine.id)).includes('validated'));
});

test('« Lancer » validates the task and starts nothing, « Je m’en charge » takes it out of the automation', async (t) => {
  const { task, held, finished, command } = seeded((db, project, analyze) => {
    const task = db.createTask(project.id, 'À valider', null);
    analyze(task, result({ subtasks: [subtask('a', { confidence: 0.5 })] }));
    const held = db.createTask(project.id, 'À prendre', null);
    analyze(held, result({ subtasks: [subtask('a', { confidence: 0.5 })] }));
    const finished = db.createTask(project.id, 'Terminée', null);
    db.updateTask(finished.id, { status: 'done' });
    const command = db.createTask(project.id, 'npm test', null, null, {
      type: 'command',
      commandId: 'c',
      completion: 'manual',
    });
    return { task, held, finished, command };
  });
  const { send, decision } = await serve(t);
  const launched = await send('POST', `/api/tasks/${task.id}/launch`, {});
  assert.equal(launched.statusCode, 200);
  // « Lancer » validates, then tries to start the first sub-task: this project has no Git history to copy.
  assert.equal(launched.json().started, false);
  assert.match(launched.json().reason, /historique Git/);
  assert.ok(launched.json().task.validatedAt);
  const stamp = launched.json().task.validatedAt;
  const questions = (await decision(task.id)).questions;
  assert.deepEqual(
    questions.map((q) => [q.kind, q.status, q.answer]),
    [['confirm', 'answered', 'Lancer']],
  );
  await send('POST', `/api/tasks/${task.id}/launch`, { review: true });
  const reviewed = (await decision(task.id)).task;
  assert.equal(reviewed.validatedAt, stamp, 'the validation is kept, not stamped again');
  assert.equal(reviewed.runSettings.review, true);
  const events = (await send('GET', `/api/tasks/${task.id}/history`)).json().filter((e) => e.kind === 'validated');
  assert.deepEqual(
    events.map((e) => e.text),
    ['Tâche validée.', 'Tâche validée, relecture à la fin.'],
  );

  assert.equal((await send('POST', `/api/tasks/${finished.id}/launch`, {})).statusCode, 409);
  assert.equal((await send('POST', `/api/tasks/${command.id}/launch`, {})).statusCode, 409);
  assert.equal((await send('POST', '/api/tasks/inconnue/launch', {})).statusCode, 404);
  const taken = await send('POST', `/api/tasks/${task.id}/take-over`, {});
  assert.equal(taken.json().task.automation, 'manual');
  const taking = await send('POST', `/api/tasks/${held.id}/take-over`, {});
  assert.equal(taking.json().task.automation, 'manual');
  assert.deepEqual(
    (await decision(held.id)).questions.map((q) => [q.kind, q.status, q.answer]),
    [['confirm', 'answered', 'Je m’en charge']],
    'the confirmation it was waiting for is settled by the gesture',
  );
});

test('« Corriger le verdict » keeps the analysis it corrects and acts on the questions, the sub-tasks or the dependencies', async (t) => {
  const { human, auto, wait, other } = seeded((db, project, analyze) => {
    const make = (text, answer) => {
      const task = db.createTask(project.id, text, null);
      analyze(task, answer);
      return task;
    };
    return {
      human: make('Humaine', result({ subtasks: [subtask('a'), subtask('b')] })),
      auto: make(
        'Autonome',
        result({
          verdict: 'human',
          subtasks: [subtask('a', { questions: ['q'] })],
          questions: [question('q')],
        }),
      ),
      wait: make('Attend', result()),
      other: db.createTask(project.id, 'Autre tâche', null),
    };
  });
  const { send, decision } = await serve(t);

  assert.equal(
    (await send('POST', `/api/tasks/${human.id}/verdict`, { verdict: 'human' })).statusCode,
    400,
    'a note is needed',
  );
  assert.equal((await send('POST', `/api/tasks/${human.id}/verdict`, { verdict: 'peut-être' })).statusCode, 400);
  const asked = await send('POST', `/api/tasks/${human.id}/verdict`, { verdict: 'human', note: 'Appeler le client' });
  assert.equal(asked.statusCode, 200);
  let state = await decision(human.id);
  assert.deepEqual(
    state.analyses.map((a) => [a.trigger, a.verdict]),
    [
      ['created', 'autonomous'],
      ['correction', 'human'],
    ],
  );
  assert.equal(state.analyses[0].status, 'done', 'the original analysis stays');
  assert.equal(state.analyses[1].correction.note, 'Appeler le client');
  assert.equal(state.task.triage.verdict, 'human');
  assert.equal(state.task.triage.corrected, true);
  const action = state.questions.find((q) => q.kind === 'action');
  assert.equal(action.text, 'Intervention humaine : Appeler le client');
  assert.deepEqual(
    state.subtasks[0].prerequisites,
    [{ kind: 'question', ref: action.id }],
    'it blocks the first sub-task',
  );
  assert.deepEqual(state.subtasks[1].prerequisites, []);

  const freed = await send('POST', `/api/tasks/${auto.id}/verdict`, { verdict: 'autonomous' });
  assert.equal(freed.statusCode, 200);
  state = await decision(auto.id);
  assert.deepEqual(
    state.questions.map((q) => q.status),
    ['dropped'],
  );
  assert.ok(state.task.validatedAt);
  assert.equal(state.task.triage.verdict, 'autonomous');

  assert.equal((await send('POST', `/api/tasks/${wait.id}/verdict`, { verdict: 'prerequisite' })).statusCode, 400);
  const chosen = await send('POST', `/api/tasks/${wait.id}/verdict`, {
    verdict: 'prerequisite',
    dependsOn: [other.id],
  });
  assert.equal(chosen.statusCode, 200);
  state = await decision(wait.id);
  assert.deepEqual(state.task.dependsOn, [other.id]);
  assert.equal(state.task.triage.verdict, 'prerequisite');
  const loop = await send('POST', `/api/tasks/${other.id}/verdict`, { verdict: 'prerequisite', dependsOn: [wait.id] });
  assert.equal(loop.statusCode, 400, 'a dependency that would make a cycle is refused');
});

test('« Ré-analyser » and « Analyser les tâches ouvertes » queue analyses and refuse what is not analyzed', async (t) => {
  const { task, finished, command, never, project } = seeded((db, project, analyze) => {
    const task = db.createTask(project.id, 'Déjà analysée', null);
    analyze(task, result());
    const finished = db.createTask(project.id, 'Terminée', null);
    db.updateTask(finished.id, { status: 'done' });
    const command = db.createTask(project.id, 'npm test', null, null, {
      type: 'command',
      commandId: 'c',
      completion: 'manual',
    });
    const never = [db.createTask(project.id, 'Jamais 1', null), db.createTask(project.id, 'Jamais 2', null)];
    return { task, finished, command, never };
  });
  const { send, decision } = await serve(t);
  const queued = await send('POST', `/api/tasks/${task.id}/analyze`, {});
  assert.equal(queued.statusCode, 202);
  assert.equal(queued.json().queued, true);
  assert.equal((await send('POST', `/api/tasks/${task.id}/analyze`, {})).json().queued, false, 'already waiting');
  assert.deepEqual(
    (await decision(task.id)).analyses.map((a) => [a.trigger, a.status]),
    [
      ['created', 'done'],
      ['manual', 'queued'],
    ],
  );
  assert.equal((await send('POST', `/api/tasks/${finished.id}/analyze`, {})).statusCode, 409);
  assert.equal((await send('POST', `/api/tasks/${command.id}/analyze`, {})).statusCode, 409);
  assert.equal((await send('POST', '/api/tasks/inconnue/analyze', {})).statusCode, 404);

  const bulk = await send('POST', `/api/projects/${project.id}/analyze-open`, {});
  assert.equal(bulk.statusCode, 202);
  assert.equal(
    bulk.json().queued,
    2,
    'the two tasks never analyzed; not the done one, the command, nor the analyzed one',
  );
  assert.deepEqual(
    (await decision(never[0].id)).analyses.map((a) => a.trigger),
    ['bulk'],
  );
  assert.equal((await send('POST', `/api/projects/${project.id}/analyze-open`, {})).json().queued, 0);
  assert.equal((await send('POST', '/api/projects/inconnu/analyze-open', {})).statusCode, 404);
});

test('« À trancher » lists the open questions, the ones that block the most sub-tasks first', async (t) => {
  const { few, many } = seeded((db, project, analyze) => {
    const few = db.createTask(project.id, 'Peu bloquée', null);
    analyze(
      few,
      result({
        verdict: 'human',
        subtasks: [subtask('a', { questions: ['q'] })],
        questions: [question('q', { text: 'Peu ?' })],
      }),
    );
    const many = db.createTask(project.id, 'Très bloquée', null);
    analyze(
      many,
      result({
        verdict: 'human',
        subtasks: [subtask('a', { questions: ['q'] }), subtask('b', { after: ['a'] }), subtask('c', { after: ['b'] })],
        questions: [question('q', { text: 'Beaucoup ?' })],
      }),
    );
    return { few, many };
  });
  const { send } = await serve(t);
  const list = (await send('GET', '/api/task-questions?status=open')).json();
  assert.deepEqual(
    list.map((entry) => [entry.question.text, entry.blockedSubtasks]),
    [
      ['Beaucoup ?', 3],
      ['Peu ?', 1],
    ],
  );
  assert.equal(list[0].taskTitle, 'Très bloquée');
  assert.deepEqual(list[0].subtaskLabels, [`${many.id.slice(0, 4)}·1`]);
  assert.equal(list[1].question.taskId, few.id);
  assert.equal((await send('GET', '/api/task-questions?status=answered')).statusCode, 400);
});

test('a task can leave the automation and come back while no session has started it, and carries its own settings', async (t) => {
  const { task } = seeded((db, project) => ({ task: db.createTask(project.id, 'Réglages', null) }));
  const { send } = await serve(t);
  const manual = await send('PATCH', `/api/tasks/${task.id}`, { automation: 'manual' });
  assert.equal(manual.json().automation, 'manual');
  assert.equal((await send('PATCH', `/api/tasks/${task.id}`, { automation: 'auto' })).json().automation, 'auto');
  assert.equal((await send('PATCH', `/api/tasks/${task.id}`, { automation: 'peut-être' })).statusCode, 400);
  const set = await send('PATCH', `/api/tasks/${task.id}`, {
    runSettings: { agent: 'claude', model: 'sonnet', review: true },
  });
  assert.deepEqual(set.json().runSettings, { agent: 'claude', model: 'sonnet', review: true });
  assert.equal((await send('PATCH', `/api/tasks/${task.id}`, { runSettings: 12 })).statusCode, 400);
  assert.equal((await send('PATCH', `/api/tasks/${task.id}`, { runSettings: null })).json().runSettings, null);
  await send('PATCH', `/api/tasks/${task.id}`, { status: 'started' });
  const refused = await send('PATCH', `/api/tasks/${task.id}`, { automation: 'auto' });
  assert.equal(refused.statusCode, 409);
});

test('an answer queues the analysis its project asks for, which reads the decision and keeps the answered question', async (t) => {
  const prompts = [];
  const { task } = seeded((db, project, analyze) => {
    const task = db.createTask(project.id, 'Choisir un format', null);
    analyze(
      task,
      result({
        verdict: 'human',
        subtasks: [subtask('a', { questions: ['q'] })],
        questions: [question('q', { text: 'Quel format ?' })],
      }),
    );
    return { task };
  });
  const { send, decision } = await serve(t, {
    analyzer: {
      pickAccount: async () => ({ account: null, load: 0 }),
      waitMs: 20,
      run: async (options) => {
        prompts.push(options.prompt);
        return result({
          subtasks: [subtask('a', { title: 'Réécrite' })],
          questions: [question('q', { text: 'quel  format ?' })],
        });
      },
    },
  });
  const [open] = (await decision(task.id)).questions;
  await send('POST', `/api/task-questions/${open.id}/answer`, { answer: 'JSON' });
  for (let i = 0; i < 400 && prompts.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Décision du \d{4}-\d{2}-\d{2}/);
  for (let i = 0; i < 400 && (await decision(task.id)).analyses.at(-1).status !== 'done'; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  const after = await decision(task.id);
  assert.deepEqual(
    after.analyses.map((a) => [a.trigger, a.status]),
    [
      ['created', 'done'],
      ['description-changed', 'done'],
    ],
  );
  assert.deepEqual(
    after.questions.map((q) => [q.status, q.answer]),
    [['answered', 'JSON']],
    'the answer is kept, nothing is asked twice',
  );
  assert.equal(after.task.triage.verdict, 'autonomous');
  assert.deepEqual(
    after.subtasks.map((s) => s.title),
    ['Réécrite'],
  );
});
