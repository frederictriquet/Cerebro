import type { CopyUpdateHold } from './worktrees.ts';

// [SPEC-PL-5] [SPEC-PL-11] The settings of the scheduler: what the machine allows (`<DATA_DIR>/scheduler.json`) and
// what a project asks for (`projects.planning_settings`). Reading is forgiving, field by field, because a file can be
// written by hand or by an older version (a key that was retired, `oneEntrustedRunAtATime`, is ignored and is not
// written again); a patch is strict and says what is wrong.

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the machine allows. A cap of 0 is valid: nothing starts by itself, the user's own gestures still do. */
export interface SchedulerSettings {
  /** Sessions at work at the same time, opened by hand or by the queue ([SPEC-PL-5]). */
  maxSessions: number;
  /** Load of the chosen account, in percent, from which an automatic launch waits. */
  quotaPercent: number;
  /** Hours a scheduled run may be late after the machine slept and still start on waking ([SPEC-AG-5], lot 6). */
  catchUpHours: number;
  /** « Suspendre » of the Pipeline: no automatic launch at all, sessions at work and analyses go on ([SPEC-PL-6]). */
  suspended: boolean;
}

/** What `GET` and `PATCH /api/scheduler` answer: the settings, and why the file could not be read when it could not. */
export type SchedulerView = SchedulerSettings & { error: string | null };

export function parseSchedulerView(v: unknown): SchedulerView | null {
  if (!isRecord(v) || typeof v.maxSessions !== 'number') return null;
  return { ...parseSchedulerSettings(v), error: typeof v.error === 'string' ? v.error : null };
}

export const DEFAULT_SCHEDULER_SETTINGS: Readonly<SchedulerSettings> = {
  maxSessions: 4,
  quotaPercent: 90,
  catchUpHours: 2,
  suspended: false,
};

const SCHEDULER_KEYS = Object.keys(DEFAULT_SCHEDULER_SETTINGS);
/** Upper bounds: a typing error does not open a hundred sessions. */
export const MAX_SESSION_CAP = 64;

const isCount = (v: unknown, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
const isPercent = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;

/** Reads the file or a body: a missing or invalid field takes its default. */
export function parseSchedulerSettings(v: unknown): SchedulerSettings {
  const d = DEFAULT_SCHEDULER_SETTINGS;
  if (!isRecord(v)) return { ...d };
  return {
    maxSessions: isCount(v.maxSessions, MAX_SESSION_CAP) ? v.maxSessions : d.maxSessions,
    quotaPercent: isPercent(v.quotaPercent) ? v.quotaPercent : d.quotaPercent,
    catchUpHours: isCount(v.catchUpHours, 72) ? v.catchUpHours : d.catchUpHours,
    suspended: typeof v.suspended === 'boolean' ? v.suspended : d.suspended,
  };
}

/** A patch of the machine settings merged into what it has. The error is the message of the 400. */
export function patchSchedulerSettings(
  previous: SchedulerSettings,
  raw: unknown,
): SchedulerSettings | { error: string } {
  if (!isRecord(raw) || Object.keys(raw).some((key) => !SCHEDULER_KEYS.includes(key)))
    return { error: 'Réglages du planificateur invalides' };
  const merged = { ...previous };
  if ('maxSessions' in raw) {
    if (!isCount(raw.maxSessions, MAX_SESSION_CAP))
      return { error: `Les sessions simultanées sont un entier de 0 à ${MAX_SESSION_CAP}` };
    merged.maxSessions = raw.maxSessions;
  }
  if ('quotaPercent' in raw) {
    if (!isPercent(raw.quotaPercent)) return { error: 'Le plafond de quota est un nombre de 0 à 100' };
    merged.quotaPercent = raw.quotaPercent;
  }
  if ('catchUpHours' in raw) {
    if (!isCount(raw.catchUpHours, 72)) return { error: 'Le rattrapage est un nombre entier d’heures, de 0 à 72' };
    merged.catchUpHours = raw.catchUpHours;
  }
  if ('suspended' in raw) {
    if (typeof raw.suspended !== 'boolean') return { error: 'suspended attend vrai ou faux' };
    merged.suspended = raw.suspended;
  }
  return merged;
}

/** What a project asks for: when it may start tasks by itself, how many at once, what a failure does. */
export interface PlanningSettings {
  /** Hours of the day, « HH:MM »; null: all day. A window that ends before it starts crosses midnight. */
  window: { start: string; end: string } | null;
  /** Sessions of the project at work at the same time, the machine cap permitting ([SPEC-PL-5]). */
  parallel: number;
  /** A failed run is notified like a session to look at ([SPEC-PL-7]). */
  notifyOnFailure: boolean;
  /** At the quota cap, offer a new session on another Claude account ([SPEC-PL-19]). */
  proposeSessionOnQuota: boolean;
}

export const DEFAULT_PLANNING_SETTINGS: Readonly<PlanningSettings> = {
  window: null,
  parallel: 2,
  notifyOnFailure: true,
  proposeSessionOnQuota: false,
};

const PLANNING_KEYS = Object.keys(DEFAULT_PLANNING_SETTINGS);
const isClock = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

function readWindow(v: unknown): PlanningSettings['window'] {
  return isRecord(v) && isClock(v.start) && isClock(v.end) ? { start: v.start, end: v.end } : null;
}

/** Reads stored or received settings; a missing or invalid field takes its default. */
export function parsePlanningSettings(v: unknown): PlanningSettings {
  const d = DEFAULT_PLANNING_SETTINGS;
  if (!isRecord(v)) return { ...d };
  return {
    window: readWindow(v.window),
    parallel: isCount(v.parallel, MAX_SESSION_CAP) ? v.parallel : d.parallel,
    notifyOnFailure: typeof v.notifyOnFailure === 'boolean' ? v.notifyOnFailure : d.notifyOnFailure,
    proposeSessionOnQuota:
      typeof v.proposeSessionOnQuota === 'boolean' ? v.proposeSessionOnQuota : d.proposeSessionOnQuota,
  };
}

/** A patch of the planning settings of a project; `null` gives the defaults again. */
export function patchPlanningSettings(
  previous: PlanningSettings,
  raw: unknown,
): PlanningSettings | null | { error: string } {
  if (raw === null) return null;
  if (!isRecord(raw) || Object.keys(raw).some((key) => !PLANNING_KEYS.includes(key)))
    return { error: 'Réglages de planification invalides' };
  const merged: PlanningSettings = { ...previous };
  if ('window' in raw) {
    if (raw.window === null) merged.window = null;
    else if (readWindow(raw.window) === null) return { error: 'La fenêtre attend un début et une fin, « HH:MM »' };
    else merged.window = readWindow(raw.window);
  }
  if ('parallel' in raw) {
    if (!isCount(raw.parallel, MAX_SESSION_CAP))
      return { error: `Le parallélisme est un entier de 0 à ${MAX_SESSION_CAP}` };
    merged.parallel = raw.parallel;
  }
  for (const key of ['notifyOnFailure', 'proposeSessionOnQuota'] as const) {
    if (!(key in raw)) continue;
    if (typeof raw[key] !== 'boolean') return { error: `${key} attend vrai ou faux` };
    merged[key] = raw[key];
  }
  return merged;
}

/** Whether `minutes` (since midnight) falls in the window; a window that ends before it starts crosses midnight. */
export function inPlanningWindow(window: PlanningSettings['window'], minutes: number): boolean {
  if (window === null) return true;
  const at = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
  const start = at(window.start);
  const end = at(window.end);
  if (start === end) return true;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/** [SPEC-PL-13] Where a run of a task stands. The first four are open: a task has at most one open run. */
export type TaskRunStatus = 'launching' | 'active' | 'failed' | 'to-validate' | 'done' | 'cancelled';
/**
 * [SPEC-PL-5] [SPEC-PL-9] A session takes a place while it works. One that waits for an answer keeps its context and
 * takes no place; the answer typed into it, by hand or by Cerebro, puts it back to work.
 */
export const isAtWork = (status: string): boolean => status === 'starting' || status === 'running';

export const OPEN_RUN_STATUSES: readonly TaskRunStatus[] = ['launching', 'active', 'failed', 'to-validate'];
export const isOpenRun = (status: TaskRunStatus): boolean => OPEN_RUN_STATUSES.includes(status);

/** [SPEC-PL-13] One row of `task_runs`. */
export interface TaskRun {
  id: string;
  taskId: string;
  status: TaskRunStatus;
  worktreeId: string | null;
  workspacePath: string | null;
  /** The owner reads the task before it is merged ([SPEC-PL-7]). */
  review: boolean;
  /** Why the run failed or waits for its owner, or what holds its next sub-task (`copyUpdate`). */
  reason: string | null;
  /** [SPEC-PL-7] The update of its copy that holds its next sub-task; null when none does. */
  copyUpdate: CopyUpdateHold | null;
  /** The session left open for retouches until the task is validated. */
  keptSessionId: string | null;
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

/** A ready sub-task, with what [SPEC-PL-6] orders the queue by. */
export interface QueueEntry {
  taskId: string;
  subtaskId: string;
  projectId: string;
  /** Follows a finished sub-task of the same task, whose copy and context are still warm. */
  continuing: boolean;
  /** `tasks.queue_rank`: the place the owner gave the card by dragging it. */
  manualRank: number | null;
  /** Sub-tasks that wait for this one, directly or through a chain, in its task and in the tasks that wait for its task. */
  unblocks: number;
  taskCreatedAt: number;
  /** Rank of the sub-task in its task. */
  position: number;
  /** [SPEC-AG-2] The hour posed in the agenda on its task, once reached: such a sub-task comes before the manual ranks. */
  postedAt?: number | null;
}

/**
 * [SPEC-PL-6] Order of the queue: the task that goes on with its next sub-task, then the sub-tasks whose posed hour is
 * reached (the earliest hour first), then the manual ranks (lowest first), then the sub-tasks that unblock the most,
 * then the oldest task, then the rank in the task.
 */
export function compareQueueEntries(a: QueueEntry, b: QueueEntry): number {
  if (a.continuing !== b.continuing) return a.continuing ? -1 : 1;
  const postedA = a.postedAt ?? null;
  const postedB = b.postedAt ?? null;
  if ((postedA === null) !== (postedB === null)) return postedA === null ? 1 : -1;
  if (postedA !== null && postedB !== null && postedA !== postedB) return postedA - postedB;
  if ((a.manualRank === null) !== (b.manualRank === null)) return a.manualRank === null ? 1 : -1;
  if (a.manualRank !== null && b.manualRank !== null && a.manualRank !== b.manualRank)
    return a.manualRank - b.manualRank;
  if (a.unblocks !== b.unblocks) return b.unblocks - a.unblocks;
  if (a.taskCreatedAt !== b.taskCreatedAt) return a.taskCreatedAt - b.taskCreatedAt;
  return a.position - b.position;
}
