import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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
const { createWorkspace, createWorkspaceInContext, sessionWorkspaces, PROJECT_CHANGED } =
  await import('../server/provenance.ts');
const { WorktreeManager } = await import('../server/worktrees.ts');
const { AutomaticCommits } = await import('../server/automatic-commits.ts');
const { automaticCommitContexts } = await import('../server/automatic-commit-routes.ts');
const { createServices } = await import('../server/services.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { TaskWorkspaces, retryWhileProjectChanges } = await import('../server/task-workspaces.ts');
const { holdOf } = await import('../web/src/integrations/integration-model.ts');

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
  const session = () => {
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

const { rememberWorktree } = await import('../server/worktrees.ts');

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
