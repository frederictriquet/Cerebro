import { AgendaSpace } from './agenda/AgendaSpace.tsx';
import { GlobalBacklog } from './backlog/GlobalBacklog.tsx';
import { GitSpace } from './git/GitSpace.tsx';
import { StatsSpace } from './stats/StatsSpace.tsx';
import { CouncilSpace } from './council/CouncilSpace.tsx';
import { useState } from 'react';
import { NewProjectForm } from './NewProjectForm.tsx';
import { useNow } from './polling.tsx';
import { useStore } from './store.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { HomeBoard } from './home/HomeBoard.tsx';
import { SessionsSpace } from './sessions/SessionsSpace.tsx';
import { SettingsSpace } from './settings/SettingsSpace.tsx';
import { TopicsSpace } from './topics/TopicsSpace.tsx';
import { useTopicRouteFocus } from './topics/useTopicRouteFocus.ts';
import type { Space } from './route.ts';

/**
 * [SPEC-UI-1] Screen of the scope « Tous »: the home (indicators and panels, [SPEC-UI-4]) without a space, then the
 * space picked in the rail.
 */
export function HomeView({ space, councilId, topicId }: { space?: Space; councilId?: string; topicId?: string }) {
  const { projects, sessions, hasData } = useStore();
  const now = useNow();
  const [error, setError] = useState<string | null>(null);
  useTopicRouteFocus(space, topicId);

  // [SPEC-UI-1] « Tous » and a project show the same spaces: only the board wears `home` (as in `ProjectView`), so that
  // the rules of the home (`.home h2`, `.home .empty-hint`, its padding...) do not reach the screens of the spaces.
  return (
    <div className={`pane padded${space === undefined ? ' home' : ''}`}>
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
            <ErrorBoundary zone="Council">
              <CouncilSpace councilId={councilId} />
            </ErrorBoundary>
          ) : space === 'stats' ? (
            <ErrorBoundary zone="Stats">
              <StatsSpace sessions={sessions} now={now} withWeekly />
            </ErrorBoundary>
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
