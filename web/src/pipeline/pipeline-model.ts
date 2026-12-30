import {
  ownerAnswers,
  PIPELINE_COLUMN_LABELS,
  PIPELINE_COLUMNS,
  type PipelineCard,
  type PipelineColumn,
  type PipelineView,
  type PipelineWaits,
} from '../../../shared/pipeline.ts';
import type { PendingIntegration } from '../../../shared/worktrees.ts';
import { isLater, type PendingQuestion } from '../../../shared/analysis.ts';
import { awaitsAnswer } from '../backlog/decision-signal.ts';
import { plural } from '../format.ts';

// [SPEC-PL-10] What the Pipeline screen says about the view the server computed: the words of the header, what each
// card waits for, the gestures a card offers, and where a dragged card lands. No state, no network.

/** The word before a question, as the mockup writes it (« Confirmer » asks for a go, not for a confirmation page). */
export const KIND_WORDS = { question: 'Question', action: 'Action', confirm: 'Confirmer', session: 'Session' } as const;

/** The open questions of one task, for the « Attend ta réponse » of the home. */
export interface TaskDecisions {
  taskId: string;
  projectId: string;
  taskTitle: string;
  /** Sub-tasks its questions block together: one that waits for two answers counts once. */
  blocked: number;
  questions: PendingQuestion['question'][];
}

/** [SPEC-PL-3] [SPEC-PL-10] The decisions grouped by task, the tasks that block the most sub-tasks first. */
export function decisionsByTask(decisions: readonly PendingQuestion[]): TaskDecisions[] {
  const groups = new Map<string, PendingQuestion[]>();
  for (const item of decisions) {
    const group = groups.get(item.question.taskId);
    if (group === undefined) groups.set(item.question.taskId, [item]);
    else group.push(item);
  }
  return [...groups]
    .map(([taskId, items]) => {
      const first = items[0] as PendingQuestion;
      return {
        taskId,
        projectId: first.projectId,
        taskTitle: first.taskTitle,
        // An older server gives counts without ids: the largest count is then what is known for sure.
        blocked: Math.max(
          new Set(items.flatMap((item) => item.blockedIds)).size,
          ...items.map((item) => item.blockedSubtasks),
        ),
        questions: items.map((item) => item.question),
      };
    })
    .sort((a, b) => b.blocked - a.blocked);
}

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

/** The columns of the board, in the order of the screen: the finished tasks stand in the last one ([SPEC-PL-10]). */
export const BOARD_COLUMNS = ['analysis', 'answer', 'task', 'queue', 'running', 'validate'] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

/** The line under the name of a column: what makes a card come in. */
export const COLUMN_RULES: Record<BoardColumn, string> = {
  analysis: 'dès la création de la tâche',
  answer: 'ce que toi seul peux débloquer maintenant',
  task: 'part quand l’amont se termine',
  queue: 'place, quota ou heure posée',
  running: 'sessions · à la main comprises',
  validate: 'relecture demandée par la tâche',
};

/** « 1re », « 2e »: the place of a card in the queue. */
export function ordinal(rank: number): string {
  return rank === 1 ? '1re' : `${rank}e`;
}

/** How long a session has worked: « 20 s », « 4 min », « 1 h 05 ». */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

/** « 13:45 » for a moment of today, « hier » for yesterday, the short day name before that: the history lines. */
export function historyTime(at: number, now: number): string {
  const date = new Date(at);
  const two = (value: number): string => String(value).padStart(2, '0');
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return `${two(date.getHours())}:${two(date.getMinutes())}`;
  if (days === 1) return 'hier';
  return date.toLocaleDateString('fr-FR', { weekday: 'short' });
}

export type WhyTone = 'w' | 'i' | 'r' | '';

const WHY_TONES: Record<PipelineWaits, WhyTone> = {
  you: 'w',
  analysis: 'r',
  task: 'i',
  place: 'r',
  quota: 'r',
  window: 'r',
  suspended: 'r',
  session: '',
  none: '',
};

/** The questions of a task in the order they are settled: whether to start comes after what the start depends on. */
export function askOrder(items: readonly PendingQuestion[]): PendingQuestion[] {
  const last = (item: PendingQuestion): number => (item.question.kind === 'confirm' ? 1 : 0);
  return [...items].sort((a, b) => last(a) - last(b));
}

/**
 * [SPEC-PL-10] What a card of « Attend ta réponse » asks, a line each: the questions of its task that can be settled
 * now. A question of a session and those of the analysis have a card each. Empty: work that stopped without a question.
 */
export function cardAsks(card: PipelineCard, decisions: readonly PendingQuestion[]): PendingQuestion[] {
  const asked = card.questionId === null ? undefined : decisions.find((entry) => entry.question.id === card.questionId);
  if (asked === undefined) return [];
  const session = asked.question.kind === 'session';
  return askOrder(
    decisions.filter(
      (entry) =>
        entry.question.taskId === asked.question.taskId &&
        !isLater(entry) &&
        (entry.question.kind === 'session') === session,
    ),
  );
}

/**
 * The line a card says under its title: what it waits for, in a few words. A card of the queue names its rank, an
 * analysis at work how long it has lasted.
 */
export function cardWhy(card: PipelineCard, now: number): { text: string; tone: WhyTone } {
  const tone = card.column === 'validate' && card.optional ? 'r' : WHY_TONES[card.waits];
  const detail = card.detail === '' ? waitsText(card.waits) : card.detail;
  if (card.column === 'analysis' && detail === 'Analyse en cours')
    return { text: `${detail} · ${elapsed(now - card.at)}`, tone };
  if (card.column === 'queue' && card.rank !== null && card.rank > 0)
    return { text: `${ordinal(card.rank)} · ${detail}`, tone };
  return { text: detail, tone };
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
  const answers = columnCount(view, 'answer');
  facts.push(
    answers === 0
      ? { key: 'waiting', text: 'Rien n’attend ta réponse', tone: 'plain' }
      : {
          key: 'waiting',
          text: `${answers} ${awaitsAnswer(answers)}`,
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
  const stopped = card.column === 'answer' && card.runId !== null && card.questionId === null;
  // [SPEC-PL-7] Held by the update of its copy: no sub-task runs, so there is none to start again or to end. The block
  // « Intégration » has what lifts the hold.
  const held = card.copyUpdate !== undefined;
  if (card.column === 'analysis' && card.taskId !== null)
    gestures.push({ action: 'analyze', label: card.waits === 'you' ? 'Ré-analyser' : 'Analyser' });
  if (stopped && held) gestures.push({ action: 'cancel', label: 'Annuler l’exécution' });
  else if (stopped) {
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

/**
 * [SPEC-PL-7] What holds the copy of the task of a card, read now: its integration in « À valider », its update between two
 * sub-tasks wherever the card stands. Undefined: nothing does, or the list is not read yet.
 */
export function heldEntry(card: PipelineCard, pending: readonly PendingIntegration[]): PendingIntegration | undefined {
  if (card.runId === null || (card.copyUpdate === undefined && (card.column !== 'validate' || card.optional)))
    return undefined;
  return pending.find((entry) => entry.run.id === card.runId);
}

export interface ColumnCount {
  column: PipelineColumn;
  label: string;
  count: number;
}

/**
 * [SPEC-PL-10] The number a column says, on the board and on the home: the optional reviews are left out, they block
 * nothing and have their own count under « Relectures facultatives ». « Attend ta réponse » counts what is asked, not the
 * tasks: the number of the rail and of the home.
 */
export function columnCount(view: PipelineView, column: PipelineColumn): number {
  if (column === 'answer') return ownerAnswers(view.columns.answer, view.decisions).count;
  return view.columns[column].filter((card) => !card.optional).length;
}

/** [SPEC-PL-10] « Pipeline » panel of the home: one count per column, in the order of the screen. */
export function columnCounts(view: PipelineView): ColumnCount[] {
  return PIPELINE_COLUMNS.map((column) => ({
    column,
    label: PIPELINE_COLUMN_LABELS[column],
    count: columnCount(view, column),
  }));
}

/** [SPEC-PL-10] A column with nothing to show, neither card nor history: the board draws it as a narrow band. */
export function isBlank(view: PipelineView, column: BoardColumn): boolean {
  if (view.columns[column].length > 0) return false;
  if (column === 'answer') return (view.answeredToday ?? []).length === 0 && !view.decisions.some(isLater);
  if (column === 'validate') return view.columns.done.length === 0;
  // « Analyse » keeps its line « Nouvelle tâche… » and « En cours » the places.
  return column === 'task' || column === 'queue';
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
