import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import {
  parseEventsMessage,
  parseGitInfo,
  parseProjectGitMap,
  pullBlockedReason,
  pushBlockedReason,
} from '../shared/types.ts';

const root = mkdtempSync(join(tmpdir(), 'cerebro-git-summary-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
// Imported after the environment: Git helpers load the configuration, which reads the data directory's env file.
const { gitBehind, gitSummary } = await import('../server/git-summary.ts');
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});
const git = (repo, ...args) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function fixture() {
  const repo = mkdtempSync(join(root, 'repo-'));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'Développeur <équipe>');
  git(repo, 'config', 'user.email', 'test@example.com');
  return repo;
}
function base(repo) {
  writeFileSync(join(repo, 'file'), 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'Départ');
  return git(repo, 'rev-parse', 'HEAD');
}
function upstream(repo) {
  const remote = mkdtempSync(join(root, 'remote-'));
  git(remote, 'init', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-u', 'origin', 'main');
}
function commit(repo, message) {
  writeFileSync(join(repo, 'file'), `${message}\n`);
  git(repo, 'commit', '-am', message);
  return git(repo, 'rev-parse', 'HEAD');
}

test('unpushed preview uses the upstream range, shows newest first, and preserves staged and unstaged changes', async () => {
  const repo = fixture();
  const first = base(repo);
  upstream(repo);
  const hashes = [
    commit(repo, 'Corriger les accents'),
    commit(repo, '<script> & message\n\nCorps détaillé'),
    commit(repo, 'Dernier changement'),
  ];
  // A divergent upstream must not appear among the local commits.
  const remoteTip = git(repo, 'commit-tree', 'HEAD^{tree}', '-p', first, '-m', 'Changement distant');
  git(repo, 'update-ref', 'refs/remotes/origin/main', remoteTip);
  writeFileSync(join(repo, 'file'), 'staged\n');
  git(repo, 'add', 'file');
  writeFileSync(join(repo, 'file'), 'unstaged\n');
  writeFileSync(join(repo, 'new'), 'untracked\n');
  const index = readFileSync(join(repo, '.git/index'));
  const refs = git(repo, 'show-ref');
  const summary = parseGitInfo(await gitSummary(repo, true, true));
  assert.equal(summary.ahead, 3);
  assert.equal(summary.behind, 1);
  assert.equal(await gitBehind(repo), 1);
  assert.equal(summary.dirty, 2);
  assert.deepEqual(summary.dirtyFiles, { paths: ['file', 'new'], truncated: false });
  assert.equal(summary.pendingCommits.upstream, 'origin/main');
  assert.equal(summary.incomingCommits.upstream, 'origin/main');
  assert.deepEqual(
    summary.incomingCommits.commits.map((c) => c.subject),
    ['Changement distant'],
  );
  assert.deepEqual(
    summary.pendingCommits.commits.map((c) => c.hash),
    hashes.reverse(),
  );
  assert.deepEqual(
    summary.pendingCommits.commits.map((c) => c.subject),
    ['Dernier changement', '<script> & message', 'Corriger les accents'],
  );
  assert.ok(summary.pendingCommits.commits.every((c) => c.author === 'Développeur équipe'));
  assert.equal(summary.pendingCommits.truncated, false);
  assert.deepEqual(readFileSync(join(repo, '.git/index')), index);
  assert.equal(git(repo, 'show-ref'), refs);
  assert.equal(readFileSync(join(repo, 'file'), 'utf8'), 'unstaged\n');
  assert.equal(readFileSync(join(repo, 'new'), 'utf8'), 'untracked\n');
  assert.equal((await gitSummary(repo)).pendingCommits, undefined);
  assert.equal((await gitSummary(repo)).incomingCommits, undefined);
  git(repo, 'push', 'origin', 'main:preview'); // Does not move the upstream reference.
  assert.equal((await gitSummary(repo, true)).ahead, 3);
  git(repo, 'update-ref', 'refs/remotes/origin/main', hashes[0]);
  const pushed = await gitSummary(repo, true, true);
  assert.equal(pushed.ahead, 0);
  assert.equal(pushed.behind, 0);
  assert.equal(await gitBehind(repo), 0);
  assert.deepEqual(pushed.pendingCommits.commits, []);
  assert.deepEqual(pushed.incomingCommits.commits, []);
});

test('preview is bounded while the full count remains available', async () => {
  const repo = fixture();
  let tip = base(repo);
  upstream(repo);
  for (let i = 1; i <= 53; i++) tip = git(repo, 'commit-tree', 'HEAD^{tree}', '-p', tip, '-m', `Change ${i}`);
  git(repo, 'update-ref', 'refs/heads/main', tip);
  const summary = await gitSummary(repo, true);
  assert.equal(summary.ahead, 53);
  assert.equal(summary.pendingCommits.commits.length, 50);
  assert.equal(summary.pendingCommits.truncated, true);
  assert.equal(summary.pendingCommits.commits[0].subject, 'Change 53');
  assert.equal(summary.pendingCommits.commits.at(-1).subject, 'Change 4');
});

test('missing repository, unborn branch and missing upstream never invent commits to push', async () => {
  const directory = mkdtempSync(join(root, 'plain-'));
  const plain = await gitSummary(directory, true);
  assert.equal(plain.hasCommits, false);
  assert.equal(plain.repository, false);
  assert.equal(plain.error, undefined);
  // A missing folder is not a repository either, not a read failure.
  const missing = await gitSummary(join(root, 'missing'), true);
  assert.equal(missing.branch, null);
  assert.equal(missing.repository, false);
  assert.equal(missing.error, undefined);
  // A failure is not "not a repository": it must not pass for a clean tree.
  writeFileSync(join(directory, 'file'), 'not a folder\n');
  const failed = await gitSummary(join(directory, 'file'));
  assert.equal(failed.repository, true);
  assert.match(failed.error ?? '', /Impossible de lire l’état Git/);
  const repo = fixture();
  assert.deepEqual(await gitSummary(repo, true), {
    repository: true,
    branch: 'main',
    dirty: 0,
    dirtyFiles: { paths: [], truncated: false },
    staged: 0,
    ahead: 0,
    behind: 0,
    hasCommits: false,
    hasUpstream: false,
  });
  assert.equal(await gitBehind(repo), 0);
  assert.equal(await gitBehind(directory), 0);
  assert.equal(await gitBehind(join(root, 'missing')), 0);
  base(repo);
  const summary = await gitSummary(repo, true);
  assert.equal(summary.ahead, null);
  assert.equal(summary.behind, null);
  assert.equal(await gitBehind(repo), 0);
  assert.equal(summary.hasCommits, true);
  assert.equal(summary.hasUpstream, false);
  assert.equal(summary.pendingCommits, undefined);
  assert.deepEqual(parseGitInfo({ branch: 'main', dirty: 0, ahead: 3 }), {
    repository: true,
    branch: 'main',
    dirty: 0,
    ahead: 3,
    hasCommits: true,
    hasUpstream: true,
  });
  assert.deepEqual(parseProjectGitMap({ a: { behind: 2 }, b: { behind: 0 }, broken: { behind: -1 } }), {
    a: 2,
    b: 0,
  });
  assert.equal(parseProjectGitMap(null), null);
  assert.deepEqual(parseEventsMessage({ type: 'git-sync' }), { type: 'git-sync' });
});

test('dirty file list names each counted path once, unquoted, and a malformed list does not hide the summary', async () => {
  const repo = fixture();
  base(repo);
  writeFileSync(join(repo, 'à renommer'), 'contenu\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'Ajout');
  git(repo, 'mv', 'à renommer', 'renommé "ici"');
  writeFileSync(join(repo, 'file'), 'modifié\n');
  mkdirSync(join(repo, 'dossier'));
  writeFileSync(join(repo, 'dossier', 'a'), '');
  writeFileSync(join(repo, 'dossier', 'b'), '');
  const summary = parseGitInfo(await gitSummary(repo));
  assert.equal(summary.dirty, 3);
  assert.deepEqual(summary.dirtyFiles, { paths: ['file', 'renommé "ici"', 'dossier/'], truncated: false });
  const { dirtyFiles: _, ...older } = summary;
  assert.equal(parseGitInfo(older).dirtyFiles, undefined); // Older servers send no list.
  const malformed = parseGitInfo({ ...summary, dirtyFiles: { paths: [1], truncated: false } });
  assert.equal(malformed.dirty, 3);
  assert.equal(malformed.dirtyFiles, undefined);
});

test('[SPEC-UI-8] the last commit gives the subject and the committer date of HEAD; an older server or a bad value leaves it out', async () => {
  const repo = fixture();
  assert.equal((await gitSummary(repo)).lastCommit, undefined); // Unborn branch: no commit to read.
  assert.equal('lastCommit' in (await gitSummary(repo)), false);
  base(repo);
  commit(repo, 'Corriger les accents : « é »');
  const summary = await gitSummary(repo);
  assert.equal(summary.lastCommit.subject, 'Corriger les accents : « é »');
  assert.equal(Date.parse(summary.lastCommit.date), Number(git(repo, 'log', '-1', '--format=%ct')) * 1000);
  const parsed = parseGitInfo(summary);
  assert.deepEqual(parsed.lastCommit, summary.lastCommit);
  // A response without the field (older machine) is read as before, with no last commit.
  const { lastCommit: _, ...older } = summary;
  assert.equal(parseGitInfo(older).lastCommit, undefined);
  assert.equal(parseGitInfo(older).branch, 'main');
  // A malformed value is dropped without hiding the rest of the state.
  for (const bad of [{ subject: 3, date: summary.lastCommit.date }, { subject: 'x', date: 'hier' }, 'x', null]) {
    const malformed = parseGitInfo({ ...summary, lastCommit: bad });
    assert.equal(malformed.branch, 'main');
    assert.equal(malformed.lastCommit, undefined);
  }
});

test('detached HEAD disables Push with an explanation, even with commits and no upstream', async () => {
  const repo = fixture();
  base(repo);
  const summary = parseGitInfo(await gitSummary(repo, true));
  assert.equal(pushBlockedReason(summary), null); // Branch without upstream: first push is allowed.
  git(repo, 'checkout', '--detach', 'HEAD');
  const detached = parseGitInfo(await gitSummary(repo, true));
  assert.equal(detached.repository, true);
  assert.equal(detached.branch, null);
  assert.equal(detached.hasCommits, true);
  assert.equal(detached.hasUpstream, false);
  assert.match(pushBlockedReason(detached), /HEAD détachée/);
  assert.match(pushBlockedReason({ ...detached, ahead: 2 }), /HEAD détachée/);
  assert.equal(pushBlockedReason({ ...summary, hasUpstream: true, ahead: 0 }), 'Rien à pousser');
  assert.match(pullBlockedReason(detached), /HEAD détachée/);
  assert.match(pullBlockedReason(summary), /upstream/);
  assert.equal(pullBlockedReason({ ...summary, hasUpstream: true, ahead: 0 }), null);
  assert.equal(pullBlockedReason({ ...summary, hasUpstream: true, ahead: 2 }), null);
  assert.match(pullBlockedReason({ ...summary, hasUpstream: true, dirty: 1 }), /Modifications en attente/);
});

test('status larger than the former 1 MiB buffer is counted, and an unreadable repository is an error, not "not a repository"', async () => {
  const repo = fixture();
  base(repo);
  const dir = join(repo, 'untracked');
  mkdirSync(dir);
  const files = 6000;
  for (let i = 0; i < files; i++) writeFileSync(join(dir, `${String(i).padStart(6, '0')}-${'x'.repeat(200)}`), '');
  assert.ok(
    execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all'], { maxBuffer: 16 * 1024 * 1024 })
      .length >
      1024 * 1024,
  );
  git(repo, 'config', 'status.showUntrackedFiles', 'all');
  const big = await gitSummary(repo);
  assert.equal(big.error, undefined);
  assert.equal(big.branch, 'main');
  assert.equal(big.dirty, files);
  assert.equal(big.dirtyFiles.paths.length, 200);
  assert.equal(big.dirtyFiles.truncated, true);
  assert.equal(big.dirtyFiles.paths[0], `untracked/000000-${'x'.repeat(200)}`);
  writeFileSync(join(repo, '.git/index'), 'corrompu');
  const broken = await gitSummary(repo, true);
  assert.equal(broken.repository, true);
  assert.match(broken.error, /Impossible de lire l’état Git : .*index/);
  const parsed = parseGitInfo(broken);
  assert.equal(parsed.repository, true);
  assert.equal(parsed.error, broken.error);
  assert.equal(parseGitInfo({ branch: null, dirty: 0, ahead: 0 }).repository, false); // Older servers.
});

test('project API exposes previews on request without launching an agent', async () => {
  const { SessionManager } = await import('../server/sessions.ts');
  const { UpdateManager } = await import('../server/updates.ts');
  const { PeerSync } = await import('../server/peers.ts');
  const { buildServer } = await import('../server/index.ts');
  mock.method(UpdateManager.prototype, 'start', () => {});
  mock.method(PeerSync.prototype, 'sync', async function () {
    this.markReady();
    this.markSynced();
  });
  const launch = mock.method(SessionManager.prototype, 'launch', async () => {
    throw new Error('Unexpected agent');
  });
  const repo = fixture();
  base(repo);
  upstream(repo);
  commit(repo, 'API preview');
  const app = await buildServer();
  try {
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Preview', path: repo },
    });
    assert.equal(created.statusCode, 201);
    const url = `/api/projects/${created.json().id}/git`;
    const plain = (await app.inject({ method: 'GET', url })).json();
    assert.equal(plain.pendingCommits, undefined);
    // [SPEC-UI-8] The route serves the last commit without any query.
    assert.equal(parseGitInfo(plain).lastCommit.subject, 'API preview');
    const response = await app.inject({ method: 'GET', url: `${url}?commits=true` });
    assert.equal(response.statusCode, 200);
    assert.equal(parseGitInfo(response.json()).pendingCommits.commits[0].subject, 'API preview');
    assert.equal((await app.inject({ method: 'GET', url: '/api/projects/missing/git?commits=true' })).statusCode, 404);
    assert.equal(launch.mock.callCount(), 0);
  } finally {
    await app.close();
  }
});

test("les fichiers déjà indexés sont comptés : le commit automatique s'arrête sur un conflit avec eux", async () => {
  const repo = fixture();
  base(repo);
  writeFileSync(join(repo, 'staged.txt'), 'indexé\n');
  writeFileSync(join(repo, 'loose.txt'), 'pas indexé\n');
  git(repo, 'add', 'staged.txt');
  const summary = await gitSummary(repo);
  assert.equal(summary.staged, 1);
  assert.equal(summary.dirty, 2);
  assert.equal(parseGitInfo({ ...summary }).staged, 1);
});
