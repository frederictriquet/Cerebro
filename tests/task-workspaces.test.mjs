import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-WS-2] [SPEC-PL-7] The copy of a task launched by the scheduler: made for the first sub-task whatever the mode
// of the project, joined by the next ones, committed and merged when the task ends, kept while a run of it is open.
const root = mkdtempSync(join(tmpdir(), 'cerebro-task-workspaces-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
(await import('../server/config.ts')).ensureDataDirs();
const { CerebroDatabase } = await import('../server/db.ts');
const { createWorkspace, createWorkspaceInContext, sessionProvenance, sessionWorkspaces, PROJECT_CHANGED } =
  await import('../server/provenance.ts');
const { readCopyChanges, readCopyDiff } = await import('../server/worktree-changes.ts');
const { WorktreeManager, rememberWorktree } = await import('../server/worktrees.ts');
const { AutomaticCommits } = await import('../server/automatic-commits.ts');
const { automaticCommitContexts } = await import('../server/automatic-commit-routes.ts');
const { createServices } = await import('../server/services.ts');
const { ConflictSessions } = await import('../server/conflict-sessions.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { TaskWorkspaces, retryWhileProjectChanges } = await import('../server/task-workspaces.ts');
const { holdOf, integrationsToSettle } = await import('../web/src/integrations/integration-model.ts');
const { parsePendingIntegrations } = await import('../shared/worktrees.ts');

const git = (path, ...args) =>
  execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
after(() => rmSync(root, { recursive: true, force: true }));

async function fixture({ mode = 'shared', history = true } = {}) {
  const directory = mkdtempSync(join(root, 'case-'));
  const repo = join(directory, 'source');
  mkdirSync(repo);
  if (history) {
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'file'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'base');
  } else writeFileSync(join(repo, 'file'), 'base\n');
  const db = new CerebroDatabase(join(directory, 'db.sqlite'));
  const project = db.createProject('Projet', repo, mode);
  const services = createServices(db);
  const worktrees = new WorktreeManager(db, services);
  const commits = new AutomaticCommits(db, services);
  commits.proposeCommits = async (input) => ({
    commits: [{ message: 'feat: the work of the task', paths: input.files.map((file) => file.path) }],
  });
  const workspaces = new TaskWorkspaces(worktrees, commits, automaticCommitContexts(db, worktrees, services));
  const task = db.createTask(project.id, 'Une tâche', null);
  const session = (fields = {}) => {
    const id = randomUUID();
    db.createSession(
      {
        id,
        projectId: project.id,
        agent: 'codex',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Sous-tâche',
        status: 'exited',
        agentSessionId: 'fake',
        ...fields,
      },
      'token',
    );
    return id;
  };
  const openRun = (status = 'active') =>
    db.connection
      .prepare('INSERT INTO task_runs (id, task_id, status, started_at, updated_at) VALUES (?, ?, ?, 1, 1)')
      .run(randomUUID(), task.id, status);
  const closeRuns = () => db.connection.prepare("UPDATE task_runs SET status = 'done' WHERE task_id = ?").run(task.id);
  return { directory, repo, db, project, services, worktrees, commits, workspaces, task, session, openRun, closeRuns };
}

test('a task started alone gets a copy of its own in a project that works in its folder', async () => {
  const f = await fixture({ mode: 'shared' });
  const plain = await createWorkspace(f.db, f.session(), f.project);
  assert.equal(plain.mode, 'shared', 'a session opened by hand follows the project');
  assert.equal(f.workspaces.launchOptions(f.task.id).isolateForTask, f.task.id, 'no copy yet: the first one makes it');

  const first = f.session();
  const copy = await createWorkspace(f.db, first, f.project, f.workspaces.launchOptions(f.task.id));
  assert.equal(copy.mode, 'isolated');
  assert.equal(copy.taskId, f.task.id);
  assert.notEqual(copy.path, f.repo);
  assert.equal(copy.branch, `cerebro/session-${first}`);
  // The copy is in the inventory with its task, and the folder of the project is untouched.
  await (await import('../server/worktrees.ts')).rememberWorktree(f.db, copy).catch(() => {});
  const record = f.worktrees.taskCopy(f.task.id);
  assert.equal(record.taskId, f.task.id);
  assert.equal(record.sessionId, first);
  assert.equal(git(f.repo, 'status', '--porcelain'), '');
  assert.equal(f.worktrees.taskCopy('another-task'), null);
});

test('the next sub-tasks join the copy and start from the code the previous one left', async () => {
  const f = await fixture({ mode: 'isolated' });
  const first = f.session();
  const copy = await createWorkspace(f.db, first, f.project, f.workspaces.launchOptions(f.task.id));
  writeFileSync(join(copy.path, 'step-1'), 'left by the first sub-task\n');

  const options = f.workspaces.launchOptions(f.task.id);
  assert.deepEqual(options, { workspace: { path: copy.root, mode: 'isolated' } });
  const second = f.session();
  const joined = await createWorkspaceInContext(f.db, second, f.project, options.workspace);
  assert.equal(joined.path, copy.path, 'the same folder');
  assert.equal(joined.taskId, f.task.id);
  assert.equal(readFileSync(join(joined.path, 'step-1'), 'utf8'), 'left by the first sub-task\n');
  assert.ok(joined.initialDirty.includes('step-1'), 'what the first sub-task wrote is inherited, not the second one’s');
  assert.equal(sessionWorkspaces(f.db).get(second).taskId, f.task.id);
  assert.equal(f.workspaces.describe(f.task.id).path, copy.root);
  assert.equal(f.workspaces.describe(f.task.id).branch, `cerebro/session-${first}`);
  assert.equal(f.workspaces.describe('another-task'), null);
});

test('a project without Git history gives a task no copy', async () => {
  const f = await fixture({ mode: 'shared', history: false });
  await assert.rejects(createWorkspace(f.db, f.session(), f.project, { isolateForTask: f.task.id }), /historique Git/);
});

test('the end of a task commits its copy, then merges it into the branch of the project folder', async () => {
  const f = await fixture({ mode: 'shared' });
  const first = f.session();
  const copy = await createWorkspace(f.db, first, f.project, { isolateForTask: f.task.id });
  await (await import('../server/worktrees.ts')).rememberWorktree(f.db, copy);
  writeFileSync(join(copy.path, 'file'), 'changed by the task\n');
  writeFileSync(join(copy.path, 'added'), 'new file\n');

  const committed = await f.workspaces.commit(f.task.id);
  assert.deepEqual(committed, { ok: true, detail: '1 commit(s)' });
  assert.equal(git(copy.path, 'status', '--porcelain'), '');
  assert.match(git(copy.path, 'log', '-1', '--format=%s'), /the work of the task/);
  assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), 'base\n', 'nothing reached the project folder yet');

  const merged = await f.workspaces.integrate(f.task.id);
  assert.equal(merged.ok, true, JSON.stringify(merged));
  assert.equal(merged.merged, true);
  assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), 'changed by the task\n');
  assert.equal(readFileSync(join(f.repo, 'added'), 'utf8'), 'new file\n');
  assert.match(git(f.repo, 'log', '-1', '--format=%s'), /the work of the task|Merge/);
});

test('a dirty project folder blocks the merge, names the blocker and forces nothing', async () => {
  const f = await fixture({ mode: 'shared' });
  const copy = await createWorkspace(f.db, f.session(), f.project, { isolateForTask: f.task.id });
  await (await import('../server/worktrees.ts')).rememberWorktree(f.db, copy);
  writeFileSync(join(copy.path, 'added'), 'new file\n');
  assert.equal((await f.workspaces.commit(f.task.id)).ok, true);
  writeFileSync(join(f.repo, 'file'), 'edited by hand in the project folder\n');

  const blocked = await f.workspaces.integrate(f.task.id);
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /Le dossier cible doit être propre/);
  assert.equal(existsSync(join(f.repo, 'added')), false, 'nothing merged');
  assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), 'edited by hand in the project folder\n');
  // The owner cleans the folder: the same call now succeeds.
  git(f.repo, 'checkout', '--', 'file');
  assert.equal((await f.workspaces.integrate(f.task.id)).ok, true);
  assert.equal(existsSync(join(f.repo, 'added')), true);
});

test('a task whose sub-tasks changed nothing has nothing to merge, and a file set aside is a reason', async () => {
  const f = await fixture({ mode: 'shared' });
  const copy = await createWorkspace(f.db, f.session(), f.project, { isolateForTask: f.task.id });
  await (await import('../server/worktrees.ts')).rememberWorktree(f.db, copy);
  assert.deepEqual(await f.workspaces.commit(f.task.id), { ok: true, detail: null });
  assert.deepEqual(await f.workspaces.integrate(f.task.id), { ok: true, merged: false, detail: 'Rien à réintégrer.' });

  writeFileSync(join(copy.path, '.env'), 'API_TOKEN=abcdef1234567890abcdef1234567890\n');
  writeFileSync(join(copy.path, 'kept'), 'ordinary file\n');
  const incomplete = await f.workspaces.commit(f.task.id);
  assert.equal(incomplete.ok, false);
  assert.match(incomplete.reason, /écarté/);
  assert.match(incomplete.reason, /\.env/);
  assert.equal(git(copy.path, 'ls-files', 'kept'), 'kept', 'the other files were committed');

  assert.equal((await f.workspaces.commit('another-task')).ok, false);
  assert.match((await f.workspaces.integrate('another-task')).reason, /introuvable/);
});

test('the automatic cleanup keeps the copy of a task while one of its runs is open, then removes it once merged', async () => {
  const f = await fixture({ mode: 'shared' });
  const copy = await createWorkspace(f.db, f.session(), f.project, { isolateForTask: f.task.id });
  await (await import('../server/worktrees.ts')).rememberWorktree(f.db, copy);
  writeFileSync(join(copy.path, 'added'), 'new file\n');
  assert.equal((await f.workspaces.commit(f.task.id)).ok, true);
  assert.equal((await f.workspaces.integrate(f.task.id)).ok, true);

  f.openRun('to-validate');
  await f.workspaces.release(f.project.id);
  assert.equal(existsSync(copy.path), true, 'an open run keeps its copy, merged or not');
  assert.notEqual(f.worktrees.taskCopy(f.task.id), null);

  f.closeRuns();
  await f.workspaces.release(f.project.id);
  assert.equal(existsSync(copy.path), false, 'the copy is merged, clean and unused: it is removed');
  assert.equal(f.worktrees.taskCopy(f.task.id), null);
});

test('a copy made while the project changes is tried again, any other failure stops at once', async () => {
  let calls = 0;
  const flaky = async () => {
    if (++calls < 3) throw new Error(`${PROJECT_CHANGED} : relancez la session.`);
    return 'launched';
  };
  assert.equal(await retryWhileProjectChanges(flaky, 3, 1), 'launched');
  assert.equal(calls, 3);

  calls = 0;
  await assert.rejects(
    retryWhileProjectChanges(
      async () => {
        calls++;
        throw new Error(`${PROJECT_CHANGED} : relancez la session.`);
      },
      3,
      1,
    ),
    /Le projet a changé pendant son isolation/,
  );
  assert.equal(calls, 3, 'it gives up after the last attempt');

  calls = 0;
  await assert.rejects(
    retryWhileProjectChanges(
      async () => {
        calls++;
        throw new Error('Quota atteint');
      },
      3,
      1,
    ),
    /Quota atteint/,
  );
  assert.equal(calls, 1);
});

test('SessionManager.create puts the sessions of a task in its copy and records their sub-task (fake CLI)', async () => {
  const f = await fixture({ mode: 'shared' });
  const bin = join(f.directory, 'bin');
  mkdirSync(bin);
  const capture = join(bin, 'cwd');
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\npwd >> '${capture}'\nexec /bin/sleep 2\n`, { mode: 0o755 });
  const subtask = f.db.connection.prepare(
    "INSERT INTO task_subtasks (id, task_id, position, title, status, created_at, updated_at) VALUES (?, ?, ?, 'Étape', 'todo', 1, 1)",
  );
  subtask.run('st-1', f.task.id, 1);
  subtask.run('st-2', f.task.id, 2);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}:${previous}`;
  const manager = new SessionManager(f.db, f.services);
  const launched = [];
  try {
    const overrides = { agent: 'codex', mode: 'auto', prompt: 'work' };
    const create = async (subtaskId) => {
      const session = await manager.create(f.project, overrides, {
        rememberDefaults: false,
        subtaskId,
        ...f.workspaces.launchOptions(f.task.id),
      });
      launched.push(session.id);
      // The copy enters the inventory once the session exists, like for any session.
      return f.db.getSession(session.id);
    };
    const first = await create('st-1');
    assert.equal(first.subtaskId, 'st-1');
    const copy = sessionWorkspaces(f.db).get(first.id);
    assert.equal(copy.mode, 'isolated');
    assert.equal(copy.taskId, f.task.id);
    const second = await create('st-2');
    assert.equal(second.subtaskId, 'st-2');
    assert.equal(sessionWorkspaces(f.db).get(second.id).path, copy.path, 'the next sub-task works in the same copy');
    for (let i = 0; i < 100 && readFileSync(capture, 'utf8').trim().split('\n').length < 2; i++)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(readFileSync(capture, 'utf8').trim().split('\n'), [copy.path, copy.path]);
    assert.notEqual(copy.path, f.repo);
    assert.equal(
      (await manager.create(f.project, overrides, { rememberDefaults: false })).subtaskId,
      null,
      'a session opened by hand has no sub-task',
    );
  } finally {
    process.env.PATH = previous;
    for (const session of f.db.listSessions()) await manager.terminate(session.id).catch(() => {});
    await manager.shutdown();
  }
});

/** The copy of the task with one commit on `file`, and its run waiting to be validated. */
async function finishedCopy(f, text = 'from the copy\n') {
  const copy = await createWorkspace(f.db, f.session(), f.project, { isolateForTask: f.task.id });
  await rememberWorktree(f.db, copy);
  writeFileSync(join(copy.path, 'file'), text);
  assert.equal((await f.workspaces.commit(f.task.id)).ok, true);
  f.openRun('to-validate');
  return copy;
}
const kinds = (standing) => standing.blocks.map((block) => block.kind);

test('[SPEC-PL-7] the integrations that wait say what holds them now, with its files', async () => {
  const f = await fixture();
  await finishedCopy(f);
  writeFileSync(join(f.repo, 'draft'), 'work in the project folder\n');
  assert.deepEqual(kinds(await f.workspaces.standing(f.task.id)), ['target-dirty']);
  const [entry, ...others] = await f.worktrees.pendingIntegrations();
  assert.equal(others.length, 0);
  assert.deepEqual([entry.taskId, entry.title, entry.run.status], [f.task.id, 'Une tâche', 'to-validate']);
  const [block] = entry.copy.integrationBlocks;
  assert.deepEqual([block.kind, block.files, block.count], ['target-dirty', ['draft'], 1]);
  assert.ok(entry.copy.mergeBlockers.includes(block.text), 'the same reasons refuse the merge');

  rmSync(join(f.repo, 'draft'));
  assert.deepEqual((await f.workspaces.standing(f.task.id)).blocks, []);
  f.closeRuns();
  assert.deepEqual(await f.worktrees.pendingIntegrations(), []);
});

test('[SPEC-PL-7] a copy made from a project with uncommitted files is integrated once its starting content is removed', async () => {
  const f = await fixture();
  const lines = (first, last) => [first, ...Array.from({ length: 8 }, (_, i) => `line ${i}`), last, ''].join('\n');
  writeFileSync(join(f.repo, 'file'), lines('top', 'bottom'));
  git(f.repo, 'commit', '-am', 'lines');
  writeFileSync(join(f.repo, 'file'), lines('top of the project', 'bottom'));
  writeFileSync(join(f.repo, 'draft'), 'work in the project folder\n');
  const copy = await createWorkspace(f.db, f.session(), f.project, { isolateForTask: f.task.id });
  await rememberWorktree(f.db, copy);
  writeFileSync(join(copy.path, 'file'), lines('top of the project', 'bottom of the task'));
  writeFileSync(join(copy.path, 'added'), 'new file\n');
  assert.match((await f.workspaces.commit(f.task.id)).reason, /incomplet/, 'only the new file is committed');
  f.openRun('to-validate');

  const hold = async () => {
    const [entry] = await f.worktrees.pendingIntegrations();
    return { id: entry.copy.id, ...holdOf(entry.copy, entry.run) };
  };
  const offered = (state) => state.lines.map((line) => [line.action?.label, line.files]);
  const held = await hold();
  assert.deepEqual(offered(held), [
    ['Retirer les changements recopiés…', ['file']],
    ['Commiter…', ['file', 'draft']],
  ]);
  // The button offered before could not succeed: this commit is always refused.
  assert.match((await f.workspaces.commit(f.task.id)).reason, /Tous les fichiers demandent une vérification/);

  await f.worktrees.discardInherited(held.id);
  assert.deepEqual(offered(await hold()), [
    ['Commiter la copie…', ['file']],
    ['Commiter…', ['file', 'draft']],
  ]);
  assert.equal(readFileSync(join(f.repo, 'draft'), 'utf8'), 'work in the project folder\n', 'the project is untouched');
  assert.equal((await f.workspaces.commit(f.task.id)).ok, true);
  git(f.repo, 'add', '.');
  git(f.repo, 'commit', '-m', 'the work of the project');
  assert.deepEqual((await f.workspaces.standing(f.task.id)).blocks, [], 'nothing holds it: it goes by itself');
  assert.equal((await f.workspaces.integrate(f.task.id)).ok, true);
  assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), lines('top of the project', 'bottom of the task'));
});

test('[SPEC-PL-7] conflicts are known before an integration starts, resolved in the copy, then « Valider » finishes', async () => {
  const f = await fixture();
  const copy = await finishedCopy(f);
  writeFileSync(join(f.repo, 'file'), 'from the project\n');
  git(f.repo, 'commit', '-am', 'the project moves on');
  const head = git(f.repo, 'rev-parse', 'HEAD');
  // The first reading does not know the conflicts yet: the integration waits for them instead of leaving master in conflict.
  const refused = await f.workspaces.integrate(f.task.id);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /conflits sont prévus/);
  assert.equal(git(f.repo, 'rev-parse', 'HEAD'), head);
  assert.equal(git(f.repo, 'status', '--porcelain'), '');
  assert.deepEqual(kinds(await f.workspaces.standing(f.task.id)), ['conflicts']);

  const record = f.worktrees.taskCopy(f.task.id);
  assert.equal((await f.worktrees.updateFromTarget(record.id)).mergeInProgress, true);
  assert.deepEqual(kinds(await f.workspaces.standing(f.task.id)), ['updating']);
  const early = await f.workspaces.finishUpdate(f.task.id);
  assert.equal(early.ok, false, 'markers are left');
  writeFileSync(join(copy.path, 'file'), 'both\n');
  assert.deepEqual(await f.workspaces.finishUpdate(f.task.id), { ok: true, resolver: null });
  assert.equal((await f.workspaces.integrate(f.task.id)).ok, true);
  assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), 'both\n');
});

test('[SPEC-PL-7] [SPEC-UI-3] while Cerebro integrates a copy, the screens say so instead of « bloquée » (real Git)', async () => {
  const { Scheduler } = await import('../server/scheduler.ts');
  const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
  const f = await fixture();
  const copy = await finishedCopy(f);
  const changes = [];
  const scheduler = new Scheduler(f.db, new SchedulerSettingsStore(join(f.directory, 'settings')), f.workspaces, {
    createSession: async () => assert.fail('nothing is launched'),
    kill: () => true,
    deleteSession: async () => {},
    alert: () => {},
    type: async () => true,
    pickAccount: async () => ({ account: null, load: 0 }),
    onChange: (taskId) => changes.push(taskId),
  });
  f.worktrees.runWork = (taskId) => scheduler.execution.workOf(taskId);
  const shown = async () => {
    const { integrations } = parsePendingIntegrations({ integrations: await f.worktrees.pendingIntegrations() });
    const hold = holdOf(integrations[0].copy, integrations[0].run);
    return {
      blocked: integrationsToSettle(integrations, null, Date.now()).length,
      lines: hold.lines.map((line) => [line.text, line.action?.label ?? null]),
      validate: hold.validate,
    };
  };
  writeFileSync(join(copy.path, 'README.md'), 'left by the session that resolved the conflicts\n');
  const asked = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const propose = f.commits.proposeCommits;
  f.commits.proposeCommits = async (input) => {
    asked.resolve();
    await answer.promise;
    return propose(input);
  };
  const [run] = scheduler.runs.list(f.task.id);
  const validated = scheduler.execution.validate(run.id);
  assert.deepEqual(changes, [f.task.id], 'the screens are told at once');
  await asked.promise;
  assert.deepEqual(await shown(), {
    blocked: 0,
    lines: [['Commit du travail de la copie en cours, rien à faire pour l’instant.', null]],
    validate: false,
  });
  // The integration stops on something only the owner can lift: it is theirs again.
  writeFileSync(join(f.repo, 'draft'), 'work in the project folder\n');
  answer.resolve();
  assert.equal((await validated).done, false);
  assert.deepEqual(await shown(), {
    blocked: 1,
    lines: [['1 fichier non commité dans le dossier du projet.', 'Commiter…']],
    validate: false,
  });
});

test('[SPEC-PL-7] the supervision integrates a held copy by itself once the project folder is clean (real Git)', async () => {
  const { Scheduler } = await import('../server/scheduler.ts');
  const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
  const f = await fixture();
  await finishedCopy(f);
  writeFileSync(join(f.repo, 'draft'), 'work in the project folder\n');
  const clock = { at: Date.now() };
  const scheduler = new Scheduler(f.db, new SchedulerSettingsStore(join(f.directory, 'settings')), f.workspaces, {
    createSession: async () => assert.fail('nothing is launched'),
    kill: () => true,
    deleteSession: async () => {},
    alert: () => {},
    type: async () => true,
    pickAccount: async () => ({ account: null, load: 0 }),
    now: () => clock.at,
  });
  const look = async () => {
    clock.at += 5000;
    await scheduler.execution.supervise();
    await Promise.all([...scheduler.execution.watched.values()].map((entry) => entry.looking));
  };
  await look();
  assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), 'base\n', 'nothing is merged over the work of the folder');
  assert.equal(f.db.getTask(f.task.id).status === 'done', false);
  git(f.repo, 'add', '.');
  git(f.repo, 'commit', '-m', 'the draft');
  await look();
  assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), 'from the copy\n');
  assert.equal(f.db.getTask(f.task.id).status, 'done');
  assert.equal(git(f.repo, 'status', '--porcelain'), '');
  await scheduler.execution.stop();
});

/** The project folder in the middle of `operation`, in conflict on `file`, with the copy of the task to integrate. */
async function interrupted(operation) {
  const f = await fixture();
  await finishedCopy(f);
  git(f.repo, 'checkout', '-b', 'other');
  writeFileSync(join(f.repo, 'file'), 'from the other branch\n');
  git(f.repo, 'commit', '-am', 'other');
  git(f.repo, 'checkout', 'main');
  writeFileSync(join(f.repo, 'file'), 'from the project\n');
  git(f.repo, 'commit', '-am', 'project');
  assert.throws(() => git(f.repo, operation, 'other'));
  return { ...f, id: f.worktrees.taskCopy(f.task.id).id, head: git(f.repo, 'rev-parse', 'main') };
}
const operationOf = async (f) => {
  const { blocks } = await f.workspaces.standing(f.task.id);
  const block = blocks.find(({ kind }) => kind === 'target-operation');
  return block && [block.operation.kind, block.operation.ready, block.files];
};

for (const operation of ['merge', 'rebase', 'cherry-pick'])
  test(`[SPEC-PL-7] a ${operation} left in the project folder is finished or given up from the copy it holds`, async () => {
    const given = await interrupted(operation);
    assert.deepEqual(await operationOf(given), [operation, false, ['file']]);
    await assert.rejects(
      given.worktrees.settleTargetOperation(given.id, 'finish', operation),
      /encore en conflit : file/,
    );
    await assert.rejects(given.worktrees.settleTargetOperation(given.id, 'abort', 'revert'), /plus la même/);
    await given.worktrees.settleTargetOperation(given.id, 'abort', operation);
    assert.equal(await operationOf(given), undefined);
    assert.equal(git(given.repo, 'symbolic-ref', '--short', 'HEAD'), 'main');
    assert.equal(git(given.repo, 'rev-parse', 'HEAD'), given.head);
    assert.equal(git(given.repo, 'status', '--porcelain'), '');

    const done = await interrupted(operation);
    writeFileSync(join(done.repo, 'file'), 'both\n');
    assert.deepEqual(await operationOf(done), [operation, true, ['file']]);
    await done.worktrees.settleTargetOperation(done.id, 'finish', operation);
    assert.equal(await operationOf(done), undefined);
    assert.equal(git(done.repo, 'symbolic-ref', '--short', 'HEAD'), 'main');
    assert.equal(git(done.repo, 'show', 'HEAD:file'), 'both');
    assert.equal(git(done.repo, 'status', '--porcelain'), '');
  });

test('[SPEC-PL-7] the lock of a Git at work is left alone, the one of a Git that died is removed', async () => {
  const f = await fixture();
  await finishedCopy(f);
  const { id } = f.worktrees.taskCopy(f.task.id);
  const lock = join(f.repo, '.git', 'index.lock');
  writeFileSync(lock, '');
  assert.deepEqual(await operationOf(f), ['lock', false, []]);
  await assert.rejects(f.worktrees.settleTargetOperation(id, 'abort', 'lock'), /récent/);
  assert.equal(existsSync(lock), true);
  const old = new Date(Date.now() - 11 * 60_000);
  utimesSync(lock, old, old);
  assert.deepEqual(await operationOf(f), ['lock', true, []]);
  await f.worktrees.settleTargetOperation(id, 'abort', 'lock');
  assert.equal(existsSync(lock), false);
  assert.deepEqual((await f.workspaces.standing(f.task.id)).blocks, []);
});

test('[SPEC-PL-7] a session at work in the project folder keeps its Git operation', async () => {
  const f = await interrupted('merge');
  const id = f.session();
  f.db.connection.prepare("UPDATE sessions SET status = 'running' WHERE id = ?").run(id);
  await assert.rejects(f.worktrees.settleTargetOperation(f.id, 'abort', 'merge'), /Session/);
  assert.deepEqual(await operationOf(f), ['merge', false, ['file']]);
});

const lines = (changes = {}) => Array.from({ length: 12 }, (_, i) => `${changes[i + 1] ?? `line ${i + 1}`}\n`).join('');

/** The copy of a task whose first sub-task is over, in a project that also has `doc` (12 lines). */
async function startedCopy() {
  const f = await fixture();
  writeFileSync(join(f.repo, 'doc'), lines());
  git(f.repo, 'add', '.');
  git(f.repo, 'commit', '-m', 'doc');
  const first = f.session();
  const copy = await createWorkspace(f.db, first, f.project, { isolateForTask: f.task.id });
  await rememberWorktree(f.db, copy);
  const { id } = f.worktrees.taskCopy(f.task.id);
  /** Another task reaches the target: `files` are written and committed in the project folder. */
  const targetMoves = (files, message = 'work of another task') => {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(f.repo, name), content);
    git(f.repo, 'add', '.');
    git(f.repo, 'commit', '-m', message);
    return git(f.repo, 'rev-parse', 'HEAD');
  };
  /** Runs the update and checks that neither the target branch nor its folder moved. */
  const update = async () => {
    const state = () => [git(f.repo, 'rev-parse', 'refs/heads/main'), git(f.repo, 'status', '--porcelain')];
    const before = state();
    const outcome = await f.workspaces.update(f.task.id);
    assert.deepEqual(state(), before, 'the target is only read');
    return outcome;
  };
  const head = () => git(copy.path, 'rev-parse', 'HEAD');
  const subjects = () => git(copy.path, 'log', '--first-parent', '--format=%s').split('\n');
  const changes = async () => {
    const { files } = await readCopyChanges(await f.worktrees.get(id));
    return files.map((file) => [file.path, file.status, file.uncommitted]);
  };
  const attributed = async (session = first) => {
    const { changes, commits, warning } = await sessionProvenance(f.db, f.services.git, session);
    assert.doesNotMatch(warning, /incertaine/);
    return {
      changes: changes.map((change) => [change.path, change.certainty]),
      commits: commits.map((commit) => [commit.title, commit.certainty]),
    };
  };
  return { ...f, first, copy, id, targetMoves, update, head, subjects, changes, attributed };
}
const blocked = ({ status, kind, reason }) => {
  assert.equal(status, 'blocked');
  return [kind, reason];
};

test('[SPEC-PL-7] a copy whose target did not move is left as it is, uncommitted files included', async () => {
  const f = await startedCopy();
  writeFileSync(join(f.copy.path, 'added'), 'first sub-task\n');
  const head = f.head();
  assert.deepEqual(await f.update(), { status: 'unchanged' });
  assert.equal(f.head(), head, 'no commit');
  assert.equal(git(f.copy.path, 'status', '--porcelain'), '?? added');
});

test('[SPEC-PL-7] the target is merged between two sub-tasks, whose commits only hold the work of the task', async () => {
  const f = await startedCopy();
  writeFileSync(join(f.copy.path, 'doc'), lines({ 2: 'first sub-task' }));
  writeFileSync(join(f.copy.path, 'added'), 'first sub-task\n');
  const target = f.targetMoves({ doc: lines({ 11: 'another task' }), other: 'another task\n' });
  assert.deepEqual(await f.update(), { status: 'updated' });
  assert.deepEqual(f.subjects().slice(0, 2), ['Copie : intégrer main', 'feat: the work of the task']);
  assert.equal(git(f.copy.path, 'rev-parse', 'HEAD^2'), target);
  assert.deepEqual(git(f.copy.path, 'show', '--format=', '--name-only', 'HEAD^1').split('\n'), ['added', 'doc']);
  assert.equal(git(f.copy.path, 'status', '--porcelain'), '');
  assert.deepEqual(await f.update(), { status: 'unchanged' }, 'the target is integrated once');

  // The second sub-task edits a file of each origin: its own, one of the first sub-task, one the target brought.
  const second = f.session();
  await createWorkspaceInContext(f.db, second, f.project, f.workspaces.launchOptions(f.task.id).workspace);
  writeFileSync(join(f.copy.path, 'doc'), lines({ 2: 'first sub-task', 6: 'second sub-task', 11: 'another task' }));
  writeFileSync(join(f.copy.path, 'other'), 'another task\nsecond sub-task\n');
  writeFileSync(join(f.copy.path, 'new'), 'second sub-task\n');
  const attributed = {
    changes: [
      ['doc', 'workspace'],
      ['new', 'workspace'],
      ['other', 'workspace'],
    ],
    commits: [
      ['Copie : intégrer main', 'uncertain'],
      ['feat: the work of the task', 'workspace'],
    ],
  };
  const { changes, commits } = await f.attributed();
  assert.deepEqual({ changes: changes.sort(), commits }, attributed, 'nothing of the target is attributed');

  assert.deepEqual(await f.workspaces.commit(f.task.id), { ok: true, detail: '1 commit(s)' });
  assert.deepEqual(git(f.copy.path, 'show', '--format=', '--name-only', 'HEAD').split('\n'), ['doc', 'new', 'other']);
  // « Relire »: the work of both sub-tasks, without what the target brought.
  assert.deepEqual(await f.changes(), [
    ['added', 'added', false],
    ['doc', 'modified', false],
    ['new', 'added', false],
    ['other', 'modified', false],
  ]);
  const { patch } = await readCopyDiff(await f.worktrees.get(f.id), 'doc');
  assert.match(patch, /^\+first sub-task$/m);
  assert.match(patch, /^\+second sub-task$/m);
  assert.doesNotMatch(patch, /^[+-]another task$/m);

  assert.equal((await f.workspaces.integrate(f.task.id)).ok, true);
  assert.equal(readFileSync(join(f.repo, 'other'), 'utf8'), 'another task\nsecond sub-task\n');
  const history = git(f.repo, 'log', '--format=%s').split('\n');
  assert.equal(history.filter((subject) => subject === 'work of another task').length, 1);
  assert.equal(history.filter((subject) => subject === 'feat: the work of the task').length, 2);
  assert.equal(history.filter((subject) => subject === 'Copie : intégrer main').length, 1);
});

test('[SPEC-PL-7] a sub-task may bring a file back to its first content after a commit of the copy', async () => {
  const f = await startedCopy();
  writeFileSync(join(f.copy.path, 'doc'), lines({ 2: 'first sub-task' }));
  writeFileSync(join(f.copy.path, 'temporary'), 'first sub-task\n');
  f.targetMoves({ file: 'another task\n' });
  assert.deepEqual(await f.update(), { status: 'updated' });
  writeFileSync(join(f.copy.path, 'doc'), lines());
  writeFileSync(join(f.copy.path, 'file'), 'base\n');
  rmSync(join(f.copy.path, 'temporary'));
  const view = await f.worktrees.get(f.id);
  assert.deepEqual(view.startingContent, [], 'this is work of the task, not content copied from the project');
  assert.equal(view.changesSinceCreation.count, 3);
  assert.deepEqual(await f.workspaces.commit(f.task.id), { ok: true, detail: '1 commit(s)' });
  assert.equal(git(f.copy.path, 'status', '--porcelain'), '');
  assert.deepEqual(await f.changes(), [['file', 'modified', false]]);
});

test('[SPEC-PL-7] a copy without work of its own is moved to its target, whose commits stay out of its provenance', async () => {
  const f = await startedCopy();
  const target = f.targetMoves({ doc: lines({ 11: 'another task' }) });
  assert.deepEqual(await f.update(), { status: 'updated' });
  assert.equal(f.head(), target, 'no merge commit');
  assert.equal(git(f.copy.path, 'symbolic-ref', '--short', 'HEAD'), f.copy.branch);
  assert.deepEqual(await f.attributed(), { changes: [], commits: [] });
  assert.deepEqual(await f.workspaces.integrate(f.task.id), { ok: true, merged: false, detail: 'Rien à réintégrer.' });

  const second = f.session();
  await createWorkspaceInContext(f.db, second, f.project, f.workspaces.launchOptions(f.task.id).workspace);
  writeFileSync(join(f.copy.path, 'doc'), lines({ 2: 'second sub-task', 11: 'another task' }));
  const attributed = { changes: [['doc', 'workspace']], commits: [] };
  assert.deepEqual([await f.attributed(), await f.attributed(second)], [attributed, attributed]);
  assert.equal((await f.workspaces.commit(f.task.id)).ok, true);
  const committed = { changes: [], commits: [['feat: the work of the task', 'workspace']] };
  assert.deepEqual([await f.attributed(), await f.attributed(second)], [committed, committed]);
  assert.equal((await f.workspaces.integrate(f.task.id)).merged, true);
});

test('[SPEC-PL-7] a file moved in the copy and modified in the target leaves its conflict in the copy', async () => {
  const f = await startedCopy();
  mkdirSync(join(f.copy.path, 'sources'));
  renameSync(join(f.copy.path, 'doc'), join(f.copy.path, 'sources', 'doc'));
  writeFileSync(join(f.copy.path, 'sources', 'doc'), lines({ 2: 'first sub-task' }));
  f.targetMoves({ doc: lines({ 2: 'another task' }), other: 'another task\n' });
  const conflict = { status: 'conflict', files: ['sources/doc'] };
  assert.deepEqual(await f.update(), conflict);
  assert.equal(f.subjects()[0], 'feat: the work of the task', 'the work of the copy is committed, not the merge');
  const head = f.head();
  assert.deepEqual(await f.update(), conflict, 'asked again, the same merge waits');
  // The target moves again meanwhile: the merge in progress still is one of its commits.
  f.targetMoves({ later: 'a third task\n' });
  assert.deepEqual(await f.update(), conflict);
  assert.equal(f.head(), head);
  const context = await f.worktrees.conflictResolution(f.id);
  assert.deepEqual(
    context.files.map((file) => [file.path, file.ours, file.theirs]),
    [['sources/doc', 'renamed', 'modified']],
  );

  writeFileSync(join(f.copy.path, 'sources', 'doc'), lines({ 2: 'both' }));
  assert.equal((await f.workspaces.finishUpdate(f.task.id)).ok, true);
  assert.deepEqual(await f.update(), { status: 'updated' }, 'then the later commit of the target');
  writeFileSync(join(f.copy.path, 'new'), 'second sub-task\n');
  assert.equal((await f.workspaces.commit(f.task.id)).ok, true);
  assert.deepEqual(await f.changes(), [
    ['doc', 'deleted', false],
    ['new', 'added', false],
    ['sources/doc', 'added', false],
  ]);
  assert.equal((await f.workspaces.integrate(f.task.id)).ok, true);
  assert.equal(existsSync(join(f.repo, 'doc')), false);
  assert.equal(readFileSync(join(f.repo, 'sources', 'doc'), 'utf8'), lines({ 2: 'both' }));
});

test('[SPEC-PL-7] a copy that cannot be committed is not updated, and says why', async () => {
  const f = await startedCopy();
  writeFileSync(join(f.copy.path, '.env'), 'API_TOKEN=abcdef1234567890abcdef1234567890\n');
  writeFileSync(join(f.copy.path, 'added'), 'first sub-task\n');
  f.targetMoves({ other: 'another task\n' });
  const outcome = await f.update();
  const [kind, reason] = blocked(outcome);
  assert.equal(kind, 'copy-dirty');
  assert.match(reason, /écarté.*\.env/);
  assert.equal(outcome.fingerprint, (await f.worktrees.get(f.id)).fingerprint, 'the state it was refused on');
  assert.equal(existsSync(join(f.copy.path, 'other')), false, 'nothing merged');
  rmSync(join(f.copy.path, '.env'));
  writeFileSync(join(f.copy.path, 'more'), 'first sub-task\n');
  const { proposeCommits } = f.commits;
  f.commits.proposeCommits = async () => assert.fail('quota reached');
  assert.deepEqual(blocked(await f.update()), ['copy-dirty', 'quota reached']);
  f.commits.proposeCommits = proposeCommits;
  assert.deepEqual(await f.update(), { status: 'updated' });
});

test('[SPEC-PL-7] the starting content of a copy holds its update until it is removed', async () => {
  const f = await fixture();
  writeFileSync(join(f.repo, 'file'), 'work in the project folder\n');
  const copy = await createWorkspace(f.db, f.session(), f.project, { isolateForTask: f.task.id });
  await rememberWorktree(f.db, copy);
  assert.deepEqual(await f.workspaces.update(f.task.id), { status: 'unchanged' });
  writeFileSync(join(f.repo, 'other'), 'another task\n');
  git(f.repo, 'add', 'other');
  git(f.repo, 'commit', '-m', 'other');
  const [kind, reason] = blocked(await f.workspaces.update(f.task.id));
  assert.equal(kind, 'starting-content');
  assert.match(reason, /file/);
  await f.worktrees.discardInherited(f.worktrees.taskCopy(f.task.id).id);
  // The removal brings the target itself: the update has nothing left to do.
  assert.deepEqual(await f.workspaces.update(f.task.id), { status: 'unchanged' });
  assert.equal(existsSync(join(copy.path, 'other')), true);
});

test('[SPEC-PL-7] a session at work in the copy makes its update wait', async () => {
  const f = await startedCopy();
  f.targetMoves({ other: 'another task\n' });
  const status = (value) => f.db.connection.prepare('UPDATE sessions SET status = ? WHERE id = ?').run(value, f.first);
  status('running');
  const [kind, reason] = blocked(await f.update());
  assert.equal(kind, 'busy');
  assert.match(reason, /Session Sous-tâche/);
  status('idle');
  assert.deepEqual(await f.update(), { status: 'updated' }, 'an idle session does not hold it');
});

test('[SPEC-PL-7] a Git operation or lock left in the copy holds its update', async () => {
  const f = await startedCopy();
  writeFileSync(join(f.copy.path, 'file'), 'first sub-task\n');
  assert.equal((await f.workspaces.commit(f.task.id)).ok, true);
  const target = f.targetMoves({ file: 'another task\n' });
  for (const operation of ['cherry-pick', 'rebase']) {
    assert.throws(() => git(f.copy.path, operation, target));
    const [kind, reason] = blocked(await f.update());
    assert.equal(kind, 'operation');
    assert.match(reason, new RegExp(operation));
    git(f.copy.path, operation, '--abort');
  }
  // A merge of something else than the target is not its update.
  git(f.copy.path, 'branch', 'elsewhere', 'HEAD~1');
  git(f.repo, 'worktree', 'add', join(f.directory, 'elsewhere'), 'elsewhere');
  writeFileSync(join(f.directory, 'elsewhere', 'file'), 'elsewhere\n');
  git(join(f.directory, 'elsewhere'), 'commit', '-am', 'elsewhere');
  assert.throws(() => git(f.copy.path, 'merge', 'elsewhere'));
  assert.equal(blocked(await f.update())[0], 'operation');
  git(f.copy.path, 'merge', '--abort');

  const lock = join(git(f.copy.path, 'rev-parse', '--absolute-git-dir'), 'index.lock');
  writeFileSync(lock, '');
  assert.equal(blocked(await f.update())[0], 'busy', 'a Git at work ends by itself');
  const old = new Date(Date.now() - 11 * 60_000);
  utimesSync(lock, old, old);
  assert.equal(blocked(await f.update())[0], 'operation');
  rmSync(lock);
  assert.deepEqual(await f.update(), { status: 'conflict', files: ['file'] });
});

test('[SPEC-PL-7] a merge commit Git refuses stays in progress, to be finished once the cause is fixed', async () => {
  const f = await startedCopy();
  writeFileSync(join(f.copy.path, 'added'), 'first sub-task\n');
  assert.equal((await f.workspaces.commit(f.task.id)).ok, true);
  f.targetMoves({ other: 'another task\n' });
  const hook = join(f.repo, '.git', 'hooks', 'commit-msg');
  writeFileSync(hook, "#!/bin/sh\necho 'commit-msg refuses' >&2\nexit 1\n", { mode: 0o755 });
  const [kind, reason] = blocked(await f.update());
  assert.equal(kind, 'unfinished');
  assert.match(reason, /commit-msg refuses/);
  assert.equal(blocked(await f.update())[0], 'unfinished', 'it is not merged a second time');
  rmSync(hook);
  assert.equal((await f.workspaces.finishUpdate(f.task.id)).ok, true);
  assert.deepEqual(await f.update(), { status: 'unchanged' });
});

test('[SPEC-PL-7] a copy or a target that is gone is named', async () => {
  const f = await startedCopy();
  assert.equal(blocked(await f.workspaces.update('another-task'))[0], 'missing');
  f.targetMoves({ other: 'another task\n' });
  git(f.repo, 'checkout', '-b', 'elsewhere');
  const [closed, reason] = blocked(await f.update());
  assert.equal(closed, 'target');
  assert.match(reason, /ouverte dans aucun dossier/);
  git(f.repo, 'branch', '-m', 'main', 'renamed');
  assert.equal(blocked(await f.workspaces.update(f.task.id))[0], 'target');
  git(f.repo, 'branch', '-m', 'renamed', 'main');
  git(f.repo, 'checkout', 'main');
  assert.deepEqual(await f.update(), { status: 'updated' });
});

/** A run between two sub-tasks, on a real copy: `restart` gives the server that takes over the same database. */
async function betweenSubtasks() {
  const { Scheduler } = await import('../server/scheduler.ts');
  const { SchedulerSettingsStore } = await import('../server/scheduler-settings.ts');
  const f = await startedCopy();
  const sql = f.db.connection;
  sql
    .prepare(
      `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at) VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
    )
    .run(randomUUID(), f.task.id);
  for (const [position, status, session] of [
    [1, 'done', f.first],
    [2, 'todo', null],
  ])
    sql
      .prepare(
        `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', '', 1, ?, ?, 1, 1)`,
      )
      .run(randomUUID(), f.task.id, position, `Étape ${position}`, status, session);
  f.db.updateTask(f.task.id, { validatedAt: 1, status: 'started' });
  f.openRun();
  const launched = [];
  const clock = { at: Date.now() };
  /** The sessions « Conflits · … », idle once launched; `resolving` runs before one is, as an agent that fails would. */
  const resolvers = [];
  const agent = { resolving: async () => {} };
  const notices = [];
  const serve = (workspaces, worktrees) => {
    const conflicts = new ConflictSessions(
      f.db,
      worktrees.services.catalog,
      {
        create: async (project, { prompt }, { title, workspace }) => {
          await agent.resolving();
          const id = f.session({ title, prompt, status: 'idle' });
          await createWorkspaceInContext(f.db, id, project, workspace);
          resolvers.push(id);
          return f.db.getSession(id);
        },
      },
      worktrees,
    );
    const scheduler = new Scheduler(f.db, new SchedulerSettingsStore(join(f.directory, 'settings')), workspaces, {
      createSession: async (project, _overrides, { workspace }) => {
        const id = f.session();
        await createWorkspaceInContext(f.db, id, project, workspace);
        launched.push({ id, head: f.head(), merging: git(f.copy.path, 'status').includes('merging') });
        return f.db.getSession(id);
      },
      kill: (id) => f.db.updateSession(id, { status: 'exited' }) !== null,
      deleteSession: async () => {},
      alert: () => {},
      type: async () => true,
      resolveConflicts: async () => (await conflicts.launch(f.id)).id,
      notify: (text) => notices.push(text),
      pickAccount: async () => ({ account: null, load: 0 }),
      now: () => clock.at,
    });
    /** One pass five seconds later, with the update it starts and the look at what holds the sub-task. */
    const pass = async () => {
      clock.at += 5000;
      await scheduler.tick();
      await Promise.all([...scheduler.execution.watched.values()].map((entry) => entry.looking));
      while (scheduler.execution.finishing.size > 0) {
        await Promise.all(scheduler.execution.finishing.values());
        await new Promise(setImmediate);
      }
    };
    return { scheduler, pass, conflicts };
  };
  const restart = () => {
    const services = createServices(f.db);
    const worktrees = new WorktreeManager(f.db, services);
    const commits = new AutomaticCommits(f.db, services);
    commits.proposeCommits = f.commits.proposeCommits;
    const workspaces = new TaskWorkspaces(worktrees, commits, automaticCommitContexts(f.db, worktrees, services));
    const server = serve(workspaces, worktrees);
    server.scheduler.recover();
    return { ...server, workspaces };
  };
  const run = () => {
    const [{ status, reason, copyUpdate }] = server.scheduler.runs.list(f.task.id);
    return { status, reason, hold: copyUpdate && (copyUpdate.kind ?? copyUpdate.status) };
  };
  const server = serve(f.workspaces, f.worktrees);
  /** What the list of the integrations says of the update that holds the next sub-task; undefined when it is not in it. */
  const listed = async () => {
    const [entry] = parsePendingIntegrations({ integrations: await f.worktrees.pendingIntegrations() }).integrations;
    if (entry === undefined) return undefined;
    assert.deepEqual([entry.taskId, entry.run.status, entry.copy.id], [f.task.id, 'active', f.id]);
    assert.deepEqual(entry.copy.taskRun, entry.run, 'the copy says the same');
    return entry.run.update;
  };
  return { ...f, ...server, listed, launched, resolvers, agent, notices, restart, run };
}

test('[SPEC-PL-7] the launch of a resolution session is said while it lasts, and no longer once it fails (real Git)', async () => {
  const f = await betweenSubtasks();
  writeFileSync(join(f.copy.path, 'doc'), lines({ 2: 'first sub-task' }));
  f.targetMoves({ doc: lines({ 2: 'another task' }) });
  f.worktrees.runWork = (taskId, copyId) => f.scheduler.execution.workOf(taskId) ?? f.conflicts.workOf(copyId);
  const shown = async () => {
    const [entry] = await f.worktrees.pendingIntegrations();
    return holdOf(entry.copy, entry.run).lines.map((line) => [line.text, line.work]);
  };
  let during = null;
  f.agent.resolving = async () => {
    during = await shown();
    throw new Error('agent absent');
  };
  await f.pass();
  assert.deepEqual(during, [
    [
      'Lancement de la session qui résout les conflits en cours, rien à faire pour l’instant.',
      'Résolution des conflits en cours',
    ],
  ]);
  const [[text, work]] = await shown();
  assert.match(text, /agent absent/);
  assert.equal(work, null);
});

test('[SPEC-PL-7] the next sub-task starts at once on a copy whose target did not move (real Git)', async () => {
  const f = await betweenSubtasks();
  writeFileSync(join(f.copy.path, 'added'), 'first sub-task\n');
  const head = f.head();
  await f.pass();
  assert.deepEqual(f.launched, [{ id: f.launched[0]?.id, head, merging: false }]);
  assert.equal(git(f.copy.path, 'status', '--porcelain'), '?? added', 'no commit');
});

test('[SPEC-PL-7] the next sub-task starts after a clean merge of the target (real Git)', async () => {
  const f = await betweenSubtasks();
  writeFileSync(join(f.copy.path, 'added'), 'first sub-task\n');
  const target = f.targetMoves({ other: 'another task\n' });
  await f.pass();
  assert.deepEqual([f.launched.length, f.run().hold], [0, null], 'updated, the launch is for the next pass');
  await f.pass();
  assert.equal(f.launched.length, 1);
  assert.equal(git(f.copy.path, 'rev-parse', 'HEAD^2'), target);
  assert.equal(f.launched[0].head, f.head(), 'the session finds the merge done');
  assert.equal(git(f.repo, 'rev-parse', 'HEAD'), target, 'the target is only read');
});

test('[SPEC-PL-7] conflicts hold the next sub-task, across a restart, until the merge is finished (real Git)', async () => {
  const f = await betweenSubtasks();
  mkdirSync(join(f.copy.path, 'sources'));
  renameSync(join(f.copy.path, 'doc'), join(f.copy.path, 'sources', 'doc'));
  writeFileSync(join(f.copy.path, 'sources', 'doc'), lines({ 2: 'first sub-task' }));
  f.targetMoves({ doc: lines({ 2: 'another task' }) });
  await f.pass();
  assert.equal(f.run().hold, 'conflict');
  const head = f.head();
  const next = f.restart();
  for (let pass = 0; pass < 3; pass++) await next.pass();
  assert.deepEqual([f.launched.length, f.run().hold, f.head()], [0, 'conflict', head]);
  writeFileSync(join(f.copy.path, 'sources', 'doc'), lines({ 2: 'both' }));
  await next.pass();
  assert.equal(f.run().hold, 'conflict', 'resolved, not finished yet');
  assert.equal((await next.workspaces.finishUpdate(f.task.id)).ok, true);
  await next.pass();
  await next.pass();
  assert.deepEqual([f.launched.length, f.run()], [1, { status: 'active', reason: null, hold: null }]);
});

test('[SPEC-PL-7] one session resolves the conflicts of a copy, closed before the next sub-task starts (real Git)', async () => {
  const f = await betweenSubtasks();
  writeFileSync(join(f.copy.path, 'file'), 'first sub-task\n');
  f.targetMoves({ file: 'another task\n' });
  await f.pass();
  const [id] = f.resolvers;
  f.db.updateSession(id, { status: 'running' });
  assert.deepEqual(await f.listed(), { state: 'resolving', reason: 'Conflits en cours de résolution', sessionId: id });
  f.db.updateSession(id, { status: 'idle' });
  assert.deepEqual(await f.listed(), {
    state: 'owner',
    reason: 'À toi : relis la résolution des conflits, puis termine la mise à jour.',
    sessionId: id,
  });
  const session = f.db.getSession(id);
  assert.equal(session.title, 'Conflits · Sous-tâche');
  assert.equal(sessionWorkspaces(f.db).get(id).path, f.copy.path, 'in the copy');
  assert.equal(f.db.getTask(f.task.id).sessionId, null);
  assert.match(session.prompt, /Tâche en cours dans cette copie[^\n]*« Une tâche »/, 'without a session on the task');
  assert.match(session.prompt, /Avant de lancer la sous-tâche suivante, Cerebro met la copie à jour avec main/);
  assert.doesNotMatch(session.prompt, /L’utilisateur a lancé/);
  assert.equal((await f.worktrees.get(f.id)).resolver.sessionId, id);
  await assert.rejects(f.conflicts.launch(f.id), (cause) => cause.taken && cause.sessionId === id);

  const next = f.restart();
  for (let pass = 0; pass < 2; pass++) await next.pass();
  f.db.updateSession(id, { status: 'exited' });
  f.db.deleteSession(id);
  for (let pass = 0; pass < 2; pass++) await next.pass();
  assert.deepEqual([f.resolvers.length, f.launched.length, f.run().hold], [1, 0, 'conflict'], 'one per merge');

  // « Résoudre avec l'IA » replaces it, then the owner finishes the update.
  const { id: second } = await next.conflicts.launch(f.id);
  await next.pass();
  writeFileSync(join(f.copy.path, 'file'), 'both\n');
  assert.equal((await next.workspaces.finishUpdate(f.task.id)).ok, true);
  assert.equal(f.db.getSession(second).status, 'idle');
  await next.pass();
  assert.equal(f.db.getSession(second).status, 'exited');
  await next.pass();
  assert.deepEqual([f.launched.length, f.resolvers.length, f.notices], [1, 2, []]);
  assert.equal(f.launched[0].merging, false);

  // Another merge has its own session.
  f.db.updateSession(f.launched[0].id, { status: 'exited' });
  f.db.connection.prepare("UPDATE task_subtasks SET status = 'todo', session_id = NULL WHERE position = 2").run();
  f.db.updateTask(f.task.id, { sessionId: null });
  f.targetMoves({ file: 'a third task\n' });
  await next.pass();
  assert.deepEqual([f.resolvers.length, f.run().hold], [3, 'conflict']);
});

test('[SPEC-PL-7] a resolution session that cannot be launched leaves its reason, whatever the restarts (real Git)', async () => {
  const f = await betweenSubtasks();
  writeFileSync(join(f.copy.path, 'file'), 'first sub-task\n');
  f.targetMoves({ file: 'another task\n' });
  const { resolutionSettings } = f.project;
  f.db.updateProject(f.project.id, { resolutionSettings: { ...resolutionSettings, model: 'gone', effort: 'unknown' } });
  await f.pass();
  assert.match(f.run().reason, /n’a pas pu être lancée : Le modèle ou l’effort de résolution n’est plus proposé/);
  assert.deepEqual(await f.listed(), { state: 'owner', reason: `À toi : ${f.run().reason}` });
  f.db.updateProject(f.project.id, { resolutionSettings });
  const next = f.restart();
  await next.pass();
  assert.deepEqual([f.resolvers.length, f.notices.length, f.launched.length], [0, 1, 0]);
  await next.conflicts.launch(f.id);
  await next.pass();
  assert.match(f.run().reason, /1 fichier\(s\) en conflit/);

  const other = await betweenSubtasks();
  writeFileSync(join(other.copy.path, 'file'), 'first sub-task\n');
  other.targetMoves({ file: 'another task\n' });
  other.agent.resolving = async () => {
    throw new Error('codex introuvable');
  };
  await other.pass();
  assert.match(other.run().reason, /n’a pas pu être lancée : codex introuvable/);
  assert.equal((await other.worktrees.get(other.id)).mergeInProgress, true, 'the conflicts wait in the copy');
});

test('[SPEC-PL-7] a merge given up in the Git screen holds the next sub-task until it is tried again (real Git)', async () => {
  const f = await betweenSubtasks();
  writeFileSync(join(f.copy.path, 'file'), 'first sub-task\n');
  f.targetMoves({ file: 'another task\n' });
  await f.pass();
  assert.equal(f.run().hold, 'conflict');
  await f.worktrees.abortTargetUpdate(f.id);
  for (let pass = 0; pass < 3; pass++) await f.pass();
  assert.equal(f.run().hold, 'abandoned');
  assert.equal((await f.worktrees.get(f.id)).mergeInProgress, false, 'the same merge does not start again');
  assert.deepEqual(await f.listed(), { state: 'blocked', kind: 'abandoned', reason: f.run().reason });
  await f.scheduler.retryUpdate(f.scheduler.runs.open(f.task.id).id);
  await f.pass();
  assert.equal(f.run().hold, 'conflict');
  assert.deepEqual(
    [f.launched.length, f.resolvers.length],
    [0, 2],
    'the merge the owner asked for again has its session',
  );
});

test('[SPEC-PL-7] a copy that cannot be committed holds the next sub-task until it can (real Git)', async () => {
  const f = await betweenSubtasks();
  writeFileSync(join(f.copy.path, 'added'), 'first sub-task\n');
  writeFileSync(join(f.copy.path, '.env'), 'API_TOKEN=abcdef1234567890abcdef1234567890\n');
  f.targetMoves({ other: 'another task\n' });
  await f.pass();
  assert.equal(f.run().hold, 'copy-dirty');
  assert.match(f.run().reason, /\.env/);
  assert.deepEqual(await f.listed(), { state: 'blocked', kind: 'copy-dirty', reason: f.run().reason });
  const operations = f.commits.list().length;
  for (let pass = 0; pass < 3; pass++) await f.pass();
  assert.equal(f.commits.list().length, operations, 'the same state is not tried again');
  rmSync(join(f.copy.path, '.env'));
  for (let pass = 0; pass < 3; pass++) await f.pass();
  assert.deepEqual([f.launched.length, f.run().hold], [1, null]);
  assert.equal(await f.listed(), undefined, 'nothing holds it any more');
  assert.equal(existsSync(join(f.copy.path, 'other')), true);
});

test('[SPEC-PL-7] a server that stopped during the commit of the copy takes the update up again (real Git)', async () => {
  const f = await betweenSubtasks();
  writeFileSync(join(f.copy.path, 'added'), 'first sub-task\n');
  f.targetMoves({ other: 'another task\n' });
  const { proposeCommits } = f.commits;
  let asked;
  const reached = new Promise((resolve) => (asked = resolve));
  f.commits.proposeCommits = () => {
    asked();
    return new Promise(() => {});
  };
  await f.scheduler.tick();
  await reached;
  assert.deepEqual([f.run().status, f.run().hold], ['active', 'running']);
  f.commits.proposeCommits = proposeCommits;
  const next = f.restart();
  assert.deepEqual([f.run().status, f.run().hold], ['active', 'interrupted']);
  await next.pass();
  await next.pass();
  assert.equal(f.launched.length, 1);
  assert.deepEqual(f.subjects().slice(0, 2), ['Copie : intégrer main', 'feat: the work of the task']);
});

test('[SPEC-PL-7] a clean merge the server left uncommitted is finished at the next start (real Git)', async () => {
  const f = await betweenSubtasks();
  writeFileSync(join(f.copy.path, 'added'), 'first sub-task\n');
  assert.equal((await f.workspaces.commit(f.task.id)).ok, true);
  const target = f.targetMoves({ other: 'another task\n' });
  git(f.copy.path, 'merge', '--no-ff', '--no-commit', '-m', 'Copie : intégrer main', target);
  f.scheduler.runs.update(f.scheduler.runs.open(f.task.id).id, { copyUpdate: { status: 'running' } });
  const next = f.restart();
  await next.pass();
  await next.pass();
  assert.deepEqual([f.launched.length, f.launched[0]?.merging, f.run().hold], [1, false, null]);
  assert.equal(git(f.copy.path, 'rev-parse', 'HEAD^2'), target);
  assert.equal(f.subjects()[0], 'Copie : intégrer main');
});

test('[SPEC-PL-7] a rebase left in the copy, then the lock of a dead Git, are lifted from the copy (real Git)', async () => {
  const f = await betweenSubtasks();
  writeFileSync(join(f.copy.path, 'file'), 'first sub-task\n');
  git(f.copy.path, 'commit', '-am', 'first sub-task');
  const branch = git(f.copy.path, 'symbolic-ref', 'HEAD');
  const head = f.head();
  f.targetMoves({ file: 'another task\n' });
  assert.throws(() => git(f.copy.path, 'rebase', 'main'));
  await f.pass();
  const line = async () => {
    const [entry] = parsePendingIntegrations({ integrations: await f.worktrees.pendingIntegrations() }).integrations;
    const hold = holdOf(entry.copy, entry.run);
    assert.deepEqual([hold.lines.length, hold.validate, hold.retry], [1, false, true]);
    return [hold.lines[0].text, hold.lines[0].files, hold.lines[0].abandon?.label];
  };
  assert.equal(f.run().hold, 'operation');
  assert.deepEqual(await line(), [
    'Rebase en cours dans la copie, 1 fichier encore en conflit.',
    ['file'],
    'Annuler le rebase',
  ]);
  await assert.rejects(f.worktrees.settleCopyOperation(f.id, 'finish', 'rebase'), /encore en conflit : file/);
  await assert.rejects(f.worktrees.settleCopyOperation(f.id, 'abort', 'merge'), /dans la copie n’est plus la même/);
  await f.worktrees.settleCopyOperation(f.id, 'abort', 'rebase');
  assert.deepEqual([git(f.copy.path, 'symbolic-ref', 'HEAD'), f.head()], [branch, head]);

  const lock = join(git(f.copy.path, 'rev-parse', '--absolute-git-dir'), 'index.lock');
  writeFileSync(lock, '');
  await assert.rejects(f.worktrees.settleCopyOperation(f.id, 'abort', 'lock'), /récent/);
  const old = new Date(Date.now() - 11 * 60_000);
  utimesSync(lock, old, old);
  await f.pass();
  await f.pass();
  assert.equal(f.run().hold, 'operation');
  assert.deepEqual(await line(), [
    'Un verrou Git est resté dans la copie depuis plus de 10 minutes.',
    [],
    'Retirer le verrou',
  ]);
  await f.worktrees.settleCopyOperation(f.id, 'abort', 'lock');
  await f.pass();
  await f.pass();
  assert.equal(f.run().hold, 'conflict', 'the update is made again by itself once the lock is gone');
});
