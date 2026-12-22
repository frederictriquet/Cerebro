import { useEpicRuns } from '../epic-runs.ts';
import { useStore } from '../store.tsx';
import { plural } from '../format.ts';
import type { PendingQuestion } from '../../../shared/analysis.ts';
import type { Task } from '../../../shared/types.ts';
import { holdsLabel, unlockNote } from './carte-labels.ts';
import { decisionsToTake } from './decision-signal.ts';
import { graphAlerts, type GraphAlert, type TaskGraph } from './graph.ts';
import { taskCode, taskTitle } from './tasks.ts';

// [SPEC-DP-4] The panels under the Carte: « Goulots » (the tasks that hold back the most) and « Alertes du graphe » (a
// cycle, an epic step that waits for the user and holds tasks back). A row is a button: it picks its card and brings it
// into view. « Décisions qui bloquent des agents » lists the questions of the analyses of the tasks on the map, the most
// blocking first ([SPEC-PL-3]); a task whose analysis is under way and that holds others back is an alert.

/** How many bottlenecks the panel lists. */
export const SHOWN_BOTTLENECKS = 5;

/** Brings the card of a task into view in the frame of the map, moving the least it can. */
export function revealCard(root: Pick<ParentNode, 'querySelector'> | null, taskId: string): void {
  const card = root?.querySelector(`[data-card="${taskId.replace(/["\\]/g, '\\$&')}"]`);
  card?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function CartePanels({
  graph,
  pickedTask,
  projectName,
  onSelect,
}: {
  graph: TaskGraph;
  pickedTask: string | null;
  /** The name of each project, for a task of another project. */
  projectName: ReadonlyMap<string, string>;
  /** A row was chosen: pick the card of this task and show it. */
  onSelect: (task: Task) => void;
}) {
  const epicIds = graph.lanes.flatMap((lane) => (lane.epicId === null ? [] : [lane.epicId]));
  const { runs, error, loaded } = useEpicRuns(epicIds);
  const alerts = graphAlerts(graph, runs);
  const shown = graph.bottlenecks.slice(0, SHOWN_BOTTLENECKS);
  const { questions, questionsError } = useStore();
  const decisions = blockingDecisions(graph, decisionsToTake(questions, null));
  return (
    <div className="carte-panels">
      <section className="carte-panel" aria-label="Goulots">
        <h3 className="carte-panel-title">
          Goulots · tâches qui débloquent le plus
          {graph.bottlenecks.length > shown.length ? (
            <span className="meta">
              {shown.length} sur {graph.bottlenecks.length}
            </span>
          ) : null}
        </h3>
        {shown.length === 0 ? (
          <p className="carte-panel-empty">Aucune tâche n’en retient d’autres.</p>
        ) : (
          <ul>
            {shown.map((node) => (
              <li key={node.task.id}>
                <button
                  type="button"
                  className="carte-panel-row"
                  aria-current={pickedTask === node.task.id ? 'true' : undefined}
                  onClick={() => onSelect(node.task)}
                >
                  <span className="idc">{taskCode(node.task)}</span>
                  <span className="carte-panel-text">
                    {taskTitle(node.task.text)}
                    {node.external ? ` ↗ ${projectName.get(node.task.projectId) ?? 'autre projet'}` : ''}
                  </span>
                  <span className="carte-panel-pill info">{unlockNote(node.unlocks)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="carte-panel" aria-label="Décisions qui bloquent des agents">
        <h3 className="carte-panel-title">Décisions qui bloquent des agents</h3>
        {questionsError === null ? null : (
          <p className="form-error" role="alert">
            Les questions n’ont pas pu être lues : {questionsError}
          </p>
        )}
        {decisions.length === 0 ? (
          questionsError === null ? (
            <p className="carte-panel-empty">Aucune décision n’attend.</p>
          ) : null
        ) : (
          <ul>
            {decisions.map((item) => (
              <li key={item.question.id}>
                <button
                  type="button"
                  className="carte-panel-row"
                  aria-current={pickedTask === item.question.taskId ? 'true' : undefined}
                  onClick={() => onSelect(item.task)}
                >
                  <span className="idc">{taskCode(item.task)}</span>
                  <span className="carte-panel-text">{item.question.text}</span>
                  <span className="carte-panel-pill warn">{holdsLabel(item.blockedSubtasks)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="carte-panel" aria-label="Alertes du graphe">
        <h3 className="carte-panel-title">Alertes du graphe</h3>
        {error === null ? null : (
          <p className="form-error" role="alert">
            Les étapes à valider n’ont pas pu être lues : {error}
          </p>
        )}
        {alerts.length === 0 ? (
          error === null ? (
            <p className="carte-panel-empty">{loaded ? 'Aucune alerte.' : 'Lecture des étapes à valider…'}</p>
          ) : null
        ) : (
          <ul>
            {alerts.map((alert) => (
              <AlertRow key={alertKey(alert)} alert={alert} graph={graph} pickedTask={pickedTask} onSelect={onSelect} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * The decisions that hold back the tasks on the map, the one that holds most sub-tasks first (the server's order
 * between equals). A question of a task that the map does not show is left out.
 */
export function blockingDecisions(
  graph: TaskGraph,
  decisions: readonly PendingQuestion[],
): (PendingQuestion & { task: Task })[] {
  return decisions
    .flatMap((item) => {
      const node = graph.nodes.get(item.question.taskId);
      return node === undefined ? [] : [{ ...item, task: node.task }];
    })
    .sort((a, b) => b.blockedSubtasks - a.blockedSubtasks);
}

function alertKey(alert: GraphAlert): string {
  if (alert.kind === 'cycle') return `cycle:${alert.taskIds.join(',')}`;
  if (alert.kind === 'analysis') return `analysis:${alert.taskId}`;
  return `validation:${alert.epicId}:${alert.taskId}`;
}

function AlertRow({
  alert,
  graph,
  pickedTask,
  onSelect,
}: {
  alert: GraphAlert;
  graph: TaskGraph;
  pickedTask: string | null;
  onSelect: (task: Task) => void;
}) {
  // The task the row leads to: the first one of a cycle that the map shows, the task of the step that waits.
  const leadsTo = alert.kind === 'cycle' ? alert.taskIds.find((id) => graph.nodes.has(id)) : alert.taskId;
  const task = leadsTo === undefined ? undefined : graph.nodes.get(leadsTo)?.task;
  const text =
    alert.kind === 'cycle'
      ? `Cycle de dépendances : ${alert.taskIds.map((id) => taskCode({ id })).join(', ')}`
      : `${task === undefined ? taskCode({ id: alert.taskId }) : taskTitle(task.text)} · retient ${plural(alert.holds, 'tâche', 'tâches')}`;
  const [pillText, pillClass] =
    alert.kind === 'cycle'
      ? ['cycle', 'warn']
      : alert.kind === 'analysis'
        ? ['en analyse', 'info']
        : ['à valider', 'warn'];
  const content = (
    <>
      {alert.kind === 'cycle' || task === undefined ? null : <span className="idc">{taskCode(task)}</span>}
      <span className="carte-panel-text">{text}</span>
      <span className={`carte-panel-pill ${pillClass}`}>{pillText}</span>
    </>
  );
  return (
    <li>
      {task === undefined ? (
        <span className="carte-panel-row plain">{content}</span>
      ) : (
        <button
          type="button"
          className={`carte-panel-row ${alert.kind}`}
          aria-current={pickedTask === task.id ? 'true' : undefined}
          onClick={() => onSelect(task)}
        >
          {content}
        </button>
      )}
    </li>
  );
}
