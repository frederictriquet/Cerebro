import type { Session } from '../../shared/types.ts';
import { needsAttention } from './format.ts';

// [SPEC-UI-3] What stops a session, as the « À traiter » panel and the Sessions list say it. A session that stops for
// several reasons is one item, named by its most urgent reason.

/**
 * - `permission`: the agent asks to run a tool (Accepter / Refuser).
 * - `question`: the agent asks a question, or a prompt the screen shows waits for a key.
 * - `turn`: a turn ended and its alert is not read yet.
 * - `findings`: a review left findings to import and nothing else stops the session.
 */
export type AttentionKind = 'permission' | 'question' | 'turn' | 'findings';

export function attentionKind(session: Session): AttentionKind | null {
  if (session.status === 'waiting') return session.attentionDetail?.kind === 'permission' ? 'permission' : 'question';
  if (session.attention) return 'turn';
  if (session.pendingFindings > 0) return 'findings';
  return null;
}

/** Where a kind stands in the panel: what blocks the agent comes first ([SPEC-UI-3]). */
export function isBlocking(kind: AttentionKind): boolean {
  return kind === 'permission' || kind === 'question';
}

const FIRST_LINE = /^[^\n]*/;

/** One short line saying what the session waits for, or null when nothing stops it. */
export function attentionHeadline(session: Session): string | null {
  const kind = attentionKind(session);
  if (kind === null) return null;
  const detail = session.attentionDetail;
  if (kind === 'permission') {
    const tool = detail?.kind === 'permission' ? detail.tool : null;
    return tool ? `Autorisation demandée : ${tool}` : 'Autorisation demandée';
  }
  if (kind === 'question') {
    const first = detail?.kind === 'questions' ? detail.questions[0]?.question : undefined;
    if (first !== undefined && first.trim() !== '') return `Question : ${FIRST_LINE.exec(first.trim())?.[0] ?? ''}`;
    return session.attentionReason ?? 'Attend une réponse';
  }
  if (kind === 'turn') return session.attentionReason ?? 'Tour terminé';
  return null;
}

/** Sessions the bell counts, with the reason of each: the same set as `attentionCounts`. */
export function attentionItems(sessions: readonly Session[]): { session: Session; kind: AttentionKind }[] {
  const items: { session: Session; kind: AttentionKind }[] = [];
  for (const session of sessions) {
    if (!needsAttention(session)) continue;
    const kind = attentionKind(session);
    if (kind !== null) items.push({ session, kind });
  }
  return items;
}
