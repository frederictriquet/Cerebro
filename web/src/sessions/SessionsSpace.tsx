import { useState } from 'react';
import type { Project } from '../../../shared/types.ts';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import { NewSessionForm } from '../NewSessionForm.tsx';
import { plural } from '../format.ts';
import { useNow } from '../polling.tsx';
import { go } from '../route.ts';
import { SlackWatches } from '../SlackWatches.tsx';
import { useStore } from '../store.tsx';
import { WorkspaceModeControl } from '../WorkspaceModeControl.tsx';
import { SessionTable } from './SessionTable.tsx';

/**
 * [SPEC-UI-5] The Sessions space of a scope: every session of the machine (« Tous ») or of one project, as the grouped
 * list. The form « Nouvelle session » and the Slack threads watched by the project stay above and under the list of a
 * project until the window « + Session » and the Topics space take them ([SPEC-UI-10]).
 */
export function SessionsSpace({ project }: { project?: Project }) {
  const { sessions, createSession } = useStore();
  const now = useNow();
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const scoped = project === undefined ? sessions : sessions.filter((session) => session.projectId === project.id);

  return (
    <section className="sessions-space" aria-label="Sessions">
      <header className="sessions-space-head">
        <h1>Sessions</h1>
        <span className="st-total">{plural(scoped.length, 'session')}</span>
        {project !== undefined ? (
          <button
            type="button"
            className="btn"
            aria-expanded={creating}
            title="Formulaire de lancement d’une session dans ce projet"
            onClick={() => setCreating((open) => !open)}
          >
            Nouvelle session
          </button>
        ) : null}
      </header>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {project !== undefined && creating ? (
        <NewSessionForm
          key={`new-session-${project.id}`}
          className="project-create"
          heading="Nouvelle session"
          projectId={project.id}
          draftKey={`project.${project.id}`}
          oneLine
          extraChoices={<WorkspaceModeControl key={`workspace-${project.id}`} project={project} />}
          onLaunch={async (spec) => {
            // Seul ce formulaire ouvre la session lancée ; les lancements en arrière-plan restent sur place.
            const session = await createSession(project.id, spec);
            go(`#/s/${session.id}`);
          }}
        />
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
