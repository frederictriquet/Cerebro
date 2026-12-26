import { useMemo, useState, type ReactNode } from 'react';
import type { Project, Session } from '../../../shared/types.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { useNow } from '../polling.tsx';
import { filterSessions, splitEpicGroups, type EpicGroupModel, type SessionsFilter } from '../sessions/model.ts';
import { EpicGroup } from '../sessions/SessionTable.tsx';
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

/** A line of the list: a session, or, for the first session of an epic, the whole group of that epic. */
interface Line {
  session: Session;
  group: EpicGroupModel | null;
}

/**
 * [SPEC-UI-4] « Sessions » panel: the sessions of the scope by activity, the most recent first, under the choice
 * Actives, En sommeil, Toutes. The rows are those of the Sessions space ([SPEC-UI-5]), without its parts.
 */
export function SessionsPanel({ projectId, sessions }: { projectId: string | null; sessions: readonly Session[] }) {
  const { projects, epics } = useStore();
  const now = useNow();
  const [filter, setFilter] = useState<SessionsFilter>('active');
  const [error, setError] = useState<string | null>(null);
  const counts = useMemo(
    () => ({
      active: filterSessions(sessions, 'active', now).length,
      dormant: filterSessions(sessions, 'dormant', now).length,
      all: filterSessions(sessions, 'all', now).length,
    }),
    [sessions, now],
  );
  const shown = useMemo(() => byActivity(filterSessions(sessions, filter, now)), [sessions, filter, now]);
  const projectOf = useMemo(() => {
    const byId = new Map<string, ProjectRef>(projects.map((project) => [project.id, project]));
    return (id: string): ProjectRef | undefined => byId.get(id);
  }, [projects]);
  const showProject = projectId === null;
  const columns = showProject ? 4 : 3;
  const row = (session: Session, grouped = false): ReactNode => (
    <SessionTableRow
      key={session.id}
      session={session}
      now={now}
      project={grouped ? undefined : projectOf(session.projectId)}
      grouped={grouped}
      showProjectColumn={showProject}
      onError={setError}
    />
  );
  // The groups of epic stand where their most recent session stands in the order of activity, as the mockup draws them.
  const lines = useMemo((): Line[] => {
    const { groups } = splitEpicGroups(shown, epics);
    const groupOf = new Map(groups.flatMap((group) => group.sessions.map((session) => [session.id, group] as const)));
    const seen = new Set<EpicGroupModel>();
    return shown.flatMap((session): Line[] => {
      const group = groupOf.get(session.id);
      if (group === undefined) return [{ session, group: null }];
      if (seen.has(group)) return [];
      seen.add(group);
      return [{ session, group }];
    });
  }, [shown, epics]);

  return (
    <HomePanel
      title="Sessions"
      count={counts[filter]}
      sub="par activité"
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
              {lines.map(({ session, group }) =>
                group === null ? (
                  row(session)
                ) : (
                  <EpicGroup
                    key={`epic-${group.projectId}-${group.epic.id}`}
                    group={group}
                    columns={columns}
                    project={showProject ? projectOf(group.projectId) : undefined}
                    renderRow={(grouped) => row(grouped, true)}
                  />
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </HomePanel>
  );
}
