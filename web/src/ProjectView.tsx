import { AgendaSpace } from './agenda/AgendaSpace.tsx';
import { Backlog } from './backlog/Backlog.tsx';
import { GitSpace } from './git/GitSpace.tsx';
import { CouncilLaunch } from './CouncilLaunch.tsx';
import { HomeBoard } from './home/HomeBoard.tsx';
import { SessionsSpace } from './sessions/SessionsSpace.tsx';
import { SettingsSpace } from './settings/SettingsSpace.tsx';
import { TopicsSpace } from './topics/TopicsSpace.tsx';
import { href, type Space } from './route.ts';
import { useNow } from './polling.tsx';
import { useStore } from './store.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { LlmUsageStats } from './LlmUsageStats.tsx';

/**
 * [SPEC-UI-1] Screen of the scope of one project: the home (indicators and panels of [SPEC-UI-4], filtered by the
 * project) without a space, then the space picked in the rail. What the project header held lives in the Git space
 * ([SPEC-UI-8]) and in the Settings space ([SPEC-UI-9]).
 */
export function ProjectView({ projectId, space }: { projectId: string; space?: Space }) {
  const { projects, sessions } = useStore();
  const project = projects.find((p) => p.id === projectId);
  const projectSessions = sessions.filter((s) => s.projectId === projectId);
  const now = useNow();

  if (!project) {
    return (
      <div className="pane padded">
        <p className="empty-hint">Projet introuvable.</p>
        <a href={href('#/')}>Retour</a>
      </div>
    );
  }

  return (
    <div className={`pane padded${space === undefined ? ' home' : ''}`}>
      {space === undefined ? (
        <HomeBoard projectId={project.id} />
      ) : (
        <div className="view-tab-panel">
          {space === 'tasks' ? (
            <ErrorBoundary zone="Backlog" resetKey={project.id}>
              <Backlog projectId={project.id} />
            </ErrorBoundary>
          ) : space === 'agenda' ? (
            <ErrorBoundary zone="Agenda" resetKey={project.id}>
              <AgendaSpace />
            </ErrorBoundary>
          ) : space === 'topics' ? (
            <ErrorBoundary zone="Topics" resetKey={project.id}>
              <TopicsSpace project={project} />
            </ErrorBoundary>
          ) : space === 'git' ? (
            <ErrorBoundary zone="Git" resetKey={project.id}>
              <GitSpace key={`git-${project.id}`} project={project} />
            </ErrorBoundary>
          ) : space === 'council' ? (
            <section className="card project-panel" aria-label="Council">
              <h2>Council</h2>
              <p className="hint">
                Soumettez une question à plusieurs conseillers, relus anonymement puis synthétisés.
              </p>
              <ErrorBoundary zone="Council" resetKey={project.id}>
                <CouncilLaunch projectId={project.id} />
              </ErrorBoundary>
            </section>
          ) : space === 'stats' ? (
            <ErrorBoundary zone="Statistiques" resetKey={project.id}>
              <LlmUsageStats sessions={projectSessions} now={now} />
            </ErrorBoundary>
          ) : space === 'settings' ? (
            <ErrorBoundary zone="Réglages" resetKey={project.id}>
              <SettingsSpace project={project} />
            </ErrorBoundary>
          ) : (
            <SessionsSpace project={project} />
          )}
        </div>
      )}
    </div>
  );
}
