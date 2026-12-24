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
  COPY_SCENARIO,
  FOLDER_SCENARIO,
  MARKER,
  PIPELINE_SCENARIO,
  PLANNING_SCENARIO,
  SCENARIO,
  SESSION_PREFIX,
  SESSION_SCENARIO,
  TOPICS_SCENARIO,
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
    // [SPEC-DP-2] The two dependencies that leave their project: a Fournil task waits for one of Potager (so that the map of
    // Fournil has its lane « Autres projets »), a Potager task waits for one of Cadran.
    const links = db
      .prepare(
        `SELECT waiting.text AS waiting, waited.text AS waited, wp.name AS waiting_project, dp.name AS waited_project
         FROM task_dependencies d
         JOIN tasks waiting ON waiting.id = d.task_id JOIN projects wp ON wp.id = waiting.project_id
         JOIN tasks waited ON waited.id = d.depends_on_id JOIN projects dp ON dp.id = waited.project_id
         WHERE waiting.project_id != waited.project_id ORDER BY waiting.text`,
      )
      .all();
    assert.deepEqual(
      links.map((row) => ({ ...row })),
      [
        {
          waiting: 'Photos : import et recadrage',
          waited: 'Banque de photos des légumes, partagée avec d’autres projets',
          waiting_project: 'Fournil',
          waited_project: 'Potager',
        },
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
    addPlanning: false,
    addTopics: false,
    addCaps: false,
    addCopies: false,
  });
  assert.deepEqual(parseArguments([], home), {
    dataDir,
    port: 4318,
    yes: false,
    addSessions: false,
    addAnalyses: false,
    addPlanning: false,
    addTopics: false,
    addCaps: false,
    addCopies: false,
  });
  assert.equal(parseArguments(['--add-planning'], home).addPlanning, true);
  assert.equal(parseArguments(['--add-topics'], home).addTopics, true);
  assert.equal(parseArguments(['--add-caps'], home).addCaps, true);
  assert.equal(parseArguments(['--add-copies'], home).addCopies, true);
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
      notes: db.prepare("SELECT title, note FROM session_tasks WHERE note <> '' ORDER BY title").all(),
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
    for (const [title, status, note] of session.subtasks ?? []) {
      assert.ok(title.length > 0 && subtaskStatuses.includes(status), `${session.key}: subtask ${title}`);
      assert.ok(note === undefined || note.length > 0, `${session.key}: the note of ${title} is a line, or absent`);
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

test('--add-sessions gives each invented session a shared workspace, and its folder sources and changes', () => {
  const { home, dataDir } = rebuiltBase();
  assert.equal(run(home, '--add-sessions').status, 0);
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  let rows;
  try {
    rows = db.prepare('SELECT session_id, data FROM session_workspaces ORDER BY session_id').all();
  } finally {
    db.close();
  }
  assert.equal(rows.length, SESSION_SCENARIO.sessions.length, 'one workspace per invented session');
  for (const row of rows) {
    assert.ok(row.session_id.startsWith(SESSION_PREFIX));
    const workspace = JSON.parse(row.data);
    assert.equal(workspace.mode, 'shared');
    assert.ok(workspace.path.startsWith(`${join(dataDir, 'repos')}/`), `${workspace.path} is under repos/`);
  }
  const status = (name) => {
    const path = join(dataDir, 'repos', SCENARIO.projects.find((project) => project.name === name).slug);
    const commits = execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: path, encoding: 'utf8' }).trim();
    const changed = execFileSync('git', ['status', '--porcelain'], { cwd: path, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .sort();
    return { path, commits, changed };
  };
  const first = status('Fournil');
  assert.equal(first.commits, '2', 'the initial commit and the sources');
  assert.deepEqual(first.changed, [' M README.md', ' M src/panier.js', '?? src/livraison.js']);
  for (const file of Object.keys(FOLDER_SCENARIO.Fournil.sources)) assert.ok(existsSync(join(first.path, file)), file);
  // A second run puts the same changes back and commits nothing more.
  assert.equal(run(home, '--add-sessions').status, 0);
  assert.deepEqual(status('Fournil'), first);
  // A project without a scenario of its own keeps its single clean commit.
  assert.deepEqual(status('Potager').changed, []);
  assert.equal(status('Potager').commits, '1');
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
  assert.deepEqual(
    state.notes.map((row) => row.title),
    SESSION_SCENARIO.sessions
      .flatMap((session) => session.subtasks ?? [])
      .filter(([, , note]) => note !== undefined)
      .map(([title]) => title)
      .sort(),
    'the subtasks that have a note keep it',
  );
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

// [SPEC-UI-8] --add-copies: isolated working copies for the Git space, real worktrees lent to the invented sessions.
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const repositoryOf = (dataDir, name) =>
  join(dataDir, 'repos', SCENARIO.projects.find((project) => project.name === name).slug);

function readWorkspaces(dataDir) {
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    return new Map(
      db
        .prepare('SELECT session_id, data FROM session_workspaces ORDER BY session_id')
        .all()
        .map((row) => [row.session_id, JSON.parse(row.data)]),
    );
  } finally {
    db.close();
  }
}

test('[SPEC-UI-8] the working copies of the scenario name known sessions and projects, and the conflicting one is first', () => {
  const sessionKeys = new Set(SESSION_SCENARIO.sessions.map((session) => session.key));
  const projects = new Set(SCENARIO.projects.map((project) => project.name));
  const branches = COPY_SCENARIO.copies.map((spec) => spec.branch);
  assert.equal(new Set(branches).size, branches.length, 'unique branches');
  assert.equal(new Set(COPY_SCENARIO.copies.map((spec) => spec.session)).size, branches.length, 'one copy per session');
  for (const spec of COPY_SCENARIO.copies) {
    assert.ok(sessionKeys.has(spec.session), `${spec.branch}: the session exists`);
    assert.ok(projects.has(spec.project), `${spec.branch}: the project exists`);
    assert.ok(['sources', 'master'].includes(spec.from), `${spec.branch}: starts from the sources or master`);
    assert.ok((spec.commits?.length ?? 0) + Object.keys(spec.dirty ?? {}).length > 0, `${spec.branch}: has a change`);
  }
  assert.equal(COPY_SCENARIO.copies[0].from, 'sources', 'master moves after the first copy only');
  assert.equal(COPY_SCENARIO.copies.filter((spec) => spec.from === 'sources').length, 1);
  const conflicting = Object.keys(COPY_SCENARIO.copies[0].commits[0].files);
  assert.ok(
    conflicting.some((file) => file in COPY_SCENARIO.master.files),
    'the copy and master change one file',
  );
});

/**
 * The files in conflict when a branch of Fournil is merged into master, tried in a throwaway worktree:
 * `git merge-tree --write-tree` needs Git 2.38. A merge that fails without a conflict throws.
 */
function mergeConflicts(dataDir, branch) {
  const repository = repositoryOf(dataDir, 'Fournil');
  const path = join(dataDir, 'repos', 'merge-check');
  git(repository, 'worktree', 'add', '-q', '--detach', path, 'master');
  try {
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.test'];
    git(path, ...identity, 'merge', '-q', '--no-ff', '--no-commit', branch);
    return [];
  } catch (error) {
    const files = git(path, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
    if (files.length === 0) throw error;
    return files;
  } finally {
    git(repository, 'worktree', 'remove', '--force', path);
  }
}

test('[SPEC-UI-8] --add-copies lends isolated worktrees with commits, uncommitted files and one conflict', () => {
  const { home, dataDir } = rebuiltBase();
  assert.equal(run(home, '--add-sessions').status, 0);
  const shared = readWorkspaces(dataDir);
  const result = run(home, '--add-copies');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /7 copies isolées \(dont 1 en conflit avec master\)/);
  const workspaces = readWorkspaces(dataDir);
  // What the session kept of its first folder (its project, when it was made) stays; the other sessions are untouched.
  const lent = new Set(COPY_SCENARIO.copies.map((spec) => `${SESSION_PREFIX}${spec.session}`));
  for (const [id, workspace] of workspaces) {
    if (!lent.has(id)) assert.deepEqual(workspace, shared.get(id), `${id} is untouched`);
    else
      for (const key of [
        'sessionId',
        'projectId',
        'projectName',
        'projectRoot',
        'initialDirty',
        'baseline',
        'createdAt',
      ])
        assert.deepEqual(workspace[key], shared.get(id)[key], `${id}: ${key} is kept`);
  }
  const isolated = [...workspaces.values()].filter((workspace) => workspace.mode === 'isolated');
  assert.equal(isolated.length, COPY_SCENARIO.copies.length);
  assert.equal(workspaces.size, SESSION_SCENARIO.sessions.length, 'the other sessions keep their shared folder');
  for (const spec of COPY_SCENARIO.copies) {
    const workspace = workspaces.get(`${SESSION_PREFIX}${spec.session}`);
    assert.equal(workspace.branch, spec.branch);
    assert.equal(workspace.targetBranch, 'refs/heads/master');
    assert.equal(workspace.path, join(dataDir, 'repos', 'copies', spec.branch));
    assert.equal(workspace.source, repositoryOf(dataDir, spec.project));
    const base = git(workspace.path, 'merge-base', 'master', 'HEAD').trim();
    assert.equal(
      git(workspace.path, 'rev-list', '--count', `${base}..HEAD`).trim(),
      String(spec.commits?.length ?? 0),
      `${spec.branch}: its commits`,
    );
    const dirty = git(workspace.path, 'status', '--porcelain')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.slice(3))
      .sort();
    assert.deepEqual(dirty, Object.keys(spec.dirty ?? {}).sort(), `${spec.branch}: its uncommitted files`);
  }
  // Only the first copy cannot merge into master: master changed the file it changed.
  assert.deepEqual(mergeConflicts(dataDir, 'hydratation-pate'), ['src/index.js']);
  for (const name of ['retrait-creneaux', 'page-paiement', 'farines-locales', 'fiche-levain']) {
    assert.deepEqual(mergeConflicts(dataDir, name), [], name);
  }
  // The sample folder of the project keeps what --add-sessions wrote: only the file of master was committed.
  assert.match(
    git(repositoryOf(dataDir, 'Fournil'), 'show', 'master:src/index.js'),
    /^console\.log\("Fournil"\);\n\nexport function total/,
  );
  assert.deepEqual(git(repositoryOf(dataDir, 'Fournil'), 'status', '--porcelain').split('\n').filter(Boolean).sort(), [
    ' M README.md',
    ' M src/panier.js',
    '?? src/livraison.js',
  ]);
});

test('[SPEC-UI-8] --add-copies replaces its own copies, and master gets its extra commit once', () => {
  const { home, dataDir } = rebuiltBase();
  assert.equal(run(home, '--add-sessions').status, 0);
  assert.equal(run(home, '--add-copies').status, 0);
  const fournil = repositoryOf(dataDir, 'Fournil');
  const heads = git(fournil, 'rev-list', '--count', 'master').trim();
  assert.equal(heads, '3', 'the initial commit, the sources and the order total');
  const first = readWorkspaces(dataDir);
  const again = run(home, '--add-copies');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(git(fournil, 'rev-list', '--count', 'master').trim(), heads);
  assert.deepEqual(readWorkspaces(dataDir), first, 'the same rows, the same bases');
  const listed = git(fournil, 'worktree', 'list', '--porcelain');
  for (const spec of COPY_SCENARIO.copies.filter((candidate) => candidate.project === 'Fournil')) {
    assert.equal(listed.split(`branch refs/heads/${spec.branch}\n`).length, 2, `${spec.branch}: listed once`);
  }
  // --add-sessions puts the shared folders back, and --add-copies lends the copies again.
  assert.equal(run(home, '--add-sessions').status, 0);
  assert.equal([...readWorkspaces(dataDir).values()].filter((workspace) => workspace.mode === 'isolated').length, 0);
  assert.equal(run(home, '--add-copies').status, 0);
  const untimed = (rows) => [...rows].map(([id, workspace]) => [id, { ...workspace, createdAt: null }]);
  assert.deepEqual(untimed(readWorkspaces(dataDir)), untimed(first));
});

test('[SPEC-UI-8] --add-copies refuses, writing nothing, when the sessions or the sources are not there', () => {
  const { home, dataDir } = rebuiltBase();
  const before = readWorkspaces(dataDir);
  const noSessions = run(home, '--add-copies');
  assert.equal(noSessions.status, 1);
  assert.match(noSessions.stderr, /refus : .*n'a pas d'espace de travail : lancez --add-sessions/);
  assert.ok(!existsSync(join(dataDir, 'repos', 'copies')), 'no worktree was made');
  assert.deepEqual(readWorkspaces(dataDir), before);
  // Sessions without the sources of their folders: the repository has no « add the sources » commit.
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'));
  db.exec('DELETE FROM session_workspaces');
  db.close();
  assert.equal(run(home, '--add-sessions').status, 0);
  const fournil = repositoryOf(dataDir, 'Fournil');
  const sourcesCommit = git(fournil, 'log', '--format=%H', '--grep=^chore: add the sources$', '-1').trim();
  assert.equal(git(fournil, 'rev-parse', 'HEAD').trim(), sourcesCommit, 'the sources are the last commit');
  git(
    fournil,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.test',
    'commit',
    '--amend',
    '-q',
    '-m',
    'chore: other',
  );
  const noSources = run(home, '--add-copies');
  assert.equal(noSources.status, 1);
  assert.match(noSources.stderr, /refus : .*n'a pas les sources du scénario : lancez --add-sessions d'abord/);
  assert.ok(!existsSync(join(dataDir, 'repos', 'copies')), 'no worktree was made without the sources');
  rmSync(join(fournil, '.git'), { recursive: true, force: true });
  const noRepository = run(home, '--add-copies');
  assert.equal(noRepository.status, 1);
  assert.match(noRepository.stderr, /refus : .*n'est pas un dépôt/);
  assert.ok(!existsSync(join(dataDir, 'repos', 'copies')));
});

test('--add-copies refuses a missing base, a foreign directory and the main data directory', () => {
  const home = scratchHome();
  const before = mainState(home);
  const missing = run(home, '--add-copies');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /refus : .*pas une base de test/);
  assert.ok(!existsSync(join(home, '.cerebro-refonte')), 'nothing was created');
  const main = run(home, '--add-copies', '--data-dir', join(home, '.cerebro'));
  assert.equal(main.status, 1);
  assert.match(main.stderr, /^\[refonte\] refus : .*instance principale/);
  const foreign = join(home, 'documents');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'thesis.txt'), 'not a test base');
  const other = run(home, '--add-copies', '--data-dir', foreign);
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

// [SPEC-AG-11] --add-planning and [SPEC-TP-12] --add-topics: rows only, added to a base whose launches are held.
function heldBase({ sessions = true } = {}) {
  const base = rebuiltBase();
  if (sessions) assert.equal(run(base.home, '--add-sessions').status, 0);
  writeFileSync(join(base.dataDir, 'scheduler.json'), '{"maxSessions":0,"suspended":true}\n');
  writeFileSync(join(base.dataDir, 'topics.json'), '{"held":true}\n');
  return base;
}

function readPlanningState(dataDir) {
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    return {
      items: db.prepare('SELECT * FROM scheduled_items ORDER BY created_at, rowid').all(),
      runs: db.prepare('SELECT * FROM scheduled_runs ORDER BY due_at, rowid').all(),
      commands: db
        .prepare('SELECT data FROM project_commands')
        .all()
        .map((row) => JSON.parse(row.data)),
      tasks: db.prepare('SELECT id, text, execution FROM tasks ORDER BY text').all(),
      sessions: count(db, 'sessions'),
    };
  } finally {
    db.close();
  }
}

test('[SPEC-AG-11] the planned items of the scenario name what the base has, and only templates carry a history', () => {
  const keys = PLANNING_SCENARIO.items.map((item) => item.key);
  assert.equal(new Set(keys).size, keys.length);
  const commands = new Map(PLANNING_SCENARIO.commands.map((command) => [command.key, command]));
  assert.equal(commands.size, PLANNING_SCENARIO.commands.length);
  const projectOf = (name) => SCENARIO.projects.find((project) => project.name === name);
  for (const command of commands.values()) assert.ok(projectOf(command.project), command.key);
  const sessions = new Map(SESSION_SCENARIO.sessions.map((session) => [session.key, session]));
  for (const item of PLANNING_SCENARIO.items) {
    if (item.kind === 'template') assert.ok(projectOf(item.project), item.key);
    else if (item.command !== undefined) assert.ok(commands.has(item.command), item.key);
    else if (item.kind === 'task')
      assert.ok(
        projectOf(item.project)?.tasks.some((task) => task.key === item.task),
        item.key,
      );
    else
      assert.ok(
        projectOf(item.project)?.epics.some((epic) => epic.key === item.epic),
        item.key,
      );
    if (item.kind !== 'template') assert.equal(item.recurrence.kind, 'once', `${item.key}: planned once`);
    if (item.history !== undefined) {
      assert.equal(item.kind, 'template', item.key);
      assert.notEqual(item.recurrence.kind, 'once', `${item.key}: a once item has no earlier occurrence`);
    }
    if (item.session !== undefined) {
      assert.equal(sessions.get(item.session)?.project, item.project, `${item.key}: a session of the same project`);
      assert.ok(['template', 'epic'].includes(item.kind), item.key);
    }
  }
  // The three kinds, a failure, a missed run, a skipped one and a command task: what the screens must show.
  assert.deepEqual([...new Set(PLANNING_SCENARIO.items.map((item) => item.kind))].sort(), ['epic', 'task', 'template']);
  const history = PLANNING_SCENARIO.items.flatMap((item) => item.history ?? []);
  for (const status of ['succeeded', 'failed', 'missed', 'skipped']) assert.ok(history.includes(status), status);
  assert.ok(PLANNING_SCENARIO.items.some((item) => item.command !== undefined));
});

test('[SPEC-AG-11] --add-planning refuses, writing nothing, unless the launches are held', () => {
  const { home, dataDir } = heldBase();
  const file = join(dataDir, 'scheduler.json');
  const snapshot = readPlanningState(dataDir);
  for (const content of [
    '{"maxSessions":1}',
    '{"maxSessions":0,"suspended":false}',
    '{"maxSessions":0}',
    '{"suspended":"true"}',
  ]) {
    writeFileSync(file, content);
    const refused = run(home, '--add-planning');
    assert.equal(refused.status, 1, content);
    assert.match(refused.stderr, /refus : le lancement automatique n'est pas suspendu/, content);
    assert.match(refused.stderr, /scripts\/hold-launches\.mjs/);
    assert.deepEqual(readPlanningState(dataDir), snapshot, `${content}: nothing was written`);
  }
  rmSync(file);
  assert.equal(run(home, '--add-planning').status, 1, 'no scheduler.json: nothing says it is held');
  for (const broken of ['{not json', '[1]', 'null']) {
    writeFileSync(file, broken);
    const refused = run(home, '--add-planning');
    assert.equal(refused.status, 1, broken);
    assert.match(refused.stderr, /refus : scheduler\.json est illisible/);
    assert.deepEqual(readPlanningState(dataDir), snapshot, `${broken}: nothing was written`);
  }
});

test('[SPEC-AG-11] --add-planning writes every kind of item, enabled, with the runs they had and nothing that starts', () => {
  const { home, dataDir } = heldBase();
  const before = mainState(home);
  const baseline = readPlanningState(dataDir);
  assert.equal(baseline.items.length, 0);
  const now = Date.now();
  const result = run(home, '--add-planning');
  const after = Date.now();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(mainState(home), before, 'the main data directory is untouched');
  assert.ok(!result.stdout.includes('ics-secret-sentinel'));
  assert.match(result.stdout, /8 éléments \(4 modèles, 3 tâches dont 2 commandes, 1 epic\), 7 exécutions passées/);
  assert.deepEqual(
    JSON.parse(readFileSync(join(dataDir, 'scheduler.json'), 'utf8')),
    { maxSessions: 0, suspended: true },
    'the hold is left as it was',
  );

  const state = readPlanningState(dataDir);
  assert.equal(state.items.length, PLANNING_SCENARIO.items.length);
  for (const kind of ['template', 'task', 'epic']) {
    assert.equal(
      state.items.filter((item) => item.kind === kind).length,
      PLANNING_SCENARIO.items.filter((item) => item.kind === kind).length,
      kind,
    );
  }
  assert.ok(state.items.every((item) => item.enabled === 1));
  for (const item of state.items) {
    const recurrence = JSON.parse(item.recurrence);
    // A task and an epic keep their own title; a once item is planned after now.
    if (item.kind !== 'template') assert.deepEqual([item.title, item.instructions], ['', '']);
    if (recurrence.kind === 'once') assert.ok(recurrence.at > now, `${item.title || item.kind}: planned in the future`);
  }
  // Each once item is at the day and the hour of the scenario, to the minute, or that many hours from the run.
  const onceItems = PLANNING_SCENARIO.items.filter((spec) => spec.recurrence.kind === 'once');
  const plannedAt = state.items
    .map((item) => JSON.parse(item.recurrence))
    .filter((recurrence) => recurrence.kind === 'once')
    .map((recurrence) => recurrence.at)
    .sort((a, b) => a - b);
  const expectedAt = onceItems.map((spec) => {
    if (spec.recurrence.at.inHours !== undefined) return now + spec.recurrence.at.inHours * 3_600_000;
    const date = new Date(now);
    date.setDate(date.getDate() + spec.recurrence.at.day);
    const [hour, minute] = spec.recurrence.at.time.split(':').map(Number);
    return date.setHours(hour, minute, 0, 0);
  });
  assert.equal(plannedAt.length, expectedAt.length);
  expectedAt.sort((a, b) => a - b);
  plannedAt.forEach((at, index) => {
    assert.ok(Math.abs(at - expectedAt[index]) <= after - now + 1, `once item ${index} at ${new Date(at)}`);
  });
  assert.deepEqual(
    state.items.filter((item) => item.kind === 'epic').map((item) => JSON.parse(item.execution)),
    [{ type: 'imposed-session', sessionId: `${SESSION_PREFIX}levain` }],
  );
  assert.deepEqual(
    state.items.filter((item) => item.kind === 'task').map((item) => JSON.parse(item.execution)),
    [{ type: 'backlog' }, { type: 'backlog' }, { type: 'backlog' }],
  );
  // The weekly template is given to a session of its project; the others open a new one.
  const weekly = state.items.find((item) => item.title === 'Point hebdomadaire des semis');
  assert.deepEqual(JSON.parse(weekly.execution), { type: 'imposed-session', sessionId: `${SESSION_PREFIX}planches` });
  const certificate = state.items.find((item) => item.title === 'Renouveler le certificat du site');
  assert.deepEqual(JSON.parse(certificate.execution), {
    type: 'new-session',
    agent: 'claude',
    model: 'haiku',
    effort: 'low',
  });

  // Two command tasks, each on a command of its project that only exits 0.
  assert.equal(state.commands.length, 2);
  for (const command of state.commands) {
    assert.equal(command.executable, '/usr/bin/true');
    assert.deepEqual(command.args, []);
    assert.equal(command.cwd, '.');
    assert.equal(command.timeoutSeconds, 60);
  }
  const commandTasks = state.tasks.filter((task) => JSON.parse(task.execution).type === 'command');
  assert.equal(commandTasks.length, 2);
  for (const task of commandTasks) assert.equal(JSON.parse(task.execution).completion, 'exit-zero');
  assert.deepEqual(
    commandTasks.map((task) => JSON.parse(task.execution).commandId).sort(),
    state.commands.map((command) => command.id).sort(),
  );
  assert.equal(state.tasks.length, baseline.tasks.length + 2, 'the command tasks are the only tasks added');
  assert.equal(state.sessions, baseline.sessions, 'no session was added');

  // The runs of the past: closed, one per occurrence, none waiting nor running.
  const byStatus = (status) => state.runs.filter((entry) => entry.status === status).length;
  assert.deepEqual([byStatus('succeeded'), byStatus('failed'), byStatus('missed'), byStatus('skipped')], [4, 1, 1, 1]);
  assert.equal(state.runs.length, 7);
  const createdAt = new Map(state.items.map((item) => [item.id, item.created_at]));
  for (const entry of state.runs) {
    assert.ok(entry.due_at < now, 'a run of the past');
    assert.ok(entry.due_at > createdAt.get(entry.item_id), 'the item existed before its runs');
    assert.equal(entry.original_due_at, entry.due_at);
    assert.equal(entry.session_id, null);
    const started = ['succeeded', 'failed'].includes(entry.status);
    assert.equal(entry.started_at, started ? entry.due_at + 2_000 : null, entry.status);
    assert.equal(entry.finished_at, started ? entry.due_at + 360_000 : entry.due_at, entry.status);
    assert.equal(entry.summary === null, entry.status !== 'succeeded', entry.status);
    assert.equal(entry.reason === null, ['succeeded', 'skipped'].includes(entry.status), entry.status);
  }
  const daily = state.items.find((item) => item.title === 'Relire les commandes du matin');
  const dailyRuns = state.runs.filter((entry) => entry.item_id === daily.id);
  assert.deepEqual(
    dailyRuns.map((entry) => entry.status),
    ['succeeded', 'succeeded', 'failed', 'succeeded', 'missed'],
    'the latest occurrence last',
  );
  assert.match(dailyRuns[2].reason, /code 1/);
  const hours = dailyRuns.map((entry) => new Date(entry.due_at).getHours() * 60 + new Date(entry.due_at).getMinutes());
  assert.deepEqual([...new Set(hours)], [8 * 60 + 30], 'every occurrence is at the hour of the recurrence');
  assert.ok(dailyRuns.at(-1).due_at > now - 2 * 86_400_000, 'the last one is the latest occurrence before now');
});

test('[SPEC-AG-11] --add-planning replaces its own items, and leaves an item of the instance alone', () => {
  const { home, dataDir } = heldBase();
  assert.equal(run(home, '--add-planning').status, 0);
  const first = readPlanningState(dataDir);
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'));
  try {
    const project = db.prepare('SELECT id FROM projects LIMIT 1').get();
    const other = db.prepare(`SELECT id FROM projects WHERE name = 'Cadran'`).get();
    const insert = db.prepare(
      `INSERT INTO scheduled_items (id, kind, project_id, title, instructions, recurrence, execution, guards, enabled, created_at, updated_at)
       VALUES (?, 'template', ?, ?, 'Penser à tout.', '{"kind":"daily","time":"07:00","end":null}', '{"type":"new-session"}', '{}', 1, 1, 1)`,
    );
    insert.run('mine', project.id, 'Mon rappel');
    // The title of an item of the scenario, in another project: not the same item.
    insert.run('twin', other.id, 'Relire les commandes du matin');
    // A command of the instance, on the project of a command of the scenario: kept.
    db.prepare('INSERT INTO project_commands VALUES (?, ?, ?)').run(
      'my-command',
      project.id,
      JSON.stringify({
        id: 'my-command',
        projectId: project.id,
        name: 'Ma commande',
        executable: 'true',
        args: [],
        cwd: '.',
        timeoutSeconds: 5,
      }),
    );
  } finally {
    db.close();
  }
  const again = run(home, '--add-planning');
  assert.equal(again.status, 0, again.stderr);
  const second = readPlanningState(dataDir);
  assert.equal(second.items.length, first.items.length + 2);
  assert.ok(second.items.some((item) => item.id === 'mine'));
  assert.ok(second.items.some((item) => item.id === 'twin'));
  assert.equal(second.runs.length, first.runs.length);
  assert.equal(second.commands.length, 3);
  assert.ok(second.commands.some((command) => command.id === 'my-command'));
  assert.equal(second.tasks.length, first.tasks.length, 'the command tasks were replaced, not added again');
  assert.deepEqual(
    second.items
      .filter((item) => !['mine', 'twin'].includes(item.id))
      .map((item) => item.title)
      .sort(),
    first.items.map((item) => item.title).sort(),
  );
});

test('[SPEC-AG-11] --add-planning refuses, writing nothing, when the sessions it plans are not there', () => {
  const { home, dataDir } = heldBase({ sessions: false });
  const snapshot = readPlanningState(dataDir);
  const refused = run(home, '--add-planning');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /refus : .*demo-planches.* lancez d'abord --add-sessions/);
  assert.deepEqual(readPlanningState(dataDir), snapshot, 'the command tasks written before were rolled back');
});

test('--add-planning refuses a missing base, a foreign directory and the main data directory', () => {
  const home = scratchHome();
  const before = mainState(home);
  const missing = run(home, '--add-planning');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /refus : .*pas une base de test/);
  assert.ok(!existsSync(join(home, '.cerebro-refonte')), 'nothing was created');
  const main = run(home, '--add-planning', '--data-dir', join(home, '.cerebro'));
  assert.equal(main.status, 1);
  assert.match(main.stderr, /^\[refonte\] refus : .*instance principale/);
  assert.deepEqual(mainState(home), before);
});

function readTopicsState(dataDir) {
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'), { readOnly: true });
  try {
    return {
      topics: db.prepare('SELECT * FROM topics ORDER BY created_at, rowid').all(),
      sources: db.prepare('SELECT * FROM topic_sources ORDER BY topic_id, kind, ref').all(),
      items: db.prepare('SELECT * FROM topic_items ORDER BY occurred_at, rowid').all(),
      syntheses: db.prepare('SELECT * FROM topic_syntheses ORDER BY created_at, rowid').all(),
      proposals: db.prepare('SELECT * FROM topic_proposals').all(),
      lots: db.prepare('SELECT * FROM topic_lots ORDER BY id').all(),
      notes: db.prepare('SELECT * FROM meeting_notes ORDER BY start').all(),
      subscriptions: db.prepare('SELECT * FROM topic_subscriptions ORDER BY topic_id').all(),
      sessions: count(db, 'sessions'),
    };
  } finally {
    db.close();
  }
}

test('[SPEC-TP-12] the topics of the scenario are consistent: known topics, sessions and contributions', () => {
  const topics = new Set(TOPICS_SCENARIO.topics.map((topic) => topic.key));
  assert.equal(topics.size, TOPICS_SCENARIO.topics.length);
  const items = new Set(TOPICS_SCENARIO.items.map((item) => item.key));
  assert.equal(items.size, TOPICS_SCENARIO.items.length);
  const projects = new Set(SCENARIO.projects.map((project) => project.name));
  for (const topic of TOPICS_SCENARIO.topics)
    assert.ok(topic.project === null || projects.has(topic.project), topic.key);
  for (const item of TOPICS_SCENARIO.items) {
    assert.ok(item.topic === undefined || topics.has(item.topic), item.key);
    if (item.topic === undefined) assert.equal(item.mode, undefined, `${item.key}: waiting items join no topic`);
    else assert.ok(item.mode !== undefined, `${item.key}: how it joined`);
  }
  for (const synthesis of TOPICS_SCENARIO.syntheses) {
    assert.ok(topics.has(synthesis.topic));
    for (const key of [...synthesis.read, ...synthesis.decisions.flatMap((decision) => decision.items)])
      assert.equal(TOPICS_SCENARIO.items.find((item) => item.key === key)?.topic, synthesis.topic, key);
  }
  const sessions = new Set(SESSION_SCENARIO.sessions.map((session) => session.key));
  for (const subscription of TOPICS_SCENARIO.subscriptions) {
    assert.ok(topics.has(subscription.topic) && sessions.has(subscription.session));
    assert.ok(subscription.received <= TOPICS_SCENARIO.syntheses.filter((s) => s.topic === subscription.topic).length);
  }
  // What the screens must show: an archived topic, one not followed, one of no project, a failed batch, a waiting item.
  assert.ok(TOPICS_SCENARIO.topics.some((topic) => topic.archived));
  assert.ok(TOPICS_SCENARIO.topics.some((topic) => topic.followed === false));
  assert.ok(TOPICS_SCENARIO.topics.some((topic) => topic.project === null));
  assert.ok(TOPICS_SCENARIO.lots.some((lot) => lot.failed !== undefined));
  assert.ok(TOPICS_SCENARIO.items.some((item) => item.topic === undefined));
  const sources = new Set(TOPICS_SCENARIO.items.map((item) => item.source));
  for (const source of ['slack', 'ci', 'prompt', 'turn', 'meeting', 'file']) assert.ok(sources.has(source), source);
});

test('[SPEC-TP-12] --add-topics refuses, writing nothing, unless the batches are held', () => {
  const { home, dataDir } = heldBase();
  const file = join(dataDir, 'topics.json');
  const snapshot = readTopicsState(dataDir);
  for (const content of ['{}', '{"held":false}', '{"held":"true"}']) {
    writeFileSync(file, content);
    const refused = run(home, '--add-topics');
    assert.equal(refused.status, 1, content);
    assert.match(refused.stderr, /refus : les lots de topics ne sont pas retenus/, content);
    assert.deepEqual(readTopicsState(dataDir), snapshot, `${content}: nothing was written`);
  }
  rmSync(file);
  assert.equal(run(home, '--add-topics').status, 1, 'no topics.json: nothing says they are held');
  for (const broken of ['{not json', '[1]', 'null']) {
    writeFileSync(file, broken);
    const refused = run(home, '--add-topics');
    assert.equal(refused.status, 1, broken);
    assert.match(refused.stderr, /refus : topics\.json est illisible/);
    assert.deepEqual(readTopicsState(dataDir), snapshot, `${broken}: nothing was written`);
  }
});

test('[SPEC-TP-12] --add-topics writes the topics, their contributions and what hangs on them, calling no agent', () => {
  const { home, dataDir } = heldBase();
  const before = mainState(home);
  const baseline = readTopicsState(dataDir);
  assert.equal(baseline.topics.length, 0);
  const now = Date.now();
  const result = run(home, '--add-topics');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(mainState(home), before, 'the main data directory is untouched');
  assert.match(
    result.stdout,
    /6 topics, 16 contributions, 3 synthèses, 1 proposition, 3 lots, 2 notes de réunion, 2 abonnements/,
  );
  assert.equal(readFileSync(join(dataDir, 'topics.json'), 'utf8'), '{"held":true}\n', 'the hold is left as it was');

  const state = readTopicsState(dataDir);
  assert.equal(state.topics.length, 6);
  assert.deepEqual(
    state.topics.filter((topic) => topic.status === 'archived').map((topic) => topic.title),
    ['Ancien chantier du site vitrine'],
  );
  assert.deepEqual(
    state.topics.filter((topic) => topic.followed === 0).map((topic) => topic.title),
    ['Changement de fuseau horaire en voyage'],
  );
  assert.equal(state.topics.filter((topic) => topic.project_id === null).length, 1);
  assert.equal(state.items.length, TOPICS_SCENARIO.items.length);
  assert.deepEqual([...new Set(state.items.map((item) => item.source))].sort(), [
    'ci',
    'file',
    'meeting',
    'prompt',
    'slack',
    'turn',
  ]);
  assert.ok(state.items.every((item) => item.source_ref.startsWith('demo-')));
  const waiting = state.items.filter((item) => item.topic_id === null);
  assert.equal(waiting.length, 3);
  assert.ok(waiting.every((item) => item.attach_mode === null));
  assert.equal(waiting.filter((item) => item.nearest_topic_id !== null).length, 1);
  assert.ok(state.items.filter((item) => item.topic_id !== null).every((item) => item.attach_mode !== null));
  assert.equal(state.sources.length, 4);
  assert.deepEqual(state.sources.map((source) => source.kind).sort(), ['branch', 'file', 'meeting', 'slack']);
  // Two versions of one synthesis; the contributions that came after the last one stay unread.
  const orders = state.topics.find((topic) => topic.title.startsWith('Commandes en ligne'));
  const versions = state.syntheses.filter((row) => row.topic_id === orders.id).map((row) => row.version);
  assert.deepEqual(versions, [1, 2]);
  const unread = state.items.filter((item) => item.topic_id === orders.id && item.synthesized === 0);
  // The meeting contribution carries the key of its event as its reference.
  assert.deepEqual(unread.map((item) => item.source_ref).sort(), ['demo-c6', 'demo-revue-hebdo']);
  // The topic of the orders: its description, keywords and age, when it was last read, who wrote what, where.
  assert.deepEqual(JSON.parse(orders.keywords), ['commande', 'retrait', 'créneau']);
  assert.match(orders.description, /créneau de retrait/);
  assert.ok(orders.created_at < now - 29 * 86_400_000);
  assert.ok(Math.abs(orders.seen_at - (now - 24 * 3_600_000)) < 60_000);
  assert.equal(orders.followed, 1);
  assert.notEqual(orders.project_id, null);
  const byRef = new Map(state.items.map((item) => [item.source_ref, item]));
  assert.equal(byRef.get('demo-c1').author, 'Camille');
  assert.equal(byRef.get('demo-c1').url, 'https://chat.example.test/archives/C1/p1');
  assert.equal(byRef.get('demo-c1').attach_mode, 'thread');
  assert.equal(byRef.get('demo-c1').project_id, orders.project_id);
  assert.equal(byRef.get('demo-c2').author, null);
  assert.ok(Math.abs(byRef.get('demo-c1').occurred_at - (now - 96 * 3_600_000)) < 60_000);
  assert.equal(byRef.get('demo-o2').nearest_topic_id, orders.id);
  assert.equal(byRef.get('demo-o2').nearest_score, 0.52);
  assert.notEqual(byRef.get('demo-o1').project_id, null);
  assert.equal(byRef.get('demo-o3').project_id, null);
  const synthesisOf = (version) => state.syntheses.find((row) => row.topic_id === orders.id && row.version === version);
  const first = JSON.parse(synthesisOf(1).content);
  const second = JSON.parse(synthesisOf(2).content);
  const sizes = (synthesis) => [
    synthesis.decisions.length,
    synthesis.facts.length,
    synthesis.questions.length,
    synthesis.actions.length,
  ];
  assert.deepEqual(sizes(first), [1, 0, 1, 0]);
  assert.deepEqual(sizes(second), [2, 1, 2, 2]);
  assert.deepEqual(second.decisions[1].itemIds, [byRef.get('demo-c2').id, byRef.get('demo-c3').id]);
  assert.deepEqual(second.facts[0].itemIds, [byRef.get('demo-c4').id]);
  assert.equal(JSON.parse(synthesisOf(1).added).length, 0);
  assert.equal(JSON.parse(synthesisOf(2).added).length, 2);
  assert.ok(Math.abs(synthesisOf(1).created_at - (now - 48 * 3_600_000)) < 60_000);
  assert.ok(Math.abs(synthesisOf(2).created_at - (now - 3_600_000)) < 60_000);
  assert.equal(synthesisOf(2).contributions, 4);
  assert.equal(state.proposals.length, 1);
  assert.equal(state.proposals[0].status, 'open');
  assert.equal(state.proposals[0].score, 0.8);
  assert.notEqual(state.proposals[0].project_id, null);
  assert.deepEqual(JSON.parse(state.proposals[0].item_ids), [byRef.get('demo-o2').id]);
  assert.deepEqual(
    state.lots.map((lot) => [lot.error, lot.finished_at - lot.started_at]),
    [
      [null, 1234],
      [null, 1234],
      ['quota atteint', 1234],
    ],
  );
  assert.deepEqual(
    state.lots.map((lot) => [lot.items, lot.by_rule, lot.classified, lot.unclassified, lot.proposals]),
    [
      [5, 3, 2, 0, 0],
      [4, 0, 1, 3, 1],
      [0, 0, 0, 0, 0],
    ],
  );
  assert.equal(state.notes.length, 2);
  assert.ok(state.notes.every((note) => note.event_key.startsWith('demo-')));
  assert.ok(state.notes.every((note) => note.start < now && note.text !== ''));
  assert.deepEqual(state.subscriptions.map((row) => [row.session_id, row.last_version]).sort(), [
    [`${SESSION_PREFIX}levain`, 1],
    [`${SESSION_PREFIX}planches`, 1],
  ]);
  assert.equal(state.sessions, baseline.sessions, 'no session was added');
});

test('[SPEC-TP-12] --add-topics replaces its own rows, and leaves a topic, a batch and a note of the instance alone', () => {
  const { home, dataDir } = heldBase();
  assert.equal(run(home, '--add-topics').status, 0);
  const first = readTopicsState(dataDir);
  const db = new DatabaseSync(join(dataDir, 'cerebro.db'));
  try {
    db.prepare(
      `INSERT INTO topics (id, slug, title, created_at, updated_at) VALUES ('mine', 'mon-topic', 'Mon topic', 1, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO topic_items (id, source, source_ref, text, occurred_at, collected_at, topic_id, attach_mode) VALUES ('my-item', 'slack', 'C9:1', 'À moi.', 1, 1, 'mine', 'manual')`,
    ).run();
    // The same title as a topic of the scenario, in another project: not the same topic.
    const other = db.prepare(`SELECT id FROM projects WHERE name = 'Cadran'`).get();
    db.prepare(
      `INSERT INTO topics (id, slug, project_id, title, created_at, updated_at) VALUES ('twin', 'calendrier-des-semis-2', ?, 'Calendrier des semis', 1, 1)`,
    ).run(other.id);
    // A waiting contribution of the scenario that the owner has since put into a topic of his own, and a note he edited.
    db.prepare(`UPDATE topic_items SET topic_id = 'mine', attach_mode = 'manual' WHERE source_ref = 'demo-o1'`).run();
    db.prepare(`UPDATE meeting_notes SET text = 'Modifiée' WHERE event_key = 'demo-point-livraison'`).run();
    db.prepare('INSERT INTO topic_lots (started_at, finished_at, items) VALUES (10, 2000, 1)').run();
    db.prepare(
      `INSERT INTO meeting_notes (id, event_key, title, start, text, created_at, updated_at) VALUES ('n', 'real-1', 'Réunion', 1, 'Note', 1, 1)`,
    ).run();
  } finally {
    db.close();
  }
  const again = run(home, '--add-topics');
  assert.equal(again.status, 0, again.stderr);
  const second = readTopicsState(dataDir);
  assert.equal(second.topics.length, first.topics.length + 2);
  assert.ok(second.topics.some((topic) => topic.id === 'twin'));
  assert.equal(second.items.length, first.items.length + 1);
  const waiting = second.items.find((item) => item.source_ref === 'demo-o1');
  assert.equal(waiting.topic_id, null, 'the scenario puts its waiting contribution back where it was');
  assert.equal(
    second.notes.find((note) => note.event_key === 'demo-point-livraison').text,
    first.notes.find((note) => note.event_key === 'demo-point-livraison').text,
    'the note is written again',
  );
  assert.equal(second.lots.length, first.lots.length + 1);
  assert.equal(second.notes.length, first.notes.length + 1);
  assert.equal(second.syntheses.length, first.syntheses.length);
  assert.equal(second.proposals.length, first.proposals.length);
  assert.equal(second.subscriptions.length, first.subscriptions.length);
  assert.equal(second.sources.length, first.sources.length);
  assert.ok(second.topics.some((topic) => topic.id === 'mine'));
});

test('[SPEC-TP-12] --add-topics refuses, writing nothing, when the sessions it subscribes are not there', () => {
  const { home, dataDir } = heldBase({ sessions: false });
  const snapshot = readTopicsState(dataDir);
  const refused = run(home, '--add-topics');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /refus : .*demo-levain.* lancez d'abord --add-sessions/);
  assert.deepEqual(readTopicsState(dataDir), snapshot, 'everything written before was rolled back');
});

test('--add-topics refuses a missing base, a foreign directory and the main data directory', () => {
  const home = scratchHome();
  const before = mainState(home);
  const missing = run(home, '--add-topics');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /refus : .*pas une base de test/);
  assert.ok(!existsSync(join(home, '.cerebro-refonte')), 'nothing was created');
  const main = run(home, '--add-topics', '--data-dir', join(home, '.cerebro'));
  assert.equal(main.status, 1);
  assert.match(main.stderr, /^\[refonte\] refus : .*instance principale/);
  assert.deepEqual(mainState(home), before);
});
