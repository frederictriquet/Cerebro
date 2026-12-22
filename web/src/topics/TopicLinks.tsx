import { href, taskHash } from '../route.ts';
import { useStore } from '../store.tsx';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import type { Synthesis, SynthesisVersion } from '../../../shared/topic-synthesis.ts';
import { linkedTasks, sessionPreview, slackSourceLine } from './topic-inspector-model.ts';
import { subscriberNames } from './topic-detail-model.ts';
import type { TopicGestures } from './useTopicGestures.ts';

// [SPEC-TP-7] « Liens »: what a session reads of the topic, the sessions that read it, and the tasks, Slack threads and
// meetings it follows.

export function TopicLinks({
  topic,
  synthesis,
  versions,
  injectNews,
  gestures,
}: {
  topic: TopicListEntry;
  synthesis: Synthesis | null;
  versions: readonly SynthesisVersion[] | null;
  /** The setting of the project of the topic; null: the topic has no project. */
  injectNews: boolean | null;
  gestures: TopicGestures;
}) {
  const { sessions, tasks } = useStore();
  const preview = sessionPreview(topic, synthesis, versions, injectNews);
  const subscribed = subscriberNames(topic.subscribers, sessions);
  const linked = linkedTasks(topic.sources, tasks);
  const threads = topic.sources.filter((source) => source.kind === 'slack');
  const meetings = topic.sources.filter((source) => source.kind === 'meeting');
  return (
    <div className="topic-links">
      <div className="topic-detail-sec">
        <h3>Ce que reçoit une session</h3>
      </div>
      {preview.note === null ? (
        <>
          <p className="meta">Au premier tour qui suit l’abonnement :</p>
          <pre className="topic-news" aria-label="Premier tour">
            {preview.first}
          </pre>
          <p className="meta">
            {preview.next === null
              ? 'Aux tours suivants, rien tant qu’une version n’ajoute pas de décision ni de fait.'
              : 'Aux tours suivants, ce que la dernière version a ajouté :'}
          </p>
          {preview.next === null ? null : (
            <pre className="topic-news" aria-label="Tours suivants">
              {preview.next}
            </pre>
          )}
        </>
      ) : (
        <p className="empty-hint">{preview.note}</p>
      )}
      <div className="topic-detail-sec">
        <h3>Sessions abonnées</h3>
        <span className="meta">{subscribed.length}</span>
      </div>
      {subscribed.length === 0 ? (
        <p className="empty-hint">Aucune session abonnée : « Injecter dans une session… » en abonne une.</p>
      ) : (
        <ul className="topic-link-list" aria-label="Sessions abonnées">
          {subscribed.map((session) => (
            <li key={session.id}>
              {session.known ? (
                <a href={href(`#/s/${encodeURIComponent(session.id)}`)}>{session.title}</a>
              ) : (
                session.title
              )}
              <button
                type="button"
                className="btn"
                aria-label={`Désabonner : ${session.title}`}
                disabled={gestures.busy}
                onClick={() => void gestures.unsubscribe(session.id)}
              >
                Désabonner
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="topic-detail-sec">
        <h3>Tâches liées</h3>
        <span className="meta">{linked.length}</span>
      </div>
      {linked.length === 0 ? (
        <p className="empty-hint">Aucune tâche liée.</p>
      ) : (
        <ul className="topic-link-list" aria-label="Tâches liées">
          {linked.map((task) => (
            <li key={task.id}>
              {task.projectId === null ? (
                task.label
              ) : (
                <a href={href(taskHash(task.projectId, task.id))}>{task.label}</a>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="topic-detail-sec">
        <h3>Fils Slack</h3>
        <span className="meta">{threads.length}</span>
      </div>
      {threads.length === 0 ? (
        <p className="empty-hint">Aucun fil ni canal suivi.</p>
      ) : (
        <ul className="topic-link-list" aria-label="Fils Slack">
          {threads.map((source) => (
            <li key={source.ref} className="mono">
              {slackSourceLine(source.ref)}
            </li>
          ))}
        </ul>
      )}
      <div className="topic-detail-sec">
        <h3>Réunions</h3>
        <span className="meta">{meetings.length}</span>
      </div>
      {meetings.length === 0 ? (
        <p className="empty-hint">Aucune réunion suivie.</p>
      ) : (
        <ul className="topic-link-list" aria-label="Réunions">
          {meetings.map((source) => (
            <li key={source.ref} className="mono">
              {source.ref}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
