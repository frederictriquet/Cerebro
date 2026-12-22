import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { isActiveRun } from '../../../shared/backlog.ts';
import type { Project, Session } from '../../../shared/types.ts';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { useEpicRun } from '../epic-runs.ts';
import { FindingsLink } from '../FindingsLink.tsx';
import { errorMessage, plural } from '../format.ts';
import { parseMachine } from '../route.ts';
import { useStoredFlag } from '../storage.ts';
import { useStore } from '../store.tsx';
import {
  epicGroupOpenByDefault,
  purgeable,
  sessionSections,
  type EpicGroupModel,
  type SessionSections,
} from './model.ts';
import { ProjectChip, SessionTableRow } from './SessionTableRow.tsx';
import './sessions.css';

type ProjectRef = Pick<Project, 'id' | 'name' | 'color'>;

/**
 * [SPEC-UI-5] The Sessions list: À traiter, En cours, the groups of epic, Inactives and En sommeil, in columns
 * Session, Projet, Suivi and Activité. The « Projet » column only exists for a list that mixes several projects.
 */
export function SessionTable({
  sessions,
  now,
  showProject,
  onError,
}: {
  sessions: readonly Session[];
  now: number;
  showProject: boolean;
  onError: (message: string) => void;
}) {
  const { epics, projects } = useStore();
  const sections = useMemo(() => sessionSections(sessions, epics, now), [sessions, epics, now]);
  const projectOf = useMemo(() => {
    const byId = new Map<string, ProjectRef>(projects.map((project) => [project.id, project]));
    return (id: string): ProjectRef | undefined => byId.get(id);
  }, [projects]);
  const columns = showProject ? 4 : 3;
  const row = (session: Session, grouped = false) => (
    <SessionTableRow
      key={session.id}
      session={session}
      now={now}
      project={grouped ? undefined : projectOf(session.projectId)}
      grouped={grouped}
      showProjectColumn={showProject}
      onError={onError}
    />
  );
  const parts = visibleParts(sections);

  return (
    <div className="st-wrap">
      <table className="st-table">
        <caption className="sr-only">Sessions</caption>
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
            <th scope="col">Suivi</th>
            <th scope="col" className="st-th-activity">
              Activité
            </th>
          </tr>
        </thead>
        {parts.map((part) => (
          <tbody key={part.key} className={`st-part st-part-${part.key}`}>
            {part.key === 'epics' ? (
              sections.epics.map((group) => (
                <EpicGroup
                  key={JSON.stringify([group.projectId, group.epic.id])}
                  group={group}
                  columns={columns}
                  project={showProject ? projectOf(group.projectId) : undefined}
                  renderRow={(session) => row(session, true)}
                />
              ))
            ) : (
              <Fragment>
                <SectionHead
                  title={part.title}
                  count={part.sessions.length}
                  columns={columns}
                  tone={part.key === 'attention' ? 'attention' : undefined}
                >
                  {part.key === 'dormant' ? <PurgeButton sessions={part.sessions} now={now} onError={onError} /> : null}
                </SectionHead>
                {part.sessions.map((session) => row(session))}
              </Fragment>
            )}
          </tbody>
        ))}
      </table>
    </div>
  );
}

type Part =
  { key: 'attention' | 'running' | 'inactive' | 'dormant'; title: string; sessions: Session[] } | { key: 'epics' };

// The parts in the order of the spec; a part without session is not drawn.
function visibleParts(sections: SessionSections): Part[] {
  const parts: Part[] = [
    { key: 'attention', title: 'À traiter', sessions: sections.attention },
    { key: 'running', title: 'En cours', sessions: sections.running },
    { key: 'epics' },
    { key: 'inactive', title: 'Inactives', sessions: sections.inactive },
    { key: 'dormant', title: 'En sommeil', sessions: sections.dormant },
  ];
  return parts.filter((part) => (part.key === 'epics' ? sections.epics.length > 0 : part.sessions.length > 0));
}

function SectionHead({
  title,
  count,
  columns,
  tone,
  children,
}: {
  title: string;
  count: number;
  columns: number;
  tone?: 'attention';
  children?: ReactNode;
}) {
  return (
    <tr className="st-section">
      <th scope="colgroup" colSpan={columns}>
        <span className="st-section-line">
          <span className="st-section-title">{title}</span>
          <span className={`st-count${tone === 'attention' ? ' attention' : ''}`}>{count}</span>
          {children !== undefined && children !== null ? <span className="st-section-tools">{children}</span> : null}
        </span>
      </th>
    </tr>
  );
}

/**
 * « Purger » deletes the dormant sessions of the section that the server would delete too (not protected, no open
 * subtask). Each one goes through its own deletion, so that the sessions of epic groups, which another part of the
 * list shows, are never swept up by a project-wide purge.
 */
function PurgeButton({
  sessions,
  now,
  onError,
}: {
  sessions: readonly Session[];
  now: number;
  onError: (message: string) => void;
}) {
  const { deleteSession } = useStore();
  const doomed = purgeable(sessions, now);
  if (doomed.length === 0) return null;
  const onPurge = (): void => {
    void Promise.allSettled(doomed.map((session) => deleteSession(session.id))).then((results) => {
      const failed = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed.length === 0) return;
      const first = errorMessage(failed[0]?.reason, 'Suppression impossible');
      onError(
        `${plural(failed.length, 'session', 'sessions')} non supprimée${failed.length > 1 ? 's' : ''} : ${first}`,
      );
    });
  };
  return (
    <DelayedActionButton
      onAction={onPurge}
      title="Supprime les sessions en sommeil (inactives depuis plus d’une heure), ni protégées ni porteuses de sous-tâches non terminées"
    >
      Purger ({doomed.length})
    </DelayedActionButton>
  );
}

export function EpicGroup({
  group,
  columns,
  project,
  renderRow,
}: {
  group: EpicGroupModel;
  columns: number;
  project: ProjectRef | undefined;
  renderRow: (session: Session) => ReactNode;
}) {
  const { deleteEpicSessions } = useStore();
  // Suivi par les événements epic-run, comme dans le backlog.
  const { run } = useEpicRun(group.epic.id);
  const [actionError, setActionError] = useState<string | null>(null);
  const storageKey = `cerebro.sessionEpic.${JSON.stringify([parseMachine(window.location.hash), group.projectId, group.epic.id])}`;
  const [open, setOpen] = useStoredFlag(storageKey, () => epicGroupOpenByDefault(group.sessions), ['open', 'closed']);
  const { running, attention, questions, pendingFindings } = group.counters;
  const nextReview = group.sessions.find((session) => session.pendingFindings > 0);
  const deletable = group.sessions.filter((session) => !session.protected && session.openSubtasks === 0).length;
  const epicActive = run !== null && isActiveRun(run);
  const onDeleteSessions = (): void => {
    setActionError(null);
    void deleteEpicSessions(group.epic.id).catch((cause: unknown) =>
      setActionError(errorMessage(cause, 'Suppression impossible')),
    );
  };
  return (
    <>
      <tr className={`st-group${attention > 0 ? ' attention' : ''}`}>
        <td colSpan={columns}>
          <div className="st-group-line">
            <button
              type="button"
              className="st-group-toggle"
              aria-expanded={open}
              aria-label={`${open ? 'Replier' : 'Déplier'} les sessions de l’epic ${group.epic.title}`}
              onClick={() => setOpen(!open)}
            >
              <span className="st-chevron" aria-hidden="true">
                {open ? '▾' : '▸'}
              </span>
              <span className="epic-badge">Epic</span>
              <span className="st-group-title">{group.epic.title}</span>
            </button>
            <span className="st-group-counters">
              <span className="st-group-total">{plural(group.sessions.length, 'session')}</span>
              {running > 0 ? <span className="pill status running">{running} en cours</span> : null}
              {attention > 0 ? (
                <span
                  className={`pill status ${questions > 0 ? 'waiting' : 'idle'}`}
                  title={
                    questions > 0
                      ? `${plural(questions, 'session attend', 'sessions attendent')} une réponse ou une autorisation`
                      : 'Tours terminés ou findings à traiter'
                  }
                >
                  {attention} à traiter
                </span>
              ) : null}
            </span>
            <span className="st-group-tools">
              {project !== undefined ? <ProjectChip project={project} /> : null}
              {nextReview ? <FindingsLink sessionId={nextReview.id} count={pendingFindings} compact /> : null}
              {deletable > 0 ? (
                <DelayedActionButton
                  onAction={onDeleteSessions}
                  disabled={epicActive}
                  title={
                    epicActive
                      ? 'Epic en cours : arrêtez-le avant de supprimer ses sessions'
                      : 'Supprime les sessions de l’epic ni protégées ni porteuses de sous-tâches non terminées ; celles encore ouvertes seront arrêtées. Leurs copies de travail sans rien à conserver sont ensuite nettoyées.'
                  }
                >
                  Supprimer les sessions ({deletable})
                </DelayedActionButton>
              ) : null}
            </span>
          </div>
        </td>
      </tr>
      {actionError ? (
        <tr className="st-group-error">
          <td colSpan={columns}>
            <p className="form-error" role="alert">
              {actionError}
            </p>
          </td>
        </tr>
      ) : null}
      {open ? group.sessions.map((session) => renderRow(session)) : null}
    </>
  );
}
