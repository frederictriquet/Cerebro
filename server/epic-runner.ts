import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { CerebroDatabase } from './db.ts';
import type { CommandExecutor } from './commands.ts';
import { ATTACHMENTS_DIR } from './config.ts';
import {
  HEURISTIC_IDLE_REASON,
  UNCONFIRMED_IDLE_REASON as SILENT_STEP_REASON,
  type SessionEvent,
  type SessionManager,
} from './sessions.ts';
import { delay, withNews } from './session-input.ts';
import { workspaceFor } from './provenance.ts';
import { EpicWorkspaceConflict, type EpicWorkspaces } from './epic-workspace.ts';
import { epicReviewInstructions, epicReviewScope } from './epic-review.ts';
import { isReviewTask } from '../shared/epic-review.ts';
import { settledActions, taskExcerpt, waitingSubtaskIds, type TaskSubtask } from '../shared/analysis.ts';
import { launchMessage, topicsBlock } from '../shared/launch-message.ts';
import { NEWS_TYPED_MAX } from '../shared/topic-news.ts';
import { TaskAnalysisStore } from './task-analysis-store.ts';
import { TaskRunStore } from './task-runs.ts';
import { loadTriageInputs } from './task-triage.ts';
import { ExecutionError, settleRequests, stepText } from './task-execution.ts';
import { join, resolve } from 'node:path';
import { git } from './git.ts';
import type { TopicLaunch } from './topic-collector.ts';
import { canonicalWorktreePath } from './worktree-gate.ts';
import { errorMessage } from './util.ts';
import { idleStepReason, stoppedByError } from '../shared/sessions.ts';
import type { Epic, Session, Task } from '../shared/types.ts';
import type { WorkspaceContext } from '../shared/git.ts';
import { isActiveRun, type CommandRun, type EpicRun } from '../shared/backlog.ts';
/** An epic run as stored in `epic_runs`: the shared contract without the fields computed when it is read. */
export type EpicRunRecord = Omit<EpicRun, 'workspaceConflict' | 'workspaceError'>;
/**
 * An epic run as read back: `workspace` and `contextRoot` follow the epic's current working folder, and
 * `workspaceConflict` / `workspaceError` (never stored) explain an epic whose folder cannot be resolved.
 */
export interface EpicRunView extends EpicRunRecord {
  workspace: WorkspaceContext | null;
  workspaceConflict: boolean;
  workspaceError: string | null;
}
const headOf = async (path: string): Promise<string | null> => {
  try {
    return (await git(path, ['rev-parse', '--verify', 'HEAD'], { timeout: 5000 })).trim() || null;
  } catch (error) {
    const detail = errorMessage(error);
    // No repository or no commit yet: no base to record, as expected.
    if (!/not a git repository|Needed a single revision|cannot change to .*No such file or directory/.test(detail))
      console.warn(`[epic-runner] HEAD illisible pour ${path} :`, detail);
    return null;
  }
};
const askedQuestion = (session: { status: string; attentionReason: string | null }): boolean =>
  session.status === 'waiting' && !!session.attentionReason?.startsWith('Question : ');
// A step whose session stopped without reporting an end of turn: an unrecognized dialog of the agent (folder trust,
// login) or an agent that quit. Nothing proves the task was handled, so it is never validated automatically and the
// user is notified, unlike an ordinary step awaiting validation whose session already alerted at the end of its turn.
const EXITED_STEP_REASON = 'Session terminée sans clôturer sa tâche : « Reprendre et recalculer » la relance.';
const UNCONFIRMED_STEP_REASONS = [SILENT_STEP_REASON, EXITED_STEP_REASON];
const version = (t: Task): string =>
  createHash('sha256')
    .update(JSON.stringify([t.text, t.dependsOn.slice().sort(), t.execution, t.epicId]))
    .digest('hex');
/**
 * [SPEC-MCP-1] [SPEC-PL-8] How the session closes the step of an epic, or says why it cannot: the MCP tool, then the
 * commands for a session started without it. On one line and short: it is also typed into a live terminal.
 */
const stepClosing = (id: string): string =>
  `Si elle est terminée, et seulement dans ce cas, appelle l’outil MCP \`cerebro_backlog\` avec \`action: "done"\` et \`id: "${id}"\`. ` +
  'Sinon, appelle-le avec `action: "epic_result"`, le même `id`, la raison dans `message` et `status` : `failed` (échec), ' +
  '`blocked` (blocage) ou `waiting-validation` (validation nécessaire). ' +
  `Sans cet outil : \`cerebro-backlog --done ${id}\`, ou \`--fail\`, \`--block\`, \`--await-validation\` suivi de l’identifiant et de "raison".`;
const ACTIVE_RUN = "json_extract(data,'$.status') IN ('running','waiting-validation','blocked')";
interface ResolvedWorkspace {
  context: WorkspaceContext | null | undefined;
  conflict: boolean;
  error: string | null;
}
const resolveWorkspace = (workspaces: EpicWorkspaces, epicId: string): ResolvedWorkspace => {
  // An unresolvable epic must remain inspectable: its runs carry the cause that start/resume would raise.
  try {
    return { context: workspaces.current(epicId), conflict: false, error: null };
  } catch (cause) {
    return { context: undefined, conflict: cause instanceof EpicWorkspaceConflict, error: errorMessage(cause) };
  }
};
const withWorkspace = (run: EpicRunRecord, { context, conflict, error }: ResolvedWorkspace): EpicRunView => {
  const workspace = context === undefined ? (run.workspace ?? null) : context;
  return {
    ...run,
    workspace,
    contextRoot: workspace?.path ?? run.contextRoot,
    workspaceConflict: conflict,
    workspaceError: error,
  };
};
// The fields of a run that the recovery of its epic's folder reads.
const workspaceTrace = (run: EpicRunRecord): string =>
  JSON.stringify([
    run.workspace ?? null,
    run.contextRoot,
    run.sessionId,
    run.epicSessionId ?? null,
    run.commandRunId,
    Object.keys(run.results).length > 0,
    run.status === 'succeeded',
  ]);
export function taskOrder(tasks: Task[], all: Task[]): Task[] {
  const byId = new Map(all.map((t) => [t.id, t]));
  const ids = new Set(tasks.map((t) => t.id));
  const placed = new Set<string>();
  const result: Task[] = [];
  for (const task of tasks)
    for (const id of task.dependsOn) {
      const dependency = byId.get(id);
      if (!dependency) throw new Error('Dépendance introuvable.');
      if (!ids.has(id) && dependency.status !== 'done') throw new Error('Dépendance hors epic non terminée.');
    }
  while (result.length < tasks.length) {
    const next = tasks.find((t) => !placed.has(t.id) && t.dependsOn.every((id) => !ids.has(id) || placed.has(id)));
    if (!next) throw new Error('Cycle de dépendances.');
    result.push(next);
    placed.add(next.id);
  }
  return result;
}
export class EpicRunner {
  onResult: (run: EpicRunRecord) => void = () => {};
  // A session often waits briefly at launch (accepted startup prompt, false positive of the screen heuristic): only a lasting wait blocks the run.
  waitingGraceMs = 12_000;
  // Delay between typing a follow-up step prompt into a shared session and submitting Enter.
  inputDelayMs = 150;
  // Safety net for history changes that reach the database without an event.
  workspaceTtlMs = 30_000;
  private db: CerebroDatabase;
  private topics: TopicLaunch | undefined;
  private sessions: SessionManager;
  private commands: CommandExecutor;
  private workspaces: EpicWorkspaces;
  private runs: TaskRunStore;
  private analyses: TaskAnalysisStore;
  private broadcast: (event: unknown) => void;
  private busy = new Set<string>();
  private resolvedWorkspaces = new Map<string, ResolvedWorkspace & { at: number }>();
  // Last unresolved-folder cause logged per epic: kept across cache invalidations so each cause is logged once.
  private loggedWorkspaceErrors = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private inFlight = new Set<Promise<void>>();
  // Command runs started and sessions known since the runner exists: their first event is a creation.
  private liveCommands = new Set<string>();
  private knownSessions: Set<string>;
  constructor(
    db: CerebroDatabase,
    sessions: SessionManager,
    commands: CommandExecutor,
    broadcast: (event: unknown) => void,
    workspaces: EpicWorkspaces,
    topics?: TopicLaunch,
  ) {
    this.topics = topics;
    this.db = db;
    this.sessions = sessions;
    this.commands = commands;
    this.workspaces = workspaces;
    this.runs = new TaskRunStore(db);
    this.analyses = new TaskAnalysisStore(db);
    this.broadcast = broadcast;
    this.knownSessions = new Set(db.listSessions().map((session) => session.id));
  }
  initialize(): void {
    this.timer = setInterval(() => {
      try {
        this.poke();
      } catch (cause) {
        console.error('Epic : tour de planification en échec :', cause);
      }
    }, 1000);
    this.timer.unref();
    this.poke();
  }
  close(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
  }
  async shutdown(): Promise<void> {
    this.close();
    await Promise.allSettled([...this.inFlight]);
  }
  list(epicId?: string): EpicRunView[] {
    const rows = this.db.connection
      .prepare(
        epicId
          ? 'SELECT data FROM epic_runs WHERE epic_id=? ORDER BY rowid DESC'
          : 'SELECT data FROM epic_runs ORDER BY rowid DESC',
      )
      .all(...(epicId ? [epicId] : [])) as { data: string }[];
    const resolved = new Map<string, ResolvedWorkspace>();
    return rows.map((row) => {
      const run = JSON.parse(row.data) as EpicRunRecord;
      if (!resolved.has(run.epicId)) resolved.set(run.epicId, resolveWorkspace(this.workspaces, run.epicId));
      return withWorkspace(run, resolved.get(run.epicId)!);
    });
  }
  // Stored runs as saved, without resolving the epic's folder: enough to read a status or a setting.
  private stored(id: string): EpicRunRecord | null {
    const row = this.db.connection.prepare('SELECT data FROM epic_runs WHERE id=?').get(id) as
      { data: string } | undefined;
    return row ? (JSON.parse(row.data) as EpicRunRecord) : null;
  }
  // A single run with its epic's folder, resolved through the polling cache rather than by rescanning every epic.
  private resolved(run: EpicRunRecord): EpicRunView {
    return withWorkspace(run, this.cachedWorkspace(run.epicId));
  }
  reserved(taskId: string): boolean {
    return (
      this.db.connection.prepare(`SELECT data FROM epic_runs WHERE ${ACTIVE_RUN}`).all() as { data: string }[]
    ).some((row) => (JSON.parse(row.data) as EpicRunRecord).order.includes(taskId));
  }
  // Resolving an epic's folder scans its whole history: the polling loop reuses it until a session, command or run changes it.
  invalidateWorkspaces(epicId?: string): void {
    if (epicId) this.resolvedWorkspaces.delete(epicId);
    else this.resolvedWorkspaces.clear();
  }
  // Output arrives chunk by chunk: only a run's creation (its folder) and its end concern the history of its epic.
  commandChanged(run: CommandRun): void {
    const created = !this.liveCommands.has(run.id);
    if (run.finishedAt === null) this.liveCommands.add(run.id);
    else this.liveCommands.delete(run.id);
    if (!created && run.finishedAt === null) return;
    const epicId = this.db.getTask(run.taskId)?.epicId;
    if (epicId) this.invalidateWorkspaces(epicId);
  }
  // Status, attention or title changes elsewhere leave every epic's history intact.
  sessionChanged(event: SessionEvent): void {
    if (event.type === 'session') {
      const created = !this.knownSessions.has(event.session.id);
      this.knownSessions.add(event.session.id);
      // A new copy can be the folder an earlier run or command of any epic recorded.
      if (created) this.invalidateWorkspaces();
      else if (event.session.epic) this.invalidateWorkspaces(event.session.epic.id);
    } else if (event.type === 'session-deleted') {
      this.knownSessions.delete(event.id);
      this.invalidateWorkspaces();
    } else if (event.type === 'projects') this.invalidateWorkspaces();
  }
  private cachedWorkspace(epicId: string): ResolvedWorkspace {
    const cached = this.resolvedWorkspaces.get(epicId);
    if (cached && Date.now() - cached.at < this.workspaceTtlMs) return cached;
    const resolved = { ...resolveWorkspace(this.workspaces, epicId), at: Date.now() };
    this.resolvedWorkspaces.set(epicId, resolved);
    // A running epic keeps its last known folder: record why its history no longer resolves, once per cause.
    if (!resolved.error) this.loggedWorkspaceErrors.delete(epicId);
    else if (!resolved.conflict && this.loggedWorkspaceErrors.get(epicId) !== resolved.error) {
      this.loggedWorkspaceErrors.set(epicId, resolved.error);
      console.error(`Epic ${epicId} : dossier de travail introuvable : ${resolved.error}`);
    }
    return resolved;
  }
  private save(
    run: EpicRunRecord & Partial<Pick<EpicRunView, 'workspaceConflict' | 'workspaceError'>>,
    updateSettings = false,
  ): void {
    const previous = this.stored(run.id);
    // A setting can change while an asynchronous launch holds an older copy of the run.
    if (!updateSettings) {
      run.autoValidate = previous?.autoValidate ?? run.autoValidate ?? false;
      run.singleSession = previous?.singleSession ?? run.singleSession ?? false;
    }
    run.updatedAt = Date.now();
    // Computed when read, never stored.
    const { workspaceConflict, workspaceError, ...record } = run;
    // A deleted epic takes its runs with it: a step finishing afterwards must not resurrect them.
    const saved =
      Number(
        this.db.connection
          .prepare(
            'INSERT INTO epic_runs SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM epics WHERE id=?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
          )
          .run(run.id, run.epicId, JSON.stringify(record), run.epicId).changes,
      ) > 0;
    if (!saved) {
      this.invalidateWorkspaces(run.epicId);
      this.loggedWorkspaceErrors.delete(run.epicId);
      return;
    }
    if (['failed', 'stopped', 'succeeded'].includes(run.status)) this.loggedWorkspaceErrors.delete(run.epicId);
    if (!previous || workspaceTrace(previous) !== workspaceTrace(run)) this.invalidateWorkspaces(run.epicId);
    // Clients follow runs through these events instead of polling; a tick that only refreshes updatedAt is not announced.
    // The workspace is resolved after the write, since the run's own row feeds it; any change it reflects also shows in the run's other fields.
    const workspace = this.cachedWorkspace(run.epicId);
    const current = withWorkspace(run, workspace);
    const content = (r: EpicRunView): string => JSON.stringify({ ...r, updatedAt: 0 });
    if (!previous || content(withWorkspace(previous, workspace)) !== content(current)) {
      this.broadcast({ type: 'epic-run', run: current });
      // [SPEC-PL-12] The Pipeline shows the sub-tasks of an entrusted run and holds the tasks of an active run out of its
      // queue: it reads its view again when a run changes.
      this.broadcast({ type: 'pipeline' });
    }
    const notable =
      ['failed', 'succeeded', 'blocked'].includes(run.status) ||
      (run.status === 'waiting-validation' && UNCONFIRMED_STEP_REASONS.includes(run.error ?? ''));
    if (notable && (previous?.status !== run.status || previous?.error !== run.error)) this.onResult(run);
  }
  // Nobody awaits a tick: a transient SQLite failure is logged and retried on the next poke instead of rejecting.
  private persist(run: EpicRunRecord): boolean {
    try {
      this.save(run);
      return true;
    } catch (cause) {
      console.error(`Epic ${run.epicId} : exécution ${run.id} non enregistrée :`, cause);
      return false;
    }
  }
  private changeTask(id: string, patch: Parameters<CerebroDatabase['updateTask']>[1]): void {
    const task = this.db.updateTask(id, patch);
    if (task) this.broadcast({ type: 'task', task });
  }
  private plan(epicId: string) {
    const epic = this.db.getEpic(epicId);
    if (!epic) throw new Error('Epic introuvable.');
    // [SPEC-DP-2] A prerequisite may belong to another project of the machine: `taskOrder` reads every task.
    const all = this.db.listTasks();
    const members = all.filter((t) => t.epicId === epicId);
    const open = members.filter((t) => t.status !== 'done');
    for (const task of open)
      if (this.commands.active(task.id) || (task.sessionId && this.db.getSession(task.sessionId)?.status !== 'exited'))
        throw new Error('Une tâche est déjà confiée à une exécution active.');
    return { epic, members, order: taskOrder(open, all) };
  }
  /** Throws what `start` would throw about the epic's tasks (none open, cycle, task already busy), changing nothing. */
  assertStartable(epicId: string): void {
    if (this.list(epicId).some(isActiveRun)) throw new Error('Epic déjà en cours : utilisez reprendre ou arrêter.');
    if (!this.plan(epicId).order.length) throw new Error('Aucune tâche ouverte.');
  }
  // Serialized with the epic's other workspace operations: no concurrent start, folder choice or step launch can slip in while HEAD is read.
  start(
    epicId: string,
    options: EpicRun['options'],
    settings: { singleSession?: boolean; entrustedSessionId?: string } = {},
  ): Promise<EpicRunRecord> {
    return this.workspaces.withPreparation(epicId, async () => {
      const runs = this.list(epicId);
      if (runs.some(isActiveRun)) throw new Error('Epic déjà en cours : utilisez reprendre ou arrêter.');
      const { epic, members, order } = this.plan(epicId);
      if (!order.length) throw new Error('Aucune tâche ouverte.');
      const project = this.db.getProject(epic.projectId)!;
      const previous = runs[0];
      const workspace = this.workspaces.current(epicId);
      if (workspace) this.workspaces.assert(workspace);
      const contextRoot = workspace?.path ?? project.path;
      // A later run (for example review fixes) continues the work and keeps its original review base.
      const baseHead =
        (previous?.contextRoot === contextRoot ? previous.baseHead : null) ?? (await headOf(contextRoot));
      // A run resumed while HEAD was read would otherwise run alongside this one.
      if (this.list(epicId).some(isActiveRun)) throw new Error('Epic déjà en cours : utilisez reprendre ou arrêter.');
      const run: EpicRunRecord = {
        id: randomUUID(),
        epicId,
        projectId: epic.projectId,
        status: 'running',
        order: order.map((t) => t.id),
        members: members.map((t) => t.id),
        versions: Object.fromEntries(order.map((t) => [t.id, version(t)])),
        results: {},
        currentTaskId: null,
        sessionId: null,
        // [SPEC-PL-8] An epic entrusted to a session works by sub-task, in that session, which stays its owner's.
        epicSessionId: settings.entrustedSessionId ?? null,
        singleSession: settings.singleSession === true || settings.entrustedSessionId !== undefined,
        ...(settings.entrustedSessionId === undefined
          ? {}
          : { bySubtask: true, imposed: true, currentSubtaskId: null }),
        commandRunId: null,
        stepStartedAt: 0,
        contextRoot,
        workspace,
        baseHead,
        options,
        error: null,
        startedAt: Date.now(),
        updatedAt: Date.now(),
      };
      this.save(run);
      this.poke();
      return run;
    });
  }
  report(
    sessionId: string,
    taskId: string,
    status: 'failed' | 'blocked' | 'waiting-validation',
    message: string,
  ): EpicRunView {
    const run = (
      this.db.connection
        .prepare(
          `SELECT data FROM epic_runs WHERE json_extract(data,'$.currentTaskId')=? AND ${ACTIVE_RUN} ORDER BY rowid DESC`,
        )
        .all(taskId) as { data: string }[]
    )
      .map((row) => JSON.parse(row.data) as EpicRunRecord)
      .find((r) => r.sessionId === sessionId);
    if (!run || this.db.getTask(taskId)?.sessionId !== sessionId)
      throw new Error('Cette étape n’est pas confiée à cette session.');
    run.results[taskId] = status;
    run.status = status;
    run.error = message;
    run.validationReason = status === 'waiting-validation' ? message : null;
    run.blockReason = null;
    this.save(run);
    return this.resolved(run);
  }
  setAutoValidate(id: string, enabled: boolean): EpicRunView {
    const run = this.stored(id);
    if (!run) throw new Error('Exécution introuvable.');
    if (!isActiveRun(run)) throw new Error('Cette exécution n’est plus en cours.');
    run.autoValidate = enabled;
    this.save(run, true);
    this.poke();
    return this.resolved(run);
  }
  setSingleSession(id: string, enabled: boolean): EpicRunView {
    const run = this.stored(id);
    if (!run) throw new Error('Exécution introuvable.');
    if (!isActiveRun(run)) throw new Error('Cette exécution n’est plus en cours.');
    if (run.imposed) throw new Error('La session de cet epic est imposée : arrêtez l’exécution pour en changer.');
    run.singleSession = enabled;
    if (enabled) {
      const currentTask = run.currentTaskId ? this.db.getTask(run.currentTaskId) : null;
      if (!run.epicSessionId && run.sessionId && currentTask && !isReviewTask(currentTask)) {
        const active = this.db.getSession(run.sessionId);
        if (active && active.status !== 'exited') run.epicSessionId = active.id;
      }
    } else {
      if (run.epicSessionId && run.epicSessionId !== run.sessionId) {
        const shared = this.db.getSession(run.epicSessionId);
        if (shared && shared.status !== 'exited') this.sessions.kill(shared.id);
      }
      run.epicSessionId = null;
    }
    this.save(run, true);
    this.poke();
    return this.resolved(run);
  }
  stop(id: string): EpicRunView {
    const run = this.stored(id);
    if (!run) throw new Error('Exécution introuvable.');
    run.status = 'stopped';
    run.error = 'Arrêt demandé par l’utilisateur.';
    this.save(run);
    if (run.commandRunId) this.commands.stop(run.commandRunId);
    this.killStepSessions(run);
    this.releaseSubtask(run);
    return this.resolved(run);
  }
  selectWorkspace(epicId: string, path: string): WorkspaceContext {
    if (!this.db.getEpic(epicId)) throw new Error('Epic introuvable.');
    const runs = this.list(epicId);
    if (
      runs.some(
        (run) =>
          this.busy.has(run.id) ||
          run.status === 'running' ||
          run.status === 'waiting-validation' ||
          (run.status === 'blocked' && run.blockReason === 'session-waiting'),
      )
    )
      throw new Error('Arrêtez l’epic avant de choisir son dossier de travail.');
    const tasks = this.db.listTasks().filter((task) => task.epicId === epicId);
    if (
      tasks.some(
        (task) =>
          this.commands.active(task.id) ||
          (task.status !== 'done' && task.sessionId && this.db.getSession(task.sessionId)?.status !== 'exited'),
      ) ||
      this.db
        .listSessions()
        .some((session) => session.epic?.id === epicId && ['starting', 'running', 'waiting'].includes(session.status))
    )
      throw new Error('Arrêtez les étapes encore actives avant de choisir le dossier de l’epic.');
    const context = this.workspaces.select(epicId, path);
    this.invalidateWorkspaces(epicId);
    for (const run of runs)
      if (run.status === 'blocked' && run.error?.includes('Cet epic a utilisé plusieurs dossiers de travail')) {
        if (run.epicSessionId) {
          const shared = this.db.getSession(run.epicSessionId);
          const sharedWorkspace = shared ? workspaceFor(this.db, shared.id) : null;
          if (sharedWorkspace && canonicalWorktreePath(sharedWorkspace.path) !== canonicalWorktreePath(context.path)) {
            if (shared && shared.status !== 'exited') this.sessions.kill(shared.id);
            run.epicSessionId = null;
          }
        }
        run.workspace = context;
        run.contextRoot = context.path;
        run.workspaceConflict = false;
        run.blockReason = null;
        run.error = 'Dossier choisi. Reprenez l’epic pour poursuivre.';
        this.save(run);
      }
    return context;
  }
  resume(id: string, replan = false): EpicRunView {
    const stored = this.stored(id);
    if (!stored || stored.status === 'succeeded' || stored.status === 'running')
      throw new Error('Exécution non reprenable.');
    if (this.busy.has(id)) throw new Error('Une étape est encore en cours de lancement.');
    if (
      this.db.connection
        .prepare(`SELECT 1 FROM epic_runs WHERE epic_id=? AND id<>? AND ${ACTIVE_RUN}`)
        .get(stored.epicId, id)
    )
      throw new Error('Une autre exécution est active.');
    const workspace = this.workspaces.current(stored.epicId);
    if (workspace) this.workspaces.assert(workspace);
    const run = withWorkspace(stored, { context: workspace, conflict: false, error: null });
    if (run.bySubtask && run.currentSubtaskId) this.releaseSubtaskStep(run);
    else if (run.currentTaskId) this.releaseInterruptedStep(run, run.currentTaskId, workspace);
    if (replan) this.replanOrder(run);
    run.status = 'running';
    run.error = null;
    run.blockReason = null;
    this.save(run);
    this.poke();
    return run;
  }
  // A step whose terminal or command ended without closing it, or that ran in another folder than the epic's, is handed back to the backlog so the run relaunches it.
  private releaseInterruptedStep(run: EpicRunView, taskId: string, workspace: WorkspaceContext | null): void {
    const task = this.db.getTask(taskId);
    const session = run.sessionId ? this.db.getSession(run.sessionId) : null;
    const command = run.commandRunId ? this.commands.getRun(run.commandRunId) : null;
    if (session?.status === 'waiting') throw new Error('Répondez d’abord à la question de la session.');
    const prior = session ? workspaceFor(this.db, session.id) : null;
    const elsewhere =
      workspace &&
      ((prior && canonicalWorktreePath(prior.path) !== canonicalWorktreePath(workspace.path)) ||
        (command &&
          canonicalWorktreePath(command.cwd) !== canonicalWorktreePath(resolve(workspace.path, command.command.cwd))));
    if (elsewhere && ((session && session.status !== 'exited') || command?.status === 'running'))
      throw new Error('Arrêtez l’étape en cours dans l’ancien dossier avant de poursuivre.');
    const interrupted =
      task?.status !== 'done' &&
      (!session || session.status === 'exited') &&
      command?.status !== 'running' &&
      command?.status !== 'succeeded';
    if (!elsewhere && !interrupted) return;
    if (!workspace && session) run.contextRoot = workspaceFor(this.db, session.id)?.path ?? run.contextRoot;
    if (task && task.status !== 'done') this.changeTask(task.id, { status: 'todo', sessionId: null });
    this.clearStep(run);
  }
  // Recomputes the order from the epic's current tasks, keeping the active step if it still belongs to the epic.
  private replanOrder(run: EpicRunView): void {
    if (!this.db.getEpic(run.epicId)) throw new Error('Epic supprimé.');
    const all = this.db.listTasks();
    const members = all.filter((t) => t.epicId === run.epicId);
    if (run.currentTaskId && !members.some((t) => t.id === run.currentTaskId))
      throw new Error('L’étape active a quitté l’epic : arrêtez son exécution avant de recalculer.');
    const order = taskOrder(
      members.filter((t) => t.status !== 'done'),
      all,
    );
    run.order = order.map((t) => t.id);
    run.members = members.map((t) => t.id);
    run.versions = Object.fromEntries(order.map((t) => [t.id, version(t)]));
  }
  private clearStep(run: EpicRunView): void {
    run.currentTaskId = null;
    run.currentSubtaskId = null;
    run.sessionId = null;
    run.commandRunId = null;
    run.waitingSince = null;
    run.validationReason = null;
  }
  poke(): void {
    if (this.closed) return;
    // Finished runs are never scanned again, and only a run about to advance needs its epic's folder.
    for (const row of this.db.connection
      .prepare(`SELECT data FROM epic_runs WHERE ${ACTIVE_RUN} ORDER BY rowid DESC`)
      .all() as { data: string }[]) {
      const stored = JSON.parse(row.data) as EpicRunRecord;
      if (this.busy.has(stored.id)) continue;
      const waitOver =
        stored.status === 'blocked' &&
        ((stored.blockReason === 'session-waiting' && this.waitOver(stored)) ||
          (stored.blockReason === 'question' && this.questionOver(stored)));
      if (!waitOver && !['running', 'waiting-validation'].includes(stored.status)) continue;
      const run = withWorkspace(stored, this.cachedWorkspace(stored.epicId));
      if (waitOver) {
        run.status = 'running';
        run.error = null;
        run.blockReason = null;
        run.waitingSince = null;
        if (!this.persist(run)) continue;
      }
      this.busy.add(run.id);
      const promise = this.tick(run)
        .catch((cause) => {
          const latest = this.stored(run.id);
          if (!latest) {
            this.abandon(run);
            return;
          }
          if (latest.status === 'stopped') return;
          run.status = 'blocked';
          run.error = errorMessage(cause);
          run.blockReason = null;
          this.persist(run);
        })
        .finally(() => {
          this.busy.delete(run.id);
          this.inFlight.delete(promise);
        });
      this.inFlight.add(promise);
    }
  }
  // The step's session no longer holds the run: it stopped waiting, or its task is done and it is not asking an explicit question.
  private waitOver(run: EpicRunRecord): boolean {
    const shared =
      run.singleSession && !run.sessionId && run.epicSessionId ? this.db.getSession(run.epicSessionId) : null;
    if (shared) return shared.status !== 'waiting';
    const session = run.sessionId ? this.db.getSession(run.sessionId) : null;
    if (!session || session.status !== 'waiting') return true;
    if (run.singleSession && session.id === run.epicSessionId) return false;
    return this.db.getTask(run.currentTaskId ?? '')?.status === 'done' && !askedQuestion(session);
  }
  private async tick(run: EpicRunView): Promise<void> {
    const epic = this.db.getEpic(run.epicId);
    if (!epic) {
      this.halt(run, 'blocked', 'Epic supprimé.');
      return;
    }
    this.refreshPlan(run);
    if (run.bySubtask) return this.tickBySubtask(run, epic);
    if (run.currentTaskId && !this.completeStep(run, this.db.getTask(run.currentTaskId)!)) return;
    const next = this.resolveStep(run);
    if (!next) return;
    await this.launchStep(run, epic, next);
    this.abortIfStopped(run);
  }
  // Leaves the run in a state that ends this tick, with its cause.
  private halt(
    run: EpicRunView,
    status: EpicRunRecord['status'],
    error: string,
    blockReason: EpicRunRecord['blockReason'] = null,
  ): void {
    run.status = status;
    run.error = error;
    run.blockReason = blockReason;
    this.save(run);
  }
  // The order was computed from the epic's tasks as they were: a later change to their composition, text, dependencies
  // or executor replans the order from the current tasks. A plan that cannot be computed (cycle, unfinished prerequisite
  // outside the epic, active step moved out of the epic) throws, and the run is blocked with that reason.
  private refreshPlan(run: EpicRunView): void {
    const members = this.db.listTasks().filter((t) => t.epicId === run.epicId);
    const sameMembers =
      members
        .map((t) => t.id)
        .sort()
        .join(',') === run.members.slice().sort().join(',');
    const changed =
      !sameMembers ||
      run.order.some((id) => {
        const task = this.db.getTask(id);
        return !task || version(task) !== run.versions[id];
      });
    if (!changed) return;
    this.replanOrder(run);
    this.save(run);
  }
  // Follows the current step; true once it is closed and the run can move on to the next one.
  private completeStep(run: EpicRunView, task: Task): boolean {
    if (task.dependsOn.some((id) => this.db.getTask(id)?.status !== 'done')) {
      this.halt(run, 'blocked', 'Un prérequis de l’étape courante a été rouvert.');
      return false;
    }
    const closed =
      task.execution.type === 'command'
        ? this.completeCommandStep(run, task, task.execution.completion)
        : this.completeSessionStep(run, task);
    if (!closed) return false;
    this.clearStep(run);
    run.status = 'running';
    run.error = null;
    this.save(run);
    return true;
  }
  private completeCommandStep(run: EpicRunView, task: Task, completion: 'manual' | 'exit-zero'): boolean {
    const command = this.commands
      .listRuns(task.id)
      .find((r) => r.id === run.commandRunId || (!run.commandRunId && r.startedAt >= run.stepStartedAt));
    if (!command) {
      this.halt(run, 'blocked', 'Lancement de commande interrompu : vérifiez puis reprenez explicitement.');
      return false;
    }
    run.commandRunId = command.id;
    if (command.status === 'running') {
      this.save(run);
      return false;
    }
    if (command.status !== 'succeeded') {
      run.results[task.id] = command.status;
      this.halt(run, 'failed', command.error ?? `Échec de commande : ${command.status}, code ${command.exitCode}`);
      return false;
    }
    const autoValidated = task.status !== 'done' && completion !== 'exit-zero' && run.autoValidate;
    if (task.status !== 'done' && (completion === 'exit-zero' || autoValidated))
      this.changeTask(task.id, { status: 'done' });
    else if (task.status !== 'done') {
      run.results[task.id] = 'execution-succeeded';
      this.halt(run, 'waiting-validation', 'Commande réussie ; validation explicite du travail attendue.');
      return false;
    }
    run.results[task.id] =
      completion === 'exit-zero' ? 'criterion-exit-zero' : autoValidated ? 'auto-validated' : 'validated';
    return true;
  }
  private completeSessionStep(run: EpicRunView, task: Task): boolean {
    const marker = `[CEREBRO_EPIC_STEP ${run.id} ${task.id}]`;
    const session = run.sessionId
      ? this.db.getSession(run.sessionId)
      : this.db.listSessions().find((s) => s.prompt.startsWith(marker));
    if (!session) {
      this.halt(run, 'blocked', 'Lancement de session interrompu : vérifiez puis reprenez explicitement.');
      return false;
    }
    run.sessionId = session.id;
    if (task.sessionId !== session.id) this.changeTask(task.id, { sessionId: session.id, status: 'started' });
    if (session.status === 'running' || session.status === 'starting') {
      run.waitingSince = null;
      this.save(run);
      return false;
    }
    // An explicit question (cerebro-notify --ask) blocks at once; any other wait must last beyond the grace delay.
    if (session.status === 'waiting' && !askedQuestion(session)) {
      run.waitingSince ??= session.updatedAt;
      if (Date.now() - run.waitingSince < this.waitingGraceMs) {
        this.save(run);
        return false;
      }
    } else run.waitingSince = null;
    const silent =
      session.status === 'idle' &&
      (session.attentionReason === HEURISTIC_IDLE_REASON || session.attentionReason === SILENT_STEP_REASON);
    // The fallback idle state raises no alert: flag the session so the step shows in « À traiter » and notifies.
    if (silent && session.attentionReason === HEURISTIC_IDLE_REASON)
      this.sessions.setReliableState(session.id, 'idle', SILENT_STEP_REASON);
    // Only an end of turn reported by the agent counts: a quiet screen, an error or an exit proves no work.
    const autoValidated =
      task.status !== 'done' && run.autoValidate && session.status === 'idle' && !silent && !stoppedByError(session);
    if (autoValidated) this.changeTask(task.id, { status: 'done' });
    if (task.status !== 'done' && !autoValidated) {
      if (session.status === 'exited' && session.exitCode !== null && session.exitCode !== 0) {
        run.results[task.id] = 'failed';
        this.halt(run, 'failed', `Session sortie avec code ${session.exitCode}.`);
        return false;
      }
      // Keep the agent's validation requirements instead of replacing them with the generic end-of-turn notice.
      const reason =
        (session.status !== 'waiting' ? run.validationReason : null) ??
        (silent ? SILENT_STEP_REASON : session.status === 'exited' ? EXITED_STEP_REASON : null) ??
        session.attentionReason ??
        'Tour terminé sans clôture explicite de la tâche.';
      if (session.status === 'waiting') {
        run.results[task.id] = 'blocked';
        this.halt(run, 'blocked', reason, 'session-waiting');
      } else {
        run.results[task.id] = 'waiting-validation';
        this.halt(run, 'waiting-validation', reason);
      }
      return false;
    }
    const keepSession = Boolean(run.singleSession && session.id === run.epicSessionId);
    // Once the step is declared done, an explicit question holds it, and a shared epic session must also be free of any open dialog before receiving the next step.
    if (askedQuestion(session) || (keepSession && session.status === 'waiting')) {
      this.halt(
        run,
        'blocked',
        askedQuestion(session)
          ? 'Une question de la session reste en attente.'
          : (session.attentionReason ?? 'La session de l’epic attend une confirmation avant l’étape suivante.'),
        'session-waiting',
      );
      return false;
    }
    run.contextRoot = workspaceFor(this.db, session.id)?.path ?? run.contextRoot;
    run.results[task.id] = autoValidated ? 'auto-validated' : 'declared-done';
    // The step is closed and its turn is over: free the terminal unless singleSession keeps it for the next steps.
    if (!keepSession && session.status !== 'exited') this.sessions.kill(session.id);
    return true;
  }
  // The next task whose prerequisites are done; null when the run succeeded or cannot advance.
  private resolveStep(run: EpicRunView): Task | null {
    const pending = run.order.map((id) => this.db.getTask(id)!).filter((t) => t.status !== 'done');
    if (!pending.length) {
      if (run.epicSessionId) {
        const shared = this.db.getSession(run.epicSessionId);
        const epic = this.db.getEpic(run.epicId);
        if (shared) {
          if (epic) this.sessions.rename?.(shared.id, `Epic « ${epic.title} » · session commune`.slice(0, 120));
          if (shared.status !== 'exited') this.sessions.kill(shared.id);
        }
      }
      run.status = 'succeeded';
      run.error = null;
      this.save(run);
      return null;
    }
    const next = pending.find((t) => t.dependsOn.every((id) => this.db.getTask(id)?.status === 'done'));
    if (!next) {
      this.halt(run, 'blocked', 'Aucune tâche éligible : dépendance non satisfaite.');
      return null;
    }
    const busyElsewhere =
      this.commands.active(next.id) ||
      (next.sessionId &&
        !(run.singleSession && next.sessionId === run.epicSessionId) &&
        this.db.getSession(next.sessionId)?.status !== 'exited');
    if (busyElsewhere) {
      this.halt(run, 'blocked', 'La tâche suivante possède déjà une exécution active.');
      return null;
    }
    if (run.singleSession && !isReviewTask(next) && next.execution.type !== 'command' && run.epicSessionId) {
      const shared = this.db.getSession(run.epicSessionId);
      if (shared && shared.status !== 'exited') {
        if (shared.status === 'running' || shared.status === 'starting') {
          this.save(run);
          return null;
        }
        if (shared.status === 'waiting') {
          this.halt(
            run,
            'blocked',
            shared.attentionReason ?? 'La session de l’epic attend une réponse avant l’étape suivante.',
            'session-waiting',
          );
          return null;
        }
      }
    }
    return next;
  }
  private async launchStep(run: EpicRunView, epic: Epic, next: Task): Promise<void> {
    run.currentTaskId = next.id;
    run.stepStartedAt = Date.now();
    this.save(run);
    if (next.execution.type === 'command') await this.launchCommand(run, next);
    else await this.launchSession(run, epic, next);
  }
  private async launchCommand(run: EpicRunView, next: Task): Promise<void> {
    const operation = await this.workspaces.withPreparation(run.epicId, async () => {
      const workspace = this.workspaces.current(run.epicId) ?? { path: run.contextRoot, mode: 'shared' as const };
      this.workspaces.assert(workspace);
      const operation = await this.commands.start(next.id, workspace.path);
      // Known before the folder is recorded, so a deletion of the epic in between can still stop it.
      run.commandRunId = operation.id;
      run.workspace = this.workspaces.remember(run.epicId, workspace);
      run.contextRoot = workspace.path;
      return operation;
    });
    run.commandRunId = operation.id;
  }
  private async launchSession(run: EpicRunView, epic: Epic, next: Task): Promise<void> {
    const project = this.db.getProject(run.projectId)!;
    const stepNumber = run.order.indexOf(next.id) + 1;
    const title =
      `Epic « ${epic.title} » · étape ${stepNumber}/${run.order.length} : ${next.text.split('\n')[0]}`.slice(0, 120);
    const isReview = isReviewTask(next);
    const shared = run.singleSession && !isReview && run.epicSessionId ? this.db.getSession(run.epicSessionId) : null;
    if (shared && shared.status !== 'exited') {
      await this.reuseEpicSession(run, epic, next, shared, title, stepNumber);
      return;
    }
    // The review step is told what the previous steps changed; a scope that cannot be prepared leaves the agent to find it.
    const review = isReview
      ? `\n\n${epicReviewInstructions(epic.title, await epicReviewScope(this.db, run).catch(() => null))}`
      : '';
    // [SPEC-TP-5] The topics the task is linked to, read once: their synthesis is in the prompt, and the session follows
    // them once it exists.
    const linked = this.topics?.launchTopics(next.id) ?? null;
    const topics = linked?.text == null ? '' : `${topicsBlock(linked.text)}\n\n`;
    const prompt =
      run.singleSession && !isReview
        ? this.initialSingleSessionPrompt(run, epic, next, topics)
        : `[CEREBRO_EPIC_STEP ${run.id} ${next.id}]\nTraite uniquement cette étape de l’epic « ${epic.title} ».\n${epic.description}\n\n${next.text}${review}\n\n${topics}Identifiant : ${next.id}\nRéalise et vérifie cette tâche. ${stepClosing(next.id)} Explique le résultat et termine ton tour. Le serveur pilote l’enchaînement : ne traite aucune autre tâche.\n\nInstructions supplémentaires : ${run.options.prompt}`;
    this.changeTask(next.id, { status: 'started', sessionId: null });
    const { extensionIds, claudeOptions, claudeAccount, ...launchDefaults } = run.options;
    const session = await this.sessions.create(
      project,
      { ...launchDefaults, prompt },
      {
        validate: async () => {
          const latest = this.stored(run.id);
          if (this.closed || !latest || latest.status === 'stopped')
            throw new Error('Epic arrêté avant le lancement du terminal.');
          const pending = this.db.listSessions().find((s) => s.prompt === prompt);
          if (pending) {
            run.sessionId = pending.id;
            if (!isReview && (latest.singleSession ?? run.singleSession)) run.epicSessionId = pending.id;
            this.changeTask(next.id, { sessionId: pending.id });
            const workspace = workspaceFor(this.db, pending.id);
            if (workspace) {
              run.workspace = this.workspaces.remember(run.epicId, {
                path: workspace.path,
                mode: workspace.mode,
              });
              run.contextRoot = workspace.path;
            }
            this.save(run);
          }
        },
        contextPath: run.contextRoot,
        title,
        rememberDefaults: false,
        epicId: epic.id,
        extensionIds,
        claudeOptions,
        // [SPEC Comptes Claude › Session] Absent: each step picks the least loaded account.
        ...(claudeAccount === undefined ? {} : { claudeAccount }),
      },
    );
    linked?.subscribe(session.id);
    run.sessionId = session.id;
    if (!isReview && (this.stored(run.id)?.singleSession ?? run.singleSession)) run.epicSessionId = session.id;
    this.changeTask(next.id, { sessionId: session.id });
  }
  private initialSingleSessionPrompt(run: EpicRunView, epic: Epic, next: Task, topics: string): string {
    const overview = run.order
      .map((id, index) => {
        const item = this.db.getTask(id);
        const firstLine =
          item?.text
            .split('\n')
            .find((line) => line.trim() !== '')
            ?.trim() ?? id;
        const tag = id === next.id ? 'étape courante' : item?.status === 'done' ? 'terminée' : 'à venir';
        return `${index + 1}. [${tag}] ${firstLine.slice(0, 120)}`;
      })
      .join('\n');
    return (
      `[CEREBRO_EPIC_STEP ${run.id} ${next.id}]\n` +
      `Cette session traite les étapes LLM de l’epic « ${epic.title} » l’une après l’autre.\n` +
      `${epic.description}\n\n` +
      `Vue d’ensemble des étapes de l’epic :\n${overview}\n\n` +
      `Pour ce tour, traite uniquement l’étape courante ci-dessous ; le serveur t’enverra la suivante dans cette même conversation dès que celle-ci sera clôturée.\n\n` +
      `${next.text}\n\n` +
      topics +
      `Identifiant : ${next.id}\n` +
      `Réalise et vérifie cette tâche. ${stepClosing(next.id)} ` +
      `Explique le résultat et termine ton tour. Le serveur pilote l’enchaînement : ne traite aucune autre tâche avant qu’elle ne te soit envoyée.\n\n` +
      `Instructions supplémentaires : ${run.options.prompt}`
    );
  }
  private async reuseEpicSession(
    run: EpicRunView,
    epic: Epic,
    next: Task,
    shared: Session,
    title: string,
    stepNumber: number,
  ): Promise<void> {
    await this.workspaces.withPreparation(run.epicId, async () => {
      const workspace = this.workspaces.current(run.epicId) ?? workspaceFor(this.db, shared.id);
      if (workspace) {
        this.workspaces.assert({ path: workspace.path, mode: workspace.mode });
        run.workspace = this.workspaces.remember(run.epicId, { path: workspace.path, mode: workspace.mode });
        run.contextRoot = workspace.path;
      }
      const latest = this.stored(run.id);
      if (this.closed || !latest || latest.status === 'stopped')
        throw new Error('Epic arrêté avant l’envoi de l’étape suivante.');
      if (!run.imposed) this.sessions.rename?.(shared.id, title);
      this.changeTask(next.id, { status: 'started', sessionId: shared.id });
      // [SPEC-TP-5] The topics of the task the session does not follow yet: their synthesis goes in the message, and the
      // session follows them once it is sent. The ones it follows reach it by its hook, or in front of the message.
      const linked = this.topics?.launchTopics(next.id, shared.id) ?? null;
      const message = this.followUpStepPrompt(run, epic, next, stepNumber, linked?.text ?? null);
      const sent = await this.sendStepPrompt(shared.id, message, run.id);
      if (!sent) {
        this.changeTask(next.id, { status: 'todo', sessionId: null });
        this.clearStep(run);
        const after = this.stored(run.id);
        if (this.closed || !after || after.status === 'stopped') return;
        throw new Error('Impossible d’envoyer l’étape suivante à la session de l’epic.');
      }
      linked?.subscribe(shared.id);
      this.sessions.setRunning?.(shared.id);
      run.sessionId = shared.id;
    });
  }
  // Typed into a live PTY: must stay on a single line and well under OS PTY input buffer limits.
  private followUpStepPrompt(
    run: EpicRunView,
    epic: Epic,
    next: Task,
    stepNumber: number,
    topics: string | null,
  ): string {
    const closing =
      `Identifiant : ${next.id}. Réalise et vérifie uniquement cette étape. ${stepClosing(next.id)} ` +
      'Explique le résultat et termine ton tour.';
    const inline = next.text.trim().replace(/\s*\n+\s*/g, ' · ');
    const linked = topics === null ? '' : topicsBlock(topics);
    const direct =
      `[CEREBRO_EPIC_STEP ${run.id} ${next.id}] Étape suivante (${stepNumber}/${run.order.length}) de l’epic « ${epic.title} » : ` +
      `« ${inline} ». ${linked === '' ? '' : `${linked.replace(/\s*\n+\s*/g, ' · ')} · `}${closing}`;
    if (Buffer.byteLength(direct, 'utf8') <= 1800) return direct;
    const dir = join(ATTACHMENTS_DIR, `project-${run.projectId}`, `epic-run-${run.id}`);
    const file = join(dir, `step-${stepNumber}-${next.id}.md`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      file,
      `# Epic « ${epic.title} » — Étape ${stepNumber}/${run.order.length}\n\nIdentifiant : ${next.id}\n\n${next.text}\n${linked === '' ? '' : `\n${linked}\n`}`,
      { mode: 0o600 },
    );
    return (
      `[CEREBRO_EPIC_STEP ${run.id} ${next.id}] Étape suivante (${stepNumber}/${run.order.length}) de l’epic « ${epic.title} » ` +
      `(consigne complète enregistrée dans ${file} : lis d’abord ce fichier intégralement). ${closing}`
    );
  }
  // The step's sessions end with it, except the one an owner imposed: it stays theirs.
  private killStepSessions(run: EpicRunRecord): void {
    if (run.imposed) return;
    if (run.sessionId) this.sessions.kill(run.sessionId);
    if (run.epicSessionId && run.epicSessionId !== run.sessionId) this.sessions.kill(run.epicSessionId);
  }
  // A run that ends or is left while a sub-task is under way hands that sub-task back to be started again.
  private releaseSubtask(run: EpicRunRecord): void {
    if (!run.bySubtask || !run.currentSubtaskId) return;
    const subtask = this.runs.subtask(run.currentSubtaskId);
    if (subtask?.status === 'in_progress') this.runs.setSubtask(run.currentSubtaskId, { status: 'todo' });
  }
  // [SPEC-PL-8] Resuming a run whose sub-task was not closed: a session still at work keeps it, one that is idle, gone
  // or exited gets it again.
  private releaseSubtaskStep(run: EpicRunView): void {
    const session = run.epicSessionId ? this.db.getSession(run.epicSessionId) : null;
    if (session?.status === 'waiting') throw new Error('Répondez d’abord à la question de la session.');
    const subtask = run.currentSubtaskId ? this.runs.subtask(run.currentSubtaskId) : null;
    if (subtask === null) return this.clearStep(run);
    if (
      subtask.status === 'in_progress' &&
      (session === null || session.status === 'idle' || session.status === 'exited')
    ) {
      this.runs.setSubtask(run.currentSubtaskId!, { status: 'todo' });
      this.clearStep(run);
    }
  }
  // The task is the one `resolveStep` would pick: the first of the order whose prerequisites are done.
  private nextTask(run: EpicRunRecord): Task | undefined {
    return run.order
      .map((id) => this.db.getTask(id))
      .find(
        (task): task is Task =>
          task !== null &&
          task.status !== 'done' &&
          task.dependsOn.every((id) => this.db.getTask(id)?.status === 'done'),
      );
  }
  // What the next sub-task of a task is: ready, held back by an open question, all done, or none (never analyzed).
  private nextSubtask(
    task: Task,
  ): { kind: 'none' | 'finished' } | { kind: 'ready'; subtask: TaskSubtask } | { kind: 'blocked'; reason: string } {
    const all = this.analyses.subtasks(task.id).filter((subtask) => subtask.status !== 'cancelled');
    if (all.length === 0) return { kind: 'none' };
    const left = all.filter((subtask) => subtask.status !== 'done');
    if (left.length === 0) return { kind: 'finished' };
    const input = loadTriageInputs(this.db.connection, [task.id]).get(task.id);
    const waiting = input === undefined ? new Set<string>() : waitingSubtaskIds(input);
    const ready = left.find(
      (subtask) => (subtask.status === 'todo' || subtask.status === 'in_progress') && !waiting.has(subtask.id),
    );
    if (ready !== undefined) return { kind: 'ready', subtask: ready };
    const open = this.analyses.questions(task.id).find((question) => question.status === 'open');
    return {
      kind: 'blocked',
      reason:
        open === undefined
          ? 'Aucune sous-tâche prête : chacune attend une autre sous-tâche.'
          : `Attend ta réponse : « ${taskExcerpt(open.text)} »`,
    };
  }
  // A run held back by a question starts again once its answer is given.
  private questionOver(run: EpicRunRecord): boolean {
    const next = this.nextTask(run);
    return next === undefined || this.nextSubtask(next).kind !== 'blocked';
  }
  private async tickBySubtask(run: EpicRunView, epic: Epic): Promise<void> {
    const current = run.currentTaskId ? this.db.getTask(run.currentTaskId) : null;
    if (run.currentTaskId && current === null) {
      this.halt(run, 'blocked', 'La tâche de l’étape courante a disparu.');
      return;
    }
    if (current !== null) {
      const closed = run.currentSubtaskId ? this.completeSubtaskStep(run, current) : this.completeStep(run, current);
      if (!closed) return;
    }
    const step = this.resolveSubtaskStep(run);
    if (step === null) return;
    if (step.subtask === null) await this.launchStep(run, epic, step.task);
    else await this.launchSubtaskStep(run, epic, step.task, step.subtask);
    this.abortIfStopped(run);
  }
  // The task is done when its last sub-task is: nothing to commit or merge, the work is in the epic's folder.
  private finishEntrustedTask(run: EpicRunView, task: Task): void {
    this.changeTask(task.id, { status: 'done' });
    this.db.recordTaskEvent(task.id, 'note', 'Tâche terminée dans la session confiée à l’epic.');
    run.results[task.id] = 'declared-done';
  }
  // The session the steps go to must be free of work and of any dialog before it is sent the next one.
  private sharedSessionFree(run: EpicRunView): boolean {
    const shared = run.epicSessionId ? this.db.getSession(run.epicSessionId) : null;
    if (shared === null || shared.status === 'exited') {
      this.halt(
        run,
        'blocked',
        'La session confiée est terminée ou supprimée : arrêtez l’exécution et confiez l’epic à une autre session.',
      );
      return false;
    }
    if (shared.status === 'running' || shared.status === 'starting') {
      this.save(run);
      return false;
    }
    if (shared.status === 'waiting') {
      this.halt(
        run,
        'blocked',
        shared.attentionReason ?? 'La session de l’epic attend une réponse avant l’étape suivante.',
        'session-waiting',
      );
      return false;
    }
    return true;
  }
  private resolveSubtaskStep(run: EpicRunView): { task: Task; subtask: TaskSubtask | null } | null {
    for (;;) {
      const pending = run.order.map((id) => this.db.getTask(id)!).filter((task) => task.status !== 'done');
      if (!pending.length) {
        run.status = 'succeeded';
        run.error = null;
        this.save(run);
        return null;
      }
      const next = this.nextTask(run);
      if (next === undefined) {
        this.halt(run, 'blocked', 'Aucune tâche éligible : dépendance non satisfaite.');
        return null;
      }
      const busyElsewhere =
        this.commands.active(next.id) ||
        (next.sessionId &&
          next.sessionId !== run.epicSessionId &&
          this.db.getSession(next.sessionId)?.status !== 'exited');
      if (busyElsewhere) {
        this.halt(run, 'blocked', 'La tâche suivante possède déjà une exécution active.');
        return null;
      }
      const found = next.execution.type === 'command' ? ({ kind: 'none' } as const) : this.nextSubtask(next);
      if (found.kind === 'finished') {
        this.finishEntrustedTask(run, next);
        continue;
      }
      if (found.kind === 'blocked') {
        this.halt(run, 'blocked', found.reason, 'question');
        return null;
      }
      if (next.execution.type !== 'command' && !isReviewTask(next) && !this.sharedSessionFree(run)) return null;
      return { task: next, subtask: found.kind === 'ready' ? found.subtask : null };
    }
  }
  // Follows the sub-task being worked on; true once it is closed and the run can move on.
  private completeSubtaskStep(run: EpicRunView, task: Task): boolean {
    const subtask = run.currentSubtaskId ? this.runs.subtask(run.currentSubtaskId) : null;
    if (subtask === null) {
      this.halt(run, 'blocked', 'Sous-tâche introuvable : reprenez l’exécution.');
      return false;
    }
    const session = run.epicSessionId ? this.db.getSession(run.epicSessionId) : null;
    const move = (): true => {
      this.clearStep(run);
      run.status = 'running';
      run.error = null;
      this.save(run);
      return true;
    };
    if (subtask.status === 'cancelled') return move();
    if (subtask.status === 'done') {
      // Closed: an explicit question or an open dialog still holds the session before the next one is sent.
      if (session !== null && session.status === 'waiting') {
        this.halt(
          run,
          'blocked',
          askedQuestion(session)
            ? 'Une question de la session reste en attente.'
            : (session.attentionReason ?? 'La session de l’epic attend une confirmation avant l’étape suivante.'),
          'session-waiting',
        );
        return false;
      }
      return move();
    }
    if (session === null || session.status === 'exited') {
      const code = session?.exitCode ?? null;
      run.results[task.id] = 'failed';
      this.halt(
        run,
        'failed',
        session === null
          ? `Sous-tâche ${subtask.position} : la session confiée a disparu avant --step-done.`
          : code !== null && code !== 0
            ? `Sous-tâche ${subtask.position} : session sortie avec le code ${code}.`
            : `Sous-tâche ${subtask.position} : session terminée sans --step-done.`,
      );
      return false;
    }
    if (session.status === 'running' || session.status === 'starting') {
      run.waitingSince = null;
      this.save(run);
      return false;
    }
    if (session.status === 'waiting') {
      if (!askedQuestion(session)) {
        run.waitingSince ??= session.updatedAt;
        if (Date.now() - run.waitingSince < this.waitingGraceMs) {
          this.save(run);
          return false;
        }
      }
      run.results[task.id] = 'blocked';
      this.halt(run, 'blocked', session.attentionReason ?? 'La session attend une réponse.', 'session-waiting');
      return false;
    }
    // Turn over without `--step-done`: nothing proves the sub-task is done.
    run.results[task.id] = 'waiting-validation';
    this.halt(run, 'waiting-validation', idleStepReason(session));
    return false;
  }
  // [SPEC-PL-8] The sub-task goes to the session as the message of [SPEC-PL-7], closed by `--step-done`.
  private async launchSubtaskStep(run: EpicRunView, epic: Epic, task: Task, subtask: TaskSubtask): Promise<void> {
    run.currentTaskId = task.id;
    run.currentSubtaskId = subtask.id;
    run.stepStartedAt = Date.now();
    this.save(run);
    await this.workspaces.withPreparation(run.epicId, async () => {
      const shared = run.epicSessionId ? this.db.getSession(run.epicSessionId) : null;
      if (shared === null || shared.status === 'exited')
        throw new Error('La session confiée est terminée ou supprimée.');
      const workspace = this.workspaces.current(run.epicId) ?? workspaceFor(this.db, shared.id);
      if (workspace) {
        this.workspaces.assert({ path: workspace.path, mode: workspace.mode });
        run.workspace = this.workspaces.remember(run.epicId, { path: workspace.path, mode: workspace.mode });
        run.contextRoot = workspace.path;
      }
      const latest = this.stored(run.id);
      if (this.closed || !latest || latest.status === 'stopped')
        throw new Error('Epic arrêté avant l’envoi de la sous-tâche.');
      this.runs.setSubtask(subtask.id, { status: 'in_progress' });
      this.changeTask(task.id, { status: 'started', sessionId: shared.id });
      this.db.recordTaskEvent(
        task.id,
        'launched',
        `Sous-tâche ${subtask.position} envoyée à la session confiée : ${subtask.title}.`,
      );
      // [SPEC-TP-5] The topics of the task the session does not follow yet: their synthesis goes in the message, and the
      // session follows them once it is sent. The ones it follows reach it by its hook.
      const linked = this.topics?.launchTopics(task.id, shared.id) ?? null;
      const sent = await this.sendStepPrompt(
        shared.id,
        this.subtaskStepPrompt(run, epic, task, subtask, linked?.text ?? null),
        run.id,
      );
      if (!sent) {
        this.runs.setSubtask(subtask.id, { status: 'todo' });
        this.clearStep(run);
        const after = this.stored(run.id);
        if (this.closed || !after || after.status === 'stopped') return;
        throw new Error('Impossible d’envoyer la sous-tâche à la session de l’epic.');
      }
      linked?.subscribe(shared.id);
      this.sessions.setRunning?.(shared.id);
      run.sessionId = shared.id;
    });
  }
  private subtaskStepPrompt(
    run: EpicRunView,
    epic: Epic,
    task: Task,
    subtask: TaskSubtask,
    topics: string | null,
  ): string {
    const all = this.analyses.subtasks(task.id).filter((entry) => entry.status !== 'cancelled');
    const body = launchMessage({
      taskText: task.text,
      actions: settledActions(this.analyses.questions(task.id)),
      requests: this.analyses.plannedRequests(task.id, subtask.id),
      subtask,
      subtaskTotal: all.length,
      epic: { title: epic.title, description: epic.description },
      done: all.filter((entry) => entry.status === 'done'),
      copy: { path: run.contextRoot, branch: null },
      topics,
      workspace: 'epic-folder',
    });
    const taskNumber = run.order.indexOf(task.id) + 1;
    const header =
      `[CEREBRO_EPIC_STEP ${run.id} ${task.id}] Sous-tâche ${subtask.position}/${all.length} de la tâche ` +
      `${taskNumber}/${run.order.length} de l’epic « ${epic.title} ».`;
    const inline = `${header} ${body.trim().replace(/\s*\n+\s*/g, ' · ')}`;
    if (Buffer.byteLength(inline, 'utf8') <= 1800) return inline;
    const dir = join(ATTACHMENTS_DIR, `project-${run.projectId}`, `epic-run-${run.id}`);
    const file = join(dir, `step-${task.id}-${subtask.position}.md`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, `${body}\n`, { mode: 0o600 });
    // Short on purpose: the file ends with the rules of the sub-task, the commands for a session without the MCP tools included.
    return (
      `${header} Consigne complète enregistrée dans ${file} : lis d’abord ce fichier intégralement, traite uniquement ` +
      'cette sous-tâche, puis appelle `cerebro_backlog` avec `action: "step_done"`, ' +
      'explique le résultat et termine ton tour.'
    );
  }
  // The run whose current sub-task `sessionId` works on, when that session is the one an epic was entrusted to.
  private entrustedRun(sessionId: string): EpicRunRecord | null {
    for (const row of this.db.connection.prepare(`SELECT data FROM epic_runs WHERE ${ACTIVE_RUN}`).all() as {
      data: string;
    }[]) {
      const run = JSON.parse(row.data) as EpicRunRecord;
      if (run.bySubtask && run.epicSessionId === sessionId && run.currentSubtaskId) return run;
    }
    return null;
  }
  /** `cerebro-backlog --step-done` from the session of an epic entrusted to it; null when it is not that. */
  stepDone(sessionId: string, summary: unknown, requests?: unknown): { remaining: number } | null {
    const run = this.entrustedRun(sessionId);
    if (run === null) return null;
    const text = stepText(summary, 'Le résumé');
    const subtask = this.runs.subtask(run.currentSubtaskId!);
    if (subtask === null || subtask.status !== 'in_progress')
      throw new ExecutionError(409, 'Cette sous-tâche n’est plus en cours : rien à clore.');
    const settle = settleRequests(this.db, this.analyses, run.currentSubtaskId!, subtask, requests);
    this.db.transaction(() => {
      settle();
      this.runs.setSubtask(run.currentSubtaskId!, { status: 'done', summary: text });
      this.db.recordTaskEvent(subtask.taskId, 'note', `Sous-tâche ${subtask.position} terminée : ${taskExcerpt(text)}`);
    });
    const task = this.db.getTask(subtask.taskId);
    if (task) this.broadcast({ type: 'task', task });
    this.poke();
    return {
      remaining: this.analyses.subtasks(subtask.taskId).filter((s) => s.status !== 'done' && s.status !== 'cancelled')
        .length,
    };
  }
  /** `cerebro-backlog --step-fail`: the run fails with the reason and waits for its owner. */
  stepFail(sessionId: string, reason: unknown): boolean {
    const run = this.entrustedRun(sessionId);
    if (run === null) return false;
    const text = stepText(reason, 'La raison');
    const subtask = this.runs.subtask(run.currentSubtaskId!);
    if (subtask === null || subtask.status !== 'in_progress')
      throw new ExecutionError(409, 'Cette sous-tâche n’est plus en cours : rien à clore.');
    run.results[subtask.taskId] = 'failed';
    this.halt(this.resolved(run), 'failed', `Sous-tâche ${subtask.position} : ${text}`);
    return true;
  }
  /** « Marquer terminée » on the sub-task of an entrusted run that ended its turn without closing it. */
  markSubtaskDone(subtaskId: string): boolean {
    for (const row of this.db.connection.prepare(`SELECT data FROM epic_runs WHERE ${ACTIVE_RUN}`).all() as {
      data: string;
    }[]) {
      const run = JSON.parse(row.data) as EpicRunRecord;
      if (!run.bySubtask || run.currentSubtaskId !== subtaskId) continue;
      const subtask = this.runs.subtask(subtaskId);
      if (subtask === null || subtask.status !== 'in_progress') return false;
      this.db.transaction(() => {
        this.runs.setSubtask(subtaskId, { status: 'done' });
        this.db.recordTaskEvent(subtask.taskId, 'note', `Sous-tâche ${subtask.position} marquée terminée.`);
      });
      if (run.status === 'waiting-validation') {
        run.status = 'running';
        run.error = null;
        this.save(run);
      }
      this.poke();
      return true;
    }
    return false;
  }
  private async sendStepPrompt(sessionId: string, text: string, runId: string): Promise<boolean> {
    // [SPEC-TP-5] The news of the topics the session follows go in front, on one line, for the agents whose hook cannot add
    // them. A step is at most 1 800 bytes: what is left of NEWS_TYPED_MAX (1 199 characters at least) is the room of the
    // news, so that the line stays as long as what Cerebro types elsewhere. The session is moved on once the text is written.
    const { typed, commit } = withNews(
      this.sessions,
      sessionId,
      text,
      NEWS_TYPED_MAX - Buffer.byteLength(text, 'utf8') - 1,
    );
    if (!this.sessions.writeInput(sessionId, typed)) return false;
    commit();
    if (this.inputDelayMs > 0) await delay(this.inputDelayMs);
    const latest = this.stored(runId);
    if (this.closed || !latest || latest.status === 'stopped') return false;
    return this.sessions.writeInput(sessionId, '\r');
  }
  // A stop can arrive while the holder is starting. Preserve it and stop the new operation too.
  private abortIfStopped(run: EpicRunView): void {
    const latest = this.stored(run.id);
    if (!latest) {
      this.abandon(run);
      return;
    }
    if (this.closed || latest?.status === 'stopped') {
      if (run.commandRunId) this.commands.stop(run.commandRunId);
      this.killStepSessions(run);
      this.releaseSubtask(run);
      run.status = 'stopped';
    }
    this.save(run);
  }
  // The epic was deleted during the step's launch, taking its run with it: nothing would follow this step any more, so it is undone and its task handed back to the backlog.
  private abandon(run: EpicRunView): void {
    if (run.commandRunId) this.commands.stop(run.commandRunId);
    this.killStepSessions(run);
    this.releaseSubtask(run);
    const task = run.currentTaskId ? this.db.getTask(run.currentTaskId) : null;
    if (task && task.status !== 'done') this.changeTask(task.id, { status: 'todo', sessionId: null });
  }
}
