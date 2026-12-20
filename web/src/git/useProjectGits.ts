import { useCallback, useEffect, useRef, useState } from 'react';
import { parseGitInfo, type GitInfo, type Project } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { errorMessage } from '../format.ts';
import { usePolling } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { behindOf } from './repositories.ts';

/** What one repository answered: its state, or the reason it could not be read (shown in its row). */
export interface ProjectGit {
  git: GitInfo | null;
  error: string | null;
}

const REFRESH_MS = 15_000;
const CONCURRENCY = 4;

export async function readGit(projectId: string): Promise<ProjectGit> {
  try {
    const git = parseGitInfo(await api(`/api/projects/${projectId}/git`));
    return git === null ? { git: null, error: 'Réponse Git invalide' } : { git, error: null };
  } catch (cause) {
    // One unreadable repository must not blank the others: its row says why.
    return { git: null, error: errorMessage(cause, 'Lecture Git impossible') };
  }
}

/**
 * The Git state of a project with the lists of its commits to push and to pull, which the server builds only when
 * asked. Throws when the read fails: the caller says so next to the list.
 */
export async function readGitPreviews(projectId: string, want: { push: boolean; pull: boolean }): Promise<GitInfo> {
  const params = new URLSearchParams();
  if (want.push) params.set('commits', 'true');
  if (want.pull) params.set('incoming', 'true');
  const query = params.size > 0 ? `?${params.toString()}` : '';
  const git = parseGitInfo(await api(`/api/projects/${projectId}/git${query}`));
  if (git === null) throw new Error('Réponse Git invalide');
  return git;
}

/** Reads every id with `read`, at most `concurrency` at a time; a reader never throws, so one id cannot stop the rest. */
export async function readAll(
  ids: readonly string[],
  read: (id: string) => Promise<ProjectGit>,
  concurrency = CONCURRENCY,
): Promise<Record<string, ProjectGit>> {
  const states: Record<string, ProjectGit> = {};
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < ids.length) {
      const id = ids[next++];
      states[id] = await read(id);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
  return states;
}

/**
 * [SPEC-UI-8] The Git state of the projects of the scope, read a few at a time and again every 15 seconds, and when
 * the server says a Git operation settled. `refresh` reads them all now.
 */
export function useProjectGits(projects: readonly Project[]): {
  states: Readonly<Record<string, ProjectGit>>;
  refresh: () => Promise<void>;
} {
  const { gitSyncVersion = 0, reportProjectBehind } = useStore();
  const key = projects.map((project) => project.id).join('\0');
  const [states, setStates] = useState<Record<string, ProjectGit>>({});
  const load = useCallback((): Promise<Record<string, ProjectGit>> => {
    return readAll(key === '' ? [] : key.split('\0'), readGit);
  }, [key]);
  const refresh = usePolling(load, REFRESH_MS, {
    onData: (next) => {
      setStates(next);
      // The table and the « ↓N » of the scope tabs read the same repositories: report what this read found so that
      // both show the same count.
      for (const [id, state] of Object.entries(next)) {
        if (state.git !== null) reportProjectBehind?.(id, behindOf(state.git));
      }
    },
  });
  const seen = useRef(gitSyncVersion);
  useEffect(() => {
    if (seen.current === gitSyncVersion) return;
    seen.current = gitSyncVersion;
    void refresh();
  }, [gitSyncVersion, refresh]);
  return { states, refresh };
}
