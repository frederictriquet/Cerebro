import type { CopyTaskRun, PendingIntegration, WorktreeView } from '../../../shared/worktrees.ts';
import { holdOf } from '../integrations/integration-model.ts';

export interface CopyHold {
  copy: WorktreeView;
  run: CopyTaskRun | null;
  since: number | null;
}

/**
 * [SPEC-UI-8] What the block « Intégration » of a copy shows, from the fresher of the inventory and the list of the
 * integrations that wait; null when nothing holds it: the row then offers « Valider » or « Intégrer » itself.
 */
export function copyHold(view: WorktreeView, pending: readonly PendingIntegration[]): CopyHold | null {
  const entry = pending.find((candidate) => candidate.copy?.id === view.id);
  const copy = entry?.copy ?? view;
  const run = entry?.run ?? view.taskRun ?? null;
  const hold = holdOf(copy, run);
  return hold === null || hold.lines.length === 0 ? null : { copy, run, since: entry?.since ?? null };
}
