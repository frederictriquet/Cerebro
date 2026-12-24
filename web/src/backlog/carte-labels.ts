import { analysisWaitingShort } from '../../../shared/analysis.ts';
import { plural } from '../format.ts';
import type { Task } from '../../../shared/types.ts';
import type { GraphColumn, GraphLane, TaskGraph } from './graph.ts';
import { taskCode } from './tasks.ts';
import { rowStatus, type RowStatus, type TriageCell } from './triage-cell.ts';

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

/** « 15 janv. », and the year when it is not this one: the room of a card is short. */
export function shortDue(iso: string, today: string): string {
  const [year = 0, month = 1, day = 1] = iso.split('-').map(Number);
  const sameYear = year === Number(today.slice(0, 4));
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('fr-FR', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/**
 * [SPEC-DP-4] The line under the title of a card, as the mockup has it: what the « Triage » column of the list says of the
 * task (« autonome · 0,95 », « attend d41f, 9a77 », « en cours »), then its due date (« · 9 janv. ») while it is open.
 * `tone` colours the mark and the left edge.
 */
export function cardLine(
  task: Task,
  pill: { label: string; className: string },
  cell: TriageCell | null,
  today: string,
): { text: string; tone: RowStatus['tone'] } {
  const status = rowStatus(task, pill, cell);
  const text = `${status.text.charAt(0).toLowerCase()}${status.text.slice(1)}`;
  const due = task.status === 'done' || task.dueDate === null ? '' : ` · ${shortDue(task.dueDate, today)}`;
  return { text: `${text}${due}`, tone: status.tone };
}

/** The line under the name of a lane: « 1/5 · échéance 15 janv. · 1 terminée masquée »; empty for a lane that is no epic. */
export function laneNote(lane: GraphLane, today: string): string {
  const parts: string[] = [];
  if (lane.kind === 'epic' && lane.total > 0) parts.push(progressLabel(lane.done, lane.total));
  if (lane.dueDate !== null) parts.push(`échéance ${shortDue(lane.dueDate, today)}`);
  if (lane.hidden > 0) parts.push(plural(lane.hidden, 'terminée masquée', 'terminées masquées'));
  return parts.join(' · ');
}

/** « Chemin critique : c2d8 → 5e0a → 2f6d · 3 tâches », or null when no task waits for another. */
export function criticalPathLabel(graph: TaskGraph): string | null {
  const path = graph.criticalPath;
  if (path.length < 2) return null;
  return `Chemin critique : ${path.map((id) => taskCode({ id })).join(' → ')} · ${plural(path.length, 'tâche', 'tâches')}`;
}

export type CardTriageTone = 'autonomous' | 'human' | 'prerequisite' | 'running';

/**
 * [SPEC-DP-4] What an open task that nobody works on says on its card instead of « À faire »: « En analyse » while an
 * analysis is queued or running, else the verdict of the last one. Null for a task not analysed, or that is no more
 * to decide (its own state says more).
 */
export function cardTriage(task: Task): { label: string; tone: CardTriageTone } | null {
  const triage = task.triage;
  if (task.status !== 'todo' || triage === null || triage === undefined) return null;
  if (triage.analysis?.status === 'queued' || triage.analysis?.status === 'running') {
    // [SPEC-PL-2] A queued analysis that cannot start says why, short.
    const waiting = triage.analysis.status === 'queued' ? (triage.analysis.waiting ?? null) : null;
    return {
      label: waiting === null ? 'En analyse' : `En attente · ${analysisWaitingShort(waiting)}`,
      tone: 'running',
    };
  }
  switch (triage.verdict) {
    case 'autonomous':
      return { label: 'Autonome', tone: 'autonomous' };
    case 'human':
      return { label: 'Humain', tone: 'human' };
    case 'prerequisite':
      return { label: 'Prérequis', tone: 'prerequisite' };
    default:
      return null;
  }
}

/** « 2 sous-tâches » held by a question, or « toute la tâche » when it holds the task as a whole. */
export function holdsLabel(blockedSubtasks: number): string {
  return blockedSubtasks === 0 ? 'retient la tâche' : `retient ${plural(blockedSubtasks, 'sous-tâche', 'sous-tâches')}`;
}
