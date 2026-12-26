import { taskExcerpt, type TaskQuestion, type TaskSubtask } from '../shared/analysis.ts';
import type { TaskRun } from '../shared/scheduler.ts';
import { INTEGRATION_CONFLICTS } from '../shared/worktrees.ts';
import type { Task } from '../shared/types.ts';
import type { CerebroDatabase } from './db.ts';
import type { TaskAnalysisStore } from './task-analysis-store.ts';
import type { TaskRunStore } from './task-runs.ts';
import type { TaskWorkspaces } from './task-workspaces.ts';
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

export interface ExecutionDeps {
  db: CerebroDatabase;
  runs: TaskRunStore;
  analyses: TaskAnalysisStore;
  workspaces: TaskWorkspaces;
  /** Closes a session (`SessionManager.kill`); false when it is not running. */
  kill: (sessionId: string) => boolean;
  /** Deletes a session with its files (`SessionManager.delete`). */
  deleteSession: (sessionId: string) => Promise<unknown>;
  /** Starts the sub-task of `taskId` that is ready, outside the caps. */
  relaunch: (taskId: string) => Promise<{ started: boolean; reason: string | null }>;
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

/**
 * [SPEC-PL-7] [SPEC-PL-14] What happens to a run once its sessions work: the sub-task they close or fail, the session
 * closed at the end of its turn, the commit and the merge that end the task, and what the owner decides afterwards.
 */
export class TaskExecution {
  private readonly deps: ExecutionDeps;
  /** Tasks being committed and merged: a pass leaves them alone until it is over. */
  private readonly finishing = new Map<string, Promise<void>>();
  private lastSweep = 0;
  /** The held integrations being watched, by run: the last look, and the state on which an attempt failed for good. */
  private readonly watched = new Map<string, { at: number; looking: Promise<void> | null; refused: string | null }>();
  private stopped = false;

  constructor(deps: ExecutionDeps) {
    this.deps = deps;
  }

  /** A server that stopped while launching leaves a run that never started: it fails, and is never repeated. */
  recover(): void {
    for (const run of this.deps.runs.listOpen())
      if (run.status === 'launching') {
        this.deps.runs.update(run.id, { status: 'failed', reason: 'Lancement interrompu par un redémarrage' });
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
  stepDone(sessionId: string, summary: unknown): { remaining: number } {
    const text = this.text(summary, 'Le résumé');
    const { run, task, subtask, subtaskId } = this.stepContext(sessionId);
    const { db, runs } = this.deps;
    db.transaction(() => {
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
    const current = analyses.subtasks(task.id).find((subtask) => subtask.status === 'in_progress');
    if (current === undefined) throw new ExecutionError(409, 'Aucune sous-tâche en cours à relancer.');
    if (current.sessionId !== null) {
      const session = db.getSession(current.sessionId);
      if (session !== null && session.status !== 'exited') this.deps.kill(current.sessionId);
    }
    db.transaction(() => {
      runs.setSubtask(current.id, { status: 'todo' });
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
    if (this.finishing.has(run.taskId)) throw new ExecutionError(409, 'La tâche est en cours de réintégration.');
    for (const subtask of analyses.subtasks(task.id)) {
      if (subtask.sessionId !== null) {
        const session = db.getSession(subtask.sessionId);
        if (session !== null && session.status !== 'exited') this.deps.kill(subtask.sessionId);
      }
      if (subtask.status !== 'done' && subtask.status !== 'cancelled')
        runs.setSubtask(subtask.id, { status: 'cancelled' });
    }
    if (run.keptSessionId !== null) this.deps.kill(run.keptSessionId);
    db.transaction(() => {
      runs.update(run.id, { status: 'cancelled', reason: null });
      db.updateTask(task.id, { sessionId: null, automation: 'manual', queueRank: null });
      db.recordTaskEvent(
        task.id,
        'note',
        'Exécution annulée : la copie est gardée pour examen, la tâche sort de l’automatisation.',
      );
    });
    this.deps.onChange(task.id);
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

  /**
   * The last sub-task is done: commit the copy, then merge it unless the owner asked to read it first. A file set aside, a
   * blocked merge or a failure leaves the run « to validate » with the reason; nothing is forced.
   */
  private async finish(run: TaskRun, task: Task, validated: boolean): Promise<void> {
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
    const committed = await workspaces.commit(task.id);
    if (!committed.ok) return wait(committed.reason);
    if (run.review && !validated) return wait(null);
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
    const project = this.deps.db.getProject(task.projectId);
    if (project?.planningSettings.notifyOnFailure === false) return;
    this.deps.notify?.(
      `Intégration arrêtée par des conflits : « ${taskExcerpt(task.text)} »${project === null ? '' : ` (${project.name})`}. « Résoudre les conflits » est proposé dans Git, dans le Pipeline et dans « À traiter ».`,
    );
  }

  /**
   * [SPEC-PL-7] An integration held by something passing (files being worked on in the project folder, a session at
   * work there) is attempted again as soon as nothing holds it. Conflicts wait for the owner, who is told once; so does
   * a task to read. An attempt refused although nothing held it is not repeated on the same state of Git.
   */
  private resume(run: TaskRun, task: Task): void {
    const { runs, workspaces } = this.deps;
    const entry = this.watched.get(run.id) ?? { at: Number.NEGATIVE_INFINITY, looking: null, refused: null };
    if (this.stopped || entry.looking !== null || this.deps.now() - entry.at < RECHECK_EVERY_MS) return;
    this.watched.set(run.id, entry);
    const look = async (): Promise<void> => {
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
    };
    entry.looking = look()
      .catch((cause) => this.deps.log(cause, 'Reprise d’une intégration en attente'))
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
      if (left === 0)
        void this.track(
          task.id,
          this.finish(run, task, false).catch((cause) => {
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

  /** The closed sessions of tasks about to be deleted go with them ([SPEC-PL-7]); a session still at work stays. */
  async forgetSessions(taskIds: readonly string[]): Promise<void> {
    const { db, analyses } = this.deps;
    for (const taskId of taskIds)
      for (const subtask of analyses.subtasks(taskId)) {
        const session = subtask.sessionId === null ? null : db.getSession(subtask.sessionId);
        if (session !== null && session.status === 'exited') await this.deps.deleteSession(session.id);
      }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled([...this.watched.values()].map((entry) => entry.looking));
    await Promise.allSettled([...this.finishing.values()]);
  }
}
