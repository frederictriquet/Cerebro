import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-PL-19] « Quota atteint : proposer une nouvelle session »: what the server proposes when a Claude account reaches
// the quota cap, for an open session and for a sub-task held by the account its task imposes. The loads of the accounts
// are simulated; the queue is the one of the real scheduler.
const root = mkdtempSync(join(tmpdir(), 'cerebro-quota-proposals-'));
const dataDir = join(root, 'data');
const accounts = join(root, 'accounts');
for (const name of ['second', 'third']) mkdirSync(join(accounts, name), { recursive: true });
mkdirSync(dataDir, { recursive: true });
Object.assign(process.env, {
  HOME: root,
  CEREBRO_DATA_DIR: dataDir,
  CEREBRO_CLAUDE_ACCOUNTS_DIR: accounts,
  CODEX_HOME: join(root, 'codex'),
});
for (const name of ['CLAUDE_CONFIG_DIR', 'CEREBRO_BIND_TOKEN', 'CEREBRO_SLACK_TOKEN', 'CEREBRO_SLACK_USER'])
  delete process.env[name];

const { CerebroDatabase } = await import('../server/db.ts');
const { Scheduler } = await import('../server/scheduler.ts');
const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
const { QuotaProposals } = await import('../server/quota-proposals.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { buildServer } = await import('../server/index.ts');
const { parseEventsMessage } = await import('../shared/types.ts');
const { DEFAULT_PLANNING_SETTINGS } = await import('../shared/scheduler.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

function seed(db, directory) {
  const project = (name, propose = true) => {
    const created = db.createProject(name, join(directory, name));
    db.setProjectPlanningSettings(created.id, { ...DEFAULT_PLANNING_SETTINGS, proposeSessionOnQuota: propose });
    return db.getProject(created.id);
  };
  const session = (owner, { account = null, status = 'idle', agent = 'claude' } = {}) =>
    db.createSession(
      {
        id: randomUUID(),
        projectId: owner.id,
        agent,
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Session',
        status,
        agentSessionId: null,
        claudeAccount: account,
      },
      'token',
    );
  /** A validated task with one ready sub-task. */
  const task = (owner, runSettings) => {
    const created = db.createTask(owner.id, 'Faire le travail', null);
    db.connection
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at)
         VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
      )
      .run(randomUUID(), created.id);
    const subtaskId = randomUUID();
    db.connection
      .prepare(
        `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
         VALUES (?, ?, 1, 'Étape 1', 'Le détail', 'Le critère', 0.95, 'todo', 1, 1)`,
      )
      .run(subtaskId, created.id);
    db.updateTask(created.id, { validatedAt: 1, runSettings });
    return { id: created.id, subtaskId };
  };
  return { project, session, task };
}

let counter = 0;
/** `loads`: percent of the main account, « second » and « third »; null: not signed in. */
function fixture(t, loads, { cap = 90 } = {}) {
  const directory = join(root, `case-${counter++}`);
  mkdirSync(directory);
  const db = new CerebroDatabase(join(directory, 'db.sqlite'));
  t.after(() => db.close());
  const settings = new SchedulerSettingsStore(join(directory, 'settings'));
  settings.update({ quotaPercent: cap });
  const state = { loads };
  const accountLoads = () =>
    [null, 'second', 'third'].map((id, index) => ({ id, load: state.loads[index], weeklyResetAt: null }));
  const launched = [];
  const scheduler = new Scheduler(
    db,
    settings,
    { describe: () => null, launchOptions: () => ({}) },
    {
      createSession: async (...args) => {
        launched.push(args);
        throw new Error('nothing may start');
      },
      pickAccount: async (_agent, wanted) => ({
        account: wanted ?? null,
        load: accountLoads().find(({ id }) => id === (wanted ?? null))?.load ?? 0,
      }),
    },
  );
  const changes = [];
  const proposals = new QuotaProposals(db, {
    quotaCapPercent: () => settings.read().settings.quotaPercent,
    queue: async () => (await scheduler.plan()).items,
    loads: async () => accountLoads(),
    onChange: (list) => changes.push(list),
  });
  return {
    db,
    settings,
    launched,
    changes,
    proposals,
    ...seed(db, directory),
    setLoads: (...next) => {
      state.loads = next;
    },
    look: async () => {
      await proposals.look();
      return proposals.list();
    },
  };
}

test('an open session whose account is at the cap gets one proposal, on an account under the cap', async (t) => {
  const f = fixture(t, [95.4, 20, null]);
  const project = f.project('Alpha');
  const session = f.session(project);
  const expected = [
    {
      kind: 'session',
      sessionId: session.id,
      id: `session:${session.id}:`,
      projectId: project.id,
      cap: 90,
      from: { id: null, name: 'claude', percent: 95 },
      to: { id: 'second', name: 'claude 2', percent: 20 },
    },
  ];
  assert.deepEqual(await f.look(), expected);
  assert.deepEqual(await f.look(), expected);
  assert.equal(f.changes.length, 1, 'an unchanged list is not announced again');
  assert.deepEqual(parseEventsMessage({ type: 'quota-proposals', proposals: JSON.parse(JSON.stringify(expected)) }), {
    type: 'quota-proposals',
    proposals: expected,
  });
});

test('a sub-task held by the account its task imposes gets one proposal, and nothing starts', async (t) => {
  const f = fixture(t, [10, 90, null]);
  const project = f.project('Alpha');
  const held = f.task(project, { account: 'second' });
  f.task(project, { account: null });
  const list = await f.look();
  assert.equal(list.length, 1, 'the task imposed on an account under the cap is not proposed');
  assert.deepEqual(
    { ...list[0], id: undefined },
    {
      kind: 'task',
      taskId: held.id,
      subtaskId: held.subtaskId,
      id: undefined,
      projectId: project.id,
      cap: 90,
      from: { id: 'second', name: 'claude 2', percent: 90 },
      to: { id: null, name: 'claude', percent: 10 },
    },
  );
  assert.deepEqual(f.launched, []);
});

test('a task in « auto », another agent and a task held for another reason get no proposal', async (t) => {
  const f = fixture(t, [95, 20, null]);
  const project = f.project('Alpha');
  f.task(project, null);
  f.task(project, { agent: 'codex', account: null });
  f.session(project, { agent: 'codex' });
  f.session(project, { status: 'exited' });
  assert.deepEqual(await f.look(), []);
  const held = f.task(project, { account: null });
  assert.deepEqual(
    (await f.look()).map(({ taskId }) => taskId),
    [held.id],
  );
  f.settings.update({ suspended: true });
  assert.deepEqual(await f.look(), [], 'a suspended queue does not wait for the quota');
});

test('no proposal with the box unchecked, under the cap, or without another account under the cap', async (t) => {
  const f = fixture(t, [95, 20, null]);
  const silent = f.project('Décochée', false);
  f.session(silent);
  f.task(silent, { account: null });
  assert.deepEqual(await f.look(), [], 'unchecked');

  const project = f.project('Cochée');
  f.session(project);
  f.task(project, { account: null });
  assert.equal((await f.look()).length, 2);
  f.setLoads(89.9, 20, null);
  assert.deepEqual(await f.look(), [], 'under the cap');
  f.setLoads(95, 90, null);
  assert.deepEqual(await f.look(), [], 'the other account is at the cap, the third is signed out');
  f.setLoads(null, 20, null);
  assert.deepEqual(await f.look(), [], 'a signed out account has no known load');
});

test('the proposal goes when the quota comes down, the box is unchecked, the cap is raised or the session ends', async (t) => {
  const f = fixture(t, [95, 20, null]);
  const project = f.project('Alpha');
  const session = f.session(project);
  assert.equal((await f.look()).length, 1);
  f.setLoads(3, 20, null);
  assert.deepEqual(await f.look(), []);
  assert.deepEqual(f.changes.at(-1), [], 'the withdrawal is announced');

  f.setLoads(95, 20, null);
  assert.equal((await f.look()).length, 1);
  f.settings.update({ quotaPercent: 96 });
  assert.deepEqual(await f.look(), [], 'cap raised');
  f.settings.update({ quotaPercent: 90 });
  assert.equal((await f.look()).length, 1);
  f.db.setProjectPlanningSettings(project.id, { ...DEFAULT_PLANNING_SETTINGS });
  assert.deepEqual(await f.look(), [], 'box unchecked');
  f.db.setProjectPlanningSettings(project.id, { ...DEFAULT_PLANNING_SETTINGS, proposeSessionOnQuota: true });
  assert.equal((await f.look()).length, 1);
  f.db.updateSession(session.id, { status: 'exited' });
  assert.deepEqual(await f.look(), [], 'session ended');
});

test('a proposal acted on does not come back before its account crosses the cap again', async (t) => {
  const f = fixture(t, [95, 20, null]);
  const project = f.project('Alpha');
  f.session(project);
  f.session(project);
  const [first] = await f.look();
  assert.equal(f.proposals.settle(first.id), true);
  assert.equal(f.proposals.settle(first.id), false, 'it is gone at once');
  assert.deepEqual(
    f.changes.at(-1).map(({ id }) => id),
    f.proposals.list().map(({ id }) => id),
  );
  f.setLoads(99, 20, null);
  const left = await f.look();
  assert.equal(left.length, 1, 'the other session keeps its own proposal');
  assert.notEqual(left[0].id, first.id);
  f.db.updateSession(left[0].sessionId, { status: 'exited' });
  assert.deepEqual(await f.look(), []);
  f.setLoads(1, 20, null);
  assert.deepEqual(await f.look(), []);
  f.setLoads(92, 20, null);
  assert.deepEqual(
    (await f.look()).map(({ id }) => id),
    [first.id],
    'a new crossing proposes again',
  );
});

test('the account proposed is under the cap of the machine, even when the automatic choice would take another', async (t) => {
  const f = fixture(t, [60, 55, 5], { cap: 50 });
  const project = f.project('Alpha');
  f.session(project);
  assert.deepEqual((await f.look())[0].to, { id: 'third', name: 'claude 3', percent: 5 });
});

test('the server reads the setting and scheduler.json, tells the pages and a page that connects later', async (t) => {
  writeFileSync(join(dataDir, 'scheduler.json'), JSON.stringify({ quotaPercent: 70 }));
  const load = { main: 75 };
  const app = await buildServer({
    quotaProposals: {
      intervalMs: 20,
      loads: async () => [
        { id: null, load: load.main },
        { id: 'second', load: 5 },
      ],
    },
  });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await app.close();
  });
  await app.ready();
  const open = async () => {
    const messages = [];
    sockets.push(
      await app.injectWS(
        '/ws/events',
        {},
        { onInit: (ws) => ws.on('message', (data) => messages.push(JSON.parse(data.toString()))) },
      ),
    );
    return messages;
  };
  const told = (messages) => messages.filter(({ type }) => type === 'quota-proposals').map((m) => m.proposals);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
  const until = async (check, what) => {
    for (let i = 0; i < 250; i++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail(`timeout: ${what}`);
  };
  const patch = async (url, payload) => {
    const response = await app.inject({ method: 'PATCH', url, payload });
    assert.equal(response.statusCode, 200, response.body);
  };

  const first = await open();
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const { project, session } = seed(db, root);
  const owner = project('Serveur', false);
  const opened = session(owner);
  await settle();
  assert.deepEqual(told(first), [], 'nothing while the box is unchecked');

  await patch(`/api/projects/${owner.id}`, { planningSettings: { proposeSessionOnQuota: true } });
  await until(() => told(first).length === 1, 'the proposal');
  assert.deepEqual(
    told(first)[0].map(({ sessionId, cap }) => ({ sessionId, cap })),
    [{ sessionId: opened.id, cap: 70 }],
  );
  const second = await open();
  await until(() => second.length >= 2, 'the messages of the second page');
  assert.deepEqual(
    second.slice(0, 2).map(({ type }) => type),
    ['snapshot', 'quota-proposals'],
  );
  await settle();
  assert.equal(told(first).length, 1, 'told once');

  await patch('/api/scheduler', { quotaPercent: 80 });
  await until(() => told(first).length === 2, 'the withdrawal');
  assert.deepEqual(told(first)[1], []);
  load.main = 85;
  await until(() => told(first).length === 3, 'the proposal under the new cap');
  assert.equal(told(first)[2][0].cap, 80);
  assert.equal(db.listSessions().length, 1, 'nothing was started');
});

/** A server with two accounts, the main one over the cap; `created` holds what each launch was asked. */
async function clickable(t) {
  writeFileSync(join(dataDir, 'scheduler.json'), JSON.stringify({ quotaPercent: 1 }));
  const loads = [
    { id: null, load: 96 },
    { id: 'second', load: 0 },
  ];
  const app = await buildServer({
    quotaProposals: { intervalMs: 20, loads: async () => loads },
    scheduler: {
      intervalMs: 3_600_000,
      pickAccount: async (_agent, wanted) => ({
        account: wanted ?? null,
        load: loads.find(({ id }) => id === (wanted ?? null)).load,
      }),
    },
  });
  await app.ready();
  const db = new CerebroDatabase();
  const world = seed(db, root);
  const state = { created: [], failure: null, gate: null };
  const create = mock.method(SessionManager.prototype, 'create', async (project, overrides, options) => {
    state.created.push({ overrides, options });
    await state.gate;
    if (state.failure !== null) throw new Error(state.failure);
    return world.session(project, { account: options.claudeAccount, status: 'starting' });
  });
  const messages = [];
  const socket = await app.injectWS(
    '/ws/events',
    {},
    { onInit: (ws) => ws.on('message', (data) => messages.push(JSON.parse(data.toString()))) },
  );
  t.after(async () => {
    create.mock.restore();
    socket.terminate();
    await app.close();
    // The base is shared by the servers of this file.
    for (const project of db.listProjects()) db.deleteProject(project.id);
    db.close();
  });
  const listed = () => messages.findLast(({ type }) => type === 'quota-proposals')?.proposals ?? [];
  const until = async (check, what) => {
    for (let i = 0; i < 250; i++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail(`timeout: ${what}`);
  };
  const open = (id) => app.inject({ method: 'POST', url: `/api/quota-proposals/${encodeURIComponent(id)}/open` });
  return { db, state, listed, until, open, ...world };
}

test('the click on the proposal of a session opens a new one beside it, with its settings, on the other account', async (t) => {
  const f = await clickable(t);
  const project = f.project('Session');
  const origin = f.session(project);
  f.db.connection
    .prepare("UPDATE sessions SET mode = 'plan', model = 'opus', effort = 'high', title = 'Refonte' WHERE id = ?")
    .run(origin.id);
  await f.until(() => f.listed().length === 1, 'the proposal');
  const [{ id }] = f.listed();

  f.state.failure = 'Espace de session introuvable';
  const refused = await f.open(id);
  assert.equal(refused.statusCode, 500);
  assert.equal(refused.json().error, 'Espace de session introuvable');
  assert.equal(f.listed().length, 1, 'a launch that failed can be tried again');

  f.state.failure = null;
  let release;
  f.state.gate = new Promise((resolve) => {
    release = resolve;
  });
  const first = f.open(id);
  await f.until(() => f.state.created.length === 2, 'the launch');
  assert.equal((await f.open(id)).statusCode, 409, 'a second click does not open a second session');
  release();
  const answer = await first;
  assert.equal(answer.statusCode, 201, answer.body);
  assert.equal(answer.json().claudeAccount, 'second');
  const { overrides, options } = f.state.created[1];
  assert.deepEqual(overrides, { agent: 'claude', mode: 'plan', model: 'opus', effort: 'high', prompt: '' });
  assert.equal(options.claudeAccount, 'second');
  assert.equal(options.rememberDefaults, false, 'the settings of the form are left alone');
  assert.equal(options.title, 'Refonte · claude 2');
  assert.equal(f.db.getSession(origin.id).status, 'idle', 'the first session stays open');
  await f.until(() => f.listed().length === 0, 'the withdrawal');
  const again = await f.open(id);
  assert.equal(again.statusCode, 409);
  assert.match(again.json().error, /n’est plus d’actualité/);
});

test('the click on the proposal of a task moves it to the other account and starts its sub-task', async (t) => {
  const f = await clickable(t);
  const project = f.project('Tâche');
  const task = f.task(project, { account: null, model: 'opus' });
  await f.until(() => f.listed().length === 1, 'the proposal');
  const [proposal] = f.listed();
  assert.equal(proposal.taskId, task.id);
  const answer = await f.open(proposal.id);
  assert.equal(answer.statusCode, 201, answer.body);
  assert.equal(f.state.created.length, 1);
  assert.equal(f.state.created[0].options.claudeAccount, 'second');
  assert.equal(f.state.created[0].options.subtaskId, task.subtaskId);
  const started = f.db.getTask(task.id);
  assert.deepEqual(started.runSettings, { account: 'second', model: 'opus' }, 'the rest of its settings is kept');
  assert.equal(started.status, 'started');
  assert.equal(started.sessionId, answer.json().id);
  await f.until(() => f.listed().length === 0, 'the withdrawal');
});

test('a task that can no longer start says why and keeps its account', async (t) => {
  const f = await clickable(t);
  const task = f.task(f.project('Prise'), { account: null });
  await f.until(() => f.listed().length === 1, 'the proposal');
  const [{ id }] = f.listed();
  f.db.updateTask(task.id, { automation: 'manual' });
  const answer = await f.open(id);
  assert.notEqual(answer.statusCode, 201);
  assert.match(answer.json().error, /hors de l’automatisation|n’est plus d’actualité/);
  assert.deepEqual(f.db.getTask(task.id).runSettings, { account: null });
  assert.equal(f.state.created.length, 0);
});
