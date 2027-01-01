import { isActiveRun, type EpicRun } from '../shared/backlog.ts';
import {
  settledActions,
  taskExcerpt,
  waitingSubtaskIds,
  type TaskSubtask,
  type TriageInput,
} from '../shared/analysis.ts';
import { launchMessage } from '../shared/launch-message.ts';
import {
  compareQueueEntries,
  inPlanningWindow,
  isAtWork,
  type QueueEntry,
  type SchedulerSettings,
  type TaskRun,
} from '../shared/scheduler.ts';
import type { Agent, Project, Session, SessionDefaults, Task } from '../shared/types.ts';
import { AgendaRunner, type CommandRunInfo, type EpicRunInfo, type TaskStanding } from './agenda-runner.ts';
import type { ScheduledRun } from '../shared/scheduled.ts';
import type { CerebroDatabase } from './db.ts';
import type { SchedulerSettingsStore } from './scheduler-settings.ts';
import type { CreateSessionOptions } from './sessions.ts';
import { COPY_UPDATING } from './copy-update.ts';
import { TaskAnalysisStore } from './task-analysis-store.ts';
import { TaskExecution } from './task-execution.ts';
import { TaskRunStore } from './task-runs.ts';
import { loadTriageInputs } from './task-triage.ts';
import { retryWhileProjectChanges, type TaskWorkspaces } from './task-workspaces.ts';
import type { TopicLaunch } from './topic-collector.ts';
import { chooseClaudeAccount, usageTracker } from './usage.ts';
import { errorMessage } from './util.ts';

export interface SchedulerOptions {
  /** Starts a session: `SessionManager.create`. */
  createSession: (
    project: Project,
    overrides: Partial<SessionDefaults>,
    options: CreateSessionOptions,
  ) => Promise<Session>;
  /** Closes a session (`SessionManager.kill`). */
  kill: (sessionId: string) => boolean;
  /** Types a line into a session (`typeIntoSession`): the answers of the owner reach the session that asked. */
  type: (sessionId: string, text: string) => Promise<boolean>;
  /** Raises the alert of a session to deal with (`SessionManager.alertAttention`). */
  alert: (sessionId: string, reason: string) => void;
  /** Deletes a session and its files (`SessionManager.delete`). */
  deleteSession: (sessionId: string) => Promise<unknown>;
  /** [SPEC-PL-7] Launches the session that resolves the conflicts left in the copy of a task; answers its id. */
  resolveConflicts: (taskId: string) => Promise<string>;
  now?: () => number;
  /** The account a session of `agent` would run on and its load in percent (unknown: 0). `wanted`: the task's own. */
  pickAccount?: (agent: Agent, wanted: string | null | undefined) => Promise<{ account: string | null; load: number }>;
  intervalMs?: number;
  /** How long to wait before repeating a launch refused because the project changed. */
  retryWaitMs?: number;
  /** A task, its sub-tasks or its run changed: the interface reads again. */
  onChange?: (taskId: string) => void;
  /** [SPEC-TP-5] The synthesis of the topics a task is linked to for its launch message, and the session's subscription. */
  topics?: TopicLaunch;
  /** [SPEC-AG-3] Reopens a session that has exited (`SessionManager.resume`). */
  resume?: (sessionId: string) => Promise<unknown>;
  /** [SPEC-PL-8] Gives an epic to a session (`entrustEpic`). */
  entrust?: (epicId: string, sessionId: string) => Promise<unknown>;
  /** [SPEC-AG-2] Starts the command of a command task (`CommandExecutor.start`). */
  startCommand?: (taskId: string) => Promise<unknown>;
  /** The runs of an epic and of a command task, to tell how the ones the agenda started ended. */
  epicRuns?: (epicId: string) => EpicRunInfo[];
  commandRuns?: (taskId: string) => CommandRunInfo[];
  /** Tells the owner that a run of the agenda failed, did not start or waits for a confirmation. */
  notify?: (text: string) => void;
  /** A run of the agenda changed: the interface reads the agenda again. */
  onAgendaChange?: () => void;
  log?: (cause: unknown, message: string) => void;
}

/** A sub-task ready to start, with what a launch needs. */
interface Candidate {
  entry: QueueEntry;
  task: Task;
  project: Project;
  subtask: TaskSubtask;
  subtasks: TaskSubtask[];
  run: TaskRun | null;
  agent: Agent;
  /** [SPEC-AG-2] The hour posed in the agenda when it is still to come: `plan` holds the sub-task back until then. */
  waitsUntil: number | null;
}

/** What `examine` knows once per pass. */
interface Pass {
  projects: Map<string, Project>;
  tasks: Task[];
  triage: Map<string, TriageInput>;
  runs: Map<string, TaskRun>;
  /** Tasks an epic run in progress takes care of. */
  epicMembers: Set<string>;
  now: number;
  /** [SPEC-AG-2] The hour posed in the agenda on a task, until its run starts: held until then, first in line after. */
  posted: Map<string, number>;
}

export interface QueueItem {
  taskId: string;
  subtaskId: string;
  projectId: string;
  title: string;
  subtaskTitle: string;
  position: number;
  /** Why it does not start now, or null when it does. */
  hold: string | null;
  /** What holds it back, for the screen to say who it waits for. */
  holdKind: HoldKind | null;
}

export type HoldKind = 'suspended' | 'hour' | 'window' | 'project' | 'machine' | 'quota';

export interface QueuePlan {
  settings: SchedulerSettings;
  /** The file could not be read: nothing starts until it can. */
  settingsError: string | null;
  sessionsAtWork: number;
  items: QueueItem[];
  startable: Candidate[];
  /** What keeps back a task whose posed hour is reached and that is not in the queue ([SPEC-AG-2]). */
  postedHolds: Map<string, string>;
}

export interface LaunchResult {
  started: boolean;
  /** Why nothing started, or the failure of the launch. */
  reason: string | null;
  runId: string | null;
  sessionId: string | null;
}

/** « 11/03 à 09:00 »: the hour of a plan, in the time zone of the machine. */
const hourLabel = (at: number): string => {
  const date = new Date(at);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(date.getDate())}/${two(date.getMonth() + 1)} à ${two(date.getHours())}:${two(date.getMinutes())}`;
};

/** [SPEC-AG-2] What the queue says of a task: why it does not start, and whether it waits for a place. */
function standingIn(plan: QueuePlan): (taskId: string) => TaskStanding {
  const head = new Map<string, QueueItem>();
  for (const item of plan.items) if (!head.has(item.taskId)) head.set(item.taskId, item);
  return (taskId) => {
    const item = head.get(taskId);
    if (item !== undefined)
      return item.hold === null
        ? null
        : {
            reason: item.hold,
            place: item.holdKind === 'machine' || item.holdKind === 'project' || item.holdKind === 'quota',
          };
    const reason = plan.postedHolds.get(taskId);
    return reason === undefined ? null : { reason, place: false };
  };
}

const minutesOf = (at: number): number => {
  const date = new Date(at);
  return date.getHours() * 60 + date.getMinutes();
};

/** [SPEC-PL-6] The queue of the tasks, and what starts them. */
export class Scheduler {
  private readonly db: CerebroDatabase;
  private readonly settings: SchedulerSettingsStore;
  private readonly workspaces: TaskWorkspaces;
  private readonly options: SchedulerOptions;
  readonly analyses: TaskAnalysisStore;
  readonly runs: TaskRunStore;
  /** What becomes of a run once its sessions work: closing, failing, committing, merging, the owner's decisions. */
  readonly execution: TaskExecution;
  /** [SPEC-AG-2] The items of the agenda: what is due, what runs, how it ends. */
  readonly agenda: AgendaRunner;
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private poked = false;
  private closed = false;

  constructor(
    db: CerebroDatabase,
    settings: SchedulerSettingsStore,
    workspaces: TaskWorkspaces,
    options: SchedulerOptions,
  ) {
    this.db = db;
    this.settings = settings;
    this.workspaces = workspaces;
    this.options = options;
    this.analyses = new TaskAnalysisStore(db);
    this.runs = new TaskRunStore(db);
    this.execution = new TaskExecution({
      db,
      runs: this.runs,
      analyses: this.analyses,
      workspaces,
      kill: options.kill,
      deleteSession: options.deleteSession,
      resolveConflicts: options.resolveConflicts,
      suspended: () => settings.read().settings.suspended,
      relaunch: (taskId) => this.launch(taskId, true),
      copyReady: (taskId, asked) => {
        if (this.closed) return;
        if (!asked) return this.poke();
        void this.launch(taskId, true).catch((cause) =>
          (options.log ?? (() => {}))(cause, 'Planificateur : lancement après la mise à jour d’une copie.'),
        );
      },
      type: options.type,
      alert: options.alert,
      onChange: (taskId) => options.onChange?.(taskId),
      ...(options.notify === undefined ? {} : { notify: options.notify }),
      log: options.log ?? (() => {}),
      now: options.now ?? Date.now,
    });
    this.agenda = new AgendaRunner(db, settings, this.runs, {
      now: options.now ?? Date.now,
      createSession: options.createSession,
      type: options.type,
      kill: options.kill,
      pickAccount: options.pickAccount ?? defaultPickAccount,
      ...(options.resume === undefined ? {} : { resume: options.resume }),
      ...(options.entrust === undefined ? {} : { entrust: options.entrust }),
      ...(options.startCommand === undefined ? {} : { startCommand: options.startCommand }),
      ...(options.epicRuns === undefined ? {} : { epicRuns: options.epicRuns }),
      ...(options.commandRuns === undefined ? {} : { commandRuns: options.commandRuns }),
      ...(options.notify === undefined ? {} : { notify: options.notify }),
      onChange: () => options.onAgendaChange?.(),
      log: options.log ?? (() => {}),
    });
  }

  /** Once at start-up, whether or not the timer runs: a launch that was under way when the server stopped has failed. */
  recover(): void {
    this.execution.recover();
    this.agenda.recover();
  }

  /** Looks at the queue every second. Never called by the tests that build the server. */
  start(): void {
    if (this.timer !== null || this.closed) return;
    const log = this.options.log ?? (() => {});
    this.timer = setInterval(
      () => void this.tick().catch((cause) => log(cause, 'Planificateur : tour interrompu.')),
      this.options.intervalMs ?? 1000,
    );
    this.timer.unref();
  }

  /** Looks at the queue now: something changed that may free a place. */
  poke(): void {
    if (this.timer === null || this.poked || this.closed) return;
    this.poked = true;
    setImmediate(() => {
      this.poked = false;
      void this.tick().catch((cause) => (this.options.log ?? (() => {}))(cause, 'Planificateur : tour interrompu.'));
    });
  }

  async stop(): Promise<void> {
    this.closed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.chain.catch(() => {});
    await this.execution.stop();
  }

  /** One pass: starts what the caps and the quota allow. Passes and launches never overlap. */
  tick(): Promise<void> {
    return this.exclusive(async () => {
      if (this.closed) return;
      // The sessions at work are looked after whatever the caps say, a suspension included.
      await this.execution.supervise();
      await this.deliverAnswers();
      // The runs of the agenda come before the queue: one that waited for a place takes the first one that frees.
      await this.agenda
        .tick()
        .catch((cause) =>
          (this.options.log ?? (() => {}))(cause, 'Planificateur : exécutions de l’agenda interrompues.'),
        );
      const plan = await this.plan();
      this.agenda.syncTasks(standingIn(plan));
      for (const candidate of plan.startable) {
        if (this.closed) return;
        await this.begin(candidate);
      }
    });
  }

  /**
   * [SPEC-PL-9] The answers the owner gave to the questions of sub-task sessions come before any launch: each is typed
   * into its session at the first free place of the machine. A suspension holds them like any automatic start.
   */
  private async deliverAnswers(): Promise<void> {
    const state = this.settings.read();
    if (state.settings.suspended) return;
    let atWork = this.db.listSessions().filter((session) => isAtWork(session.status)).length;
    for (const question of this.analyses.answersToType()) {
      if (this.closed || atWork >= state.settings.maxSessions) return;
      const session = question.sessionId === null ? null : this.db.getSession(question.sessionId);
      // A session that is gone fails its run in the next pass: the answer has nowhere to go.
      if (session === null || session.status === 'exited') continue;
      if (await this.execution.deliver(question)) atWork++;
    }
  }

  /** [SPEC-AG-3] The owner confirms a run that asked for it; it starts at the next pass. Null when it no longer waits. */
  confirmRun(runId: string): Promise<ScheduledRun | null> {
    return this.exclusive(async () => this.agenda.confirm(runId));
  }

  /**
   * « Lancer » ([SPEC-PL-4]): the first sub-task of the task that is ready starts at once, outside the caps. With
   * `account` ([SPEC-PL-19]), that Claude account becomes the one the task imposes; a task with nothing ready keeps its own.
   */
  launch(taskId: string, anyway = false, account?: string | null): Promise<LaunchResult> {
    return this.exclusive(async () => {
      const task = this.db.getTask(taskId);
      if (task === null) return { started: false, reason: 'Tâche introuvable', runId: null, sessionId: null };
      const pass = this.pass([task]);
      const found = this.examine(task, pass, { validated: true, dependencies: anyway, project: true });
      if ('reason' in found) return { started: false, reason: found.reason, runId: null, sessionId: null };
      if (account === undefined) return this.begin(found.candidate, true);
      const moved = this.db.updateTask(taskId, { runSettings: { ...task.runSettings, account } });
      return this.begin({ ...found.candidate, task: moved ?? task }, true);
    });
  }

  /** « Réessayer » ([SPEC-PL-7]): never beside a pass, which could start the same update. */
  retryUpdate(runId: string): Promise<string | null> {
    return this.exclusive(() => this.execution.retryUpdate(runId));
  }

  /**
   * [SPEC-PL-7] The message the next sub-task of `taskId` would start with, for the preview of the Carte: the sub-task in
   * progress, else the first one ready, else the first one to do. Null when the task has none left or does not exist.
   */
  previewLaunchMessage(taskId: string): { subtask: { position: number; title: string }; message: string } | null {
    const task = this.db.getTask(taskId);
    if (task === null) return null;
    const input = this.pass([task]).triage.get(taskId);
    if (input === undefined) return null;
    const waiting = waitingSubtaskIds(input);
    const subtasks = this.analyses.subtasks(taskId);
    const subtask =
      subtasks.find((candidate) => candidate.status === 'in_progress') ??
      subtasks.find((candidate) => candidate.status === 'todo' && !waiting.has(candidate.id)) ??
      subtasks.find((candidate) => candidate.status === 'todo');
    if (subtask === undefined) return null;
    const epic = task.epicId === null ? null : this.db.getEpic(task.epicId);
    return {
      subtask: { position: subtask.position, title: subtask.title },
      message: launchMessage({
        taskText: task.text,
        actions: settledActions(this.analyses.questions(task.id)),
        requests: this.analyses.plannedRequests(task.id, subtask.id),
        subtask,
        subtaskTotal: subtasks.filter((candidate) => candidate.status !== 'cancelled').length,
        epic: epic === null ? null : { title: epic.title, description: epic.description },
        done: subtasks.filter((candidate) => candidate.status === 'done'),
        copy: this.workspaces.describe(taskId),
        topics: this.options.topics?.launchTopics(taskId).text ?? null,
      }),
    };
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => {});
    return next;
  }

  private pass(tasks: Task[], posted = this.agenda.postedHours()): Pass {
    const ids = tasks.map((task) => task.id);
    const epicMembers = new Set<string>();
    for (const row of this.db.connection.prepare('SELECT data FROM epic_runs').all() as { data: string }[]) {
      const run = JSON.parse(row.data) as EpicRun;
      if (isActiveRun(run)) for (const member of run.members) epicMembers.add(member);
    }
    return {
      projects: new Map(this.db.listProjects().map((project) => [project.id, project])),
      tasks: this.db.listTasks(),
      triage: loadTriageInputs(this.db.connection, ids),
      runs: new Map(this.runs.listOpen().map((run) => [run.taskId, run])),
      epicMembers,
      now: (this.options.now ?? Date.now)(),
      posted,
    };
  }

  /**
   * [SPEC-PL-6] The sub-task of `task` that is ready, or what keeps it back. `validated`, `dependencies` and `project`
   * are the gestures of « Lancer »: they stand for the owner's validation, « Lancer quand même » and a project the
   * owner works in by hand, so the scheduler's own rules about them are left out.
   */
  private examine(
    task: Task,
    pass: Pass,
    skip: { validated?: boolean; dependencies?: boolean; project?: boolean } = {},
  ): { candidate: Candidate } | { reason: string } {
    const project = pass.projects.get(task.projectId);
    if (project === undefined) return { reason: 'Projet introuvable' };
    if (task.status === 'done') return { reason: 'Tâche déjà terminée' };
    if (task.execution.type !== 'llm') return { reason: 'Une commande se lance sans validation' };
    if (task.automation !== 'auto') return { reason: 'La tâche est hors de l’automatisation' };
    if (pass.epicMembers.has(task.id)) return { reason: 'Un epic en cours la traite' };
    const input = pass.triage.get(task.id);
    if (input === undefined) return { reason: 'Tâche pas encore analysée' };
    if (input.analyses.some((analysis) => analysis.status === 'queued' || analysis.status === 'running'))
      return { reason: 'Analyse en cours' };
    const run = pass.runs.get(task.id) ?? null;
    // [SPEC-AG-2] An hour posed in the agenda holds the task until it comes and puts it ahead of the queue (the route
    // that poses it validated the task). A task that already went is not held: the hour only says when it was to begin.
    const posted = pass.posted.get(task.id);
    const postedReached = posted !== undefined && posted <= pass.now;
    const waitsUntil = run === null && posted !== undefined && !postedReached ? posted : null;
    if (run?.status === 'failed') return { reason: 'Une exécution a échoué : relancez-la ou annulez-la' };
    if (run?.status === 'to-validate') return { reason: 'La tâche attend sa validation' };
    if (run?.status === 'launching') return { reason: 'Lancement en cours' };
    // [SPEC-PL-7] Its copy receives the commits of its target first: no candidate, so no place is taken meanwhile.
    if (run !== null && run.copyUpdate !== null && run.copyUpdate.status !== 'interrupted')
      return { reason: run.reason ?? COPY_UPDATING };
    if (run === null && (task.status !== 'todo' || task.sessionId !== null))
      return { reason: 'La tâche est déjà prise en charge' };
    if (run !== null && task.sessionId !== null) return { reason: 'Une sous-tâche est en cours' };
    if (input.subtasks.some((subtask) => subtask.status === 'in_progress'))
      return { reason: 'Une sous-tâche est en cours' };
    if (skip.dependencies !== true && input.openDependencies > 0)
      return { reason: `Attend ${input.openDependencies} tâche(s) dont elle dépend` };
    const remaining = input.subtasks.filter((subtask) => subtask.status !== 'done' && subtask.status !== 'cancelled');
    if (skip.validated !== true && task.validatedAt === null) {
      const threshold = project.automationSettings.threshold;
      const sure = remaining.length > 0 && remaining.every((subtask) => (subtask.confidence ?? -1) >= threshold);
      if (project.automationSettings.launch !== 'auto' || !sure) return { reason: 'Attend ta validation' };
    }
    if (skip.project !== true) {
      if (project.paused) return { reason: 'Projet en pause' };
    }
    const waiting = waitingSubtaskIds(input);
    const ready = input.subtasks.find((subtask) => subtask.status === 'todo' && !waiting.has(subtask.id));
    if (ready === undefined)
      return { reason: remaining.length === 0 ? 'Plus aucune sous-tâche à faire' : 'Aucune sous-tâche prête' };
    const subtasks = this.analyses.subtasks(task.id);
    const subtask = subtasks.find((candidate) => candidate.id === ready.id);
    if (subtask === undefined) return { reason: 'Sous-tâche introuvable' };
    const agent = task.runSettings?.agent ?? project.sessionDefaults.agent;
    return {
      candidate: {
        entry: {
          taskId: task.id,
          subtaskId: subtask.id,
          projectId: project.id,
          continuing: run !== null,
          manualRank: task.queueRank,
          unblocks: this.unblocks(subtask.id, task, input, pass),
          taskCreatedAt: task.createdAt,
          position: subtask.position,
          postedAt: postedReached ? posted : null,
        },
        task,
        project,
        subtask,
        subtasks,
        run,
        agent,
        waitsUntil,
      },
    };
  }

  /** Sub-tasks that wait for `subtaskId` through a chain of prerequisites, and those of the tasks waiting for its task. */
  private unblocks(subtaskId: string, task: Task, input: TriageInput, pass: Pass): number {
    const chain = new Set<string>([subtaskId]);
    for (let grown = true; grown;) {
      grown = false;
      for (const row of input.prerequisites)
        if (row.kind === 'subtask' && chain.has(row.ref) && !chain.has(row.subtaskId)) {
          chain.add(row.subtaskId);
          grown = true;
        }
    }
    const waitingTasks = new Set<string>();
    for (let grown = true, frontier = [task.id]; grown;) {
      grown = false;
      const next: string[] = [];
      for (const other of pass.tasks)
        if (!waitingTasks.has(other.id) && other.dependsOn.some((id) => frontier.includes(id))) {
          waitingTasks.add(other.id);
          next.push(other.id);
          grown = true;
        }
      frontier = next;
    }
    let count = chain.size - 1;
    for (const id of waitingTasks)
      count += pass.triage.get(id)?.subtasks.filter((s) => s.status !== 'done' && s.status !== 'cancelled').length ?? 0;
    return count;
  }

  /**
   * [SPEC-PL-5] [SPEC-PL-6] The queue in order, each sub-task with the reason it waits, and the ones that start now:
   * the caps of the machine and of the project, the quota of the account, the planning window, the suspension.
   */
  async plan(): Promise<QueuePlan> {
    const state = this.settings.read();
    const now = (this.options.now ?? Date.now)();
    const posted = this.agenda.postedHours();
    const tasks = this.db
      .listTasks()
      .filter(
        (task) =>
          task.status !== 'done' &&
          task.execution.type === 'llm' &&
          (task.automation === 'auto' || posted.has(task.id)),
      );
    const pass = this.pass(tasks, posted);
    const candidates: Candidate[] = [];
    const postedHolds = new Map<string, string>();
    for (const task of tasks) {
      const found = this.examine(task, pass);
      if ('candidate' in found) candidates.push(found.candidate);
      else if ((pass.posted.get(task.id) ?? Infinity) <= pass.now) postedHolds.set(task.id, found.reason);
    }
    candidates.sort((a, b) => compareQueueEntries(a.entry, b.entry));

    const sessionsAtWork = this.db.listSessions().filter((session) => isAtWork(session.status)).length;
    const runsOf = new Map<string, number>();
    for (const run of pass.runs.values()) {
      if (run.status !== 'launching' && run.status !== 'active') continue;
      const projectId = pass.tasks.find((task) => task.id === run.taskId)?.projectId;
      if (projectId !== undefined) runsOf.set(projectId, (runsOf.get(projectId) ?? 0) + 1);
    }
    const loads = new Map<string, { account: string | null; load: number }>();
    const items: QueueItem[] = [];
    const startable: Candidate[] = [];
    let atWork = sessionsAtWork;
    for (const candidate of candidates) {
      const { task, project, subtask, entry } = candidate;
      const planning = project.planningSettings;
      const hold = await (async (): Promise<[string, HoldKind] | null> => {
        if (state.settings.suspended)
          return [
            state.error === null ? 'Planificateur suspendu' : 'Planificateur suspendu : scheduler.json illisible',
            'suspended',
          ];
        if (candidate.waitsUntil !== null) return [`Heure posée : ${hourLabel(candidate.waitsUntil)}`, 'hour'];
        if (!inPlanningWindow(planning.window, minutesOf(now)))
          return [`Hors de la fenêtre de planification (${planning.window?.start}–${planning.window?.end})`, 'window'];
        if (!entry.continuing && (runsOf.get(project.id) ?? 0) >= planning.parallel)
          return [`Plafond du projet atteint (${runsOf.get(project.id) ?? 0}/${planning.parallel})`, 'project'];
        if (atWork >= state.settings.maxSessions)
          return [`Plafond de sessions atteint (${atWork}/${state.settings.maxSessions})`, 'machine'];
        const key = `${candidate.agent}\0${task.runSettings?.account === undefined ? '' : String(task.runSettings.account)}`;
        let figure = loads.get(key);
        if (figure === undefined) {
          figure = await (this.options.pickAccount ?? defaultPickAccount)(candidate.agent, task.runSettings?.account);
          loads.set(key, figure);
        }
        if (figure.load >= state.settings.quotaPercent)
          return [`Quota atteint (${Math.round(figure.load)} % sur ${state.settings.quotaPercent} %)`, 'quota'];
        return null;
      })();
      items.push({
        taskId: task.id,
        subtaskId: subtask.id,
        projectId: project.id,
        title: taskExcerpt(task.text),
        subtaskTitle: subtask.title,
        position: subtask.position,
        hold: hold === null ? null : hold[0],
        holdKind: hold === null ? null : hold[1],
      });
      if (hold === null) {
        startable.push(candidate);
        atWork++;
        if (!entry.continuing) runsOf.set(project.id, (runsOf.get(project.id) ?? 0) + 1);
      }
    }
    return { settings: state.settings, settingsError: state.error, sessionsAtWork, items, startable, postedHolds };
  }

  /**
   * Starts the session of a sub-task in the copy of its task, and records the run. On a run already started, the copy
   * first has to hold every commit of its target ([SPEC-PL-7]). `asked`: a launch of the owner, not of the queue.
   */
  private async begin(candidate: Candidate, asked = false): Promise<LaunchResult> {
    const { task, project, subtask, subtasks } = candidate;
    const changed = (): void => this.options.onChange?.(task.id);
    if (candidate.run !== null) {
      const held = await this.execution.prepareCopy(candidate.run, task, asked);
      if (held !== null) return { started: false, reason: held, runId: candidate.run.id, sessionId: null };
    }
    let run: TaskRun;
    try {
      run =
        candidate.run === null
          ? this.runs.start(task.id, task.runSettings?.review === true)
          : this.runs.update(candidate.run.id, { status: 'launching', copyUpdate: null, reason: null });
    } catch (cause) {
      return { started: false, reason: errorMessage(cause), runId: null, sessionId: null };
    }
    changed();
    const fail = (cause: unknown): LaunchResult => {
      // A fault of the code says nothing to the owner by itself (« x is not defined »): name whose it is.
      const internal = cause instanceof ReferenceError || cause instanceof TypeError;
      const reason = `${internal ? 'Erreur interne de Cerebro au lancement : ' : ''}${errorMessage(cause)}`;
      this.runs.update(run.id, { status: 'failed', reason });
      this.db.recordTaskEvent(task.id, 'note', `Lancement impossible : ${reason}`);
      changed();
      return { started: false, reason, runId: run.id, sessionId: null };
    };
    try {
      const picked =
        candidate.agent === 'claude'
          ? await (this.options.pickAccount ?? defaultPickAccount)(candidate.agent, task.runSettings?.account)
          : { account: null, load: 0 };
      const epic = task.epicId === null ? null : this.db.getEpic(task.epicId);
      // [SPEC-TP-5] Read once: the session is subscribed at the versions the message carries, whatever comes after.
      const linked = this.options.topics?.launchTopics(task.id) ?? null;
      const message = launchMessage({
        taskText: task.text,
        actions: settledActions(this.analyses.questions(task.id)),
        requests: this.analyses.plannedRequests(task.id, subtask.id),
        subtask,
        subtaskTotal: subtasks.filter((s) => s.status !== 'cancelled').length,
        epic: epic === null ? null : { title: epic.title, description: epic.description },
        done: subtasks.filter((s) => s.status === 'done'),
        copy: this.workspaces.describe(task.id),
        topics: linked?.text ?? null,
      });
      const settings = task.runSettings;
      const overrides: Partial<SessionDefaults> = {
        prompt: message,
        ...(settings?.agent === undefined ? {} : { agent: settings.agent }),
        ...(settings?.model === undefined ? {} : { model: settings.model }),
        ...(settings?.effort === undefined ? {} : { effort: settings.effort }),
      };
      const options: CreateSessionOptions = {
        rememberDefaults: false,
        title: `${taskExcerpt(task.text)} ·${subtask.position}`,
        subtaskId: subtask.id,
        ...(candidate.agent === 'claude' ? { claudeAccount: picked.account } : {}),
        ...this.workspaces.launchOptions(task.id),
      };
      const session = await retryWhileProjectChanges(
        () => this.options.createSession(project, overrides, options),
        3,
        this.options.retryWaitMs,
      );
      linked?.subscribe(session.id);
      const copy = this.workspaces.describe(task.id);
      this.db.transaction(() => {
        this.runs.setSubtask(subtask.id, { status: 'in_progress', sessionId: session.id });
        this.db.updateTask(task.id, { status: 'started', sessionId: session.id });
        this.runs.update(run.id, { status: 'active', workspacePath: copy?.path ?? null, reason: null });
        this.db.recordTaskEvent(task.id, 'launched', `Sous-tâche ${subtask.position} lancée : ${subtask.title}.`);
      });
      changed();
      return { started: true, reason: null, runId: run.id, sessionId: session.id };
    } catch (cause) {
      return fail(cause);
    }
  }
}

async function defaultPickAccount(
  agent: Agent,
  wanted: string | null | undefined,
): Promise<{ account: string | null; load: number }> {
  if (agent === 'claude') {
    const account = wanted === undefined ? await chooseClaudeAccount() : wanted;
    return { account, load: usageTracker.claudeLoads().find((candidate) => candidate.id === account)?.load ?? 0 };
  }
  const usage = (await usageTracker.get().catch(() => [])).find((entry) => entry.agent === agent);
  return { account: null, load: Math.max(0, ...(usage?.windows.map((window) => window.percent) ?? [])) };
}
