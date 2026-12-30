import { ACTIVE_RUN_STATUSES, type EpicRun } from '../../../shared/backlog.ts';
import type { Epic, Session, Task, WorkspaceMode } from '../../../shared/types.ts';
import { WORKSPACE_TARGET } from '../format.ts';
import type { CopyWork } from '../integrations/integration-model.ts';
import { dependencyOrder, onlyIntegrationLeft, openBlockers, taskLabelIn, taskPill, type TaskPill } from './tasks.ts';

// [SPEC-UI-6] What a row of the list and the inspector both say about a task or an epic: its status, what blocks it
// and which actions it offers. One place, so that the two never disagree.

export interface StartButton {
  label: 'Traiter dans une session…' | 'Relancer' | 'Lancement…';
  disabled: boolean;
  title: string | undefined;
}

export interface TaskWorld {
  sessions: readonly Session[];
  /**
   * The tasks of every project of the machine: the copy of a task handed to another project is found there, and so is
   * a dependency of another project ([SPEC-DP-2]).
   */
  tasks: readonly Task[];
  /** Ids of the tasks and epics whose launch is under way. */
  launching: ReadonlySet<string>;
  /** A command of the task is running. */
  commandActive: boolean;
  /** What its copy is waiting for (`copyWork`); missing: nothing. */
  conflicts?: CopyWork;
}

export interface TaskState {
  /** The session working on the task. */
  session: Session | undefined;
  /** The session the task came from. */
  source: Session | undefined;
  /** Dependencies of the task that still exist, whatever their project. */
  dependencies: Task[];
  /** Dependencies still open: while any is, the task cannot start. */
  blockers: Task[];
  pill: TaskPill;
  /** Handed to another project: started there, not here. */
  delegated: boolean;
  /** Its session is still alive: restarting would start a second one and detach the first. */
  sessionActive: boolean;
  /** The primary button, or null when none applies. */
  start: StartButton | null;
  canDelegate: boolean;
  /** Whether the « Rattacher » button may be offered (the button itself checks the task is claimable). */
  canClaim: boolean;
}

export function taskState(task: Task, world: TaskWorld): TaskState {
  const { sessions, tasks, launching, commandActive } = world;
  const session = sessions.find((candidate) => candidate.id === task.sessionId);
  const source = sessions.find((candidate) => candidate.id === task.sourceSessionId);
  const byId = new Map(tasks.map((candidate) => [candidate.id, candidate]));
  const dependencies = task.dependsOn.map((id) => byId.get(id)).filter((dep): dep is Task => dep !== undefined);
  const blockers = openBlockers(task, tasks);
  const delegated = tasks.some((candidate) => candidate.originTaskId === task.id);
  const sessionActive = task.status === 'started' && session !== undefined && session.status !== 'exited';
  const launchingNow = launching.has(task.id);
  return {
    session,
    source,
    dependencies,
    blockers,
    pill: taskPill(task, session, blockers.length > 0, world.conflicts ?? null),
    delegated,
    sessionActive,
    // While its copy is held or its run has failed, a session by hand would work outside of it: what lifts the hold comes first.
    start:
      task.status !== 'done' &&
      (world.conflicts ?? null) === null &&
      !task.failedRun &&
      !sessionActive &&
      !commandActive &&
      !delegated &&
      !onlyIntegrationLeft(task)
        ? {
            label: launchingNow ? 'Lancement…' : task.status === 'started' ? 'Relancer' : 'Traiter dans une session…',
            disabled: launchingNow || blockers.length > 0,
            title: blockers.length > 0 ? "Terminez d'abord les tâches dont celle-ci dépend" : undefined,
          }
        : null,
    canDelegate:
      task.status === 'todo' &&
      task.epicId === null &&
      task.execution?.type !== 'command' &&
      !delegated &&
      blockers.length === 0,
    canClaim: !sessionActive && !commandActive,
  };
}

// What the step of a live epic run says of the task that is its current one.
const RUN_STEP_STATE: Partial<Record<EpicRun['status'], string>> = {
  running: 'en cours',
  'waiting-validation': 'à valider',
  blocked: 'bloquée',
  failed: 'échec',
};

/**
 * [SPEC-DP-3] The « Exécution » column: how the task runs, or ran, from what is known today. `run`: the last
 * execution of the epic the task belongs to. « copie isolée » and « planifiée … » come with the lots that know them.
 */
export function executionLabel(task: Task, run: EpicRun | null): string {
  const step = run === null ? 0 : run.order.indexOf(task.id) + 1;
  if (task.status === 'done') return step > 0 ? `étape ${step} · terminée` : 'terminée';
  if (run !== null && step > 0 && (ACTIVE_RUN_STATUSES.includes(run.status) || run.status === 'failed')) {
    if (run.currentTaskId === task.id) return `étape ${step} · ${RUN_STEP_STATE[run.status] ?? run.status}`;
    return run.singleSession === true ? `étape ${step} · session de l'epic` : `étape ${step}`;
  }
  if (task.execution?.type === 'command') return 'commande';
  if (task.failedRun) return 'exécution arrêtée';
  return task.status === 'started' ? 'session lancée' : 'nouvelle session';
}

export interface EpicWorld {
  sessions: readonly Session[];
  /** The tasks of every project. */
  tasks: readonly Task[];
  /** The epics of every project: the copy of an epic handed to another project is found there. */
  epics: readonly Epic[];
  /** The tasks of the project of the epic. */
  projectTasks: readonly Task[];
  /** Name of a project, for the dependencies of another project that hold the epic back. */
  projectName: (projectId: string) => string;
  launching: ReadonlySet<string>;
  /** Where the project starts its conversations; a run already started keeps its own place. */
  workspaceMode: WorkspaceMode;
}

export interface EpicState {
  members: Task[];
  /** The tasks still to do, in the order the server runs them. */
  open: Task[];
  done: number;
  /** Rank of each open task in that order, from 1. */
  position: Map<string, number>;
  /** Open dependencies of its tasks that lie outside the epic, in this project or in another one. */
  outsideBlockers: Task[];
  /** The live session working on one of its tasks. */
  activeSession: Session | undefined;
  /** The run already started goes on where it began. */
  continuedWorkspace: NonNullable<EpicRun['workspace']> | null;
  /** The server refuses another run while one is active or failed (resumed from its panel). */
  runHoldsEpic: boolean;
  /** Handed to another project, itself or through one of its tasks. */
  delegated: boolean;
  startBlocked: boolean;
  /** Why the button is disabled, written beside it: a tooltip alone went unnoticed. */
  startHint: string;
  /** The primary button, null while a run holds the epic. */
  start: { label: string; disabled: boolean; title: string } | null;
  canDelegate: boolean;
}

export function epicState(epic: Epic, world: EpicWorld, run: EpicRun | null): EpicState {
  const { sessions, tasks, epics, projectTasks, projectName, launching, workspaceMode } = world;
  const members = projectTasks.filter((task) => task.epicId === epic.id);
  const open = dependencyOrder([...members]).filter((task) => task.status !== 'done');
  // [SPEC-DP-2] A prerequisite may belong to another project: it is read among the tasks of the machine.
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const outsideBlockers = open
    .flatMap((task) => task.dependsOn)
    .map((id) => byId.get(id))
    .filter((task): task is Task => task !== undefined && task.epicId !== epic.id && task.status !== 'done');
  const activeSession = open
    .map((task) => (task.status === 'started' ? sessions.find((session) => session.id === task.sessionId) : undefined))
    .find((session) => session !== undefined && session.status !== 'exited');
  const continuedWorkspace = run?.workspace ?? null;
  const runHoldsEpic = run !== null && (ACTIVE_RUN_STATUSES.includes(run.status) || run.status === 'failed');
  const delegated =
    epics.some((other) => other.originEpicId === epic.id) ||
    open.some((task) => tasks.some((other) => other.originTaskId === task.id));
  const startBlocked = open.length === 0 || outsideBlockers.length > 0 || activeSession !== undefined || delegated;
  const startHint =
    open.length === 0
      ? 'Aucune tâche ouverte dans cet epic'
      : delegated
        ? 'Traité dans un autre projet : supprimez sa copie pour le traiter ici'
        : outsideBlockers.length > 0
          ? `Attend des tâches hors de l'epic : ${outsideBlockers
              .map((task) => taskLabelIn(task, epic.projectId, projectName, 60))
              .join(' · ')}`
          : activeSession !== undefined
            ? 'Une session traite déjà cet epic'
            : `Le serveur ordonnance les ${open.length} tâche(s) selon leurs dépendances${continuedWorkspace ? `, dans ${continuedWorkspace.path}` : ''}`;
  const launchingNow = launching.has(epic.id);
  const label = launchingNow
    ? 'Lancement…'
    : continuedWorkspace?.mode === 'isolated'
      ? 'Poursuivre l’epic dans son worktree'
      : continuedWorkspace !== null
        ? 'Poursuivre l’epic dans son dossier d’origine'
        : open.every((task) => task.execution?.type === 'command')
          ? "Traiter l'epic"
          : `Traiter l'epic ${WORKSPACE_TARGET[workspaceMode]}`;
  return {
    members,
    open,
    done: members.length - open.length,
    position: new Map(open.map((task, index) => [task.id, index + 1])),
    outsideBlockers,
    activeSession,
    continuedWorkspace,
    runHoldsEpic,
    delegated,
    startBlocked,
    startHint,
    start: runHoldsEpic ? null : { label, disabled: launchingNow || startBlocked, title: startHint },
    canDelegate: !runHoldsEpic && !delegated && open.length > 0,
  };
}
