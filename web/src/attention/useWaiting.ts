import { useMemo } from 'react';
import type { PendingIntegration } from '../../../shared/worktrees.ts';
import { scopeAnswers } from '../backlog/decision-signal.ts';
import { useIntegrations } from '../integrations/context.ts';
import { integrationsToSettle, workTitle } from '../integrations/integration-model.ts';
import type { PipelineState } from '../pipeline/usePipeline.ts';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { askedCount, ownerTasks, sessionAnswers, type OwnerTask, type SessionAnswers } from './owner-tasks.ts';

export interface Waiting {
  /** Integrations and updates of copies only the owner can lift ([SPEC-PL-7]). */
  held: PendingIntegration[];
  /** The same and those Cerebro is working on, which ask nothing and count for nothing: a row stays under the click. */
  rows: PendingIntegration[];
  tasks: OwnerTask[];
  /** The questions of the sub-task sessions, answered on the row of their session. */
  answers: SessionAnswers;
  /** The held integrations and everything the tasks ask: what « À traiter » counts besides the sessions. */
  count: number;
  /** What the tasks ask could not be read. */
  error: string | null;
  /** The view of the Pipeline is not read yet: an empty list does not say that nothing waits. */
  loading: boolean;
}

/**
 * [SPEC-UI-3] What waits for the owner besides the sessions, in the scope (`null`: every project). The panel « À
 * traiter », the bell and the tile of the home read it here, so they say the same number.
 */
export function useWaiting(projectId: string | null, pipeline: PipelineState): Waiting {
  const { sessions, questions, questionsError } = useStore();
  const { pending } = useIntegrations();
  const now = useNow();
  const { view, error, missing } = pipeline;
  const held = useMemo(() => integrationsToSettle(pending, projectId, now), [pending, projectId, now]);
  const rows = useMemo(
    () =>
      pending.filter(
        (entry) =>
          held.includes(entry) || ((projectId === null || entry.projectId === projectId) && workTitle(entry) !== null),
      ),
    [pending, held, projectId],
  );
  const asked = useMemo(() => scopeAnswers(view, questions, projectId), [view, questions, projectId]);
  const tasks = useMemo(() => ownerTasks(asked, sessions, pending), [asked, sessions, pending]);
  const answers = useMemo(() => sessionAnswers(asked.now, view?.columns.queue ?? []), [asked, view]);
  return {
    held,
    rows,
    tasks,
    answers,
    count: held.length + askedCount(tasks),
    // Without the view, the questions the store reads stand in for it.
    error: error ?? (view === null ? questionsError : null),
    loading: view === null && error === null && !missing,
  };
}
