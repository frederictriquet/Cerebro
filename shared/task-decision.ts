// [SPEC-PL-12] What the routes of the decision inspector and of « Attend ta réponse » answer, read by the web interface.
import { SESSION_TASK_STATUSES } from './backlog.ts';
import {
  ANALYSIS_STATUSES,
  ANALYSIS_TRIGGERS,
  QUESTION_KINDS,
  QUESTION_STATUSES,
  TASK_VERDICTS,
  type EarlierAnswer,
  type PendingQuestion,
  type QuestionDetails,
  type QuestionOption,
  type TaskAnalysis,
  type TaskPrerequisite,
  type TaskQuestion,
  type TaskSubtask,
} from './analysis.ts';
import { asNumber, asString, isRecord, parseItems } from './parse.ts';
import { parseTask, type Task } from './types.ts';

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((item): item is string => typeof item === 'string') : [];

function parseOption(v: unknown): QuestionOption | null {
  if (!isRecord(v) || typeof v.label !== 'string') return null;
  return { label: v.label, detail: typeof v.detail === 'string' ? v.detail : '', proposed: v.proposed === true };
}

function parseDetails(v: unknown): QuestionDetails | null {
  if (!isRecord(v) || (v.status !== 'running' && v.status !== 'done' && v.status !== 'failed')) return null;
  return {
    status: v.status,
    asked: asString(v.asked) ?? '',
    at: asNumber(v.at) ?? 0,
    text: asString(v.text) ?? '',
    // By position: an entry that is not a text counts as an option without details.
    options: Array.isArray(v.options) ? v.options.map((option) => (typeof option === 'string' ? option : '')) : [],
    error: asString(v.error),
  };
}

export function parseTaskQuestion(v: unknown): TaskQuestion | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const taskId = asString(v.taskId);
  const text = asString(v.text);
  const kind = QUESTION_KINDS.find((candidate) => candidate === v.kind);
  const status = QUESTION_STATUSES.find((candidate) => candidate === v.status);
  const createdAt = asNumber(v.createdAt);
  if (
    id === null ||
    taskId === null ||
    text === null ||
    kind === undefined ||
    status === undefined ||
    createdAt === null
  )
    return null;
  return {
    id,
    taskId,
    kind,
    text,
    options: parseItems(v.options, parseOption),
    status,
    answer: asString(v.answer),
    note: asString(v.note),
    analysisId: asString(v.analysisId),
    sessionId: asString(v.sessionId),
    createdAt,
    answeredAt: asNumber(v.answeredAt),
    deliveredAt: asNumber(v.deliveredAt),
    notifiedAt: asNumber(v.notifiedAt),
    ...(v.details === undefined ? {} : { details: parseDetails(v.details) }),
  };
}

function parsePrerequisite(v: unknown): TaskPrerequisite | null {
  if (!isRecord(v) || (v.kind !== 'question' && v.kind !== 'subtask') || typeof v.ref !== 'string') return null;
  return { kind: v.kind, ref: v.ref };
}

export function parseTaskSubtask(v: unknown): TaskSubtask | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const taskId = asString(v.taskId);
  const title = asString(v.title);
  const status = SESSION_TASK_STATUSES.find((candidate) => candidate === v.status);
  const position = asNumber(v.position);
  if (id === null || taskId === null || title === null || status === undefined || position === null) return null;
  return {
    id,
    taskId,
    position,
    title,
    detail: typeof v.detail === 'string' ? v.detail : '',
    doneCriterion: typeof v.doneCriterion === 'string' ? v.doneCriterion : '',
    confidence: asNumber(v.confidence),
    status,
    summary: asString(v.summary),
    sessionId: asString(v.sessionId),
    analysisId: asString(v.analysisId),
    reviewDismissedAt: asNumber(v.reviewDismissedAt),
    prerequisites: parseItems(v.prerequisites, parsePrerequisite),
    createdAt: asNumber(v.createdAt) ?? 0,
    updatedAt: asNumber(v.updatedAt) ?? 0,
  };
}

/** What the inspector reads of an analysis: its state, and the reasons and files the agent gave. */
export type AnalysisSummary = Omit<TaskAnalysis, 'result'> & {
  result: { reasons: string[]; files: string[] } | null;
};

export function parseAnalysisSummary(v: unknown): AnalysisSummary | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const taskId = asString(v.taskId);
  const trigger = ANALYSIS_TRIGGERS.find((candidate) => candidate === v.trigger);
  const status = ANALYSIS_STATUSES.find((candidate) => candidate === v.status);
  const createdAt = asNumber(v.createdAt);
  if (id === null || taskId === null || trigger === undefined || status === undefined || createdAt === null)
    return null;
  const result = isRecord(v.result) ? v.result : null;
  const correction = isRecord(v.correction) && typeof v.correction.note === 'string' ? v.correction : null;
  return {
    id,
    taskId,
    trigger,
    status,
    taskVersion: asString(v.taskVersion),
    agent: asString(v.agent) as TaskAnalysis['agent'],
    model: asString(v.model),
    effort: asString(v.effort) as TaskAnalysis['effort'],
    verdict: TASK_VERDICTS.find((candidate) => candidate === v.verdict) ?? null,
    confidence: asNumber(v.confidence),
    result:
      result === null || trigger === 'correction'
        ? null
        : { reasons: strings(result.reasons), files: strings(result.files) },
    correction:
      correction === null ? null : { note: String(correction.note), dependsOn: strings(correction.dependsOn) },
    error: asString(v.error),
    createdAt,
    startedAt: asNumber(v.startedAt),
    finishedAt: asNumber(v.finishedAt),
  };
}

export interface TaskDecision {
  task: Task;
  analyses: AnalysisSummary[];
  subtasks: TaskSubtask[];
  questions: TaskQuestion[];
}

/** `GET /api/tasks/:id/decision`. */
export function parseTaskDecision(v: unknown): TaskDecision | null {
  if (!isRecord(v)) return null;
  const task = parseTask(v.task);
  return task === null
    ? null
    : {
        task,
        analyses: parseItems(v.analyses, parseAnalysisSummary),
        subtasks: parseItems(v.subtasks, parseTaskSubtask),
        questions: parseItems(v.questions, parseTaskQuestion),
      };
}

function parseStep(v: unknown): { label: string; title: string } | null {
  if (!isRecord(v) || typeof v.label !== 'string') return null;
  return { label: v.label, title: typeof v.title === 'string' ? v.title : '' };
}

function parseEarlier(v: unknown): EarlierAnswer | null {
  if (!isRecord(v) || typeof v.label !== 'string' || typeof v.at !== 'number') return null;
  return { label: v.label, at: v.at, answer: asString(v.answer) };
}

function parsePending(v: unknown): PendingQuestion | null {
  if (!isRecord(v)) return null;
  const question = parseTaskQuestion(v.question);
  const projectId = asString(v.projectId);
  if (question === null || projectId === null) return null;
  return {
    question,
    projectId,
    taskTitle: typeof v.taskTitle === 'string' ? v.taskTitle : '',
    blockedSubtasks: asNumber(v.blockedSubtasks) ?? 0,
    blockedIds: strings(v.blockedIds),
    subtaskLabels: strings(v.subtaskLabels),
    after: parseItems(v.after, parseStep),
    earlier: parseEarlier(v.earlier),
  };
}

/** `GET /api/task-questions?status=open`. A body that is not a list is refused, not read as « nothing to decide ». */
export function parsePendingQuestions(v: unknown): PendingQuestion[] | null {
  return Array.isArray(v) ? parseItems(v, parsePending) : null;
}

/** The answer of `answer`, `take-over` and `verdict`: the task, with its triage. */
export function parseDecisionTask(v: unknown): Task | null {
  return isRecord(v) ? parseTask(v.task) : null;
}

/** The answer of « Lancer » ([SPEC-PL-12]): the task, and whether its first ready sub-task started, or why not. */
export interface LaunchAnswer {
  task: Task;
  started: boolean;
  /** Why nothing started; null when something did. */
  reason: string | null;
  sessionId: string | null;
}

export function parseLaunchAnswer(v: unknown): LaunchAnswer | null {
  if (!isRecord(v) || typeof v.started !== 'boolean') return null;
  const task = parseTask(v.task);
  if (task === null) return null;
  return {
    task,
    started: v.started,
    reason: typeof v.reason === 'string' && v.reason !== '' ? v.reason : null,
    sessionId: typeof v.sessionId === 'string' ? v.sessionId : null,
  };
}
