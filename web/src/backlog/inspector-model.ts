import type { TaskQuestion } from '../../../shared/analysis.ts';
import type { AgentInfo, Session, Task, TaskRunSettings, WorkspaceMode } from '../../../shared/types.ts';
import { formatConfidence } from './triage-cell.ts';
import { llmChoices, type LlmSelection } from '../llm-choices.ts';

// [SPEC-UI-6] [SPEC-PL-10] What the inspector of a task says in its head and in its « Exécution » table, as pure functions.

/** An analysis exists to be read for a task that is open and that an agent does: not a finished one, not a command. */
export function isAnalyzable(task: Task): boolean {
  return task.status !== 'done' && task.execution?.type !== 'command';
}

/** `A`, `B`, `C`…: the letter of the n-th option of a question. */
export const optionLetter = (index: number): string => String.fromCharCode(65 + index);

/** The tasks of an epic that are finished, out of all of them: the `1/5` of the epic chip. */
export function epicProgress(
  epicId: string,
  tasks: readonly Pick<Task, 'epicId' | 'status'>[],
): { done: number; total: number } {
  const members = tasks.filter((task) => task.epicId === epicId);
  return { done: members.filter((task) => task.status === 'done').length, total: members.length };
}

/** The first line of the text of a task is its title; what follows is its description (empty when there is none). */
export function descriptionOf(text: string): string {
  const lines = text.split('\n');
  const first = lines.findIndex((line) => line.trim() !== '');
  return first < 0
    ? ''
    : lines
        .slice(first + 1)
        .join('\n')
        .trim();
}

/** How the sessions of a task are opened: a task cut into sub-tasks gets a session for each of them. */
export function modeLabel(task: Task, subtasks: number): string {
  if (task.execution?.type === 'command') return 'commande';
  if (task.status === 'started') return 'session lancée';
  return subtasks > 1 ? 'une session par sous-tâche' : 'nouvelle session';
}

/**
 * [SPEC-WS-2] Where a task is worked on. The queue gives each task a copy of its own, whatever the mode of its project;
 * that mode decides only for the session an owner opens by hand. A command runs in the folder of the project. A task
 * under way in a session the queue did not launch (an epic entrusted to it) is worked on where that session is.
 */
export function folderLabel(
  task: Task,
  mode: WorkspaceMode | undefined,
  session: Pick<Session, 'subtaskId'> | undefined,
): string {
  if (task.execution?.type === 'command') return 'dossier du projet';
  if (task.automation !== 'manual')
    return session !== undefined && session.subtaskId === null ? 'dossier de la session' : 'copie isolée de la tâche';
  return mode === 'shared' ? 'dossier du projet' : 'copie isolée de la tâche';
}

/** The Claude account of a task: missing follows the load, null is the main one, else the account itself. */
export function accountLabel(settings: TaskRunSettings | null): string {
  if (settings === null || settings.account === undefined) return 'auto, le moins chargé';
  return settings.account === null ? 'compte principal' : settings.account;
}

/** `claude Opus 5.5 · high`: what the sessions of the task will use, as the model and the effort are named in the catalogue. */
export function selectionLabel(agents: AgentInfo[], selection: LlmSelection): string {
  const { models, model, effort } = llmChoices(agents, selection);
  const named = model === null ? null : (models.find((item) => item.value === model)?.label ?? model);
  return [selection.agent, named].filter((part) => part !== null).join(' ') + (effort === null ? '' : ` · ${effort}`);
}

export interface Release {
  text: string;
  /** What comes with it, in faint text. */
  note: string | null;
  tone: 'ok' | 'warn' | 'info' | 'none';
}

const hhmm = (at: number): string => new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/**
 * « Au déblocage »: what happens when the task is free to start, from its verdict, its questions and the owner's
 * confirmation. Null where it means nothing: a task that is finished, under way or a command.
 */
export function releaseState(task: Task, questions: readonly TaskQuestion[], threshold: number | null): Release | null {
  if (task.status !== 'todo' || task.execution?.type === 'command') return null;
  if (task.automation === 'manual') return { text: 'tu t’en charges', note: 'Cerebro ne la lance pas', tone: 'warn' };
  const open = questions.filter((question) => question.status === 'open');
  const triage = task.triage;
  const under =
    triage !== null && triage.confidence !== null && threshold !== null && triage.confidence < threshold
      ? `${formatConfidence(triage.confidence)}, sous le seuil de ${formatConfidence(threshold)}`
      : null;
  if (open.some((question) => question.kind !== 'confirm'))
    return { text: 'attend ta réponse', note: 'part seule ensuite', tone: 'warn' };
  if (open.length > 0) return { text: 'attend ta validation', note: under, tone: 'warn' };
  if (task.validatedAt !== null)
    return { text: 'part seule', note: `confirmé à ${hhmm(task.validatedAt)}`, tone: 'ok' };
  switch (triage?.verdict) {
    case 'human':
      return { text: 'attend ta décision', note: null, tone: 'warn' };
    case 'prerequisite':
      return { text: 'après ses prérequis', note: null, tone: 'info' };
    case 'autonomous':
      return under === null
        ? { text: 'part seule', note: null, tone: 'ok' }
        : { text: 'attend ta confirmation', note: under, tone: 'warn' };
    default:
      return { text: 'pas encore analysée', note: null, tone: 'none' };
  }
}
