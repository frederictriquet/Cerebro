import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { git } from './git.ts';

export interface GitDirectories {
  /** The git directory of the worktree: `.git`, or `<common>/worktrees/<name>` for a linked one. */
  gitDir: string;
  /** The git directory the worktrees of a repository share. */
  commonDir: string;
}
/**
 * The directories Git would answer to `rev-parse --absolute-git-dir` and `--git-common-dir`, read from the files Git
 * reads for them (`.git`, `commondir`) instead of a process: with 200 copies the processes were the main cost of a
 * reading. Null when the files do not say (no `.git` above the path, an unreadable file): the caller then asks Git
 * itself, whose answer or error stands.
 */
async function readDirectories(path: string): Promise<GitDirectories | null> {
  try {
    for (let dir = resolve(path); ; dir = dirname(dir)) {
      const dotGit = join(dir, '.git');
      const info = await stat(dotGit).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === 'ENOENT' || cause.code === 'ENOTDIR') return null;
        throw cause;
      });
      if (info === null) {
        if (dirname(dir) === dir) return null;
        continue;
      }
      let gitDir = dotGit;
      if (!info.isDirectory()) {
        const pointer = /^gitdir: (.+)$/m.exec(await readFile(dotGit, 'utf8'));
        if (pointer === null) return null;
        gitDir = resolve(dir, pointer[1]!.trim());
      }
      const shared = await readFile(join(gitDir, 'commondir'), 'utf8').catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === 'ENOENT') return null;
        throw cause;
      });
      const commonDir = shared === null ? gitDir : resolve(gitDir, shared.trim());
      return { gitDir: await realpath(gitDir), commonDir: await realpath(commonDir) };
    }
  } catch {
    return null;
  }
}
export async function directoriesOf(path: string): Promise<GitDirectories> {
  const read = await readDirectories(path);
  if (read !== null) return read;
  const [gitDir, commonDir] = (await git(path, ['rev-parse', '--absolute-git-dir', '--git-common-dir']))
    .trim()
    .split('\n');
  return { gitDir: await realpath(gitDir!), commonDir: await realpath(resolve(path, commonDir!)) };
}
