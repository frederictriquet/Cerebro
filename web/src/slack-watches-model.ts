import type { SlackWatchInfo, SlackWatchList } from '../../shared/machine.ts';
import type { Session } from '../../shared/types.ts';

/** What the machine served for the Slack watches, and the error of the reading that failed. */
export interface SlackWatchReading {
  list: SlackWatchList | null;
  error: string | null;
}

/**
 * Surveillances de `sessions` et sessions en cours qui peuvent en recevoir (jeton utilisateur présent). `visible` :
 * le panneau a quelque chose à montrer (une surveillance, une session où en ajouter une, ou une erreur).
 */
export function slackWatchSummary(
  { list, error }: SlackWatchReading,
  sessions: readonly Session[],
): { shown: SlackWatchInfo[]; running: Session[]; visible: boolean } {
  const ids = new Set(sessions.map((session) => session.id));
  const shown = (list?.watches ?? []).filter((watch) => ids.has(watch.sessionId));
  const running = list?.enabled ? sessions.filter((session) => session.status !== 'exited') : [];
  return { shown, running, visible: shown.length > 0 || running.length > 0 || error !== null };
}

/**
 * [SPEC-UI-7] What the Topics space says in place of the Slack panel, which draws nothing without a watch, a running
 * session or an error: the reading in progress, Slack not connected, or no thread watched. Null when the panel shows.
 */
export function slackSectionNote(reading: SlackWatchReading, visible: boolean): string | null {
  if (visible) return null;
  if (reading.list === null) return 'Lecture des surveillances…';
  if (!reading.list.enabled) {
    return 'Slack n’est pas connecté sur cette machine (jeton utilisateur absent) : aucun fil ne peut être surveillé.';
  }
  return 'Aucun fil Slack surveillé : une session en ajoute avec « cerebro-slack-watch ».';
}
