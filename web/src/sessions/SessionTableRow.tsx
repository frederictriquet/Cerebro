import type { CSSProperties } from 'react';
import { AgentLogo } from '../AgentLabel.tsx';
import { attentionHeadline, attentionKind } from '../attention-items.ts';
import { FindingsLink } from '../FindingsLink.tsx';
import { PinIcon } from '../PinIcon.tsx';
import { SessionActions } from '../SessionActions.tsx';
import { SessionProtection } from '../SessionProtection.tsx';
import { StatusDot } from '../StatusDot.tsx';
import { useHoverPreview } from '../ScreenPreview.tsx';
import { WorktreeLabel } from '../WorktreeLabel.tsx';
import {
  AGENT_LABEL,
  displayStatus,
  errorMessage,
  plural,
  relativeTime,
  sessionTitle,
  STATUS_LABEL,
} from '../format.ts';
import { go, href } from '../route.ts';
import { groupedSessionTitle } from '../session-groups.ts';
import { useStore } from '../store.tsx';
import type { Project, Session } from '../../../shared/types.ts';
import { sessionSuivi, shortRelativeTime, suiviLabel, suiviProgress } from './model.ts';

/** Project of a row: its color and name, linking to the home of that project. */
export function ProjectChip({ project }: { project: Pick<Project, 'id' | 'name' | 'color'> }) {
  return (
    <a
      className="st-project"
      href={href(`#/p/${project.id}`)}
      title={project.name}
      style={project.color ? ({ '--project-color': project.color } as CSSProperties) : undefined}
    >
      {project.color ? <span className="st-project-dot" aria-hidden="true" /> : null}
      <span className="st-project-name">{project.name}</span>
    </a>
  );
}

/** « Suivi » cell: a bar of the subtasks done and their count, a dash when the session has none. */
export function SuiviCell({ session }: { session: Pick<Session, 'subtasks' | 'openSubtasks'> }) {
  const suivi = sessionSuivi(session);
  const progress = suiviProgress(suivi);
  const label = suiviLabel(suivi);
  const title =
    suivi.kind === 'ratio'
      ? `${plural(suivi.done, 'sous-tâche terminée', 'sous-tâches terminées')} sur ${suivi.total} (hors annulées)`
      : suivi.kind === 'open'
        ? `${plural(suivi.open, 'sous-tâche non terminée', 'sous-tâches non terminées')}`
        : 'Aucune sous-tâche';
  return (
    <span className={`st-suivi${suivi.kind === 'none' ? ' empty' : ''}`} title={title}>
      {progress !== null ? (
        <span className="st-bar" aria-hidden="true">
          <i className={progress >= 1 ? 'done' : undefined} style={{ width: `${Math.round(progress * 100)}%` }} />
        </span>
      ) : null}
      <span className="st-suivi-label">{label}</span>
    </span>
  );
}

/**
 * [SPEC-UI-5] One session of the Sessions list: status, title, what it waits for, its Suivi and its activity. The
 * actions (answer keys, stop, resume, delete, protect) show while the row is hovered or holds the focus; the screen of
 * a session that waits opens in a window under the row.
 */
export function SessionTableRow({
  session,
  now,
  project,
  grouped = false,
  showProjectColumn,
  onError,
}: {
  session: Session;
  now: number;
  // Project shown in the « Projet » column; undefined for a row of an epic group (the header of the group carries it).
  project?: Pick<Project, 'id' | 'name' | 'color'>;
  grouped?: boolean;
  showProjectColumn: boolean;
  onError: (message: string) => void;
}) {
  const { killSession, resumeSession, deleteSession, sendSessionInput, markSeen } = useStore();
  const reportError =
    (fallback: string) =>
    (cause: unknown): void => {
      onError(errorMessage(cause, fallback));
    };
  const kind = attentionKind(session);
  const waiting = session.status === 'waiting';
  const shown = displayStatus(session, now);
  const preview = useHoverPreview(session.id, waiting);
  const headline = attentionHeadline(session);
  const className = ['st-row', kind !== null ? `attention ${waiting ? 'waiting' : kind}` : '', grouped ? 'grouped' : '']
    .filter(Boolean)
    .join(' ');
  const onInput = (data: string): void => {
    void sendSessionInput(session.id, data).catch(reportError('Envoi impossible'));
  };
  const fullTime = relativeTime(session.updatedAt, now);

  return (
    <tr className={className} {...preview.handlers}>
      <td className="st-session" ref={preview.anchorRef}>
        <div className="st-line">
          <a className="st-title" href={href(`#/s/${session.id}`)}>
            <StatusDot status={shown} title={STATUS_LABEL[shown]} />
            <span className="st-title-text">
              {grouped ? groupedSessionTitle(session) : sessionTitle(session.title)}
            </span>
          </a>
          {session.protected ? (
            <span className="st-flag" title="Session protégée contre la suppression et la purge">
              <LockMark />
              <span className="sr-only">Protégée</span>
            </span>
          ) : null}
          {session.pinned ? (
            <span className="st-flag" title="Session épinglée dans son projet">
              <PinIcon filled />
              <span className="sr-only">Épinglée</span>
            </span>
          ) : null}
          <span className="st-agent" title={AGENT_LABEL[session.agent]}>
            <AgentLogo agent={session.agent} />
            <span className="sr-only">{AGENT_LABEL[session.agent]}</span>
          </span>
          <WorktreeLabel worktree={session.worktree} />
          {headline !== null ? <span className="st-reason">{headline}</span> : null}
          <FindingsLink sessionId={session.id} count={session.pendingFindings} compact />
        </div>
      </td>
      {showProjectColumn ? (
        <td className="st-project-cell">{project !== undefined ? <ProjectChip project={project} /> : null}</td>
      ) : null}
      <td className="st-suivi-cell">
        <SuiviCell session={session} />
      </td>
      <td className="st-activity">
        <time className="st-time" dateTime={new Date(session.updatedAt).toISOString()} title={fullTime}>
          {shortRelativeTime(session.updatedAt, now)}
        </time>
        <div className="st-actions">
          {waiting ? (
            <>
              <button type="button" className="btn" title="Envoyer Entrée à la session" onClick={() => onInput('\r')}>
                Entrée
              </button>
              <button type="button" className="btn" title="Envoyer Échap à la session" onClick={() => onInput('\x1b')}>
                Échap
              </button>
            </>
          ) : null}
          {session.attention && !waiting ? (
            <button
              type="button"
              className="btn"
              title="Acquitter le tour terminé sans ouvrir la session"
              onClick={() => void markSeen(session.id).catch(reportError('Acquittement impossible'))}
            >
              Marquer comme lu
            </button>
          ) : null}
          <SessionActions
            session={session}
            icons
            onKill={() => void killSession(session.id).catch(reportError('Arrêt impossible'))}
            onResume={() =>
              void resumeSession(session.id)
                .then((live) => go(`#/s/${live.id}`))
                .catch(reportError('Reprise impossible'))
            }
            onDelete={() => void deleteSession(session.id).catch(reportError('Suppression impossible'))}
          />
          <SessionProtection session={session} onError={onError} />
        </div>
        {preview.popover}
      </td>
    </tr>
  );
}

function LockMark() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5" y="10" width="14" height="11" rx="2" />
      <path d="M8 10V6a4 4 0 0 1 8 0v4" />
    </svg>
  );
}
