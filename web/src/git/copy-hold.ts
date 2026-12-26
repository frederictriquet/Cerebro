import type { CopyTaskRun, PendingIntegration, WorktreeView } from '../../../shared/worktrees.ts';
import { sessionTitle } from '../format.ts';
import { blockLine, holdLine, holdOf, type Hold, type HoldLine } from '../integrations/integration-model.ts';
import { finished, removalBlockers } from '../worktrees/model.ts';
import { copyAtWork, operationNotice } from './copies.ts';

export interface CopyHold {
  copy: WorktreeView;
  run: CopyTaskRun | null;
  since: number | null;
  /** What the block shows when it is not about an integration that waits. */
  hold?: Hold;
  /** The row keeps its own button: the block only says what went wrong. */
  keepsAction: boolean;
}

/** The sessions still open in a finished copy, then whatever else keeps it from being removed. */
function removalLines(view: WorktreeView): HoldLine[] {
  const ofSessions = new Set(view.activeSessions.map(({ title, status }) => `Session ${title} (${status}).`));
  return [
    ...view.activeSessions.map((session) =>
      holdLine(
        `open-${session.id}`,
        `« ${sessionTitle(session.title)} » est encore ouverte : la copie ne peut pas être retirée.`,
        {
          action: {
            kind: 'end-session',
            label: 'Terminer la session',
            title: 'Arrête la session, dont la conversation reste dans Cerebro ; la copie peut ensuite être retirée',
            sessionId: session.id,
          },
          passing: true,
        },
      ),
    ),
    ...removalBlockers(view)
      .filter((reason) => !ofSessions.has(reason))
      .map((reason, index) =>
        holdLine(`removal-${index}`, reason, {
          action: { kind: 'refresh', label: 'Vérifier à nouveau', title: 'Relire l’état de la copie' },
          passing: true,
        }),
      ),
  ];
}

/** [SPEC-UI-8] What stops a copy besides an integration that waits, each reason with the button that lifts it. */
function standing(view: WorktreeView): { lines: HoldLine[]; keepsAction: boolean } | null {
  const alone = (line: HoldLine) => ({ lines: [line], keepsAction: true });
  if (view.error)
    return alone(
      holdLine('error', `La copie n’a pas pu être lue : ${view.error}`, {
        action: { kind: 'refresh', label: 'Réessayer', title: 'Relire l’état de la copie' },
      }),
    );
  if (view.taskRun?.status === 'failed')
    return alone(
      holdLine('failed', `La tâche s’est arrêtée. ${view.taskRun.reason ?? 'Aucune raison n’a été donnée.'}`, {
        action: {
          kind: 'retry',
          label: 'Relancer',
          title: 'Une nouvelle session reprend la sous-tâche dans la même copie',
        },
        abandon: {
          label: 'Annuler l’exécution',
          title: 'Les sous-tâches restantes sont annulées ; la copie est gardée',
          operation: null,
        },
      }),
    );
  if (copyAtWork(view) !== null || view.operation?.status === 'running') return null;
  const notice = operationNotice(view);
  if (notice?.tone === 'error') return alone(holdLine('operation', notice.text));
  if (finished(view)) {
    const lines = removalLines(view);
    return lines.length === 0 ? null : { lines, keepsAction: false };
  }
  // No target to compare the copy with: nothing else can be said of it.
  if (!view.dirty && !view.mergeInProgress && view.ahead === null) {
    const lines = (view.integrationBlocks ?? []).flatMap((block, index) =>
      block.kind === 'other' ? (blockLine(block, index, view, false) ?? []) : [],
    );
    return lines.length === 0 ? null : { lines, keepsAction: true };
  }
  return null;
}

/**
 * [SPEC-UI-8] What the block under the row of a copy shows, from the fresher of the inventory and the list of the
 * integrations that wait; null when nothing stops it: the row then offers its next action itself.
 */
export function copyHold(view: WorktreeView, pending: readonly PendingIntegration[]): CopyHold | null {
  const entry = pending.find((candidate) => candidate.copy?.id === view.id);
  const copy = entry?.copy ?? view;
  const run = entry?.run ?? view.taskRun ?? null;
  const since = entry?.since ?? null;
  const hold = copy.error ? null : holdOf(copy, run);
  // Without a reason left, the block still says what the last attempt answered.
  if (hold !== null && (hold.lines.length > 0 || (run !== null && run.reason !== null)))
    return { copy, run, since, keepsAction: false };
  const other = standing(copy);
  return other === null
    ? null
    : { copy, run, since, hold: { lines: other.lines, note: null, validate: false }, keepsAction: other.keepsAction };
}
