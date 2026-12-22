import { useEffect, useState } from 'react';
import { ApiError } from '../api.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import type { TopicList, TopicListEntry } from '../../../shared/topic-api.ts';
import type { TopicItem } from '../../../shared/topics.ts';
import { loadTopicList, loadUnclassifiedItems } from './topic-api.ts';

export interface TopicListState {
  topics: TopicListEntry[];
  /** Items « À classer », the oldest first. */
  items: TopicItem[];
  /** The machine answered 404: it is older than the topics ([SPEC-UI-7]). */
  missing: boolean;
  /** Why the topics could not be read; the lists keep what the last good read gave. */
  error: string | null;
  loaded: boolean;
}

const NONE: TopicListState = { topics: [], items: [], missing: false, error: null, loaded: false };

/**
 * [SPEC-TP-7] The topics and the items « À classer », read again at each connection and at each change of the topics.
 * `withItems: false` leaves the items unread, for what only needs the topics.
 */
export function useTopicList(withItems = true): TopicListState {
  const { connected, topicsVersion } = useStore();
  const [state, setState] = useState<TopicListState>(NONE);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    void (async () => {
      try {
        const [list, items]: [TopicList, TopicItem[]] = await Promise.all([
          loadTopicList(),
          withItems ? loadUnclassifiedItems() : Promise.resolve([]),
        ]);
        if (live) setState({ topics: list.topics, items, missing: false, error: null, loaded: true });
      } catch (cause) {
        if (!live) return;
        if (cause instanceof ApiError && cause.status === 404) setState({ ...NONE, missing: true, loaded: true });
        else setState((current) => ({ ...current, error: errorMessage(cause, 'Lecture des topics impossible') }));
      }
    })();
    return () => {
      live = false;
    };
  }, [connected, topicsVersion, withItems]);
  return state;
}
