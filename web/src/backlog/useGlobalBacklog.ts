import { useState } from 'react';
import type { GlobalBacklog } from '../../../shared/backlog.ts';
import { getGlobalBacklog } from '../api.ts';
import { errorMessage } from '../format.ts';
import { usePolling } from '../polling.tsx';

/** The palette stays open for seconds: it reads when it opens, then once a minute. */
export const GLOBAL_BACKLOG_REFRESH_MS = 60_000;

/**
 * [SPEC-UI-11] The global backlog read by `GET /api/global-backlog`, for the palette that searches its tasks: `backlog`
 * is the last reading that succeeded (null before the first), `failure` the error of the reading that followed it, if
 * any. `refresh` reads again, after the palette has written to the global backlog.
 */
export function useGlobalBacklogReading(): {
  backlog: GlobalBacklog | null;
  failure: string | null;
  refresh: () => Promise<void>;
} {
  const [backlog, setBacklog] = useState<GlobalBacklog | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const refresh = usePolling(getGlobalBacklog, GLOBAL_BACKLOG_REFRESH_MS, {
    onData: (value) => {
      setBacklog(value);
      setFailure(null);
    },
    onError: (cause) => setFailure(errorMessage(cause, 'erreur inconnue')),
  });
  return { backlog, failure, refresh };
}
