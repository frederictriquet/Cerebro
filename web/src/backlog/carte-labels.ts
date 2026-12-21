import { plural } from '../format.ts';
import type { GraphColumn, TaskGraph } from './graph.ts';
import { taskCode } from './tasks.ts';

// [SPEC-DP-4] The words of the Carte: what the headers of its columns, its cards and its legend say.

/** The header of a column: « Niveau 0 · sans prérequis », « Niveau 2 », « Niveau 5 · cycle ». */
export function levelLabel(column: GraphColumn): string {
  if (column.afterCycle) return `Niveau ${column.level} · cycle`;
  return column.level === 0 ? 'Niveau 0 · sans prérequis' : `Niveau ${column.level}`;
}

/** « débloque 3 tâches ». */
export function unlockLabel(count: number): string {
  return `débloque ${plural(count, 'tâche', 'tâches')}`;
}

/** « débloque 3 »: the same, for the little room of a card. */
export function unlockNote(count: number): string {
  return `débloque ${count}`;
}

/** « Hors graphe · 212 ». */
export function stripLabel(count: number): string {
  return `Hors graphe · ${count}`;
}

/** The lane of an epic: « 3/8 » finished tasks, or nothing for a lane that is no epic. */
export function progressLabel(done: number, total: number): string {
  return total === 0 ? '' : `${done}/${total}`;
}

/** « Chemin critique : c2d8 → 5e0a → 2f6d · 3 tâches », or null when no task waits for another. */
export function criticalPathLabel(graph: TaskGraph): string | null {
  const path = graph.criticalPath;
  if (path.length < 2) return null;
  return `Chemin critique : ${path.map((id) => taskCode({ id })).join(' → ')} · ${plural(path.length, 'tâche', 'tâches')}`;
}
