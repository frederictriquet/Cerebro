import { useEffect, useState } from 'react';
import { ApiError } from '../api.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { loadTopicList } from './topic-api.ts';
import { enrichedTopics } from './topic-overview-model.ts';

export interface TopicNews {
  /** Followed topics of the scope with news since they were last read. */
  count: number;
  /** Why the topics could not be read; the count keeps what the last good read gave. */
  error: string | null;
}

/**
 * [SPEC-TP-7] The badge of the rail: the topics are read again at each connection and at each change of the topics.
 * A machine older than the topics answers 404: it has no badge.
 */
export function useTopicNews(projectId: string | null): TopicNews {
  const { connected, topicsVersion } = useStore();
  const [entries, setEntries] = useState<TopicListEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    loadTopicList().then(
      (list) => {
        if (!live) return;
        setEntries(list.topics);
        setError(null);
      },
      (cause: unknown) => {
        if (!live) return;
        if (cause instanceof ApiError && cause.status === 404) {
          setEntries([]);
          setError(null);
        } else setError(errorMessage(cause, 'Lecture des topics impossible'));
      },
    );
    return () => {
      live = false;
    };
  }, [connected, topicsVersion]);
  return { count: enrichedTopics(entries, projectId).length, error };
}
