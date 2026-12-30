import {
  decisionParagraph,
  subtaskLabel,
  taskExcerpt,
  type TaskAnalysis,
  type TaskQuestion,
  type TaskVerdict,
} from '../shared/analysis.ts';
import type { Task } from '../shared/types.ts';
import type { CerebroDatabase } from './db.ts';
import { CONFIRM_OPTIONS, type TaskAnalysisStore } from './task-analysis-store.ts';
import { checkDependencies, MAX_TASK_LENGTH } from './task-routes.ts';

/** A refusal with the status the route answers. */
export class DecisionError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_ANSWER_LENGTH = 2000;
const [LAUNCH, LAUNCH_REVIEW, TAKE_OVER] = CONFIRM_OPTIONS.map((option) => option.label) as [string, string, string];

function dayOf(now: Date): string {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

export function limited(value: unknown, field: string, required: boolean): string | null {
  const blank = value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
  if (blank) {
    if (required) throw new DecisionError(400, `${field} attendu`);
    return null;
  }
  if (typeof value !== 'string') throw new DecisionError(400, `${field} doit être un texte`);
  if (value.length > MAX_ANSWER_LENGTH)
    throw new DecisionError(400, `${field} trop long : ${MAX_ANSWER_LENGTH} caractères au plus`);
  return value.trim();
}

/**
 * [SPEC-PL-3] [SPEC-PL-4] What the owner decides about an analyzed task: answers to the questions, validation, taking
 * the task over, correcting the verdict. Each is one transaction; nothing here starts a session.
 */
export class TaskDecisions {
  private readonly db: CerebroDatabase;
  private readonly store: TaskAnalysisStore;

  constructor(db: CerebroDatabase, store: TaskAnalysisStore) {
    this.db = db;
    this.store = store;
  }

  private task(id: string): Task {
    const task = this.db.getTask(id);
    if (task === null) throw new DecisionError(404, 'Tâche introuvable');
    return task;
  }

  /**
   * Answers a question. A question adds a « Décision du… » paragraph to the text of the task, which analyzes it again
   * when its project asks for it; an action only lifts its prerequisite, and the analyses
   * and sessions that follow read its answer (`settledActions`); a confirmation validates the task, validates
   * it with a review at the end, or takes it over.
   */
  answer(questionId: string, body: unknown): { task: Task; question: TaskQuestion } {
    const question = this.store.getQuestion(questionId);
    if (question === null) throw new DecisionError(404, 'Question introuvable');
    if (question.status !== 'open') throw new DecisionError(409, 'Cette question n’est plus ouverte');
    const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const note = limited(record.note, 'note', false);
    const task = this.task(question.taskId);

    if (question.kind === 'session') {
      // [SPEC-PL-9] The answer is typed into the session by the scheduler, at the first free place.
      const typed = limited(record.answer, 'answer', true) as string;
      this.db.transaction(() => {
        this.store.markAnswered(question.id, typed, note);
        this.db.recordTaskEvent(task.id, 'note', `Réponse à « ${taskExcerpt(question.text)} » : ${taskExcerpt(typed)}`);
      });
      return { task: this.task(task.id), question: this.store.getQuestion(question.id) as TaskQuestion };
    }
    if (question.kind === 'action') {
      const done = limited(record.answer, 'answer', false) ?? question.options[0]?.label ?? 'Fait';
      this.db.transaction(() => {
        this.store.markAnswered(question.id, done, note);
        this.db.recordTaskEvent(task.id, 'note', `Réponse à « ${taskExcerpt(question.text)} » : ${taskExcerpt(done)}`);
      });
      return { task: this.task(task.id), question: this.store.getQuestion(question.id) as TaskQuestion };
    }
    const answer = limited(record.answer, 'answer', true) as string;

    if (question.kind === 'confirm') {
      if (![LAUNCH, LAUNCH_REVIEW, TAKE_OVER].includes(answer))
        throw new DecisionError(400, `Réponse à choisir parmi : ${[LAUNCH, LAUNCH_REVIEW, TAKE_OVER].join(', ')}`);
      this.db.transaction(() => {
        this.store.markAnswered(question.id, answer, note);
        if (answer === TAKE_OVER) this.takeOverTask(task);
        else this.validateTask(task, answer === LAUNCH_REVIEW);
      });
      return { task: this.task(task.id), question: this.store.getQuestion(question.id) as TaskQuestion };
    }

    const subtaskIds = this.store.subtasks(task.id).map((subtask) => subtask.id);
    const blocked = this.store
      .subtasks(task.id)
      .find((subtask) => subtask.prerequisites.some((p) => p.kind === 'question' && p.ref === question.id));
    const label = blocked === undefined ? task.id.slice(0, 4) : subtaskLabel(task.id, subtaskIds, blocked.id);
    // The owner chose on the details they asked for: the agents that follow read the same meaning. It is left out when
    // the text of the task has no room for it, since nothing the owner typed could be shortened to make some.
    const chosen = question.options.findIndex((option) => option.label === answer);
    const added = (meaning: string): string =>
      `${task.text}${decisionParagraph(dayOf(new Date()), label, question.text, answer, note, meaning)}`;
    const full = added(question.details?.options[chosen] ?? '');
    const text = full.length > MAX_TASK_LENGTH ? added('') : full;
    if (text.length > MAX_TASK_LENGTH)
      throw new DecisionError(
        400,
        `Réponse trop longue : le texte de la tâche est limité à ${MAX_TASK_LENGTH} caractères, il en reste ${Math.max(0, MAX_TASK_LENGTH - task.text.length)} pour la décision.`,
      );
    this.db.transaction(() => {
      // One write: the analysis the new text queues runs after it and reads the question as settled.
      this.store.markAnswered(question.id, answer, note);
      this.db.updateTask(task.id, { text });
      this.db.recordTaskEvent(task.id, 'note', `Réponse à « ${taskExcerpt(question.text)} » : ${answer}.`);
    });
    return { task: this.task(task.id), question: this.store.getQuestion(question.id) as TaskQuestion };
  }

  private validateTask(task: Task, review: boolean): void {
    const current = this.task(task.id);
    const wasValidated = current.validatedAt !== null;
    const reviewAsked = current.runSettings?.review === true;
    this.db.updateTask(task.id, {
      validatedAt: current.validatedAt ?? Date.now(),
      ...(review ? { runSettings: { ...current.runSettings, review: true } } : {}),
    });
    this.store.resolveConfirmations(task.id, review ? LAUNCH_REVIEW : LAUNCH);
    if (!wasValidated || (review && !reviewAsked))
      this.db.recordTaskEvent(task.id, 'validated', review ? 'Tâche validée, relecture à la fin.' : 'Tâche validée.');
  }

  /** [SPEC-PL-4] « Lancer » validates the task. The lot 5 scheduler is what starts its first sub-task. */
  validate(taskId: string, review: boolean): Task {
    const task = this.task(taskId);
    if (task.status === 'done') throw new DecisionError(409, 'Tâche déjà terminée');
    if (task.execution.type !== 'llm') throw new DecisionError(409, 'Une commande se lance sans validation');
    this.db.transaction(() => this.validateTask(task, review));
    return this.task(taskId);
  }

  private takeOverTask(task: Task): void {
    if (this.task(task.id).automation !== 'manual') {
      this.db.updateTask(task.id, { automation: 'manual' });
      this.db.recordTaskEvent(task.id, 'note', 'La tâche sort de l’automatisation : vous vous en chargez.');
    }
    this.store.resolveConfirmations(task.id, TAKE_OVER);
  }

  /** [SPEC-PL-4] « Je m'en charge ». */
  takeOver(taskId: string): Task {
    const task = this.task(taskId);
    this.db.transaction(() => this.takeOverTask(task));
    return this.task(taskId);
  }

  /**
   * [SPEC-PL-4] « Corriger le verdict ». Autonomous: the open questions go and the task is validated. Human: an
   * action « Intervention humaine : <note> » blocks the first sub-task still to do. Prerequisite: the tasks chosen
   * are added as dependencies. The analysis it corrects stays in the history.
   */
  correct(taskId: string, body: unknown): { analysis: TaskAnalysis; task: Task } {
    const task = this.task(taskId);
    const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const verdict = (['autonomous', 'human', 'prerequisite'] as const).find(
      (candidate) => candidate === record.verdict,
    );
    if (verdict === undefined) throw new DecisionError(400, 'verdict attendu : autonomous, human ou prerequisite');
    const note = limited(record.note, 'note', verdict === 'human') ?? '';
    const dependsOn = this.correctionDependencies(task, verdict, record.dependsOn);
    const analysis = this.db.transaction(() => {
      const recorded = this.store.recordCorrection(task.id, verdict, note, dependsOn);
      if (verdict === 'autonomous') {
        this.store.dropOpenQuestions(task.id);
        this.validateTask(task, false);
      } else if (verdict === 'human') {
        const first = this.store.subtasks(task.id).find((s) => s.status === 'todo' || s.status === 'blocked');
        this.store.openAction(task.id, `Intervention humaine : ${note}`, 'Fait', first?.id ?? null);
      } else {
        const merged = [...new Set([...task.dependsOn, ...dependsOn])];
        this.db.updateTask(task.id, { dependsOn: merged });
      }
      return recorded;
    });
    return { analysis, task: this.task(taskId) };
  }

  private correctionDependencies(task: Task, verdict: TaskVerdict, value: unknown): string[] {
    if (verdict !== 'prerequisite') return [];
    if (!Array.isArray(value) || value.length === 0)
      throw new DecisionError(400, 'Choisissez au moins une tâche à attendre (dependsOn)');
    const checked = checkDependencies(
      task,
      [...new Set([...task.dependsOn, ...value])],
      this.db.listTasks(),
      (projectId) => this.db.getProject(projectId)?.name ?? projectId,
    );
    if (!checked.ok) throw new DecisionError(400, checked.message);
    return checked.ids.filter((id) => !task.dependsOn.includes(id));
  }
}
