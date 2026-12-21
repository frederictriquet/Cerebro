// Partagé par le serveur (purge, server/sessions.ts) et l'interface (statut affiché, web/src/format.ts).

// Une session inactive ou terminée depuis plus d'une heure passe « en sommeil », signe qu'on n'en
// aura sans doute plus besoin : ce sont celles que la purge supprime.
export const DORMANT_AFTER_MS = 60 * 60_000;

/** Reason of the fallback idle state: the screen went quiet, nothing reported an end of turn. */
export const HEURISTIC_IDLE_REASON = 'Inactif (heuristique)';
/**
 * Reason given to a fallback idle state once an epic step is flagged as possibly stuck. Like the fallback reason,
 * it is provisional: an end of turn reported afterwards replaces it.
 */
export const UNCONFIRMED_IDLE_REASON =
  'Session inactive sans fin de tour signalée (dialogue de l’agent non reconnu ?) : vérifiez son terminal.';

/** [SPEC-AG-2] The agent reported the end of a turn: a screen gone quiet (the fallback idle state) proves nothing. */
export function reportsEndOfTurn(session: { status: string; attentionReason: string | null }): boolean {
  return (
    session.status === 'idle' &&
    session.attentionReason !== HEURISTIC_IDLE_REASON &&
    session.attentionReason !== UNCONFIRMED_IDLE_REASON
  );
}

export function isDormant(
  session: { status: string; updatedAt: number; pendingFindings?: number },
  now: number,
): boolean {
  return (
    !session.pendingFindings &&
    (session.status === 'idle' || session.status === 'exited') &&
    now - session.updatedAt >= DORMANT_AFTER_MS
  );
}
