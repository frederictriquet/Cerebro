import type { Session } from '../../shared/types.ts';

/** Ton d'une session qui demande l'attention : question en attente ou simple inactivité. */
export function attentionTone(session: Session): 'waiting' | 'idle' {
  return session.status === 'waiting' ? 'waiting' : 'idle';
}
