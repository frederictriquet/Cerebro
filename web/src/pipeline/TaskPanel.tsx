import { useState, type CSSProperties } from 'react';
import { ownerAnswers, type PipelineCard, type PipelineView } from '../../../shared/pipeline.ts';
import { projectThreshold } from '../backlog/triage-cell.ts';
import { latestResult } from '../backlog/decision-model.ts';
import { DecisionSubtasks } from '../backlog/DecisionSubtasks.tsx';
import { AnalysisReasons } from '../backlog/QuestionDetails.tsx';
import { taskTitle } from '../backlog/tasks.ts';
import { useTaskDecision } from '../backlog/useTaskDecision.ts';
import { formatDateTime, relativeTime } from '../format.ts';
import { IntegrationHold } from '../integrations/IntegrationHold.tsx';
import { useIntegrations } from '../integrations/context.ts';
import { Markdown } from '../Markdown.tsx';
import { href, taskHash } from '../route.ts';
import { useStore } from '../store.tsx';
import { askOrder, cardGestures, heldEntry, type CardAction } from './pipeline-model.ts';
import { QuestionRow } from './QuestionRow.tsx';
import { isEditable, SubtasksEditor } from './SubtasksEditor.tsx';
import '../backlog/inspector.css';

/** Work that stopped without a question: why, and the gestures that start it again, or what lifts the hold of its copy. */
function StoppedRow({
  card,
  now,
  onAct,
}: {
  card: PipelineCard;
  now: number;
  onAct: (card: PipelineCard, action: CardAction) => void;
}) {
  const held = heldEntry(card, useIntegrations().pending);
  // The header of the panel already opens the task.
  const gestures = cardGestures(card).filter(
    (gesture) => gesture.action !== 'open' && (held === undefined || gesture.action !== 'session'),
  );
  return (
    <li className="pl-q" data-kind="stopped">
      <div className="pl-qm">
        <span className="pl-kind">Bloquée</span>
        {card.subtask === null ? null : (
          <span className="pl-trunc" title={card.subtask.title}>
            {card.label} {card.subtask.title}
          </span>
        )}
        <span className="pl-when">{relativeTime(card.at, now)}</span>
      </div>
      {held === undefined ? (
        <p className="pl-qt">{card.detail}</p>
      ) : (
        <IntegrationHold copy={held.copy} run={held.run} since={held.since} />
      )}
      {gestures.length === 0 ? null : (
        <div className="pl-qa" role="group" aria-label="Gestes">
          {gestures.map((gesture) => (
            <button
              key={gesture.action}
              type="button"
              className={gesture.primary ? 'btn sm primary' : 'btn sm'}
              onClick={() => onAct(card, gesture.action)}
            >
              {gesture.label}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

/**
 * [SPEC-PL-3] [SPEC-PL-10] The task picked on the board, under the columns: on the left what it asks of the owner, each
 * question with what it takes to answer; on the right what the task will do, its description and its sub-tasks with the
 * result each must reach. A task that asks nothing has the right side only.
 */
export function TaskPanel({
  taskId,
  view,
  colors,
  now,
  onAct,
  onClose,
}: {
  taskId: string;
  view: PipelineView;
  colors: ReadonlyMap<string, string>;
  now: number;
  onAct: (card: PipelineCard, action: CardAction) => void;
  onClose: () => void;
}) {
  const { tasks, projects } = useStore();
  const task = tasks.find((entry) => entry.id === taskId);
  const { decision, error, retry } = useTaskDecision(taskId);
  const [editing, setEditing] = useState(false);
  const answers = ownerAnswers(
    view.columns.answer.filter((card) => card.taskId === taskId),
    view.decisions.filter((entry) => entry.question.taskId === taskId),
  );
  const asks = answers.count + answers.later.length > 0;
  const explained = decision === null ? null : latestResult(decision.analyses);
  const canEdit = decision !== null && task?.status !== 'done' && decision.subtasks.some(isEditable);
  const description = task === undefined ? '' : task.text.trim().slice(taskTitle(task.text).length).trim();
  return (
    <section className="pl-panel pl-task" aria-label="Tâche choisie">
      <header className="pl-ph">
        {task === undefined ? null : (
          <>
            <span
              className="pl-dot"
              style={{ '--c': colors.get(task.projectId) ?? 'var(--faint)' } as CSSProperties}
              aria-hidden="true"
            />
            <span className="pl-id">{task.id.slice(0, 4)}</span>
            <h3 className="pl-trunc" title={taskTitle(task.text)}>
              {taskTitle(task.text)}
            </h3>
          </>
        )}
        <span className="pl-tools">
          {task === undefined ? null : (
            <a className="btn sm" href={href(taskHash(task.projectId, task.id))}>
              Ouvrir la tâche
            </a>
          )}
          <button type="button" className="btn sm" onClick={onClose}>
            Fermer
          </button>
        </span>
      </header>
      {task === undefined ? (
        <p className="pl-empty">Cette tâche n’existe plus.</p>
      ) : (
        <div className={asks ? 'pl-task-body asks' : 'pl-task-body'}>
          {asks ? (
            <ul className="pl-asks" aria-label="Attend ta réponse">
              {answers.stopped.map((card) => (
                <StoppedRow key={card.key} card={card} now={now} onAct={onAct} />
              ))}
              {askOrder(answers.now).map((item) => (
                <QuestionRow key={item.question.id} item={item} now={now}>
                  <AnalysisReasons question={item.question} analysis={explained} />
                </QuestionRow>
              ))}
              {answers.later.map((item) => (
                <QuestionRow key={item.question.id} item={item} now={now} />
              ))}
            </ul>
          ) : null}
          <div className="pl-work">
            {description === '' ? null : (
              <details className="pl-desc" open={decision !== null && decision.subtasks.length === 0}>
                <summary>Description de la tâche</summary>
                <Markdown text={description} />
              </details>
            )}
            {error === null ? null : (
              <p className="form-error" role="alert">
                {error}{' '}
                <button type="button" className="btn sm" onClick={retry}>
                  Réessayer
                </button>
              </p>
            )}
            {decision === null && error === null ? <p className="pl-empty">Lecture de l’analyse…</p> : null}
            {decision === null ? null : editing ? (
              <SubtasksEditor taskId={taskId} subtasks={decision.subtasks} onClose={() => setEditing(false)} />
            ) : decision.subtasks.length === 0 ? (
              <p className="pl-empty">Aucune sous-tâche : la tâche n’a pas été découpée.</p>
            ) : (
              <>
                {task.subtasksEditedAt === null ? null : (
                  <p className="pl-note">
                    Découpage modifié à la main le {formatDateTime(task.subtasksEditedAt)} : les analyses suivantes le
                    gardent.
                  </p>
                )}
                <DecisionSubtasks
                  subtasks={decision.subtasks}
                  // The confirmation holds every sub-task at once: it is asked beside, not repeated under each.
                  questions={decision.questions.filter((question) => question.kind !== 'confirm')}
                  threshold={task.status === 'todo' ? projectThreshold(projects, task.projectId) : null}
                  results
                  aside={
                    canEdit ? (
                      <button type="button" className="btn sm" onClick={() => setEditing(true)}>
                        Modifier
                      </button>
                    ) : null
                  }
                />
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
