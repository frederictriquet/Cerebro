import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-UI-8] « VS Code » of the inspector of a copy: the server opens the folder of a copy named by its id.
const root = mkdtempSync(join(tmpdir(), 'cerebro-worktree-vscode-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mkdirSync(process.env.CEREBRO_DATA_DIR);
const { CerebroDatabase } = await import('../server/db.ts');
const { createWorkspace } = await import('../server/provenance.ts');
const { PeerSync } = await import('../server/peers.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { VscodeServer } = await import('../server/vscode.ts');
const { buildServer } = await import('../server/index.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
const opened = [];
let answer = async (folder) => ({ ready: true, path: `/vscode/?folder=${encodeURIComponent(folder)}` });
mock.method(VscodeServer.prototype, 'open', async (folder) => {
  opened.push(folder);
  return answer(folder);
});
const git = (path, ...args) =>
  execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const repo = join(root, 'repo');
mkdirSync(repo);
git(repo, 'init', '-b', 'main');
git(repo, 'config', 'user.email', 'test@example.com');
git(repo, 'config', 'user.name', 'Test');
writeFileSync(join(repo, 'file'), 'base\n');
git(repo, 'add', '.');
git(repo, 'commit', '-m', 'base');
const db = new CerebroDatabase();
const project = db.createProject('Atelier', repo, 'isolated');
const conversation = db.createSession(
  {
    id: randomUUID(),
    projectId: project.id,
    agent: 'codex',
    mode: 'auto',
    model: null,
    effort: null,
    prompt: 'Une conversation dans sa copie',
    title: 'Conversation',
    status: 'exited',
    agentSessionId: 'fake',
  },
  'token',
);
const workspace = await createWorkspace(db, conversation.id, project);
// A commit nobody integrated keeps the copy: the automatic cleanup removes a clean copy of a finished conversation.
writeFileSync(join(workspace.path, 'travail'), 'travail de la conversation\n');
git(workspace.path, 'add', 'travail');
git(workspace.path, 'commit', '-m', 'travail de la conversation');
after(() => {
  mock.restoreAll();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('the route opens the folder of the copy, never a path of the request', async () => {
  const app = await buildServer();
  const send = (method, url, payload) => app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
  try {
    const copy = (await send('GET', `/api/projects/${project.id}/worktrees`))
      .json()
      .worktrees.find((view) => view.sessionId === conversation.id);
    assert.ok(copy, 'the copy of the conversation is in the inventory');
    const url = `/api/worktrees/${copy.id}/vscode`;

    // A body naming another folder changes nothing: the copy is named by its id.
    const ready = await send('POST', url, { folder: '/etc' });
    assert.equal(ready.statusCode, 200, ready.body);
    assert.deepEqual(
      opened.map((folder) => realpathSync(folder)),
      [realpathSync(workspace.path)],
    );
    assert.equal(ready.json().ready, true);
    assert.match(ready.json().path, /^\/vscode\/\?folder=/);

    // The editor is still downloading: 202, the page asks again.
    answer = async () => ({ ready: false });
    const waiting = await send('POST', url);
    assert.equal(waiting.statusCode, 202);
    assert.deepEqual(waiting.json(), { ready: false });

    // A failure of the editor server reads as a 502 with its message.
    answer = async () => {
      throw new Error('serveur VS Code arrêté');
    };
    const broken = await send('POST', url);
    assert.equal(broken.statusCode, 502);
    assert.match(broken.json().error, /serveur VS Code arrêté/);

    // An unknown copy is a 404 and nothing is opened for it.
    const before = opened.length;
    answer = async (folder) => ({ ready: true, path: `/vscode/?folder=${folder}` });
    assert.equal((await send('POST', '/api/worktrees/missing/vscode')).statusCode, 404);
    assert.equal(opened.length, before);

    // The folder of the copy is gone: 409, nothing is opened.
    rmSync(workspace.path, { recursive: true, force: true });
    const gone = await send('POST', url);
    assert.equal(gone.statusCode, 409);
    assert.equal(opened.length, before);
  } finally {
    await app.close();
  }
});
