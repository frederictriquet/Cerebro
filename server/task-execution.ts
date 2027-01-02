import { taskExcerpt, type TaskQuestion, type TaskSubtask } from '../shared/analysis.ts';
import { requestName } from '../shared/launch-message.ts';
import type { TaskRun } from '../shared/scheduler.ts';
import {
  INTEGRATION_CONFLICTS,
  type ConflictLaunch,
  type CopyRunWork,
  type CopyUpdateHold,
} from '../shared/worktrees.ts';
import { HEURISTIC_IDLE_REASON, UNCONFIRMED_IDLE_REASON } from '../shared/sessions.ts';
import type { Session, Task } from '../shared/types.ts';
import { ConflictSessionError } from './conflict-sessions.ts';
import { COPY_UPDATING } from './copy-update.ts';
import { SessionProtectionError, type CerebroDatabase } from './db.ts';
import type { TaskAnalysisStore } from './task-analysis-store.ts';
import type { TaskRunStore } from './task-runs.ts';
import type { CopyUpdate, CopyUpdateReading, TaskWorkspaces } from './task-workspaces.ts';
import { errorMessage } from './util.ts';

/** A step the state of the run does not allow: `status` is the HTTP code the route answers with. */
export class ExecutionError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** `commands`: how the caller names what ends a sub-task (options of the CLI, actions of an MCP tool). */
export const noSubtaskMessage = (commands: string): string =>
  `Cette session ne traite aucune sous-tâche : ${commands} ne servent que dans une session lancée par la file des tâches.`;

/** A step closed or failed from a session that works on no sub-task. */
export class NoSubtaskError extends ExecutionError {
  constructor() {
    super(409, noSubtaskMessage('--step-done et --step-fail'));
  }
}

/** The session waits for its owner or said its turn is over: a screen gone quiet proves neither. */
function turnIsOver(session: Session): boolean {
  if (session.status === 'waiting') return true;
  const { attentionReason: reason } = session;
  return session.status === 'idle' && reason !== HEURISTIC_IDLE_REASON && reason !== UNCONFIRMED_IDLE_REASON;
}

export interface ExecutionDeps {
  db: CerebroDatabase;
  runs: TaskRunStore;
  analyses: TaskAnalysisStore;
  workspaces: TaskWorkspaces;
  /** Closes a session (`SessionManager.kill`); false when it is not running. */
  kill: (sessionId: string) => boolean;
  /** Deletes a session with its files (`SessionManager.delete`). */
  deleteSession: (sessionId: string) => Promise<unknown>;
  /** Launches the session that resolves the conflicts left in the copy of `taskId` (`ConflictSessions`): its id. */
  resolveConflicts: (taskId: string) => Promise<string>;
  /** Whether the owner suspended the scheduler: it then launches nothing by itself. */
  suspended: () => boolean;
  /** Starts the sub-task of `taskId` that is ready, outside the caps. */
  relaunch: (taskId: string) => Promise<{ started: boolean; reason: string | null }>;
  /** The update of the copy no longer holds the next sub-task. `asked`: its owner launched it, whatever the caps. */
  copyReady: (taskId: string, asked: boolean) => void;
  /** Types a line into a session and presses Enter (`typeIntoSession`); false when the session cannot take it. */
  type: (sessionId: string, text: string) => Promise<boolean>;
  /** Raises the alert of a session « to deal with » (`SessionManager.alertAttention`). */
  alert: (sessionId: string, reason: string) => void;
  onChange: (taskId: string) => void;
  /** Tells the owner, outside the interface, of something only they can settle. */
  notify?: (text: string) => void;
  log: (cause: unknown, message: string) => void;
  now: () => number;
}

/** Longest summary or reason a session can leave. */
export const MAX_STEP_TEXT = 4000;
/** How long the closed sessions of a finished task are kept ([SPEC-PL-7]). */
export const CLOSED_SESSION_DAYS = 30;
const SWEEP_EVERY_MS = 3_600_000;
/** How often a held integration is looked at again: each look reads the copy and its target with Git. */
export const RECHECK_EVERY_MS = 5000;

/** An answer of the update that holds the next sub-task. */
type CopyRefusal = Extract<CopyUpdate, { status: 'conflict' | 'blocked' }>;
type ConflictHold = Extract<CopyUpdateHold, { status: 'conflict' }>;
const conflictReason = (files: number): string =>
  `La mise à jour de la copie attend la résolution de ${files} fichier(s) en conflit.`;
const wasInterrupted = (hold: CopyUpdateHold | null): boolean =>
  hold?.status === 'interrupted' || (hold?.status === 'blocked' && hold.interrupted === true);

interface Watched {
  at: number;
  looking: Promise<void> | null;
  refused: string | null;
}

const remaining = (subtasks: readonly TaskSubtask[]): TaskSubtask[] =>
  subtasks.filter((subtask) => subtask.status !== 'done' && subtask.status !== 'cancelled');

/** The text `--step-done` and `--step-fail` carry: required, one message long at most. */
export function stepText(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') throw new ExecutionError(400, `${label} est requis`);
  if (text.length > MAX_STEP_TEXT)
    throw new ExecutionError(400, `${label} dépasse ${MAX_STEP_TEXT} caractères (${text.length}) : abrège-le`);
  return text;
}

const MAX_REQUEST_ANSWER = 2000;

/**
 * [SPEC-PL-3] What becomes of the actions planned for later when a sub-task ends: `requests` closes one with the answer
 * its owner already gave, or rewrites it now that what it speaks of exists. The ones whose turn comes must all be in it:
 * the owner would else read a request written before the work, or be asked twice. Checked first, written by the function
 * it returns.
 */
export function settleRequests(
  db: CerebroDatabase,
  analyses: TaskAnalysisStore,
  subtaskId: string,
  subtask: Pick<TaskSubtask, 'taskId' | 'position'>,
  value: unknown,
): () => void {
  const planned = analyses.plannedRequests(subtask.taskId, subtaskId);
  if (value !== undefined && !Array.isArray(value)) throw new ExecutionError(400, 'requests doit être une liste');
  const given = new Map<string, { answer: string } | { text: string }>();
  for (const entry of (value ?? []) as unknown[]) {
    const record = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    const { id } = record;
    const found = planned.find((request) => id === request.id || id === requestName(request.id));
    if (found === undefined) throw new ExecutionError(400, `Demande prévue inconnue : ${String(id)}`);
    const name = requestName(found.id);
    if (given.has(found.id)) throw new ExecutionError(400, `Demande ${name} donnée deux fois`);
    const filled = (field: unknown): field is string => typeof field === 'string' && field.trim() !== '';
    if (filled(record.answer) === filled(record.text))
      throw new ExecutionError(400, `Demande ${name} : donne answer ou text, l’un des deux`);
    if (filled(record.answer)) {
      if (record.answer.length > MAX_REQUEST_ANSWER)
        throw new ExecutionError(400, `Demande ${name} : réponse de plus de ${MAX_REQUEST_ANSWER} caractères`);
      given.set(found.id, { answer: record.answer.trim() });
    } else given.set(found.id, { text: stepText(record.text, `Demande ${name} : le texte`) });
  }
  const missing = planned.filter((request) => request.due && !given.has(request.id));
  if (missing.length > 0)
    throw new ExecutionError(
      409,
      [
        'La fin de cette sous-tâche présente à l’utilisateur ce qui suit, écrit avant le travail. Recommence en disant dans `requests` ce que devient chaque demande :',
        ...missing.map((request) => `- ${requestName(request.id)} : ${request.text}`),
        'S’il y a déjà répondu : `{ id, answer }`, sa réponse (terminal : `--answered <id> "réponse"`). Sinon : `{ id, text }`, la demande réécrite pour être lue maintenant, avec la demande sur la première ligne, puis où regarder, les choix possibles et ton avis (terminal : `--request <id> "demande"`).',
      ].join('\n'),
    );
  return () => {
    for (const request of planned) {
      const settled = given.get(request.id);
      if (settled === undefined) continue;
      const where = `sous-tâche ${subtask.position}`;
      if ('answer' in settled) {
        analyses.markAnswered(request.id, settled.answer, null);
        db.recordTaskEvent(
          subtask.taskId,
          'note',
          `Réponse à « ${taskExcerpt(request.text)} », donnée pendant la ${where} : ${taskExcerpt(settled.answer)}`,
        );
      } else {
        analyses.rewriteAction(request.id, settled.text);
        db.recordTaskEvent(
          subtask.taskId,
          'note',
          `Demande réécrite à la fin de la ${where} : ${taskExcerpt(settled.text)}`,
        );
      }
    }
  };
}

/**
 * [SPEC-PL-7] [SPEC-PL-14] What happens to a run once its sessions work: the sub-task they close or fail, the session
 * closed at the end of its turn, the commit and the merge that end the task, and what the owner decides afterwards.
 */
export class TaskExecution {
  private readonly deps: ExecutionDeps;
  /** Tasks being committed and merged, or whose copy is being updated: a pass leaves them alone until it is over. */
  private readonly finishing = new Map<string, Promise<void>>();
  /** What the integration of a task is doing now, by task: the screens say it instead of what holds the copy. */
  private readonly working = new Map<string, CopyRunWork>();
  private lastSweep = 0;
  /** The held integrations and updates being watched, by run: the last look, and the state an integration failed on. */
  private readonly watched = new Map<string, Watched>();
  /** Runs whose owner asked for a launch the update of the copy delays: it then starts outside the caps. */
  private readonly asked = new Set<string>();
  private stopped = false;

  constructor(deps: ExecutionDeps) {
    this.deps = deps;
  }

  /**
   * A server that stopped while launching leaves a run that never started: it fails, and is never repeated. One that
   * stopped while updating a copy resumes the update; a refusal is tried once more, a merge left to the owner waits. A
   * resolution session that was being launched may exist: another one is only launched by its owner.
   */
  recover(): void {
    const { runs } = this.deps;
    for (const run of runs.listOpen()) {
      const hold = run.copyUpdate;
      if (run.status === 'launching')
        runs.update(run.id, { status: 'failed', reason: 'Lancement interrompu par un redémarrage' });
      else if (hold?.status === 'running' || wasInterrupted(hold))
        runs.update(run.id, { copyUpdate: { status: 'interrupted' } });
      else if (hold?.status === 'conflict' && hold.resolution?.status === 'launching') {
        const task = this.deps.db.getTask(run.taskId);
        if (task !== null) this.resolutionFailed(run, task, hold, 'lancement interrompu par un redémarrage');
        continue;
      } else if (hold?.status === 'blocked' && hold.kind !== 'abandoned' && hold.kind !== 'unfinished')
        runs.update(run.id, { copyUpdate: null });
      else continue;
      this.deps.onChange(run.taskId);
    }
  }

  private stepContext(sessionId: string): {
    run: TaskRun;
    task: Task;
    subtask: NonNullable<ReturnType<TaskRunStore['subtask']>>;
    subtaskId: string;
  } {
    const { db, runs } = this.deps;
    const session = db.getSession(sessionId);
    if (session === null) throw new ExecutionError(404, 'Session introuvable');
    if (session.subtaskId === null) throw new NoSubtaskError();
    const subtask = runs.subtask(session.subtaskId);
    const task = subtask === null ? null : db.getTask(subtask.taskId);
    if (subtask === null || task === null) throw new ExecutionError(404, 'Sous-tâche introuvable');
    const run = runs.open(task.id);
    if (run === null || run.status !== 'active' || subtask.status !== 'in_progress' || subtask.sessionId !== sessionId)
      throw new ExecutionError(409, 'Cette sous-tâche n’est plus en cours : rien à clore.');
    return { run, task, subtask, subtaskId: session.subtaskId };
  }

  private text(value: unknown, label: string): string {
    return stepText(value, label);
  }

  /** `cerebro-backlog --step-done "résumé"`: the sub-task is done; its session is closed when its turn ends. */
  stepDone(sessionId: string, summary: unknown, requests?: unknown): { remaining: number } {
    const text = this.text(summary, 'Le résumé');
    const { run, task, subtask, subtaskId } = this.stepContext(sessionId);
    const { db, runs, analyses } = this.deps;
    const settle = settleRequests(db, analyses, subtaskId, subtask, requests);
    db.transaction(() => {
      settle();
      runs.setSubtask(subtaskId, { status: 'done', summary: text });
      db.recordTaskEvent(task.id, 'note', `Sous-tâche ${subtask.position} terminée : ${taskExcerpt(text)}`);
    });
    this.deps.onChange(run.taskId);
    return { remaining: remaining(this.deps.analyses.subtasks(task.id)).length };
  }

  /** `cerebro-backlog --step-fail "raison"`: the run fails and waits for its owner. Never repeated by itself. */
  stepFail(sessionId: string, reason: unknown): void {
    const text = this.text(reason, 'La raison');
    const { run, task, subtask } = this.stepContext(sessionId);
    this.fail(run, task, `Sous-tâche ${subtask.position} : ${text}`);
  }

  /**
   * `alertSessionId`: the session to flag for its owner when the project asks to be told of failures ([SPEC-PL-7]). A
   * session that fails through `--step-fail` is still in its turn: its end of turn alerts by itself, so none is given.
   */
  private fail(run: TaskRun, task: Task, reason: string, alertSessionId: string | null = null): void {
    this.deps.runs.update(run.id, { status: 'failed', reason });
    this.deps.db.recordTaskEvent(task.id, 'note', `Exécution en échec : ${reason}`);
    this.deps.onChange(task.id);
    if (alertSessionId !== null && this.deps.db.getProject(task.projectId)?.planningSettings.notifyOnFailure !== false)
      this.deps.alert(alertSessionId, `Sous-tâche en échec : ${reason}`);
  }

  /**
   * [SPEC-PL-9] `cerebro-notify --ask` in a sub-task session: the question is kept for its owner. The run stays active,
   * the session keeps its context and, waiting, takes no place.
   */
  askQuestion(sessionId: string, text: string): TaskQuestion | null {
    const { db, runs, analyses } = this.deps;
    const session = db.getSession(sessionId);
    const subtask = session?.subtaskId == null ? null : runs.subtask(session.subtaskId);
    const task = subtask === null ? null : db.getTask(subtask.taskId);
    if (subtask === null || task === null || subtask.sessionId !== sessionId) return null;
    const run = runs.open(task.id);
    if (run === null || run.status !== 'active') return null;
    const question = analyses.openSessionQuestion(task.id, sessionId, text);
    db.recordTaskEvent(task.id, 'note', `Question de la sous-tâche ${subtask.position} : ${taskExcerpt(text)}`);
    this.deps.onChange(task.id);
    return question;
  }

  /**
   * [SPEC-PL-18] The Slack copy of a question a sub-task asked is not sent: the question stays, and the history of the
   * task says why, where its owner reads the decisions.
   */
  noteSlackFailure(taskId: string, cause: unknown): void {
    const { db } = this.deps;
    if (db.getTask(taskId) === null) return;
    db.recordTaskEvent(taskId, 'note', `Le message Slack n’a pas pu être envoyé : ${errorMessage(cause)}`);
    this.deps.onChange(taskId);
  }

  /**
   * [SPEC-PL-9] A prompt typed by hand in a session: its question is answered without a text and the answer that was
   * waiting is not typed afterwards. Typed by Cerebro, the prompt finds the question already taken.
   */
  answeredByHand(sessionId: string): void {
    for (const taskId of this.deps.analyses.settleByHand(sessionId)) this.deps.onChange(taskId);
  }

  /**
   * Types the answer of the owner into the session that asked. A session that cannot take it fails its run: the answer
   * stays in the question, and « Relancer » starts a session for the sub-task again.
   */
  async deliver(question: TaskQuestion): Promise<boolean> {
    const { db, runs, analyses } = this.deps;
    if (question.sessionId === null || question.answer === null) return false;
    if (!analyses.claimDelivery(question.id)) return false;
    const task = db.getTask(question.taskId);
    const run = task === null ? null : runs.open(task.id);
    let typed = false;
    try {
      typed = await this.deps.type(
        question.sessionId,
        `[Réponse de l’utilisateur à ta question] ${question.answer.replace(/\s*\n+\s*/g, ' ')}`,
      );
    } catch (cause) {
      this.deps.log(cause, 'Réponse à une question de sous-tâche non tapée');
    }
    if (typed) {
      if (task !== null) db.recordTaskEvent(task.id, 'note', 'Réponse tapée dans la session.');
      if (task !== null) this.deps.onChange(task.id);
      return true;
    }
    analyses.releaseDelivery(question.id);
    if (task !== null && run !== null && run.status === 'active')
      this.fail(run, task, 'La réponse n’a pas pu être tapée dans la session : elle est gardée avec la question.');
    return false;
  }

  /** « Marquer terminée » ([SPEC-PL-7]): the owner closes a sub-task whose turn ended without `--step-done`. */
  markDone(subtaskId: string): void {
    const { db, runs } = this.deps;
    const subtask = runs.subtask(subtaskId);
    const task = subtask === null ? null : db.getTask(subtask.taskId);
    if (subtask === null || task === null) throw new ExecutionError(404, 'Sous-tâche introuvable');
    const run = runs.open(task.id);
    if (run === null || run.status !== 'active' || subtask.status !== 'in_progress')
      throw new ExecutionError(409, 'Cette sous-tâche n’est pas en cours.');
    db.transaction(() => {
      runs.setSubtask(subtaskId, { status: 'done' });
      db.recordTaskEvent(task.id, 'note', `Sous-tâche ${subtask.position} marquée terminée.`);
    });
    this.deps.onChange(task.id);
  }

  /** « Relancer »: a new session for the same sub-task, in the same copy. */
  async retry(runId: string): Promise<{ started: boolean; reason: string | null }> {
    const { db, runs, analyses } = this.deps;
    const run = runs.get(runId);
    if (run === null) throw new ExecutionError(404, 'Exécution introuvable');
    const task = db.getTask(run.taskId);
    if (task === null) throw new ExecutionError(404, 'Tâche introuvable');
    if (run.status !== 'failed' && run.status !== 'active')
      throw new ExecutionError(409, 'Cette exécution ne peut pas être relancée.');
    const subtasks = analyses.subtasks(task.id);
    const current = subtasks.find((subtask) => subtask.status === 'in_progress');
    // A launch that failed took no sub-task: the one it was for is still to do and starts as it is.
    const neverStarted = run.status === 'failed' && subtasks.some((subtask) => subtask.status === 'todo');
    if (current === undefined && !neverStarted) throw new ExecutionError(409, 'Aucune sous-tâche en cours à relancer.');
    if (current !== undefined && current.sessionId !== null) {
      const session = db.getSession(current.sessionId);
      if (session !== null && session.status !== 'exited') this.deps.kill(current.sessionId);
    }
    db.transaction(() => {
      if (current !== undefined) runs.setSubtask(current.id, { status: 'todo' });
      db.updateTask(task.id, { sessionId: null });
      runs.update(run.id, { status: 'active', reason: null });
    });
    this.deps.onChange(task.id);
    return this.deps.relaunch(task.id);
  }

  /** « Annuler »: the sub-tasks that remain are cancelled, the copy is kept to be examined, the task is its owner's. */
  cancel(runId: string): void {
    const { db, runs, analyses } = this.deps;
    const run = runs.get(runId);
    if (run === null) throw new ExecutionError(404, 'Exécution introuvable');
    const task = db.getTask(run.taskId);
    if (task === null) throw new ExecutionError(404, 'Tâche introuvable');
    if (run.status === 'done' || run.status === 'cancelled')
      throw new ExecutionError(409, 'Cette exécution est terminée.');
    if (this.finishing.has(run.taskId))
      throw new ExecutionError(
        409,
        run.copyUpdate?.status === 'running'
          ? 'La copie de la tâche est en cours de mise à jour.'
          : run.copyUpdate?.status === 'conflict'
            ? 'La session qui résout les conflits de la copie est en cours de lancement.'
            : 'La tâche est en cours de réintégration.',
      );
    for (const subtask of analyses.subtasks(task.id)) {
      if (subtask.sessionId !== null) {
        const session = db.getSession(subtask.sessionId);
        if (session !== null && session.status !== 'exited') this.deps.kill(subtask.sessionId);
      }
      if (subtask.status !== 'done' && subtask.status !== 'cancelled')
        runs.setSubtask(subtask.id, { status: 'cancelled' });
    }
    if (run.keptSessionId !== null) this.deps.kill(run.keptSessionId);
    this.closeResolver(run.copyUpdate);
    db.transaction(() => {
      runs.update(run.id, { status: 'cancelled', reason: null, copyUpdate: null });
      db.updateTask(task.id, { sessionId: null, automation: 'manual', queueRank: null });
      db.recordTaskEvent(
        task.id,
        'note',
        'Exécution annulée : la copie est gardée pour examen, la tâche sort de l’automatisation.',
      );
    });
    this.deps.onChange(task.id);
  }

  /**
   * [SPEC-PL-7] Before any launch on a run already started: null when the copy has every commit of its target, else what
   * holds the sub-task. An update to make goes on by itself, since its commit asks a model; `copyReady` follows it.
   */
  async prepareCopy(run: TaskRun, task: Task, asked: boolean): Promise<string | null> {
    const { runs, analyses, workspaces } = this.deps;
    const reading = await workspaces.readUpdate(task.id);
    // Cancelled or deleted while Git was read.
    if (runs.get(run.id)?.status !== 'active') return 'L’exécution a changé entre-temps : rien n’est lancé.';
    const { answer } = reading;
    if (answer?.status === 'unchanged') return null;
    const kind = answer?.status === 'blocked' ? answer.kind : null;
    // Nothing is lost with a copy no sub-task finished its work in: the session makes a new one.
    if (kind === 'missing' && !analyses.subtasks(task.id).some((subtask) => subtask.status === 'done')) return null;
    if (asked) this.asked.add(run.id);
    const byOwner = this.asked.has(run.id);
    const mergeLeft = kind === 'unfinished' && wasInterrupted(run.copyUpdate);
    if (!mergeLeft && (answer?.status === 'conflict' || answer?.status === 'blocked')) {
      const reason = this.hold(run, task, answer, reading);
      void this.resolveConflicts(run, task, byOwner);
      return reason;
    }
    runs.update(run.id, { copyUpdate: { status: 'running' }, reason: COPY_UPDATING });
    this.deps.onChange(task.id);
    void this.track(
      task.id,
      this.updateCopy(run, task, mergeLeft).catch((cause) => {
        this.deps.log(cause, 'Mise à jour de la copie d’une tâche');
        if (runs.get(run.id) === null) return;
        this.hold(
          run,
          task,
          { status: 'blocked', kind: 'git', reason: errorMessage(cause), fingerprint: null },
          reading,
        );
      }),
    ).then(() => {
      const after = runs.get(run.id);
      if (this.stopped || after === null) return;
      if (after.copyUpdate === null) this.ready(run, task);
      else void this.resolveConflicts(run, task, byOwner);
    });
    return COPY_UPDATING;
  }

  /** `mergeLeft`: a clean merge the server left uncommitted when it stopped is committed first. */
  private async updateCopy(run: TaskRun, task: Task, mergeLeft: boolean): Promise<void> {
    const { db, runs, workspaces } = this.deps;
    const finished = mergeLeft ? await workspaces.finishUpdate(task.id) : ({ ok: true } as const);
    const outcome: CopyUpdate = finished.ok
      ? await workspaces.update(task.id)
      : { status: 'blocked', kind: 'unfinished', reason: finished.reason, fingerprint: null };
    const refused = outcome.status === 'conflict' || outcome.status === 'blocked';
    const reading = refused ? await workspaces.readUpdate(task.id) : null;
    // The task was deleted meanwhile, and its run with it.
    if (runs.get(run.id) === null) return;
    if (refused) {
      // Refused because the server stops: the state stays « running », and the next start resumes it.
      if (this.stopped && outcome.status === 'blocked') return;
      this.hold(run, task, outcome, reading!);
      return;
    }
    runs.update(run.id, { copyUpdate: null, reason: null });
    if (outcome.status === 'updated' || mergeLeft)
      db.recordTaskEvent(task.id, 'note', 'Copie mise à jour avec les commits reçus par sa cible.');
    this.deps.onChange(task.id);
  }

  /** The next sub-task waits: what for is kept with the run, and in the history unless it goes away by itself. */
  private hold(
    run: TaskRun,
    task: Task,
    answer: CopyRefusal | (Omit<Extract<CopyUpdate, { status: 'blocked' }>, 'kind'> & { kind: 'abandoned' }),
    { head, fingerprint, resolver }: CopyUpdateReading,
  ): string {
    const busy = answer.status === 'blocked' && answer.kind === 'busy';
    const reason = answer.status === 'conflict' ? conflictReason(answer.files.length) : answer.reason;
    this.deps.runs.update(run.id, {
      copyUpdate:
        answer.status === 'conflict'
          ? {
              status: 'conflict',
              head,
              ...(resolver === null ? {} : { resolution: { status: 'launched', sessionId: resolver } }),
            }
          : {
              status: 'blocked',
              kind: answer.kind,
              head,
              fingerprint: answer.fingerprint ?? fingerprint,
              ...(busy && wasInterrupted(run.copyUpdate) ? { interrupted: true } : {}),
            },
      reason,
    });
    if (!busy) {
      // The owner has something to do first: the sub-task then starts at the first free place.
      this.asked.delete(run.id);
      if (run.reason !== reason)
        this.deps.db.recordTaskEvent(task.id, 'note', `Sous-tâche suivante retenue : ${reason}`);
    }
    this.deps.onChange(task.id);
    return reason;
  }

  /**
   * [SPEC-PL-7] Launches the session that resolves the conflicts holding the next sub-task, once per merge whatever
   * became of it. A suspended scheduler launches none by itself: the next look does, once it resumes.
   */
  private resolveConflicts(run: TaskRun, task: Task, byOwner: boolean): Promise<void> {
    const hold = this.conflictOf(run.id);
    if (hold === null || hold.resolution !== undefined || this.stopped) return Promise.resolve();
    if (!byOwner && this.deps.suspended()) return Promise.resolve();
    this.setResolution(run, task, hold, { status: 'launching' });
    return this.track(
      task.id,
      this.launchResolution(run, task, hold).catch((cause) =>
        this.deps.log(cause, 'Lancement de la session de résolution des conflits d’une copie'),
      ),
    );
  }

  private async launchResolution(run: TaskRun, task: Task, hold: ConflictHold): Promise<void> {
    const { db, workspaces } = this.deps;
    try {
      const sessionId = await this.deps.resolveConflicts(task.id);
      // The task was deleted meanwhile, and its run with it.
      if (this.conflictOf(run.id) === null) return;
      db.recordTaskEvent(task.id, 'note', 'Conflits avec la cible : session de résolution lancée dans la copie.');
      this.setResolution(run, task, hold, { status: 'launched', sessionId });
    } catch (cause) {
      const { answer } = await workspaces.readUpdate(task.id);
      if (this.conflictOf(run.id) === null) return;
      // The owner launched it at the same time, the merge is over, or the server stops: the next look tells.
      const taken = cause instanceof ConflictSessionError && cause.taken;
      if (taken || this.stopped || answer?.status !== 'conflict') this.setResolution(run, task, hold);
      else this.resolutionFailed(run, task, hold, errorMessage(cause));
    }
  }

  private conflictOf(runId: string): ConflictHold | null {
    const hold = this.deps.runs.get(runId)?.copyUpdate;
    return hold?.status === 'conflict' ? hold : null;
  }

  private setResolution(
    run: TaskRun,
    task: Task,
    hold: ConflictHold,
    resolution?: ConflictLaunch,
    reason?: string,
  ): void {
    this.deps.runs.update(run.id, {
      copyUpdate: { status: 'conflict', head: hold.head, ...(resolution === undefined ? {} : { resolution }) },
      ...(reason === undefined ? {} : { reason }),
    });
    this.deps.onChange(task.id);
  }

  /** The owner is told once, and launches it with « Résoudre avec l'IA »: Cerebro does not try again for this merge. */
  private resolutionFailed(run: TaskRun, task: Task, hold: ConflictHold, cause: string): void {
    const reason = `La session de résolution des conflits n’a pas pu être lancée : ${cause}`;
    this.deps.db.recordTaskEvent(task.id, 'note', reason);
    this.setResolution(run, task, hold, { status: 'failed' }, reason);
    this.tellOwner(
      task,
      (name) =>
        `Sous-tâche suivante retenue par des conflits : ${name}. ${reason} « Résoudre avec l’IA » est proposé dans Git, sur la copie de la tâche.`,
    );
  }

  /** The session that resolved a merge has nothing left to do once it is finished. */
  private closeResolver(hold: CopyUpdateHold | null): void {
    if (hold?.status !== 'conflict' || hold.resolution?.status !== 'launched') return;
    const session = this.deps.db.getSession(hold.resolution.sessionId);
    if (session !== null && session.status !== 'exited') this.deps.kill(session.id);
  }

  private ready(run: TaskRun, task: Task): void {
    this.deps.copyReady(task.id, this.asked.delete(run.id));
  }

  /**
   * Nothing holds the next sub-task any more: its launch updates the copy if there is still something to bring in. The
   * reason stays until then: refused again for the same one, the history does not repeat it.
   */
  private lift(run: TaskRun, task: Task): void {
    this.closeResolver(run.copyUpdate);
    this.deps.runs.update(run.id, {
      copyUpdate: wasInterrupted(run.copyUpdate) ? { status: 'interrupted' } : null,
    });
    this.deps.onChange(task.id);
    this.ready(run, task);
  }

  /**
   * « Réessayer » ([SPEC-PL-7]): the held update is tried again at once on the same state of Git, since it takes no place;
   * the sub-task then waits for its own. Answers what holds it now, or null. Called through `Scheduler.retryUpdate`.
   */
  async retryUpdate(runId: string): Promise<string | null> {
    const { db, runs } = this.deps;
    const run = runs.get(runId);
    if (run === null) throw new ExecutionError(404, 'Exécution introuvable');
    const task = db.getTask(run.taskId);
    if (task === null) throw new ExecutionError(404, 'Tâche introuvable');
    if (run.status !== 'active' || run.copyUpdate?.status !== 'blocked')
      throw new ExecutionError(409, 'Aucune mise à jour de la copie à réessayer.');
    const again = runs.update(run.id, {
      copyUpdate: wasInterrupted(run.copyUpdate) ? { status: 'interrupted' } : null,
    });
    const held = await this.prepareCopy(again, task, false);
    if (held === null) this.ready(run, task);
    this.deps.onChange(task.id);
    return held;
  }

  /**
   * [SPEC-PL-7] Looks at a held update with Git only: the sub-task goes on once the merge is finished, or once the state
   * the refusal was made on has changed. A merge given up stays held, or the same one would start again at once.
   */
  private lookAtHold(
    run: TaskRun,
    task: Task,
    hold: Extract<CopyUpdateHold, { status: 'conflict' | 'blocked' }>,
  ): void {
    const { runs, workspaces } = this.deps;
    this.watch(run.id, 'Reprise de la mise à jour d’une copie', async () => {
      const reading = await workspaces.readUpdate(task.id);
      const current = runs.get(run.id);
      if (this.stopped || this.finishing.has(task.id) || current?.status !== 'active') return;
      // Tried again, or launched, while Git was read.
      if (JSON.stringify(current.copyUpdate) !== JSON.stringify(hold)) return;
      const { answer, head, fingerprint, resolver } = reading;
      if (answer?.status === 'unchanged' || answer?.status === 'updated') return this.lift(run, task);
      if (answer?.status === 'conflict') {
        const byOwner = this.asked.has(run.id);
        if (hold.status !== 'conflict') this.hold(run, task, answer, reading);
        else if (
          resolver !== null &&
          (hold.resolution?.status !== 'launched' || hold.resolution.sessionId !== resolver)
        )
          // « Résoudre avec l'IA »: this session is the one to close.
          this.setResolution(
            run,
            task,
            hold,
            { status: 'launched', sessionId: resolver },
            conflictReason(answer.files.length),
          );
        return this.resolveConflicts(run, task, byOwner);
      }
      const kind = answer?.kind ?? null;
      // A session, or a Git that could not be read this time, says nothing of the hold.
      if (kind === 'busy' || (kind === 'git' && fingerprint === null)) return;
      if (hold.status === 'conflict' && kind === 'unfinished') return;
      if (hold.status === 'blocked' && hold.kind !== 'busy' && hold.fingerprint === fingerprint) return;
      // The clean merge of an interrupted update is not the owner's to finish: the update takes it up again.
      if (answer !== null && !(kind === 'unfinished' && wasInterrupted(hold))) {
        this.hold(run, task, answer, reading);
        return;
      }
      const merging = hold.status === 'conflict' || hold.kind === 'unfinished';
      if (!merging || head !== hold.head) return this.lift(run, task);
      const reason = 'La mise à jour de la copie a été annulée : la sous-tâche suivante attend que tu la réessaies.';
      this.hold(run, task, { status: 'blocked', kind: 'abandoned', reason, fingerprint }, reading);
    });
  }

  /** « Valider » ([SPEC-PL-7]): commits what the owner asked for since, merges the copy and ends the task. */
  async validate(runId: string): Promise<{ done: boolean; reason: string | null }> {
    const { db, runs } = this.deps;
    const run = runs.get(runId);
    if (run === null) throw new ExecutionError(404, 'Exécution introuvable');
    const task = db.getTask(run.taskId);
    if (task === null) throw new ExecutionError(404, 'Tâche introuvable');
    if (run.status !== 'to-validate') throw new ExecutionError(409, 'Cette exécution n’attend pas de validation.');
    if (this.finishing.has(task.id)) throw new ExecutionError(409, 'La tâche est déjà en cours de réintégration.');
    if (run.keptSessionId !== null) this.closeKept(run);
    // The review is done: if something passing holds the merge, it resumes by itself like that of any other task.
    if (run.review) runs.update(run.id, { review: false });
    await this.track(task.id, this.finish(run, task, true));
    const after = runs.get(runId)!;
    return { done: after.status === 'done', reason: after.reason };
  }

  /** The session left open for retouches goes when the owner validates. */
  private closeKept(run: TaskRun): void {
    const session = run.keptSessionId === null ? null : this.deps.db.getSession(run.keptSessionId);
    if (session !== null && session.status !== 'exited') this.deps.kill(session.id);
  }

  private track(taskId: string, work: Promise<void>): Promise<void> {
    const tracked = work.finally(() => this.finishing.delete(taskId));
    this.finishing.set(taskId, tracked);
    return tracked;
  }

  /** [SPEC-PL-7] What the integration of `taskId` is doing now; null when none is in progress. */
  workOf(taskId: string): CopyRunWork | null {
    return this.working.get(taskId) ?? null;
  }

  private step(taskId: string, step: CopyRunWork['step']): void {
    this.working.set(taskId, { step, since: this.deps.now() });
    this.deps.onChange(taskId);
  }

  private async finish(run: TaskRun, task: Task, validated: boolean): Promise<void> {
    this.step(task.id, 'start');
    try {
      await this.integrate(run, task, validated);
    } finally {
      this.working.delete(task.id);
      this.deps.onChange(task.id);
    }
  }

  /**
   * The last sub-task is done: commit the copy, then merge it unless the owner asked to read it first. A file set aside, a
   * blocked merge or a failure leaves the run « to validate » with the reason; nothing is forced.
   */
  private async integrate(run: TaskRun, task: Task, validated: boolean): Promise<void> {
    const { db, runs, workspaces } = this.deps;
    const wait = (reason: string | null, kept?: string | null): void => {
      if (reason?.includes(INTEGRATION_CONFLICTS) && !run.reason?.includes(INTEGRATION_CONFLICTS))
        this.tellConflicts(task);
      runs.update(run.id, { status: 'to-validate', reason, ...(kept === undefined ? {} : { keptSessionId: kept }) });
      db.recordTaskEvent(
        task.id,
        'note',
        reason === null ? 'Prête à relire : valide la tâche pour réintégrer sa copie.' : `À valider : ${reason}`,
      );
      this.deps.onChange(task.id);
    };
    const updated = validated ? await workspaces.finishUpdate(task.id) : ({ ok: true, resolver: null } as const);
    if (!updated.ok) return wait(updated.reason);
    this.step(task.id, 'commit');
    const committed = await workspaces.commit(task.id);
    if (!committed.ok) return wait(committed.reason);
    if (run.review && !validated) return wait(null);
    this.step(task.id, 'merge');
    const merged = await workspaces.integrate(task.id);
    if (!merged.ok) return wait(merged.reason);
    db.transaction(() => {
      runs.update(run.id, { status: 'done', reason: null, keptSessionId: null });
      db.updateTask(task.id, { status: 'done', sessionId: null, queueRank: null });
      db.recordTaskEvent(
        task.id,
        'validated',
        merged.merged
          ? `Tâche terminée : copie réintégrée dans ${merged.detail ?? 'la branche du projet'}.`
          : 'Tâche terminée : rien à réintégrer.',
      );
    });
    this.watched.delete(run.id);
    if (updated.resolver !== null) {
      const session = db.getSession(updated.resolver);
      if (session !== null && session.status !== 'exited') this.deps.kill(session.id);
    }
    this.deps.onChange(task.id);
    void workspaces
      .release(task.projectId)
      .catch((cause) => this.deps.log(cause, 'Nettoyage de la copie d’une tâche terminée'));
  }

  private tellConflicts(task: Task): void {
    this.tellOwner(
      task,
      (name) =>
        `Intégration arrêtée par des conflits : ${name}. « Résoudre les conflits » est proposé dans Git, dans le Pipeline et dans « À traiter ».`,
    );
  }

  /** Planification › Échec: `text` receives the title of the task and its project. */
  private tellOwner(task: Task, text: (name: string) => string): void {
    const project = this.deps.db.getProject(task.projectId);
    if (project?.planningSettings.notifyOnFailure === false) return;
    this.deps.notify?.(text(`« ${taskExcerpt(task.text)} »${project === null ? '' : ` (${project.name})`}`));
  }

  /**
   * [SPEC-PL-7] An integration held by something passing (files being worked on in the project folder, a session at
   * work there) is attempted again as soon as nothing holds it. Conflicts wait for the owner, who is told once; so does
   * a task to read. An attempt refused although nothing held it is not repeated on the same state of Git.
   */
  private resume(run: TaskRun, task: Task): void {
    const { runs, workspaces } = this.deps;
    this.watch(run.id, 'Reprise d’une intégration en attente', async (entry) => {
      const standing = await workspaces.standing(task.id);
      const current = runs.get(run.id);
      if (standing === null || this.stopped || this.finishing.has(task.id)) return;
      if (current === null || current.status !== 'to-validate' || current.review) return;
      if (standing.blocks.length > 0) {
        const conflicts = standing.blocks.some((block) => block.kind === 'conflicts');
        if (!conflicts || current.reason?.includes(INTEGRATION_CONFLICTS)) return;
        this.tellConflicts(task);
        runs.update(run.id, { reason: INTEGRATION_CONFLICTS });
        this.deps.db.recordTaskEvent(task.id, 'note', `À valider : ${INTEGRATION_CONFLICTS}`);
        this.deps.onChange(task.id);
        return;
      }
      if (standing.fingerprint !== null && standing.fingerprint === entry.refused) return;
      await this.track(task.id, this.finish(current, task, true));
      if (runs.get(run.id)?.status !== 'to-validate') return;
      const after = await workspaces.standing(task.id);
      entry.refused = after !== null && after.blocks.length === 0 ? after.fingerprint : null;
    });
  }

  /** One look at a time per run, every RECHECK_EVERY_MS: each reads Git, outside the pass that asks for it. */
  private watch(runId: string, failure: string, look: (entry: Watched) => Promise<void>): void {
    const entry = this.watched.get(runId) ?? { at: Number.NEGATIVE_INFINITY, looking: null, refused: null };
    if (this.stopped || entry.looking !== null || this.deps.now() - entry.at < RECHECK_EVERY_MS) return;
    this.watched.set(runId, entry);
    entry.looking = look(entry)
      .catch((cause) => this.deps.log(cause, failure))
      .finally(() => {
        entry.at = this.deps.now();
        entry.looking = null;
      });
  }

  /**
   * One look at the runs in progress: a session that ended without closing its sub-task fails the run, a session whose
   * sub-task is done is closed when its turn ends, a task without sub-task left is committed and merged.
   */
  async supervise(): Promise<void> {
    const { db, runs, analyses } = this.deps;
    for (const run of runs.listOpen()) {
      const waiting = run.status === 'to-validate' && !run.review;
      if ((run.status !== 'active' && !waiting) || this.finishing.has(run.taskId)) continue;
      const task = db.getTask(run.taskId);
      if (task === null) continue;
      if (waiting) {
        this.resume(run, task);
        continue;
      }
      const subtasks = analyses.subtasks(task.id);
      const current = subtasks.find((subtask) => subtask.status === 'in_progress');
      if (current !== undefined) {
        const session = current.sessionId === null ? null : db.getSession(current.sessionId);
        if (session === null || session.status === 'exited') {
          const code = session?.exitCode ?? null;
          this.fail(
            run,
            task,
            session === null
              ? `Sous-tâche ${current.position} : la session a disparu avant --step-done.`
              : code !== null && code !== 0
                ? `Sous-tâche ${current.position} : session sortie avec le code ${code}.`
                : `Sous-tâche ${current.position} : session terminée sans --step-done.`,
            session?.id ?? null,
          );
        }
        continue;
      }
      const left = remaining(subtasks).length;
      // The session of a closed sub-task goes when its turn is over; the one of a task to read stays for retouches.
      const lastDone = subtasks.filter((subtask) => subtask.status === 'done' && subtask.sessionId !== null).at(-1);
      let open = false;
      for (const subtask of subtasks) {
        if (subtask.status !== 'done' || subtask.sessionId === null) continue;
        const session = db.getSession(subtask.sessionId);
        if (session === null || session.status === 'exited') continue;
        if (left === 0 && run.review && subtask.id === lastDone?.id) {
          if (run.keptSessionId !== session.id) runs.update(run.id, { keptSessionId: session.id });
          continue;
        }
        if (session.status === 'idle') this.deps.kill(session.id);
        else open = true;
      }
      // The task keeps its session until the turn is over and the session is closed: nothing starts before.
      if (task.sessionId !== null) {
        const held = db.getSession(task.sessionId);
        if (held === null || held.status === 'exited') {
          db.updateTask(task.id, { sessionId: null });
          this.deps.onChange(task.id);
        }
      }
      if (open) continue;
      const hold = run.copyUpdate;
      if (left > 0) {
        if (hold?.status === 'conflict' || hold?.status === 'blocked') this.lookAtHold(run, task, hold);
        continue;
      }
      // The owner cancelled what remained: no sub-task waits for the update any more.
      const last = hold === null ? run : runs.update(run.id, { copyUpdate: null, reason: null });
      void this.track(
        task.id,
        this.finish(last, task, false).catch((cause) => {
          this.deps.log(cause, 'Réintégration d’une tâche');
          runs.update(run.id, { status: 'to-validate', reason: errorMessage(cause) });
          this.deps.onChange(task.id);
        }),
      );
    }
    await this.sweep();
  }

  /** The closed sessions of a task that ended long ago are deleted ([SPEC-PL-7]). */
  private async sweep(): Promise<void> {
    const { db, runs, analyses } = this.deps;
    const now = this.deps.now();
    if (now - this.lastSweep < SWEEP_EVERY_MS) return;
    this.lastSweep = now;
    const limit = now - CLOSED_SESSION_DAYS * 86_400_000;
    for (const run of runs.list()) {
      if ((run.status !== 'done' && run.status !== 'cancelled') || run.finishedAt === null || run.finishedAt > limit)
        continue;
      if (runs.open(run.taskId) !== null) continue;
      for (const subtask of analyses.subtasks(run.taskId)) {
        if (subtask.sessionId === null) continue;
        const session = db.getSession(subtask.sessionId);
        if (session === null || session.status !== 'exited') continue;
        await this.deps
          .deleteSession(session.id)
          .catch((cause) => this.deps.log(cause, 'Suppression d’une session de sous-tâche'));
      }
    }
  }

  /**
   * The closed sessions of tasks about to be deleted go with them ([SPEC-PL-7]); a session still at work stays.
   * `open`: so do the ones left open once their turn is over, which would go on asking for a task that is gone
   * ([SPEC-UI-3]), but `except`, the session that asks for the deletion. A protected one refuses it all before anything is deleted.
   */
  async forgetSessions(
    taskIds: readonly string[],
    { open = false, except }: { open?: boolean; except?: string | undefined } = {},
  ): Promise<void> {
    const { db, analyses } = this.deps;
    const ids = taskIds.flatMap((taskId) => analyses.subtasks(taskId).map((subtask) => subtask.sessionId));
    const sessions = [...new Set(ids)]
      .map((id) => (id === null ? null : db.getSession(id)))
      .filter((session) => session !== null)
      .filter((session) => session.id !== except)
      .filter((session) => session.status === 'exited' || (open && turnIsOver(session)));
    if (sessions.some((session) => session.protected))
      throw new SessionProtectionError(
        'Une session de cette tâche est protégée. Décochez sa protection avant de supprimer la tâche.',
      );
    for (const session of sessions) await this.deps.deleteSession(session.id);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled([...this.watched.values()].map((entry) => entry.looking));
    await Promise.allSettled([...this.finishing.values()]);
  }
}
