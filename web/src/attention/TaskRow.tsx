import { useState, type CSSProperties } from 'react';
import type { PipelineCard } from '../../../shared/pipeline.ts';
import type { Project } from '../../../shared/types.ts';
import { useAsyncAction } from '../async-action.ts';
import { latestResult } from '../backlog/decision-model.ts';
import { AnalysisReasons } from '../backlog/QuestionDetails.tsx';
import { useTaskDecision } from '../backlog/useTaskDecision.ts';
import { plural } from '../format.ts';
import { cancelRun, markSubtaskDone, retryRun } from '../pipeline/pipeline-api.ts';
import type { CardAction } from '../pipeline/pipeline-model.ts';
import { QuestionRow } from '../pipeline/QuestionRow.tsx';
import { StoppedRow } from '../pipeline/StoppedRow.tsx';
import { go, href, taskHash } from '../route.ts';
import { StatusDot } from '../StatusDot.tsx';
import { DeleteTask } from './DeleteTask.tsx';
import { ownerTaskState, type OwnerTask } from './owner-tasks.ts';
import '../backlog/inspector.css';
import '../pipeline/pipeline.css';

/** The gestures of work that stopped, as its card offers them ([SPEC-PL-7]). */
async function act(card: PipelineCard, action: CardAction): Promise<void> {
  if (action === 'retry' && card.runId !== null) await retryRun(card.runId);
  else if (action === 'done' && card.subtask !== null) await markSubtaskDone(card.subtask.id);
  else if (action === 'cancel' && card.runId !== null) await cancelRun(card.runId);
}

/**
 * [SPEC-UI-3] [SPEC-PL-3] A task that waits for its owner, answered in « À traiter »: each question with its options and
 * what they lead to, as in the Pipeline, and work that stopped with its reason and what starts it again.
 */
export function TaskRow({
  task,
  project,
  now,
  onNavigate,
}: {
  task: OwnerTask;
  project: Project | undefined;
  now: number;
  onNavigate?: () => void;
}) {
  const color = project?.color ?? null;
  // Only a confirmation rests on the reasons of the analysis: nothing is read for the rest.
  const confirms = task.questions.some((item) => item.question.kind === 'confirm');
  const { decision, error: unread, retry } = useTaskDecision(task.taskId ?? '', confirms && task.taskId !== null);
  const analysis = decision === null ? null : latestResult(decision.analyses);
  const { run, busy, error } = useAsyncAction(act, { fallback: 'Action impossible' });
  const [acted, setActed] = useState<{ key: string; action: CardAction } | null>(null);
  const doing = busy ? acted : null;
  const restarting = doing?.action === 'retry';
  const onAct = (card: PipelineCard, action: CardAction): void => {
    if (action === 'session' && card.sessionId !== null) {
      onNavigate?.();
      go(href(`#/s/${encodeURIComponent(card.sessionId)}`));
    } else {
      setActed({ key: card.key, action });
      void run(card, action);
    }
  };
  return (
    <li
      className={`at-row task${color ? ' colored' : ''}`}
      style={color ? ({ '--project-color': color } as CSSProperties) : undefined}
      data-kind="task"
    >
      <div className="at-head">
        <StatusDot status={restarting ? 'running' : 'waiting'} {...(restarting ? { title: 'Relance en cours' } : {})} />
        <span className={`at-kind ${restarting ? 'working' : 'question'}`}>
          {restarting ? 'Tâche : relance en cours' : ownerTaskState(task)}
        </span>
        {task.blocked > 0 ? (
          <span
            className="at-blocks"
            title={`${plural(task.blocked, 'sous-tâche attend', 'sous-tâches attendent')} cette réponse`}
          >
            bloque {task.blocked}
          </span>
        ) : null}
      </div>
      <div className="at-meta">
        {project ? <span className="at-project">{project.name}</span> : null}
        {task.taskId === null ? (
          <span className="at-title">{task.title}</span>
        ) : (
          <a
            className="at-title"
            href={href(taskHash(task.projectId, task.taskId))}
            title={`Tâche : ${task.title}`}
            onClick={onNavigate}
          >
            {task.title}
          </a>
        )}
      </div>
      <ul className="at-asks" aria-label="Ce que la tâche demande">
        {task.stopped.map((card) => (
          <StoppedRow
            key={card.key}
            card={card}
            now={now}
            doing={doing?.key === card.key ? doing.action : null}
            onAct={onAct}
          />
        ))}
        {task.questions.map((item) => (
          <QuestionRow key={item.question.id} item={item} now={now}>
            <AnalysisReasons question={item.question} analysis={analysis} />
          </QuestionRow>
        ))}
      </ul>
      {task.taskId === null ? null : (
        <div className="at-actions">
          <DeleteTask taskId={task.taskId} />
        </div>
      )}
      {error === null ? null : (
        <p className="form-error at-error" role="alert">
          {error}
        </p>
      )}
      {unread === null ? null : (
        <p className="form-error at-error" role="alert">
          {unread}{' '}
          <button type="button" className="btn sm" onClick={retry}>
            Réessayer
          </button>
        </p>
      )}
    </li>
  );
}
