// [SPEC-PL-13] What the analysis of the tasks exchanges between the server and the web interface.
import type { SessionTaskStatus } from './backlog.ts';
import { isReviewTask } from './epic-review.ts';
import type { Agent, Effort, Task } from './types.ts';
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

export const QUESTION_KINDS = ['question', 'action', 'confirm', 'session'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export const QUESTION_STATUSES = ['open', 'answered', 'dropped'] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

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
  /** The owner's correction ([SPEC-PL-4]), for an analysis of trigger `correction`. */
  correction: { note: string; dependsOn: string[] } | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

/**
 * [SPEC-PL-2] Why a queued analysis does not start yet. The queue takes one analysis at a time, so every queued analysis
 * of the machine waits for the same reason. `quota`: the account the analysis would run on has reached the ceiling.
 */
export interface AnalysisWaiting {
  kind: 'quota';
  /** The account as the interface names it: « claude », « claude 2 »… */
  name: string;
  percent: number;
  cap: number;
}

/** « quota de claude 2 à 91 % (plafond 90 %) »: after « En attente : ». */
export function analysisWaitingText(waiting: AnalysisWaiting): string {
  return `quota de ${waiting.name} à ${waiting.percent} % (plafond ${waiting.cap} %)`;
}

/** « quota 91 % »: where the line is short (a cell of the list, a card). */
export function analysisWaitingShort(waiting: AnalysisWaiting): string {
  return `quota ${waiting.percent} %`;
}

export function parseAnalysisWaiting(v: unknown): AnalysisWaiting | null {
  if (!isRecord(v) || v.kind !== 'quota') return null;
  const name = asString(v.name);
  const percent = asNumber(v.percent);
  const cap = asNumber(v.cap);
  return name === null || percent === null || cap === null ? null : { kind: 'quota', name, percent, cap };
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

/**
 * [SPEC-PL-3] « Demander des détails »: what an agent explained about an open question, at its owner's request. A
 * second request replaces the first; what was explained before stays while the agent works and when it fails.
 */
export interface QuestionDetails {
  status: 'running' | 'done' | 'failed';
  /** What the owner said was not clear; empty when they asked for more without a word. */
  asked: string;
  at: number;
  /** The explanation (Markdown); empty until one was received. */
  text: string;
  /** What each option means, in the order of the options of the question; empty: nothing more than its own detail. */
  options: string[];
  /** Why the last request failed. */
  error: string | null;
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
  /** Null: no detail was asked. Absent from an older machine, which cannot give any. */
  details?: QuestionDetails | null;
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
 * Keys are unique among the sub-tasks and among the questions; a sub-task and a question may share one, since `after`
 * and `blocks` only cite sub-tasks and `questions` only questions, all of the same answer. Sub-tasks never wait for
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
      if (into.has(key)) fail(`la clé « ${key} » est utilisée deux fois dans ${field}`);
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

/** [SPEC-PL-1] A sub-task is named `c2d8·2`: the first four characters of its task, then its rank; alone, the task's. */
export function subtaskLabel(taskId: string, orderedSubtaskIds: readonly string[], subtaskId: string): string {
  const rank = orderedSubtaskIds.indexOf(subtaskId);
  return orderedSubtaskIds.length <= 1 || rank < 0 ? taskId.slice(0, 4) : `${taskId.slice(0, 4)}·${rank + 1}`;
}

/** What the Triage cell and the decision inspector read about a task, computed from the analysis rows. */
export interface TaskTriage {
  /** The verdict shown: the owner's correction while it is the latest word, else computed. Null: not analyzed yet. */
  verdict: TaskVerdict | null;
  /** The lowest confidence of the sub-tasks that remain; null when none remain or none has one. */
  confidence: number | null;
  corrected: boolean;
  /**
   * The latest analysis of the task (a correction is not one): state, trigger, failure message, and while it is queued
   * the reason it does not start yet.
   */
  analysis: {
    status: AnalysisStatus;
    trigger: AnalysisTrigger;
    error: string | null;
    /** Absent from an older server. */
    waiting?: AnalysisWaiting | null;
  } | null;
  /** Questions, actions and confirmations the owner can settle now. */
  openQuestions: number;
  /** Actions that other sub-tasks have to make possible first (`stepsBefore`); absent from an older server. */
  laterActions?: number;
  blockedSubtasks: number;
  /** Sub-tasks a session took and did not close; absent from an older server. */
  subtasksRunning?: number;
  subtasksDone: number;
  subtasksTotal: number;
}

export function parseTaskTriage(v: unknown): TaskTriage | null {
  if (!isRecord(v)) return null;
  const verdict = TASK_VERDICTS.find((candidate) => candidate === v.verdict) ?? null;
  const analysis = isRecord(v.analysis) ? v.analysis : null;
  const status = analysis === null ? undefined : ANALYSIS_STATUSES.find((candidate) => candidate === analysis.status);
  const trigger = analysis === null ? undefined : ANALYSIS_TRIGGERS.find((candidate) => candidate === analysis.trigger);
  return {
    verdict,
    confidence: asNumber(v.confidence),
    corrected: v.corrected === true,
    analysis:
      status === undefined || trigger === undefined
        ? null
        : {
            status,
            trigger,
            error: typeof analysis?.error === 'string' ? analysis.error : null,
            waiting: parseAnalysisWaiting(analysis?.waiting),
          },
    openQuestions: asNumber(v.openQuestions) ?? 0,
    laterActions: asNumber(v.laterActions) ?? 0,
    blockedSubtasks: asNumber(v.blockedSubtasks) ?? 0,
    subtasksRunning: asNumber(v.subtasksRunning) ?? 0,
    subtasksDone: asNumber(v.subtasksDone) ?? 0,
    subtasksTotal: asNumber(v.subtasksTotal) ?? 0,
  };
}

/** The rows [SPEC-PL-1] reads: the analyses oldest first, the sub-tasks with their prerequisites, the open questions. */
export interface TriageInput {
  /** Tasks this one waits for that are not done. */
  openDependencies: number;
  analyses: {
    trigger: AnalysisTrigger;
    status: AnalysisStatus;
    verdict: TaskVerdict | null;
    error: string | null;
    /** Absent from the rows of an older caller. */
    waiting?: AnalysisWaiting | null;
  }[];
  subtasks: { id: string; status: SessionTaskStatus; confidence: number | null }[];
  prerequisites: { subtaskId: string; kind: 'question' | 'subtask'; ref: string }[];
  /** Questions with status `open`. */
  openQuestions: { id: string; kind?: TaskQuestion['kind'] }[];
}

const isRemaining = (status: SessionTaskStatus): boolean => status !== 'done' && status !== 'cancelled';

/**
 * [SPEC-PL-3] The sub-tasks to finish before the owner can do what `question` asks. Only an action can be too early: when
 * every sub-task it blocks first waits for another one that remains (« try the application » once it is built). A
 * question or a confirmation can always be answered ahead. Empty: it can be done now.
 */
export function stepsBefore(
  input: Pick<TriageInput, 'subtasks' | 'prerequisites'>,
  question: { id: string; kind?: TaskQuestion['kind'] },
): string[] {
  if (question.kind !== 'action') return [];
  const remaining = new Set(input.subtasks.filter((s) => isRemaining(s.status)).map((s) => s.id));
  const steps = input.prerequisites
    .filter((row) => row.kind === 'question' && row.ref === question.id && remaining.has(row.subtaskId))
    .map(({ subtaskId }) =>
      input.prerequisites
        .filter((row) => row.kind === 'subtask' && row.subtaskId === subtaskId && remaining.has(row.ref))
        .map((row) => row.ref),
    );
  if (steps.some((before) => before.length === 0)) return [];
  // A step that itself waits for the action comes after it, not before.
  const held = new Set(subtasksBlockedBy(input, question.id));
  return [...new Set(steps.flat())].filter((id) => !held.has(id));
}

/** [SPEC-PL-3] The open actions whose turn comes when `subtaskId` ends: nothing else has to be finished before them. */
export function actionsDueAfter(
  input: Pick<TriageInput, 'subtasks' | 'prerequisites' | 'openQuestions'>,
  subtaskId: string,
): string[] {
  const ended = {
    ...input,
    subtasks: input.subtasks.map((subtask) =>
      subtask.id === subtaskId ? { ...subtask, status: 'done' as const } : subtask,
    ),
  };
  return input.openQuestions
    .filter((question) => stepsBefore(input, question).length > 0 && stepsBefore(ended, question).length === 0)
    .map((question) => question.id);
}

/** What the open questions and the unfinished sub-tasks hold back: the whole task, some sub-tasks, or nothing. */
function blocking(input: TriageInput): {
  wholeTask: boolean;
  blocksRemaining: boolean;
  waiting: (subtask: { id: string; status: SessionTaskStatus }) => boolean;
} {
  const remaining = input.subtasks.filter((subtask) => isRemaining(subtask.status));
  const remainingIds = new Set(remaining.map((subtask) => subtask.id));
  const openIds = new Set(input.openQuestions.map((question) => question.id));
  const subtasksByQuestion = new Map<string, string[]>();
  const blockers = new Map<string, { questions: string[]; subtasks: string[] }>();
  const mentioned = new Set<string>();
  for (const row of input.prerequisites) {
    const entry = blockers.get(row.subtaskId) ?? { questions: [], subtasks: [] };
    if (row.kind === 'question') {
      entry.questions.push(row.ref);
      subtasksByQuestion.set(row.ref, [...(subtasksByQuestion.get(row.ref) ?? []), row.subtaskId]);
      mentioned.add(row.ref);
    } else entry.subtasks.push(row.ref);
    blockers.set(row.subtaskId, entry);
  }
  // A question that names no sub-task is the whole task's.
  const wholeTask = input.openQuestions.some((question) => !mentioned.has(question.id));
  const blocksRemaining = input.openQuestions.some(
    (question) =>
      (subtasksByQuestion.get(question.id) ?? []).some((id) => remainingIds.has(id)) &&
      stepsBefore(input, question).length === 0,
  );

  const waiting = (subtask: { id: string; status: SessionTaskStatus }): boolean => {
    if (subtask.status !== 'todo' && subtask.status !== 'blocked') return false;
    if (wholeTask) return true;
    const entry = blockers.get(subtask.id);
    return (
      entry !== undefined &&
      (entry.questions.some((id) => openIds.has(id)) || entry.subtasks.some((id) => remainingIds.has(id)))
    );
  };
  return { wholeTask, blocksRemaining, waiting };
}

/**
 * [SPEC-PL-6] The sub-tasks still to do that wait: for an open question, for a sub-task that remains, or because an
 * open question names no sub-task and so holds back the whole task. A sub-task `todo` that is not here is ready.
 */
export function waitingSubtaskIds(input: TriageInput): Set<string> {
  const { waiting } = blocking(input);
  return new Set(input.subtasks.filter(waiting).map((subtask) => subtask.id));
}

/**
 * [SPEC-PL-1] The verdict, confidence and counts of a task.
 * Verdict: « humain » when an open question, action or confirmation blocks a sub-task that remains, or blocks the
 * whole task (it names no sub-task), and can be settled now (`stepsBefore`); else « prérequis » when a task it depends on is open; else « autonome ». A
 * correction by the owner replaces it until the next analysis that succeeds. Null when no analysis ever ran.
 */
export function computeTriage(input: TriageInput): TaskTriage | null {
  if (input.analyses.length === 0) return null;
  const own = input.analyses.filter((analysis) => analysis.trigger !== 'correction');
  const lastOwn = own.at(-1) ?? null;
  const lastDone = [...input.analyses].reverse().find((a) => a.status === 'done' && a.trigger !== 'correction');
  const lastDoneAt = lastDone === undefined ? -1 : input.analyses.lastIndexOf(lastDone);
  const lastCorrectionAt = input.analyses.findLastIndex((a) => a.trigger === 'correction');
  const corrected = lastCorrectionAt > lastDoneAt;

  const remaining = input.subtasks.filter((subtask) => isRemaining(subtask.status));
  const { wholeTask, blocksRemaining, waiting } = blocking(input);
  const later = input.openQuestions.filter((question) => stepsBefore(input, question).length > 0).length;
  const confidences = remaining.flatMap((subtask) => (subtask.confidence === null ? [] : [subtask.confidence]));
  const effective =
    lastDone === undefined
      ? null
      : wholeTask || blocksRemaining
        ? 'human'
        : input.openDependencies > 0
          ? 'prerequisite'
          : 'autonomous';
  return {
    verdict: corrected ? (input.analyses[lastCorrectionAt]?.verdict ?? effective) : effective,
    confidence: confidences.length === 0 ? null : Math.min(...confidences),
    corrected,
    analysis:
      lastOwn === null
        ? null
        : {
            status: lastOwn.status,
            trigger: lastOwn.trigger,
            error: lastOwn.error,
            waiting: lastOwn.status === 'queued' ? (lastOwn.waiting ?? null) : null,
          },
    openQuestions: input.openQuestions.length - later,
    laterActions: later,
    blockedSubtasks: input.subtasks.filter(waiting).length,
    subtasksRunning: input.subtasks.filter((subtask) => subtask.status === 'in_progress').length,
    subtasksDone: input.subtasks.filter((subtask) => subtask.status === 'done').length,
    subtasksTotal: input.subtasks.filter((subtask) => subtask.status !== 'cancelled').length,
  };
}

/** [SPEC-PL-3] The paragraph an answer adds to the text of the task, in the form `cerebro-backlog --note` writes. */
export function decisionParagraph(
  day: string,
  label: string,
  question: string,
  answer: string,
  note: string | null,
  /** What the owner read of the option they chose, when they asked for details. */
  meaning = '',
): string {
  const title = taskExcerpt(question);
  const said = answer.trim().replace(/[.\s]+$/, '');
  const read = meaning
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.\s]+$/, '');
  const meant = read === '' ? '' : ` Sens de ce choix : ${read}.`;
  const extra = note === null || note.trim() === '' ? '' : ` Précision : ${note.trim().replace(/[.\s]+$/, '')}.`;
  return `\n\nDécision du ${day} (${label}, ${title}) : ${said}.${meant}${extra}`;
}

/** [SPEC-PL-3] An action its owner already did, or said something about: what was asked and what they answered. */
export interface SettledAction {
  day: string;
  request: string;
  answer: string;
  note: string | null;
}

/**
 * [SPEC-PL-3] The answers to the actions of a task, the oldest first. They are not in its text: the analysis and the
 * launch message carry them, so that nothing already done is asked again and a problem it reports is read.
 */
export function settledActions(questions: readonly TaskQuestion[]): SettledAction[] {
  return questions
    .filter((question) => question.kind === 'action' && question.status === 'answered')
    .sort((a, b) => (a.answeredAt ?? 0) - (b.answeredAt ?? 0))
    .map((question) => ({
      day: localDay(question.answeredAt ?? question.createdAt),
      request: question.text,
      answer: question.answer ?? 'Fait',
      note: question.note,
    }));
}

function localDay(at: number): string {
  const date = new Date(at);
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** [SPEC-PL-3] An open question with what it blocks, for the « Attend ta réponse » lists. */
export interface PendingQuestion {
  question: TaskQuestion;
  projectId: string;
  taskTitle: string;
  /** Sub-tasks it blocks, directly or through the sub-tasks that wait for them. */
  blockedSubtasks: number;
  /** Ids of those sub-tasks, to count once a sub-task that several questions block; empty from an older server. */
  blockedIds: string[];
  /** Names (`c2d8·2`) of the sub-tasks it blocks directly; empty when it blocks the whole task. */
  subtaskLabels: string[];
  /** « Plus tard »: what has to end before an action can be done. Empty or absent (older machine): it can be done now. */
  after?: { label: string; title: string }[];
  /** What the owner already answered to the sub-task before this action. Absent from an older machine. */
  earlier?: EarlierAnswer | null;
}

/** [SPEC-PL-3] What the owner already told the sub-task an action follows: when, and what when Cerebro knows it. */
export interface EarlierAnswer {
  /** Name (`c2d8·2`) of the sub-task that asked. */
  label: string;
  at: number;
  /** Null when it was typed in the session: only the summary of the sub-task repeats it. */
  answer: string | null;
}

/**
 * [SPEC-PL-3] The last answer the owner gave to a sub-task that had to end before this action, since it was written: the
 * action may ask the same thing again. Null when there is none.
 */
export function earlierAnswer(
  question: TaskQuestion,
  questions: readonly TaskQuestion[],
  subtasks: readonly TaskSubtask[],
): EarlierAnswer | null {
  if (question.kind !== 'action') return null;
  const before = new Set(
    subtasks
      .filter((subtask) => subtask.prerequisites.some((p) => p.kind === 'question' && p.ref === question.id))
      .flatMap((subtask) => subtask.prerequisites.filter((p) => p.kind === 'subtask').map((p) => p.ref)),
  );
  const steps = subtasks.filter((subtask) => before.has(subtask.id) && subtask.sessionId !== null);
  const order = subtasks.map((subtask) => subtask.id);
  const [last] = questions
    .flatMap((asked) => {
      const step = steps.find((subtask) => subtask.sessionId === asked.sessionId);
      if (asked.kind !== 'session' || asked.status !== 'answered' || step === undefined) return [];
      const at = asked.answeredAt ?? 0;
      return at > question.createdAt
        ? [{ label: subtaskLabel(question.taskId, order, step.id), at, answer: asked.answer }]
        : [];
    })
    .sort((a, b) => b.at - a.at);
  return last ?? null;
}

/** An action whose turn has not come: nothing is asked of the owner yet. */
export const isLater = (pending: Pick<PendingQuestion, 'after'>): boolean => (pending.after ?? []).length > 0;

/** Sub-tasks still to do that wait for the question, directly or through a chain of `after`. */
export function subtasksBlockedBy(
  input: Pick<TriageInput, 'subtasks' | 'prerequisites'>,
  questionId: string,
): string[] {
  const direct = input.prerequisites.filter((row) => row.kind === 'question' && row.ref === questionId);
  const todo = input.subtasks.filter((subtask) => subtask.status === 'todo' || subtask.status === 'blocked');
  const named = new Set(input.prerequisites.filter((row) => row.kind === 'question').map((row) => row.ref));
  if (!named.has(questionId)) return todo.map((subtask) => subtask.id);
  const blocked = new Set(direct.map((row) => row.subtaskId));
  for (let grown = true; grown;) {
    grown = false;
    for (const row of input.prerequisites)
      if (row.kind === 'subtask' && blocked.has(row.ref) && !blocked.has(row.subtaskId)) {
        blocked.add(row.subtaskId);
        grown = true;
      }
  }
  return todo.filter((subtask) => blocked.has(subtask.id)).map((subtask) => subtask.id);
}

/**
 * [SPEC-PL-2] The open tasks of a project that no analysis ever looked at and that one can analyze: « Analyser les N
 * tâches ouvertes ». Same rule as the server's, read from the tasks the interface holds.
 */
export function neverAnalyzedOpenTasks(tasks: readonly Task[], projectId: string): Task[] {
  const delegated = new Set(tasks.flatMap((task) => (task.originTaskId === null ? [] : [task.originTaskId])));
  return tasks.filter(
    (task) =>
      task.projectId === projectId &&
      task.status === 'todo' &&
      task.execution.type === 'llm' &&
      task.triage === null &&
      !isReviewTask(task) &&
      !delegated.has(task.id),
  );
}
