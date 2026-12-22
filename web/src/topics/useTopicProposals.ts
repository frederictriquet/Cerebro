import { useEffect, useState } from 'react';
import { ApiError } from '../api.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import type { TopicProposalEntry } from '../../../shared/topic-api.ts';
import type { TopicChoice } from '../../../shared/topic-views.ts';
import { loadActiveTopics, loadProposals } from './topic-proposals-api.ts';

export interface TopicProposalsState {
  proposals: TopicProposalEntry[];
  /** The active topics a proposal may join; read only when a proposal waits. */
  topics: TopicChoice[];
  /** Why the proposals could not be read; null when they were. */
  error: string | null;
}

const NONE: TopicProposalsState = { proposals: [], topics: [], error: null };

/**
 * [SPEC-TP-3] The proposals of topics that wait for a decision, read again at each connection and at each change of the
 * topics. A machine older than the topics answers 404: it has nothing to decide, which is not an error.
 */
export function useTopicProposals(): TopicProposalsState {
  const { connected, topicsVersion } = useStore();
  const [state, setState] = useState<TopicProposalsState>(NONE);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    void (async () => {
      try {
        const proposals = await loadProposals();
        const topics = proposals.length === 0 ? [] : await loadActiveTopics();
        if (live) setState({ proposals, topics, error: null });
      } catch (cause) {
        if (!live) return;
        if (cause instanceof ApiError && cause.status === 404) setState(NONE);
        else
          setState((current) => ({ ...current, error: errorMessage(cause, 'Lecture des topics proposés impossible') }));
      }
    })();
    return () => {
      live = false;
    };
  }, [connected, topicsVersion]);
  return state;
}
