import { useIntegrations } from './context.ts';
import { copyWork, type CopyWork } from './integration-model.ts';

/** [SPEC-PL-7] What the status of the task `taskId` says of its copy; null when it says nothing. */
export function useConflictWork(taskId: string): CopyWork {
  return copyWork(useIntegrations().pending.find((entry) => entry.taskId === taskId));
}
