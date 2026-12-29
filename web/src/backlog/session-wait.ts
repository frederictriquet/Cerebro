import { idleStepReason, stoppedByError } from '../../../shared/sessions.ts';
import type { Session, Task } from '../../../shared/types.ts';
import { attentionQuote } from '../attention-items.ts';

/** What the head of a task says while its session is stopped: whom it waits for, why, and what gets it going again. */
export interface SessionWait {
  title: string;
  reason: string | null;
  hint?: string;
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

/**
 * [SPEC-PL-7] The session of a task under way stopped before the end of its work: an error cut its turn, or its sub-task is
 * still open although nobody works on it. A task whose work is finished is not one: it waits for its validation.
 */
export function sessionStopped(task: Task, session: Session | undefined): boolean {
  if (task.status !== 'started' || session === undefined) return false;
  if (session.status !== 'idle' && session.status !== 'exited') return false;
  return stoppedByError(session) || (session.subtaskId !== null && (task.triage?.subtasksRunning ?? 0) > 0);
}

/** [SPEC-PL-10] What the head of the task says of a session that stopped before the end; null when it did not. */
export function sessionStop(task: Task, session: Session | undefined): SessionWait | null {
  if (session === undefined || !sessionStopped(task, session)) return null;
  const title = 'La session s’est arrêtée avant la fin';
  return session.status === 'idle'
    ? { title, reason: idleStepReason(session), hint: 'Pour qu’elle reprenne, ouvre-la et écris « continue ».' }
    : { title, reason: session.attentionReason, hint: 'Elle est fermée : « Relancer » est sur sa carte du Pipeline.' };
}
