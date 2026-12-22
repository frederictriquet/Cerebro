// Saisie dans une session depuis Slack ou l'interface web : texte tapé, réponse aux questions de l'agent.
import { markComposed } from './composed-texts.ts';
import type { AgentQuestion } from './questions.ts';
import type { SessionManager } from './sessions.ts';

export function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * [SPEC-TP-5] `text` with the news of the topics the session follows in front, on one line like the rest, for the agents
 * whose hook cannot add them (Claude's hook does, `promptNews` gives nothing for it). `commit` moves the session on and
 * is called once the text is written. `max`: the characters the news may hold.
 */
export function withNews(
  sessions: SessionManager,
  sessionId: string,
  text: string,
  max?: number,
): { typed: string; commit: () => void } {
  const news = sessions.promptNews?.(sessionId, max) ?? null;
  if (news === null) return { typed: text, commit: () => {} };
  return { typed: `${news.text.replace(/\s*\n+\s*/g, ' ')} ${text}`, commit: news.commit };
}

/** Types `text` then Enter into a session; an open question dialog is dismissed (Esc) first. */
export async function typeIntoSession(
  sessions: SessionManager,
  sessionId: string,
  text: string,
  dismissDialog = false,
): Promise<boolean> {
  if (dismissDialog) {
    if (!sessions.writeInput(sessionId, '\x1b')) return false;
    sessions.setPendingQuestions(sessionId, null);
    await delay(800);
  }
  // The session is moved on only once the text is written.
  const { typed, commit } = withNews(sessions, sessionId, text);
  // [SPEC-TP-2] Not a prompt of the user: the hook of the agent will report it, the topics must not collect it.
  markComposed(sessionId, typed);
  if (!sessions.writeInput(sessionId, typed)) return false;
  commit();
  await delay(150);
  return sessions.writeInput(sessionId, '\r');
}

export function sameQuestions(left: AgentQuestion[] | null, right: AgentQuestion[]): boolean {
  return left === right || (left !== null && JSON.stringify(left) === JSON.stringify(right));
}

/**
 * Le dialogue est fermé (Échap) et la réponse tapée comme prochain message : piloter touche par touche un
 * dialogue à plusieurs onglets casserait dès que sa disposition change. `asked` : les questions auxquelles
 * la réponse se rapporte ; si elles ne sont plus affichées (répondues ou fermées entre-temps), la réponse
 * devient un message ordinaire.
 */
export function answerQuestions(
  sessions: SessionManager,
  sessionId: string,
  asked: AgentQuestion[],
  answer: string,
  origin: string,
): Promise<boolean> {
  const dialogOpen = sameQuestions(sessions.pendingQuestions(sessionId), asked);
  const prefix = dialogOpen
    ? `[Réponse ${origin} à tes questions, le dialogue a été fermé]`
    : `[Réponse ${origin} à tes questions]`;
  return typeIntoSession(sessions, sessionId, `${prefix} ${answer.replace(/\s*\n+\s*/g, ' ')}`, dialogOpen);
}
