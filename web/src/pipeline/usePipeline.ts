import { useContext, useEffect, useState } from 'react';
import type { PipelineView } from '../../../shared/pipeline.ts';
import { ApiError } from '../api.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import { loadPipeline } from './pipeline-api.ts';
import { SharedPipeline } from './shared-pipeline.ts';

export interface PipelineState {
  view: PipelineView | null;
  /** Why the view could not be read; the screen says it and offers to try again. */
  error: string | null;
  /** The machine answers 404: it runs a version without the Pipeline ([SPEC-PL-15]). */
  missing: boolean;
  retry: () => void;
}

type Reading = Omit<PipelineState, 'retry'>;
const UNREAD: Reading = { view: null, error: null, missing: false };

/** The view of `projectId`: the one the frame already reads when it is the scope on screen, else a reading of its own. */
export function usePipeline(projectId: string | null): PipelineState {
  const shared = useContext(SharedPipeline);
  const covered = shared !== null && shared.projectId === projectId;
  const own = usePipelineReading(projectId, !covered);
  return covered ? shared.state : own;
}

/**
 * [SPEC-PL-12] The view of the Pipeline, read again at each `{type:'pipeline'}` event, when the connection comes back
 * and when the owner asks again after a failure. Nothing is read while `active` is false.
 */
export function usePipelineReading(projectId: string | null, active: boolean): PipelineState {
  const { pipelineVersion, connected } = useStore();
  const [attempt, setAttempt] = useState(0);
  // The scope each reading was made for: the numbers of a project are never shown under the name of another.
  const [{ scope, reading }, setState] = useState({ scope: projectId, reading: UNREAD });
  useEffect(() => {
    if (!connected || !active) return;
    let live = true;
    loadPipeline(projectId).then(
      (view) => {
        if (live) setState({ scope: projectId, reading: { view, error: null, missing: false } });
      },
      (cause: unknown) => {
        if (!live) return;
        if (cause instanceof ApiError && cause.status === 404)
          setState({ scope: projectId, reading: { view: null, error: null, missing: true } });
        else
          setState((previous) => ({
            scope: projectId,
            reading: {
              view: previous.scope === projectId ? previous.reading.view : null,
              error: errorMessage(cause, 'Lecture du Pipeline impossible'),
              missing: false,
            },
          }));
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, active, pipelineVersion, connected, attempt]);
  return { ...(scope === projectId ? reading : UNREAD), retry: () => setAttempt((n) => n + 1) };
}
