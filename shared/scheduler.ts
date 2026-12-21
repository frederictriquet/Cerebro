// [SPEC-PL-5] [SPEC-PL-11] The settings of the scheduler: what the machine allows (`<DATA_DIR>/scheduler.json`) and
// what a project asks for (`projects.planning_settings`). Reading is forgiving, field by field, because a file can be
// written by hand or by an older version; a patch is strict and says what is wrong.

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the machine allows. A cap of 0 is valid: nothing starts by itself, the user's own gestures still do. */
export interface SchedulerSettings {
  /** Sessions at work at the same time, opened by hand or by the queue ([SPEC-PL-5]). */
  maxSessions: number;
  /** Load of the chosen account, in percent, from which an automatic launch waits. */
  quotaPercent: number;
  /** Hours a scheduled run may be late after the machine slept and still start on waking ([SPEC-AG-5], lot 6). */
  catchUpHours: number;
  /** An epic given to an imposed session: one run at a time ([SPEC-PL-8]). */
  oneEntrustedRunAtATime: boolean;
  /** « Suspendre » of the Pipeline: no automatic launch at all, sessions at work and analyses go on ([SPEC-PL-6]). */
  suspended: boolean;
}

export const DEFAULT_SCHEDULER_SETTINGS: Readonly<SchedulerSettings> = {
  maxSessions: 4,
  quotaPercent: 90,
  catchUpHours: 2,
  oneEntrustedRunAtATime: true,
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
    oneEntrustedRunAtATime:
      typeof v.oneEntrustedRunAtATime === 'boolean' ? v.oneEntrustedRunAtATime : d.oneEntrustedRunAtATime,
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
  for (const key of ['oneEntrustedRunAtATime', 'suspended'] as const) {
    if (!(key in raw)) continue;
    if (typeof raw[key] !== 'boolean') return { error: `${key} attend vrai ou faux` };
    merged[key] = raw[key];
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
  /** At the quota cap, offer to open a new session ([SPEC-AG-3]). */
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
export const OPEN_RUN_STATUSES: readonly TaskRunStatus[] = ['launching', 'active', 'failed', 'to-validate'];
export const isOpenRun = (status: TaskRunStatus): boolean => OPEN_RUN_STATUSES.includes(status);
