import { useEffect } from 'react';
import { AgendaSpace } from './agenda/AgendaSpace.tsx';
import { Backlog } from './backlog/Backlog.tsx';
import { GitSpace } from './git/GitSpace.tsx';
import { CouncilSpace } from './council/CouncilSpace.tsx';
import { HomeBoard } from './home/HomeBoard.tsx';
import { SessionsSpace } from './sessions/SessionsSpace.tsx';
import { SettingsSpace } from './settings/SettingsSpace.tsx';
import { TopicsSpace } from './topics/TopicsSpace.tsx';
import { useTopicRouteFocus } from './topics/useTopicRouteFocus.ts';
import { requestFocus } from './focus-request.ts';
import { href, type Space } from './route.ts';
import { useNow } from './polling.tsx';
import { useStore } from './store.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { StatsSpace } from './stats/StatsSpace.tsx';

/**
 * [SPEC-UI-1] Screen of the scope of one project: the home (indicators and panels of [SPEC-UI-4], filtered by the
 * project) without a space, then the space picked in the rail. What the project header held lives in the Git space
 * ([SPEC-UI-8]) and in the Settings space ([SPEC-UI-9]).
 */
export function ProjectView({
  projectId,
  space,
  taskId,
  topicId,
}: {
  projectId: string;
  space?: Space;
  taskId?: string;
  topicId?: string;
}) {
  const { projects, sessions } = useStore();
  const project = projects.find((p) => p.id === projectId);
  const projectSessions = sessions.filter((s) => s.projectId === projectId);
  const now = useNow();
  // [SPEC-UI-15] `#/p/<projectId>/tasks/<taskId>`: the Tâches space picks the task, as « Open » does in the palette.
  useEffect(() => {
    if (space === 'tasks' && taskId !== undefined) requestFocus('tasks', taskId);
  }, [space, taskId]);
  useTopicRouteFocus(space, topicId);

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
            <ErrorBoundary zone="Council" resetKey={project.id}>
              <CouncilSpace projectId={project.id} />
            </ErrorBoundary>
          ) : space === 'stats' ? (
            <ErrorBoundary zone="Stats" resetKey={project.id}>
              <StatsSpace sessions={projectSessions} now={now} withWeekly={false} />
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
