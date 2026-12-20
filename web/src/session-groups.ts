import { sessionTitle } from './format.ts';
import type { Epic, Session, SessionEpic } from '../../shared/types.ts';

// Only the epic stored on the session counts: a session that claimed backlog tasks (cerebro-backlog --claim)
// stays a standalone session, even when those tasks belong to an epic.
export function sessionEpic(session: Session, epics: readonly Epic[]): SessionEpic | null {
  const origin = session.epic;
  if (!origin) return null;
  const current = epics.find((epic) => epic.id === origin.id && epic.projectId === session.projectId);
  return { id: origin.id, title: current?.title ?? origin.title };
}

export function groupedSessionTitle(session: Session): string {
  const title = sessionTitle(session.title);
  // Le nom de l'epic est déjà dans l'en-tête. Ne raccourcir que les titres générés.
  return session.prompt.startsWith('[CEREBRO_EPIC_STEP ')
    ? title.replace(/^Epic « .* » · (?=(?:étape \d+\/\d+ :|session commune$))/, '')
    : title;
}
