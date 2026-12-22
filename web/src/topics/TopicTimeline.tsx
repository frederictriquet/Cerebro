import { useAsyncAction } from '../async-action.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { formatDateTime } from '../format.ts';
import type { Synthesis } from '../../../shared/topic-synthesis.ts';
import type { ItemSource, TopicItem } from '../../../shared/topics.ts';
import { attachLine, itemMarks, isNewItem, safeUrl, TIMELINE_FILTERS } from './topic-detail-model.ts';
import { clip, itemHeading } from './topic-list-model.ts';

// [SPEC-TP-7] « Chronologie »: the contributions of a topic, newest first, one source at a time. A column of the detail:
// its bar with the filters stays at the top while the contributions scroll.

/** What a contribution shows of its text; the rest is behind its link. */
const TEXT_SHOWN = 600;

export function TopicTimeline({
  items,
  loaded,
  hasMore,
  filter,
  onFilter,
  onMore,
  synthesis,
  openedSeenAt,
}: {
  items: readonly TopicItem[];
  loaded: boolean;
  hasMore: boolean;
  filter: ItemSource | null;
  onFilter: (source: ItemSource | null) => void;
  onMore: () => Promise<void>;
  synthesis: Synthesis | null;
  /** When the owner opened the topic before this visit: the contributions after it are new. */
  openedSeenAt: number | null;
}) {
  const more = useAsyncAction(onMore, { fallback: 'Lecture impossible' });
  return (
    <section className="topic-timeline" aria-label="Chronologie">
      <div className="topic-timeline-bar">
        <h3>Chronologie</h3>
        <ChoiceGroup
          compact
          label="Sources de la chronologie"
          value={filter ?? 'all'}
          options={TIMELINE_FILTERS.map((entry) => ({ value: entry.value, label: entry.label }))}
          onChange={(value) => onFilter(value === 'all' ? null : value)}
        />
      </div>
      <div className="topic-timeline-body">
        {!loaded ? (
          <p className="empty-hint" role="status">
            Lecture de la chronologie…
          </p>
        ) : items.length === 0 ? (
          <p className="empty-hint">Aucune contribution{filter === null ? '' : ' de cette source'}.</p>
        ) : (
          <ul className="topic-items" aria-label="Contributions">
            {items.map((item) => {
              const marks = itemMarks(synthesis, item.id);
              const url = safeUrl(item);
              return (
                <li key={item.id} className={isNewItem(item, openedSeenAt) ? 'topic-item new' : 'topic-item'}>
                  <div className="topic-item-head">
                    <span className="topic-item-source">{itemHeading(item)}</span>
                    {attachLine(item) === null ? null : <span className="meta">· {attachLine(item)}</span>}
                    <span className="meta">{formatDateTime(item.occurredAt)}</span>
                    {isNewItem(item, openedSeenAt) ? <span className="topic-new-badge">nouveau</span> : null}
                    {marks.map((mark) => (
                      <span key={mark} className="pill">
                        {mark}
                      </span>
                    ))}
                  </div>
                  <p className="topic-item-text">{clip(item.text, TEXT_SHOWN)}</p>
                  {url === null ? null : (
                    <a className="meta" href={url} target="_blank" rel="noreferrer">
                      Ouvrir à la source
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {more.error === null ? null : (
          <p className="form-error" role="alert">
            {more.error}
          </p>
        )}
        {hasMore ? (
          <button type="button" className="btn" disabled={more.busy} onClick={() => void more.run()}>
            Plus anciennes
          </button>
        ) : null}
      </div>
    </section>
  );
}
