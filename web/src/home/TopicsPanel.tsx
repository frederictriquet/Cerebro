import { href, scopeHash, topicHash } from '../route.ts';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { lastContribution, sourceCounts } from '../topics/topic-list-model.ts';
import { activeTopics, HOME_TOPICS_MAX } from '../topics/topic-overview-model.ts';
import type { TopicListState } from '../topics/useTopicList.ts';
import { HomePanel } from './HomePanel.tsx';

/**
 * [SPEC-UI-4] [SPEC-TP-7] « Topics actifs » panel: the active topics of the scope, the latest contribution first, with
 * what is new in each followed one, then what waits in « À classer ». Both lists come from the reading the home makes
 * once (the number « topics enrichis » of the strip counts the same topics). A machine older than the topics has no panel.
 */
export function TopicsPanel({
  projectId,
  state,
  toClassify,
  now,
  nameOf,
}: {
  projectId: string | null;
  state: Pick<TopicListState, 'topics' | 'missing' | 'error' | 'loaded'>;
  /** Proposals and items « À classer » of the scope. */
  toClassify: number;
  now: number;
  nameOf: (projectId: string | null) => string | null;
}) {
  if (state.missing) return null;
  const all = activeTopics(state.topics, projectId);
  const shown = all.slice(0, HOME_TOPICS_MAX);
  const space = href(scopeHash(projectId, 'topics'));
  return (
    <HomePanel title="Topics actifs" count={all.length} className="home-topics">
      {toClassify > 0 ? (
        <a
          className="home-topics-classify"
          href={space}
          title="Éléments et topics proposés qui attendent un rangement : ouvrir l’espace Topics"
        >
          <b>{toClassify}</b> à classer
        </a>
      ) : null}
      {state.error === null ? null : (
        <p className="form-error" role="alert">
          {state.error}
          {state.loaded ? (
            <span className="home-error-note">Ce qui est affiché est la dernière lecture réussie.</span>
          ) : null}
        </p>
      )}
      {!state.loaded && state.error === null ? (
        <p className="empty-hint" role="status">
          Chargement…
        </p>
      ) : all.length === 0 ? (
        state.loaded ? (
          <p className="empty-hint">Aucun topic actif.</p>
        ) : null
      ) : (
        <ul className="home-topic-list" aria-label="Topics actifs">
          {shown.map((entry) => (
            <TopicRow key={entry.id} entry={entry} projectId={projectId} now={now} nameOf={nameOf} />
          ))}
        </ul>
      )}
      {all.length > shown.length ? (
        <a className="home-topics-more" href={space}>
          Tous les topics ({all.length})
        </a>
      ) : null}
    </HomePanel>
  );
}

function TopicRow({
  entry,
  projectId,
  now,
  nameOf,
}: {
  entry: TopicListEntry;
  projectId: string | null;
  now: number;
  nameOf: (projectId: string | null) => string | null;
}) {
  const sources = sourceCounts(entry);
  const project = projectId === null ? nameOf(entry.projectId) : null;
  const news = entry.followed && entry.unseen > 0 ? entry.unseen : 0;
  return (
    <li className="home-topic">
      <a href={href(topicHash(projectId, entry.id))} className="home-topic-title" title={entry.title}>
        {entry.title}
      </a>
      {news > 0 ? (
        <span className="pill status running" title="Contributions arrivées depuis la dernière consultation">
          +{news}
        </span>
      ) : null}
      <span className="home-topic-meta">
        {[
          ...(project === null ? [] : [project]),
          ...sources.map((source) => `${source.label} ${source.count}`),
          lastContribution(entry, now),
        ].join(' · ')}
      </span>
    </li>
  );
}
