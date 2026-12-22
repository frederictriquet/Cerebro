import { useCallback, useState } from 'react';
import { readGit, type ProjectGit } from '../git/useProjectGits.ts';
import { usePolling } from '../polling.tsx';

const REFRESH_MS = 15_000;

/**
 * [SPEC-UI-5] The Git state of the project's own folder, read again every 15 seconds: the branch of the header and the
 * « n modifié » of the table « Contexte » for a session that works there. `enabled` is false for a copy of its own,
 * whose branch and changes the provenance tells. A read that fails comes back as its error, for the caller to show.
 */
export function useFolderGit(projectId: string, enabled: boolean): ProjectGit | null {
  const [read, setRead] = useState<{ projectId: string; state: ProjectGit } | null>(null);
  const fetcher = useCallback(() => readGit(projectId), [projectId]);
  usePolling(fetcher, REFRESH_MS, { enabled, onData: (state) => setRead({ projectId, state }) });
  return enabled && read?.projectId === projectId ? read.state : null;
}
