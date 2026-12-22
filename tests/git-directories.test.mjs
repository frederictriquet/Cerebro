import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-WS-2] The git directory and the common directory of a worktree are read from `.git` and `commondir`, not from
// two `git rev-parse` processes per copy: with 200 copies the processes were most of the cost of an inventory.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'cerebro-git-directories-')));
after(() => rmSync(root, { recursive: true, force: true }));
const { directoriesOf } = await import('../server/git-directories.ts');

const git = (path, ...args) =>
  execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function repository(name) {
  const repo = join(root, name);
  mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'file'), 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  return repo;
}
/** What Git itself answers for a folder. */
const askedToGit = (path) => ({
  gitDir: realpathSync(git(path, 'rev-parse', '--absolute-git-dir')),
  commonDir: realpathSync(resolve(path, git(path, 'rev-parse', '--git-common-dir'))),
});
/** Runs `read` with a `git` that logs its calls; returns how many there were. */
async function gitCallsDuring(read) {
  const bin = mkdtempSync(join(root, 'shim-'));
  const calls = join(bin, 'calls');
  const real = execFileSync('which', ['git']).toString().trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$@" >> '${calls}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const previous = process.env.PATH;
  process.env.PATH = `${bin}:${previous}`;
  try {
    await read();
    return existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(Boolean).length : 0;
  } finally {
    process.env.PATH = previous;
  }
}

test('a primary worktree: its `.git` folder is both directories, from any folder below it', async () => {
  const repo = repository('primary');
  mkdirSync(join(repo, 'a', 'b'), { recursive: true });
  for (const path of [repo, join(repo, 'a', 'b')]) {
    const calls = await gitCallsDuring(async () => {
      assert.deepEqual(await directoriesOf(path), { gitDir: join(repo, '.git'), commonDir: join(repo, '.git') });
    });
    assert.equal(calls, 0, 'no process');
    assert.deepEqual(await directoriesOf(path), askedToGit(path));
  }
});

test('a linked worktree: its own git directory under `worktrees/`, and the common one of the repository', async () => {
  const repo = repository('linked-source');
  const copy = join(root, 'linked-copy');
  git(repo, 'worktree', 'add', '-b', 'copy', copy);
  mkdirSync(join(copy, 'sub'));
  for (const path of [copy, join(copy, 'sub')]) {
    let read;
    const calls = await gitCallsDuring(async () => {
      read = await directoriesOf(path);
    });
    assert.equal(calls, 0);
    assert.equal(read.commonDir, join(repo, '.git'));
    assert.equal(read.gitDir, join(repo, '.git', 'worktrees', 'linked-copy'));
    assert.deepEqual(read, askedToGit(path));
  }
});

test('the pointers may be relative, as Git writes them with worktree.useRelativePaths', async () => {
  const repo = repository('relative-source');
  const copy = join(root, 'relative-copy');
  git(repo, 'worktree', 'add', '-b', 'relative', copy);
  const gitDir = join(repo, '.git', 'worktrees', 'relative-copy');
  writeFileSync(join(copy, '.git'), 'gitdir: ../relative-source/.git/worktrees/relative-copy\n');
  writeFileSync(join(gitDir, 'commondir'), '../..\n');
  const calls = await gitCallsDuring(async () => {
    assert.deepEqual(await directoriesOf(copy), { gitDir, commonDir: join(repo, '.git') });
  });
  assert.equal(calls, 0);
  assert.deepEqual(await directoriesOf(copy), askedToGit(copy));
});

test('a git directory kept apart, with no `commondir`, is its own common directory', async () => {
  const repo = join(root, 'apart');
  mkdirSync(repo);
  git(repo, 'init', '-b', 'main', '--separate-git-dir', join(root, 'apart.git'));
  assert.equal(readFileSync(join(repo, '.git'), 'utf8').startsWith('gitdir: '), true);
  const read = await directoriesOf(repo);
  assert.deepEqual(read, { gitDir: join(root, 'apart.git'), commonDir: join(root, 'apart.git') });
  assert.deepEqual(read, askedToGit(repo));
});

test('a path through a symbolic link gives the real directories', async () => {
  const repo = repository('through-link');
  symlinkSync(repo, join(root, 'link-to-repo'));
  assert.deepEqual(await directoriesOf(join(root, 'link-to-repo')), {
    gitDir: join(repo, '.git'),
    commonDir: join(repo, '.git'),
  });
});

test('what the files do not say is asked to Git, whose error stands', async () => {
  const broken = join(root, 'broken');
  mkdirSync(broken);
  writeFileSync(join(broken, '.git'), 'not a git file\n');
  let failure;
  const calls = await gitCallsDuring(async () => {
    failure = await directoriesOf(broken).then(
      () => null,
      (cause) => cause,
    );
  });
  assert.equal(calls, 1, 'one question, for both directories');
  assert.ok(failure, 'Git refuses a `.git` it cannot read');
  assert.match(String(failure.message), /invalid gitfile|not a git repository/i);

  const nowhere = join(root, 'nowhere');
  mkdirSync(nowhere);
  await assert.rejects(directoriesOf(nowhere), /not a git repository/i);
});
