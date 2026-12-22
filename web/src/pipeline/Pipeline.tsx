import { useState } from 'react';
import { type PipelineCard, type PipelineView } from '../../../shared/pipeline.ts';
import { TasksViewToggle } from '../backlog/TasksViewToggle.tsx';
import { useTasksView } from '../backlog/tasks-view.ts';
import { errorMessage } from '../format.ts';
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
import { BOARD_COLUMNS, Column } from './PipelineBoard.tsx';
import { dropOrder, stepOrders, type CardAction } from './pipeline-model.ts';
import { QuestionRow } from './QuestionRow.tsx';
import { SplitPanel } from './SplitPanel.tsx';
import { usePipeline } from './usePipeline.ts';
import './pipeline.css';

// [SPEC-PL-10] The Pipeline screen, as the mockup lays it out: a strip (view, state of the launch, places, who waits),
// the columns where the tasks wait, and under them the questions to settle and the splitting of the task picked. The
// screen fills the height of the space; every column and panel scrolls by itself.

function Strip({
  view,
  projectId,
  onError,
}: {
  view: PipelineView;
  projectId: string | null;
  onError: (message: string | null) => void;
}) {
  const [tasksView, setTasksView] = useTasksView();
  const [busy, setBusy] = useState(false);
  const suspended = view.launch.state === 'suspended';
  const toggle = (): void => {
    setBusy(true);
    onError(null);
    void setSuspended(!suspended)
      .catch((cause: unknown) => onError(errorMessage(cause, 'Impossible de changer le lancement')))
      .finally(() => setBusy(false));
  };
  const shown = view.places.projects.filter((project) => project.used > 0 || project.projectId === projectId);
  const stopped = view.launch.state !== 'on';
  return (
    <div className="pl-strip">
      <TasksViewToggle view={tasksView} onChange={setTasksView} />
      <span className="pl-vsep" aria-hidden="true" />
      <span className={`pl-st${stopped ? ' w' : ''}`}>
        <span className={`pl-lamp${stopped ? ' off' : ''}`} aria-hidden="true" />
        <b>Lancement automatique</b>{' '}
        {view.launch.state === 'error'
          ? `arrêté : réglages illisibles${view.launch.error === null ? '' : ` (${view.launch.error})`}`
          : suspended
            ? 'suspendu'
            : 'actif'}
      </span>
      <span className="pl-st">
        sessions{' '}
        <b>
          {view.places.machine.used}/{view.places.machine.max}
        </b>
        {shown.map((project) => (
          <span key={project.projectId}>
            {' '}
            · {project.name}{' '}
            <b>
              {project.used}/{project.max}
            </b>
          </span>
        ))}
      </span>
      {view.waitingForYou === 0 && view.blockedSubtasks === 0 ? (
        <span className="pl-st">Rien n’attend ta réponse</span>
      ) : (
        <span className="pl-st w">
          {view.waitingForYou === 0 ? null : (
            <span>
              <b>{view.waitingForYou}</b> {view.waitingForYou > 1 ? 'attendent' : 'attend'} ta réponse ou ton action
            </span>
          )}
          {view.waitingForYou > 0 && view.blockedSubtasks > 0 ? ' · ' : null}
          {view.blockedSubtasks === 0 ? null : (
            <span>
              <b>{view.blockedSubtasks}</b> {view.blockedSubtasks > 1 ? 'sous-tâches bloquées' : 'sous-tâche bloquée'}
            </span>
          )}
        </span>
      )}
      {view.nextPlace === null ? null : <span className="pl-st pl-opt">prochaine place : {view.nextPlace}</span>}
      <span className="pl-end">
        <button
          type="button"
          className="btn sm"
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
          className="btn sm primary"
          onClick={() => document.querySelector<HTMLInputElement>('.pl-new input')?.focus()}
          title="La ligne « Nouvelle tâche… » de la colonne Analyse"
        >
          Nouvelle tâche
        </button>
      </span>
    </div>
  );
}

export function Pipeline({ projectId }: { projectId: string | null }) {
  const { view, error, missing, retry } = usePipeline(projectId);
  // `undefined`: nothing picked yet, the splitting shows the task of the first question to settle (as the mockup does).
  const [picked, setPickedTask] = useState<string | null | undefined>(undefined);
  const [actionError, setActionError] = useState<string | null>(null);
  // [SPEC-PL-10] A new analysis replaces a splitting edited by hand only once the owner confirmed it.
  const [replacing, setReplacing] = useState<{ taskId: string; title: string } | null>(null);
  const { tasks, projects } = useStore();
  const now = useNow();
  const colors = new Map(projects.flatMap((project) => (project.color ? [[project.id, project.color] as const] : [])));

  const act = (work: () => Promise<unknown>, fallback: string): void => {
    setActionError(null);
    void work().catch((cause: unknown) => setActionError(errorMessage(cause, fallback)));
  };

  const decisions = [...(view?.decisions ?? [])].sort((a, b) => b.blockedSubtasks - a.blockedSubtasks);
  const pickedTask = picked === undefined ? (decisions[0]?.question.taskId ?? null) : picked;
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
    <section className="pl" aria-label="Pipeline">
      {error === null && actionError === null && replacing === null ? null : (
        <div className="pl-alerts">
          {error === null ? null : (
            <p className="form-error" role="alert">
              {error}{' '}
              <button type="button" className="btn sm" onClick={retry}>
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
            <div className="pl-confirm" role="group" aria-label="Remplacer le découpage">
              <p>Le découpage de « {replacing.title} » a été modifié à la main : une nouvelle analyse le remplace.</p>
              <button
                type="button"
                className="btn sm primary"
                onClick={() => {
                  const { taskId } = replacing;
                  setReplacing(null);
                  act(() => analyzeTask(taskId, true), 'Analyse impossible');
                }}
              >
                Remplacer le découpage
              </button>
              <button type="button" className="btn sm" onClick={() => setReplacing(null)}>
                Annuler
              </button>
            </div>
          )}
        </div>
      )}
      {view === null ? (
        <p className="pl-empty">
          {missing ? 'Cette machine n’a pas encore le pipeline.' : error === null ? 'Lecture du Pipeline…' : ''}
        </p>
      ) : (
        <>
          <Strip view={view} projectId={projectId} onError={setActionError} />
          <div className="pl-cols">
            {BOARD_COLUMNS.map((column) => (
              <Column
                key={column}
                column={column}
                view={view}
                now={now}
                colors={colors}
                projectId={projectId}
                pickedTask={pickedTask}
                onPick={setPickedTask}
                onAct={onAct}
                onDropOn={drop}
                onDropEnd={(dragged) => drop(dragged, null)}
              />
            ))}
          </div>
          <section className="pl-panel pl-trancher" aria-label="À trancher">
            <header className="pl-ph">
              <h3>À trancher</h3>
              <span className={view.decisions.length > 0 ? 'pl-cnt w' : 'pl-cnt'}>{view.decisions.length}</span>
              <span className="pl-sub2">triées par nombre de sous-tâches bloquées · posées dès l’analyse</span>
            </header>
            <div className="pl-pb">
              {view.decisions.length === 0 ? (
                <p className="pl-empty">Rien à trancher.</p>
              ) : (
                <ul className="pl-questions">
                  {decisions.map((item) => (
                    <QuestionRow
                      key={item.question.id}
                      item={item}
                      color={colors.get(item.projectId)}
                      now={now}
                      selected={pickedTask === item.question.taskId}
                      onPick={setPickedTask}
                    />
                  ))}
                </ul>
              )}
              <p className="pl-note pl-foot">
                Notifiées dans Cerebro, sur mobile et par message direct Slack · réponse dans Cerebro, sur ordinateur ou
                mobile
              </p>
            </div>
          </section>
          <SplitPanel taskId={pickedTask} onClose={() => setPickedTask(null)} />
        </>
      )}
    </section>
  );
}
