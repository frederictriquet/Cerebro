import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-PL-5] [SPEC-PL-6] [SPEC-PL-4] The whole server with its timer running, as `startServer` builds it, on the state
// of the user's instance: caps at zero (written by hand, read at start-up) and tasks waiting. Nothing starts by itself,
// neither at start-up nor after a validation; « Lancer » starts a task in a copy of its own; raising the cap lets the
// timer start the others.
const root = mkdtempSync(join(tmpdir(), 'cerebro-scheduler-server-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { parseAutomationSettings } = await import('../shared/types.ts');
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

const git = (path, ...args) =>
  execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await settle(25);
  }
  assert.fail(`timeout: ${what}`);
}

test('with the caps at zero nothing starts by itself, « Lancer » starts a task in its own copy, a raised cap starts the rest', async () => {
  // A project in its own folder, with a Git history, and three tasks analysed and waiting.
  const repo = join(root, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'file'), 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const capture = join(bin, 'cwd');
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\npwd >> '${capture}'\nexec /bin/sleep 20\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;

  const seed = new CerebroDatabase();
  const project = seed.createProject('Projet', repo, 'shared');
  seed.setProjectAutomationSettings(project.id, parseAutomationSettings({ launch: 'validated' }));
  seed.setProjectPlanningSettings(project.id, { ...DEFAULT_PLANNING_SETTINGS, parallel: 3 });
  const task = (text, { validated, question = false }) => {
    const created = seed.createTask(project.id, text, null);
    seed.updateTask(created.id, { runSettings: { agent: 'codex' }, ...(validated ? { validatedAt: 1 } : {}) });
    seed.connection
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, created_at)
         VALUES (?, ?, 'created', 'done', 'autonomous', 1)`,
      )
      .run(randomUUID(), created.id);
    seed.connection
      .prepare(
        `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
         VALUES (?, ?, 1, ?, 'Détail', 'Critère', 0.95, 'todo', 1, 1)`,
      )
      .run(randomUUID(), created.id, `Étape de ${text}`);
    if (question)
      seed.connection
        .prepare(
          `INSERT INTO task_questions (id, task_id, kind, text, options, created_at)
           VALUES ('confirm-q', ?, 'confirm', 'Lancer ?', '[]', 1)`,
        )
        .run(created.id);
    return created.id;
  };
  const waiting = task('Déjà validée', { validated: true });
  task('À valider', { validated: false, question: true });
  task('Plus tard', { validated: true });
  seed.close();
  // What the lock command of the pilot writes, before the server starts.
  writeFileSync(join(dataDir, 'scheduler.json'), JSON.stringify({ maxSessions: 0 }));

  const pickAccount = async () => ({ account: null, load: 0 });
  const app = await buildServer({ scheduler: { intervalMs: 25, pickAccount } });
  const api = async (method, url, payload) => {
    const response = await app.inject({ method, url, payload });
    return { status: response.statusCode, body: response.body ? JSON.parse(response.body) : null };
  };
  const sessions = async () => (await api('GET', '/api/sessions')).body;
  try {
    // Start-up: the timer runs, the tasks are validated, the cap is zero.
    await settle(500);
    assert.deepEqual(await sessions(), [], 'nothing at start-up');

    // A validation: answering « Lancer » to the confirmation of a task.
    const answered = await api('POST', '/api/task-questions/confirm-q/answer', { answer: 'Lancer' });
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    assert.ok(answered.body.task.validatedAt > 0, 'the task is validated');
    await settle(500);
    assert.deepEqual(await sessions(), [], 'nothing after a validation');
    assert.equal(
      new CerebroDatabase().connection.prepare('SELECT COUNT(*) AS n FROM task_runs').get().n,
      0,
      'no run has been opened',
    );

    // « Lancer » is a gesture of the owner: it starts outside the caps, in a copy made for the task.
    const launched = await api('POST', `/api/tasks/${waiting}/launch`, {});
    assert.equal(launched.status, 200, JSON.stringify(launched.body));
    assert.equal(launched.body.started, true, launched.body.reason);
    await until(
      () =>
        (() => {
          try {
            return readFileSync(capture, 'utf8').trim().split('\n').length >= 1;
          } catch {
            return false;
          }
        })(),
      'the agent started',
    );
    const [cwd] = readFileSync(capture, 'utf8').trim().split('\n');
    assert.notEqual(cwd, repo, 'the task works in a copy, in a project that works in its own folder');
    assert.match(git(cwd, 'branch', '--show-current'), /^cerebro\/session-/);
    const started = await sessions();
    assert.equal(started.length, 1);
    assert.ok(started[0].subtaskId, 'the session knows its sub-task');
    const stored = new CerebroDatabase().getTask(waiting);
    assert.equal(stored.status, 'started');
    assert.equal(stored.sessionId, started[0].id);
    await settle(400);
    assert.equal((await sessions()).length, 1, 'and nothing else starts with it');

    // Raising the cap by hand: the timer starts the two others.
    writeFileSync(join(dataDir, 'scheduler.json'), JSON.stringify({ maxSessions: 4 }));
    for (let i = 0; i < 200 && (await sessions()).length < 3; i++) await settle(25);
    const all = await sessions();
    assert.equal(all.length, 3, 'the cap of zero was what held them');
    assert.deepEqual(new Set(all.map((session) => session.subtaskId).filter(Boolean)).size, 3, 'one sub-task each');
  } finally {
    // A session still starting cannot be killed yet: try again until none is left.
    for (let i = 0; i < 200; i++) {
      const open = (await sessions()).filter((session) => session.status !== 'exited');
      if (open.length === 0) break;
      for (const session of open) await api('POST', `/api/sessions/${session.id}/kill`);
      await settle(50);
    }
    await app.close();
  }
});
