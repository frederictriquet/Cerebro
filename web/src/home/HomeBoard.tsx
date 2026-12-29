import { useMemo, useRef, useState } from 'react';
import { AttentionPanel } from '../attention/AttentionPanel.tsx';
import type { AttentionFilter } from '../attention-items.ts';
import { scopeAnswers } from '../backlog/decision-signal.ts';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import { TodoPanel } from '../frame/TodoPanel.tsx';
import { useTodayAgenda } from '../agenda/useTodayAgenda.ts';
import { integrationsToSettle } from '../integrations/integration-model.ts';
import { useIntegrations } from '../integrations/context.ts';
import { usePipeline } from '../pipeline/usePipeline.ts';
import { usePipelineWatchList } from '../PipelineWatches.tsx';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { useTodos } from '../todos-state.tsx';
import { enrichedTopics, toClassify } from '../topics/topic-overview-model.ts';
import { useTopicList } from '../topics/useTopicList.ts';
import { useTopicProposals } from '../topics/useTopicProposals.ts';
import { useCopiesToIntegrate } from '../worktrees/CopiesToIntegrate.tsx';
import { GitPipelinesPanel } from './GitPipelinesPanel.tsx';
import { HomeIndicators } from './HomeIndicators.tsx';
import { HomePanel } from './HomePanel.tsx';
import { PipelinePanel } from './PipelinePanel.tsx';
import { failingPipelines, homeIndicators } from './model.ts';
import { SessionsPanel } from './SessionsPanel.tsx';
import { TodayPanel } from './TodayPanel.tsx';
import { TopicsPanel } from './TopicsPanel.tsx';
import './home.css';

/** « Todo perso »: the list of the top bar, on the home (the same state, [SPEC-UI-2]). */
function TodoPersoPanel() {
  const { remaining } = useTodos();
  return (
    <HomePanel title="Todo perso" count={remaining} className="home-todo">
      <TodoPanel />
    </HomePanel>
  );
}

/**
 * [SPEC-UI-1] [SPEC-UI-4] The home, for « Tous » (`projectId` null) or for one project: the strip of indicators, then the
 * panels « À traiter », Sessions, Pipeline, Aujourd'hui, Git et pipelines and Todo perso, which fill the height of the
 * screen (a column holds what is present), and « Topics actifs ». The strip and the panels « Git et pipelines » and
 * « Topics actifs » read the copies, the pipelines and the topics once, here, so a number is the count of the rows below.
 */
export function HomeBoard({ projectId }: { projectId: string | null }) {
  const { sessions, questions, questionsError, projects } = useStore();
  const now = useNow();
  const scoped = useMemo(
    () => (projectId === null ? sessions : sessions.filter((session) => session.projectId === projectId)),
    [sessions, projectId],
  );
  // The tile counts the rows of the panel « À traiter »: the sessions that stop and the held integrations.
  const held = integrationsToSettle(useIntegrations().pending, projectId, now).length;
  const sessionIndicators = homeIndicators(scoped, now);
  const indicators = { ...sessionIndicators, attention: sessionIndicators.attention + held };
  const watchList = usePipelineWatchList();
  const copies = useCopiesToIntegrate(projectId);
  // Read once for the strip (« en file », « attend ta réponse ») and the panel « Pipeline ».
  const pipeline = usePipeline(projectId);
  const answers = useMemo(
    () => scopeAnswers(pipeline.view, questions, projectId),
    [pipeline.view, questions, projectId],
  );
  // The runs of the Agenda of this scope that still have to start today ([SPEC-AG-6]).
  const planner = useTodayAgenda(projectId);
  const failing = useMemo(
    () => failingPipelines(watchList.list, scoped, projectId, now),
    [watchList.list, scoped, projectId, now],
  );
  // [SPEC-TP-7] The topics, read once for the strip (« topics enrichis ») and the panel « Topics actifs ».
  const topics = useTopicList();
  const proposals = useTopicProposals();
  const enriched = enrichedTopics(topics.topics, projectId).length;
  const [filter, setFilter] = useState<AttentionFilter>('all');
  const attention = useRef<HTMLElement>(null);
  const resetKey = projectId ?? 'all';

  return (
    <div className="home-board">
      <HomeIndicators
        projectId={projectId}
        indicators={indicators}
        copies={copies.copies.length}
        failing={failing.length}
        answers={answers.count}
        queued={pipeline.view?.columns.queue.length ?? 0}
        remaining={planner.remaining ?? 0}
        enriched={enriched}
        onShowAttention={(next) => {
          setFilter(next);
          attention.current?.focus();
        }}
      />
      <div className="home-grid">
        <ErrorBoundary zone="À traiter" resetKey={resetKey}>
          <AttentionPanel
            variant="home"
            projectId={projectId}
            filter={filter}
            onFilterChange={setFilter}
            panelRef={attention}
          />
        </ErrorBoundary>
        <ErrorBoundary zone="Sessions" resetKey={resetKey}>
          <SessionsPanel projectId={projectId} sessions={scoped} />
        </ErrorBoundary>
        <ErrorBoundary zone="Aujourd’hui" resetKey={resetKey}>
          <TodayPanel projectId={projectId} reading={planner} />
        </ErrorBoundary>
        <ErrorBoundary zone="Pipeline" resetKey={resetKey}>
          <PipelinePanel
            projectId={projectId}
            state={pipeline}
            answers={answers}
            decisionsError={questionsError}
            projectOf={(id) => projects.find((project) => project.id === id)}
          />
        </ErrorBoundary>
        <ErrorBoundary zone="Topics actifs" resetKey={resetKey}>
          <TopicsPanel
            projectId={projectId}
            state={topics}
            toClassify={toClassify(proposals.proposals.length, topics.items, projectId)}
            now={now}
            projectOf={(id) => projects.find((project) => project.id === id)}
          />
        </ErrorBoundary>
        <div className="home-split">
          <ErrorBoundary zone="Git et pipelines" resetKey={resetKey}>
            <GitPipelinesPanel
              projectId={projectId}
              sessions={scoped}
              watchList={watchList}
              copies={copies}
              failing={failing}
            />
          </ErrorBoundary>
          <ErrorBoundary zone="Todo perso" resetKey={resetKey}>
            <TodoPersoPanel />
          </ErrorBoundary>
        </div>
      </div>
    </div>
  );
}
