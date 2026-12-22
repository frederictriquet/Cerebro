import type { AgendaOccurrence, AgendaView } from '../../../shared/agenda.ts';
import type { Recurrence, RecurrenceKind } from '../../../shared/recurrence.ts';
import {
  DEFAULT_GUARDS,
  DEFAULT_MAX_MINUTES,
  INSTRUCTIONS_MAX,
  MAX_MINUTES_LIMIT,
  MOVABLE_STATUSES,
  RUN_STATUS_LABELS,
  TITLE_MAX,
  type ItemHistory,
  type LabelledItem,
  type ScheduledExecution,
  type ScheduledGuards,
  type ScheduledItemInput,
  type ScheduledItemPatch,
  type ScheduledKind,
} from '../../../shared/scheduled.ts';
import type { Agent, Effort, Epic, Project, Session, Task } from '../../../shared/types.ts';
import { displayStatus, sessionTitle, STATUS_LABEL } from '../format.ts';
import { startOfDay } from '../home/model.ts';
import type { PickerItem } from '../picker.ts';
import { addDays, type Period } from './period.ts';
import { shortWhen } from './side-model.ts';

// [SPEC-AG-6] The editor of a scheduled item (the inspector): the form as a draft, what the draft says to the server, and
// what the editor shows next to it (the sessions an item can type into, how the last runs went, the runs to come).

export type Execution = ScheduledExecution['type'];

export interface EditorDraft {
  /** The item that is changed; null while a new one is written. */
  itemId: string | null;
  kind: ScheduledKind;
  taskId: string | null;
  epicId: string | null;
  /** What a task or an epic is called (they keep the name of the backlog); empty for a model. */
  label: string;
  title: string;
  instructions: string;
  projectId: string | null;
  recurrence: RecurrenceKind;
  /** `AAAA-MM-JJ` and `HH:MM`: the day (for « Une fois ») and the hour of the occurrence. */
  date: string;
  time: string;
  /** 1 = Monday … 7 = Sunday, for « Hebdomadaire ». */
  days: number[];
  cron: string;
  /** `AAAA-MM-JJ` of the last day, or empty: « jamais ». */
  end: string;
  /** Minutes, or empty: no limit. */
  maxMinutes: string;
  execution: Execution;
  /** A new session with the agent, model and effort of this item rather than the ones of the project. */
  ownSettings: boolean;
  agent: Agent;
  model: string | null;
  effort: Effort | null;
  /** The Claude account of a new session; empty: the least loaded one. */
  account: string;
  sessionId: string | null;
  guards: Required<ScheduledGuards>;
  enabled: boolean;
}

const two = (value: number): string => String(value).padStart(2, '0');

/** `2026-12-21`: the local day of `at`. */
export const dayText = (at: number): string => {
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};

/** `08:30`: the local hour of `at`. */
export const timeText = (at: number): string => {
  const date = new Date(at);
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
};

/** The instant of a local day and hour, or null when either is not one. */
export function instantOf(date: string, time: string): number | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const hour = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (day === null || hour === null) return null;
  const [year, month, dayOfMonth] = [Number(day[1]), Number(day[2]), Number(day[3])];
  const at = new Date(year, month - 1, dayOfMonth, Number(hour[1]), Number(hour[2]));
  return at.getMonth() === month - 1 && at.getDate() === dayOfMonth ? at.getTime() : null;
}

/** The quarter of an hour that follows `at`: where a new item is put when nothing says better. */
export function nextQuarter(at: number): number {
  const quarter = 15 * 60_000;
  return Math.ceil((at + 1) / quarter) * quarter;
}

const blank = (at: number): EditorDraft => ({
  itemId: null,
  kind: 'template',
  taskId: null,
  epicId: null,
  label: '',
  title: '',
  instructions: '',
  projectId: null,
  recurrence: 'once',
  date: dayText(at),
  time: timeText(at),
  days: [],
  cron: '',
  end: '',
  maxMinutes: String(DEFAULT_MAX_MINUTES),
  execution: 'new-session',
  ownSettings: false,
  agent: 'claude',
  model: null,
  effort: null,
  account: '',
  sessionId: null,
  guards: { ...DEFAULT_GUARDS },
  enabled: true,
});

/** Where « Planifier » puts a new item: the next quarter of an hour today, or 9 h of the day the screen is on. */
export function planStart(anchor: number, now: number): number {
  const day = startOfDay(anchor);
  if (day <= startOfDay(now)) return nextQuarter(now);
  const date = new Date(day);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 9).getTime();
}

/** The days the editor reads for the runs to come: from today, within what a reading of the agenda may span. */
export function horizonPeriod(now: number): Pick<Period, 'from' | 'to'> {
  const from = startOfDay(now);
  return { from, to: addDays(from, 60) };
}

/** « Planifier »: a new model, once, at `at`, in the project the screen is on when there is one. */
export const newDraft = (at: number, projectId: string | null): EditorDraft => ({ ...blank(at), projectId });

/** The first line of `text`, cut to what a title may hold: what « Planifier une tâche récurrente… » puts in the title. */
const titleOf = (text: string): string => (text.split('\n')[0] ?? '').trim().slice(0, TITLE_MAX);

/**
 * « Planifier une tâche récurrente… » of the palette ([SPEC-UI-11]): a new model every day at `at`, with the text typed
 * in the palette as its instructions and its first line as the title. Nothing is saved until the editor says so.
 */
export const recurringDraft = (at: number, projectId: string | null, text: string): EditorDraft => ({
  ...blank(at),
  projectId,
  recurrence: 'daily',
  title: titleOf(text),
  instructions: text.slice(0, INSTRUCTIONS_MAX),
});

/** A task of the backlog put on the grid at `at`: it keeps its text and its settings, the editor sets the hour. */
export const taskDraft = (task: Pick<Task, 'id' | 'text' | 'projectId'>, at: number): EditorDraft => ({
  ...blank(at),
  kind: 'task',
  taskId: task.id,
  label: task.text,
  projectId: task.projectId,
  maxMinutes: '',
  execution: 'backlog',
});

/**
 * An epic given to a session at `at` ([SPEC-PL-8], [SPEC-AG-11]): it keeps its name and its tasks, the editor sets the
 * hour and the session (one of its project, to pick).
 */
export const epicDraft = (epic: Pick<Epic, 'id' | 'title' | 'projectId'>, at: number): EditorDraft => ({
  ...blank(at),
  kind: 'epic',
  epicId: epic.id,
  label: epic.title,
  projectId: epic.projectId,
  maxMinutes: '',
  execution: 'imposed-session',
});

/** A copy of a model: the same form with a new name, saved as another item. Tasks and epics are planned once. */
export function duplicateDraft(draft: EditorDraft): EditorDraft | null {
  if (draft.kind !== 'template') return null;
  return { ...draft, itemId: null, title: `${draft.title} (copie)`.slice(0, TITLE_MAX), guards: { ...draft.guards } };
}

/** The form of an item that is stored; null for a row that cannot be read (it can only be deleted). */
export function draftOfItem(item: LabelledItem): EditorDraft | null {
  if (item.problem !== null) return null;
  const { recurrence, execution } = item;
  const base: EditorDraft = {
    ...blank(item.createdAt),
    itemId: item.id,
    kind: item.kind,
    taskId: item.taskId,
    epicId: item.epicId,
    label: item.kind === 'template' ? '' : item.label,
    title: item.title,
    instructions: item.instructions,
    projectId: item.projectId,
    maxMinutes: item.maxMinutes === null ? '' : String(item.maxMinutes),
    execution: execution.type,
    guards: { ...DEFAULT_GUARDS, ...item.guards },
    enabled: item.enabled,
  };
  if (execution.type === 'new-session') {
    base.ownSettings = execution.agent !== undefined || execution.model !== undefined || execution.effort !== undefined;
    base.agent = execution.agent ?? 'claude';
    base.model = execution.model ?? null;
    base.effort = execution.effort ?? null;
    base.account = execution.account ?? '';
  } else if (execution.type === 'imposed-session') base.sessionId = execution.sessionId;
  base.recurrence = recurrence.kind;
  if (recurrence.kind === 'once') {
    base.date = dayText(recurrence.at);
    base.time = timeText(recurrence.at);
    return base;
  }
  base.end = recurrence.end ?? '';
  if (recurrence.kind === 'cron') base.cron = recurrence.expression;
  else {
    base.time = recurrence.time;
    if (recurrence.kind === 'weekly') base.days = [...recurrence.days];
  }
  return base;
}

/** The recurrence the form says, or what is wrong with it. The day belongs to « Une fois » alone. */
export function recurrenceOf(draft: EditorDraft): Recurrence | { error: string } {
  const end = draft.end === '' ? null : draft.end;
  if (draft.recurrence === 'once') {
    const at = instantOf(draft.date, draft.time);
    return at === null
      ? { error: 'Jour et heure : une date et une heure valides sont attendues' }
      : { kind: 'once', at };
  }
  if (end !== null && instantOf(end, '00:00') === null) return { error: 'Fin : une date valide est attendue' };
  if (draft.recurrence === 'cron') {
    const expression = draft.cron.trim();
    return expression === ''
      ? { error: 'Cron : une expression à cinq champs est attendue (« 30 8 * * 1-5 »)' }
      : { kind: 'cron', expression, end };
  }
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(draft.time)) return { error: 'Heure : HH:MM attendu' };
  if (draft.recurrence === 'weekly') {
    if (draft.days.length === 0) return { error: 'Hebdomadaire : choisir au moins un jour' };
    return { kind: 'weekly', time: draft.time, days: [...draft.days].sort((a, b) => a - b), end };
  }
  return { kind: draft.recurrence, time: draft.time, end };
}

function executionOf(draft: EditorDraft): ScheduledExecution | { error: string } {
  if (draft.execution === 'backlog') return { type: 'backlog' };
  if (draft.execution === 'imposed-session') {
    return draft.sessionId === null
      ? { error: 'Session imposée : choisir la session qui reçoit la consigne' }
      : { type: 'imposed-session', sessionId: draft.sessionId };
  }
  return {
    type: 'new-session',
    ...(draft.ownSettings ? { agent: draft.agent, model: draft.model, effort: draft.effort } : {}),
    ...(draft.account === '' ? {} : { account: draft.account }),
  };
}

function maxMinutesOf(draft: EditorDraft): number | null | { error: string } {
  const text = draft.maxMinutes.trim();
  if (text === '') return null;
  const minutes = Number(text);
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_MINUTES_LIMIT
    ? minutes
    : { error: `Durée maximale : un nombre entier de minutes entre 1 et ${MAX_MINUTES_LIMIT}, ou vide` };
}

const failed = <T>(value: T | { error: string }): value is { error: string } =>
  typeof value === 'object' && value !== null && 'error' in value;

/** What a model needs that a task or an epic has already: a name, a consigne, a project to open a session in. */
function modelProblem(draft: EditorDraft): string | null {
  if (draft.title.trim() === '') return 'Nom : un texte est attendu';
  if (draft.title.trim().length > TITLE_MAX) return `Nom : ${TITLE_MAX} caractères au plus`;
  if (draft.instructions.trim() === '') return 'Consigne : un texte est attendu';
  if (draft.instructions.trim().length > INSTRUCTIONS_MAX) return `Consigne : ${INSTRUCTIONS_MAX} caractères au plus`;
  if (draft.execution === 'new-session' && draft.projectId === null)
    return 'Projet : une nouvelle session s’ouvre dans un projet, à choisir';
  return null;
}

/** What the server is asked to create, or what is wrong with the form. */
export function inputOf(draft: EditorDraft): ScheduledItemInput | { error: string } {
  const recurrence = recurrenceOf(draft);
  if (failed(recurrence)) return recurrence;
  const execution = executionOf(draft);
  if (failed(execution)) return execution;
  const common = { recurrence, execution, guards: draft.guards, enabled: draft.enabled };
  if (draft.kind !== 'template')
    return {
      ...common,
      kind: draft.kind,
      projectId: null,
      taskId: draft.taskId,
      epicId: draft.epicId,
      title: '',
      instructions: '',
      maxMinutes: null,
    };
  const problem = modelProblem(draft);
  if (problem !== null) return { error: problem };
  const maxMinutes = maxMinutesOf(draft);
  if (failed(maxMinutes)) return maxMinutes;
  return {
    ...common,
    kind: 'template',
    projectId: draft.projectId,
    taskId: null,
    epicId: null,
    title: draft.title.trim(),
    instructions: draft.instructions.trim(),
    maxMinutes,
  };
}

/** What the server is asked to change on a stored item: a task or an epic only has its hour, session and guards. */
export function patchOf(draft: EditorDraft): ScheduledItemPatch | { error: string } {
  const input = inputOf(draft);
  if (failed(input)) return input;
  const { recurrence, execution, guards, enabled } = input;
  if (draft.kind !== 'template') return { recurrence, execution, guards, enabled };
  const { projectId, title, instructions, maxMinutes } = input;
  return { projectId, title, instructions, maxMinutes, recurrence, execution, guards, enabled };
}

/** « 3 sur 4 réussies »; null on a machine that does not say. */
export function historyText(history: ItemHistory | undefined): string | null {
  if (history === undefined) return null;
  if (history.total === 0) return 'Aucune exécution terminée';
  return `${history.succeeded} sur ${history.total} ${history.succeeded > 1 ? 'réussies' : 'réussie'}`;
}

export interface NextRun {
  id: string;
  at: number;
  /** The hour as the column says it; `state` when the run is not simply waiting for its hour. */
  when: string;
  state: string | null;
}

/** The runs of an item that have not started, the first `limit`: what the machine reads for it over `view`. */
export function nextRuns(
  view: Pick<AgendaView, 'occurrences'> | null,
  itemId: string,
  now: number,
  limit = 5,
): NextRun[] {
  if (view === null) return [];
  return view.occurrences
    .filter((run: AgendaOccurrence) => run.itemId === itemId && MOVABLE_STATUSES.includes(run.status))
    .sort((a, b) => a.dueAt - b.dueAt)
    .slice(0, limit)
    .map((run) => ({
      id: run.id,
      at: run.dueAt,
      when: shortWhen(run.dueAt, now),
      state: run.status === 'pending' ? null : RUN_STATUS_LABELS[run.status],
    }));
}

/** What a session does with an instruction typed into it ([SPEC-AG-3]): the line shown beside its state. */
function consequence(session: Pick<Session, 'status'>): string {
  switch (session.status) {
    case 'starting':
    case 'running':
      return 'occupée : l’exécution attend la fin du tour (30 min au plus), puis passe au créneau suivant';
    case 'waiting':
      return 'attend une réponse : rien n’est envoyé, l’exécution passe au créneau suivant';
    case 'idle':
      return 'libre : reçoit la consigne telle quelle';
    case 'exited':
      return 'terminée : reprise avant l’envoi';
  }
}

/**
 * The sessions an item can type into, each with its state and what that means for the run, most recent first. An
 * epic is typed into a session of its own project ([SPEC-PL-8]).
 */
export function sessionChoices(
  sessions: readonly Session[],
  projects: readonly Pick<Project, 'id' | 'name'>[],
  now: number,
  onlyProject: string | null,
): PickerItem[] {
  return sessions
    .filter((session) => onlyProject === null || session.projectId === onlyProject)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((session) => {
      const project = projects.find((candidate) => candidate.id === session.projectId)?.name;
      const state = STATUS_LABEL[displayStatus(session, now)];
      return {
        id: session.id,
        label: sessionTitle(session.title),
        detail: `${project === undefined ? '' : `${project} · `}${state} · ${consequence(session)}`,
      };
    });
}

/** The project of an epic, for the sessions it can be typed into. */
export const projectOfEpic = (epics: readonly Pick<Epic, 'id' | 'projectId'>[], epicId: string | null): string | null =>
  epics.find((epic) => epic.id === epicId)?.projectId ?? null;
