import { useState } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { PickAndConfirm } from '../PickerField.tsx';
import { href, topicHash } from '../route.ts';
import type { Session } from '../../../shared/types.ts';
import { subscribableTopics, subscribedTopics } from '../session-view/topics-tab.ts';
import { lastContribution } from './topic-list-model.ts';
import { subscribeSession, unsubscribeSession } from './topic-api.ts';
import type { TopicListState } from './useTopicList.ts';

/**
 * [SPEC-TP-7] The tab « Topics » of the inspector of a session: the topics it reads (the news of each one are added
 * before its first message of each turn, [SPEC-TP-5]), with a way to stop reading one and to follow another. What the
 * session reads exactly is shown in the tab « Liens » of the topic.
 */
export function SessionTopics({
  session,
  state,
  injectNews,
  projectName,
  now,
}: {
  session: Pick<Session, 'id' | 'projectId' | 'status'>;
  state: Pick<TopicListState, 'topics' | 'missing' | 'error' | 'loaded'>;
  /** The setting « injection des nouveautés » of the project of the session; null when it is not known. */
  injectNews: boolean | null;
  projectName: (projectId: string) => string;
  now: number;
}) {
  const [error, setError] = useState<string | null>(null);
  const unsubscribe = useAsyncAction((topicId: string) => unsubscribeSession(topicId, session.id), {
    fallback: 'Désabonnement impossible',
    onError: setError,
  });
  if (state.missing) return <p className="empty-hint">Les topics ne sont pas disponibles sur cette machine.</p>;
  const subscribed = subscribedTopics(state.topics, session.id);
  const offered = subscribableTopics(state.topics, session);
  const exited = session.status === 'exited';
  return (
    <div className="session-topics">
      {state.error === null ? null : (
        <p className="form-error" role="alert">
          {state.error}
        </p>
      )}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {injectNews === false ? (
        <p className="meta">
          L’injection des nouveautés est décochée pour le projet de cette session : elle ne reçoit rien des topics à ses
          tours (réglage « Topics du projet »).
        </p>
      ) : null}
      {!state.loaded && state.error === null ? (
        <p className="empty-hint" role="status">
          Lecture des topics…
        </p>
      ) : subscribed.length === 0 ? (
        <p className="empty-hint">
          {exited
            ? 'Cette session n’était abonnée à aucun topic.'
            : 'Cette session ne lit aucun topic : elle ne reçoit que ce que Slack, les pipelines et ses messages lui apportent.'}
        </p>
      ) : (
        <ul className="topic-link-list" aria-label="Topics lus par la session">
          {subscribed.map((topic) => (
            <li key={topic.id}>
              <span>
                <a href={href(topicHash(session.projectId, topic.id))}>{topic.title}</a>
                {topic.status === 'archived' ? <span className="pill"> Archivé</span> : null}
                <span className="meta">
                  {' '}
                  {topic.synthesisVersion > 0
                    ? `synthèse n° ${topic.synthesisVersion}`
                    : 'pas encore de synthèse'} · {lastContribution(topic, now)}
                </span>
              </span>
              <button
                type="button"
                className="btn"
                aria-label={`Désabonner : ${topic.title}`}
                disabled={unsubscribe.busy}
                onClick={() => void unsubscribe.run(topic.id)}
              >
                Désabonner
              </button>
            </li>
          ))}
        </ul>
      )}
      {exited ? null : (
        <PickAndConfirm
          opener="Suivre un topic…"
          label="Topic à suivre"
          items={offered.map((topic) => ({
            id: topic.id,
            label: topic.title,
            detail: topic.projectId === null ? undefined : projectName(topic.projectId),
          }))}
          confirmLabel="Abonner"
          failure="Abonnement impossible"
          emptyText="Aucun topic à suivre"
          onError={setError}
          onConfirm={(item) => subscribeSession(item.id, session.id)}
        />
      )}
    </div>
  );
}
