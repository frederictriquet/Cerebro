import { useState } from 'react';
import type { Task } from '../../../shared/types.ts';
import { useAsyncAction } from '../async-action.ts';
import { formatDateTime } from '../format.ts';
import { useStore } from '../store.tsx';
import { analyzeTask, launchTask, takeOverTask } from './decision-api.ts';
import { historyLines, latestResult, launchLabel } from './decision-model.ts';
import { DecisionQuestions } from './DecisionQuestions.tsx';
import { DecisionSubtasks } from './DecisionSubtasks.tsx';
import { ExecutionSettings } from './ExecutionSettings.tsx';
import { projectThreshold, triageCell } from './triage-cell.ts';
import { useTaskDecision } from './useTaskDecision.ts';
import { VerdictForm } from './VerdictForm.tsx';
import './backlog.css';

/** An analysis exists to be read for a task that is open and that an agent does: not a finished one, not a command. */
export function isAnalyzable(task: Task): boolean {
  return task.status !== 'done' && task.execution?.type !== 'command';
}

function DecisionActions({ task, confirmOpen }: { task: Task; confirmOpen: boolean }) {
  const { updateTask, tasks } = useStore();
  const [correcting, setCorrecting] = useState(false);
  // Why the last « Lancer » started nothing: the task is validated all the same, and the owner reads what holds it.
  const [held, setHeld] = useState<string | null>(null);
  // [SPEC-PL-10] A new analysis replaces a splitting edited by hand only once the owner confirmed it.
  const [confirming, setConfirming] = useState(false);
  const validated = task.validatedAt !== null;
  const launchable = !confirmOpen && task.automation === 'auto' && task.status === 'todo' && task.sessionId === null;
  const waitsForTasks = task.dependsOn.some((id) => tasks.some((other) => other.id === id && other.status !== 'done'));
  const { run, busy, error } = useAsyncAction(
    async (action: 'launch' | 'launch-review' | 'launch-anyway' | 'take-over' | 'auto' | 'analyze' | 'replace') => {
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
  return (
    <section className="decision-section" aria-label="Décision">
      {validated ? <p className="meta">Validée le {formatDateTime(task.validatedAt ?? 0)}.</p> : null}
      {task.automation === 'manual' ? <p className="meta">Vous vous en chargez : Cerebro ne la lance pas.</p> : null}
      <div className="row-actions">
        {launchable ? (
          <>
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              title="Valide la tâche et fait partir sa première sous-tâche prête tout de suite, hors plafonds"
              onClick={() => void run('launch')}
            >
              {launchLabel(false)}
            </button>
            {validated ? null : (
              <button type="button" className="btn" disabled={busy} onClick={() => void run('launch-review')}>
                {launchLabel(true)}
              </button>
            )}
            {waitsForTasks ? (
              <button
                type="button"
                className="btn"
                disabled={busy}
                title="Lance la tâche sans attendre les tâches dont elle dépend"
                onClick={() => void run('launch-anyway')}
              >
                Lancer quand même
              </button>
            ) : null}
          </>
        ) : null}
        {task.automation === 'auto' ? (
          <button type="button" className="btn" disabled={busy} onClick={() => void run('take-over')}>
            Je m’en charge
          </button>
        ) : (
          <button type="button" className="btn" disabled={busy} onClick={() => void run('auto')}>
            Remettre en automatique
          </button>
        )}
        <button type="button" className="btn" disabled={busy || correcting} onClick={() => setCorrecting(true)}>
          Corriger le verdict
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy || confirming}
          onClick={() => (task.subtasksEditedAt === null ? void run('analyze') : setConfirming(true))}
        >
          Ré-analyser
        </button>
      </div>
      {confirming ? (
        <div className="decision-confirm" role="group" aria-label="Remplacer le découpage">
          <p className="meta">Le découpage a été modifié à la main : une nouvelle analyse le remplace.</p>
          <div className="row-actions">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void run('replace')}>
              Remplacer le découpage
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => setConfirming(false)}>
              Annuler
            </button>
          </div>
        </div>
      ) : null}
      {held === null ? null : <p className="meta">Validée, mais rien n’est parti : {held}</p>}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {correcting ? <VerdictForm task={task} onClose={() => setCorrecting(false)} /> : null}
    </section>
  );
}

// [SPEC-PL-10] The decision view of the inspector of a task (« Valider » is in the confirmation question while it is
// open, so the buttons of the actions leave it alone): the verdict, what the analysis found, the questions to
// answer, the actions of the owner, the sub-tasks, the files the analysis expects to touch, the execution settings and
// the history of the analyses, the answers and the decisions.
export function DecisionPanel({ task }: { task: Task }) {
  const { projects } = useStore();
  const { decision, events, error, retry } = useTaskDecision(task.id);
  const threshold = projectThreshold(projects, task.projectId);
  const cell = triageCell(task, threshold, []);
  const explained = decision === null ? null : latestResult(decision.analyses);
  const history = decision === null ? [] : historyLines(decision.analyses, events);
  return (
    <div className="decision-panel">
      <div className="decision-head">
        <h3>Analyse</h3>
        {cell === null ? null : (
          <span className={`pill task-status triage-${cell.tone}`} title={cell.title}>
            {cell.text}
          </span>
        )}
        {explained === null ? null : (
          <span className="meta">
            {formatDateTime(explained.finishedAt ?? explained.createdAt)}
            {explained.model === null
              ? ''
              : ` · ${explained.model}${explained.effort === null ? '' : ` ${explained.effort}`}`}
          </span>
        )}
      </div>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}{' '}
          <button type="button" className="btn" onClick={retry}>
            Réessayer
          </button>
        </p>
      )}
      {decision === null && error === null ? <p className="meta">Lecture de l’analyse…</p> : null}
      {task.triage?.analysis?.status === 'failed' &&
      task.triage.verdict === null &&
      task.triage.analysis.error !== null ? (
        <p className="form-error" role="alert">
          L’analyse a échoué : {task.triage.analysis.error}
        </p>
      ) : null}
      {explained?.result === null || explained === null ? null : (
        <ul className="decision-reasons">
          {explained.result.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      {decision === null ? null : <DecisionQuestions questions={decision.questions} subtasks={decision.subtasks} />}
      <DecisionActions
        task={task}
        confirmOpen={decision?.questions.some((q) => q.kind === 'confirm' && q.status === 'open') ?? false}
      />
      {decision === null ? null : (
        <DecisionSubtasks subtasks={decision.subtasks} questions={decision.questions} threshold={threshold} />
      )}
      {explained?.result && explained.result.files.length > 0 ? (
        <section className="decision-section" aria-label="Fichiers prévus">
          <h3>Fichiers prévus</h3>
          <ul className="decision-files">
            {explained.result.files.map((file) => (
              <li key={file}>
                <code>{file}</code>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <ExecutionSettings task={task} />
      {history.length === 0 ? null : (
        <section className="decision-section" aria-label="Historique de la décision">
          <h3>Historique</h3>
          <ul className="decision-history">
            {history.map((line, index) => (
              <li key={`${line.at}-${index}`}>
                <span className="meta">{formatDateTime(line.at)}</span> {line.text}
                {line.detail === undefined ? null : <span className="meta"> — {line.detail}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
