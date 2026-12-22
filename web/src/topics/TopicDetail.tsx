import { useEffect, useState } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import type { ItemSource } from '../../../shared/topics.ts';
import { markTopicSeen, setTopicFollowed } from './topic-api.ts';
import { subscribersLine, synthesisOf } from './topic-detail-model.ts';
import { TopicSynthesis } from './TopicSynthesis.tsx';
import { TopicTimeline } from './TopicTimeline.tsx';
import { useTopicDetail } from './useTopicDetail.ts';
import { useTopicSettings } from './useTopicSettings.ts';

// [SPEC-TP-7] The detail of a topic: its header, its synthesis and its chronology. Mounted with the id of the topic as
// key: opening a topic marks it seen once, and what was new at that moment stays marked in the chronology.
export function TopicDetail({
  topic,
  projectName,
  now,
}: {
  topic: TopicListEntry;
  projectName: (projectId: string) => string;
  now: number;
}) {
  const { connected } = useStore();
  const settings = useTopicSettings();
  const [filter, setFilter] = useState<ItemSource | null>(null);
  const [openedSeenAt] = useState(topic.seenAt);
  const [seenError, setSeenError] = useState<string | null>(null);
  const detail = useTopicDetail(topic.id, filter);
  const follow = useAsyncAction(() => setTopicFollowed(topic.id, !topic.followed), {
    fallback: topic.followed ? 'Impossible de ne plus suivre le topic' : 'Impossible de suivre le topic',
  });
  // The server broadcasts after the mark, and the list is read again: the effect depends on the topic, not on what is read.
  useEffect(() => {
    if (!connected) return;
    let live = true;
    markTopicSeen(topic.id).then(
      () => {
        if (live) setSeenError(null);
      },
      (cause: unknown) => {
        if (live) setSeenError(errorMessage(cause, 'Impossible de marquer le topic consulté'));
      },
    );
    return () => {
      live = false;
    };
  }, [connected, topic.id]);
  const synthesis = synthesisOf(topic);
  const errors = [detail.error, seenError, follow.error].filter((message): message is string => message !== null);
  return (
    <section className="topic-detail" aria-label="Détail du topic">
      <header className="topic-detail-head">
        <h2>{topic.title}</h2>
        {topic.status === 'archived' ? <span className="pill">Archivé</span> : null}
        <span className="meta">{topic.projectId === null ? 'Sans projet' : projectName(topic.projectId)}</span>
        <span className="meta">{subscribersLine(topic.subscribers.length)}</span>
        <button type="button" className="btn" disabled={follow.busy} onClick={() => void follow.run()}>
          {topic.followed ? 'Ne plus suivre' : 'Suivre'}
        </button>
      </header>
      {errors.map((message) => (
        <p key={message} className="form-error" role="alert">
          {message}
        </p>
      ))}
      <div className="topic-detail-cols">
        <TopicSynthesis
          topic={topic}
          synthesis={synthesis}
          versions={detail.versions}
          held={settings.view?.held === true}
          now={now}
        />
        <TopicTimeline
          items={detail.items}
          loaded={detail.loaded}
          hasMore={detail.next !== null}
          filter={filter}
          onFilter={setFilter}
          onMore={detail.loadMore}
          synthesis={synthesis}
          openedSeenAt={openedSeenAt}
        />
      </div>
    </section>
  );
}
