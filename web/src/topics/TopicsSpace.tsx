import { useEffect, useState } from 'react';
import { consumeFocus, usePendingFocus } from '../focus-request.ts';
import { CLASSIFIED_SOURCES } from '../../../shared/topics.ts';
import type { Project, Session } from '../../../shared/types.ts';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import '../git/git-space.css';
import './topics.css';
import { WatchedPipelines } from '../git/WatchedPipelines.tsx';
import { usePipelineWatchList } from '../PipelineWatches.tsx';
import { useNow } from '../polling.tsx';
import { slackSectionNote, slackWatchSummary } from '../slack-watches-model.ts';
import { SlackWatchesPanel, useSlackWatchList } from '../SlackWatches.tsx';
import { useStore } from '../store.tsx';
import { CollectSection } from './CollectSection.tsx';
import { inScope } from './topic-list-model.ts';
import { itemsInScope } from './topic-overview-model.ts';
import { TopicDetail } from './TopicDetail.tsx';
import { TopicList } from './TopicList.tsx';
import { UnclassifiedSection } from './UnclassifiedSection.tsx';
import { useTopicList } from './useTopicList.ts';

/** The Slack threads watched for `sessions`, or the reason why there is nothing to show. */
function SlackWatchesSection({ sessions }: { sessions: Session[] }) {
  const state = useSlackWatchList();
  const note = slackSectionNote(state, slackWatchSummary(state, sessions).visible);
  if (note === null) return <SlackWatchesPanel state={state} sessions={sessions} showSession />;
  return (
    <section className="git-section" aria-label="Fils Slack surveillés">
      <div className="git-section-head">
        <h2>Fils Slack surveillés</h2>
      </div>
      <p className="empty-hint" role={state.list === null ? 'status' : undefined}>
        {note}
      </p>
    </section>
  );
}

/**
 * [SPEC-UI-7] [SPEC-TP-7] The Topics space of a scope: on the left the list of the topics, what waits « À classer » and
 * « Collecte et classement », then the Slack threads and the pipelines that the sessions of the scope watch, folded (the
 * mockup has no place for them); on the right the topic chosen (or the hint to choose one), in three columns: its
 * synthesis, its chronology, and its links, feed and history. Wide, each panel scrolls by itself. `project`: the scope of
 * one project, else « Tous ». A machine older than the topics keeps the two watch sections and says that the topics are
 * not available on it.
 */
export function TopicsSpace({ project }: { project?: Project }) {
  const { sessions, projects } = useStore();
  const now = useNow();
  const watches = usePipelineWatchList();
  const state = useTopicList();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const scopeId = project?.id ?? null;
  const scoped = project === undefined ? sessions : sessions.filter((session) => session.projectId === project.id);
  const projectName = (projectId: string): string =>
    projects.find((entry) => entry.id === projectId)?.name ?? 'Projet inconnu';
  const topics = inScope(state.topics, scopeId);
  // [SPEC-TP-7] « Open » on a topic of the palette, or a link `#/topics/<topicId>`: the space picks the topic once it is
  // read. A scope that does not hold it leaves the request for the right one.
  const focus = usePendingFocus('topics');
  useEffect(() => {
    if (focus === null || !topics.some((topic) => topic.id === focus.key)) return;
    consumeFocus(focus.seq);
    setSelectedId(focus.key);
  }, [focus, topics]);
  const selected = topics.find((topic) => topic.id === selectedId) ?? null;
  const watchSections = (
    <>
      <ErrorBoundary zone="Fils Slack surveillés" resetKey={project?.id}>
        <SlackWatchesSection sessions={scoped} />
      </ErrorBoundary>
      <ErrorBoundary zone="Pipelines surveillés" resetKey={project?.id}>
        <WatchedPipelines state={watches} sessions={sessions} projectId={project?.id ?? null} now={now} />
      </ErrorBoundary>
    </>
  );
  const items = itemsInScope(state.items, scopeId);
  return (
    // `git-space`: the pipelines table takes its layout from the Git space.
    <section className="git-space topics-space" aria-label="Topics">
      <h1 className="sr-only">Topics</h1>
      {state.error === null ? null : (
        <p className="form-error" role="alert">
          {state.error}
        </p>
      )}
      {state.missing ? (
        <div className="topics-main">
          <p className="empty-hint">
            Les topics ne sont pas disponibles sur cette machine : sa version de Cerebro est plus ancienne.
          </p>
          {watchSections}
        </div>
      ) : !state.loaded ? (
        <div className="topics-main">
          <p className="empty-hint" role="status">
            Lecture des topics…
          </p>
          {watchSections}
        </div>
      ) : (
        <div className="topics-layout">
          <div className="topics-side">
            <ErrorBoundary zone="Liste des topics" resetKey={project?.id}>
              <TopicList
                entries={topics}
                projectId={scopeId}
                selectedId={selectedId}
                onSelect={setSelectedId}
                projectName={projectName}
                now={now}
              />
            </ErrorBoundary>
            <ErrorBoundary zone="À classer" resetKey={project?.id}>
              <UnclassifiedSection
                topics={topics}
                items={items}
                keepDays={project === undefined ? null : project.topicSettings.keepUnclassifiedDays}
                projectName={projectName}
              />
            </ErrorBoundary>
            <ErrorBoundary zone="Collecte et classement" resetKey={project?.id}>
              <CollectSection
                topics={topics}
                sources={project === undefined ? CLASSIFIED_SOURCES : project.topicSettings.sources}
              />
            </ErrorBoundary>
            <details className="topic-watches">
              <summary>Surveillances des sessions : fils Slack et pipelines</summary>
              {watchSections}
            </details>
          </div>
          <div className="topics-main">
            {selected === null ? (
              topics.length === 0 ? null : (
                <p className="empty-hint topics-hint">Choisissez un topic pour lire sa synthèse et sa chronologie.</p>
              )
            ) : (
              <ErrorBoundary zone="Détail du topic" resetKey={selected.id}>
                <TopicDetail
                  key={selected.id}
                  topic={selected}
                  projectName={projectName}
                  allTopics={state.topics}
                  now={now}
                />
              </ErrorBoundary>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
