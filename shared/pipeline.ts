import type { PendingQuestion } from './analysis.ts';
import { array, boolean, literal, nullable, number, object, parser, schema, string, type Parser } from './parse.ts';
import { parsePendingQuestions } from './task-decision.ts';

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
}

export interface PipelinePlaces {
  machine: { used: number; max: number };
  projects: { projectId: string; name: string; used: number; max: number }[];
}

export interface PipelineView {
  generatedAt: number;
  /** `error`: scheduler.json cannot be read, nothing starts. */
  launch: { state: 'on' | 'suspended' | 'error'; error: string | null };
  places: PipelinePlaces;
  /** Tasks waiting for the owner: « Attend ta réponse » and « À valider ». */
  waitingForYou: number;
  blockedSubtasks: number;
  /** « fin de c2d8·3 ou de 6c31 », or null when no session works on a task. */
  nextPlace: string | null;
  columns: Record<PipelineColumn, PipelineCard[]>;
  /** « À trancher ». */
  decisions: PendingQuestion[];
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
});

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
});

/** `GET /api/pipeline`, here or relayed from another machine: a body that does not follow the contract is refused. */
export const parsePipelineView: Parser<PipelineView> = parser(viewSchema);
