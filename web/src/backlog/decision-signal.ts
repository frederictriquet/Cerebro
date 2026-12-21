import type { PendingQuestion } from '../../../shared/analysis.ts';

/**
 * [SPEC-PL-3] What waits for the owner's decision in the scope (`null`: every project): the questions of the analyses,
 * the actions and the confirmations. A question of a session is answered in its session and counts with the bell.
 * The most blocking come first, as the server sends them.
 */
export function decisionsToTake(questions: readonly PendingQuestion[], projectId: string | null): PendingQuestion[] {
  return questions.filter(
    (pending) =>
      pending.question.status === 'open' &&
      pending.question.kind !== 'session' &&
      (projectId === null || pending.projectId === projectId),
  );
}

export function decisionsLabel(count: number): string {
  return `${count} ${count > 1 ? 'décisions à prendre' : 'décision à prendre'}`;
}
