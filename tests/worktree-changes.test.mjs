import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-UI-8] What a copy changes against its target branch, and the diff of one file: reads from the folder of the copy.
const root = mkdtempSync(join(tmpdir(), 'cerebro-worktree-changes-'));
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
const { buildServer } = await import('../server/index.ts');
const { countLines, hunksOf, parseNameStatus, parseNumstat, readCopyChanges, readCopyDiff } =
  await import('../server/worktree-changes.ts');
const { COPY_FILES_LIMIT } = await import('../shared/worktrees.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
const git = (path, ...args) =>
  execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const lines = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}\n`).join('');

const repo = join(root, 'repo');
mkdirSync(repo);
git(repo, 'init', '-b', 'main');
git(repo, 'config', 'user.email', 'test@example.com');
git(repo, 'config', 'user.name', 'Test');
writeFileSync(join(repo, 'recette.md'), lines('ligne', 6));
writeFileSync(join(repo, 'notes.md'), lines('note', 4));
writeFileSync(join(repo, 'ancien.txt'), lines('ancien', 3));
writeFileSync(join(repo, 'cible.txt'), lines('cible', 2));
writeFileSync(join(repo, 'script.sh'), '#!/bin/sh\necho ok\n');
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
const copy = workspace.path;
// Committed in the copy: a changed file, a new file, a deleted file and a binary file.
writeFileSync(join(copy, 'recette.md'), lines('ligne', 6).replace('ligne 2\n', 'ligne deux\nligne 2 bis\n'));
writeFileSync(join(copy, 'nouveau.md'), lines('neuf', 5));
rmSync(join(copy, 'ancien.txt'));
writeFileSync(join(copy, 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
git(copy, 'add', '-A');
git(copy, 'commit', '-m', 'travail commité');
// Not committed: a file edited on top of its commit, a tracked file edited, a file Git does not know, a symbolic link.
writeFileSync(join(copy, 'nouveau.md'), `${lines('neuf', 5)}neuf encore\n`);
writeFileSync(join(copy, 'notes.md'), lines('note', 4).replace('note 4\n', ''));
writeFileSync(join(copy, 'brouillon.txt'), 'un\ndeux\ntrois');
writeFileSync(join(copy, 'binaire.dat'), Buffer.from([1, 0, 2]));
symlinkSync(root, join(copy, 'sortie'));
chmodSync(join(copy, 'script.sh'), 0o755);
// The target moves on after the copy forked: its own change is not the copy's.
writeFileSync(join(repo, 'cible.txt'), lines('cible', 9));
git(repo, 'add', '.');
git(repo, 'commit', '-m', 'la cible avance');
const headBefore = git(copy, 'rev-parse', 'HEAD');
const statusBefore = git(copy, 'status', '--porcelain');
after(() => {
  mock.restoreAll();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('the parsers read the NUL-terminated listings of Git', () => {
  assert.deepEqual(
    [...parseNumstat('3\t1\ta.txt\0-\t-\timg.png\0')],
    [
      ['a.txt', { added: 3, removed: 1 }],
      ['img.png', { added: null, removed: null }],
    ],
  );
  assert.deepEqual(
    [...parseNameStatus('A\0new.txt\0D\0gone.txt\0M\0a.txt\0T\0link\0')],
    [
      ['new.txt', 'added'],
      ['gone.txt', 'deleted'],
      ['a.txt', 'modified'],
      ['link', 'modified'],
    ],
  );
  assert.equal(countLines(Buffer.from('a\nb\n')), 2);
  assert.equal(countLines(Buffer.from('a\nb')), 2, 'the last line counts without its newline');
  assert.equal(countLines(Buffer.from('')), 0);
  assert.equal(countLines(Buffer.from([65, 0, 66])), null, 'a NUL byte makes a file binary');
  assert.equal(
    hunksOf('diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n'),
    '@@ -1 +1 @@\n-a\n+b\n',
  );
  assert.equal(hunksOf('diff --git a/x b/x\nold mode 100644\nnew mode 100755\n'), '');
});

test('the changes of a copy are its own commits and uncommitted files, counted, against the fork point of its target', async () => {
  const app = await buildServer();
  try {
    const inventory = (await app.inject({ method: 'GET', url: `/api/projects/${project.id}/worktrees` })).json();
    const view = inventory.worktrees.find((candidate) => candidate.sessionId === conversation.id);
    assert.ok(view, 'the copy is in the inventory');
    const response = await app.inject({ method: 'GET', url: `/api/worktrees/${view.id}/changes` });
    assert.equal(response.statusCode, 200, response.body);
    const changes = response.json();
    assert.equal(changes.target, 'main');
    assert.deepEqual(
      changes.files.map((file) => [file.path, file.status, file.added, file.removed, file.uncommitted]),
      [
        ['ancien.txt', 'deleted', 0, 3, false],
        ['binaire.dat', 'added', null, null, true],
        ['brouillon.txt', 'added', 3, 0, true],
        ['image.png', 'added', null, null, false],
        ['notes.md', 'modified', 0, 1, true],
        ['nouveau.md', 'added', 6, 0, true],
        ['recette.md', 'modified', 2, 1, false],
        ['script.sh', 'modified', 0, 0, true],
        ['sortie', 'added', null, null, true],
      ],
    );
    assert.equal(changes.count, 9);
    assert.equal(changes.added, 11);
    assert.equal(changes.removed, 5);
    assert.ok(!changes.files.some((file) => file.path === 'cible.txt'), 'the target’s own commit is not the copy’s');
    assert.equal(git(copy, 'rev-parse', 'HEAD'), headBefore, 'nothing was committed');
    assert.equal(git(copy, 'status', '--porcelain'), statusBefore, 'nothing was staged or changed');
  } finally {
    await app.close();
  }
});

test('the diff of a file is its hunks, whether the change is committed, uncommitted or in a file Git does not track', async () => {
  const app = await buildServer();
  try {
    const inventory = (await app.inject({ method: 'GET', url: `/api/projects/${project.id}/worktrees` })).json();
    const view = inventory.worktrees.find((candidate) => candidate.sessionId === conversation.id);
    const diff = async (path) =>
      app.inject({ method: 'GET', url: `/api/worktrees/${view.id}/diff?path=${encodeURIComponent(path)}` });
    const committed = (await diff('recette.md')).json();
    assert.equal(committed.path, 'recette.md');
    assert.equal(committed.binary, false);
    assert.equal(committed.truncated, false);
    assert.match(committed.patch, /^@@ -1,5 \+1,6 @@/);
    assert.match(committed.patch, /\n-ligne 2\n\+ligne deux\n\+ligne 2 bis\n/);
    assert.ok(!/^(diff --git|index |--- |\+\+\+ )/m.test(committed.patch), 'no header lines of Git');
    // Committed then edited: the diff holds both, from the fork point.
    const mixed = (await diff('nouveau.md')).json();
    assert.match(mixed.patch, /^@@ -0,0 \+1,6 @@\n\+neuf 1\n/);
    assert.ok(mixed.patch.endsWith('+neuf encore\n'));
    assert.match((await diff('notes.md')).json().patch, /-note 4\n/);
    assert.match((await diff('ancien.txt')).json().patch, /^@@ -1,3 \+0,0 @@\n-ancien 1\n-ancien 2\n-ancien 3\n$/);
    // A file Git does not track yet reads as added lines, and says when the last line has no newline.
    assert.equal(
      (await diff('brouillon.txt')).json().patch,
      '@@ -0,0 +1,3 @@\n+un\n+deux\n+trois\n\\ No newline at end of file\n',
    );
    for (const binary of ['image.png', 'binaire.dat']) {
      assert.deepEqual((await diff(binary)).json(), { path: binary, binary: true, truncated: false, patch: '' });
    }
    // A change of mode alone has no hunk and is not binary.
    assert.deepEqual((await diff('script.sh')).json(), {
      path: 'script.sh',
      binary: false,
      truncated: false,
      patch: '',
    });
    // A file the copy does not change has no diff.
    assert.equal((await diff('cible.txt')).statusCode, 404);
    assert.equal((await diff('absent.txt')).statusCode, 404);
    assert.equal(git(copy, 'status', '--porcelain'), statusBefore);
  } finally {
    await app.close();
  }
});

test('the diff reads only the files of the copy: no path outside it, no pattern, no name through a link', async () => {
  const app = await buildServer();
  try {
    const inventory = (await app.inject({ method: 'GET', url: `/api/projects/${project.id}/worktrees` })).json();
    const view = inventory.worktrees.find((candidate) => candidate.sessionId === conversation.id);
    writeFileSync(join(root, 'secret.txt'), 'ne pas lire\n');
    for (const path of ['../../secret.txt', join(root, 'secret.txt'), 'sortie/secret.txt', ':(glob)*.md', '*', '']) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/worktrees/${view.id}/diff?path=${encodeURIComponent(path)}`,
      });
      assert.notEqual(response.statusCode, 200, `${path}: ${response.body}`);
      assert.ok(!response.body.includes('ne pas lire'), `${path} did not read outside the copy`);
    }
    assert.equal((await app.inject({ method: 'GET', url: `/api/worktrees/${view.id}/diff` })).statusCode, 400);
    const empty = await app.inject({ method: 'GET', url: `/api/worktrees/${view.id}/diff?path=` });
    assert.equal(empty.statusCode, 400);
    assert.match(empty.json().error, /Fichier requis/);
    // The link itself is a file of the copy; its content is the link, never what it points at.
    const link = await app.inject({ method: 'GET', url: `/api/worktrees/${view.id}/diff?path=sortie` });
    assert.ok(!link.body.includes('ne pas lire'));
  } finally {
    await app.close();
  }
});

test('an unknown copy is a 404, and a copy without a target says so', async () => {
  const app = await buildServer();
  try {
    assert.equal((await app.inject({ method: 'GET', url: '/api/worktrees/missing/changes' })).statusCode, 404);
    assert.equal((await app.inject({ method: 'GET', url: '/api/worktrees/missing/diff?path=a' })).statusCode, 404);
  } finally {
    await app.close();
  }
});

test('a long list stops at its limit, a huge diff stops at a whole line, and a copy that cannot be read says why', async () => {
  const many = join(root, 'many');
  mkdirSync(many);
  git(many, 'init', '-b', 'main');
  git(many, 'config', 'user.email', 'test@example.com');
  git(many, 'config', 'user.name', 'Test');
  writeFileSync(join(many, 'gros.txt'), 'début\n');
  git(many, 'add', '.');
  git(many, 'commit', '-m', 'base');
  const view = { path: many, targetHead: git(many, 'rev-parse', 'HEAD'), targetBranch: 'refs/heads/main', error: null };
  for (let index = 0; index < COPY_FILES_LIMIT + 5; index += 1)
    writeFileSync(join(many, `f${String(index).padStart(3, '0')}.txt`), 'a\nb\n');
  const changes = await readCopyChanges(view);
  assert.equal(changes.count, COPY_FILES_LIMIT + 5);
  assert.equal(changes.files.length, COPY_FILES_LIMIT);
  assert.equal(changes.files[0].path, 'f000.txt');
  assert.equal(changes.added, COPY_FILES_LIMIT * 2, 'the totals are those of the files listed');
  assert.equal(changes.target, 'main');
  // A change of more than 512 Ko is cut at a line, and says so.
  writeFileSync(join(many, 'gros.txt'), `début\n${'une ligne assez longue pour remplir le fichier\n'.repeat(20_000)}`);
  const big = await readCopyDiff(view, 'gros.txt');
  assert.equal(big.truncated, true);
  assert.ok(big.patch.length <= 512 * 1024);
  assert.ok(big.patch.endsWith('\n'));
  assert.ok(big.patch.startsWith('@@ '));
  assert.equal((await readCopyDiff(view, 'f000.txt')).truncated, false);
  // A copy the server could not read, or without a target, is refused with its reason.
  await assert.rejects(readCopyChanges({ ...view, error: 'Dossier introuvable' }), /Dossier introuvable/);
  await assert.rejects(readCopyChanges({ ...view, targetHead: null }), /pas de branche cible/);
  await assert.rejects(readCopyDiff({ ...view, targetBranch: null }, 'gros.txt'), /pas de branche cible/);
  await assert.rejects(readCopyDiff(view, undefined), /Fichier requis/);
  await assert.rejects(readCopyDiff(view, 'a\0b'), /Fichier requis/);
});
