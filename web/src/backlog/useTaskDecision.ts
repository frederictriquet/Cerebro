import { useEffect, useState } from 'react';
import type { TaskEvent } from '../../../shared/analysis.ts';
import type { TaskDecision } from '../../../shared/task-decision.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import { loadDecision, loadHistory } from './decision-api.ts';

export interface DecisionState {
  decision: TaskDecision | null;
  events: TaskEvent[];
  /** Why the decision could not be read; the inspector says it and offers to try again. */
  error: string | null;
  retry: () => void;
}

/**
 * [SPEC-PL-12] The analyses, sub-tasks, questions and history of a task, read again at each `{type:'pipeline'}` event
 * (an analysis ended, a question was answered) and when the owner asks again after a failure. `enabled` false: a task
 * with nothing to analyse (finished, a command) reads nothing.
 */
export function useTaskDecision(taskId: string, enabled = true): DecisionState {
  const { pipelineVersion } = useStore();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Omit<DecisionState, 'retry'>>({ decision: null, events: [], error: null });
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    Promise.all([loadDecision(taskId), loadHistory(taskId)]).then(
      ([decision, events]) => {
        if (live) setState({ decision, events, error: null });
      },
      (cause: unknown) => {
        if (live)
          setState((previous) => ({ ...previous, error: errorMessage(cause, 'Lecture de l’analyse impossible') }));
      },
    );
    return () => {
      live = false;
    };
  }, [taskId, pipelineVersion, attempt, enabled]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}
