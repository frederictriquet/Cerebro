import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { writtenBy } from './fixtures/fake-agent-output.mjs';

const root = mkdtempSync(join(tmpdir(), 'cerebro-worktree-tests-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.HOME = root;
(await import('../server/config.ts')).ensureDataDirs();
const { CerebroDatabase } = await import('../server/db.ts');
const { createWorkspace, joinWorkspace, sessionProvenance, workspaceFor } = await import('../server/provenance.ts');
const { WorktreeManager, rememberWorktree } = await import('../server/worktrees.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { normalizeRegenerablePath } = await import('../shared/worktrees.ts');
const { isAlive, processTree, signalProcesses } = await import('../server/proc.ts');
const git = (path, ...args) =>
  execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// A session resumed here runs in a detached holder (server/holder.ts) that outlives this file unless stopped: init
// adopts it, with its agent, in a copy deleted below, and a socket still open to it keeps this file from returning.
// Any process naming a path under `root` (a holder's config) or working inside it (an agent) is a leftover.
function leftoverProcesses() {
  let entries = [];
  try {
    entries = readdirSync('/proc');
  } catch {
    // No /proc (not Linux): nothing to find, like server/proc.ts.
  }
  const found = new Map();
  for (const entry of entries) {
    const pid = Number(entry);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    try {
      const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (command.some((arg) => arg.startsWith(`${root}/`)) || readlinkSync(`/proc/${pid}/cwd`).startsWith(`${root}/`))
        for (const info of processTree(pid)) found.set(info.pid, info);
    } catch {
      // Exited meanwhile, or not ours.
    }
  }
  return [...found.values()];
}
const commandLine = (pid) => {
  try {
    return `${pid} ${readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim()}`;
  } catch {
    return `${pid}`;
  }
};
after(async () => {
  const leftovers = leftoverProcesses();
  const commands = leftovers.map(({ pid }) => commandLine(pid));
  try {
    signalProcesses(leftovers, 'SIGTERM');
    for (let i = 0; i < 30 && leftovers.some(isAlive); i++) await new Promise((r) => setTimeout(r, 100));
    signalProcesses(leftovers, 'SIGKILL');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.deepEqual(commands, [], 'processes left running by these tests, now stopped');
});
async function fixture(run, initialDirty = false) {
  const directory = mkdtempSync(join(root, 'case-'));
  const repo = join(directory, 'source');
  mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'file'), 'base\n');
  writeFileSync(join(repo, '.gitignore'), 'ignored\nnode_modules/\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  mkdirSync(join(repo, 'node_modules', 'dependency'), { recursive: true });
  writeFileSync(join(repo, 'node_modules', 'dependency', 'index.js'), 'module.exports = true;\n');
  if (initialDirty === true || initialDirty === 'untracked-too')
    writeFileSync(join(repo, 'file'), 'changes already in project\n');
  if (initialDirty === 'untracked-too') writeFileSync(join(repo, 'extra'), 'untracked in project\n');
  if (typeof initialDirty === 'function') initialDirty(repo);
  let db = new CerebroDatabase(join(directory, 'db.sqlite'));
  const project = db.createProject('Project', repo, 'isolated');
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
      title: 'Conversation',
      status: 'exited',
      agentSessionId: 'fake',
    },
    'token',
  );
  const workspace = await createWorkspace(db, id, project);
  let services = createServices(db);
  let manager = new WorktreeManager(db, services);
  assert.equal(lstatSync(join(workspace.path, 'node_modules')).isSymbolicLink(), true);
  const view = async () => {
    const listing = await manager.list(project.id);
    return listing.worktrees.find((w) => w.sessionId === id);
  };
  const untilFinished = async (operation) => {
    for (let i = 0; i < 500; i++) {
      const current = await manager.get(operation.worktreeId);
      if (current.operation?.id === operation.id && current.operation.status !== 'running') return current.operation;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('Operation timeout');
  };
  const merge = async () => {
    const v = await view();
    const p = await manager.prepareAction(v.id, 'merge');
    const op = await manager.start(v.id, 'merge', p.token);
    return untilFinished(op);
  };
  const commit = (text = 'session work') => {
    writeFileSync(join(workspace.path, 'file'), text + '\n');
    git(workspace.path, 'commit', '-am', text);
    return git(workspace.path, 'rev-parse', 'HEAD');
  };
  const f = {
    repo,
    project,
    id,
    workspace,
    view,
    merge,
    commit,
    untilFinished,
    get db() {
      return db;
    },
    get manager() {
      return manager;
    },
    get services() {
      return services;
    },
    restart: async () => {
      await manager.shutdown();
      db.close();
      db = new CerebroDatabase(join(directory, 'db.sqlite'));
      services = createServices(db);
      manager = new WorktreeManager(db, services);
    },
  };
  try {
    await run(f);
  } finally {
    await manager.shutdown();
    db.close();
  }
}

test('global/project inventory includes primary, managed and external worktrees with explicit targets', async () =>
  fixture(async (f) => {
    const external = join(root, randomUUID() + ' external');
    git(f.repo, 'worktree', 'add', '-b', 'external', external);
    const list = await f.manager.list(f.project.id);
    assert.equal(list.worktrees.length, 3);
    const own = await f.view();
    assert.equal(own.targetBranch, 'refs/heads/main');
    assert.equal(own.dirty, 0);
    assert.equal(own.ahead, 0);
    assert.equal(own.integration, 'integrated');
    assert.equal(own.managed, true);
    const primary = list.worktrees.find((w) => w.path === f.repo);
    assert.equal(primary.primary, true);
    assert.ok(primary.removeBlockers.length);
    const ext = list.worktrees.find((w) => w.path === external);
    assert.equal(ext.managed, false);
    assert.ok(ext.removeBlockers.length);
  }));

test('[SPEC-WS-2] an inventory reads the worktrees of a repository once for all its copies', async () =>
  fixture(async (f) => {
    for (let i = 0; i < 6; i++) git(f.repo, 'worktree', 'add', '-b', `extra-${i}`, join(root, `${randomUUID()} extra`));
    // The first reading discovers the copies; the next one inspects them as records.
    await f.manager.list(f.project.id);
    const bin = mkdtempSync(join(root, 'git-shim-'));
    const calls = join(bin, 'calls');
    const real = execFileSync('which', ['git']).toString().trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$@" >> '${calls}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
    const previous = process.env.PATH;
    process.env.PATH = `${bin}:${previous}`;
    try {
      const inventory = await f.manager.list(f.project.id);
      assert.ok(inventory.worktrees.length >= 8, 'the copies are listed');
      const listings = readFileSync(calls, 'utf8')
        .split('\n')
        .filter((line) => /worktree list/.test(line));
      assert.ok(
        listings.length <= 3,
        `${listings.length} readings of the worktree list for ${inventory.worktrees.length} copies`,
      );
    } finally {
      process.env.PATH = previous;
    }
  }));

/** Runs `read` with a `git` that logs the subcommand and the folder of each call; returns the calls as `sub path`. */
async function gitCallsDuring(read, failing = '') {
  const bin = mkdtempSync(join(root, 'git-shim-'));
  const calls = join(bin, 'calls');
  const real = execFileSync('which', ['git']).toString().trim();
  const script = `#!/bin/sh
folder="$2"; shift 2
sub=""; skip=0
for a in "$@"; do
  if [ "$skip" = 1 ]; then skip=0; continue; fi
  case "$a" in -c) skip=1 ;; -*) ;; *) sub="$a"; break ;; esac
done
echo "$sub $folder" >> '${calls}'
${failing}
exec '${real}' -C "$folder" "$@"
`;
  writeFileSync(join(bin, 'git'), script, { mode: 0o755 });
  const previous = process.env.PATH;
  process.env.PATH = `${bin}:${previous}`;
  try {
    await read();
    return existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(Boolean) : [];
  } finally {
    process.env.PATH = previous;
  }
}
const countOf = (calls, sub) => calls.filter((call) => call.startsWith(`${sub} `)).length;

test('[SPEC-WS-2] a cold reading of 8 copies asks Git once per repository, and twice per copy', async () =>
  fixture(async (f) => {
    for (let i = 0; i < 7; i++) git(f.repo, 'worktree', 'add', '-b', `extra-${i}`, join(root, `${randomUUID()} extra`));
    await f.manager.list(f.project.id);
    let inventory;
    const calls = await gitCallsDuring(async () => {
      inventory = await f.manager.list(f.project.id);
    });
    assert.equal(inventory.worktrees.filter((view) => !view.primary).length, 8);
    assert.equal(inventory.worktrees.length, 9, 'the copies and the primary worktree');
    for (const view of inventory.worktrees) assert.equal(view.error, null, view.path);
    // Per worktree: its status and its ignored files. Nothing else: its directories come from its `.git` file, its
    // head and its target from the listing and the branches of the repository, read once.
    assert.equal(countOf(calls, 'rev-parse'), 0, calls.join('\n'));
    assert.equal(countOf(calls, 'rev-list'), 0, 'copies at the target commit have nothing ahead or behind');
    assert.equal(countOf(calls, 'ls-files'), 9);
    assert.equal(countOf(calls, 'status'), 9 + 1, 'each worktree, and the target folder once for all of them');
    assert.equal(countOf(calls, 'for-each-ref') <= 2, true, 'the branches once, the merge refs once');
    assert.equal(countOf(calls, 'worktree') <= 3, true);
    assert.equal(
      calls.some((call) => call.startsWith('symbolic-ref ')),
      false,
    );
  }));

test('[SPEC-WS-2] when the branches of the repository cannot be read at once, each copy asks Git for its own', async () =>
  fixture(async (f) => {
    for (let i = 0; i < 3; i++) git(f.repo, 'worktree', 'add', '-b', `extra-${i}`, join(root, `${randomUUID()} extra`));
    f.commit('ahead');
    await f.manager.list(f.project.id);
    await f.manager.forecastQueue;
    let inventory;
    const calls = await gitCallsDuring(async () => {
      inventory = await f.manager.list(f.project.id);
    }, `for a in "$@"; do last="$a"; done\nif [ "$sub" = for-each-ref ] && [ "$last" = refs/heads/ ]; then echo 'fatal: simulated' >&2; exit 128; fi`);
    for (const view of inventory.worktrees) assert.equal(view.error, null, `${view.path}: ${view.error}`);
    const own = inventory.worktrees.find((view) => view.sessionId === f.id);
    assert.equal(own.targetHead, git(f.repo, 'rev-parse', 'refs/heads/main'), 'the target head, asked to Git');
    assert.equal(own.ahead, 1);
    assert.equal(countOf(calls, 'rev-parse') >= 5, true, 'one question per worktree for its target');
  }));

test('[SPEC-WS-2] the views of an inventory keep the order of the records, whichever copy is read first', async () =>
  fixture(async (f) => {
    for (let i = 0; i < 12; i++)
      git(f.repo, 'worktree', 'add', '-b', `order-${i}`, join(root, `${randomUUID()} extra`));
    await f.manager.list(f.project.id);
    const inventory = await f.manager.list(f.project.id);
    const recorded = f.db.connection
      .prepare('SELECT data FROM worktree_inventory ORDER BY rowid')
      .all()
      .map((row) => JSON.parse(row.data))
      .filter((record) => !record.removedAt)
      .map((record) => record.id);
    assert.deepEqual(
      inventory.worktrees.map((view) => view.id),
      recorded,
    );
    assert.ok(recorded.length >= 13);
  }));

test('[SPEC-WS-2] the inventory lists the targets of a repository once, and the views of a pass carry none', async () =>
  fixture(async (f) => {
    const external = join(root, `${randomUUID()} external`);
    git(f.repo, 'worktree', 'add', '-b', 'external', external);
    const inventory = await f.manager.list(f.project.id);
    const own = inventory.worktrees.find((view) => view.sessionId === f.id);
    assert.deepEqual(own.targets, [], 'no list of its own on the wire');
    const shared = inventory.repositories[own.commonDir];
    assert.deepEqual(
      shared.map((target) => target.branch).sort(),
      ['refs/heads/external', 'refs/heads/main', own.branch].sort(),
    );
    assert.equal(shared.find((target) => target.branch === 'refs/heads/external').path, external);
    // What a view of the detail has inline: the same, without the copy itself.
    const detail = await f.manager.get(own.id);
    assert.deepEqual(
      detail.targets,
      shared.filter((target) => target.path !== own.path),
    );
  }));

/** The views of the inventory and of the detail say the same, whatever they are: a list read is not a lesser read. */
async function assertListedLikeDetailed(f, label) {
  await f.manager.list(f.project.id);
  // The conflict forecast is computed in the background: null until it is done, the same for a list and a detail.
  await f.manager.forecastQueue;
  const inventory = await f.manager.list(f.project.id);
  assert.ok(inventory.worktrees.length >= 2, label);
  for (const listed of inventory.worktrees) {
    const detailed = await f.manager.get(listed.id);
    const { targets: listedTargets, ...listedRest } = listed;
    const { targets: detailedTargets, ...detailedRest } = detailed;
    assert.deepEqual(listedRest, detailedRest, `${label}: ${listed.path}`);
    assert.deepEqual(listedTargets, []);
    assert.deepEqual(
      detailedTargets,
      inventory.repositories[listed.commonDir].filter((target) => target.path !== listed.path),
      label,
    );
  }
  return inventory;
}

test('[SPEC-WS-2] a listed view equals the detailed one: clean, ahead, behind, dirty, dirty target', async () =>
  fixture(async (f) => {
    let inventory = await assertListedLikeDetailed(f, 'clean');
    const clean = inventory.worktrees.find((view) => view.sessionId === f.id);
    assert.equal(clean.integration, 'integrated');
    f.commit('ahead');
    inventory = await assertListedLikeDetailed(f, 'ahead');
    const ahead = inventory.worktrees.find((view) => view.sessionId === f.id);
    assert.equal(ahead.ahead, 1);
    assert.equal(ahead.integration, 'pending');
    git(f.repo, 'config', 'user.email', 'test@example.com');
    writeFileSync(join(f.repo, 'other'), 'target work\n');
    git(f.repo, 'add', 'other');
    git(f.repo, 'commit', '-m', 'target moves');
    inventory = await assertListedLikeDetailed(f, 'ahead and behind');
    const both = inventory.worktrees.find((view) => view.sessionId === f.id);
    assert.deepEqual([both.ahead, both.behind], [1, 1]);
    writeFileSync(join(f.workspace.path, 'dirty'), 'uncommitted\n');
    await assertListedLikeDetailed(f, 'dirty copy');
    writeFileSync(join(f.repo, 'dirty-target'), 'uncommitted in the target\n');
    inventory = await assertListedLikeDetailed(f, 'dirty target');
    assert.equal(inventory.worktrees.find((view) => view.sessionId === f.id).targetDirty, 1);
  }));

test('[SPEC-WS-2] a listed view equals the detailed one for an integrated copy, before and after the target is pushed', async () =>
  fixture(async (f) => {
    const remote = join(f.repo, '..', 'remote.git');
    git(f.repo, 'init', '--bare', remote);
    git(f.repo, 'remote', 'add', 'origin', remote);
    git(f.repo, 'push', '-u', 'origin', 'main');
    let inventory = await assertListedLikeDetailed(f, 'at the pushed target');
    assert.equal(inventory.worktrees.find((view) => view.sessionId === f.id).published, true);
    f.commit();
    assert.equal((await f.merge()).status, 'succeeded');
    inventory = await assertListedLikeDetailed(f, 'integrated, not pushed');
    assert.equal(inventory.worktrees.find((view) => view.sessionId === f.id).published, false);
    git(f.repo, 'push', 'origin', 'main');
    inventory = await assertListedLikeDetailed(f, 'pushed');
    assert.equal(inventory.worktrees.find((view) => view.sessionId === f.id).published, true);
  }));

test('[SPEC-WS-2] a copy whose folder is gone does not fail the inventory of the others, whichever comes first', async () =>
  fixture(async (f) => {
    const folders = [];
    for (let i = 0; i < 3; i++) {
      const folder = join(root, `${randomUUID()} extra`);
      git(f.repo, 'worktree', 'add', '-b', `gone-${i}`, folder);
      folders.push(folder);
    }
    await f.manager.list(f.project.id);
    const order = f.db.connection
      .prepare('SELECT data FROM worktree_inventory')
      .all()
      .map((row) => JSON.parse(row.data).path)
      .filter((path) => folders.includes(path));
    // The first copy of the pass is the one whose folder disappears.
    rmSync(order[0], { recursive: true, force: true });
    const inventory = await f.manager.list(f.project.id);
    const found = new Map(inventory.worktrees.map((view) => [view.path, view]));
    for (const folder of order.slice(1))
      assert.equal(found.get(folder)?.branch?.startsWith('refs/heads/gone-'), true, folder);
    assert.ok(found.get(f.repo)?.branch, 'the primary copy is read');
  }));

async function discoverBeforeProvenance(f) {
  f.db.connection.prepare('DELETE FROM worktree_inventory').run();
  f.db.connection.prepare('DELETE FROM session_workspaces WHERE session_id=?').run(f.id);
  const inventory = await f.manager.list(f.project.id);
  const discovered = inventory.worktrees.find((view) => view.path === f.workspace.root);
  assert.equal(discovered.managed, false);
  assert.equal(discovered.session, null);
  f.db.connection.prepare('INSERT INTO session_workspaces VALUES (?,?)').run(f.id, JSON.stringify(f.workspace));
  return discovered;
}

test('workspace registration associates a copy already discovered without its provenance', async () =>
  fixture(async (f) => {
    const discovered = await discoverBeforeProvenance(f);
    writeFileSync(join(f.workspace.root, 'new'), 'conversation work\n');
    const refs = git(f.repo, 'show-ref');
    const indexPath = git(f.workspace.root, 'rev-parse', '--git-path', 'index');
    const index = readFileSync(indexPath);
    const sourceIndex = readFileSync(join(f.repo, '.git/index'));
    await rememberWorktree(f.db, f.workspace);
    const own = await f.manager.get(discovered.id);
    assert.equal(own.managed, true);
    assert.equal(own.sessionId, f.id);
    assert.equal(own.session.title, 'Conversation');
    assert.equal(own.sessionTitle, 'Conversation');
    assert.equal(own.createdAt, f.workspace.createdAt);
    assert.equal(own.expectedBranch, `refs/heads/${f.workspace.branch}`);
    assert.equal(own.targetBranch, 'refs/heads/main');
    assert.deepEqual(own.changesSinceCreation, { count: 1, files: ['new'], inheritedCount: 0, needsReviewCount: 0 });
    assert.equal(readFileSync(join(f.workspace.root, 'new'), 'utf8'), 'conversation work\n');
    assert.equal(git(f.repo, 'show-ref'), refs);
    assert.deepEqual(readFileSync(indexPath), index);
    assert.deepEqual(readFileSync(join(f.repo, '.git/index')), sourceIndex);
    assert.equal((await f.manager.list()).worktrees.filter((view) => view.path === f.workspace.root).length, 1);
  }));

test('inventory repairs persisted unassociated copies from workspace records after restart', async () =>
  fixture(async (f) => {
    const discovered = await discoverBeforeProvenance(f);
    const external = join(root, randomUUID());
    git(f.repo, 'worktree', 'add', '-b', 'external', external);
    f.db.updateSession(f.id, { title: 'Still here', status: 'idle' });
    await f.restart();
    const inventory = await f.manager.list(f.project.id);
    assert.deepEqual(inventory.errors, []);
    const own = inventory.worktrees.find((view) => view.id === discovered.id);
    assert.equal(own.managed, true);
    assert.equal(own.session.id, f.id);
    assert.equal(own.session.title, 'Still here');
    assert.equal(inventory.worktrees.filter((view) => view.managed && !view.primary).length, 1);
    assert.equal(inventory.worktrees.find((view) => view.path === external).managed, false);
    assert.equal(inventory.worktrees.find((view) => view.primary).managed, false);
    await f.manager.target(own.id, 'refs/heads/external');
    await rememberWorktree(f.db, f.workspace);
    await f.restart();
    const restored = await f.manager.get(own.id);
    assert.equal(restored.id, own.id);
    assert.equal(restored.targetBranch, 'refs/heads/external');
    assert.equal(restored.createdAt, f.workspace.createdAt);
    assert.equal(restored.session.id, f.id);
  }));

test('deleting a conversation and then its project retains files and globally discoverable identity across restart', async () =>
  fixture(async (f) => {
    writeFileSync(join(f.workspace.path, 'uncommitted'), 'valuable\n');
    f.commit();
    const sessions = new SessionManager(f.db, f.services);
    await sessions.delete(f.id);
    let list = await f.manager.list(f.project.id);
    let own = list.worktrees.find((w) => w.sessionId === f.id);
    assert.equal(own.session, null);
    assert.equal(own.projectName, 'Project');
    assert.equal(own.dirty, 1);
    assert.equal(own.ahead, 1);
    assert.equal(readFileSync(join(own.path, 'uncommitted'), 'utf8'), 'valuable\n');
    f.db.deleteProject(f.project.id);
    await f.restart();
    list = await f.manager.list();
    own = list.worktrees.find((w) => w.sessionId === f.id);
    assert.ok(own);
    assert.equal(own.projectExists, false);
    assert.equal(own.session, null);
    assert.ok(existsSync(own.path));
  }));

test('merge then continued conversation reopens pending work on the same branch, across repeated merges/restart', async () =>
  fixture(async (f) => {
    const first = f.commit('first');
    const operation = await f.merge();
    assert.equal(operation.status, 'succeeded', JSON.stringify(operation));
    assert.equal(git(f.repo, 'rev-parse', 'HEAD'), first);
    let own = await f.view();
    assert.equal(own.integration, 'integrated');
    assert.equal(own.ahead, 0);
    assert.ok(existsSync(own.path));
    assert.equal(git(own.path, 'symbolic-ref', '--short', 'HEAD'), f.workspace.branch);
    writeFileSync(join(own.path, 'next'), 'continued\n');
    own = await f.view();
    assert.equal(own.dirty, 1);
    assert.equal(own.ahead, 0);
    assert.equal(own.integration, 'pending');
    assert.ok(own.removeBlockers.length);
    git(own.path, 'add', 'next');
    git(own.path, 'commit', '-m', 'continued');
    own = await f.view();
    assert.equal(own.dirty, 0);
    assert.equal(own.ahead, 1);
    assert.equal(own.integration, 'pending');
    assert.equal((await f.merge()).status, 'succeeded');
    assert.equal(git(f.repo, 'for-each-ref', 'refs/cerebro/merges/'), '');
    await f.restart();
    own = await f.view();
    assert.equal(own.integration, 'integrated');
    assert.equal(own.ahead, 0);
    assert.equal(git(f.repo, 'show', 'HEAD:next'), 'continued');
  }));

test('dirty source, target, active sessions, command use and missing targets block unsafe actions', async () =>
  fixture(async (f) => {
    f.commit();
    let own = await f.view();
    writeFileSync(join(own.path, 'new'), 'not committed');
    await assert.rejects(f.manager.prepareAction(own.id, 'merge'), /modifié/);
    rmSync(join(own.path, 'new'));
    writeFileSync(join(f.repo, 'file'), 'human local\n');
    await assert.rejects(f.manager.prepareAction(own.id, 'merge'), /cible doit être propre/);
    assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), 'human local\n');
    git(f.repo, 'restore', 'file');
    f.db.updateSession(f.id, { status: 'running' });
    await assert.rejects(f.manager.prepareAction(own.id, 'merge'), /Session/);
    f.db.updateSession(f.id, { status: 'idle' });
    assert.ok((await f.view()).mergeBlockers.length === 0);
    assert.ok((await f.view()).removeBlockers.some((s) => s.includes('Session')));
    f.db.updateSession(f.id, { status: 'exited' });
    const fake = { id: 'command', cwd: own.path, status: 'running' };
    f.db.connection.prepare('INSERT INTO command_runs VALUES (?,?,?)').run(fake.id, 'task', JSON.stringify(fake));
    await assert.rejects(f.manager.prepareAction(own.id, 'merge'), /commande/);
    f.db.connection.prepare('DELETE FROM command_runs').run();
    await assert.rejects(f.manager.target(own.id, 'refs/heads/nonexistent'), /Choisissez/);
  }));

test('stale confirmations are refused and merge conflicts preserve both branches and worktree files', async () =>
  fixture(async (f) => {
    // A merge launched before the conflict forecast is known: it stays unknown here.
    f.manager.forecast = () => null;
    f.commit('source');
    let own = await f.view();
    const plan = await f.manager.prepareAction(own.id, 'merge');
    writeFileSync(join(f.repo, 'other'), 'new target');
    git(f.repo, 'add', '.');
    git(f.repo, 'commit', '-m', 'target change');
    await assert.rejects(f.manager.start(own.id, 'merge', plan.token), /changé/);
    writeFileSync(join(f.repo, 'file'), 'target conflicting\n');
    git(f.repo, 'commit', '-am', 'conflict');
    const sourceHead = git(own.path, 'rev-parse', 'HEAD');
    const targetHead = git(f.repo, 'rev-parse', 'HEAD');
    const failed = await f.merge();
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /conflits éventuels/);
    assert.equal(git(own.path, 'rev-parse', 'HEAD'), sourceHead);
    assert.equal(git(f.repo, 'rev-parse', 'HEAD'), targetHead);
    assert.ok(existsSync(join(f.repo, '.git/MERGE_HEAD')));
    assert.equal(readFileSync(join(own.path, 'file'), 'utf8'), 'source\n');
    own = await f.view();
    assert.ok(own.mergeBlockers.some((s) => s.includes('cible doit être propre')));
    assert.equal(own.integration, 'pending');
    assert.equal(git(f.repo, 'for-each-ref', 'refs/cerebro/merges/'), '');
  }));

test('removal requires integration, no local/ignored files and no live session; branch remains recoverable', async () =>
  fixture(async (f) => {
    f.commit();
    let own = await f.view();
    await assert.rejects(f.manager.prepareAction(own.id, 'remove'), /commits restent/);
    assert.equal((await f.merge()).status, 'succeeded');
    writeFileSync(join(own.path, 'ignored'), 'config');
    own = await f.view();
    assert.equal(own.ignored, 1);
    await assert.rejects(f.manager.prepareAction(own.id, 'remove'), /ignoré/);
    rmSync(join(own.path, 'ignored'));
    f.db.updateSession(f.id, { status: 'idle' });
    await assert.rejects(f.manager.prepareAction(own.id, 'remove'), /Session/);
    f.db.updateSession(f.id, { status: 'exited' });
    const plan = await f.manager.prepareAction(own.id, 'remove');
    await f.manager.start(own.id, 'remove', plan.token);
    await f.manager.shutdown();
    assert.equal(existsSync(own.path), false);
    assert.equal(git(f.repo, 'rev-parse', f.workspace.branch), git(f.repo, 'rev-parse', 'HEAD'));
    assert.ok(workspaceFor(f.db, f.id).removedAt);
    const result = (await f.manager.list()).worktrees;
    assert.ok(!result.some((w) => w.id === own.id));
    assert.equal(f.db.getSession(f.id).title, 'Conversation');
    // Without its branch, the copy cannot be recreated: the conversation stays as it was.
    git(f.repo, 'branch', '-D', f.workspace.branch);
    const sessions = new SessionManager(f.db, f.services);
    await assert.rejects(sessions.resume(f.id), /n’existe plus/);
    assert.equal(existsSync(own.path), false);
    assert.ok(workspaceFor(f.db, f.id).removedAt);
  }));

test('an integrated orphan can remove its shared dependency link without touching source dependencies', async () =>
  fixture(async (f) => {
    const own = await f.view();
    f.db.updateSession(f.id, { status: 'exited' });
    await new SessionManager(f.db, f.services).delete(f.id);
    assert.equal(f.db.getSession(f.id), null);
    assert.equal(lstatSync(join(own.path, 'node_modules')).isSymbolicLink(), true);
    const plan = await f.manager.prepareAction(own.id, 'remove');
    await f.manager.start(own.id, 'remove', plan.token);
    await f.manager.shutdown();
    assert.equal(existsSync(own.path), false);
    assert.equal(
      readFileSync(join(f.repo, 'node_modules', 'dependency', 'index.js'), 'utf8'),
      'module.exports = true;\n',
    );
  }));

test('merges serialize actions, defer interactive input, and obey hooks', async () =>
  fixture(async (f) => {
    f.commit();
    writeFileSync(join(f.repo, 'target'), 'target');
    git(f.repo, 'add', '.');
    git(f.repo, 'commit', '-m', 'diverge');
    // A non-fast-forward merge exercises the standard pre-merge-commit hook.
    writeFileSync(join(f.repo, '.git/hooks/pre-merge-commit'), '#!/bin/sh\nsleep 0.3\necho refused >&2\nexit 1\n', {
      mode: 0o755,
    });
    const own = await f.view();
    const p = await f.manager.prepareAction(own.id, 'merge');
    const operation = await f.manager.start(own.id, 'merge', p.token);
    assert.throws(() => f.services.gate.assertAvailable(own.path), /opération Git/);
    let delivered = false;
    assert.equal(
      f.services.gate.deferInput(own.path, () => {
        delivered = true;
      }),
      true,
    );
    await assert.rejects(f.manager.start(own.id, 'merge', p.token), /déjà utilisée/);
    const result = await f.untilFinished(operation);
    assert.equal(result.status, 'failed');
    assert.match(result.output, /refused/);
    assert.equal(delivered, true);
    assert.doesNotThrow(() => f.services.gate.assertAvailable(own.path));
  }));

test('a failing deferred input neither skips the next ones nor escapes the release of a running merge', async () =>
  fixture(async (f) => {
    f.commit();
    writeFileSync(join(f.repo, 'target'), 'target');
    git(f.repo, 'add', '.');
    git(f.repo, 'commit', '-m', 'diverge');
    writeFileSync(join(f.repo, '.git/hooks/pre-merge-commit'), '#!/bin/sh\nsleep 0.3\nexit 1\n', { mode: 0o755 });
    const unhandled = [];
    const onUnhandled = (cause) => unhandled.push(cause);
    process.on('unhandledRejection', onUnhandled);
    const logged = [];
    const error = console.error;
    console.error = (...args) => logged.push(args.join(' '));
    try {
      const own = await f.view();
      const p = await f.manager.prepareAction(own.id, 'merge');
      const operation = await f.manager.start(own.id, 'merge', p.token);
      let delivered = false;
      f.services.gate.deferInput(own.path, () => {
        throw new Error('terminal fermé');
      });
      f.services.gate.deferInput(own.path, () => {
        delivered = true;
      });
      const result = await f.untilFinished(operation);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(result.status, 'failed');
      assert.equal(delivered, true);
      assert.deepEqual(unhandled, []);
      assert.ok(
        logged.some((line) => /terminal fermé/.test(line)),
        logged.join('\n'),
      );
      assert.doesNotThrow(() => f.services.gate.assertAvailable(own.path));
    } finally {
      console.error = error;
      process.off('unhandledRejection', onUnhandled);
    }
    // Released from a caller's finally, the original error is the one that surfaces.
    const release = f.services.gate.lock([f.workspace.root]);
    f.services.gate.deferInput(f.workspace.root, () => {
      throw new Error('envoi');
    });
    console.error = () => {};
    try {
      assert.throws(() => {
        try {
          throw new Error('origine');
        } finally {
          release();
        }
      }, /origine/);
    } finally {
      console.error = error;
    }
  }));

test('target branch is explicit and never follows an unrelated checkout automatically', async () =>
  fixture(async (f) => {
    f.commit();
    git(f.repo, 'checkout', '-b', 'alternate');
    let own = await f.view();
    assert.equal(own.targetBranch, 'refs/heads/main');
    assert.equal(own.targetPath, null);
    assert.ok(own.mergeBlockers.some((s) => s.includes('ouverte')));
    await f.manager.target(own.id, 'refs/heads/alternate');
    assert.equal((await f.merge()).status, 'succeeded');
    assert.notEqual(git(f.repo, 'rev-parse', 'main'), git(f.repo, 'rev-parse', 'alternate'));
    await f.restart();
    own = await f.view();
    assert.equal(own.targetBranch, 'refs/heads/alternate');
    assert.equal(own.integration, 'integrated');
  }));

test('a removal confirmation becomes invalid as soon as conversation produces a new commit', async () =>
  fixture(async (f) => {
    f.commit();
    assert.equal((await f.merge()).status, 'succeeded');
    const own = await f.view();
    const plan = await f.manager.prepareAction(own.id, 'remove');
    f.commit('continued after confirmation');
    await assert.rejects(f.manager.start(own.id, 'remove', plan.token), /changé/);
    assert.ok(existsSync(own.path));
    assert.equal((await f.view()).ahead, 1);
  }));

test('ordinary Git merges outside Cerebro are detected without any historical merged flag', async () =>
  fixture(async (f) => {
    f.commit();
    git(f.repo, 'merge', '--ff-only', f.workspace.branch);
    assert.equal((await f.view()).integration, 'integrated');
    f.commit('another change');
    assert.equal((await f.view()).integration, 'pending');
  }));

test('an integrated copy is published once its commits reach the target upstream', async () =>
  fixture(async (f) => {
    assert.equal((await f.view()).published, null);
    const remote = join(f.repo, '..', 'remote.git');
    git(f.repo, 'init', '--bare', remote);
    git(f.repo, 'remote', 'add', 'origin', remote);
    git(f.repo, 'push', '-u', 'origin', 'main');
    assert.equal((await f.view()).published, true);
    f.commit();
    assert.equal((await f.view()).published, null);
    assert.equal((await f.merge()).status, 'succeeded');
    assert.equal((await f.view()).published, false);
    git(f.repo, 'push', 'origin', 'main');
    assert.equal((await f.view()).published, true);
  }));

test('resume after merge keeps the same conversation and cwd (fake CLI, no model)', async () =>
  fixture(async (f) => {
    f.commit();
    assert.equal((await f.merge()).status, 'succeeded');
    const bin = join(root, randomUUID());
    mkdirSync(bin);
    const captured = join(bin, 'cwd');
    writeFileSync(join(bin, 'codex'), `#!/bin/sh\npwd > '${captured}'\nexec /bin/sleep 2\n`, { mode: 0o755 });
    const previous = process.env.PATH;
    process.env.PATH = `${bin}:${previous}`;
    const sessions = new SessionManager(f.db, f.services);
    try {
      const resumed = await sessions.resume(f.id);
      assert.equal(resumed.id, f.id);
      assert.equal((await writtenBy(captured)).trim(), f.workspace.path);
      await sessions.terminate(f.id);
    } finally {
      process.env.PATH = previous;
      await sessions.terminate(f.id);
      await sessions.shutdown();
    }
  }));

test('legacy session workspace records are backfilled before deletion and retain final labels', async () =>
  fixture(async (f) => {
    f.db.connection.prepare('DELETE FROM worktree_inventory').run();
    const old = workspaceFor(f.db, f.id);
    delete old.projectId;
    delete old.projectName;
    delete old.projectRoot;
    delete old.targetBranch;
    f.db.connection.prepare('UPDATE session_workspaces SET data=? WHERE session_id=?').run(JSON.stringify(old), f.id);
    f.db.updateSession(f.id, { title: 'Renamed conversation' });
    f.db.updateProject(f.project.id, { name: 'Renamed project' });
    await new SessionManager(f.db, f.services).deleteProject(f.project.id);
    await f.restart();
    const own = (await f.manager.list()).worktrees.find((w) => w.sessionId === f.id);
    assert.ok(own);
    assert.equal(own.projectName, 'Renamed project');
    assert.equal(own.sessionTitle, 'Renamed conversation');
    assert.equal(own.session, null);
  }));

test('unfinished operation results are restored as interrupted without replaying Git', async () =>
  fixture(async (f) => {
    f.commit();
    const own = await f.view();
    const target = git(f.repo, 'rev-parse', 'HEAD');
    const operation = {
      id: randomUUID(),
      worktreeId: own.id,
      kind: 'merge',
      status: 'running',
      targetBranch: own.targetBranch,
      sourceHead: own.head,
      targetHead: target,
      resultHead: null,
      output: '',
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
    };
    f.db.connection
      .prepare('INSERT INTO worktree_operations VALUES (?,?)')
      .run(operation.id, JSON.stringify(operation));
    await f.restart();
    const restored = await f.view();
    assert.equal(restored.operation.status, 'interrupted');
    assert.equal(git(f.repo, 'rev-parse', 'HEAD'), target);
    assert.equal(restored.ahead, 1);
  }));

test('merge refs left by an interrupted server are purged at the next inventory; other Cerebro refs stay', async () =>
  fixture(async (f) => {
    const head = f.commit();
    git(f.repo, 'update-ref', `refs/cerebro/merges/${randomUUID()}`, head);
    git(f.repo, 'update-ref', `refs/cerebro/starting/${f.id}`, head);
    await f.restart();
    await f.view();
    assert.equal(git(f.repo, 'for-each-ref', 'refs/cerebro/merges/'), '');
    assert.equal(git(f.repo, 'rev-parse', `refs/cerebro/starting/${f.id}`), head);
    assert.equal((await f.merge()).status, 'succeeded');
    assert.equal(git(f.repo, 'for-each-ref', 'refs/cerebro/merges/'), '');
  }));

test('unavailable registered worktrees remain visible when their conversation is deleted', async () =>
  fixture(async (f) => {
    const moved = f.workspace.root + '-temporarily-moved';
    renameSync(f.workspace.root, moved);
    try {
      await new SessionManager(f.db, f.services).delete(f.id);
      const own = (await f.manager.list()).worktrees.find((w) => w.sessionId === f.id);
      assert.ok(own);
      assert.equal(own.session, null);
      assert.ok(own.error);
      assert.equal(own.integration, 'unknown');
      assert.ok(own.removeBlockers.length);
    } finally {
      renameSync(moved, f.workspace.root);
    }
  }));

test('a conversation whose copy was deleted outside Cerebro before being inventoried can still be deleted', async () =>
  fixture(async (f) => {
    f.db.connection.prepare('DELETE FROM worktree_inventory').run();
    rmSync(f.workspace.root, { recursive: true, force: true });
    assert.equal(await new SessionManager(f.db, f.services).delete(f.id), true);
    assert.equal(f.db.getSession(f.id), null);
    const kept = f.db.connection
      .prepare('SELECT data FROM worktree_inventory')
      .all()
      .map((row) => JSON.parse(row.data))
      .find((r) => r.sessionId === f.id);
    assert.ok(kept);
    assert.ok(kept.removedAt);
    assert.equal(kept.path, f.workspace.root);
    assert.equal(kept.sessionTitle, 'Conversation');
    // Git still lists the vanished copy as prunable: the inventory neither revives it nor reports an error.
    const inventory = await f.manager.list();
    assert.deepEqual(inventory.errors, []);
    assert.equal(
      inventory.worktrees.some((w) => w.path === f.workspace.root),
      false,
    );
    assert.ok(
      f.db.connection
        .prepare('SELECT data FROM worktree_inventory')
        .all()
        .map((row) => JSON.parse(row.data))
        .find((r) => r.sessionId === f.id).removedAt,
    );
  }));

test('two projects in one repository: copies go to their own project, the others are listed under both', async () => {
  const directory = mkdtempSync(join(root, 'monorepo-'));
  const repo = join(directory, 'repo');
  for (const folder of ['a', 'b']) mkdirSync(join(repo, folder), { recursive: true });
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'a', 'file'), 'a\n');
  writeFileSync(join(repo, 'b', 'file'), 'b\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  const db = new CerebroDatabase(join(directory, 'db.sqlite'));
  const manager = new WorktreeManager(db, createServices(db));
  try {
    const first = db.createProject('First', join(repo, 'a'), 'isolated');
    const external = join(directory, 'external');
    git(repo, 'worktree', 'add', '-b', 'external', external);
    // Discovered while the repository had one project: credited to it.
    assert.equal((await manager.list()).worktrees.find((w) => w.path === external).projectId, first.id);
    const second = db.createProject('Second', join(repo, 'b'), 'isolated');
    const id = randomUUID();
    db.createSession(
      {
        id,
        projectId: second.id,
        agent: 'codex',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Second conversation',
        status: 'exited',
        agentSessionId: 'fake',
      },
      'token',
    );
    const own = join(directory, 'own');
    git(repo, 'worktree', 'add', '-b', `cerebro/session-${id}`, own);
    const stored = () =>
      db.connection
        .prepare('SELECT data FROM worktree_inventory')
        .all()
        .map((row) => JSON.parse(row.data));
    const all = await manager.list();
    assert.equal(all.worktrees.length, 3);
    // The copy named after a conversation of the second project belongs to it, not to the first project found.
    const copy = all.worktrees.find((w) => w.path === own);
    assert.equal(copy.projectId, second.id);
    assert.equal(copy.projectName, 'Second');
    // Nothing tells the principal folder and the external copy apart: credited to neither, named after both.
    for (const path of [repo, external]) {
      const view = all.worktrees.find((w) => w.path === path);
      assert.equal(view.projectId, null);
      assert.equal(view.projectName, 'First, Second');
      assert.equal(view.projectExists, true);
      assert.equal(stored().find((r) => r.path === path).projectId, null);
    }
    for (const project of [first, second]) {
      const listing = await manager.list(project.id);
      assert.equal(listing.worktrees.length, 3);
      for (const path of [repo, external]) {
        const view = listing.worktrees.find((w) => w.path === path);
        assert.equal(view.projectId, project.id);
        assert.equal(view.projectName, project.name);
        assert.equal(view.projectExists, true);
      }
      assert.equal(listing.worktrees.find((w) => w.path === own).projectId, second.id);
    }
  } finally {
    await manager.shutdown();
    db.close();
  }
});

test('discovery reads conversation workspaces once per sync, not once per known worktree', async () =>
  fixture(async (f) => {
    const externals = [1, 2, 3].map((n) => {
      const path = join(root, randomUUID());
      git(f.repo, 'worktree', 'add', '-b', `external-${n}`, path);
      return path;
    });
    // Copies of deleted conversations stay in the table: they must not be resolved again for every worktree.
    for (let n = 0; n < 5; n++) {
      const id = randomUUID();
      f.db.createSession(
        {
          id,
          projectId: f.project.id,
          agent: 'codex',
          mode: 'auto',
          model: null,
          effort: null,
          prompt: '',
          title: 'Old',
          status: 'exited',
          agentSessionId: 'fake',
        },
        'token',
      );
      f.db.connection.prepare('INSERT INTO session_workspaces VALUES (?,?)').run(
        id,
        JSON.stringify({
          ...f.workspace,
          sessionId: id,
          root: join(root, 'gone', id, 'copy'),
          path: join(root, 'gone', id, 'copy'),
          removedAt: Date.now(),
        }),
      );
    }
    await f.manager.list();
    const prepare = f.db.connection.prepare.bind(f.db.connection);
    let reads = 0;
    f.db.connection.prepare = (sql) => {
      if (sql === 'SELECT data FROM session_workspaces') reads++;
      return prepare(sql);
    };
    try {
      const inventory = await f.manager.list();
      assert.ok(reads <= 2, `${reads} full reads of session_workspaces for ${inventory.worktrees.length} worktrees`);
      for (const path of externals)
        assert.equal(inventory.worktrees.find((w) => w.path === path).projectId, f.project.id);
      assert.equal(inventory.worktrees.find((w) => w.sessionId === f.id).managed, true);
      const own = (await f.view()).id;
      reads = 0;
      await f.manager.get(own);
      assert.ok(reads <= 2, `${reads} full reads for one worktree`);
    } finally {
      f.db.connection.prepare = prepare;
    }
  }));

test('symlink aliases cannot bypass activity checks or the worktree lease', async () =>
  fixture(async (f) => {
    const alias = join(root, randomUUID() + '-alias');
    symlinkSync(f.workspace.root, alias, 'dir');
    const release = f.services.gate.lock([f.workspace.root]);
    try {
      assert.throws(() => f.services.gate.assertAvailable(alias), /opération Git/);
    } finally {
      release();
    }
    const workspace = workspaceFor(f.db, f.id);
    workspace.path = alias;
    f.db.connection
      .prepare('UPDATE session_workspaces SET data=? WHERE session_id=?')
      .run(JSON.stringify(workspace), f.id);
    f.db.updateSession(f.id, { status: 'running' });
    f.commit();
    const own = await f.view();
    assert.ok(own.mergeBlockers.some((reason) => reason.includes('Session')));
    assert.equal((await f.manager.list()).worktrees.filter((w) => w.sessionId === f.id).length, 1);
  }));

test('inherited dirty files and ignored dependencies are not presented as new conversation work', async () =>
  fixture(async (f) => {
    let own = await f.view();
    assert.equal(own.dirty, 1);
    assert.deepEqual(own.changesSinceCreation, { count: 0, files: [], inheritedCount: 1, needsReviewCount: 0 });
    writeFileSync(join(f.workspace.root, 'ignored'), 'dependencies');
    own = await f.view();
    assert.equal(own.ignored, 1);
    assert.equal(own.changesSinceCreation.count, 0);
    writeFileSync(join(f.workspace.root, 'file'), 'later human or agent edits\n');
    writeFileSync(join(f.workspace.root, 'new'), 'new work\n');
    own = await f.view();
    assert.equal(own.changesSinceCreation.count, 2);
    assert.deepEqual(own.changesSinceCreation.files, ['file', 'new']);
    assert.equal(own.changesSinceCreation.needsReviewCount, 1);
    const index = readFileSync(join(f.repo, '.git/index'));
    await new SessionManager(f.db, f.services).delete(f.id);
    await f.restart();
    own = await f.view();
    assert.equal(own.session, null);
    assert.equal(own.changesSinceCreation.count, 2);
    assert.equal(own.changesSinceCreation.needsReviewCount, 1);
    assert.deepEqual(readFileSync(join(f.repo, '.git/index')), index);
  }, true));

test('the principal repository has no integration target or invented conversation baseline', async () =>
  fixture(async (f) => {
    writeFileSync(join(f.repo, 'file'), 'project work\n');
    const main = (await f.manager.list()).worktrees.find((view) => view.primary);
    assert.equal(main.changesSinceCreation, null);
    assert.equal(main.integration, 'unknown');
    assert.equal(main.ahead, null);
    const external = join(root, randomUUID());
    git(f.repo, 'worktree', 'add', '-b', 'without-metadata', external);
    const view = (await f.manager.list()).worktrees.find((view) => view.path === external);
    assert.equal(view.managed, false);
    assert.equal(view.changesSinceCreation, null);
    assert.equal(view.session, null);
  }));
// The fake CLI writes its working directory as it starts, possibly just after the holder first answers.
async function capturedCwd(capture) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const text = existsSync(capture) ? readFileSync(capture, 'utf8') : '';
    if (text.endsWith('\n')) return text.trim();
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Nothing written to ${capture} within 2 s`);
}
test('an epic copy shared by several steps stays one entry, its removal reaches every step and resuming one step recreates it for all (fake CLI)', async () =>
  fixture(async (f) => {
    const step = randomUUID();
    f.db.createSession(
      {
        id: step,
        projectId: f.project.id,
        agent: 'codex',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Next step',
        status: 'exited',
        agentSessionId: 'fake',
      },
      'token',
    );
    await joinWorkspace(f.db, step, f.workspace);
    f.commit();
    const copies = (await f.manager.list(f.project.id)).worktrees.filter((w) => w.managed && !w.primary);
    assert.equal(copies.length, 1);
    assert.equal(copies[0].sessionId, f.id);
    assert.equal((await f.merge()).status, 'succeeded');
    const own = await f.view();
    const plan = await f.manager.prepareAction(own.id, 'remove');
    await f.manager.start(own.id, 'remove', plan.token);
    await f.manager.shutdown();
    assert.equal(existsSync(own.path), false);
    assert.ok(workspaceFor(f.db, f.id).removedAt);
    assert.ok(workspaceFor(f.db, step).removedAt);
    // Resuming a step recreates the shared copy in place from its kept branch, live again for every step (SPEC.md).
    const branch = git(f.repo, 'rev-parse', f.workspace.branch);
    const bin = mkdtempSync(join(root, 'bin-'));
    const capture = join(bin, 'cwd');
    writeFileSync(join(bin, 'codex'), `#!/bin/sh\npwd > '${capture}'\nexec /bin/sleep 2\n`, { mode: 0o755 });
    const previous = process.env.PATH;
    process.env.PATH = `${bin}:${previous}`;
    const sessions = new SessionManager(f.db, f.services);
    try {
      assert.equal((await sessions.resume(step)).status, 'running');
      assert.equal(await capturedCwd(capture), f.workspace.path);
      assert.equal(git(own.path, 'branch', '--show-current'), f.workspace.branch);
      assert.equal(git(own.path, 'rev-parse', 'HEAD'), branch);
      for (const id of [f.id, step]) {
        assert.equal(workspaceFor(f.db, id).removedAt, undefined);
        assert.equal(f.db.getSession(id).worktree.removed, false);
      }
      assert.equal(record(f, own.id).removedAt, null);
      const live = (await f.manager.list(f.project.id)).worktrees.filter((w) => w.managed && !w.primary);
      assert.deepEqual(
        live.map((w) => [w.id, w.sessionId]),
        [[own.id, f.id]],
      );
    } finally {
      process.env.PATH = previous;
      await sessions.terminate(step);
      await sessions.shutdown();
    }
  }));
test('discarding the inherited content restores only files untouched since the copy, then integration proceeds', async () =>
  fixture(async (f) => {
    writeFileSync(join(f.workspace.root, 'work'), 'step work\n');
    git(f.workspace.root, 'add', 'work');
    git(f.workspace.root, 'commit', '-m', 'step work');
    writeFileSync(join(f.workspace.root, 'new'), 'later edit\n');
    let own = await f.view();
    assert.equal(own.changesSinceCreation.inheritedCount, 2);
    assert.ok(own.mergeBlockers.some((reason) => /modifié/.test(reason)));
    const result = await f.manager.discardInherited(own.id);
    assert.deepEqual(result.restored.sort(), ['extra', 'file']);
    assert.equal(readFileSync(join(f.workspace.root, 'file'), 'utf8'), 'base\n');
    assert.equal(existsSync(join(f.workspace.root, 'extra')), false);
    assert.equal(readFileSync(join(f.workspace.root, 'new'), 'utf8'), 'later edit\n');
    assert.equal(readFileSync(join(f.repo, 'extra'), 'utf8'), 'untracked in project\n');
    await assert.rejects(f.manager.discardInherited(own.id), /Aucun fichier/);
    rmSync(join(f.workspace.root, 'new'));
    own = await f.view();
    assert.equal(own.dirty, 0);
    assert.equal(own.ahead, 1);
    git(f.repo, 'stash', '--include-untracked');
    assert.equal((await f.merge()).status, 'succeeded');
    assert.equal(readFileSync(join(f.repo, 'work'), 'utf8'), 'step work\n');
  }, 'untracked-too'));

// Automatic cleanup at the end of a conversation. The server wires SessionManager.onSessionReleased to releaseSession.
function wire(f) {
  const sessions = new SessionManager(f.db, f.services);
  const released = [];
  sessions.onSessionReleased = (id, root) => released.push(f.manager.releaseSession(id, root));
  return { sessions, settled: () => Promise.all(released) };
}
const record = (f, id) =>
  f.db.connection
    .prepare('SELECT data FROM worktree_inventory')
    .all()
    .map((row) => JSON.parse(row.data))
    .find((r) => r.id === id);
const automaticRemovals = (f) =>
  f.db.connection
    .prepare('SELECT data FROM worktree_operations')
    .all()
    .map((row) => JSON.parse(row.data))
    .filter((op) => op.automatic && op.kind === 'remove');

test('a question-only conversation is cleaned automatically once its process stops; history, branch and dependencies remain', async () =>
  fixture(async (f) => {
    const own = await f.view();
    const branch = git(f.repo, 'rev-parse', f.workspace.branch);
    f.db.updateSession(f.id, { status: 'running' });
    const { sessions, settled } = wire(f);
    sessions.finishSession(f.id, 0);
    await settled();
    assert.equal(existsSync(own.path), false);
    assert.equal(git(f.repo, 'rev-parse', f.workspace.branch), branch);
    assert.equal(
      readFileSync(join(f.repo, 'node_modules', 'dependency', 'index.js'), 'utf8'),
      'module.exports = true;\n',
    );
    const workspace = workspaceFor(f.db, f.id);
    assert.ok(workspace.removedAt);
    assert.equal(workspace.removedAutomatically, true);
    const session = f.db.getSession(f.id);
    assert.equal(session.title, 'Conversation');
    assert.equal(session.worktree.removed, true);
    assert.equal(session.worktree.removedAutomatically, true);
    assert.equal(record(f, own.id).autoCleanup.status, 'removed');
    assert.equal(automaticRemovals(f).length, 1);
    const inventory = await f.manager.list(f.project.id);
    assert.ok(!inventory.worktrees.some((w) => w.id === own.id));
    assert.deepEqual(
      inventory.cleaned.map((c) => [c.id, c.session.id, c.branch]),
      [[own.id, f.id, `refs/heads/${f.workspace.branch}`]],
    );
  }));

test('resuming a conversation whose copy was cleaned recreates it in place from its branch (fake CLI)', async () =>
  fixture(async (f) => {
    const own = await f.view();
    const branch = git(f.repo, 'rev-parse', f.workspace.branch);
    f.db.updateSession(f.id, { status: 'running' });
    const { sessions, settled } = wire(f);
    sessions.finishSession(f.id, 0);
    await settled();
    assert.equal(existsSync(own.path), false);
    const bin = mkdtempSync(join(root, 'bin-'));
    const capture = join(bin, 'cwd');
    writeFileSync(join(bin, 'codex'), `#!/bin/sh\npwd > '${capture}'\nexec /bin/sleep 2\n`, { mode: 0o755 });
    const previous = process.env.PATH;
    process.env.PATH = `${bin}:${previous}`;
    try {
      await sessions.resume(f.id);
      assert.equal((await writtenBy(capture)).trim(), f.workspace.path);
      assert.equal(git(own.path, 'branch', '--show-current'), f.workspace.branch);
      assert.equal(git(own.path, 'rev-parse', 'HEAD'), branch);
      assert.equal(lstatSync(join(own.path, 'node_modules')).isSymbolicLink(), true);
      const workspace = workspaceFor(f.db, f.id);
      assert.equal(workspace.removedAt, undefined);
      assert.equal(workspace.removedAutomatically, undefined);
      assert.deepEqual(workspace.sharedIgnored, ['node_modules']);
      assert.equal(f.db.getSession(f.id).worktree.removed, false);
      assert.equal(record(f, own.id).removedAt, null);
      assert.equal(record(f, own.id).autoCleanup, undefined);
      assert.ok((await f.manager.list(f.project.id)).worktrees.some((w) => w.id === own.id));
    } finally {
      process.env.PATH = previous;
      await sessions.terminate(f.id);
      await sessions.shutdown();
      await settled();
    }
  }));

test('deleting an unused conversation cleans its copy automatically, but an idle conversation keeps it', async () =>
  fixture(async (f) => {
    const own = await f.view();
    f.db.updateSession(f.id, { status: 'idle' });
    await f.manager.releaseSession(f.id, f.workspace.root);
    await f.manager.resumeAutomaticCleanup();
    assert.ok(existsSync(own.path));
    assert.equal(record(f, own.id).autoCleanup, undefined);
    const { sessions, settled } = wire(f);
    await sessions.delete(f.id);
    await settled();
    assert.equal(existsSync(own.path), false);
    assert.equal(f.db.getSession(f.id), null);
    const cleaned = (await f.manager.list()).cleaned.find((c) => c.id === own.id);
    assert.equal(cleaned.session, null);
    assert.equal(cleaned.sessionTitle, 'Conversation');
  }));

test('deleting cleanup history preserves branches, conversations and provenance across restart', async () =>
  fixture(async (f) => {
    const own = await f.view();
    await f.manager.releaseSession(f.id, f.workspace.root);
    const refs = git(f.repo, 'show-ref');
    const session = f.db.getSession(f.id);
    const workspace = workspaceFor(f.db, f.id);
    f.manager.deleteHistory([own.id]);
    f.manager.deleteHistory([own.id]);
    assert.equal((await f.manager.list(f.project.id)).cleaned.length, 0);
    await f.restart();
    await f.manager.resumeAutomaticCleanup();
    assert.equal((await f.manager.list()).cleaned.length, 0);
    assert.equal(git(f.repo, 'show-ref'), refs);
    assert.deepEqual(f.db.getSession(f.id), session);
    assert.deepEqual(workspaceFor(f.db, f.id), workspace);
    assert.ok(record(f, own.id).historyDeletedAt);
    assert.equal(automaticRemovals(f).length, 1);
  }));

test('history deletion validates the whole batch and cannot remove live copies', async () =>
  fixture(async (f) => {
    const own = await f.view();
    for (const ids of [undefined, [], [null], 'all']) assert.throws(() => f.manager.deleteHistory(ids), /Liste/);
    assert.throws(() => f.manager.deleteHistory([own.id]), /déjà nettoyées/);
    assert.ok(existsSync(own.path));
    await f.manager.releaseSession(f.id, f.workspace.root);
    const secondId = randomUUID();
    f.db.createSession(
      {
        id: secondId,
        projectId: f.project.id,
        agent: 'codex',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Second',
        status: 'exited',
        agentSessionId: 'fake',
      },
      'token',
    );
    const second = await createWorkspace(f.db, secondId, f.project);
    await f.manager.releaseSession(secondId, second.root);
    const inventory = await f.manager.list();
    const primary = inventory.worktrees.find((w) => w.primary);
    assert.equal(inventory.cleaned.length, 2);
    for (const invalid of [primary.id, 'unknown']) {
      assert.throws(() => f.manager.deleteHistory([own.id, invalid]));
      assert.equal((await f.manager.list()).cleaned.length, 2);
      assert.equal(record(f, own.id).historyDeletedAt, undefined);
    }
    f.manager.deleteHistory(inventory.cleaned.map((c) => c.id));
    assert.equal((await f.manager.list()).cleaned.length, 0);
    assert.ok(existsSync(f.repo));
    assert.ok(f.db.getSession(secondId));
    assert.ok(git(f.repo, 'rev-parse', '--verify', second.branch));
  }));

test('inherited changes are never cleaned automatically, even with no change since creation', async () =>
  fixture(async (f) => {
    const own = await f.view();
    assert.equal(own.changesSinceCreation.count, 0);
    await f.manager.releaseSession(f.id, f.workspace.root);
    assert.equal(readFileSync(join(own.path, 'file'), 'utf8'), 'changes already in project\n');
    const decision = record(f, own.id).autoCleanup;
    assert.equal(decision.status, 'kept');
    assert.ok(decision.reasons.some((r) => /modifié/.test(r)));
    assert.equal((await f.view()).autoCleanup.status, 'kept');
  }, true));

test('local edits, unintegrated commits, ignored files and concurrent uses block the automatic cleanup', async () =>
  fixture(async (f) => {
    const own = await f.view();
    const kept = async (pattern) => {
      await f.manager.releaseSession(f.id, f.workspace.root);
      assert.ok(existsSync(own.path));
      const decision = record(f, own.id).autoCleanup;
      assert.equal(decision.status, 'kept');
      assert.ok(
        decision.reasons.some((r) => pattern.test(r)),
        JSON.stringify(decision),
      );
    };
    writeFileSync(join(own.path, 'new'), 'answer notes\n');
    await kept(/modifié/);
    rmSync(join(own.path, 'new'));
    const head = f.commit();
    await kept(/commits restent/);
    git(own.path, 'reset', '--hard', 'HEAD~1');
    writeFileSync(join(own.path, 'ignored'), 'local config\n');
    await kept(/ignoré/);
    rmSync(join(own.path, 'ignored'));
    const run = { id: 'command', cwd: own.path, status: 'running' };
    f.db.connection.prepare('INSERT INTO command_runs VALUES (?,?,?)').run(run.id, 'task', JSON.stringify(run));
    await kept(/commande/);
    f.db.connection.prepare('DELETE FROM command_runs').run();
    const epic = { id: 'epic-run', projectId: f.project.id, status: 'running', contextRoot: f.repo };
    f.db.connection
      .prepare('INSERT INTO epic_runs VALUES (?,?,?)')
      .run(epic.id, f.db.createEpic(f.project.id, 'Epic', '', null).id, JSON.stringify(epic));
    await kept(/epic/);
    f.db.connection.prepare('DELETE FROM epic_runs').run();
    const step = randomUUID();
    f.db.createSession(
      {
        id: step,
        projectId: f.project.id,
        agent: 'codex',
        mode: 'auto',
        model: null,
        effort: null,
        prompt: '',
        title: 'Next step',
        status: 'idle',
        agentSessionId: 'fake',
      },
      'token',
    );
    await joinWorkspace(f.db, step, f.workspace);
    await kept(/Session Next step/);
    f.db.updateSession(step, { status: 'exited' });
    const release = f.services.gate.lock([own.path]);
    try {
      await kept(/opération Git/);
    } finally {
      release();
    }
    git(own.path, 'worktree', 'lock', own.path);
    await kept(/verrouillé/);
    git(own.path, 'worktree', 'unlock', own.path);
    git(own.path, 'checkout', '-q', '--detach');
    await kept(/Branche du worktree/);
    git(own.path, 'checkout', '-q', f.workspace.branch);
    assert.equal(git(own.path, 'rev-parse', 'HEAD'), git(f.repo, 'rev-parse', 'HEAD'));
    assert.notEqual(head, git(own.path, 'rev-parse', 'HEAD'));
    // Once nothing remains to keep, the shared copy is released through the step that joined it too.
    await f.manager.releaseSession(step, workspaceFor(f.db, step).root);
    assert.equal(existsSync(own.path), false);
    assert.ok(workspaceFor(f.db, step).removedAutomatically);
  }));

test('cleanup resumes after a restart and repeated or concurrent triggers remove a copy only once', async () =>
  fixture(async (f) => {
    const own = await f.view();
    const external = join(root, randomUUID());
    git(f.repo, 'worktree', 'add', '-b', 'external-copy', external);
    await f.restart();
    await Promise.all([
      f.manager.resumeAutomaticCleanup(),
      f.manager.releaseSession(f.id, f.workspace.root),
      f.manager.releaseSession(f.id, f.workspace.root),
      f.manager.resumeAutomaticCleanup(),
    ]);
    assert.equal(existsSync(own.path), false);
    assert.ok(existsSync(external));
    assert.ok(existsSync(f.repo));
    await f.restart();
    await f.manager.resumeAutomaticCleanup();
    await f.manager.releaseSession(f.id, f.workspace.root);
    assert.equal(automaticRemovals(f).length, 1);
    assert.equal(automaticRemovals(f)[0].status, 'succeeded');
    assert.equal(record(f, own.id).autoCleanup.status, 'removed');
    const inventory = await f.manager.list();
    assert.equal(inventory.cleaned.filter((c) => c.id === own.id).length, 1);
    assert.equal(inventory.worktrees.find((w) => w.path === external).managed, false);
  }));

test('a manual removal confirmed before an automatic cleanup cannot run twice', async () =>
  fixture(async (f) => {
    const own = await f.view();
    const plan = await f.manager.prepareAction(own.id, 'remove');
    await f.manager.releaseSession(f.id, f.workspace.root);
    assert.equal(existsSync(own.path), false);
    // Reported as already done (410), which the panel drops, not as an unknown copy.
    await assert.rejects(
      f.manager.start(own.id, 'remove', plan.token),
      (cause) => cause.statusCode === 410 && /déjà retirée par le nettoyage automatique/.test(cause.message),
    );
    assert.equal(git(f.repo, 'rev-parse', '--verify', f.workspace.branch).length > 0, true);
  }));
test('ignored copies identical to the project, links into it and regenerable directories do not block removal, other ignored files do', async () =>
  fixture(async (f) => {
    f.commit();
    assert.equal((await f.merge()).status, 'succeeded');
    f.db.updateSession(f.id, { status: 'exited' });
    writeFileSync(join(f.repo, '.git', 'info', 'exclude'), '.claude/\nlinked\ndist\ngraphify-out/\n');
    for (const root of [f.repo, f.workspace.root]) {
      mkdirSync(join(root, '.claude'), { recursive: true });
      writeFileSync(join(root, '.claude', 'settings.local.json'), '{"permissions":{}}\n');
    }
    mkdirSync(join(f.repo, 'linked'));
    writeFileSync(join(f.repo, 'linked', 'data'), 'kept\n');
    symlinkSync(join(f.repo, 'linked'), join(f.workspace.root, 'linked'), 'dir');
    writeFileSync(join(f.repo, 'ignored'), 'project value\n');
    writeFileSync(join(f.workspace.root, 'ignored'), 'local value\n');
    mkdirSync(join(f.workspace.root, 'dist', 'assets'), { recursive: true });
    writeFileSync(join(f.workspace.root, 'dist', 'assets', 'index.js'), 'built in the copy\n');
    mkdirSync(join(f.workspace.root, 'graphify-out'));
    writeFileSync(join(f.workspace.root, 'graphify-out', 'graph.json'), '{"nodes":["updated in the copy"]}\n');
    let own = await f.view();
    assert.equal(own.ignored, 1);
    assert.deepEqual(own.ignoredFiles, ['ignored']);
    await assert.rejects(f.manager.prepareAction(own.id, 'remove'), /ignoré/);
    writeFileSync(join(f.workspace.root, 'ignored'), 'project value\n');
    own = await f.view();
    assert.equal(own.ignored, 0);
    assert.deepEqual(own.disposableIgnored.sort(), ['.claude/', 'dist/', 'graphify-out/', 'ignored', 'linked']);
    const plan = await f.manager.prepareAction(own.id, 'remove');
    await f.manager.start(own.id, 'remove', plan.token);
    await f.manager.shutdown();
    assert.equal(existsSync(f.workspace.root), false);
    assert.equal(readFileSync(join(f.repo, 'linked', 'data'), 'utf8'), 'kept\n');
    assert.equal(readFileSync(join(f.repo, '.claude', 'settings.local.json'), 'utf8'), '{"permissions":{}}\n');
  }));

test('only regenerable directories at the root of the copy are removed: a nested build or dist directory blocks removal', async () =>
  fixture(async (f) => {
    mkdirSync(join(f.workspace.root, 'src'));
    writeFileSync(join(f.workspace.root, 'src', 'keep'), 'tracked\n');
    git(f.workspace.root, 'add', 'src');
    git(f.workspace.root, 'commit', '-m', 'src');
    f.commit();
    assert.equal((await f.merge()).status, 'succeeded');
    f.db.updateSession(f.id, { status: 'exited' });
    writeFileSync(join(f.repo, '.git', 'info', 'exclude'), 'build\ndist\ndata/\n');
    mkdirSync(join(f.workspace.root, 'build'));
    writeFileSync(join(f.workspace.root, 'build', 'out.js'), 'built\n');
    mkdirSync(join(f.workspace.root, 'data', 'build'), { recursive: true });
    writeFileSync(join(f.workspace.root, 'data', 'build', 'records.csv'), 'valuable\n');
    mkdirSync(join(f.workspace.root, 'src', 'dist'));
    writeFileSync(join(f.workspace.root, 'src', 'dist', 'notes'), 'valuable\n');
    let own = await f.view();
    assert.deepEqual(own.disposableIgnored, ['build/']);
    assert.deepEqual(own.ignoredFiles.sort(), ['data/', 'src/dist/']);
    await assert.rejects(f.manager.prepareAction(own.id, 'remove'), /ignoré/);
    assert.equal(readFileSync(join(f.workspace.root, 'data', 'build', 'records.csv'), 'utf8'), 'valuable\n');
    rmSync(join(f.workspace.root, 'data'), { recursive: true });
    rmSync(join(f.workspace.root, 'src', 'dist'), { recursive: true });
    own = await f.view();
    assert.equal(own.ignored, 0);
    const plan = await f.manager.prepareAction(own.id, 'remove');
    await f.manager.start(own.id, 'remove', plan.token);
    await f.manager.shutdown();
    assert.equal(existsSync(f.workspace.root), false);
  }));

test('paths the project declares regenerable are removed with the copy, even nested, and allow the automatic cleanup', async () =>
  fixture(async (f) => {
    mkdirSync(join(f.workspace.root, 'web'));
    writeFileSync(join(f.workspace.root, 'web', 'index.html'), 'tracked\n');
    git(f.workspace.root, 'add', 'web');
    git(f.workspace.root, 'commit', '-m', 'web');
    f.commit();
    assert.equal((await f.merge()).status, 'succeeded');
    writeFileSync(join(f.repo, '.git', 'info', 'exclude'), 'dist\ndata/\n');
    mkdirSync(join(f.workspace.root, 'web', 'dist'));
    writeFileSync(join(f.workspace.root, 'web', 'dist', 'index.js'), 'built\n');
    mkdirSync(join(f.workspace.root, 'data'));
    writeFileSync(join(f.workspace.root, 'data', 'records.csv'), 'valuable\n');
    let own = await f.view();
    assert.deepEqual(own.ignoredFiles.sort(), ['data/', 'web/dist/']);
    f.db.updateProject(f.project.id, { regenerablePaths: ['web/dist'] });
    own = await f.view();
    assert.deepEqual(own.disposableIgnored, ['web/dist/']);
    assert.deepEqual(own.ignoredFiles, ['data/']);
    await f.manager.resumeAutomaticCleanup(f.project.id);
    assert.equal(existsSync(join(f.workspace.root, 'data', 'records.csv')), true);
    rmSync(join(f.workspace.root, 'data'), { recursive: true });
    await f.manager.resumeAutomaticCleanup(f.project.id);
    assert.equal(existsSync(f.workspace.root), false);
  }));

test('a removal confirmed with its ignored files deletes exactly those listed', async () =>
  fixture(async (f) => {
    f.commit();
    assert.equal((await f.merge()).status, 'succeeded');
    writeFileSync(join(f.repo, '.git', 'info', 'exclude'), 'notes\nlater\n');
    writeFileSync(join(f.workspace.root, 'notes'), 'local\n');
    let own = await f.view();
    assert.equal(own.ignored, 1);
    await assert.rejects(f.manager.prepareAction(own.id, 'remove'), /ignoré/);
    // A file ignored after the confirmation is not part of it: the removal is refused, nothing is deleted.
    let plan = await f.manager.prepareAction(own.id, 'remove', true);
    writeFileSync(join(f.workspace.root, 'later'), 'new\n');
    await assert.rejects(f.manager.start(own.id, 'remove', plan.token), /changé/);
    assert.equal(readFileSync(join(f.workspace.root, 'notes'), 'utf8'), 'local\n');
    rmSync(join(f.workspace.root, 'later'));
    own = await f.view();
    plan = await f.manager.prepareAction(own.id, 'remove', true);
    await f.manager.start(own.id, 'remove', plan.token);
    await f.manager.shutdown();
    assert.equal(existsSync(f.workspace.root), false);
  }));

test('a declared regenerable path stays inside the copy', () => {
  assert.equal(normalizeRegenerablePath(' ./web/dist/ '), 'web/dist');
  assert.equal(normalizeRegenerablePath('packages//app/dist'), 'packages/app/dist');
  for (const raw of ['', '/', '/etc', '../x', 'web/../..', 'web/./dist', '.git', 'a/.git/b', 'a\\b'])
    assert.equal(normalizeRegenerablePath(raw), null, raw);
});

test('a removal refused by Git leaves the copy usable: shared links and regenerable directories are kept', async () =>
  fixture(async (f) => {
    f.commit();
    assert.equal((await f.merge()).status, 'succeeded');
    writeFileSync(join(f.repo, '.git', 'info', 'exclude'), 'dist\n');
    mkdirSync(join(f.workspace.root, 'dist'), { recursive: true });
    writeFileSync(join(f.workspace.root, 'dist', 'index.js'), 'built in the copy\n');
    const own = await f.view();
    assert.deepEqual(own.disposableIgnored, ['dist/']);
    // The lock appears after the last inspection, so only Git itself can refuse the removal.
    const inspect = f.manager.inspect.bind(f.manager);
    f.manager.inspect = async (record, operation) => {
      const view = await inspect(record, operation);
      if (operation) git(f.repo, 'worktree', 'lock', '--reason', 'test', record.path);
      return view;
    };
    const plan = await f.manager.prepareAction(own.id, 'remove');
    const failed = await f.untilFinished(await f.manager.start(own.id, 'remove', plan.token));
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /lock|verrouill/i);
    assert.equal(lstatSync(join(f.workspace.root, 'node_modules')).isSymbolicLink(), true);
    assert.equal(
      readFileSync(join(f.workspace.root, 'node_modules', 'dependency', 'index.js'), 'utf8'),
      'module.exports = true;\n',
    );
    assert.equal(readFileSync(join(f.workspace.root, 'dist', 'index.js'), 'utf8'), 'built in the copy\n');
    f.manager.inspect = inspect;
    git(f.repo, 'worktree', 'unlock', f.workspace.root);
    const retry = await f.manager.prepareAction(own.id, 'remove');
    await f.manager.start(own.id, 'remove', retry.token);
    await f.manager.shutdown();
    assert.equal(existsSync(f.workspace.root), false);
    assert.equal(
      readFileSync(join(f.repo, 'node_modules', 'dependency', 'index.js'), 'utf8'),
      'module.exports = true;\n',
    );
  }));

// A twelve-line document: the project edits line 2 before the copy, the conversation edits a line of its choice.
const LINES = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
const document = (edits = {}) => LINES.map((line, i) => edits[i + 1] ?? line).join('\n') + '\n';
const projectWithEditedDocument = (extra) => (repo) => {
  writeFileSync(join(repo, 'doc'), document());
  git(repo, 'add', 'doc');
  git(repo, 'commit', '-m', 'doc');
  writeFileSync(join(repo, 'doc'), document({ 2: 'project edit' }));
  if (extra) writeFileSync(join(repo, 'extra'), 'untracked in project\n');
};
test('the starting content stays out of Git: an untracked secret is neither stored as an object nor reachable from a ref', async () =>
  fixture(
    async (f) => {
      const secret = 'API_KEY=sk-proj-0123456789abcdefghijklmnopqrstuvwxyz\n';
      const oid = execFileSync('git', ['hash-object', '--stdin'], { input: secret, encoding: 'utf8' }).trim();
      assert.equal(readFileSync(join(f.workspace.startingCopy, '.env'), 'utf8'), secret);
      assert.equal(readFileSync(join(f.workspace.startingCopy, 'file'), 'utf8'), 'changes already in project\n');
      assert.equal(git(f.repo, 'for-each-ref', 'refs/cerebro/'), '');
      assert.throws(() => git(f.repo, 'cat-file', '-e', oid));
      // The copied content is found again from the kept files, and removed with the copy.
      const own = await f.view();
      assert.deepEqual(own.startingContent.map((file) => [file.path, file.origin?.kind]).sort(), [
        ['.env', 'target-worktree'],
        ['file', 'target-worktree'],
      ]);
      rmSync(join(f.repo, '.env'));
      git(f.repo, 'checkout', 'file');
      assert.deepEqual((await f.view()).startingContent.map((file) => [file.path, file.origin?.kind]).sort(), [
        ['.env', 'snapshot'],
        ['file', 'snapshot'],
      ]);
      rmSync(join(f.workspace.root, '.env'));
      git(f.workspace.root, 'checkout', 'file');
      const clean = await f.view();
      const plan = await f.manager.prepareAction(clean.id, 'remove');
      await f.manager.start(clean.id, 'remove', plan.token);
      await f.manager.shutdown();
      assert.equal(existsSync(f.workspace.root), false);
      assert.equal(existsSync(f.workspace.startingCopy), false);
    },
    (repo) => {
      writeFileSync(join(repo, 'file'), 'changes already in project\n');
      writeFileSync(join(repo, '.env'), 'API_KEY=sk-proj-0123456789abcdefghijklmnopqrstuvwxyz\n');
    },
  ));
test('removing the starting content keeps only the work done since the copy, found in the snapshot taken at creation', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    assert.ok(f.workspace.startingCopy);
    assert.equal(readFileSync(join(f.workspace.startingCopy, 'doc'), 'utf8'), document({ 2: 'project edit' }));
    writeFileSync(join(copy, 'doc'), document({ 2: 'project edit', 9: 'conversation' }));
    // The project folder moves on: the copied content now only exists in the snapshot.
    writeFileSync(join(f.repo, 'doc'), document({ 2: 'other project edit' }));
    rmSync(join(f.repo, 'extra'));
    let own = await f.view();
    assert.deepEqual(
      own.startingContent.map((file) => [file.path, file.state, file.origin?.kind, file.separable]),
      [
        ['doc', 'mixed', 'snapshot', true],
        ['extra', 'inherited', 'snapshot', false],
      ],
    );
    const plan = await f.manager.startingContentPlan(own.id);
    assert.equal(plan.targetUpdate, null);
    assert.deepEqual(
      plan.steps.map((step) => [step.path, step.action]),
      [
        ['doc', 'separate'],
        ['extra', 'restore'],
      ],
    );
    assert.match(plan.steps[0].diff, /^\+conversation$/m);
    assert.doesNotMatch(plan.steps[0].diff, /project edit/);
    const result = await f.manager.discardInherited(own.id);
    assert.deepEqual(result.separated, ['doc']);
    assert.deepEqual(result.restored, ['extra']);
    assert.equal(readFileSync(join(copy, 'doc'), 'utf8'), document({ 9: 'conversation' }));
    assert.equal(existsSync(join(copy, 'extra')), false);
    own = await f.view();
    assert.deepEqual(own.changesSinceCreation, { count: 1, files: ['doc'], inheritedCount: 0, needsReviewCount: 0 });
    assert.deepEqual(own.startingContent, []);
    // The conversation's change is now attributed to the copy and can be committed automatically.
    assert.equal(
      (await sessionProvenance(f.db, f.services.git, f.id)).changes.find((change) => change.path === 'doc').certainty,
      'workspace',
    );
  }, projectWithEditedDocument(true)));
test('when the target received the starting content, the copy is first updated with it, then keeps only its own work', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    writeFileSync(join(copy, 'doc'), document({ 2: 'project edit', 3: 'conversation' }));
    git(f.repo, 'commit', '-am', 'project edit');
    writeFileSync(join(f.repo, 'doc'), document({ 2: 'project edit', 6: 'target later' }));
    git(f.repo, 'commit', '-am', 'target later');
    let own = await f.view();
    assert.equal(own.startingContent[0].origin.kind, 'target-commit');
    assert.equal(own.startingContent[0].origin.subject, 'project edit');
    assert.equal(own.behind, 2);
    const plan = await f.manager.startingContentPlan(own.id);
    assert.deepEqual(plan.targetUpdate, { branch: 'refs/heads/main', commits: 2 });
    assert.equal(plan.steps[0].action, 'separate');
    const before = git(copy, 'rev-parse', 'HEAD');
    const result = await f.manager.discardInherited(own.id);
    assert.deepEqual(result.separated, ['doc']);
    assert.ok(result.targetUpdate);
    // Line 3 sits next to the copied edit: only a separation onto the updated version keeps it without conflict.
    assert.equal(
      readFileSync(join(copy, 'doc'), 'utf8'),
      document({ 2: 'project edit', 3: 'conversation', 6: 'target later' }),
    );
    assert.equal(git(copy, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 3);
    assert.equal(git(copy, 'rev-parse', 'HEAD^1'), before);
    assert.deepEqual(git(copy, 'diff', '--name-only', 'HEAD').split('\n'), ['doc']);
    const provenance = await sessionProvenance(f.db, f.services.git, f.id);
    assert.doesNotMatch(provenance.warning, /incertaine/);
    assert.equal(provenance.changes.find((change) => change.path === 'doc').certainty, 'workspace');
    git(copy, 'commit', '-qam', 'conversation');
    own = await f.view();
    assert.equal(own.behind, 0);
    assert.equal((await f.merge()).status, 'succeeded');
    assert.equal(
      readFileSync(join(f.repo, 'doc'), 'utf8'),
      document({ 2: 'project edit', 3: 'conversation', 6: 'target later' }),
    );
  }, projectWithEditedDocument()));
test('an index without stat data, as an automatic commit leaves it, does not stop the update of the copy', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    writeFileSync(join(copy, 'doc'), document({ 2: 'project edit', 9: 'conversation' }));
    // The target changes a file that the copy never touched.
    writeFileSync(join(f.repo, 'file'), 'target later\n');
    git(f.repo, 'commit', '-qam', 'project edit');
    git(copy, 'read-tree', 'HEAD');
    assert.match(git(copy, 'diff-files', '--name-only'), /^file$/m, 'the clean file looks modified to Git');
    const own = await f.view();
    const result = await f.manager.discardInherited(own.id);
    assert.deepEqual([result.separated, result.targetUpdate?.commits], [['doc'], 1]);
    assert.equal(readFileSync(join(copy, 'file'), 'utf8'), 'target later\n');
    assert.equal(readFileSync(join(copy, 'doc'), 'utf8'), document({ 2: 'project edit', 9: 'conversation' }));
    assert.deepEqual(git(copy, 'diff', '--name-only', 'HEAD').split('\n'), ['doc']);
  }, projectWithEditedDocument()));
test('a file whose recent changes overlap the starting content is left for a manual review', async () =>
  fixture(async (f) => {
    writeFileSync(join(f.workspace.root, 'doc'), document({ 2: 'conversation over the project edit' }));
    const own = await f.view();
    // The inventory announces the same outcome as the action, before it is attempted.
    assert.deepEqual(
      own.startingContent.map((file) => [file.path, file.origin?.kind, file.separable]),
      [['doc', 'target-worktree', false]],
    );
    const plan = await f.manager.startingContentPlan(own.id);
    assert.equal(plan.steps[0].action, 'keep');
    assert.match(plan.steps[0].reason, /mêmes lignes/);
    await assert.rejects(
      f.manager.discardInherited(own.id),
      /Aucun changement recopié du projet ne peut être retiré automatiquement/,
    );
    assert.equal(
      readFileSync(join(f.workspace.root, 'doc'), 'utf8'),
      document({ 2: 'conversation over the project edit' }),
    );
  }, projectWithEditedDocument()));
test('a file whose starting content was already taken out is settled unchanged as the conversation’s work', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    // The conversation (or a resolution session) rewrote the file without the project's edit of line 2.
    writeFileSync(join(copy, 'doc'), document({ 3: 'conversation' }));
    let own = await f.view();
    assert.deepEqual(
      own.startingContent.map((file) => [file.path, file.state, file.separable]),
      [['doc', 'settled', false]],
    );
    const plan = await f.manager.startingContentPlan(own.id);
    assert.deepEqual(
      plan.steps.map((step) => [step.path, step.state, step.action]),
      [['doc', 'settled', 'settle']],
    );
    assert.match(plan.steps[0].diff, /^\+conversation$/m);
    const result = await f.manager.discardInherited(own.id);
    assert.deepEqual(result.settled, ['doc']);
    assert.deepEqual(result.kept, []);
    assert.equal(readFileSync(join(copy, 'doc'), 'utf8'), document({ 3: 'conversation' }));
    own = await f.view();
    assert.deepEqual(own.startingContent, []);
    assert.equal(own.changesSinceCreation.needsReviewCount, 0);
    assert.equal(
      (await sessionProvenance(f.db, f.services.git, f.id)).changes.find((change) => change.path === 'doc').certainty,
      'workspace',
    );
  }, projectWithEditedDocument()));
test('an external diff tool configured in Git does not hide that the starting content was taken out', async () =>
  fixture(async (f) => {
    // An external diff prints nothing Cerebro can read: the comparison must use Git's own diff.
    git(f.repo, 'config', 'diff.external', 'true');
    writeFileSync(join(f.workspace.root, 'doc'), document({ 3: 'conversation' }));
    const own = await f.view();
    assert.deepEqual(
      own.startingContent.map((file) => [file.path, file.state, file.separable]),
      [['doc', 'settled', false]],
    );
  }, projectWithEditedDocument()));
test('a kept file is settled once checked, only with the content it was checked with', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    writeFileSync(join(copy, 'doc'), document({ 2: 'conversation over the project edit' }));
    let own = await f.view();
    const plan = await f.manager.startingContentPlan(own.id);
    assert.equal(plan.steps[0].action, 'keep');
    assert.match(plan.steps[0].diff, /^\+conversation over the project edit$/m);
    const confirmed = [{ path: 'doc', version: plan.steps[0].version }];
    writeFileSync(join(copy, 'doc'), document({ 2: 'conversation, edited again' }));
    await assert.rejects(f.manager.discardInherited(own.id, confirmed), /modifié depuis votre vérification/);
    await assert.rejects(f.manager.discardInherited(own.id, [{ path: 'doc' }]), /Confirmations invalides/);
    writeFileSync(join(copy, 'doc'), document({ 2: 'conversation over the project edit' }));
    const result = await f.manager.discardInherited(own.id, confirmed);
    assert.deepEqual(result.settled, ['doc']);
    assert.equal(readFileSync(join(copy, 'doc'), 'utf8'), document({ 2: 'conversation over the project edit' }));
    own = await f.view();
    assert.deepEqual(own.startingContent, []);
  }, projectWithEditedDocument()));
const FORECAST_BLOCKER = 'Des conflits sont prévus avec la cible : mettez d’abord la copie à jour.';
test('conflicts with the target are forecast, then resolved in the copy by updating it', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    f.commit('session work');
    writeFileSync(join(f.repo, 'file'), 'project work\n');
    git(f.repo, 'commit', '-am', 'project work');
    let own;
    for (let i = 0; i < 200; i++) {
      own = await f.view();
      if (own.integrationConflicts) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.deepEqual(own.integrationConflicts, ['file']);
    assert.ok(own.mergeBlockers.includes(FORECAST_BLOCKER));
    await assert.rejects(f.manager.prepareAction(own.id, 'merge'), /Des conflits sont prévus/);
    await f.manager.updateFromTarget(own.id);
    own = await f.view();
    assert.equal(own.mergeInProgress, true);
    assert.deepEqual(own.conflicts, ['file']);
    await f.manager.abortTargetUpdate(own.id);
    own = await f.view();
    assert.equal(own.mergeInProgress, false);
    assert.equal(own.dirty, 0);
    await f.manager.updateFromTarget(own.id);
    await assert.rejects(f.manager.finishTargetUpdate(own.id), /Marqueurs de conflit/);
    writeFileSync(join(copy, 'file'), 'session and project work\n');
    own = await f.manager.finishTargetUpdate(own.id);
    assert.equal(own.mergeInProgress, false);
    assert.equal(own.behind, 0);
    assert.equal(own.dirty, 0);
    assert.doesNotMatch((await sessionProvenance(f.db, f.services.git, f.id)).warning, /incertaine/);
    assert.equal((await f.merge()).status, 'succeeded');
    assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), 'session and project work\n');
  }));
test('an unknown conflict forecast does not block the integration', async () =>
  fixture(async (f) => {
    f.manager.forecast = () => null;
    f.commit('session work');
    writeFileSync(join(f.repo, 'file'), 'project work\n');
    git(f.repo, 'commit', '-am', 'project work');
    const own = await f.view();
    assert.equal(own.integrationConflicts, null);
    assert.deepEqual(own.mergeBlockers, []);
    await f.manager.prepareAction(own.id, 'merge');
  }));
const lines = (count) => Array.from({ length: count }, (_, i) => `line ${i + 1}\n`).join('');
const withDocument = (repo) => {
  writeFileSync(join(repo, 'doc'), lines(10));
  git(repo, 'add', 'doc');
  git(repo, 'commit', '-m', 'doc');
};
const forecastOf = async (f) => {
  for (let i = 0; i < 200; i++) {
    const own = await f.view();
    if (own.integrationConflicts) return own;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Forecast timeout');
};
test('the conflict forecast follows a file renamed on one side and modified on the other', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    git(copy, 'mv', 'doc', 'renamed');
    git(copy, 'commit', '-m', 'rename');
    writeFileSync(join(f.repo, 'doc'), lines(10).replace('line 2\n', 'line 2 from the project\n'));
    git(f.repo, 'commit', '-am', 'project edit');
    let own = await forecastOf(f);
    assert.deepEqual(own.integrationConflicts, []);
    assert.ok(!own.mergeBlockers.includes(FORECAST_BLOCKER));
    const [major, minor] = /(\d+)\.(\d+)/
      .exec(execFileSync('git', ['version'], { encoding: 'utf8' }))
      .slice(1)
      .map(Number);
    assert.equal(own.integrationNote === null, major > 2 || (major === 2 && minor >= 38));
    await f.manager.updateFromTarget(own.id);
    own = await f.view();
    assert.equal(own.mergeInProgress, false);
    assert.equal(existsSync(join(copy, 'doc')), false);
    assert.match(readFileSync(join(copy, 'renamed'), 'utf8'), /line 2 from the project/);
  }, withDocument));
test('the conflict forecast follows a file renamed by the target and modified in the copy', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    writeFileSync(join(copy, 'doc'), lines(10).replace('line 9\n', 'line 9 from the copy\n'));
    git(copy, 'commit', '-am', 'copy edit');
    git(f.repo, 'mv', 'doc', 'renamed');
    git(f.repo, 'commit', '-m', 'rename');
    const own = await forecastOf(f);
    assert.deepEqual(own.integrationConflicts, []);
  }, withDocument));
test('the conflict forecast reports a renamed file whose lines both sides changed', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    writeFileSync(join(copy, 'doc'), lines(10).replace('line 2\n', 'line 2 from the copy\n'));
    git(copy, 'mv', 'doc', 'renamed');
    git(copy, 'commit', '-am', 'rename and edit');
    writeFileSync(join(f.repo, 'doc'), lines(10).replace('line 2\n', 'line 2 from the project\n'));
    git(f.repo, 'commit', '-am', 'project edit');
    const own = await forecastOf(f);
    assert.deepEqual(own.integrationConflicts, ['renamed']);
  }, withDocument));
test('updating a copy with the target runs the commit hooks and keeps the merge when they refuse', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    f.commit('session work');
    writeFileSync(join(f.repo, 'other'), 'project\n');
    git(f.repo, 'add', 'other');
    git(f.repo, 'commit', '-m', 'other');
    const hook = join(f.repo, '.git', 'hooks', 'commit-msg');
    const refuse = join(f.repo, 'refuse-commits');
    writeFileSync(hook, `#!/bin/sh\nif [ -e '${refuse}' ]; then echo 'commit-msg refuses' >&2; exit 1; fi\n`, {
      mode: 0o755,
    });
    writeFileSync(refuse, '');
    let own = await f.view();
    const head = git(copy, 'rev-parse', 'HEAD');
    await assert.rejects(
      f.manager.updateFromTarget(own.id),
      /refusé le commit de la mise à jour[^]*commit-msg refuses/,
    );
    own = await f.view();
    assert.equal(own.mergeInProgress, true);
    assert.equal(git(copy, 'rev-parse', 'HEAD'), head);
    await assert.rejects(f.manager.finishTargetUpdate(own.id), /commit-msg refuses/);
    own = await f.view();
    assert.equal(own.mergeInProgress, true);
    assert.equal(git(copy, 'rev-parse', 'HEAD'), head);
    rmSync(refuse);
    own = await f.manager.finishTargetUpdate(own.id);
    assert.equal(own.mergeInProgress, false);
    assert.equal(own.behind, 0);
  }));
test('a copy without conflicts is updated with the target in one merge commit', async () =>
  fixture(async (f) => {
    const copy = f.workspace.root;
    f.commit('session work');
    writeFileSync(join(f.repo, 'other'), 'project\n');
    git(f.repo, 'add', 'other');
    git(f.repo, 'commit', '-m', 'other');
    let own = await f.view();
    await assert.rejects(
      (async () => {
        writeFileSync(join(copy, 'pending'), 'x');
        try {
          await f.manager.updateFromTarget(own.id);
        } finally {
          rmSync(join(copy, 'pending'));
        }
      })(),
      /non commité/,
    );
    own = await f.manager.updateFromTarget(own.id);
    assert.equal(own.behind, 0);
    assert.equal(own.ahead, 2);
    assert.equal(readFileSync(join(copy, 'other'), 'utf8'), 'project\n');
    assert.match(git(copy, 'reflog', '-1', '--format=%gs'), /^commit \(merge\): /);
    await assert.rejects(f.manager.updateFromTarget(own.id), /déjà tous les commits/);
  }));
