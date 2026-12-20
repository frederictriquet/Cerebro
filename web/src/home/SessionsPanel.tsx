import { useMemo, useState } from 'react';
import type { Project, Session } from '../../../shared/types.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { useNow } from '../polling.tsx';
import { href, scopeHash } from '../route.ts';
import { filterSessions, type SessionsFilter } from '../sessions/model.ts';
import { SessionTableRow } from '../sessions/SessionTableRow.tsx';
import '../sessions/sessions.css';
import { useStore } from '../store.tsx';
import { HomePanel } from './HomePanel.tsx';
import { byActivity } from './model.ts';

const FILTERS: readonly SessionsFilter[] = ['active', 'dormant', 'all'];
const FILTER_LABEL: Record<SessionsFilter, string> = { active: 'Actives', dormant: 'En sommeil', all: 'Toutes' };
const EMPTY_HINT: Record<SessionsFilter, string> = {
  active: 'Aucune session active.',
  dormant: 'Aucune session en sommeil.',
  all: 'Aucune session.',
};

type ProjectRef = Pick<Project, 'id' | 'name' | 'color'>;

/**
 * [SPEC-UI-4] « Sessions » panel: the sessions of the scope by activity, the most recent first, under the choice
 * Actives, En sommeil, Toutes. The rows are those of the Sessions space ([SPEC-UI-5]), without its parts.
 */
export function SessionsPanel({ projectId, sessions }: { projectId: string | null; sessions: readonly Session[] }) {
  const { projects } = useStore();
  const now = useNow();
  const [filter, setFilter] = useState<SessionsFilter>('active');
  const [error, setError] = useState<string | null>(null);
  const counts = useMemo(
    () => ({
      active: filterSessions(sessions, 'active', now).length,
      dormant: filterSessions(sessions, 'dormant', now).length,
      all: sessions.length,
    }),
    [sessions, now],
  );
  const shown = useMemo(() => byActivity(filterSessions(sessions, filter, now)), [sessions, filter, now]);
  const projectOf = useMemo(() => {
    const byId = new Map<string, ProjectRef>(projects.map((project) => [project.id, project]));
    return (id: string): ProjectRef | undefined => byId.get(id);
  }, [projects]);
  const showProject = projectId === null;

  return (
    <HomePanel
      title="Sessions"
      className="home-sessions"
      tools={
        <ChoiceGroup<SessionsFilter>
          label="Sessions à afficher"
          compact
          value={filter}
          onChange={setFilter}
          options={FILTERS.map((value) => ({ value, label: `${FILTER_LABEL[value]} ${counts[value]}` }))}
        />
      }
    >
      {error !== null ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {shown.length === 0 ? (
        <p className="empty-hint">{EMPTY_HINT[filter]}</p>
      ) : (
        <div className="st-wrap">
          <table className="st-table">
            <caption className="sr-only">Sessions par activité</caption>
            <colgroup>
              <col />
              {showProject ? <col className="st-col-project" /> : null}
              <col className="st-col-suivi" />
              <col className="st-col-activity" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Session</th>
                {showProject ? <th scope="col">Projet</th> : null}
                <th scope="col" className="st-th-suivi">
                  Suivi
                </th>
                <th scope="col" className="st-th-activity">
                  Activité
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((session) => (
                <SessionTableRow
                  key={session.id}
                  session={session}
                  now={now}
                  project={projectOf(session.projectId)}
                  showProjectColumn={showProject}
                  onError={setError}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <a className="home-more" href={href(scopeHash(projectId, 'sessions'))}>
        Ouvrir l’espace Sessions
      </a>
    </HomePanel>
  );
}
