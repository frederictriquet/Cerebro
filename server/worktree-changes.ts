import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  COPY_FILES_LIMIT,
  type CopyChanges,
  type CopyDiff,
  type CopyFileChange,
  type WorktreeView,
} from '../shared/worktrees.ts';
import { branchLabel, git, GitError, splitZ } from './git.ts';
import { GitOutputLimitError } from './git-process.ts';
import { WorktreeError } from './worktrees.ts';

/** [SPEC-UI-8] What a copy changes against its target branch, and the change of one file: reads only. */

/** A file bigger than this has no line count, and its diff stops here (the diff is cut at a whole line). */
const SIZE_LIMIT = 512 * 1024;
/** Git treats a file as binary when a NUL byte is in its first 8000 bytes. */
const BINARY_PREFIX = 8000;
/** The paths come from the request: Git reads them as literal names, never as pathspec patterns. */
const LITERAL = { GIT_LITERAL_PATHSPECS: '1' };

type Readable = Pick<WorktreeView, 'path' | 'targetHead' | 'targetBranch' | 'error'>;

/** The commit the copy forked from: its changes are what the target does not have, whatever the target did since. */
async function forkPoint(view: Readable): Promise<string> {
  if (view.error) throw new WorktreeError(view.error);
  if (!view.targetHead || !view.targetBranch)
    throw new WorktreeError('Cette copie n’a pas de branche cible à comparer.');
  try {
    return (await git(view.path, ['merge-base', 'HEAD', view.targetHead])).trim();
  } catch (cause) {
    if (cause instanceof GitError && cause.code === 1)
      throw new WorktreeError('La copie et sa cible n’ont aucun commit en commun.');
    throw cause;
  }
}

/** `git diff --numstat -z`: `added TAB removed TAB path NUL`, `-` for both counts of a binary file. */
export function parseNumstat(output: string): Map<string, { added: number | null; removed: number | null }> {
  const counts = new Map<string, { added: number | null; removed: number | null }>();
  for (const entry of splitZ(output)) {
    const [added, removed, ...path] = entry.split('\t');
    counts.set(path.join('\t'), {
      added: added === '-' ? null : Number(added),
      removed: removed === '-' ? null : Number(removed),
    });
  }
  return counts;
}

/** `git diff --name-status -z --no-renames`: `letter NUL path NUL`; a type change or an unmerged path is a change. */
export function parseNameStatus(output: string): Map<string, CopyFileChange['status']> {
  const statuses = new Map<string, CopyFileChange['status']>();
  const entries = output.split('\0');
  for (let i = 0; i + 1 < entries.length; i += 2) {
    const letter = entries[i];
    statuses.set(entries[i + 1], letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified');
  }
  return statuses;
}

/** Lines of a text the way Git counts them: the last one counts without its newline; null for binary content. */
export function countLines(content: Buffer): number | null {
  if (content.subarray(0, BINARY_PREFIX).includes(0)) return null;
  let lines = 0;
  for (const byte of content) if (byte === 10) lines += 1;
  return content.length > 0 && content[content.length - 1] !== 10 ? lines + 1 : lines;
}

/** Untracked files of the copy, which `git diff` does not know. */
const untrackedFiles = async (path: string): Promise<string[]> =>
  splitZ(await git(path, ['ls-files', '--others', '--exclude-standard', '-z'])).sort();

async function readUntracked(root: string, file: string): Promise<Buffer | null> {
  const stat = await lstat(join(root, file));
  return stat.isFile() && stat.size <= SIZE_LIMIT ? readFile(join(root, file)) : null;
}

export async function readCopyChanges(view: Readable): Promise<CopyChanges> {
  const base = await forkPoint(view);
  const [numstat, statuses, committedOrNot, untracked] = await Promise.all([
    git(view.path, ['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', base]),
    git(view.path, ['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', base]),
    git(view.path, ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', 'HEAD']),
    untrackedFiles(view.path),
  ]);
  const counts = parseNumstat(numstat);
  const status = parseNameStatus(statuses);
  const uncommitted = new Set([...splitZ(committedOrNot), ...untracked]);
  const paths = [...new Set([...status.keys(), ...untracked])].sort();
  const files: CopyFileChange[] = [];
  for (const path of paths.slice(0, COPY_FILES_LIMIT)) {
    const fresh = untracked.includes(path);
    // An untracked file is a new file whose lines are counted here: it has no entry in the numstat of Git.
    const content = fresh ? await readUntracked(view.path, path) : null;
    const counted = fresh ? { added: content === null ? null : countLines(content), removed: 0 } : counts.get(path);
    files.push({
      path,
      status: fresh ? 'added' : (status.get(path) ?? 'modified'),
      added: counted?.added ?? null,
      removed: counted?.added === null ? null : (counted?.removed ?? null),
      uncommitted: uncommitted.has(path),
    });
  }
  return {
    target: branchLabel(view.targetBranch, 'la cible'),
    files,
    count: paths.length,
    added: files.reduce((sum, file) => sum + (file.added ?? 0), 0),
    removed: files.reduce((sum, file) => sum + (file.removed ?? 0), 0),
  };
}

/** The hunks of a unified diff, without the `diff --git`, `index` and `---`/`+++` lines before the first `@@`. */
export function hunksOf(patch: string): string {
  const start = patch.startsWith('@@') ? 0 : patch.indexOf('\n@@');
  return start < 0 ? '' : patch.slice(start === 0 ? 0 : start + 1);
}

/** A file Git does not track yet, as the added lines of a new file. */
function newFilePatch(content: Buffer): string {
  const text = content.toString('utf8');
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n');
  if (text === '') return '';
  const body = lines.map((line) => `+${line}`).join('\n');
  return `@@ -0,0 +1,${lines.length} @@\n${body}\n${text.endsWith('\n') ? '' : '\\ No newline at end of file\n'}`;
}

export async function readCopyDiff(view: Readable, file: unknown): Promise<CopyDiff> {
  if (typeof file !== 'string' || file === '' || file.length > 4096 || file.includes('\0'))
    throw new WorktreeError('Fichier requis.', 400);
  const base = await forkPoint(view);
  // Git itself says whether the name is an untracked file: a name that goes through a symbolic link is not.
  const untracked = splitZ(
    await git(view.path, ['ls-files', '--others', '--exclude-standard', '-z', '--', file], { env: LITERAL }),
  );
  if (untracked.includes(file)) {
    const content = await readUntracked(view.path, file);
    if (content === null) return { path: file, binary: true, truncated: false, patch: '' };
    const binary = countLines(content) === null;
    return { path: file, binary, truncated: false, patch: binary ? '' : newFilePatch(content) };
  }
  let output: string;
  let truncated = false;
  try {
    output = await git(
      view.path,
      ['diff', '--no-ext-diff', '--no-color', '--no-renames', '--unified=3', base, '--', file],
      {
        env: LITERAL,
        maxBuffer: SIZE_LIMIT,
      },
    );
  } catch (cause) {
    if (!(cause instanceof GitOutputLimitError)) throw cause;
    // The runner stops after the chunk that crosses the limit: cut at the limit itself, then at a whole line.
    const whole = Buffer.from(cause.stdout).subarray(0, SIZE_LIMIT).toString('utf8');
    output = whole.slice(0, whole.lastIndexOf('\n') + 1);
    truncated = true;
  }
  if (output === '') throw new WorktreeError('Ce fichier n’a pas de différence avec la cible.', 404);
  // A binary file has no hunk; a change of mode alone has none either, and is not binary.
  const binary = /^Binary files .* differ$/m.test(output);
  return { path: file, binary, truncated, patch: binary ? '' : hunksOf(output) };
}
