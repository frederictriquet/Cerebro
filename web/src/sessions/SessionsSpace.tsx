import { useState } from 'react';
import type { Project } from '../../../shared/types.ts';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import { plural } from '../format.ts';
import { useNow } from '../polling.tsx';
import { SlackWatches } from '../SlackWatches.tsx';
import { useStore } from '../store.tsx';
import { SessionTable } from './SessionTable.tsx';

/**
 * [SPEC-UI-5] The Sessions space of a scope: every session of the machine (« Tous ») or of one project, as the grouped
 * list. The Slack threads watched by the project stay under the list of a project until the Topics space takes them.
 * A session is started from the window « + Session » of the top bar ([SPEC-UI-10]).
 */
export function SessionsSpace({ project }: { project?: Project }) {
  const { sessions } = useStore();
  const now = useNow();
  const [error, setError] = useState<string | null>(null);
  const scoped = project === undefined ? sessions : sessions.filter((session) => session.projectId === project.id);

  return (
    <section className="sessions-space" aria-label="Sessions">
      <header className="sessions-space-head">
        <h1>Sessions</h1>
        <span className="st-total">{plural(scoped.length, 'session')}</span>
      </header>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {scoped.length === 0 ? (
        <p className="empty-hint">{project === undefined ? 'Aucune session.' : 'Aucune session pour ce projet.'}</p>
      ) : (
        <ErrorBoundary zone="Sessions" resetKey={project?.id}>
          <SessionTable
            key={project?.id ?? 'all'}
            sessions={scoped}
            now={now}
            showProject={project === undefined}
            onError={setError}
          />
        </ErrorBoundary>
      )}
      {project !== undefined ? (
        <ErrorBoundary zone="Fils Slack surveillés" resetKey={project.id}>
          <SlackWatches sessions={scoped} showSession />
        </ErrorBoundary>
      ) : null}
    </section>
  );
}
