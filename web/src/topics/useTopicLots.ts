import { useEffect, useState } from 'react';
import { ApiError } from '../api.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import type { TopicLotsView } from '../../../shared/topic-views.ts';
import { loadTopicLots } from './topic-settings-api.ts';

export interface TopicLotsState {
  view: TopicLotsView | null;
  missing: boolean;
  error: string | null;
}

/** [SPEC-TP-7] The latest batches, what the timer does and what could not be collected or classified. */
export function useTopicLots(): TopicLotsState {
  const { connected, topicsVersion } = useStore();
  const [state, setState] = useState<TopicLotsState>({ view: null, missing: false, error: null });
  useEffect(() => {
    if (!connected) return;
    let live = true;
    loadTopicLots().then(
      (view) => {
        if (live) setState({ view, missing: false, error: null });
      },
      (cause: unknown) => {
        if (!live) return;
        if (cause instanceof ApiError && cause.status === 404) setState({ view: null, missing: true, error: null });
        else setState((current) => ({ ...current, error: errorMessage(cause, 'Lecture des lots impossible') }));
      },
    );
    return () => {
      live = false;
    };
  }, [connected, topicsVersion]);
  return state;
}
