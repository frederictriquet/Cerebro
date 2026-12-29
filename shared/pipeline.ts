import { isLater, parseAnalysisWaiting, type AnalysisWaiting, type PendingQuestion } from './analysis.ts';
import {
  array,
  boolean,
  literal,
  nullable,
  number,
  object,
  optional,
  parser,
  schema,
  string,
  type Parser,
} from './parse.ts';
import { parsePendingQuestions } from './task-decision.ts';
import { copyUpdateSchema, type CopyUpdateState } from './worktrees.ts';

// [SPEC-PL-10] What the Pipeline screen shows, computed by the server: the columns and their cards, the places, the
// next place, the questions to settle.

export const PIPELINE_COLUMNS = ['analysis', 'answer', 'task', 'queue', 'running', 'validate', 'done'] as const;
export type PipelineColumn = (typeof PIPELINE_COLUMNS)[number];

export const PIPELINE_COLUMN_LABELS: Record<PipelineColumn, string> = {
  analysis: 'Analyse',
  answer: 'Attend ta réponse',
  task: 'Attend une tâche',
  queue: 'En file',
  running: 'En cours',
  validate: 'À valider',
  done: 'Terminées 48 h',
};

/** Who or what a card waits for. */
export const PIPELINE_WAITS = [
  'you',
  'analysis',
  'task',
  'place',
  'quota',
  'window',
  'suspended',
  'session',
  'none',
] as const;
export type PipelineWaits = (typeof PIPELINE_WAITS)[number];

export interface PipelineCard {
  /** Stable between two reads. */
  key: string;
  column: PipelineColumn;
  /** Null for a session opened by hand. */
  taskId: string | null;
  projectId: string;
  /** `c2d8`, or `c2d8·2` for a sub-task of a task that has several; empty for a session opened by hand. */
  label: string;
  title: string;
  subtask: { id: string; position: number; total: number; title: string } | null;
  waits: PipelineWaits;
  /** What the card waits for, in words. */
  detail: string;
  /** Place in the queue (1 for the next to start), for the cards of « En file » that have one. */
  rank: number | null;
  sessionId: string | null;
  runId: string | null;
  /** The question or the action to answer. */
  questionId: string | null;
  /** « Relecture facultative » of a sub-task that is done. */
  optional: boolean;
  /** A session opened by hand, at work. */
  byHand: boolean;
  /** When what the card shows began (milliseconds). */
  at: number;
  /** The agent and the model of the session at work on the card (« claude », « Opus 5.5 »); absent from an older machine. */
  agent?: string | null;
  model?: string | null;
  /** Sub-tasks of the task that are done, over those that count (not the cancelled ones), for a card at work. */
  progress?: { done: number; total: number } | null;
  /** [SPEC-PL-7] The update of the copy that holds its next sub-task (`detail` says it); absent from an older machine. */
  copyUpdate?: CopyUpdateState;
}

/** One line of a history of the screen (« Dernières analyses », « Répondues aujourd'hui »). */
export interface PipelineHistoryLine {
  /** Milliseconds. */
  at: number;
  /** `c2d8`, `c2d8·2`. */
  label: string;
  text: string;
}

export interface PipelinePlaces {
  machine: { used: number; max: number };
  projects: { projectId: string; name: string; used: number; max: number }[];
  /** [SPEC-PL-5] The quota ceiling of the machine (percent, `scheduler.json`); absent from an older machine. */
  quotaPercent?: number;
}

export interface PipelineView {
  generatedAt: number;
  /** `error`: scheduler.json cannot be read, nothing starts. */
  launch: { state: 'on' | 'suspended' | 'error'; error: string | null };
  places: PipelinePlaces;
  /** What waits for the owner now: the number of « Attend ta réponse » (`ownerAnswers`). */
  waitingForYou: number;
  blockedSubtasks: number;
  /** « fin de c2d8·3 ou de 6c31 », or null when no session works on a task. */
  nextPlace: string | null;
  columns: Record<PipelineColumn, PipelineCard[]>;
  /** The open questions, those of « Plus tard » included. */
  decisions: PendingQuestion[];
  /** [SPEC-PL-10] « Dernières analyses » of the column Analyse, the latest first; absent from an older machine. */
  recentAnalyses?: PipelineHistoryLine[];
  /** [SPEC-PL-10] « Répondues aujourd'hui » of the column Attend ta réponse, the latest first; absent from an older machine. */
  answeredToday?: PipelineHistoryLine[];
  /** [SPEC-PL-2] Why the queued analyses wait, null when they do not; absent from an older machine. */
  analysisWaiting?: AnalysisWaiting | null;
}

export interface OwnerAnswers {
  /** Questions, actions and confirmations the owner can settle now, the most blocking first. */
  now: PendingQuestion[];
  /** Work that stopped without asking a question: a failed run, a turn ended without closing its sub-task. */
  stopped: PipelineCard[];
  /** Actions that become possible once other steps are done. */
  later: PendingQuestion[];
  /** The one number of « Attend ta réponse », on every screen: `now` and `stopped`. */
  count: number;
}

/** [SPEC-PL-3] [SPEC-PL-10] What « Attend ta réponse » holds, from the cards of the column and the open questions. */
export function ownerAnswers(cards: readonly PipelineCard[], decisions: readonly PendingQuestion[]): OwnerAnswers {
  const now = decisions.filter((entry) => !isLater(entry)).sort((a, b) => b.blockedSubtasks - a.blockedSubtasks);
  const asked = new Set(now.map((entry) => entry.question.id));
  const stopped = cards.filter((card) => card.questionId === null || !asked.has(card.questionId));
  return { now, stopped, later: decisions.filter(isLater), count: now.length + stopped.length };
}

/** The hours a finished task stays in « Terminées ». */
export const DONE_VISIBLE_HOURS = 48;

const cardSchema = object<PipelineCard>({
  key: string,
  column: literal(...PIPELINE_COLUMNS),
  taskId: nullable(string),
  projectId: string,
  label: string,
  title: string,
  subtask: nullable(
    object<NonNullable<PipelineCard['subtask']>>({ id: string, position: number, total: number, title: string }),
  ),
  waits: literal(...PIPELINE_WAITS),
  detail: string,
  rank: nullable(number),
  sessionId: nullable(string),
  runId: nullable(string),
  questionId: nullable(string),
  optional: boolean,
  byHand: boolean,
  at: number,
  agent: optional(nullable(string)),
  model: optional(nullable(string)),
  progress: optional(nullable(object<NonNullable<PipelineCard['progress']>>({ done: number, total: number }))),
  copyUpdate: optional(copyUpdateSchema),
});

const historySchema = object<PipelineHistoryLine>({ at: number, label: string, text: string });

const viewSchema = object<PipelineView>({
  generatedAt: number,
  launch: object<PipelineView['launch']>({
    state: literal('on', 'suspended', 'error'),
    error: nullable(string),
  }),
  places: object<PipelinePlaces>({
    machine: object<PipelinePlaces['machine']>({ used: number, max: number }),
    projects: array(
      object<PipelinePlaces['projects'][number]>({ projectId: string, name: string, used: number, max: number }),
    ),
    quotaPercent: optional(number),
  }),
  waitingForYou: number,
  blockedSubtasks: number,
  nextPlace: nullable(string),
  columns: object<PipelineView['columns']>({
    analysis: array(cardSchema),
    answer: array(cardSchema),
    task: array(cardSchema),
    queue: array(cardSchema),
    running: array(cardSchema),
    validate: array(cardSchema),
    done: array(cardSchema),
  }),
  decisions: schema<PendingQuestion[]>(parsePendingQuestions),
  recentAnalyses: optional(array(historySchema)),
  answeredToday: optional(array(historySchema)),
  analysisWaiting: optional(nullable(schema<AnalysisWaiting>(parseAnalysisWaiting))),
});

/** `GET /api/pipeline`, here or relayed from another machine: a body that does not follow the contract is refused. */
export const parsePipelineView: Parser<PipelineView> = parser(viewSchema);
