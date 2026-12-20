import { AgendaSpace } from './agenda/AgendaSpace.tsx';
import { GlobalBacklog } from './backlog/GlobalBacklog.tsx';
import { GitSpace } from './git/GitSpace.tsx';
import { LlmUsageStats } from './LlmUsageStats.tsx';
import { WeeklyMetrics } from './WeeklyMetrics.tsx';
import { CouncilLaunch } from './CouncilLaunch.tsx';
import { useState } from 'react';
import { NewProjectForm } from './NewProjectForm.tsx';
import { useNow } from './polling.tsx';
import { useStore } from './store.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { HomeBoard } from './home/HomeBoard.tsx';
import { SessionsSpace } from './sessions/SessionsSpace.tsx';
import { SettingsSpace } from './settings/SettingsSpace.tsx';
import { TopicsSpace } from './topics/TopicsSpace.tsx';
import type { Space } from './route.ts';

/**
 * [SPEC-UI-1] Screen of the scope « Tous »: the home (indicators and panels, [SPEC-UI-4]) without a space, then the
 * space picked in the rail.
 */
export function HomeView({ space }: { space?: Space }) {
  const { projects, sessions, hasData } = useStore();
  const now = useNow();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="pane padded home">
      {space === undefined ? (
        <>
          <h1 className="sr-only">Accueil</h1>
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

      {space === undefined ? (
        <HomeBoard projectId={null} />
      ) : (
        <div className="view-tab-panel">
          {space === 'tasks' ? (
            <ErrorBoundary zone="Backlog global">
              <GlobalBacklog />
            </ErrorBoundary>
          ) : space === 'agenda' ? (
            <ErrorBoundary zone="Agenda">
              <AgendaSpace />
            </ErrorBoundary>
          ) : space === 'topics' ? (
            <ErrorBoundary zone="Topics">
              <TopicsSpace />
            </ErrorBoundary>
          ) : space === 'git' ? (
            <ErrorBoundary zone="Git">
              <GitSpace />
            </ErrorBoundary>
          ) : space === 'council' ? (
            <section className="card home-council" aria-label="Council">
              <h2>Council</h2>
              <p className="hint">
                Soumettez une question à plusieurs conseillers, relus anonymement puis synthétisés.
              </p>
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
            <ErrorBoundary zone="Réglages">
              <SettingsSpace project={null} />
            </ErrorBoundary>
          ) : (
            <SessionsSpace />
          )}
        </div>
      )}
    </div>
  );
}
