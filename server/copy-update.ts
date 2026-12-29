import { idleStepReason, reportsEndOfTurn } from '../shared/sessions.ts';
import type { Session } from '../shared/types.ts';
import type { CopyUpdateHold, CopyUpdateState } from '../shared/worktrees.ts';

/** What the run says while its copy receives the commits of its target. */
export const COPY_UPDATING = 'Mise à jour de la copie en cours : la sous-tâche partira ensuite.';

/**
 * [SPEC-PL-7] What the list of the integrations and the Pipeline both say of the update that holds a sub-task. Null when
 * nothing holds it: an interrupted update is taken up by the next launch, in the queue. `reason`: that of the run.
 */
export function copyUpdateState(
  hold: CopyUpdateHold | null,
  reason: string | null,
  sessionOf: (id: string) => Session | null,
): CopyUpdateState | null {
  if (hold === null || hold.status === 'interrupted') return null;
  if (hold.status === 'running') return { state: 'updating', reason: reason ?? COPY_UPDATING };
  if (hold.status === 'blocked')
    return {
      state: hold.kind === 'busy' ? 'waiting' : 'blocked',
      kind: hold.kind,
      reason: reason ?? 'La copie de la tâche n’a pas pu être mise à jour.',
    };
  const { resolution } = hold;
  if (resolution === undefined)
    return { state: 'waiting', reason: reason ?? 'La mise à jour de la copie attend la résolution de ses conflits.' };
  if (resolution.status === 'launching') return { state: 'resolving', reason: 'Conflits en cours de résolution' };
  if (resolution.status === 'failed')
    return {
      state: 'owner',
      reason: `À toi : ${reason ?? 'La session de résolution des conflits n’a pas pu être lancée.'}`,
    };
  const session = sessionOf(resolution.sessionId);
  if (session === null || session.status === 'exited')
    return {
      state: 'owner',
      // The screens add what is left in conflict, or how to finish.
      reason: 'À toi : la session qui résolvait les conflits est fermée.',
    };
  const sessionId = session.id;
  if (session.status === 'waiting')
    return {
      state: 'owner',
      reason: `À toi : « ${session.title} » attend ta réponse pour résoudre les conflits.`,
      sessionId,
    };
  if (session.status !== 'idle') return { state: 'resolving', reason: 'Conflits en cours de résolution', sessionId };
  // Whether conflicts are left is only known by reading the copy: the end of the turn is all this says.
  return {
    state: 'owner',
    reason: reportsEndOfTurn(session)
      ? 'À toi : relis la résolution des conflits, puis termine la mise à jour.'
      : `À toi : la session qui résout les conflits s’est arrêtée (${idleStepReason(session)}). Vérifie son travail, puis termine la mise à jour.`,
    sessionId,
  };
}
