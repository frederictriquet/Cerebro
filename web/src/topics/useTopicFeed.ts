import { useEffect, useState } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { ApiError } from '../api.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import type { TopicNeighbourEntry } from '../../../shared/topic-views.ts';
import { loadTopicNeighbours, mergeTopic, patchTopic, type TopicFeedFields } from './topic-api.ts';

// [SPEC-TP-7] The tab « Alimentation » of a topic: what it changes, and the topics close to it.

export interface TopicNeighbours {
  /** Null while they are being read. */
  list: TopicNeighbourEntry[] | null;
  error: string | null;
}

export function useTopicFeed(topic: Pick<TopicListEntry, 'id' | 'status'>) {
  const { connected, topicsVersion } = useStore();
  const [neighbours, setNeighbours] = useState<TopicNeighbours>({ list: null, error: null });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Read again at each change of the topics: a merge or a new topic changes who is close.
  useEffect(() => {
    if (!connected) return;
    let live = true;
    loadTopicNeighbours(topic.id).then(
      (list) => {
        if (live) setNeighbours({ list, error: null });
      },
      (cause: unknown) => {
        if (!live) return;
        const message =
          cause instanceof ApiError && cause.status === 404
            ? 'Ce topic n’existe plus.'
            : errorMessage(cause, 'Lecture des topics voisins impossible');
        setNeighbours({ list: null, error: message });
      },
    );
    return () => {
      live = false;
    };
  }, [connected, topic.id, topic.status, topicsVersion]);
  const save = useAsyncAction(
    async (fields: TopicFeedFields) => {
      setNotice(null);
      await patchTopic(topic.id, fields);
    },
    { fallback: 'Enregistrement impossible', onError: setError },
  );
  const merge = useAsyncAction(
    async (fromId: string, intoId: string, text: string) => {
      setNotice(null);
      await mergeTopic(fromId, intoId);
      setNotice(text);
    },
    { fallback: 'Fusion impossible', onError: setError },
  );
  return {
    neighbours,
    error,
    notice,
    busy: save.busy || merge.busy,
    save: save.run,
    merge: merge.run,
  };
}

export type TopicFeed = ReturnType<typeof useTopicFeed>;
