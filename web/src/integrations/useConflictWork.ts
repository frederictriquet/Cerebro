import { useIntegrations } from './context.ts';
import { conflictWork } from './integration-model.ts';

/** [SPEC-PL-7] What the session resolving the conflicts of the copy of the task `taskId` is doing; null without one. */
export function useConflictWork(taskId: string): ReturnType<typeof conflictWork> {
  return conflictWork(useIntegrations().pending.find((entry) => entry.taskId === taskId)?.copy);
}
