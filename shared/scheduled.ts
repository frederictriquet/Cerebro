// [SPEC-AG-2] [SPEC-AG-3] [SPEC-AG-8] What a scheduled item is: as the server keeps it, and as a client sends it.
import {
  asString,
  isRecord,
  literal,
  nullable,
  number,
  object,
  parser,
  schema,
  string,
  boolean,
  type Parser,
  type Schema,
} from './parse.ts';
import { parseRecurrence, type Recurrence } from './recurrence.ts';
import { isAgent, isEffort, type Agent, type Effort } from './types.ts';

/** `template`: a recurring instruction that creates no task; `task`: a backlog task at an hour; `epic`: an epic entrusted to a session at an hour. */
export type ScheduledKind = 'template' | 'task' | 'epic';
export const SCHEDULED_KINDS: readonly ScheduledKind[] = ['template', 'task', 'epic'];

export const RUN_STATUSES = [
  'pending',
  'waiting-confirm',
  'waiting-place',
  'launching',
  'running',
  'succeeded',
  'failed',
  'missed',
  'skipped',
  'cancelled',
] as const;
export type ScheduledRunStatus = (typeof RUN_STATUSES)[number];

/** How a run is said in a sentence: « Cette exécution est … ». */
export const RUN_STATUS_LABELS: Record<ScheduledRunStatus, string> = {
  pending: 'en attente',
  'waiting-confirm': 'en attente de confirmation',
  'waiting-place': 'en attente d’une place',
  launching: 'en cours de lancement',
  running: 'en cours',
  succeeded: 'réussie',
  failed: 'échouée',
  missed: 'non lancée',
  skipped: 'sautée',
  cancelled: 'annulée',
};

/** A run that has not started: it can still be moved or skipped. */
export const MOVABLE_STATUSES: readonly ScheduledRunStatus[] = ['pending', 'waiting-confirm', 'waiting-place'];

/**
 * How an item runs. `new-session` follows the settings of a task ([SPEC-PL-11]): a missing key follows the project, a
 * missing account is the least loaded one. `imposed-session`: the instruction is typed into that session. `backlog`: a
 * task goes through the pipeline with its own settings.
 */
export type ScheduledExecution =
  | { type: 'new-session'; agent?: Agent; model?: string | null; effort?: Effort | null; account?: string | null }
  | { type: 'imposed-session'; sessionId: string }
  | { type: 'backlog' };

/** The guards of the editor ([SPEC-AG-3]); a key that is missing takes its default (`DEFAULT_GUARDS`), or the project's. */
export interface ScheduledGuards {
  /** « Rattraper au réveil de la machine ». */
  catchUp?: boolean;
  /** « Une exécution à la fois par session imposée ». */
  oneAtATime?: boolean;
  /** « Si la session imposée dépasse le plafond : nouvelle session sur le compte le moins chargé ». */
  newSessionOverQuota?: boolean;
  /** « Demander confirmation avant de lancer ». */
  confirmBefore?: boolean;
  /** « Notifier en cas d'échec ». */
  notifyOnFailure?: boolean;
}

export const DEFAULT_GUARDS: Readonly<Required<ScheduledGuards>> = {
  catchUp: true,
  oneAtATime: true,
  newSessionOverQuota: true,
  confirmBefore: false,
  notifyOnFailure: true,
};

export interface ScheduledItemBase {
  id: string;
  kind: ScheduledKind;
  projectId: string | null;
  taskId: string | null;
  epicId: string | null;
  /** Empty for a task or an epic: they keep their own. */
  title: string;
  instructions: string;
  /** Minutes before the session of a template is stopped; null: no limit. */
  maxMinutes: number | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

/**
 * An item whose JSON columns still read, or one that does not any more (a row written by another version, or by hand):
 * it is listed with the reason and never scheduled, so that a broken row costs one line and not the whole agenda.
 */
export type ScheduledItem = ScheduledItemBase &
  (
    | { problem: null; recurrence: Recurrence; execution: ScheduledExecution; guards: ScheduledGuards }
    | { problem: string; recurrence: null; execution: null; guards: null }
  );

/** The statuses of a run that is going on: it ends now, until it is settled. */
export const GOING_RUN_STATUSES: readonly ScheduledRunStatus[] = ['launching', 'running'];

/**
 * [SPEC-AG-6] A run belongs to every period it overlaps: the one its hour is in, and each one it was going on in, from
 * its start to its end (now while it goes on). A run that has not started covers only its hour.
 */
export function runOverlaps(run: ScheduledRun, from: number, to: number, now: number): boolean {
  if (run.dueAt >= from && run.dueAt < to) return true;
  if (run.startedAt === null || run.startedAt >= to) return false;
  if (run.startedAt >= from) return true;
  const end = run.finishedAt ?? (GOING_RUN_STATUSES.includes(run.status) ? now : run.startedAt);
  return end > from;
}

export interface ScheduledRun {
  id: string;
  itemId: string;
  dueAt: number;
  /** The time the recurrence gave, kept when the run is moved; null for « Lancer maintenant ». */
  originalDueAt: number | null;
  status: ScheduledRunStatus;
  reason: string | null;
  sessionId: string | null;
  taskRunId: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  summary: string | null;
}

export const TITLE_MAX = 200;
export const INSTRUCTIONS_MAX = 20_000;
export const MAX_MINUTES_LIMIT = 24 * 60;
/** « Durée maximale d'un modèle (défaut 30 min) ». */
export const DEFAULT_MAX_MINUTES = 30;

type Failure = { error: string };

function keysOutside(record: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  return Object.keys(record).find((key) => !allowed.includes(key));
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/** A key the client wrote: `null` and a missing key both say « none ». */
const given = (value: unknown): boolean => value !== undefined && value !== null;

export function parseExecution(raw: unknown): ScheduledExecution | Failure {
  if (!isRecord(raw) || Array.isArray(raw)) return { error: 'Exécution : un objet est attendu' };
  switch (raw.type) {
    case 'new-session': {
      const extra = keysOutside(raw, ['type', 'agent', 'model', 'effort', 'account']);
      if (extra !== undefined) return { error: `Exécution : champ « ${extra} » inconnu pour une nouvelle session` };
      const execution: ScheduledExecution = { type: 'new-session' };
      if (raw.agent !== undefined) {
        if (!isAgent(raw.agent)) return { error: 'Exécution : agent inconnu' };
        execution.agent = raw.agent;
      }
      if (raw.model !== undefined) {
        if (!nullableString(raw.model)) return { error: 'Exécution : le modèle est un texte ou null' };
        execution.model = raw.model;
      }
      if (raw.effort !== undefined) {
        if (raw.effort !== null && !isEffort(raw.effort)) return { error: 'Exécution : effort inconnu' };
        execution.effort = raw.effort;
      }
      if (raw.account !== undefined) {
        if (!nullableString(raw.account)) return { error: 'Exécution : le compte est un identifiant ou null' };
        execution.account = raw.account;
      }
      return execution;
    }
    case 'imposed-session': {
      const extra = keysOutside(raw, ['type', 'sessionId']);
      if (extra !== undefined) return { error: `Exécution : champ « ${extra} » inconnu pour une session imposée` };
      if (typeof raw.sessionId !== 'string' || raw.sessionId === '')
        return { error: 'Exécution : la session imposée est attendue' };
      return { type: 'imposed-session', sessionId: raw.sessionId };
    }
    case 'backlog': {
      const extra = keysOutside(raw, ['type']);
      if (extra !== undefined) return { error: `Exécution : champ « ${extra} » inconnu` };
      return { type: 'backlog' };
    }
    default:
      return { error: `Exécution : type « ${String(raw.type)} » inconnu (new-session, imposed-session, backlog)` };
  }
}

const GUARD_KEYS = Object.keys(DEFAULT_GUARDS);

export function parseGuards(raw: unknown): ScheduledGuards | Failure {
  if (!isRecord(raw) || Array.isArray(raw)) return { error: 'Garde-fous : un objet est attendu' };
  const extra = keysOutside(raw, GUARD_KEYS);
  if (extra !== undefined) return { error: `Garde-fous : « ${extra} » inconnu` };
  const guards: Record<string, boolean> = {};
  for (const key of GUARD_KEYS) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') return { error: `Garde-fous : « ${key} » est un booléen` };
    guards[key] = value;
  }
  return guards as ScheduledGuards;
}

/** What a client sends to create an item, checked as far as the item alone tells (the rows it points at are the route's). */
export interface ScheduledItemInput {
  kind: ScheduledKind;
  projectId: string | null;
  taskId: string | null;
  epicId: string | null;
  title: string;
  instructions: string;
  recurrence: Recurrence;
  maxMinutes: number | null;
  execution: ScheduledExecution;
  guards: ScheduledGuards;
  enabled: boolean;
}

/** What a client sends to change an item: kind, task and epic stay. */
export type ScheduledItemPatch = Partial<
  Pick<
    ScheduledItemInput,
    'projectId' | 'title' | 'instructions' | 'recurrence' | 'maxMinutes' | 'execution' | 'guards' | 'enabled'
  >
>;

function text(value: unknown, label: string, max: number, required: boolean): string | Failure {
  if (typeof value !== 'string') return { error: `${label} : un texte est attendu` };
  const trimmed = value.trim();
  if (required && trimmed === '') return { error: `${label} : un texte est attendu` };
  if (trimmed.length > max) return { error: `${label} : ${max} caractères au plus` };
  return trimmed;
}

function maxMinutesOf(value: unknown): number | null | Failure {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_MINUTES_LIMIT)
    return { error: `Durée maximale : un nombre entier de minutes entre 1 et ${MAX_MINUTES_LIMIT}, ou null` };
  return value;
}

function projectIdOf(value: unknown): string | null | Failure {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' && value !== '' ? value : { error: 'Projet : un identifiant ou null est attendu' };
}

const ITEM_KEYS = [
  'kind',
  'projectId',
  'taskId',
  'epicId',
  'title',
  'instructions',
  'recurrence',
  'maxMinutes',
  'execution',
  'guards',
  'enabled',
] as const;

/** The execution a kind accepts. */
function executionFits(kind: ScheduledKind, execution: ScheduledExecution): string | null {
  if (kind === 'template' && execution.type === 'backlog')
    return 'Exécution : un modèle se lance dans une nouvelle session ou dans une session imposée';
  if (kind === 'task' && execution.type !== 'backlog')
    return 'Exécution : une tâche du backlog garde ses réglages ; seule « backlog » est possible';
  if (kind === 'epic' && execution.type !== 'imposed-session')
    return 'Exécution : un epic se confie à une session imposée';
  return null;
}

/** The words of the messages about a task or an epic, which do not agree the same way. */
const WORDS = {
  task: { the: 'la tâche', expected: 'est attendue', planned: 'une tâche planifiée' },
  epic: { the: 'l’epic', expected: 'est attendu', planned: 'un epic planifié' },
} as const;

/** [SPEC-AG-2] One time: a task or an epic runs once, at the hour it is given. */
const ONCE_ONLY = 'Récurrence : une tâche ou un epic planifié part une fois, à l’heure posée';

export function parseItemInput(raw: unknown): ScheduledItemInput | Failure {
  if (!isRecord(raw) || Array.isArray(raw)) return { error: 'Élément planifié : un objet est attendu' };
  const extra = keysOutside(raw, ITEM_KEYS);
  if (extra !== undefined) return { error: `Élément planifié : champ « ${extra} » inconnu` };
  const kind = raw.kind;
  if (!(SCHEDULED_KINDS as readonly unknown[]).includes(kind))
    return { error: `Élément planifié : sorte « ${String(kind)} » inconnue (${SCHEDULED_KINDS.join(', ')})` };
  const scheduled = kind as ScheduledKind;

  const recurrence = parseRecurrence(raw.recurrence);
  if ('error' in recurrence) return recurrence;
  if (scheduled !== 'template' && recurrence.kind !== 'once') return { error: ONCE_ONLY };

  const guards = raw.guards === undefined ? {} : parseGuards(raw.guards);
  if ('error' in guards) return guards;
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean')
    return { error: 'Activé : un booléen est attendu' };
  const enabled = raw.enabled ?? true;

  if (scheduled === 'template') {
    if (given(raw.taskId) || given(raw.epicId)) return { error: 'Modèle : il ne désigne ni tâche ni epic' };
    const title = text(raw.title, 'Titre', TITLE_MAX, true);
    if (typeof title !== 'string') return title;
    const instructions = text(raw.instructions, 'Consigne', INSTRUCTIONS_MAX, true);
    if (typeof instructions !== 'string') return instructions;
    if (raw.execution === undefined) return { error: 'Exécution : nouvelle session ou session imposée attendue' };
    const execution = parseExecution(raw.execution);
    if ('error' in execution) return execution;
    const mismatch = executionFits(scheduled, execution);
    if (mismatch !== null) return { error: mismatch };
    const maxMinutes = raw.maxMinutes === undefined ? DEFAULT_MAX_MINUTES : maxMinutesOf(raw.maxMinutes);
    if (typeof maxMinutes === 'object' && maxMinutes !== null) return maxMinutes;
    const projectId = projectIdOf(raw.projectId);
    if (typeof projectId === 'object' && projectId !== null) return projectId;
    return {
      kind: scheduled,
      projectId,
      taskId: null,
      epicId: null,
      title,
      instructions,
      recurrence,
      maxMinutes,
      execution,
      guards,
      enabled,
    };
  }

  const ownId = scheduled === 'task' ? raw.taskId : raw.epicId;
  const otherId = scheduled === 'task' ? raw.epicId : raw.taskId;
  const words = WORDS[scheduled];
  if (typeof ownId !== 'string' || ownId === '') return { error: `Élément planifié : ${words.the} ${words.expected}` };
  if (given(otherId)) return { error: `Élément planifié : ${words.planned} ne désigne pas l’autre sorte` };
  if ((raw.title ?? '') !== '' || (raw.instructions ?? '') !== '')
    return { error: `Élément planifié : ${words.the} garde son titre et sa consigne` };
  if (raw.maxMinutes !== undefined && raw.maxMinutes !== null)
    return { error: `Durée maximale : ${words.planned} n’en a pas` };
  let execution: ScheduledExecution = { type: 'backlog' };
  if (raw.execution !== undefined) {
    const parsed = parseExecution(raw.execution);
    if ('error' in parsed) return parsed;
    execution = parsed;
  } else if (scheduled === 'epic') return { error: 'Exécution : la session imposée est attendue' };
  const mismatch = executionFits(scheduled, execution);
  if (mismatch !== null) return { error: mismatch };
  return {
    kind: scheduled,
    projectId: null,
    taskId: scheduled === 'task' ? ownId : null,
    epicId: scheduled === 'epic' ? ownId : null,
    title: '',
    instructions: '',
    recurrence,
    maxMinutes: null,
    execution,
    guards,
    enabled,
  };
}

const PATCH_KEYS = ['projectId', 'title', 'instructions', 'recurrence', 'maxMinutes', 'execution', 'guards', 'enabled'];

/** The changes a client asks for on an item of that kind. */
export function parseItemPatch(raw: unknown, kind: ScheduledKind): ScheduledItemPatch | Failure {
  if (!isRecord(raw) || Array.isArray(raw)) return { error: 'Élément planifié : un objet est attendu' };
  const extra = keysOutside(raw, PATCH_KEYS);
  if (extra !== undefined)
    return {
      error: ['kind', 'taskId', 'epicId'].includes(extra)
        ? `Élément planifié : « ${extra} » ne change pas ; supprimer l’élément et en créer un autre`
        : `Élément planifié : champ « ${extra} » inconnu`,
    };
  const patch: ScheduledItemPatch = {};
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') return { error: 'Activé : un booléen est attendu' };
    patch.enabled = raw.enabled;
  }
  if (raw.guards !== undefined) {
    const guards = parseGuards(raw.guards);
    if ('error' in guards) return guards;
    patch.guards = guards;
  }
  if (raw.recurrence !== undefined) {
    const recurrence = parseRecurrence(raw.recurrence);
    if ('error' in recurrence) return recurrence;
    if (kind !== 'template' && recurrence.kind !== 'once') return { error: ONCE_ONLY };
    patch.recurrence = recurrence;
  }
  if (raw.execution !== undefined) {
    const execution = parseExecution(raw.execution);
    if ('error' in execution) return execution;
    const mismatch = executionFits(kind, execution);
    if (mismatch !== null) return { error: mismatch };
    patch.execution = execution;
  }
  if (kind === 'template') {
    if (raw.title !== undefined) {
      const title = text(raw.title, 'Titre', TITLE_MAX, true);
      if (typeof title !== 'string') return title;
      patch.title = title;
    }
    if (raw.instructions !== undefined) {
      const instructions = text(raw.instructions, 'Consigne', INSTRUCTIONS_MAX, true);
      if (typeof instructions !== 'string') return instructions;
      patch.instructions = instructions;
    }
    if (raw.maxMinutes !== undefined) {
      const maxMinutes = maxMinutesOf(raw.maxMinutes);
      if (typeof maxMinutes === 'object' && maxMinutes !== null) return maxMinutes;
      patch.maxMinutes = maxMinutes;
    }
    if (raw.projectId !== undefined) {
      const projectId = projectIdOf(raw.projectId);
      if (typeof projectId === 'object' && projectId !== null) return projectId;
      patch.projectId = projectId;
    }
  } else {
    const fixed = ['title', 'instructions', 'maxMinutes', 'projectId'].find((key) => raw[key] !== undefined);
    if (fixed !== undefined)
      return { error: `Élément planifié : « ${fixed} » ne se change pas sur une tâche ou un epic planifié` };
  }
  if (Object.keys(patch).length === 0) return { error: 'Élément planifié : rien à modifier' };
  return patch;
}

// What a client reads back. The parsers of the contract keep what the writers above refuse nothing about: a row that is
// listed with a `problem` has no recurrence, no execution and no guards.

const recurrenceSchema = schema<Recurrence>((value) => {
  const parsed = parseRecurrence(value);
  return 'error' in parsed ? null : parsed;
});
const executionSchema = schema<ScheduledExecution>((value) => {
  const parsed = parseExecution(value);
  return 'error' in parsed ? null : parsed;
});
const guardsSchema = schema<ScheduledGuards>((value) => {
  const parsed = parseGuards(value);
  return 'error' in parsed ? null : parsed;
});

const itemBase = parser(
  object<ScheduledItemBase>({
    id: string,
    kind: literal(...SCHEDULED_KINDS),
    projectId: nullable(string),
    taskId: nullable(string),
    epicId: nullable(string),
    title: string,
    instructions: string,
    maxMinutes: nullable(number),
    enabled: boolean,
    createdAt: number,
    updatedAt: number,
  }),
);
const itemParts = parser(
  object<{
    problem: string | null;
    recurrence: Recurrence | null;
    execution: ScheduledExecution | null;
    guards: ScheduledGuards | null;
  }>({
    problem: nullable(string),
    recurrence: nullable(recurrenceSchema),
    execution: nullable(executionSchema),
    guards: nullable(guardsSchema),
  }),
);

export const parseScheduledItem: Parser<ScheduledItem> = (value) => {
  const base = itemBase(value);
  const parts = itemParts(value);
  if (base === null || parts === null) return null;
  if (parts.problem !== null)
    return { ...base, problem: parts.problem, recurrence: null, execution: null, guards: null };
  const { recurrence, execution, guards } = parts;
  if (recurrence === null || execution === null || guards === null) return null;
  return { ...base, problem: null, recurrence, execution, guards };
};

/** The fields of a run, for the parsers that read one alone or inside a longer answer. */
export const scheduledRunShape: { [K in keyof ScheduledRun & string]: Schema<ScheduledRun[K]> } = {
  id: string,
  itemId: string,
  dueAt: number,
  originalDueAt: nullable(number),
  status: literal(...RUN_STATUSES),
  reason: nullable(string),
  sessionId: nullable(string),
  taskRunId: nullable(string),
  startedAt: nullable(number),
  finishedAt: nullable(number),
  summary: nullable(string),
};
export const parseScheduledRun = parser(object<ScheduledRun>(scheduledRunShape));

/**
 * [SPEC-AG-6] How the runs of an item that are over went (« 3 sur 4 réussies »): `total` counts the runs that succeeded,
 * failed or were not launched, `succeeded` those that succeeded. A machine of an earlier version does not say.
 */
export interface ItemHistory {
  succeeded: number;
  total: number;
}

/**
 * An item with the name the grid shows: its title, or the text of its task, or the title of its epic. `ownerProjectId`
 * is the project the item works in: its own for a template, that of its task or its epic otherwise (an item of a task
 * or an epic stores none). A machine of an earlier version does not say: `projectOfItem` falls back on `projectId`.
 */
export type LabelledItem = ScheduledItem & { label: string; ownerProjectId?: string | null; history?: ItemHistory };

/** The project an item works in, for the screens that name it or list the items of a project. */
export function projectOfItem(item: Pick<LabelledItem, 'projectId' | 'ownerProjectId'>): string | null {
  return item.ownerProjectId === undefined ? item.projectId : item.ownerProjectId;
}

function parseHistory(value: unknown): ItemHistory | null {
  if (!isRecord(value)) return null;
  const { succeeded, total } = value;
  if (!Number.isSafeInteger(succeeded) || !Number.isSafeInteger(total)) return null;
  const ok = succeeded as number;
  const all = total as number;
  return ok >= 0 && ok <= all ? { succeeded: ok, total: all } : null;
}

export const parseLabelledItem: Parser<LabelledItem> = (value) => {
  const item = parseScheduledItem(value);
  const label = isRecord(value) ? asString(value.label) : null;
  if (item === null || label === null || !isRecord(value)) return null;
  const labelled: LabelledItem = { ...item, label };
  if (value.ownerProjectId !== undefined) {
    if (value.ownerProjectId !== null && typeof value.ownerProjectId !== 'string') return null;
    labelled.ownerProjectId = value.ownerProjectId;
  }
  if (value.history !== undefined) {
    const history = parseHistory(value.history);
    if (history === null) return null;
    labelled.history = history;
  }
  return labelled;
};
