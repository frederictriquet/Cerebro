import { useState, type FormEvent } from 'react';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { href, topicHash } from '../route.ts';
import { ToggleGroup } from '../ToggleGroup.tsx';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { CLASSIFIED_SOURCES, SOURCE_LABELS, type ClassifiedSource, type TopicSource } from '../../../shared/topics.ts';
import {
  feedDraft,
  mergeChoices,
  neighbourLine,
  readFeedDraft,
  retentionLines,
  toggleAccepted,
  TRACKED_KINDS,
  trackedKindLabel,
  trackedSources,
  withoutSource,
  withSource,
} from './topic-feed-model.ts';
import { useTopicFeed } from './useTopicFeed.ts';

// [SPEC-TP-7] « Alimentation »: what feeds the topic (sources accepted from a batch, branches and files followed), how a
// batch tells it from the others (description, keywords, threshold), what is kept, and the topics close to it.

export function TopicFeed({
  topic,
  keepDays,
  archiveDays,
  now,
}: {
  topic: TopicListEntry;
  /** Days the items « À classer » of the project of the topic are kept; null without a project. */
  keepDays: number | null;
  /** Days without a contribution before a topic is archived (setting of the machine); null while unread. */
  archiveDays: number | null;
  now: number;
}) {
  const feed = useTopicFeed(topic);
  const [draft, setDraft] = useState(feedDraft(topic));
  const [kind, setKind] = useState<'branch' | 'file'>('branch');
  const [ref, setRef] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const read = readFeedDraft(topic, draft);
  const dirty = 'error' in read || Object.keys(read.fields).length > 0;
  const tracked = trackedSources(topic.sources);
  const archived = topic.status === 'archived';

  const saveDraft = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (feed.busy || 'error' in read || Object.keys(read.fields).length === 0) return;
    await feed.save(read.fields);
  };
  const follow = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const value = ref.trim();
    if (feed.busy || value === '') return;
    const next = withSource(topic.sources, { kind, ref: value });
    if (next === null || (await feed.save({ sources: next }))) setRef('');
  };
  const stop = (source: TopicSource): void => void feed.save({ sources: withoutSource(topic.sources, source) });

  return (
    <div className="topic-feed">
      {feed.notice === null ? null : (
        <p className="topic-notice" role="status">
          {feed.notice}
        </p>
      )}
      {feed.error === null ? null : (
        <p className="form-error" role="alert">
          {feed.error}
        </p>
      )}

      <div className="topic-detail-sec">
        <h3>Sources acceptées</h3>
      </div>
      <p className="meta">Un lot ne rattache à ce topic que des éléments de ces sources.</p>
      <ToggleGroup<ClassifiedSource>
        compact
        label="Sources acceptées"
        options={CLASSIFIED_SOURCES.map((source) => ({
          value: source,
          label: SOURCE_LABELS[source],
          disabled: feed.busy,
        }))}
        pressed={new Set(topic.accepts)}
        onToggle={(source) => void feed.save({ accepts: toggleAccepted(topic.accepts, source) })}
      />

      <div className="topic-detail-sec">
        <h3>Description, mots-clés et seuil</h3>
      </div>
      <form className="topic-feed-form" onSubmit={(event) => void saveDraft(event)}>
        <label>
          <span>Description</span>
          <textarea
            rows={4}
            value={draft.description}
            placeholder="Ce que le topic inclut et exclut : un lot la relit à chaque classement."
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          />
        </label>
        <label>
          <span>Mots-clés, séparés par des virgules</span>
          <input
            type="text"
            value={draft.keywords}
            onChange={(event) => setDraft({ ...draft, keywords: event.target.value })}
          />
        </label>
        <label>
          <span>Seuil de rattachement (de 0 à 1)</span>
          <input
            type="text"
            inputMode="decimal"
            value={draft.threshold}
            onChange={(event) => setDraft({ ...draft, threshold: event.target.value })}
          />
        </label>
        <p className="meta">Sous ce seuil, l’élément reste « À classer » avec le topic le plus proche.</p>
        {'error' in read ? (
          <p className="form-error" role="alert">
            {read.error}
          </p>
        ) : null}
        <div className="topic-feed-actions">
          <button type="submit" className="btn primary" disabled={feed.busy || 'error' in read || !dirty}>
            Enregistrer
          </button>
          <button type="button" className="btn" disabled={!dirty} onClick={() => setDraft(feedDraft(topic))}>
            Annuler les changements
          </button>
        </div>
      </form>

      <div className="topic-detail-sec">
        <h3>Branches et fichiers suivis</h3>
        <span className="meta">{tracked.length}</span>
      </div>
      {tracked.length === 0 ? (
        <p className="empty-hint">Aucune branche ni aucun fichier suivi.</p>
      ) : (
        <ul className="topic-link-list" aria-label="Branches et fichiers suivis">
          {tracked.map((source) => (
            <li key={`${source.kind}:${source.ref}`}>
              <span>
                <span className="pill">{trackedKindLabel(source)}</span> {source.ref}
              </span>
              <button
                type="button"
                className="btn"
                aria-label={`Arrêter : ${source.ref}`}
                disabled={feed.busy}
                onClick={() => stop(source)}
              >
                Arrêter
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="topic-feed-follow" onSubmit={(event) => void follow(event)}>
        <ChoiceGroup
          compact
          label="Nature de la source"
          value={kind}
          options={TRACKED_KINDS.map((entry) => ({
            value: entry.value,
            label: entry.label,
            disabled: entry.value === 'file' && topic.projectId === null,
            title:
              entry.value === 'file' && topic.projectId === null
                ? 'Un topic sans projet ne suit pas de fichier : il n’a pas de dossier'
                : undefined,
          }))}
          onChange={setKind}
        />
        <input
          type="text"
          aria-label={kind === 'file' ? 'Chemin du fichier' : 'Nom de la branche'}
          placeholder={kind === 'file' ? 'docs/spec.md' : 'feature/agenda'}
          value={ref}
          onChange={(event) => setRef(event.target.value)}
        />
        <button type="submit" className="btn" disabled={feed.busy || ref.trim() === ''}>
          Suivre
        </button>
      </form>

      <div className="topic-detail-sec">
        <h3>Conservation</h3>
      </div>
      <ul className="topic-link-list" aria-label="Conservation">
        {retentionLines({ topic, keepDays, archiveDays, now }).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {archived ? (
        topic.mergedInto === null ? (
          <button
            type="button"
            className="btn"
            disabled={feed.busy}
            title="Les surveillances Slack du topic reprennent à cet instant, jamais d’avant"
            onClick={() => void feed.save({ status: 'active' })}
          >
            Rétablir le topic
          </button>
        ) : (
          <p className="empty-hint">Ce topic a été fusionné dans un autre : il ne se rétablit pas.</p>
        )
      ) : (
        <button
          type="button"
          className="btn"
          disabled={feed.busy}
          title="Le topic reste consultable ; ses surveillances Slack s’arrêtent"
          onClick={() => void feed.save({ status: 'archived' })}
        >
          Archiver le topic
        </button>
      )}

      <div className="topic-detail-sec">
        <h3>Topics voisins</h3>
        <span className="meta">{feed.neighbours.list?.length ?? 0}</span>
      </div>
      {feed.neighbours.error !== null ? (
        <p className="form-error" role="alert">
          {feed.neighbours.error}
        </p>
      ) : feed.neighbours.list === null ? (
        <p className="empty-hint" role="status">
          Lecture des topics voisins…
        </p>
      ) : feed.neighbours.list.length === 0 ? (
        <p className="empty-hint">{archived ? 'Un topic archivé n’a pas de voisins.' : 'Aucun topic voisin.'}</p>
      ) : (
        <ul className="topic-neighbours" aria-label="Topics voisins">
          {feed.neighbours.list.map((neighbour) => (
            <li key={neighbour.topic.id}>
              <div className="topic-neighbour-head">
                <a href={href(topicHash(neighbour.topic.projectId, neighbour.topic.id))}>{neighbour.topic.title}</a>
                {confirming === neighbour.topic.id ? null : (
                  <button
                    type="button"
                    className="btn"
                    disabled={feed.busy}
                    onClick={() => setConfirming(neighbour.topic.id)}
                  >
                    Proposer une fusion
                  </button>
                )}
              </div>
              <span className="meta">{neighbourLine(neighbour)}</span>
              {confirming === neighbour.topic.id ? (
                <div className="topic-merge-choices" role="group" aria-label="Sens de la fusion">
                  <p className="meta">
                    Le topic fusionné est archivé ; ses contributions, ses sources et ses abonnements passent à l’autre.
                  </p>
                  {mergeChoices(topic, neighbour.topic).map((choice) => (
                    <button
                      key={choice.from}
                      type="button"
                      className="btn"
                      disabled={feed.busy}
                      onClick={() =>
                        void feed.merge(choice.from, choice.into, choice.done).then((done) => {
                          if (done) setConfirming(null);
                        })
                      }
                    >
                      {choice.label}
                    </button>
                  ))}
                  <button type="button" className="btn" onClick={() => setConfirming(null)}>
                    Annuler
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
