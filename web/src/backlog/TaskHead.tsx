import { useState, type ReactNode } from 'react';
import type { Task } from '../../../shared/types.ts';
import { ClaimToSessionButton } from '../ClaimControls.tsx';
import { DELETE_TASK_HINT } from '../attention/DeleteTask.tsx';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { isPlannableTask } from '../agenda/drop-model.ts';
import { useAsyncAction } from '../async-action.ts';
import { errorMessage } from '../format.ts';
import { planTaskKey, requestFocus } from '../focus-request.ts';
import { useIntegrations } from '../integrations/context.ts';
import { FailedRunHold, TaskIntegrationHold } from '../integrations/IntegrationHold.tsx';
import { QuotaProposalNotice } from '../QuotaProposalNotice.tsx';
import { go, href, scopeHash } from '../route.ts';
import { useStore } from '../store.tsx';
import { useBacklog } from './context.ts';
import { analyzeTask, launchTask, takeOverTask } from './decision-api.ts';
import { launchLabel } from './decision-model.ts';
import { DelegateButton, TaskDelegation } from './Delegation.tsx';
import { epicProgress, isAnalyzable } from './inspector-model.ts';
import { sessionStop, sessionWait } from './session-wait.ts';
import type { TaskState } from './task-state.ts';
import { TaskSessionLink } from './TaskSessionLink.tsx';
import { taskCode, taskTitle } from './tasks.ts';
import './inspector.css';

type DecisionAction = 'launch' | 'launch-review' | 'launch-anyway' | 'take-over' | 'auto' | 'analyze' | 'replace';

/** Gives the focus to the answer of the task: « Répondre » leads to the question it is about. */
export function focusAnswer(taskId: string): void {
  const area = document.getElementById(`insp-answer-${taskId}`);
  if (area === null) return;
  area.scrollIntoView({ block: 'nearest' });
  area.querySelector<HTMLElement>('button, textarea, input')?.focus();
}

// [SPEC-UI-6] [SPEC-PL-10] The head of the inspector of a task, as the mockup draws it: its code, its epic with how far the
// epic is, its state and the button that closes the inspector; its title; its gestures as small buttons on one or two
// lines, the others behind « … » and opened in place (no menu). While its session waits for the owner or stopped before the
// end, a banner says why and leads to it. The gestures of the analysis are those of a task still to start.
export function TaskHead({
  task,
  state,
  hasQuestion,
  confirmOpen,
  correcting,
  onCorrect,
  onEdit,
  onClose,
}: {
  task: Task;
  state: TaskState;
  /** A question of the analysis waits for the owner. */
  hasQuestion: boolean;
  /** … and it is the confirmation that starts the task. */
  confirmOpen: boolean;
  correcting: boolean;
  onCorrect: () => void;
  onEdit: () => void;
  onClose?: () => void;
}) {
  const { tasks, updateTask, deleteTask } = useStore();
  const { projectId, epics, startTask, reportError } = useBacklog();
  const [more, setMore] = useState(false);
  const [held, setHeld] = useState<string | null>(null);
  // [SPEC-PL-10] A new analysis replaces a splitting edited by hand only once the owner confirmed it.
  const [confirming, setConfirming] = useState(false);
  const epic = task.epicId === null ? undefined : epics.find((e) => e.id === task.epicId);
  const progress = epic === undefined ? null : epicProgress(epic.id, tasks);
  const analyzable = isAnalyzable(task);
  const validated = task.validatedAt !== null;
  // [SPEC-PL-7] The server refuses another launch until the failed run is started again or given up.
  const failedRun = task.failedRun ?? null;
  const launchable =
    failedRun === null &&
    !confirmOpen &&
    task.automation === 'auto' &&
    task.status === 'todo' &&
    task.sessionId === null;
  const waitsForTasks = task.dependsOn.some((id) => tasks.some((other) => other.id === id && other.status !== 'done'));
  const plannable = failedRun === null && isPlannableTask(task);
  const wait =
    task.status === 'started' && failedRun === null
      ? (sessionWait(state.session) ?? sessionStop(task, state.session))
      : null;
  // What lifts the hold on its integration leads then, not a new session.
  const integrationHeld = useIntegrations().pending.some((entry) => entry.taskId === task.id);
  const { run, busy, error } = useAsyncAction(
    async (action: DecisionAction) => {
      if (action === 'launch' || action === 'launch-review' || action === 'launch-anyway') {
        const answer = await launchTask(task.id, {
          review: action === 'launch-review',
          force: action === 'launch-anyway',
        });
        setHeld(answer.started ? null : answer.reason);
      } else if (action === 'take-over') await takeOverTask(task.id);
      else if (action === 'auto') await updateTask(task.id, { automation: 'auto' });
      else {
        await analyzeTask(task.id, action === 'replace');
        setConfirming(false);
      }
    },
    { fallback: 'Action impossible' },
  );
  const act = (fn: () => Promise<unknown>, fallback: string): void => {
    void fn().catch((err: unknown) => reportError(errorMessage(err, fallback)));
  };
  const small = (
    key: string,
    label: string,
    onClick: () => void,
    options: { primary?: boolean; title?: string; disabled?: boolean } = {},
  ) => (
    <button
      key={key}
      type="button"
      className={`btn sm${options.primary ? ' primary' : ''}`}
      title={options.title}
      disabled={options.disabled}
      onClick={onClick}
    >
      {label}
    </button>
  );

  // The gestures that lead, in the order the mockup has them; the first one is the main one.
  const chips: { key: string; label: string; onClick: () => void; title?: string; disabled?: boolean }[] = [];
  const rest: ReactNode[] = [];
  if (hasQuestion) chips.push({ key: 'answer', label: 'Répondre', onClick: () => focusAnswer(task.id) });
  if (plannable)
    chips.push({
      key: 'plan',
      label: 'Planifier…',
      title: 'Ouvre l’Agenda sur cette tâche : à l’heure posée, la file la lance seule',
      onClick: () => {
        requestFocus('agenda', planTaskKey(task.id));
        go(scopeHash(task.projectId, 'agenda'));
      },
    });
  if (analyzable && launchable) {
    chips.push({
      key: 'launch',
      label: launchLabel(false),
      title: 'Valide la tâche et fait partir sa première sous-tâche prête tout de suite, hors plafonds',
      disabled: busy,
      onClick: () => void run('launch'),
    });
    if (waitsForTasks)
      chips.push({
        key: 'anyway',
        label: 'Lancer quand même',
        title: 'Lance la tâche sans attendre les tâches dont elle dépend',
        disabled: busy,
        onClick: () => void run('launch-anyway'),
      });
    if (!validated) rest.push(small('review', launchLabel(true), () => void run('launch-review'), { disabled: busy }));
  }
  if (state.start) {
    const start = {
      key: 'start',
      label: state.start.label,
      title: state.start.title,
      disabled: state.start.disabled,
      onClick: () => startTask(task),
    };
    // Next to a launch or a question the session by hand is one gesture among the others.
    if (chips.length === 0 || !analyzable) chips.push(start);
    else rest.unshift(small(start.key, start.label, start.onClick, start));
  }
  // The verdict decides how a task starts: once it is under way, the server no longer analyses it.
  if (analyzable && task.status === 'todo')
    chips.push(
      {
        key: 'again',
        label: 'Ré-analyser',
        disabled: busy || confirming,
        onClick: () => (task.subtasksEditedAt === null ? void run('analyze') : setConfirming(true)),
      },
      { key: 'correct', label: 'Corriger le verdict', disabled: busy || correcting, onClick: onCorrect },
    );
  if (state.canDelegate)
    rest.push(<DelegateButton key="delegate" kind="tasks" id={task.id} projectId={projectId} onError={reportError} />);
  if (state.canClaim) rest.push(<ClaimToSessionButton key="claim" task={task} onError={reportError} />);
  if (analyzable)
    rest.push(
      task.automation === 'auto'
        ? small('take', 'Je m’en charge', () => void run('take-over'), { disabled: busy })
        : small('auto', 'Remettre en automatique', () => void run('auto'), { disabled: busy }),
    );
  rest.push(
    small('done', task.status === 'done' ? 'Rouvrir' : 'Marquer terminée', () =>
      act(() => updateTask(task.id, { status: task.status === 'done' ? 'todo' : 'done' }), 'Modification impossible'),
    ),
    small('edit', 'Éditer', onEdit),
    <DelayedActionButton
      key="delete"
      title={DELETE_TASK_HINT}
      onAction={() => act(() => deleteTask(task.id), 'Suppression impossible')}
    >
      Supprimer
    </DelayedActionButton>,
  );

  return (
    <header className="insp-h">
      <div className="insp-h-row">
        <span className="idc" title="Code de la tâche">
          {taskCode(task)}
        </span>
        {epic === undefined || progress === null ? (
          <span className="insp-chip">sans epic</span>
        ) : (
          <span
            className="insp-chip epic"
            title={`Epic « ${epic.title} » : ${progress.done} terminée${progress.done > 1 ? 's' : ''} sur ${progress.total}`}
          >
            <svg
              width="11"
              height="11"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m12 3 9 5-9 5-9-5z" />
              <path d="m3 13 9 5 9-5" />
            </svg>
            <span className="insp-chip-text">{epic.title}</span> · {progress.done}/{progress.total}
          </span>
        )}
        <span className={`pill task-status ${state.pill.className}`} title={state.pill.title}>
          {state.pill.label}
        </span>
        {state.session ? <TaskSessionLink session={state.session} /> : null}
        <TaskDelegation task={task} />
        {onClose ? (
          <button
            type="button"
            className="ib insp-close"
            aria-label="Fermer l’inspecteur"
            title="Fermer l’inspecteur"
            onClick={onClose}
          >
            ×
          </button>
        ) : null}
      </div>
      <h2 className="insp-title" title={taskTitle(task.text)}>
        {taskTitle(task.text)}
      </h2>
      {wait !== null && state.session ? (
        <div className="insp-wait" role="status">
          <p className="insp-wait-title">{wait.title}</p>
          {wait.reason === null ? null : <p className="insp-wait-reason">{wait.reason}</p>}
          {wait.hint === undefined ? null : <p className="meta">{wait.hint}</p>}
          <a className="btn sm primary" href={href(`#/s/${state.session.id}`)}>
            Ouvrir la session
          </a>
        </div>
      ) : null}
      <QuotaProposalNotice key={`quota:${task.id}`} subject={{ taskId: task.id }} className="in-inspector" />
      {failedRun === null ? <TaskIntegrationHold taskId={task.id} /> : <FailedRunHold run={failedRun} />}
      <div className="insp-gestures">
        {chips.map((chip, index) =>
          small(chip.key, chip.label, chip.onClick, {
            primary: index === 0 && wait === null && !integrationHeld && failedRun === null,
            title: chip.title,
            disabled: chip.disabled,
          }),
        )}
        <button
          type="button"
          className={`ib insp-more${more ? ' on' : ''}`}
          aria-expanded={more}
          aria-label="Autres gestes"
          title="Autres gestes"
          onClick={() => setMore(!more)}
        >
          …
        </button>
      </div>
      {more ? <div className="insp-gestures insp-gestures-more">{rest}</div> : null}
      {confirming ? (
        <div className="decision-confirm" role="group" aria-label="Remplacer le découpage">
          <p className="meta">Le découpage a été modifié à la main : une nouvelle analyse le remplace.</p>
          <div className="insp-gestures">
            {small('replace', 'Remplacer le découpage', () => void run('replace'), { primary: true, disabled: busy })}
            {small('cancel', 'Annuler', () => setConfirming(false), { disabled: busy })}
          </div>
        </div>
      ) : null}
      {held === null ? null : <p className="meta">Validée, mais rien n’est parti : {held}</p>}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </header>
  );
}
