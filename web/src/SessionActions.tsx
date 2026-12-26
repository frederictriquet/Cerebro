import { DelayedActionButton } from './DelayedActionButton.tsx';
import { ResumeIcon, StopIcon, TrashIcon } from './SessionIcons.tsx';
import { SESSION_PROTECTED_HINT } from './SessionProtection.tsx';
import { plural } from './format.ts';
import type { Session } from '../../shared/types.ts';
import { RELEASE_HINT, removedCopyNotice } from './WorktreeLabel.tsx';

/** Arrêter, Reprendre et Supprimer une session : mêmes conditions dans la liste et dans la vue session. */
export function SessionActions({
  session,
  emphasizeResume = false,
  icons = false,
  hideDelete = false,
  onKill,
  onResume,
  onDelete,
}: {
  session: Session;
  emphasizeResume?: boolean;
  // Pictos de l'en-tête de session (à côté de l'épingle et du cadenas) au lieu des boutons à libellé.
  icons?: boolean;
  // Session header: deletion is in its menu « … », with its words ([SPEC-UI-5]).
  hideDelete?: boolean;
  onKill: () => void;
  onResume: () => void;
  onDelete: () => void;
}) {
  const isolated = session.worktree !== null && !session.worktree.removed;
  const killTitle = isolated ? `Arrête la conversation. ${RELEASE_HINT}` : undefined;
  const resumeTitle = removedCopyNotice(session.worktree) ?? undefined;
  const canResume = session.status === 'exited' && session.agentSessionId;
  const deleteBlocked = deletionBlock(session);
  return (
    <>
      {session.status !== 'exited' ? (
        icons ? (
          <button
            type="button"
            className="icon-btn"
            aria-label="Arrêter"
            title={killTitle ? `Arrêter. ${killTitle}` : 'Arrêter la conversation'}
            onClick={onKill}
          >
            <StopIcon />
          </button>
        ) : (
          <button type="button" className="btn" title={killTitle} onClick={onKill}>
            Arrêter
          </button>
        )
      ) : null}
      {canResume ? (
        icons ? (
          <button
            type="button"
            className={emphasizeResume ? 'icon-btn active' : 'icon-btn'}
            aria-label="Reprendre"
            title={resumeTitle ? `Reprendre. ${resumeTitle}` : 'Reprendre la conversation'}
            onClick={onResume}
          >
            <ResumeIcon />
          </button>
        ) : (
          <button
            type="button"
            className={emphasizeResume ? 'btn primary' : 'btn'}
            title={resumeTitle}
            onClick={onResume}
          >
            Reprendre
          </button>
        )
      ) : null}
      {/* Clé : changer de session pendant un délai de suppression ne reporte pas le compte à rebours
          sur la nouvelle ; la suppression demandée part quand même à l'échéance. */}
      {hideDelete ? null : (
        <DelayedActionButton
          key={session.id}
          className={icons ? 'icon-btn danger' : undefined}
          iconLabel={icons ? 'Supprimer' : undefined}
          disabled={deleteBlocked !== null}
          title={deleteBlocked ?? (icons ? 'Supprimer la conversation' : undefined)}
          onAction={onDelete}
        >
          {icons ? <TrashIcon /> : 'Supprimer'}
        </DelayedActionButton>
      )}
    </>
  );
}

/** Why the session cannot be deleted, null when it can. Même refus que le serveur : protection, puis sous-tâches à faire, en cours ou bloquées. */
export function deletionBlock(session: Session): string | null {
  if (session.protected) return SESSION_PROTECTED_HINT;
  return session.openSubtasks > 0 ? openSubtasksHint(session.openSubtasks) : null;
}

/** What deleting the session does to its process and to its isolated copy. */
export function deletionHint(session: Session): string {
  const effect = session.status === 'exited' ? 'Supprime la conversation' : 'Arrête puis supprime la conversation';
  return session.worktree !== null && !session.worktree.removed
    ? `${effect}. Sa copie de travail est nettoyée si elle ne contient rien à conserver ; sinon elle reste dans l’inventaire des copies de travail.`
    : effect;
}

export function openSubtasksHint(count: number): string {
  return `${plural(count, 'sous-tâche non terminée', 'sous-tâches non terminées')}. Passez-${count > 1 ? 'les' : 'la'} à « Terminée » ou « Annulée » avant de supprimer la session.`;
}
