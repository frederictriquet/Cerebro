import { useEffect, useState } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { errorMessage } from '../format.ts';
import { href } from '../route.ts';
import { useStore } from '../store.tsx';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import type { ItemSource } from '../../../shared/topics.ts';
import { markTopicSeen, setTopicFollowed } from './topic-api.ts';
import { subscriberNames, subscribersLine, synthesisOf } from './topic-detail-model.ts';
import { TopicGesturesRow } from './TopicGestures.tsx';
import { TopicSynthesis } from './TopicSynthesis.tsx';
import { TopicTimeline } from './TopicTimeline.tsx';
import { useTopicDetail } from './useTopicDetail.ts';
import { useTopicGestures } from './useTopicGestures.ts';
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
  const { connected, sessions } = useStore();
  const settings = useTopicSettings();
  const [filter, setFilter] = useState<ItemSource | null>(null);
  const [openedSeenAt] = useState(topic.seenAt);
  const [seenError, setSeenError] = useState<string | null>(null);
  const detail = useTopicDetail(topic.id, filter);
  const gestures = useTopicGestures(topic.id);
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
  const errors = [detail.error, seenError, follow.error, gestures.error].filter(
    (message): message is string => message !== null,
  );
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
      {topic.subscribers.length === 0 ? null : (
        <ul className="topic-subscribers" aria-label="Sessions abonnées">
          {subscriberNames(topic.subscribers, sessions).map((session) => (
            <li key={session.id}>
              {session.known ? (
                <a href={href(`#/s/${encodeURIComponent(session.id)}`)}>{session.title}</a>
              ) : (
                session.title
              )}
            </li>
          ))}
        </ul>
      )}
      <TopicGesturesRow topic={topic} hasSynthesis={synthesis !== null} gestures={gestures} />
      {gestures.notice === null ? null : (
        <p className="topic-notice" role="status">
          {gestures.notice.text}
          {gestures.notice.href === null ? null : (
            <>
              {' '}
              <a href={href(gestures.notice.href)}>Ouvrir la tâche</a>
            </>
          )}
        </p>
      )}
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
          busy={gestures.busy}
          onAsk={gestures.ask}
          onTask={gestures.createTask}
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
