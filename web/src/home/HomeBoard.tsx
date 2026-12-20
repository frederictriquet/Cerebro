import { useMemo, useRef, useState } from 'react';
import { AttentionPanel } from '../attention/AttentionPanel.tsx';
import type { AttentionFilter } from '../attention-items.ts';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import { TodoPanel } from '../frame/TodoPanel.tsx';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { useTodos } from '../todos-state.tsx';
import { GitPipelinesPanel } from './GitPipelinesPanel.tsx';
import { HomeIndicators } from './HomeIndicators.tsx';
import { HomePanel } from './HomePanel.tsx';
import { homeIndicators } from './model.ts';
import { SessionsPanel } from './SessionsPanel.tsx';
import { TodayPanel } from './TodayPanel.tsx';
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
 * panels « À traiter », Sessions, Aujourd'hui, Git et pipelines and Todo perso, which fill the height of the screen
 * (a column holds what is present). « Pipeline » and « Topics actifs » join them with their lots.
 */
export function HomeBoard({ projectId }: { projectId: string | null }) {
  const { sessions } = useStore();
  const now = useNow();
  const scoped = useMemo(
    () => (projectId === null ? sessions : sessions.filter((session) => session.projectId === projectId)),
    [sessions, projectId],
  );
  const indicators = homeIndicators(scoped, now);
  const [filter, setFilter] = useState<AttentionFilter>('all');
  const attention = useRef<HTMLElement>(null);
  const resetKey = projectId ?? 'all';

  return (
    <div className="home-board">
      <HomeIndicators
        projectId={projectId}
        indicators={indicators}
        onShowAttention={(next) => {
          setFilter(next);
          attention.current?.focus();
        }}
      />
      <div className="home-grid">
        <div className="home-col">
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
        </div>
        <div className="home-col">
          <ErrorBoundary zone="Aujourd’hui" resetKey={resetKey}>
            <TodayPanel />
          </ErrorBoundary>
        </div>
        <div className="home-col">
          <ErrorBoundary zone="Git et pipelines" resetKey={resetKey}>
            <GitPipelinesPanel projectId={projectId} sessions={scoped} />
          </ErrorBoundary>
          <ErrorBoundary zone="Todo perso" resetKey={resetKey}>
            <TodoPersoPanel />
          </ErrorBoundary>
        </div>
      </div>
    </div>
  );
}
