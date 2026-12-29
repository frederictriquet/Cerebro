import { isLater, type PendingQuestion } from '../../../shared/analysis.ts';
import { ownerAnswers, type OwnerAnswers, type PipelineView } from '../../../shared/pipeline.ts';

/**
 * [SPEC-PL-3] What the owner can settle now in the scope (`null`: every project), for the screens that do not read the
 * Pipeline (the phone, the Carte): the questions of the analyses, the actions whose turn has come and the confirmations.
 * A question of a session is answered in its session there. The most blocking come first, as the server sends them.
 */
export function decisionsToTake(questions: readonly PendingQuestion[], projectId: string | null): PendingQuestion[] {
  return questions.filter(
    (pending) =>
      pending.question.status === 'open' &&
      pending.question.kind !== 'session' &&
      !isLater(pending) &&
      (projectId === null || pending.projectId === projectId),
  );
}

/**
 * [SPEC-PL-10] « Attend ta réponse » of the scope: what the column of the Pipeline holds; only the questions while its
 * view is not read, or on a machine that has none.
 */
export function scopeAnswers(
  view: PipelineView | null,
  questions: readonly PendingQuestion[],
  projectId: string | null,
): OwnerAnswers {
  return view === null
    ? ownerAnswers([], decisionsToTake(questions, projectId))
    : ownerAnswers(view.columns.answer, view.decisions);
}

/** « attend ta réponse » said of `count` things. */
export const awaitsAnswer = (count: number): string => (count > 1 ? 'attendent ta réponse' : 'attend ta réponse');
