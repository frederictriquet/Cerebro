import { formatDateTime } from '../format.ts';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import type { SynthesisVersion } from '../../../shared/topic-synthesis.ts';
import { historyEvents } from './topic-inspector-model.ts';

// [SPEC-TP-7] « Historique »: the creation of the topic, each version of its synthesis, the merges and the archiving.

export function TopicHistory({
  topic,
  versions,
  others,
}: {
  topic: TopicListEntry;
  /** The latest first; null while they are being read. */
  versions: readonly SynthesisVersion[] | null;
  /** The topics of the machine, to name the ones a merge involves. */
  others: readonly TopicListEntry[];
}) {
  const events = historyEvents(topic, versions, others);
  return (
    <div className="topic-history">
      <div className="topic-detail-sec">
        <h3>Historique</h3>
        <span className="meta">{events.length}</span>
      </div>
      {versions === null ? (
        <p className="empty-hint" role="status">
          Lecture des versions…
        </p>
      ) : null}
      <ul className="topic-link-list" aria-label="Historique du topic">
        {events.map((event) => (
          <li key={event.key}>
            <span className="meta">{formatDateTime(event.at)}</span> <span>{event.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
