import { GlobalBacklog } from './backlog/GlobalBacklog.tsx';
import { Worktrees } from './worktrees/Worktrees.tsx';
import { LlmUsageStats } from './LlmUsageStats.tsx';
import { WeeklyMetrics } from './WeeklyMetrics.tsx';
import { CouncilLaunch } from './CouncilLaunch.tsx';
import { useState } from 'react';
import { NewProjectForm } from './NewProjectForm.tsx';
import { useNow } from './polling.tsx';
import { useStore } from './store.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { SessionList } from './SessionList.tsx';
import { ProjectChooser } from './ProjectChooser.tsx';
import type { Space } from './route.ts';

/**
 * [SPEC-UI-1] Screen of the scope « Tous »: the home without a space, then the space picked in the rail. The
 * home shows the session counters until its indicators and panels ([SPEC-UI-4]).
 */
export function HomeView({ space }: { space?: Space }) {
  const { projects, sessions, hasData } = useStore();
  const now = useNow();
  const [error, setError] = useState<string | null>(null);

  const running = sessions.filter((s) => s.status === 'running' || s.status === 'starting').length;
  const waiting = sessions.filter((s) => s.status === 'waiting').length;
  const idle = sessions.filter((s) => s.status === 'idle').length;
  const live = sessions.filter((s) => s.status !== 'exited' || s.pendingFindings > 0);

  return (
    <div className="pane padded home">
      {space === undefined ? (
        <>
          <header className="home-head">
            <h1>Cerebro</h1>
            <div className="stats" aria-label="État des sessions">
              <div className="stat running">
                <b>{running}</b>
                <span>En cours</span>
              </div>
              <div className="stat waiting">
                <b>{waiting}</b>
                <span>En attente</span>
              </div>
              <div className="stat idle">
                <b>{idle}</b>
                <span>Inactives</span>
              </div>
            </div>
          </header>

          {hasData && projects.length === 0 ? (
            <NewProjectForm
              className="card home-create"
              heading="Créer un projet"
              submitLabel="Créer un projet"
              onError={setError}
            />
          ) : null}
        </>
      ) : null}

      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="view-tab-panel">
        {space === 'tasks' ? (
          <ErrorBoundary zone="Backlog global">
            <GlobalBacklog />
          </ErrorBoundary>
        ) : space === 'git' ? (
          <ErrorBoundary zone="Copies de travail">
            <Worktrees />
          </ErrorBoundary>
        ) : space === 'council' ? (
          <section className="card home-council" aria-label="Council">
            <h2>Council</h2>
            <p className="hint">Soumettez une question à plusieurs conseillers, relus anonymement puis synthétisés.</p>
            <ErrorBoundary zone="Council">
              <CouncilLaunch />
            </ErrorBoundary>
          </section>
        ) : space === 'stats' ? (
          <>
            <ErrorBoundary zone="Statistiques">
              <LlmUsageStats sessions={sessions} now={now} />
            </ErrorBoundary>
            <ErrorBoundary zone="Analyse hebdomadaire">
              <WeeklyMetrics />
            </ErrorBoundary>
          </>
        ) : space === 'settings' ? (
          <ProjectChooser />
        ) : (
          <section className="session-table-wrap">
            <h2>Sessions vivantes et reviews à traiter</h2>
            {live.length === 0 ? (
              <p className="empty-hint">Aucune session en cours.</p>
            ) : (
              <ErrorBoundary zone="Sessions">
                <SessionList sessions={live} now={now} showProject onError={setError} />
              </ErrorBoundary>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
