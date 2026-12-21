import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import {
  ANALYSIS_SCENARIO,
  MARKER,
  PIPELINE_SCENARIO,
  SCENARIO,
  SESSION_PREFIX,
  SESSION_SCENARIO,
  deletableState,
  parseArguments,
} from '../scripts/refonte-test-base.mjs';
import { Refusal } from '../scripts/refonte-guard.mjs';
import { parseEpicRun } from '../shared/backlog.ts';
import { parseAttentionDetail } from '../shared/types.ts';

// [SPEC-DEV-5] scripts/refonte-test-base.mjs rebuilds ~/.cerebro-refonte: a fresh database filled with test projects on
// throwaway repositories, and an env file with the calendar URL only. Every run here has a scratch home, so the real
// ~/.cerebro is never read; its stand-in carries sentinel secrets that must not reach the test instance.
const root = mkdtempSync(join(tmpdir(), 'cerebro-refonte-base-'));
after(() => rmSync(root, { recursive: true, force: true }));

const ICS = 'https://calendar.example.invalid/feed.ics?token=ics-secret-sentinel';
let homes = 0;
function scratchHome() {
  const home = join(root, `home-${homes++}`);
  mkdirSync(join(home, '.cerebro'), { recursive: true });
  writeFileSync(
    join(home, '.cerebro', 'env'),
    `CEREBRO_CALENDAR_ICS_URL=${ICS}\nCEREBRO_SLACK_TOKEN=slack-secret-sentinel\nCEREBRO_BIND_TOKEN=bind-secret-sentinel\n`,
  );
  writeFileSync(join(home, '.cerebro', 'cerebro.db'), 'the main database');
  return home;
}

const script = new URL('../scripts/refonte-test-base.mjs', import.meta.url).pathname;
function run(home, ...args) {
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], {
    // Port 1: nothing listens there, so the "instance is running" check passes unless a test says otherwise.
    env: { PATH: process.env.PATH, HOME: home },
    encoding: 'utf8',
    timeout: 60_000,
    input: '',
  });
}
const withDefaults = (home, ...args) => run(home, '--yes', '--port', '1', ...args);
// Not spawnSync: the test process itself must keep answering the connection probe of the script.
function runAsync(home, ...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], {
      env: { PATH: process.env.PATH, HOME: home },
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('exit', (status) => resolve({ status, stderr }));
  });
}

function sha(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}
function mainState(home) {
  const dir = join(home, '.cerebro');
  return { listing: readdirSync(dir).sort(), db: sha(join(dir, 'cerebro.db')), env: sha(join(dir, 'env')) };
}
function count(db, table) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

const expected = {
  projects: SCENARIO.projects.length,
  epics: SCENARIO.projects.reduce((sum, project) => sum + project.epics.length, 0),
  tasks: SCENARIO.projects.reduce((sum, project) => sum + project.tasks.length, 0),
  dependencies: SCENARIO.projects.reduce(
    (sum, project) =>
      sum +
      project.tasks.reduce((inner, task) => inner + (task.after?.length ?? 0) + (task.afterOther?.length ?? 0), 0),
    0,
  ),
  todos: SCENARIO.todos.length,
};

test('the scenario is consistent: unique keys, known dependencies, no cycle across the machine', () => {
  // [SPEC-DP-2] One graph for the whole machine, keyed « project/task », since a dependency may leave its project.
  const graph = new Map();
  const names = new Set(SCENARIO.projects.map((project) => project.name));
  assert.equal(names.size, SCENARIO.projects.length, 'unique project names');
  for (const project of SCENARIO.projects) {
    const keys = project.tasks.map((task) => task.key);
    assert.equal(new Set(keys).size, keys.length, project.name);
    for (const task of project.tasks) graph.set(`${project.name}/${task.key}`, []);
  }
  let crossProject = 0;
  for (const project of SCENARIO.projects) {
    const epics = new Set(project.epics.map((epic) => epic.key));
    for (const task of project.tasks) {
      if (task.epic !== undefined) assert.ok(epics.has(task.epic), `${project.name}: ${task.key} epic`);
      const edges = graph.get(`${project.name}/${task.key}`);
      for (const key of task.after ?? []) {
        assert.ok(graph.has(`${project.name}/${key}`), `${project.name}: ${task.key} after ${key}`);
        edges.push(`${project.name}/${key}`);
      }
      for (const other of task.afterOther ?? []) {
        assert.ok(names.has(other.project), `${project.name}: ${task.key} afterOther project ${other.project}`);
        assert.notEqual(other.project, project.name, `${task.key}: afterOther names another project`);
        assert.ok(graph.has(`${other.project}/${other.key}`), `${task.key} afterOther ${other.key}`);
        edges.push(`${other.project}/${other.key}`);
        crossProject += 1;
      }
    }
  }
  assert.ok(crossProject >= 1, 'the base holds a dependency between two projects');
  const visiting = new Set();
  const done = new Set();
  const visit = (key) => {
    assert.ok(!visiting.has(key), `cycle through ${key}`);
    if (done.has(key)) return;
    visiting.add(key);
    for (const next of graph.get(key)) visit(next);
    visiting.delete(key);
    done.add(key);
  };
  for (const key of graph.keys()) visit(key);
});

test('the base is built with fresh tables, test projects on throwaway repositories, and an env without secrets', () => {
  const home = scratchHome();
  const before = mainState(home);
  const result = withDefaults(home);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.ok(!result.stdout.includes('ics-secret-sentinel'), 'the calendar URL is not printed');
  assert.deepEqual(mainState(home), before, 'the main data directory is untouched');

  const dataDir = join(home, '.cerebro-refonte');
  assert.ok(existsSync(join(dataDir, MARKER)));
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(count(db, 'projects'), expected.projects);
    assert.equal(count(db, 'epics'), expected.epics);
    assert.equal(count(db, 'tasks'), expected.tasks);
    assert.equal(count(db, 'task_dependencies'), expected.dependencies);
    assert.equal(count(db, 'todos'), expected.todos);
    assert.equal(count(db, 'sessions'), 0, 'no session: nothing is launched by the base');
    const paths = db.prepare('SELECT name, path FROM projects').all();
    assert.deepEqual(paths.map((row) => row.name).sort(), SCENARIO.projects.map((project) => project.name).sort());
    for (const { path } of paths) {
      assert.ok(path.startsWith(`${join(dataDir, 'repos')}/`), `${path} is under repos/`);
      const commits = execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: path, encoding: 'utf8' });
      assert.equal(commits.trim(), '1', `${path} is a repository with one commit`);
      assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: path, encoding: 'utf8' }), '');
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE status = 'done'").get().n > 0, true);
    assert.equal(db.prepare('SELECT paused FROM projects WHERE name = ?').get('Cadran').paused, 1);
    // [SPEC-DP-2] The one dependency that leaves its project: a Potager task waits for a task of Cadran.
    const links = db
      .prepare(
        `SELECT waiting.text AS waiting, waited.text AS waited, wp.name AS waiting_project, dp.name AS waited_project
         FROM task_dependencies d
         JOIN tasks waiting ON waiting.id = d.task_id JOIN projects wp ON wp.id = waiting.project_id
         JOIN tasks waited ON waited.id = d.depends_on_id JOIN projects dp ON dp.id = waited.project_id
         WHERE waiting.project_id != waited.project_id`,
      )
      .all();
    assert.deepEqual(
      links.map((row) => ({ ...row })),
      [
        {
          waiting: 'Rappel d’arrosage les jours de canicule',
          waited: 'Alarme qui sonne après une veille de l’ordinateur',
          waiting_project: 'Potager',
          waited_project: 'Cadran',
        },
      ],
    );
  } finally {
    db.close();
  }

  // [SPEC-DEV-5] [SPEC-PL-5] The low caps: one session at a time on the machine and in each project.
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'scheduler.json'), 'utf8')), { maxSessions: 1 });
  assert.equal(statSync(join(dataDir, 'scheduler.json')).mode & 0o777, 0o600);
  assert.deepEqual(
    readPlanning(dataDir),
    SCENARIO.projects.map(() => 1),
  );

  const envFile = join(dataDir, 'env');
  assert.equal(readFileSync(envFile, 'utf8'), `CEREBRO_CALENDAR_ICS_URL="${ICS}"\n`);
  assert.equal(statSync(envFile).mode & 0o777, 0o600);
  assert.ok(!existsSync(join(dataDir, 'remotes.json')));
});

test('without a calendar URL in the main env the test instance gets no env file', () => {
  const home = scratchHome();
  writeFileSync(join(home, '.cerebro', 'env'), 'CEREBRO_SLACK_TOKEN=slack-secret-sentinel\n');
  const result = withDefaults(home);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(join(home, '.cerebro-refonte', 'env')));
});

test('a rebuild replaces everything: a stray file and an edited database are gone', () => {
  const home = scratchHome();
  assert.equal(withDefaults(home).status, 0);
  const dataDir = join(home, '.cerebro-refonte');
  writeFileSync(join(dataDir, 'stray.txt'), 'left behind');
  mkdirSync(join(dataDir, 'repos', 'fournil', 'extra'));
  const second = withDefaults(home);
  assert.equal(second.status, 0, second.stderr);
  assert.ok(!existsSync(join(dataDir, 'stray.txt')));
  assert.ok(!existsSync(join(dataDir, 'repos', 'fournil', 'extra')));
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    assert.equal(count(db, 'tasks'), expected.tasks);
  } finally {
    db.close();
  }
});

test('it refuses, deleting nothing, the main data directory, a foreign directory and a missing confirmation', () => {
  const home = scratchHome();
  const before = mainState(home);
  const main = withDefaults(home, '--data-dir', join(home, '.cerebro'));
  assert.equal(main.status, 1);
  assert.match(main.stderr, /^\[refonte\] refus : .*instance principale/);
  assert.deepEqual(mainState(home), before);

  const foreign = join(home, 'documents');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'thesis.txt'), 'not a test base');
  const other = withDefaults(home, '--data-dir', foreign);
  assert.equal(other.status, 1);
  assert.match(other.stderr, new RegExp(`refus : .*${MARKER}`));
  assert.equal(readFileSync(join(foreign, 'thesis.txt'), 'utf8'), 'not a test base');

  assert.equal(withDefaults(home).status, 0);
  const dataDir = join(home, '.cerebro-refonte');
  writeFileSync(join(dataDir, 'stray.txt'), 'kept when nobody confirms');
  const unconfirmed = run(home, '--port', '1');
  assert.equal(unconfirmed.status, 1);
  assert.match(unconfirmed.stderr, /refus : confirmation impossible sans terminal/);
  assert.ok(existsSync(join(dataDir, 'stray.txt')), 'nothing was deleted without confirmation');
});

test('it refuses to rebuild while something listens on the instance port', async () => {
  const home = scratchHome();
  assert.equal(withDefaults(home).status, 0);
  const dataDir = join(home, '.cerebro-refonte');
  writeFileSync(join(dataDir, 'stray.txt'), 'kept while the instance runs');
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runAsync(home, '--yes', '--port', String(server.address().port));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /refus : quelque chose écoute sur le port/);
    assert.ok(existsSync(join(dataDir, 'stray.txt')));
  } finally {
    server.close();
  }
});

test('deletable states and flags', () => {
  const home = scratchHome();
  const dataDir = join(home, '.cerebro-refonte');
  assert.equal(deletableState(dataDir, home), 'absent');
  mkdirSync(dataDir);
  assert.equal(deletableState(dataDir, home), 'empty');
  writeFileSync(join(dataDir, 'x'), '');
  assert.equal(deletableState(dataDir, home), 'default');
  const custom = join(home, 'custom');
  mkdirSync(custom);
  writeFileSync(join(custom, 'x'), '');
  assert.throws(() => deletableState(custom, home), Refusal);
  writeFileSync(join(custom, MARKER), '');
  assert.equal(deletableState(custom, home), 'marked');
  assert.deepEqual(parseArguments(['--yes', '--port', '9', '--data-dir', '/x'], home), {
    dataDir: '/x',
    port: 9,
    yes: true,
    addSessions: false,
    addAnalyses: false,
    addCaps: false,
  });
  assert.deepEqual(parseArguments([], home), {
    dataDir,
    port: 4318,
    yes: false,
    addSessions: false,
    addAnalyses: false,
    addCaps: false,
  });
  assert.equal(parseArguments(['--add-caps'], home).addCaps, true);
  assert.equal(parseArguments(['--add-sessions'], home).addSessions, true);
  assert.equal(parseArguments(['--add-analyses'], home).addAnalyses, true);
  assert.throws(() => parseArguments(['--force'], home), /argument inconnu/);
});

// The invented sessions of --add-sessions: rows only, added to a base that exists, replaced by the next call.
const sessionExpected = {
  sessions: SESSION_SCENARIO.sessions.length,
  subtasks: SESSION_SCENARIO.sessions.reduce((sum, session) => sum + (session.subtasks?.length ?? 0), 0),
  reports: SESSION_SCENARIO.sessions.filter((session) => session.findings !== undefined).length,
  findings: SESSION_SCENARIO.sessions.reduce((sum, session) => sum + (session.findings?.length ?? 0), 0),
  runs: SESSION_SCENARIO.sessions.filter((session) => session.step !== undefined).length,
};

function rebuiltBase() {
  const home = scratchHome();
  assert.equal(withDefaults(home).status, 0);
  return { home, dataDir: join(home, '.cerebro-refonte') };
}

/** The `parallel` of every project's planning settings, in the order of the projects. */
function readPlanning(dataDir) {
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    return db
      .prepare('SELECT planning_settings FROM projects ORDER BY created_at, name')
      .all()
      .map((row) => JSON.parse(row.planning_settings).parallel);
  } finally {
    db.close();
  }
}

function readSessionState(dataDir) {
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    return {
      sessions: db.prepare('SELECT * FROM sessions ORDER BY id').all(),
      subtasks: count(db, 'session_tasks'),
      reports: db.prepare('SELECT * FROM review_reports').all(),
      imports: count(db, 'finding_imports'),
      runs: db.prepare('SELECT * FROM epic_runs').all(),
      tasks: db.prepare('SELECT id, text, status, session_id FROM tasks ORDER BY text').all(),
    };
  } finally {
    db.close();
  }
}

test('the invented sessions are consistent with the scenario of the base', () => {
  const keys = SESSION_SCENARIO.sessions.map((session) => session.key);
  assert.equal(new Set(keys).size, keys.length, 'unique keys');
  const statuses = ['starting', 'running', 'waiting', 'idle', 'exited'];
  const subtaskStatuses = ['todo', 'in_progress', 'blocked', 'done', 'cancelled'];
  for (const session of SESSION_SCENARIO.sessions) {
    const project = SCENARIO.projects.find((candidate) => candidate.name === session.project);
    assert.ok(project, `${session.key}: project ${session.project}`);
    assert.ok(statuses.includes(session.status), `${session.key}: status`);
    assert.ok(session.created > session.updated, `${session.key}: created before it was last updated`);
    if (session.epic !== undefined)
      assert.ok(
        project.epics.some((epic) => epic.key === session.epic),
        session.key,
      );
    if (session.task !== undefined) {
      const task = project.tasks.find((candidate) => candidate.key === session.task);
      assert.ok(task, `${session.key}: task ${session.task}`);
      assert.equal(task.epic, session.epic, `${session.key}: the task belongs to the epic of the session`);
    }
    if (session.attention !== undefined) {
      assert.ok(['waiting', 'idle'].includes(session.status), `${session.key}: only a waiting or idle session asks`);
      assert.notEqual(parseAttentionDetail(session.attention.detail), null, `${session.key}: readable detail`);
    }
    if (session.status === 'exited') assert.notEqual(session.exitCode, undefined, `${session.key}: exit code`);
    for (const [title, status] of session.subtasks ?? []) {
      assert.ok(title.length > 0 && subtaskStatuses.includes(status), `${session.key}: subtask ${title}`);
    }
    if (session.step !== undefined) {
      assert.ok(session.epic !== undefined && session.task !== undefined, `${session.key}: a step of an epic`);
      const expectedStatus = { running: 'running', 'waiting-validation': 'idle' }[session.step];
      assert.equal(session.status, expectedStatus, `${session.key}: the session matches the state of the run`);
      assert.equal(session.taskStatus, 'started', `${session.key}: the current step is started`);
      if (session.step === 'waiting-validation') {
        // « Valider l’étape et poursuivre » must finish the run: every other task of the epic is closed.
        const isClosed = (task) =>
          task.status === 'done' ||
          SESSION_SCENARIO.sessions.some((other) => other.task === task.key && other.taskStatus === 'done');
        for (const task of project.tasks.filter((t) => t.epic === session.epic && t.key !== session.task))
          assert.ok(
            isClosed(task),
            `${session.key}: ${task.key} is done, so that validating the step launches nothing`,
          );
      }
    }
  }
  const stepsByEpic = SESSION_SCENARIO.sessions.filter((session) => session.step !== undefined).map((s_) => s_.epic);
  assert.equal(new Set(stepsByEpic).size, stepsByEpic.length, 'one current step per epic');
  const projectsWithSessions = new Set(SESSION_SCENARIO.sessions.map((session) => session.project));
  assert.ok(projectsWithSessions.size >= 3, 'every test project has a session, the paused one included');
  const minutes = (key) => SESSION_SCENARIO.sessions.find((session) => session.key === key).updated;
  const dormant = SESSION_SCENARIO.sessions.filter(
    (session) => ['idle', 'exited'].includes(session.status) && session.updated >= 60 && session.findings === undefined,
  );
  assert.ok(dormant.length >= 2, 'some sessions are dormant');
  assert.ok(minutes('planches') < 60, 'an inactive session that is not dormant');
});

test('--add-sessions writes the invented sessions into the base, with what hangs on them', () => {
  const { home, dataDir } = rebuiltBase();
  const before = mainState(home);
  const result = run(home, '--add-sessions');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(mainState(home), before, 'the main data directory is untouched');
  assert.ok(!result.stdout.includes('ics-secret-sentinel'));

  const state = readSessionState(dataDir);
  assert.equal(state.sessions.length, sessionExpected.sessions);
  assert.ok(state.sessions.every((row) => row.id.startsWith(SESSION_PREFIX)));
  assert.equal(state.subtasks, sessionExpected.subtasks);
  assert.equal(state.reports.length, sessionExpected.reports);
  assert.equal(
    state.reports.reduce((sum, row) => sum + row.finding_count, 0),
    sessionExpected.findings,
  );
  assert.equal(state.imports, 0, 'the findings are waiting to be imported');
  assert.equal(state.runs.length, sessionExpected.runs);

  const byId = new Map(state.sessions.map((row) => [row.id, row]));
  const now = Date.now();
  for (const spec of SESSION_SCENARIO.sessions) {
    const row = byId.get(`${SESSION_PREFIX}${spec.key}`);
    assert.equal(row.status, spec.status, spec.key);
    assert.equal(row.agent, spec.agent, spec.key);
    assert.equal(row.title, spec.prompt, spec.key);
    assert.equal(row.attention, spec.attention === undefined ? 0 : 1, spec.key);
    assert.equal(row.attention_reason, spec.attention?.reason ?? null, spec.key);
    assert.ok(
      Math.abs(now - spec.updated * 60_000 - row.updated_at) < 120_000,
      `${spec.key}: updated ${spec.updated} min ago`,
    );
    assert.ok(row.created_at < row.updated_at, spec.key);
    assert.equal(row.epic_id !== null, spec.epic !== undefined, `${spec.key}: epic`);
  }

  // Each stored run follows the contract the interface reads and stops at the step of its session.
  for (const row of state.runs) {
    const stored = parseEpicRun(JSON.parse(row.data));
    assert.notEqual(stored, null, `${row.id}: readable by the shared parser`);
    assert.ok(['running', 'waiting-validation'].includes(stored.status), row.id);
    assert.equal(stored.autoValidate, false, `${row.id}: nothing validates a step by itself`);
    assert.deepEqual(
      { agent: stored.options.agent, mode: stored.options.mode, model: stored.options.model },
      { agent: 'claude', mode: 'plan', model: 'haiku' },
      `${row.id}: a step validated by mistake would launch the cheapest model, read-only`,
    );
    const current = state.tasks.find((task) => task.id === stored.currentTaskId);
    assert.equal(current.session_id, stored.sessionId, row.id);
    assert.equal(current.status, 'started', row.id);
    assert.equal(byId.get(stored.sessionId).status, stored.status === 'running' ? 'running' : 'idle', row.id);
    const position = stored.order.indexOf(stored.currentTaskId);
    if (stored.status === 'running')
      assert.ok(
        position > 0 && position < stored.order.length - 1,
        `${row.id}: steps before and after the current one`,
      );
    else assert.equal(position, stored.order.length - 1, `${row.id}: the step that waits is the last one of its epic`);
    for (const id of stored.order.slice(0, position)) {
      assert.equal(state.tasks.find((task) => task.id === id).status, 'done', `${row.id}: the steps before are done`);
    }
    assert.deepEqual([...stored.members].sort(), [...stored.order].sort(), row.id);
  }
  const linked = state.tasks.filter((task) => task.session_id !== null);
  assert.equal(linked.length, SESSION_SCENARIO.sessions.filter((session) => session.task !== undefined).length);
});

test('validating the step that waits finishes its run and launches no session', () => {
  const { home, dataDir } = rebuiltBase();
  assert.equal(run(home, '--add-sessions').status, 0);
  // The server's own epic runner on this database, with a session manager that refuses and records every launch.
  // « Valider l’étape et poursuivre » closes the task of the step; the runner then looks for the next step.
  const href = (path) => JSON.stringify(new URL(path, import.meta.url).href);
  const code = `
    const { CerebroDatabase } = await import(${href('../server/db.ts')});
    const { CommandExecutor } = await import(${href('../server/commands.ts')});
    const { WorktreeGate } = await import(${href('../server/worktree-gate.ts')});
    const { EpicWorkspaces } = await import(${href('../server/epic-workspace.ts')});
    const { EpicRunner } = await import(${href('../server/epic-runner.ts')});
    const db = new CerebroDatabase(${JSON.stringify(join(dataDir, 'cerebro.db'))});
    const gate = new WorktreeGate();
    const commands = new CommandExecutor(db, gate);
    const launches = [];
    const sessions = {
      async create(project, options) {
        launches.push(options.prompt);
        throw new Error('launch refused by the test');
      },
      kill: () => false,
      rename: () => null,
      setRunning: () => null,
      writeInput: () => false,
      setReliableState: () => null,
    };
    const runner = new EpicRunner(db, sessions, commands, () => {}, new EpicWorkspaces(db, gate));
    const read = () =>
      db.connection.prepare('SELECT id, data FROM epic_runs ORDER BY id').all().map(({ id, data }) => {
        const run = JSON.parse(data);
        return { id, status: run.status, currentTaskId: run.currentTaskId, error: run.error };
      });
    const before = read();
    for (const run of before) if (run.status === 'waiting-validation') db.updateTask(run.currentTaskId, { status: 'done' });
    // Long enough for a launch to show if the run had a step left.
    for (let index = 0; index < 40; index += 1) {
      runner.poke();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const after = read();
    await runner.shutdown();
    await commands.shutdown();
    db.close();
    console.log(JSON.stringify({ before, after, launches }));
  `;
  const output = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code],
    { env: { PATH: process.env.PATH, HOME: home, CEREBRO_DATA_DIR: dataDir }, encoding: 'utf8', timeout: 60_000 },
  );
  assert.equal(output.status, 0, output.stderr);
  const { before, after, launches } = JSON.parse(output.stdout);
  const statusOf = (runs) =>
    Object.fromEntries(runs.map((entry) => [entry.id.replace(SESSION_PREFIX, ''), entry.status]));
  assert.deepEqual(statusOf(before), { 'run-commandes': 'running', 'run-tournees': 'waiting-validation' });
  assert.deepEqual(launches, [], 'no session was launched');
  assert.deepEqual(statusOf(after), { 'run-commandes': 'running', 'run-tournees': 'succeeded' });
});

test('--add-sessions replaces its own sessions and leaves the rest of the base as it was', () => {
  const { home, dataDir } = rebuiltBase();
  assert.equal(run(home, '--add-sessions').status, 0);
  const first = readSessionState(dataDir);
  // A session of the person using the instance, and a task they closed, must survive.
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'));
  const project = db.prepare('SELECT id FROM projects WHERE name = ?').get('Potager');
  db.prepare(
    `INSERT INTO sessions (id, project_id, agent, mode, prompt, title, status, attention, created_at, updated_at)
     VALUES ('mine', ?, 'claude', 'auto', 'À moi', 'À moi', 'exited', 0, 1, 2)`,
  ).run(project.id);
  db.close();

  const second = run(home, '--add-sessions');
  assert.equal(second.status, 0, second.stderr);
  const state = readSessionState(dataDir);
  assert.equal(state.sessions.length, sessionExpected.sessions + 1, 'no duplicate, and the other session is kept');
  assert.ok(state.sessions.some((row) => row.id === 'mine'));
  assert.equal(state.subtasks, sessionExpected.subtasks);
  assert.equal(state.reports.length, sessionExpected.reports);
  assert.equal(state.runs.length, sessionExpected.runs);
  assert.deepEqual(
    state.tasks.map(({ text, status, session_id: session }) => [text, status, session]),
    first.tasks.map(({ text, status, session_id: session }) => [text, status, session]),
    'the tasks linked to the sessions come back as they were',
  );
});

test('[SPEC-UI-8] the invented finished pipeline watches cover a failure with a job, a success and a result never delivered', () => {
  const finished = PIPELINE_SCENARIO.finished;
  const keys = finished.map((spec) => spec.key);
  assert.equal(new Set(keys).size, keys.length, 'unique keys');
  const sessionKeys = new Set(SESSION_SCENARIO.sessions.map((session) => session.key));
  for (const spec of finished) {
    assert.ok(sessionKeys.has(spec.session), `${spec.key}: the session exists`);
    assert.ok(spec.created > spec.ended, `${spec.key}: created before it ended`);
    assert.ok(spec.ended < 48 * 60, `${spec.key}: ended in the last 48 h`);
    assert.ok(spec.target.webHost.endsWith('.test'), `${spec.key}: a host that never resolves`);
    assert.ok(spec.url.includes(spec.target.webHost), `${spec.key}: url on its host`);
  }
  assert.ok(finished.some((spec) => spec.outcome === 'failure' && spec.failedJobs.length > 0));
  assert.ok(finished.some((spec) => spec.outcome === 'success' && spec.delivery.status === 'done'));
  assert.ok(finished.some((spec) => spec.delivery.status === 'lost'));
});

test('[SPEC-UI-8] --add-sessions writes the finished pipeline watches, keeps the rest of the file, and the server reads them', () => {
  const { home, dataDir } = rebuiltBase();
  const file = join(dataDir, 'pipeline-watches.json');
  const result = run(home, '--add-sessions');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /3 surveillances de pipeline terminées/);
  assert.match(result.stdout, /relu qu’au démarrage de l’instance/);
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual([stored.watches, stored.pending], [[], []]);
  assert.deepEqual(
    stored.finished.map((entry) => entry.id),
    PIPELINE_SCENARIO.finished.map((spec) => `${SESSION_PREFIX}ci-${spec.key}`),
  );
  assert.ok(stored.finished.every((entry) => entry.sessionId.startsWith(SESSION_PREFIX)));
  const now = Date.now();
  for (const spec of PIPELINE_SCENARIO.finished) {
    const entry = stored.finished.find((candidate) => candidate.id === `${SESSION_PREFIX}ci-${spec.key}`);
    const minutesAgo = (minutes) => now - minutes * 60_000;
    assert.ok(
      Math.abs(minutesAgo(spec.created) - entry.createdAt) < 120_000,
      `${spec.key}: created ${spec.created} min ago`,
    );
    assert.ok(Math.abs(minutesAgo(spec.ended) - entry.endedAt) < 120_000, `${spec.key}: ended ${spec.ended} min ago`);
    if (spec.delivery.status === 'done')
      assert.ok(
        Math.abs(minutesAgo(spec.delivery.delivered) - entry.delivery.at) < 120_000,
        `${spec.key}: delivered ${spec.delivery.delivered} min ago`,
      );
  }

  // The file is the server's own format: read by its watcher, on this database, the three entries come back as written.
  const read = () => {
    const code = `
      const { CerebroDatabase } = await import(${JSON.stringify(new URL('../server/db.ts', import.meta.url).href)});
      const { PipelineWatcher } = await import(${JSON.stringify(new URL('../server/pipeline-watches.ts', import.meta.url).href)});
      const db = new CerebroDatabase(${JSON.stringify(join(dataDir, 'cerebro.db'))});
      const watcher = new PipelineWatcher(db, {}, { modes: () => ({ live: [], ended: [] }), post: async () => {} }, { file: ${JSON.stringify(file)} });
      console.log(JSON.stringify(watcher.allFinished()));
      db.close();
    `;
    const output = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code],
      { env: { PATH: process.env.PATH, HOME: home, CEREBRO_DATA_DIR: dataDir }, encoding: 'utf8', timeout: 60_000 },
    );
    assert.equal(output.status, 0, output.stderr);
    assert.equal(output.stderr, '');
    return JSON.parse(output.stdout);
  };
  const served = read();
  assert.equal(served.length, PIPELINE_SCENARIO.finished.length);
  const byId = new Map(served.map((entry) => [entry.id, entry]));
  const failed = byId.get(`${SESSION_PREFIX}ci-panier`);
  assert.deepEqual(
    [failed.outcome, failed.failedJobs[0].name, failed.delivery.status, failed.project, failed.kind],
    ['failure', 'tests-unitaires', 'done', 'atelier/fournil', 'merge_request'],
  );
  assert.equal(byId.get(`${SESSION_PREFIX}ci-levain`).outcome, 'success');
  assert.deepEqual(byId.get(`${SESSION_PREFIX}ci-semis`).delivery, { status: 'lost' });

  // A second call replaces its own entries and keeps what another wrote, watches and messages included.
  const mine = { ...stored.finished[0], id: 'mine-1' };
  const watch = { id: 'w1', sessionId: 'x' };
  writeFileSync(file, JSON.stringify({ ...stored, watches: [watch], finished: [mine, ...stored.finished] }));
  assert.equal(run(home, '--add-sessions').status, 0);
  const again = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(again.watches, [watch]);
  assert.deepEqual(
    again.finished.map((entry) => entry.id),
    ['mine-1', ...PIPELINE_SCENARIO.finished.map((spec) => `${SESSION_PREFIX}ci-${spec.key}`)],
  );

  // A file that cannot be read is an error, not something to overwrite.
  writeFileSync(file, '{ not json');
  const refused = run(home, '--add-sessions');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /pipeline-watches\.json illisible, laissé tel quel/);
  assert.equal(readFileSync(file, 'utf8'), '{ not json');
});

test('--add-sessions refuses a missing base, a foreign directory and the main data directory', () => {
  const home = scratchHome();
  const before = mainState(home);
  const missing = run(home, '--add-sessions');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /refus : .*pas une base de test/);
  assert.ok(!existsSync(join(home, '.cerebro-refonte')), 'nothing was created');

  const main = run(home, '--add-sessions', '--data-dir', join(home, '.cerebro'));
  assert.equal(main.status, 1);
  assert.match(main.stderr, /^\[refonte\] refus : .*instance principale/);

  const foreign = join(home, 'documents');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'thesis.txt'), 'not a test base');
  const other = run(home, '--add-sessions', '--data-dir', foreign);
  assert.equal(other.status, 1);
  assert.match(other.stderr, /refus : .*pas une base de test/);
  assert.deepEqual(readdirSync(foreign), ['thesis.txt']);
  assert.deepEqual(mainState(home), before);
});

// [SPEC-PL-13] --add-analyses: finished analyses on the sample tasks, never one the instance would run.
function readAnalysisState(dataDir) {
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    return {
      analyses: db.prepare('SELECT * FROM task_analyses ORDER BY created_at, rowid').all(),
      subtasks: count(db, 'task_subtasks'),
      questions: db.prepare('SELECT * FROM task_questions ORDER BY created_at, rowid').all(),
      tasks: count(db, 'tasks'),
      dependencies: count(db, 'task_dependencies'),
      projects: db.prepare('SELECT name, automation_settings FROM projects ORDER BY name').all(),
      validated: db.prepare('SELECT text FROM tasks WHERE validated_at IS NOT NULL').all(),
    };
  } finally {
    db.close();
  }
}

test('--add-analyses sets « Découpage » to the cheapest model and writes only finished analyses', () => {
  const { home, dataDir } = rebuiltBase();
  const before = mainState(home);
  const baseline = readAnalysisState(dataDir);
  assert.equal(baseline.analyses.length, 0);
  const result = run(home, '--add-analyses');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(mainState(home), before, 'the main data directory is untouched');
  assert.ok(!result.stdout.includes('ics-secret-sentinel'));

  const state = readAnalysisState(dataDir);
  const entries = ANALYSIS_SCENARIO.analyses;
  assert.equal(state.analyses.length, entries.length + entries.filter((entry) => entry.correction).length);
  for (const row of state.analyses) {
    assert.ok(['done', 'failed'].includes(row.status), `status ${row.status}: never queued nor running`);
    assert.notEqual(row.finished_at, null);
  }
  assert.equal(state.analyses.filter((row) => row.status === 'failed').length, 1);
  assert.equal(state.analyses.filter((row) => row.trigger === 'correction').length, 1);
  assert.deepEqual(
    [
      ...new Set(
        state.analyses
          .filter((row) => row.trigger !== 'correction')
          .map((row) => `${row.agent}/${row.model}/${row.effort}`),
      ),
    ],
    ['claude/haiku/low'],
  );
  // The three sample projects follow the cheapest split; the migration's launch setting stays what it was.
  assert.equal(state.projects.length, SCENARIO.projects.length);
  for (const project of state.projects) {
    assert.deepEqual(JSON.parse(project.automation_settings).split, ANALYSIS_SCENARIO.split, project.name);
  }
  assert.ok(state.subtasks >= entries.reduce((sum, entry) => sum + (entry.subtasks?.length ?? 0), 0));
  // Every kind of verdict, an open question that blocks sub-tasks, an answered one and a validated task.
  const verdicts = new Set(state.analyses.map((row) => row.verdict));
  for (const verdict of ['autonomous', 'human', 'prerequisite']) assert.ok(verdicts.has(verdict), verdict);
  assert.ok(state.questions.some((row) => row.status === 'open' && row.kind === 'question'));
  assert.ok(state.questions.some((row) => row.status === 'answered'));
  assert.ok(state.questions.some((row) => row.kind === 'confirm' && row.status === 'open'));
  assert.deepEqual(
    state.validated.map((row) => row.text),
    ['Corriger la faute dans le bandeau d’accueil'],
  );
  // No task, no dependency was added: the prerequisite verdict names dependencies the scenario already has.
  assert.equal(state.tasks, baseline.tasks);
  assert.equal(state.dependencies, baseline.dependencies);
});

test('--add-analyses replaces its own rows when run again, and leaves an analysis of the instance alone', () => {
  const { home, dataDir } = rebuiltBase();
  assert.equal(run(home, '--add-analyses').status, 0);
  const first = readAnalysisState(dataDir);
  // A real analysis waiting on a task the scenario does not touch: the instance's own, never removed nor counted.
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'));
  const touched = new Set(first.analyses.map((row) => row.task_id));
  const other = db
    .prepare('SELECT id FROM tasks')
    .all()
    .find((row) => !touched.has(row.id));
  db.prepare(
    `INSERT INTO task_analyses (id, task_id, "trigger", status, created_at) VALUES ('stray', ?, 'created', 'queued', ?)`,
  ).run(other.id, Date.now());
  db.close();
  const again = run(home, '--add-analyses');
  assert.equal(again.status, 0, again.stderr);
  const second = readAnalysisState(dataDir);
  assert.equal(second.analyses.length, first.analyses.length + 1);
  assert.equal(second.analyses.filter((row) => row.status === 'queued').length, 1);
  assert.equal(second.analyses.find((row) => row.status === 'queued').id, 'stray');
  assert.equal(second.subtasks, first.subtasks);
  assert.equal(second.questions.length, first.questions.length);
  assert.deepEqual(second.validated, first.validated);
});

test('--add-analyses refuses, writing nothing, while an analysis waits on a task it would rewrite', () => {
  const { home, dataDir } = rebuiltBase();
  assert.equal(run(home, '--add-analyses').status, 0);
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'));
  const analyzed = db.prepare('SELECT task_id FROM task_analyses LIMIT 1').get();
  db.prepare(
    `INSERT INTO task_analyses (id, task_id, "trigger", status, created_at) VALUES ('live', ?, 'manual', 'running', ?)`,
  ).run(analyzed.task_id, Date.now());
  db.close();
  const snapshot = readAnalysisState(dataDir);
  const blocked = run(home, '--add-analyses');
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /refus : une analyse attend ou tourne sur/);
  assert.deepEqual(readAnalysisState(dataDir), snapshot, 'nothing was written');
});

test('--add-analyses refuses a missing base, a foreign directory and the main data directory', () => {
  const home = scratchHome();
  const before = mainState(home);
  const missing = run(home, '--add-analyses');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /refus : .*pas une base de test/);
  assert.ok(!existsSync(join(home, '.cerebro-refonte')), 'nothing was created');
  const main = run(home, '--add-analyses', '--data-dir', join(home, '.cerebro'));
  assert.equal(main.status, 1);
  assert.match(main.stderr, /^\[refonte\] refus : .*instance principale/);
  assert.deepEqual(mainState(home), before);
});

test('[SPEC-DEV-5] --add-caps sets one session at a time, keeping the other settings of the file and of the projects', () => {
  const { home, dataDir } = rebuiltBase();
  const file = join(dataDir, 'scheduler.json');
  writeFileSync(file, '{"maxSessions":0,"quotaPercent":80,"suspended":true}\n');
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'));
  try {
    db.prepare('UPDATE projects SET planning_settings = ?').run(
      '{"window":{"start":"22:00","end":"06:00"},"parallel":3,"notifyOnFailure":false}',
    );
  } finally {
    db.close();
  }
  const before = mainState(home);
  const result = run(home, '--add-caps');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(mainState(home), before, 'the main data directory is untouched');
  assert.match(result.stdout, /1 session à la fois pour la machine/);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { maxSessions: 1, quotaPercent: 80, suspended: true });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!readdirSync(dataDir).some((name) => name.endsWith('.tmp')), 'no temporary file is left');
  assert.deepEqual(
    readPlanning(dataDir),
    SCENARIO.projects.map(() => 1),
  );
  const read = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    const settings = JSON.parse(read.prepare('SELECT planning_settings FROM projects LIMIT 1').get().planning_settings);
    assert.deepEqual(settings.window, { start: '22:00', end: '06:00' });
    assert.equal(settings.notifyOnFailure, false);
  } finally {
    read.close();
  }
  assert.equal(run(home, '--add-caps').status, 0, 'a second call changes nothing');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { maxSessions: 1, quotaPercent: 80, suspended: true });
});

test('[SPEC-DEV-5] --add-caps writes a file when there is none, and refuses an unreadable one without writing anything', () => {
  const { home, dataDir } = rebuiltBase();
  const file = join(dataDir, 'scheduler.json');
  rmSync(file);
  assert.equal(run(home, '--add-caps').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { maxSessions: 1 });

  for (const broken of ['{not json', '[1]', 'null']) {
    writeFileSync(file, broken);
    const db = new DatabaseSync(join(dataDir, 'cerebro.db'));
    try {
      db.prepare('UPDATE projects SET planning_settings = ?').run('{"parallel":3}');
    } finally {
      db.close();
    }
    const refused = run(home, '--add-caps');
    assert.equal(refused.status, 1, broken);
    assert.match(refused.stderr, /refus : scheduler\.json est illisible/);
    assert.equal(readFileSync(file, 'utf8'), broken, 'the file is left as it was');
    assert.deepEqual(
      readPlanning(dataDir),
      SCENARIO.projects.map(() => 3),
      'no project was changed',
    );
  }
});

test('--add-caps refuses a missing base, a foreign directory and the main data directory', () => {
  const home = scratchHome();
  const before = mainState(home);
  const missing = run(home, '--add-caps');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /refus : .*pas une base de test/);
  assert.ok(!existsSync(join(home, '.cerebro-refonte')), 'nothing was created');
  const main = run(home, '--add-caps', '--data-dir', join(home, '.cerebro'));
  assert.equal(main.status, 1);
  assert.match(main.stderr, /^\[refonte\] refus : .*instance principale/);
  assert.deepEqual(mainState(home), before);
});
