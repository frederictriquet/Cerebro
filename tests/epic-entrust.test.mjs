import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-PL-8] An epic entrusted to a session: the steps are the sub-tasks of its tasks, each closed by `--step-done`,
// sent to a session that stays its owner's.
const root = mkdtempSync(join(tmpdir(), 'cerebro-entrust-'));
process.env.CEREBRO_DATA_DIR = root;
process.env.HOME = root;
const { CerebroDatabase } = await import('../server/db.ts');
const { DEFAULT_SESSION_DEFAULTS } = await import('../shared/types.ts');
const { CommandExecutor } = await import('../server/commands.ts');
const { WorktreeGate } = await import('../server/worktree-gate.ts');
const { EpicWorkspaces } = await import('../server/epic-workspace.ts');
const { EpicRunner } = await import('../server/epic-runner.ts');
const { TaskAnalysisStore } = await import('../server/task-analysis-store.ts');
const { DEFAULT_TOPIC_MACHINE_SETTINGS } = await import('../shared/topic-settings.ts');
const { TopicCollector } = await import('../server/topic-collector.ts');
const { TopicStore } = await import('../server/topic-store.ts');
after(() => rmSync(root, { recursive: true, force: true }));

async function fixture(run, { topics = false } = {}) {
  const db = new CerebroDatabase(':memory:');
  const topicStore = new TopicStore(db);
  const collector = new TopicCollector(db, topicStore, { settings: () => ({ ...DEFAULT_TOPIC_MACHINE_SETTINGS }) });
  const project = db.createProject('Demo', root);
  const epic = db.createEpic(project.id, 'Epic', 'Contexte', null);
  const gate = new WorktreeGate();
  const commands = new CommandExecutor(db, gate);
  const workspaces = new EpicWorkspaces(db, gate);
  const inputs = [];
  const killed = [];
  const renamed = [];
  const launches = [];
  const sessions = {
    async create(p, options) {
      const session = db.createSession(
        { id: randomUUID(), projectId: p.id, ...options, title: 'new', status: 'idle', agentSessionId: 'fake' },
        'token',
      );
      launches.push(session);
      return session;
    },
    kill(id) {
      killed.push(id);
      db.updateSession(id, { status: 'exited', exitCode: 130 });
      return true;
    },
    rename(id, title) {
      renamed.push(id);
      return db.updateSession(id, { title });
    },
    setRunning(id) {
      return db.updateSession(id, { status: 'running', attention: false, attentionReason: null });
    },
    writeInput(id, data) {
      const current = db.getSession(id);
      if (!current || current.status === 'exited') return false;
      inputs.push({ id, data });
      if (data.includes('\r')) db.updateSession(id, { status: 'running', attention: false, attentionReason: null });
      return true;
    },
    setReliableState(id, status, attentionReason) {
      return db.updateSession(id, { status, attention: true, attentionReason });
    },
  };
  const events = [];
  const runner = new EpicRunner(
    db,
    sessions,
    commands,
    (event) => events.push(event),
    workspaces,
    topics ? collector : undefined,
  );
  runner.inputDelayMs = 0;
  const store = new TaskAnalysisStore(db);
  const sql = db.connection;
  /** An LLM task of the epic with `statuses` for its sub-tasks (one per entry). */
  const task = (name, statuses = ['todo']) => {
    const created = db.createTask(project.id, name, null, epic.id, { type: 'llm' });
    sql
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at) VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
      )
      .run(randomUUID(), created.id);
    const subtasks = statuses.map((status, index) => {
      const id = randomUUID();
      sql
        .prepare(
          `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'Détail', 'Critère', 0.95, ?, 1, 1)`,
        )
        .run(id, created.id, index + 1, `Étape ${index + 1} de ${name}`, status);
      return id;
    });
    return { id: created.id, subtasks };
  };
  const session = (status = 'idle') =>
    db.createSession(
      {
        id: randomUUID(),
        projectId: project.id,
        agent: 'claude',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Ma session',
        status,
        agentSessionId: 'mine',
        subtaskId: null,
      },
      'token',
    );
  const latest = () => runner.list(epic.id)[0];
  const until = async (predicate) => {
    for (let i = 0; i < 1000; i++) {
      runner.poke();
      if (predicate()) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(
      `Timed out: ${JSON.stringify(latest())} ${JSON.stringify(inputs.map((i) => i.data.slice(0, 120)))}`,
    );
  };
  /** The tick that launched a step is over: a gesture of the owner no longer races with it. */
  const settle = async () => {
    for (let i = 0; i < 1000 && runner.busy.size > 0; i++) await new Promise((r) => setTimeout(r, 5));
  };
  const sent = () => inputs.filter((input) => input.data !== '\r').map((input) => input.data);
  /** The agent ends its turn: the session goes idle. */
  const endTurn = (id) => db.updateSession(id, { status: 'idle', attention: false, attentionReason: null });
  try {
    await run({
      db,
      topicStore,
      collector,
      sessions,
      project,
      epic,
      runner,
      store,
      sql,
      task,
      session,
      latest,
      until,
      settle,
      sent,
      endTurn,
      events,
      inputs,
      killed,
      renamed,
      launches,
    });
  } finally {
    await runner.shutdown();
    await commands.shutdown();
    db.close();
  }
}

const entrust = (f, mine) => f.runner.start(f.epic.id, DEFAULT_SESSION_DEFAULTS, { entrustedSessionId: mine.id });
const state = (f, id) => f.sql.prepare('SELECT status, summary FROM task_subtasks WHERE id = ?').get(id);

test('the sub-tasks go to the session one by one, in the order of the epic, and the task is done at its last one', async () =>
  fixture(async (f) => {
    const first = f.task('Première tâche', ['todo', 'todo']);
    const second = f.task('Seconde tâche', ['todo']);
    f.db.setTaskDependencies(second.id, [first.id]);
    const mine = f.session();
    const run = await entrust(f, mine);
    assert.deepEqual([run.singleSession, run.bySubtask, run.imposed, run.epicSessionId], [true, true, true, mine.id]);
    await f.until(() => f.sent().length === 1);
    const [message] = f.sent();
    assert.match(message, /Sous-tâche 1\/2 de la tâche 1\/2/);
    assert.match(message, /Étape 1 de Première tâche/);
    assert.match(message, /`cerebro_backlog` avec `action: "step_done"`.*cerebro-backlog --step-done/);
    assert.doesNotMatch(message, /action: "done"|--done/, 'closed by step_done, not by done');
    assert.match(message, /dossier de l’epic/);
    assert.equal(state(f, first.subtasks[0]).status, 'in_progress');
    assert.equal(f.db.getTask(first.id).status, 'started');
    assert.equal(f.db.getTask(first.id).sessionId, mine.id);
    assert.equal(f.latest().currentSubtaskId, first.subtasks[0]);

    // Closed while the turn goes on: the next one waits for the end of the turn.
    assert.deepEqual(f.runner.stepDone(mine.id, 'Premier résumé'), { remaining: 1 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    f.runner.poke();
    await f.settle();
    assert.equal(f.sent().length, 1, 'the session is still at work');
    f.endTurn(mine.id);
    await f.until(() => f.sent().length === 2);
    assert.match(f.sent()[1], /Sous-tâche 2\/2/);
    assert.match(f.sent()[1], /Résumé de la sous-tâche précédente : Premier résumé/);
    assert.equal(f.db.getTask(first.id).status, 'started');

    f.runner.stepDone(mine.id, 'Second résumé');
    f.endTurn(mine.id);
    await f.until(() => f.sent().length === 3);
    assert.equal(f.db.getTask(first.id).status, 'done', 'done at its last sub-task');
    assert.match(f.sent()[2], /Sous-tâche 1\/1 de la tâche 2\/2/);
    assert.deepEqual(f.launches, [], 'no session is created');

    f.runner.stepDone(mine.id, 'Dernier résumé');
    f.endTurn(mine.id);
    await f.until(() => f.latest().status === 'succeeded');
    assert.equal(f.db.getTask(second.id).status, 'done');
    assert.deepEqual(f.killed, [], 'the session stays its owner’s');
    assert.deepEqual(f.renamed, [], 'and keeps its title');
    assert.equal(f.db.getSession(mine.id).status, 'idle');
    assert.deepEqual(
      f.db.listTaskEvents(first.id).map((event) => event.kind),
      ['created', 'launched', 'note', 'launched', 'note', 'note'],
    );
  }));

test('a sub-task held back by an open question lets the ready ones go first, then blocks the run until the answer', async () =>
  fixture(async (f) => {
    const only = f.task('Tâche à question', ['todo', 'todo', 'todo']);
    const [held, free, after] = only.subtasks;
    const question = randomUUID();
    f.sql
      .prepare(
        `INSERT INTO task_questions (id, task_id, kind, text, options, status, created_at) VALUES (?, ?, 'question', 'Quel format ?', '[]', 'open', 1)`,
      )
      .run(question, only.id);
    const need = f.sql.prepare('INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES (?, ?, ?)');
    need.run(held, 'question', question);
    need.run(after, 'subtask', held);
    const mine = f.session();
    await entrust(f, mine);
    await f.until(() => f.sent().length === 1);
    assert.match(f.sent()[0], /Sous-tâche 2\/3/, 'the independent sub-task goes first');
    f.runner.stepDone(mine.id, 'Fait');
    f.endTurn(mine.id);
    await f.until(() => f.latest().status === 'blocked');
    assert.equal(f.latest().blockReason, 'question');
    assert.match(f.latest().error, /Attend ta réponse : « Quel format \? »/);
    await f.settle();
    assert.equal(f.sent().length, 1, 'nothing more is sent while the question is open');
    f.store.markAnswered(question, 'JSON', null);
    await f.until(() => f.sent().length === 2);
    assert.equal(f.latest().status, 'running');
    assert.match(f.sent()[1], /Sous-tâche 1\/3/);
    f.runner.stepDone(mine.id, 'Fait aussi');
    f.endTurn(mine.id);
    await f.until(() => f.sent().length === 3);
    assert.match(f.sent()[2], /Sous-tâche 3\/3/);
    assert.equal(state(f, free).status, 'done');
  }));

test('a turn that ends without --step-done waits for the owner, who marks it done or resumes it', async () =>
  fixture(async (f) => {
    const only = f.task('Tâche', ['todo', 'todo']);
    const mine = f.session();
    await entrust(f, mine);
    await f.until(() => f.sent().length === 1);
    f.endTurn(mine.id);
    await f.until(() => f.latest().status === 'waiting-validation');
    await f.settle();
    assert.equal(f.latest().error, 'Tour terminé sans clôture de la sous-tâche');
    assert.equal(f.runner.markSubtaskDone(only.subtasks[0]), true);
    assert.equal(state(f, only.subtasks[0]).status, 'done');
    await f.until(() => f.sent().length === 2);
    assert.match(f.sent()[1], /Sous-tâche 2\/2/);

    // Resumed instead: the sub-task is sent again.
    f.endTurn(mine.id);
    await f.until(() => f.latest().status === 'waiting-validation');
    await f.settle();
    f.runner.resume(f.latest().id);
    await f.until(() => f.sent().length === 3);
    assert.match(f.sent()[2], /Sous-tâche 2\/2/);
    assert.equal(f.runner.markSubtaskDone('inconnue'), false);
  }));

test('--step-fail fails the run with its reason, and resuming sends the sub-task again', async () =>
  fixture(async (f) => {
    const only = f.task('Tâche', ['todo']);
    const mine = f.session();
    await entrust(f, mine);
    await f.until(() => f.sent().length === 1);
    await f.settle();
    assert.equal(f.runner.stepFail(mine.id, 'Le dépôt est inaccessible'), true);
    assert.equal(f.latest().status, 'failed');
    assert.equal(f.latest().error, 'Sous-tâche 1 : Le dépôt est inaccessible');
    f.endTurn(mine.id);
    await f.settle();
    f.runner.resume(f.latest().id);
    await f.until(() => f.sent().length === 2);
    assert.equal(state(f, only.subtasks[0]).status, 'in_progress');
  }));

test('a session that is not the one entrusted is left to the scheduler’s rules, an empty summary is refused, and a finished run entrusts nothing', async () =>
  fixture(async (f) => {
    f.task('Tâche', ['todo']);
    const mine = f.session();
    const other = f.session();
    await entrust(f, mine);
    await f.until(() => f.sent().length === 1);
    assert.equal(f.runner.stepDone(other.id, 'x'), null);
    assert.equal(f.runner.stepFail(other.id, 'x'), false);
    assert.throws(() => f.runner.stepDone(mine.id, '  '), /Le résumé est requis/);
    assert.throws(() => f.runner.stepDone(mine.id, 'x'.repeat(4001)), /dépasse 4000/);
    f.runner.stepDone(mine.id, 'Fait');
    f.endTurn(mine.id);
    await f.until(() => f.latest().status === 'succeeded');
    assert.equal(f.runner.stepDone(mine.id, 'Encore'), null, 'the run is over: the session is its owner’s again');
  }));

test('stopping the run leaves the session alone and hands the unclosed sub-task back', async () =>
  fixture(async (f) => {
    const only = f.task('Tâche', ['todo']);
    const mine = f.session();
    await entrust(f, mine);
    await f.until(() => f.sent().length === 1);
    f.runner.stop(f.latest().id);
    assert.deepEqual(f.killed, []);
    assert.equal(f.db.getSession(mine.id).status, 'running');
    assert.equal(state(f, only.subtasks[0]).status, 'todo');
  }));

test('a session that exits fails the run, and resuming on a session that is gone blocks it with the reason', async () =>
  fixture(async (f) => {
    const only = f.task('Tâche', ['todo']);
    const mine = f.session();
    await entrust(f, mine);
    await f.until(() => f.sent().length === 1);
    f.db.updateSession(mine.id, { status: 'exited', exitCode: 2 });
    await f.until(() => f.latest().status === 'failed');
    assert.match(f.latest().error, /session sortie avec le code 2/);
    assert.equal(state(f, only.subtasks[0]).status, 'in_progress');
    await f.settle();
    f.runner.resume(f.latest().id);
    await f.until(() => f.latest().status === 'blocked');
    assert.match(f.latest().error, /session confiée est terminée ou supprimée/);
    assert.equal(state(f, only.subtasks[0]).status, 'todo', 'handed back');
    assert.deepEqual(f.launches, [], 'no other session takes the work');
  }));

test('a task never analyzed is one step, closed by --done, in the same session; the epic’s session cannot be switched off', async () =>
  fixture(async (f) => {
    const plain = f.task('Sans découpage', []);
    const mine = f.session();
    const run = await entrust(f, mine);
    await f.until(() => f.sent().length === 1);
    assert.ok(f.sent()[0].includes(`\`action: "done"\` et \`id: "${plain.id}"\``), f.sent()[0]);
    assert.match(f.sent()[0], /cerebro_backlog.*cerebro-backlog --done/);
    assert.doesNotMatch(f.sent()[0], /step_done|--step-done/);
    assert.equal(f.latest().currentSubtaskId ?? null, null);
    assert.throws(() => f.runner.setSingleSession(run.id, false), /imposée/);
    f.db.updateTask(plain.id, { status: 'done' });
    f.endTurn(mine.id);
    await f.until(() => f.latest().status === 'succeeded');
    assert.deepEqual(f.killed, []);
    assert.deepEqual(f.renamed, [], 'the title of the session is its owner’s');
  }));

test('a long message goes to a file the session is told to read', async () =>
  fixture(async (f) => {
    const only = f.task('Tâche longue', ['todo']);
    f.db.updateTask(only.id, { text: `Tâche longue ${'détail '.repeat(400)}` });
    const mine = f.session();
    await entrust(f, mine);
    await f.until(() => f.sent().length === 1);
    const [pointer] = f.sent();
    const path = /enregistrée dans (\S+\.md)/.exec(pointer)?.[1];
    assert.ok(path !== undefined, pointer);
    assert.ok(existsSync(path));
    assert.match(readFileSync(path, 'utf8'), /Critère de fin : Critère/);
    assert.match(readFileSync(path, 'utf8'), /cerebro-backlog --step-done/, 'the commands are in the file');
    assert.match(pointer, /`cerebro_backlog` avec `action: "step_done"`/);
    assert.ok(Buffer.byteLength(pointer) < 600);
  }));

test('the Pipeline is told when an entrusted run changes, and not when a tick changes nothing', async () =>
  fixture(async (f) => {
    f.task('Première tâche', ['todo', 'todo']);
    const mine = f.session();
    const run = await entrust(f, mine);
    await f.until(() => f.sent().length === 1);
    const pipeline = () => f.events.filter((event) => event.type === 'pipeline').length;
    const runs = () => f.events.filter((event) => event.type === 'epic-run').length;
    // The run settles: five ticks in a row announce nothing more.
    let quiet = 0;
    let seen = pipeline();
    for (let i = 0; i < 400 && quiet < 5; i++) {
      f.runner.poke();
      await new Promise((r) => setTimeout(r, 10));
      if (pipeline() === seen) quiet += 1;
      else [quiet, seen] = [0, pipeline()];
    }
    assert.equal(quiet, 5, 'the run never settled');
    assert.ok(pipeline() >= 3, 'the start of the run, its first step and its session were announced');
    assert.equal(pipeline(), runs(), 'every announced change of the run is also announced to the Pipeline');
    await f.runner.stop(run.id);
    assert.ok(pipeline() > seen, 'stopping the run is announced');
    assert.equal(pipeline(), runs());
  }));

// [SPEC-TP-5] The topics a task is linked to: their synthesis goes in the message of the sub-task the session has not
// read them for yet, and the session follows them once it is sent.
const linkedTopic = (f, task, title, text) => {
  const topic = f.topicStore.createTopic({ title, sources: [{ kind: 'task', ref: task.id }] }, 1);
  f.topicStore.saveSynthesis(
    topic.id,
    { synthesis: { text, decisions: [], questions: [], facts: [], actions: [] }, added: [] },
    [],
    2,
  );
  return topic;
};

test('the first sub-task of a task linked to a topic carries its synthesis, the next ones leave it to the hook', async () =>
  fixture(
    async (f) => {
      const first = f.task('Première tâche', ['todo', 'todo']);
      const second = f.task('Seconde tâche', ['todo']);
      f.db.setTaskDependencies(second.id, [first.id]);
      const lié = linkedTopic(f, first, 'Migration', 'Le point de la migration.');
      const autre = linkedTopic(f, second, 'Agenda', 'Le point de l’agenda.');
      const mine = f.session();
      await entrust(f, mine);
      await f.until(() => f.sent().length === 1);
      assert.match(f.sent()[0], /Sujets liés · \[Topic « Migration » · synthèse\] · Le point de la migration\./);
      assert.doesNotMatch(f.sent()[0], /Agenda/);
      assert.equal(f.topicStore.receivedVersion(lié.id, mine.id), 1, 'followed once the message is sent');

      f.runner.stepDone(mine.id, 'Un');
      f.endTurn(mine.id);
      await f.until(() => f.sent().length === 2);
      assert.doesNotMatch(f.sent()[1], /Sujets liés/, 'already followed: its news come by the hook');

      f.runner.stepDone(mine.id, 'Deux');
      f.endTurn(mine.id);
      await f.until(() => f.sent().length === 3);
      assert.match(f.sent()[2], /Sujets liés · \[Topic « Agenda » · synthèse\] · Le point de l’agenda\./);
      assert.doesNotMatch(f.sent()[2], /Migration/);
      assert.equal(f.topicStore.receivedVersion(autre.id, mine.id), 1);
      assert.equal(f.topicStore.receivedVersion(lié.id, mine.id), 1);
    },
    { topics: true },
  ));

test('a step that could not be sent leaves the session unsubscribed', async () =>
  fixture(
    async (f) => {
      const only = f.task('Tâche liée', ['todo']);
      const topic = linkedTopic(f, only, 'Migration', 'Le point.');
      const mine = f.session();
      f.sessions.writeInput = () => false;
      await entrust(f, mine);
      await f.until(() => f.latest().status === 'blocked');
      assert.match(f.latest().error, /Impossible d’envoyer la sous-tâche/);
      assert.deepEqual(f.topicStore.subscribersOf(topic.id), []);
    },
    { topics: true },
  ));

test('an epic run with no topics wired, or a task with none, sends the message as before', async () => {
  await fixture(async (f) => {
    const only = f.task('Tâche liée', ['todo']);
    linkedTopic(f, only, 'Migration', 'Le point.');
    await entrust(f, f.session());
    await f.until(() => f.sent().length === 1);
    assert.doesNotMatch(f.sent()[0], /Sujets liés/);
  });
  await fixture(
    async (f) => {
      f.task('Tâche seule', ['todo']);
      await entrust(f, f.session());
      await f.until(() => f.sent().length === 1);
      assert.doesNotMatch(f.sent()[0], /Sujets liés/);
    },
    { topics: true },
  );
});

// [SPEC-TP-5] A task with no sub-task is one step, sent whole (to the session an epic is entrusted to, or to the one a run
// opens): the synthesis of the topics its task is linked to goes in that message too.
test('a task with no sub-task carries the synthesis of its linked topics, once, and the session follows them when it is sent', async () =>
  fixture(
    async (f) => {
      const first = f.task('Première', []);
      const second = f.task('Seconde', []);
      f.db.setTaskDependencies(second.id, [first.id]);
      const lié = linkedTopic(f, first, 'Migration', 'Le point de la migration.');
      // The second task is linked to the same topic: the session follows it by then.
      f.topicStore.addSource(lié.id, { kind: 'task', ref: second.id });
      const autre = linkedTopic(f, second, 'Agenda', 'Le point de l’agenda.');
      const mine = f.session();
      await entrust(f, mine);
      await f.until(() => f.sent().length === 1);
      assert.match(
        f.sent()[0],
        /Sujets liés · \[Topic « Migration » · synthèse\] · Le point de la migration\. · Identifiant/,
      );
      assert.doesNotMatch(f.sent()[0], /Agenda/);
      assert.equal(f.topicStore.receivedVersion(lié.id, mine.id), 1, 'followed once the message is sent');
      assert.equal(f.topicStore.receivedVersion(autre.id, mine.id), null);

      f.db.updateTask(first.id, { status: 'done' });
      f.endTurn(mine.id);
      await f.until(() => f.sent().length === 2);
      assert.match(f.sent()[1], /Sujets liés · \[Topic « Agenda » · synthèse\] · Le point de l’agenda\./);
      assert.doesNotMatch(f.sent()[1], /Migration/, 'already followed: its news come by the hook');
      assert.equal(f.topicStore.receivedVersion(autre.id, mine.id), 1);
    },
    { topics: true },
  ));

test('a step with no sub-task that could not be sent leaves the session unsubscribed', async () =>
  fixture(
    async (f) => {
      const plain = f.task('Sans découpage', []);
      const topic = linkedTopic(f, plain, 'Migration', 'Le point.');
      f.sessions.writeInput = () => false;
      await entrust(f, f.session());
      await f.until(() => f.latest().status === 'blocked');
      assert.match(f.latest().error, /Impossible d’envoyer l’étape suivante/);
      assert.deepEqual(f.topicStore.subscribersOf(topic.id), []);
    },
    { topics: true },
  ));

test('a step with no sub-task too long for one line keeps its topics in the file the session is told to read', async () =>
  fixture(
    async (f) => {
      const plain = f.task('Sans découpage', []);
      f.db.updateTask(plain.id, { text: `Tâche longue ${'détail '.repeat(400)}` });
      linkedTopic(f, plain, 'Migration', 'Le point de la migration.');
      const mine = f.session();
      await entrust(f, mine);
      await f.until(() => f.sent().length === 1);
      const [pointer] = f.sent();
      const path = /enregistrée dans (\S+\.md)/.exec(pointer)?.[1];
      assert.ok(path !== undefined, pointer);
      assert.doesNotMatch(pointer, /Migration/, 'the line only points to the file');
      assert.match(
        readFileSync(path, 'utf8'),
        /## Sujets liés\n\[Topic « Migration » · synthèse\]\nLe point de la migration\./,
      );
      assert.equal(f.topicStore.subscribersOf(f.topicStore.listTopics()[0].id).length, 1);
    },
    { topics: true },
  ));

test('a run that opens its session puts the synthesis of the task’s topics in the first prompt, and the session follows them', async () => {
  for (const singleSession of [true, false]) {
    await fixture(
      async (f) => {
        const first = f.task('Première', []);
        const topic = linkedTopic(f, first, 'Migration', 'Le point de la migration.');
        await f.runner.start(f.epic.id, DEFAULT_SESSION_DEFAULTS, { singleSession });
        await f.until(() => f.launches.length === 1);
        const [opened] = f.launches;
        assert.match(
          opened.prompt,
          /\n\n## Sujets liés\n\[Topic « Migration » · synthèse\]\nLe point de la migration\.\n\nIdentifiant : /,
        );
        assert.deepEqual(
          f.topicStore.subscribersOf(topic.id).map((entry) => [entry.sessionId, entry.lastVersion]),
          [[opened.id, 1]],
          `followed at the version read (singleSession ${singleSession})`,
        );
      },
      { topics: true },
    );
  }
});

test('a run that opens its session sends the next step with the topics the session does not follow yet', async () =>
  fixture(
    async (f) => {
      const first = f.task('Première', []);
      const second = f.task('Seconde', []);
      f.db.setTaskDependencies(second.id, [first.id]);
      linkedTopic(f, first, 'Migration', 'Le point de la migration.');
      const autre = linkedTopic(f, second, 'Agenda', 'Le point de l’agenda.');
      await f.runner.start(f.epic.id, DEFAULT_SESSION_DEFAULTS, { singleSession: true });
      await f.until(() => f.launches.length === 1);
      const [opened] = f.launches;
      f.db.updateTask(first.id, { status: 'done' });
      f.endTurn(opened.id);
      await f.until(() => f.sent().length === 1);
      assert.match(f.sent()[0], /Sujets liés · \[Topic « Agenda » · synthèse\] · Le point de l’agenda\./);
      assert.doesNotMatch(f.sent()[0], /Migration/);
      assert.equal(f.topicStore.receivedVersion(autre.id, opened.id), 1);
    },
    { topics: true },
  ));

test('a run with no topic linked to its task opens its session and sends its steps as before', async () =>
  fixture(
    async (f) => {
      f.task('Première', []);
      await f.runner.start(f.epic.id, DEFAULT_SESSION_DEFAULTS, { singleSession: true });
      await f.until(() => f.launches.length === 1);
      assert.doesNotMatch(f.launches[0].prompt, /Sujets liés/);
    },
    { topics: true },
  ));

// [SPEC-TP-5] The agents whose hook cannot add context get the news of the topics they follow in front of a step.
test('the news of the followed topics go in front of a step, within what is typed elsewhere, and the session moves on once it is written', async () =>
  fixture(async (f) => {
    f.task('Tâche', ['todo']);
    const mine = f.session();
    const asked = [];
    const committed = [];
    f.sessions.promptNews = (id, max) => {
      asked.push([id, max]);
      return { text: '[Topic « X » · nouveautés]\n- une décision', commit: () => committed.push(f.inputs.length) };
    };
    await entrust(f, mine);
    await f.until(() => f.sent().length === 1);
    const typed = f.sent()[0];
    assert.match(typed, /^\[Topic « X » · nouveautés\] - une décision \[CEREBRO_EPIC_STEP /);
    const step = typed.slice('[Topic « X » · nouveautés] - une décision '.length);
    assert.deepEqual(asked, [[mine.id, 3000 - Buffer.byteLength(step) - 1]], 'the room left to the news');
    assert.deepEqual(committed, [1], 'committed once the text was written, before the Enter');
  }));

test('a step that could not be written does not move the session on', async () =>
  fixture(async (f) => {
    f.task('Tâche', ['todo']);
    const committed = [];
    f.sessions.promptNews = () => ({ text: '[Topic « X » · nouveautés]', commit: () => committed.push(true) });
    f.sessions.writeInput = () => false;
    await entrust(f, f.session());
    await f.until(() => f.latest().status === 'blocked');
    assert.deepEqual(committed, []);
  }));

test('a step goes as it was when the session follows nothing new', async () =>
  fixture(async (f) => {
    f.task('Tâche', ['todo']);
    f.sessions.promptNews = () => null;
    await entrust(f, f.session());
    await f.until(() => f.sent().length === 1);
    assert.match(f.sent()[0], /^\[CEREBRO_EPIC_STEP /);
  }));
