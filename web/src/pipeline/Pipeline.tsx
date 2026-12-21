import { useState } from 'react';
import {
  PIPELINE_COLUMN_LABELS,
  PIPELINE_COLUMNS,
  type PipelineCard,
  type PipelineColumn,
  type PipelineView,
} from '../../../shared/pipeline.ts';
import { setTasksView } from '../backlog/tasks-view.ts';
import { PendingQuestions } from '../backlog/PendingQuestions.tsx';
import { errorMessage, formatDateTime, plural } from '../format.ts';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { go, href, taskHash } from '../route.ts';
import {
  cancelRun,
  dismissReview,
  markSubtaskDone,
  moveInQueue,
  retryRun,
  setSuspended,
  validateRun,
} from './pipeline-api.ts';
import { analyzeTask } from '../backlog/decision-api.ts';
import {
  cardGestures,
  cardStatus,
  dropOrder,
  headFacts,
  isMovable,
  stepOrders,
  type CardAction,
} from './pipeline-model.ts';
import { SplitPanel } from './SplitPanel.tsx';
import { OtherMachines } from './OtherMachines.tsx';
import { usePipeline } from './usePipeline.ts';
import './pipeline.css';

// [SPEC-PL-10] The Pipeline screen: the tasks of the machine (or of a project) in the columns they wait in, each card
// saying what it waits for and from whom; at the top the state of the automatic launch and the places; below, the
// questions to settle and the splitting of the task picked.

function Head({ view, onError }: { view: PipelineView; onError: (message: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const suspended = view.launch.state === 'suspended';
  const toggle = (): void => {
    setBusy(true);
    onError(null);
    void setSuspended(!suspended)
      .catch((cause: unknown) => onError(errorMessage(cause, 'Impossible de changer le lancement')))
      .finally(() => setBusy(false));
  };
  return (
    <header className="pipeline-head">
      <h2>Pipeline</h2>
      <ul className="pipeline-facts" aria-label="État du Pipeline">
        {headFacts(view).map((fact) => (
          <li key={fact.key} className={fact.tone === 'warn' ? 'pipeline-fact warn' : 'pipeline-fact'}>
            {fact.text}
          </li>
        ))}
      </ul>
      <div className="row-actions">
        <button
          type="button"
          className="btn"
          disabled={busy || view.launch.state === 'error'}
          title={
            suspended
              ? 'Les lancements automatiques reprennent'
              : 'Plus aucun lancement automatique ; les sessions en cours et les analyses continuent'
          }
          onClick={toggle}
        >
          {suspended ? 'Reprendre' : 'Suspendre'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => setTasksView('list')}
          title="La saisie des tâches est dans la liste"
        >
          Nouvelle tâche
        </button>
      </div>
    </header>
  );
}

function Card({
  card,
  queue,
  picked,
  onPick,
  onAct,
  onDropOn,
}: {
  card: PipelineCard;
  queue: readonly PipelineCard[];
  picked: boolean;
  onPick: (taskId: string) => void;
  onAct: (card: PipelineCard, action: CardAction) => void;
  /** A card dragged from `dragged` and dropped on this one: it goes in front of it. */
  onDropOn: (dragged: string, target: string) => void;
}) {
  const movable = isMovable(card);
  const steps = movable && card.taskId !== null ? stepOrders(queue, card.taskId) : { up: null, down: null };
  const gestures = cardGestures(card);
  const status = cardStatus(card, useNow());
  return (
    <li
      className={`pipeline-card${picked ? ' picked' : ''}${movable ? ' movable' : ''}${card.optional ? ' optional' : ''}`}
      data-wait={card.waits}
      draggable={movable}
      onDragStart={(event) => {
        if (card.taskId === null) return;
        event.dataTransfer.setData('text/plain', card.taskId);
        event.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={movable ? (event) => event.preventDefault() : undefined}
      onDrop={
        movable
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              if (card.taskId !== null) onDropOn(event.dataTransfer.getData('text/plain'), card.taskId);
            }
          : undefined
      }
    >
      <div className="pipeline-card-head">
        {card.rank === null || card.rank === 0 ? null : <span className="pipeline-rank">{card.rank}</span>}
        <span className="pipeline-label">{card.byHand ? 'à la main' : card.label}</span>
        <span className="meta pipeline-at">{formatDateTime(card.at)}</span>
      </div>
      <p className="pipeline-title">
        {card.taskId === null ? (
          card.title
        ) : (
          <button type="button" className="link-button" onClick={() => onPick(card.taskId as string)}>
            {card.title}
          </button>
        )}
      </p>
      {card.subtask === null ? null : (
        <p className="meta">
          {card.subtask.position}/{card.subtask.total} · {card.subtask.title}
        </p>
      )}
      <p className="pipeline-detail">
        <span className={`pipeline-wait ${status.tone}`}>{status.text}</span>
        {status.detail === '' ? null : ` · ${status.detail}`}
      </p>
      {gestures.length === 0 && !movable ? null : (
        <div className="row-actions pipeline-actions">
          {gestures.map((gesture) => (
            <button
              key={gesture.action}
              type="button"
              className={gesture.primary ? 'btn primary' : 'btn'}
              onClick={() => onAct(card, gesture.action)}
            >
              {gesture.label}
            </button>
          ))}
          {steps.up === null ? null : (
            <button
              type="button"
              className="btn"
              title="Passer devant la carte précédente"
              onClick={() => onAct(card, 'up')}
            >
              Monter
            </button>
          )}
          {steps.down === null ? null : (
            <button
              type="button"
              className="btn"
              title="Passer derrière la carte suivante"
              onClick={() => onAct(card, 'down')}
            >
              Descendre
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function Column({
  column,
  cards,
  queue,
  pickedTask,
  onPick,
  onAct,
  onDropOn,
  onDropEnd,
}: {
  column: PipelineColumn;
  cards: readonly PipelineCard[];
  queue: readonly PipelineCard[];
  pickedTask: string | null;
  onPick: (taskId: string) => void;
  onAct: (card: PipelineCard, action: CardAction) => void;
  onDropOn: (dragged: string, target: string) => void;
  onDropEnd: (dragged: string) => void;
}) {
  return (
    <section
      className={cards.length === 0 ? 'pipeline-column empty' : 'pipeline-column'}
      data-column={column}
      aria-label={PIPELINE_COLUMN_LABELS[column]}
      onDragOver={column === 'queue' ? (event) => event.preventDefault() : undefined}
      onDrop={
        column === 'queue'
          ? (event) => {
              event.preventDefault();
              onDropEnd(event.dataTransfer.getData('text/plain'));
            }
          : undefined
      }
    >
      <h3>
        {PIPELINE_COLUMN_LABELS[column]} <span className="pipeline-count">{cards.length}</span>
      </h3>
      {cards.length === 0 ? null : (
        <ul className="pipeline-cards">
          {cards.map((card) => (
            <Card
              key={card.key}
              card={card}
              queue={queue}
              picked={card.taskId !== null && card.taskId === pickedTask}
              onPick={onPick}
              onAct={onAct}
              onDropOn={onDropOn}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

export function Pipeline({ projectId }: { projectId: string | null }) {
  const { view, error, missing, retry } = usePipeline(projectId);
  const [pickedTask, setPickedTask] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // [SPEC-PL-10] A new analysis replaces a splitting edited by hand only once the owner confirmed it.
  const [replacing, setReplacing] = useState<{ taskId: string; title: string } | null>(null);
  const { tasks } = useStore();

  const act = (work: () => Promise<unknown>, fallback: string): void => {
    setActionError(null);
    void work().catch((cause: unknown) => setActionError(errorMessage(cause, fallback)));
  };

  const queue = view?.columns.queue ?? [];
  const drop = (dragged: string, target: string | null): void => {
    const order = dropOrder(queue, dragged, target);
    if (order !== null) act(() => moveInQueue(dragged, order.before), 'Impossible de déplacer la tâche');
  };

  const onAct = (card: PipelineCard, action: CardAction): void => {
    switch (action) {
      case 'open':
        if (card.taskId !== null) go(href(taskHash(card.projectId, card.taskId)));
        return;
      case 'session':
        if (card.sessionId !== null) go(href(`#/s/${encodeURIComponent(card.sessionId)}`));
        return;
      case 'analyze': {
        const taskId = card.taskId;
        if (taskId === null) return;
        if (tasks.find((task) => task.id === taskId)?.subtasksEditedAt !== null)
          setReplacing({ taskId, title: card.title });
        else act(() => analyzeTask(taskId), 'Analyse impossible');
        return;
      }
      case 'retry':
        if (card.runId !== null) act(() => retryRun(card.runId as string), 'Relance impossible');
        return;
      case 'done':
        if (card.subtask !== null) act(() => markSubtaskDone(card.subtask!.id), 'Impossible de marquer terminée');
        return;
      case 'cancel':
        if (card.runId !== null) act(() => cancelRun(card.runId as string), 'Annulation impossible');
        return;
      case 'validate':
        if (card.runId !== null) act(() => validateRun(card.runId as string), 'Validation impossible');
        return;
      case 'dismiss':
        if (card.subtask !== null) act(() => dismissReview(card.subtask!.id), 'Impossible de classer la relecture');
        return;
      case 'up':
      case 'down': {
        if (card.taskId === null) return;
        const steps = stepOrders(queue, card.taskId);
        const order = action === 'up' ? steps.up : steps.down;
        if (order !== null)
          act(() => moveInQueue(card.taskId as string, order.before), 'Impossible de déplacer la tâche');
      }
    }
  };

  return (
    <section className="pipeline" aria-label="Pipeline">
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}{' '}
          <button type="button" className="btn" onClick={retry}>
            Réessayer
          </button>
        </p>
      )}
      {actionError === null ? null : (
        <p className="form-error" role="alert">
          {actionError}
        </p>
      )}
      {replacing === null ? null : (
        <div className="pipeline-confirm" role="group" aria-label="Remplacer le découpage">
          <p>Le découpage de « {replacing.title} » a été modifié à la main : une nouvelle analyse le remplace.</p>
          <div className="row-actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                const { taskId } = replacing;
                setReplacing(null);
                act(() => analyzeTask(taskId, true), 'Analyse impossible');
              }}
            >
              Remplacer le découpage
            </button>
            <button type="button" className="btn" onClick={() => setReplacing(null)}>
              Annuler
            </button>
          </div>
        </div>
      )}
      {view === null ? (
        missing ? (
          <p className="meta">Cette machine n’a pas encore le pipeline.</p>
        ) : error === null ? (
          <p className="meta">Lecture du Pipeline…</p>
        ) : null
      ) : (
        <>
          <Head view={view} onError={setActionError} />
          <div className="pipeline-board">
            {PIPELINE_COLUMNS.map((column) => (
              <Column
                key={column}
                column={column}
                cards={view.columns[column]}
                queue={queue}
                pickedTask={pickedTask}
                onPick={setPickedTask}
                onAct={onAct}
                onDropOn={drop}
                onDropEnd={(dragged) => drop(dragged, null)}
              />
            ))}
          </div>
          <div className="pipeline-panels">
            <section className="pipeline-panel" aria-label="À trancher">
              <h3>
                À trancher{' '}
                <span className="pipeline-count">{plural(view.decisions.length, 'question', 'questions')}</span>
              </h3>
              {view.decisions.length === 0 ? (
                <p className="meta">Rien à trancher.</p>
              ) : (
                <PendingQuestions pending={view.decisions} />
              )}
            </section>
            <SplitPanel taskId={pickedTask} onClose={() => setPickedTask(null)} />
          </div>
        </>
      )}
      <OtherMachines />
    </section>
  );
}
