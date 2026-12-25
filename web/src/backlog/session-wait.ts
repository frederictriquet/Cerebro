import type { Session } from '../../../shared/types.ts';
import { attentionQuote } from '../attention-items.ts';

/** What the head of a task says while its session is stopped: whom it waits for, and why. */
export interface SessionWait {
  title: string;
  reason: string | null;
}

// An agent without a permission hook (agy) only gives the text of its notification: « … needs tool confirmation ».
const PERMISSION_REASON = /permission|confirmation|autorisation/i;

/** [SPEC-PL-10] Null unless the session is stopped on a permission or a question that only its owner can answer. */
export function sessionWait(session: Session | undefined): SessionWait | null {
  if (session === undefined || session.status !== 'waiting') return null;
  const detail = session.attentionDetail;
  const reason = session.attentionReason ?? '';
  const permission =
    detail?.kind === 'permission' ||
    (detail?.kind !== 'questions' && !reason.startsWith('Question') && PERMISSION_REASON.test(reason));
  const kind = detail?.kind === 'permission' ? 'permission' : 'question';
  const quote = detail || reason !== '' ? attentionQuote({ session, kind, run: null, since: session.updatedAt }) : null;
  return {
    title: permission ? 'La session attend ton autorisation' : 'La session attend ta réponse',
    reason: quote?.text ?? null,
  };
}
