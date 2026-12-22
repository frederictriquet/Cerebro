import { plural } from '../format.ts';
import { levelLabel } from './carte-labels.ts';
import type { TaskGraph } from './graph.ts';
import { LaunchPreview } from './LaunchPreview.tsx';
import './carte.css';

// [SPEC-DP-4] « Dans le graphe »: what the map knows of the task picked, under the inspector of the list, and the preview
// of the message its next sub-task would start with.
export function GraphFacts({ graph, taskId }: { graph: TaskGraph; taskId: string }) {
  const node = graph.nodes.get(taskId);
  if (node === undefined) return null;
  const lane = graph.lanes.find((candidate) => candidate.nodes.some((placed) => placed.task.id === taskId));
  const at = graph.criticalPath.indexOf(taskId);
  let unlocks = 'aucune tâche';
  if (!node.open) unlocks = 'rien, la tâche est terminée';
  else if (node.unlocks > 0) {
    unlocks = plural(node.unlocks, 'tâche', 'tâches');
    if (node.directUnlocks < node.unlocks) unlocks += `, dont ${node.directUnlocks} directement`;
  }
  return (
    <>
      <section className="task-relations graph-facts" aria-label="Dans le graphe">
        <h3 className="task-relations-head">Dans le graphe</h3>
        <dl className="insp-kv graph-facts-list">
          <dt>Niveau</dt>
          <dd>{levelLabel({ level: node.level, afterCycle: node.afterCycle || node.cyclic })}</dd>
          <dt>Débloque</dt>
          <dd>{unlocks}</dd>
          <dt>Chemin critique</dt>
          <dd>{at === -1 ? 'hors du chemin critique' : `étape ${at + 1} sur ${graph.criticalPath.length}`}</dd>
          <dt>Epic</dt>
          <dd>{lane?.kind === 'epic' ? lane.title : 'aucun'}</dd>
        </dl>
      </section>
      <LaunchPreview taskId={taskId} />
    </>
  );
}
