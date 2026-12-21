import { useEpicRuns } from '../epic-runs.ts';
import { plural } from '../format.ts';
import type { Task } from '../../../shared/types.ts';
import { unlockLabel } from './carte-labels.ts';
import { graphAlerts, type GraphAlert, type TaskGraph } from './graph.ts';
import { taskCode, taskTitle } from './tasks.ts';

// [SPEC-DP-4] The panels under the Carte: « Goulots » (the tasks that hold back the most) and « Alertes du graphe » (a
// cycle, an epic step that waits for the user and holds tasks back). A row is a button: it picks its card and brings it
// into view. « Décisions qui bloquent des agents » and « en analyse » come with the lot 4.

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
  return (
    <div className="carte-panels">
      <section className="carte-panel" aria-label="Goulots">
        <h3 className="carte-panel-title">
          Goulots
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
                  <span className="carte-card-code">{taskCode(node.task)}</span>
                  <span className="carte-panel-text">
                    {taskTitle(node.task.text)}
                    {node.external ? ` ↗ ${projectName.get(node.task.projectId) ?? 'autre projet'}` : ''}
                  </span>
                  <span className="carte-panel-count">{unlockLabel(node.unlocks)}</span>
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

function alertKey(alert: GraphAlert): string {
  return alert.kind === 'cycle' ? `cycle:${alert.taskIds.join(',')}` : `validation:${alert.epicId}:${alert.taskId}`;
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
      : `Étape à valider : ${task === undefined ? taskCode({ id: alert.taskId }) : taskTitle(task.text)} · retient ${plural(alert.holds, 'tâche', 'tâches')}`;
  return (
    <li>
      {task === undefined ? (
        <span className="carte-panel-row plain">{text}</span>
      ) : (
        <button
          type="button"
          className={`carte-panel-row ${alert.kind}`}
          aria-current={pickedTask === task.id ? 'true' : undefined}
          onClick={() => onSelect(task)}
        >
          {text}
        </button>
      )}
    </li>
  );
}
