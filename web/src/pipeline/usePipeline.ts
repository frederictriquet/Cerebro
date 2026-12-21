import { useEffect, useState } from 'react';
import type { PipelineView } from '../../../shared/pipeline.ts';
import { ApiError } from '../api.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import { loadPipeline } from './pipeline-api.ts';

export interface PipelineState {
  view: PipelineView | null;
  /** Why the view could not be read; the screen says it and offers to try again. */
  error: string | null;
  /** The machine answers 404: it runs a version without the Pipeline ([SPEC-PL-15]). */
  missing: boolean;
  retry: () => void;
}

/**
 * [SPEC-PL-12] The view of the Pipeline, read again at each `{type:'pipeline'}` event, when the connection comes back
 * and when the owner asks again after a failure.
 */
export function usePipeline(projectId: string | null): PipelineState {
  const { pipelineVersion, connected } = useStore();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Omit<PipelineState, 'retry'>>({ view: null, error: null, missing: false });
  useEffect(() => {
    if (!connected) return;
    let live = true;
    loadPipeline(projectId).then(
      (view) => {
        if (live) setState({ view, error: null, missing: false });
      },
      (cause: unknown) => {
        if (!live) return;
        if (cause instanceof ApiError && cause.status === 404) setState({ view: null, error: null, missing: true });
        else
          setState((previous) => ({
            ...previous,
            error: errorMessage(cause, 'Lecture du Pipeline impossible'),
            missing: false,
          }));
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, pipelineVersion, connected, attempt]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}
