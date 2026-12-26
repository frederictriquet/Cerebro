import { readFile, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { directoriesOf } from './git-directories.ts';
import { git, GitError, splitZ } from './git.ts';
import { errorMessage } from './util.ts';
import type { FolderOperation } from '../shared/worktrees.ts';

// [SPEC-PL-7] A Git operation left in a folder (merge, rebase, cherry-pick…, or the lock of a Git that died): what it
// waits for, and the two ways out of it, to finish it or to give it up.

const CONFLICT_MARKER = /^(<{7}|>{7})( |$)/m;
/** Files of `files` whose version in `source` (a revision, or `--cached` for the index) has a conflict marker line. */
async function filesWithMarkers(path: string, source: string, files: string[]): Promise<Set<string>> {
  if (!files.length) return new Set();
  const pattern = ['-l', '-z', '-E', '^(<<<<<<<|>>>>>>>)( |$)'];
  const args = source === '--cached' ? ['grep', '--cached', ...pattern] : ['grep', ...pattern, source];
  const output = await git(path, [...args, '--', ...files.map((file) => `:(literal)${file}`)]).catch((cause) => {
    // Exit code 1: no match. A missing revision has nothing to compare with either.
    if ((cause instanceof GitError && cause.code === 1) || source !== '--cached') return '';
    throw cause;
  });
  return new Set(splitZ(output).map((name) => (source === '--cached' ? name : name.slice(source.length + 1))));
}
/**
 * Files a merge in progress would commit with conflict markers: the files in conflict, as they are in the copy, and
 * the files already staged, as they are in the index (staging a file takes it out of the conflicts). A staged file
 * whose markers already were in one side of the merge keeps them as content.
 */
export async function remainingConflictMarkers(path: string, conflicts: string[]): Promise<string[]> {
  const remaining: string[] = [];
  for (const file of conflicts) {
    const content = await readFile(join(path, file), 'utf8').catch(() => null);
    if (content !== null && CONFLICT_MARKER.test(content)) remaining.push(file);
  }
  const staged = splitZ(await git(path, ['diff', '--cached', '--name-only', '-z', '--diff-filter=d'])).filter(
    (file) => !conflicts.includes(file),
  );
  const marked = [...(await filesWithMarkers(path, '--cached', staged))];
  if (marked.length) {
    const sides = await Promise.all(['HEAD', 'MERGE_HEAD'].map((side) => filesWithMarkers(path, side, marked)));
    remaining.push(...marked.filter((file) => !sides.some((side) => side.has(file))));
  }
  return remaining;
}

/** A commit keeps `index.lock` while its hooks run: only a lock older than this was left by a Git that died. */
export const STALE_LOCK_MS = 10 * 60_000;

/** The operation in progress in a folder and the files it still has in conflict. */
export interface OperationReading extends FolderOperation {
  files: string[];
}

const LOCK = 'index.lock';
const REBASE_DIRS = ['rebase-merge', 'rebase-apply'];

async function kindOf(gitDir: string): Promise<FolderOperation['kind'] | null> {
  const has = (name: string): boolean => existsSync(join(gitDir, name));
  if (has(LOCK)) return 'lock';
  // A rebase stopped on a commit may also have a CHERRY_PICK_HEAD: the rebase is what has to end.
  if (has('rebase-merge')) return 'rebase';
  if (has('rebase-apply')) return has('rebase-apply/applying') ? 'am' : 'rebase';
  if (has('MERGE_HEAD')) return 'merge';
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick';
  if (has('REVERT_HEAD')) return 'revert';
  return null;
}

export async function readOperation(path: string): Promise<OperationReading | null> {
  const { gitDir } = await directoriesOf(path);
  const kind = await kindOf(gitDir);
  if (kind === null) return null;
  if (kind === 'lock') {
    const lock = await stat(join(gitDir, LOCK)).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === 'ENOENT') return null;
      throw cause;
    });
    // Released since: what it was protecting is read instead.
    if (lock === null) return readOperation(path);
    return { kind, ready: Date.now() - lock.mtimeMs > STALE_LOCK_MS, files: [] };
  }
  const conflicts = splitZ(await git(path, ['diff', '--name-only', '-z', '--diff-filter=U']));
  const marked = await remainingConflictMarkers(path, conflicts);
  return { kind, ready: marked.length === 0, files: [...new Set([...conflicts, ...marked])] };
}

/**
 * Whether a rebase in progress in `path` is the one of `branch`: Git detaches the folder meanwhile, and no longer lists
 * the branch as open there.
 */
export async function rebases(path: string, branch: string): Promise<boolean> {
  if (!existsSync(path)) return false;
  const { gitDir } = await directoriesOf(path);
  for (const directory of REBASE_DIRS) {
    const name = await readFile(join(gitDir, directory, 'head-name'), 'utf8').catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === 'ENOENT') return null;
      throw cause;
    });
    if (name?.trim() === branch) return true;
  }
  return false;
}

/** Ends the operation with the changes made in the folder. A rebase may stop again on the conflicts of its next commit. */
export async function finishOperation(path: string, operation: OperationReading): Promise<void> {
  const { kind, files } = operation;
  if (kind === 'lock') throw new Error('Un verrou Git se retire, il ne se termine pas.');
  if (!operation.ready) throw new Error(`Fichiers encore en conflit : ${files.join(', ')}.`);
  if (files.length) await git(path, ['add', '-A', '--', ...files.map((file) => `:(literal)${file}`)]);
  try {
    await git(path, kind === 'merge' ? ['commit', '--no-edit'] : [kind, '--continue'], { env: { GIT_EDITOR: 'true' } });
  } catch (cause) {
    const left = await readOperation(path);
    if (left !== null && left.kind === kind && !left.ready) return;
    const detail = (cause instanceof GitError && (cause.stderr.trim() || cause.stdout.trim())) || errorMessage(cause);
    throw new Error(`Git a refusé de terminer l’opération : ${detail}`, { cause });
  }
}

/** Gives the operation up: the folder returns to where it was before. A lock is only removed once it is stale. */
export async function abortOperation(path: string, operation: OperationReading): Promise<void> {
  if (operation.kind !== 'lock') {
    await git(path, [operation.kind, '--abort']);
    return;
  }
  if (!operation.ready) throw new Error('Git travaille peut-être encore dans ce dossier : son verrou est récent.');
  await rm(join((await directoriesOf(path)).gitDir, LOCK));
}
