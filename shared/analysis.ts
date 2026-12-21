// [SPEC-PL-13] What the analysis of the tasks exchanges between the server and the web interface.
import type { SessionTaskStatus } from './backlog.ts';
import type { Agent, Effort } from './types.ts';
import { asNumber, asString, isRecord, parseItems } from './parse.ts';

export const TASK_EVENT_KINDS = [
  'created',
  'due-date',
  'dependency-added',
  'dependency-refused',
  'dependency-removed',
  'launched',
  'validated',
  'note',
] as const;
export type TaskEventKind = (typeof TASK_EVENT_KINDS)[number];

/** One line of the history of a task ([SPEC-PL-13], `task_events`). `text` is the detail, ready to display. */
export interface TaskEvent {
  id: string;
  taskId: string;
  at: number;
  kind: TaskEventKind;
  text: string;
}

/** First line of the text of a task, cut to 50 characters: how a message or a history line names a task. */
export function taskExcerpt(text: string): string {
  const line = (text.trim().split('\n', 1)[0] ?? '').trim();
  return line.length > 50 ? `${line.slice(0, 49)}…` : line;
}

export function parseTaskEvent(v: unknown): TaskEvent | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const taskId = asString(v.taskId);
  const at = asNumber(v.at);
  const kind = TASK_EVENT_KINDS.find((candidate) => candidate === v.kind);
  if (id === null || taskId === null || at === null || kind === undefined) return null;
  return { id, taskId, at, kind, text: typeof v.text === 'string' ? v.text : '' };
}

export function parseTaskEventList(v: unknown): TaskEvent[] {
  return parseItems(v, parseTaskEvent);
}

export const ANALYSIS_TRIGGERS = [
  'created',
  'dependency-done',
  'description-changed',
  'manual',
  'bulk',
  'correction',
] as const;
export type AnalysisTrigger = (typeof ANALYSIS_TRIGGERS)[number];

export const ANALYSIS_STATUSES = ['queued', 'running', 'done', 'failed', 'interrupted', 'obsolete'] as const;
export type AnalysisStatus = (typeof ANALYSIS_STATUSES)[number];

/** What the analysis concludes about a task: an agent can do it alone, it needs its owner, or it waits for a task. */
export const TASK_VERDICTS = ['autonomous', 'human', 'prerequisite'] as const;
export type TaskVerdict = (typeof TASK_VERDICTS)[number];

export const MAX_SUBTASKS = 12;
export const MAX_QUESTIONS = 6;

export type QuestionKind = 'question' | 'action' | 'confirm' | 'session';
export type QuestionStatus = 'open' | 'answered' | 'dropped';

export interface QuestionOption {
  label: string;
  detail: string;
  /** The answer Cerebro suggests; at most one per question. */
  proposed: boolean;
}

/** [SPEC-PL-2] A sub-task as the agent writes it; `key` names it inside the answer only. */
export interface AnalysisSubtask {
  key: string;
  title: string;
  detail: string;
  doneCriterion: string;
  confidence: number;
  /** Keys of the sub-tasks to finish first. */
  after: string[];
  /** Keys of the questions whose answer the sub-task waits for. */
  questions: string[];
}

export interface AnalysisQuestion {
  key: string;
  kind: 'question' | 'action';
  text: string;
  options: QuestionOption[];
  /** Keys of the sub-tasks that wait for the answer. */
  blocks: string[];
}

/** [SPEC-PL-2] The validated answer of the analysis agent. */
export interface AnalysisResult {
  verdict: TaskVerdict;
  confidence: number;
  reasons: string[];
  files: string[];
  subtasks: AnalysisSubtask[];
  questions: AnalysisQuestion[];
  /** Ids of open tasks of the project to finish first. */
  dependsOn: string[];
}

/** [SPEC-PL-13] One row of `task_analyses`. */
export interface TaskAnalysis {
  id: string;
  taskId: string;
  trigger: AnalysisTrigger;
  status: AnalysisStatus;
  taskVersion: string | null;
  agent: Agent | null;
  model: string | null;
  effort: Effort | null;
  verdict: TaskVerdict | null;
  confidence: number | null;
  result: AnalysisResult | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface TaskPrerequisite {
  kind: 'question' | 'subtask';
  ref: string;
}

/** [SPEC-PL-13] One row of `task_subtasks`, with its prerequisites. */
export interface TaskSubtask {
  id: string;
  taskId: string;
  position: number;
  title: string;
  detail: string;
  doneCriterion: string;
  confidence: number | null;
  status: SessionTaskStatus;
  summary: string | null;
  sessionId: string | null;
  analysisId: string | null;
  reviewDismissedAt: number | null;
  prerequisites: TaskPrerequisite[];
  createdAt: number;
  updatedAt: number;
}

/** [SPEC-PL-13] One row of `task_questions`. */
export interface TaskQuestion {
  id: string;
  taskId: string;
  kind: QuestionKind;
  text: string;
  options: QuestionOption[];
  status: QuestionStatus;
  answer: string | null;
  note: string | null;
  analysisId: string | null;
  sessionId: string | null;
  createdAt: number;
  answeredAt: number | null;
  deliveredAt: number | null;
  notifiedAt: number | null;
}

/** The answer of the agent does not follow [SPEC-PL-2]: the message names what is wrong, for the analysis to show. */
export class AnalysisFormatError extends Error {}

function fail(message: string): never {
  throw new AnalysisFormatError(`Réponse de l’analyse invalide : ${message}`);
}

function textOf(value: unknown, field: string, required: boolean): string {
  if (typeof value !== 'string') return fail(`${field} doit être un texte`);
  const text = value.trim();
  if (required && text === '') return fail(`${field} est vide`);
  return text;
}

function unit(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
    return fail(`${field} doit être un nombre entre 0 et 1`);
  return value;
}

function listOf(value: unknown, field: string, max = Infinity): unknown[] {
  if (!Array.isArray(value)) return fail(`${field} doit être une liste`);
  if (value.length > max) return fail(`${field} compte plus de ${max} éléments`);
  return value;
}

function stringsOf(value: unknown, field: string): string[] {
  return listOf(value, field).map((item, index) => textOf(item, `${field}[${index}]`, true));
}

function keyList(value: unknown, field: string, known: ReadonlySet<string>, kind: string): string[] {
  const keys = [...new Set(stringsOf(value, field))];
  for (const key of keys) if (!known.has(key)) fail(`${field} cite ${kind} « ${key} » qui n’existe pas`);
  return keys;
}

/**
 * [SPEC-PL-2] Checks the answer of the analysis agent and returns it clean, or throws an `AnalysisFormatError`.
 * Keys are unique; `after`, `questions` and `blocks` cite keys of the same answer; sub-tasks never wait for
 * themselves, nor in a cycle. `dependsOn` is only a list of ids here: the tasks it names are checked when applied.
 */
export function parseAnalysisResult(raw: unknown): AnalysisResult {
  if (!isRecord(raw)) return fail('un objet est attendu');
  const verdict = TASK_VERDICTS.find((candidate) => candidate === raw.verdict);
  if (verdict === undefined) return fail(`verdict doit valoir ${TASK_VERDICTS.join(', ')}`);
  const confidence = unit(raw.confidence, 'confidence');
  const rawSubtasks = listOf(raw.subtasks, 'subtasks', MAX_SUBTASKS);
  if (rawSubtasks.length === 0) return fail('subtasks est vide : une tâche compte au moins une sous-tâche');
  const rawQuestions = listOf(raw.questions, 'questions', MAX_QUESTIONS);

  const subtaskKeys = new Set<string>();
  const questionKeys = new Set<string>();
  const keysOf = (items: unknown[], field: string, into: Set<string>): void => {
    items.forEach((item, index) => {
      const key = isRecord(item)
        ? textOf(item.key, `${field}[${index}].key`, true)
        : fail(`${field}[${index}] n’est pas un objet`);
      if (subtaskKeys.has(key) || questionKeys.has(key)) fail(`la clé « ${key} » est utilisée deux fois`);
      into.add(key);
    });
  };
  keysOf(rawSubtasks, 'subtasks', subtaskKeys);
  keysOf(rawQuestions, 'questions', questionKeys);

  const subtasks = rawSubtasks.map((item, index): AnalysisSubtask => {
    const field = `subtasks[${index}]`;
    const record = item as Record<string, unknown>;
    const key = textOf(record.key, `${field}.key`, true);
    const after = keyList(record.after, `${field}.after`, subtaskKeys, 'la sous-tâche');
    if (after.includes(key)) fail(`${field} attend elle-même`);
    return {
      key,
      title: textOf(record.title, `${field}.title`, true),
      detail: textOf(record.detail, `${field}.detail`, false),
      doneCriterion: textOf(record.doneCriterion, `${field}.doneCriterion`, false),
      confidence: unit(record.confidence, `${field}.confidence`),
      after,
      questions: keyList(record.questions, `${field}.questions`, questionKeys, 'la question'),
    };
  });
  // A cycle among `after`: peeling off the sub-tasks that wait for nothing left must empty the set.
  const waiting = new Map(subtasks.map((subtask) => [subtask.key, new Set(subtask.after)]));
  for (let peeled = true; waiting.size > 0 && peeled;) {
    peeled = false;
    for (const [key, needs] of waiting)
      if (needs.size === 0) {
        waiting.delete(key);
        for (const other of waiting.values()) other.delete(key);
        peeled = true;
      }
  }
  if (waiting.size > 0) fail(`les sous-tâches ${[...waiting.keys()].join(', ')} s’attendent en boucle`);

  const questions = rawQuestions.map((item, index): AnalysisQuestion => {
    const field = `questions[${index}]`;
    const record = item as Record<string, unknown>;
    const kind =
      record.kind === 'question' || record.kind === 'action'
        ? record.kind
        : fail(`${field}.kind doit valoir question ou action`);
    const options = listOf(record.options, `${field}.options`, 8).map((option, at): QuestionOption => {
      if (!isRecord(option)) return fail(`${field}.options[${at}] n’est pas un objet`);
      return {
        label: textOf(option.label, `${field}.options[${at}].label`, true),
        detail: textOf(option.detail, `${field}.options[${at}].detail`, false),
        proposed: option.proposed === true,
      };
    });
    if (options.filter((option) => option.proposed).length > 1) fail(`${field} propose plusieurs réponses`);
    return {
      key: textOf(record.key, `${field}.key`, true),
      kind,
      text: textOf(record.text, `${field}.text`, true),
      options,
      blocks: keyList(record.blocks, `${field}.blocks`, subtaskKeys, 'la sous-tâche'),
    };
  });

  return {
    verdict,
    confidence,
    reasons: stringsOf(raw.reasons, 'reasons'),
    files: stringsOf(raw.files, 'files'),
    subtasks,
    questions,
    dependsOn: [...new Set(stringsOf(raw.dependsOn, 'dependsOn'))],
  };
}
