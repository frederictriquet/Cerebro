import {
  PIPELINE_COLUMN_LABELS,
  PIPELINE_COLUMNS,
  type PipelineCard,
  type PipelineColumn,
  type PipelineView,
  type PipelineWaits,
} from '../../../shared/pipeline.ts';
import { plural, relativeTime } from '../format.ts';

// [SPEC-PL-10] What the Pipeline screen says about the view the server computed: the words of the header, what each
// card waits for, the gestures a card offers, and where a dragged card lands. No state, no network.

/** Who or what a card waits for, in words. */
const WAITS_TEXT: Record<PipelineWaits, string> = {
  you: 'Attend ta réponse',
  analysis: 'Attend l’analyse',
  task: 'Attend une autre tâche',
  place: 'Attend une place',
  quota: 'Attend le quota',
  window: 'Attend la fenêtre horaire',
  suspended: 'Attend la reprise du lancement',
  session: 'Attend la session',
  none: 'Prête',
};

export function waitsText(waits: PipelineWaits): string {
  return WAITS_TEXT[waits];
}

/** What a card says about its state: what it waits for, or, for a finished task, when it ended (never « Prête »). */
export function cardStatus(card: PipelineCard, now: number): { text: string; detail: string; tone: PipelineWaits } {
  if (card.column === 'done') return { text: `Terminée ${relativeTime(card.at, now)}`, detail: '', tone: 'none' };
  return { text: waitsText(card.waits), detail: card.detail, tone: card.waits };
}

export interface HeadFact {
  key: string;
  text: string;
  /** `warn` draws the eye: something stops, or waits for the owner. */
  tone: 'plain' | 'warn';
}

/** The header: the state of the automatic launch, the places, who waits for whom, the next place. */
export function headFacts(view: PipelineView): HeadFact[] {
  const facts: HeadFact[] = [];
  if (view.launch.state === 'error')
    facts.push({
      key: 'launch',
      text: `Lancement arrêté : réglages du planificateur illisibles${view.launch.error === null ? '' : ` (${view.launch.error})`}`,
      tone: 'warn',
    });
  else if (view.launch.state === 'suspended')
    facts.push({ key: 'launch', text: 'Lancement automatique suspendu', tone: 'warn' });
  else facts.push({ key: 'launch', text: 'Lancement automatique actif', tone: 'plain' });
  facts.push({
    key: 'places',
    text: `Places : ${view.places.machine.used} sur ${view.places.machine.max}`,
    tone: 'plain',
  });
  for (const project of view.places.projects)
    facts.push({
      key: `place-${project.projectId}`,
      text: `${project.name} ${project.used}/${project.max}`,
      tone: 'plain',
    });
  facts.push(
    view.waitingForYou === 0
      ? { key: 'waiting', text: 'Rien n’attend ta réponse', tone: 'plain' }
      : {
          key: 'waiting',
          text: plural(view.waitingForYou, 'tâche attend ta réponse', 'tâches attendent ta réponse'),
          tone: 'warn',
        },
  );
  if (view.blockedSubtasks > 0)
    facts.push({
      key: 'blocked',
      text: plural(view.blockedSubtasks, 'sous-tâche bloquée', 'sous-tâches bloquées'),
      tone: 'warn',
    });
  if (view.nextPlace !== null) facts.push({ key: 'next', text: `Prochaine place : ${view.nextPlace}`, tone: 'plain' });
  return facts;
}

/** A card of the queue that has its place there and can be moved: not the answer waiting to be typed (rank 0). */
export function isMovable(card: PipelineCard): boolean {
  return card.column === 'queue' && card.taskId !== null && card.rank !== null && card.rank > 0;
}

/**
 * `before` of `POST /api/tasks/:id/queue` for a card dropped in front of `target` (null: at the end), or null when the
 * drop changes nothing: on itself, or right in front of the card that already follows it.
 */
export function dropOrder(
  queue: readonly PipelineCard[],
  dragged: string,
  target: string | null,
): { before: string | null } | null {
  const movable = queue.filter(isMovable).map((card) => card.taskId as string);
  const from = movable.indexOf(dragged);
  if (from === -1 || dragged === target) return null;
  if (target !== null && !movable.includes(target)) return null;
  const next = movable[from + 1] ?? null;
  return next === target ? null : { before: target };
}

/** The neighbours a card moves past with « Monter » and « Descendre »: the `before` each gesture sends, or null. */
export function stepOrders(
  queue: readonly PipelineCard[],
  taskId: string,
): { up: { before: string } | null; down: { before: string | null } | null } {
  const movable = queue.filter(isMovable).map((card) => card.taskId as string);
  const at = movable.indexOf(taskId);
  if (at === -1) return { up: null, down: null };
  const previous = movable[at - 1];
  const after = movable[at + 1];
  return {
    up: previous === undefined ? null : { before: previous },
    down: after === undefined ? null : { before: movable[at + 2] ?? null },
  };
}

export type CardAction =
  'open' | 'session' | 'analyze' | 'retry' | 'done' | 'cancel' | 'validate' | 'dismiss' | 'up' | 'down';

export interface CardGesture {
  action: CardAction;
  label: string;
  primary?: boolean;
}

/** What a card offers, by where it stands: the actions of [SPEC-PL-7] on a run, « Classer » on an optional review. */
export function cardGestures(card: PipelineCard): CardGesture[] {
  const gestures: CardGesture[] = [];
  const run = card.column === 'answer' && card.runId !== null && card.questionId === null;
  if (card.column === 'analysis' && card.taskId !== null)
    gestures.push({ action: 'analyze', label: card.waits === 'you' ? 'Ré-analyser' : 'Analyser' });
  if (run) {
    gestures.push({ action: 'retry', label: 'Relancer', primary: true });
    if (card.subtask !== null) gestures.push({ action: 'done', label: 'Marquer terminée' });
    gestures.push({ action: 'cancel', label: 'Annuler' });
  }
  if (card.column === 'validate' && card.runId !== null && !card.optional)
    gestures.push({ action: 'validate', label: 'Valider', primary: true });
  if (card.optional && card.subtask !== null) gestures.push({ action: 'dismiss', label: 'Classer' });
  if (card.sessionId !== null) gestures.push({ action: 'session', label: 'Ouvrir la session' });
  if (card.taskId !== null) gestures.push({ action: 'open', label: 'Ouvrir' });
  return gestures;
}

export interface ColumnCount {
  column: PipelineColumn;
  label: string;
  count: number;
}

/** [SPEC-PL-10] « Pipeline » panel of the home: one count per column, in the order of the screen. */
export function columnCounts(view: PipelineView): ColumnCount[] {
  return PIPELINE_COLUMNS.map((column) => ({
    column,
    label: PIPELINE_COLUMN_LABELS[column],
    count: view.columns[column].length,
  }));
}

/** Departures the home lists; the rest is behind « et N de plus ». */
export const DEPARTURES_SHOWN = 5;

/**
 * « Prochains départs, sans toi »: the cards of the queue, in the order the server gave them (the answer waiting to
 * be typed first, then the ranks, then the cards that wait for a time or a session), the first ones only.
 */
export function nextDepartures(view: PipelineView, limit = DEPARTURES_SHOWN): { cards: PipelineCard[]; more: number } {
  const queue = view.columns.queue;
  return { cards: queue.slice(0, limit), more: Math.max(0, queue.length - limit) };
}

/** One line of « Sur une autre machine »: a sub-task at work or in the queue of that machine. */
export interface RemoteRow {
  key: string;
  column: 'running' | 'queue';
  /** `c2d8·2`, empty for a task without sub-tasks. */
  label: string;
  title: string;
  project: string;
  /** What the card waits for, in words. */
  wait: string;
}

/**
 * [SPEC-PL-10] What another machine does for tasks: the sub-tasks at work, then those in its queue, read-only. A
 * session opened by hand is not a sub-task and is left out; a project the machine does not name stays unnamed.
 */
export function remoteRows(view: PipelineView): RemoteRow[] {
  const names = new Map(view.places.projects.map((project) => [project.projectId, project.name]));
  const rows = (column: 'running' | 'queue'): RemoteRow[] =>
    view.columns[column]
      .filter((card) => !card.byHand)
      .map((card) => ({
        key: card.key,
        column,
        label: card.label,
        title: card.title,
        project: names.get(card.projectId) ?? '',
        wait: card.detail === '' ? waitsText(card.waits) : `${waitsText(card.waits)} · ${card.detail}`,
      }));
  return [...rows('running'), ...rows('queue')];
}
