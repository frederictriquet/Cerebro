import { useState } from 'react';
import type { Task } from '../../../shared/types.ts';
import type { CopyRunWork, CopyTaskRun, WorktreeView } from '../../../shared/worktrees.ts';
import { ActivityStatus } from '../ActivityStatus.tsx';
import { useAsyncAction } from '../async-action.ts';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { cancelRun, retryRun } from '../pipeline/pipeline-api.ts';
import { useNow } from '../polling.tsx';
import { href, scopeHash } from '../route.ts';
import {
  endSession,
  finishUpdate,
  resolveConflicts,
  resolveWithSession,
  retryUpdate,
  settleOperation,
  validateIntegration,
} from './integration-api.ts';
import { failedLine, holdOf, type Hold, type HoldAction, type HoldLine } from './integration-model.ts';
import { useIntegrations } from './context.ts';
import './integrations.css';

const RETRY_UPDATE: HoldAction = {
  kind: 'retry-update',
  label: 'Réessayer',
  title: 'Refait aussitôt la mise à jour de la copie',
};

/**
 * [SPEC-PL-7] [SPEC-UI-8] What holds the integration of a copy now, one line per reason with the button that lifts it,
 * and « Valider »; or what holds the update of the copy between two sub-tasks, without « Valider ». The same block in the Git space, the Pipeline, the inspector of a task and « À traiter ».
 */
export function IntegrationHold({
  copy,
  run,
  since = null,
  hold: given,
  onDone,
  onNavigate,
  onInspect,
}: {
  copy: WorktreeView | null;
  /** The run of the task of the copy; null for the copy of a plain conversation. */
  run: CopyTaskRun | null;
  since?: number | null;
  /** What to show instead of the reasons of the integration: another thing stops the copy. */
  hold?: Hold;
  /** After an action: the screen reads again what it shows besides this block. */
  onDone?: () => void;
  onNavigate?: () => void;
  /** Opens the detail of the copy on this screen; without it the button leads to the Git space. */
  onInspect?: () => void;
}) {
  const { refresh, begin, commit, removeStarting } = useIntegrations();
  const now = useNow();
  const [doing, setDoing] = useState<string | null>(null);
  const hold = given ?? holdOf(copy, run, since === null ? null : { since, now });
  const {
    run: perform,
    busy,
    error,
  } = useAsyncAction(async (label: string, work: () => Promise<void>) => {
    setDoing(label);
    try {
      await work();
    } finally {
      // Read again after a failure too: half of the work may be done, or the reason may have changed.
      await refresh();
      onDone?.();
    }
  });
  if (hold === null) return null;
  /** An action that lasts: the block, and the row around it, say what is being done instead of what held the copy. */
  const during = (step: CopyRunWork['step'], label: string, work: () => Promise<void>): void => {
    const end = run === null ? null : begin(run.id, step);
    void perform(label, work).finally(() => end?.());
  };

  const validate = async (): Promise<void> => {
    if (run === null) return;
    const reason = await validateIntegration(run.id);
    // A reason the lines above already say is not said twice: validated, the integration goes by itself once it is lifted.
    if (reason !== null && !copy?.mergeBlockers.some((blocker) => reason.includes(blocker))) throw new Error(reason);
  };
  const act = (action: HoldAction): void => {
    if (action.kind === 'cancel' && run !== null) void perform(action.label, () => cancelRun(run.id));
    else if (action.kind === 'retry' && run !== null) void perform(action.label, () => retryRun(run.id));
    else if (action.kind === 'retry-update' && run !== null) during('update', action.label, () => retryUpdate(run.id));
    else if (action.kind === 'end-session' && action.sessionId !== undefined)
      void perform(action.label, () => endSession(action.sessionId!));
    // The reading that follows every action is all it takes.
    else if (action.kind === 'refresh') void perform(action.label, async () => {});
    else if (action.kind === 'inspect') onInspect?.();
    if (copy === null) return;
    if (action.kind === 'commit-project') commit(copy, 'project');
    else if (action.kind === 'commit-copy') commit(copy, 'copy');
    else if (action.kind === 'remove-starting') removeStarting(copy);
    else if (action.kind === 'resolve') during('resolve', action.label, () => resolveConflicts(copy.id));
    else if (action.kind === 'resolve-ai') during('launch', action.label, () => resolveWithSession(copy.id));
    else if (action.kind === 'finish-update') during('finish-update', action.label, () => finishUpdate(copy.id));
    else if (action.kind === 'finish-operation' && action.operation !== undefined)
      void perform(action.label, () =>
        settleOperation(copy.id, 'finish', action.operation!, action.place ?? 'project'),
      );
  };
  const abandon = ({ label, operation, place }: NonNullable<HoldLine['abandon']>): void => {
    if (operation === null) {
      if (run !== null) void perform(label, () => cancelRun(run.id));
    } else if (copy !== null)
      void perform(label, () => settleOperation(copy.id, 'abort', operation, place ?? 'project'));
  };
  const label = (text: string) => (
    <ActivityStatus active={busy && doing === text}>{busy && doing === text ? `${text}…` : text}</ActivityStatus>
  );

  return (
    <div
      className={`ih${hold.lines.some((line) => !line.passing) ? '' : ' calm'}`}
      role="group"
      aria-label={
        given !== undefined ? 'État de la copie' : run?.update === undefined ? 'Intégration' : 'Mise à jour de la copie'
      }
    >
      {hold.lines.length === 0 ? null : (
        <ul className="ih-lines">
          {hold.lines.map((line) => (
            <li key={line.key} className={line.passing ? 'passing' : undefined}>
              {line.files.length === 0 ? (
                <span className="ih-text">
                  {line.work === null ? line.text : <ActivityStatus>{line.text}</ActivityStatus>}
                </span>
              ) : (
                <details className="ih-text">
                  <summary>{line.text}</summary>
                  <ul className="ih-files">
                    {line.files.map((file) => (
                      <li key={file}>
                        <code>{file}</code>
                      </li>
                    ))}
                    {line.more > 0 ? <li>et {line.more} de plus</li> : null}
                  </ul>
                </details>
              )}
              {line.abandon === null ? null : (
                <DelayedActionButton
                  className="btn sm danger-ghost"
                  title={line.abandon.title}
                  disabled={busy}
                  onAction={() => abandon(line.abandon!)}
                >
                  {label(line.abandon.label)}
                </DelayedActionButton>
              )}
              {line.read === null ? null : (
                <a
                  className="btn sm"
                  title={line.read.title}
                  href={href(`#/s/${line.read.sessionId}`)}
                  onClick={onNavigate}
                >
                  {line.read.label}
                </a>
              )}
              {line.action === null ? null : line.action.kind === 'open-session' ||
                (line.action.kind === 'inspect' && onInspect === undefined) ? (
                <a
                  className="btn sm"
                  title={line.action.title}
                  href={href(
                    line.action.kind === 'inspect'
                      ? scopeHash(copy?.projectId ?? null, 'git')
                      : `#/s/${line.action.sessionId}`,
                  )}
                  onClick={onNavigate}
                >
                  {line.action.label}
                </a>
              ) : (
                <button
                  type="button"
                  className={`btn sm${hold.validate || line.passing ? '' : ' primary'}`}
                  title={line.action.title}
                  disabled={busy}
                  onClick={() => act(line.action!)}
                >
                  {label(line.action.label)}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {hold.note === null && !hold.validate && !hold.retry ? null : (
        <div className="ih-foot">
          {hold.note === null ? null : <span className="ih-note">{hold.note}</span>}
          {hold.retry ? (
            <button
              type="button"
              // The main button when nothing else lifts the hold.
              className={`btn sm${hold.lines.some((line) => line.action !== null || line.abandon !== null) ? '' : ' primary'}`}
              title={RETRY_UPDATE.title}
              disabled={busy}
              onClick={() => act(RETRY_UPDATE)}
            >
              {label(RETRY_UPDATE.label)}
            </button>
          ) : null}
          {hold.validate ? (
            <button
              type="button"
              className="btn sm primary"
              title="Intègre la copie et termine la tâche"
              disabled={busy}
              onClick={() => during('start', 'Valider', validate)}
            >
              {label('Valider')}
            </button>
          ) : null}
        </div>
      )}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The block of a task whose run failed: why, « Relancer » and « Annuler l’exécution ». */
export function FailedRunHold({ run }: { run: NonNullable<Task['failedRun']> }) {
  return (
    <IntegrationHold
      copy={null}
      run={{ id: run.id, status: 'failed', review: false, reason: run.reason }}
      hold={{ lines: [failedLine(run.reason)], note: null, validate: false }}
    />
  );
}

/** The block of the task `taskId`; nothing when its integration does not wait. */
export function TaskIntegrationHold({ taskId }: { taskId: string }) {
  const entry = useIntegrations().pending.find((candidate) => candidate.taskId === taskId);
  if (entry === undefined) return null;
  return <IntegrationHold copy={entry.copy} run={entry.run} since={entry.since} />;
}
