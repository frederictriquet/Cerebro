import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import { TOPIC_ITEMS_PAGE_MAX } from '../../../shared/topic-api.ts';
import type { SynthesisVersion } from '../../../shared/topic-synthesis.ts';
import type { ItemSource, TopicItem } from '../../../shared/topics.ts';
import { TIMELINE_PAGE } from './topic-detail-model.ts';
import { loadTopicItems, loadTopicVersions } from './topic-api.ts';

export interface TopicDetailState {
  versions: SynthesisVersion[] | null;
  items: TopicItem[];
  /** The cursor of the page after the last one read, null at the end of the chronology. */
  next: string | null;
  /** The filter the items were read for: another filter shows nothing until it is read. */
  source: ItemSource | null;
  loaded: boolean;
  error: string | null;
}

const NONE: TopicDetailState = { versions: null, items: [], next: null, source: null, loaded: false, error: null };

export interface TopicDetail extends TopicDetailState {
  /** Reads the page after the last one; rejects with what the server said. */
  loadMore: () => Promise<void>;
}

/**
 * [SPEC-TP-7] The versions of the synthesis and the chronology of a topic, for one filter. Read again whenever the
 * server says topics changed, with as many items as were showing (up to a page of 200): the older pages the owner
 * asked for stay.
 */
export function useTopicDetail(topicId: string, source: ItemSource | null): TopicDetail {
  const { connected, topicsVersion } = useStore();
  const [state, setState] = useState<TopicDetailState>(NONE);
  const shown = useRef(0);
  shown.current = state.source === source ? state.items.length : 0;
  useEffect(() => {
    if (!connected) return;
    let live = true;
    const limit = Math.min(TOPIC_ITEMS_PAGE_MAX, Math.max(TIMELINE_PAGE, shown.current));
    Promise.all([loadTopicVersions(topicId), loadTopicItems(topicId, { source, before: null, limit })]).then(
      ([versions, page]) => {
        if (live) setState({ versions, items: page.items, next: page.next, source, loaded: true, error: null });
      },
      (cause: unknown) => {
        if (live) setState((current) => ({ ...current, error: errorMessage(cause, 'Lecture du topic impossible') }));
      },
    );
    return () => {
      live = false;
    };
  }, [connected, topicsVersion, topicId, source]);
  const current = state.source === source;
  const next = current ? state.next : null;
  return {
    ...state,
    items: current ? state.items : [],
    next,
    loaded: state.loaded && current,
    loadMore: async () => {
      if (next === null) return;
      const page = await loadTopicItems(topicId, { source, before: next, limit: TIMELINE_PAGE });
      setState((previous) => {
        if (previous.source !== source) return previous;
        const known = new Set(previous.items.map((item) => item.id));
        const older = page.items.filter((item) => !known.has(item.id));
        return { ...previous, items: [...previous.items, ...older], next: page.next };
      });
    },
  };
}
