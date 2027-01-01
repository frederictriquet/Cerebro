import { createHash, randomUUID } from 'node:crypto';
import {
  actionsDueAfter,
  stepsBefore,
  taskExcerpt,
  type AnalysisResult,
  type AnalysisWaiting,
  type AnalysisStatus,
  type AnalysisTrigger,
  type QuestionDetails,
  type QuestionKind,
  type QuestionOption,
  type QuestionStatus,
  type TaskAnalysis,
  type TaskPrerequisite,
  type TaskQuestion,
  type TaskSubtask,
  type TaskVerdict,
} from '../shared/analysis.ts';
import type { SessionTaskStatus } from '../shared/backlog.ts';
import type { PlannedRequest } from '../shared/launch-message.ts';
import type { Agent, Effort, Task, TaskLaunch } from '../shared/types.ts';
import type { CerebroDatabase } from './db.ts';
import { checkDependencies } from './task-routes.ts';

/** Fingerprint of the text an analysis read: a text that changed meanwhile makes its result obsolete. */
export function taskVersion(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 16);
}

/** Two questions with the same words, whatever their case and spacing, are the same question. */
export function normalizeQuestion(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

interface AnalysisRow {
  id: string;
  task_id: string;
  trigger: AnalysisTrigger;
  status: AnalysisStatus;
  task_version: string | null;
  agent: Agent | null;
  model: string | null;
  effort: Effort | null;
  verdict: TaskVerdict | null;
  confidence: number | null;
  result: string | null;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

interface SubtaskRow {
  id: string;
  task_id: string;
  position: number;
  title: string;
  detail: string;
  done_criterion: string;
  confidence: number | null;
  status: SessionTaskStatus;
  summary: string | null;
  session_id: string | null;
  analysis_id: string | null;
  review_dismissed_at: number | null;
  created_at: number;
  updated_at: number;
}

interface QuestionRow {
  id: string;
  task_id: string;
  kind: QuestionKind;
  text: string;
  options: string;
  status: QuestionStatus;
  answer: string | null;
  note: string | null;
  analysis_id: string | null;
  session_id: string | null;
  created_at: number;
  answered_at: number | null;
  delivered_at: number | null;
  notified_at: number | null;
  details: string | null;
}

const analysisFromRow = (row: AnalysisRow): TaskAnalysis => ({
  id: row.id,
  taskId: row.task_id,
  trigger: row.trigger,
  status: row.status,
  taskVersion: row.task_version,
  agent: row.agent,
  model: row.model,
  effort: row.effort,
  verdict: row.verdict,
  confidence: row.confidence,
  result: row.trigger === 'correction' || row.result === null ? null : (JSON.parse(row.result) as AnalysisResult),
  correction:
    row.trigger === 'correction' && row.result !== null
      ? (JSON.parse(row.result) as { note: string; dependsOn: string[] })
      : null,
  error: row.error,
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

const questionFromRow = (row: QuestionRow): TaskQuestion => ({
  id: row.id,
  taskId: row.task_id,
  kind: row.kind,
  text: row.text,
  options: JSON.parse(row.options) as QuestionOption[],
  status: row.status,
  answer: row.answer,
  note: row.note,
  analysisId: row.analysis_id,
  sessionId: row.session_id,
  createdAt: row.created_at,
  answeredAt: row.answered_at,
  deliveredAt: row.delivered_at,
  notifiedAt: row.notified_at,
  details: row.details === null ? null : (JSON.parse(row.details) as QuestionDetails),
});

/** The settings of the project that decide whether a task asks for its owner's confirmation. */
export interface ConfirmationPolicy {
  threshold: number;
  launch: TaskLaunch;
}

const frenchNumber = (value: number): string => value.toFixed(2).replace('.', ',');

export const CONFIRM_OPTIONS: QuestionOption[] = [
  { label: 'Lancer', detail: 'La tâche est validée : elle part dès qu’une place est libre.', proposed: true },
  {
    label: 'Lancer, relecture à la fin',
    detail: 'La tâche est validée et vous relirez son résultat avant de la clore.',
    proposed: false,
  },
  { label: 'Je m’en charge', detail: 'La tâche sort de l’automatisation : Cerebro n’y touche plus.', proposed: false },
];

/** What `apply` changed, for the caller to announce. */
export interface AppliedAnalysis {
  subtasks: number;
  /** The questions this analysis opened (a question asked again, still open, is not new). */
  questions: TaskQuestion[];
  /** Dependencies proposed and added, and the reasons the others were refused. */
  addedDependencies: string[];
  refusedDependencies: string[];
}

/** [SPEC-PL-13] The rows of the analysis of the tasks: analyses, sub-tasks, questions and prerequisites. */
export class TaskAnalysisStore {
  private readonly db: CerebroDatabase;

  constructor(db: CerebroDatabase) {
    this.db = db;
  }

  private get sql(): CerebroDatabase['connection'] {
    return this.db.connection;
  }

  // Analyses

  get(id: string): TaskAnalysis | null {
    const row = this.sql.prepare('SELECT * FROM task_analyses WHERE id = ?').get(id) as unknown as
      AnalysisRow | undefined;
    return row === undefined ? null : analysisFromRow(row);
  }

  /** Oldest first. */
  list(taskId: string): TaskAnalysis[] {
    return (
      this.sql
        .prepare('SELECT * FROM task_analyses WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
        .all(taskId) as unknown as AnalysisRow[]
    ).map(analysisFromRow);
  }

  /** Puts a task in the queue; null when it is already there (one queued analysis per task). */
  enqueue(taskId: string, trigger: AnalysisTrigger): TaskAnalysis | null {
    const id = randomUUID();
    const result = this.sql
      .prepare(
        `INSERT OR IGNORE INTO task_analyses (id, task_id, "trigger", status, created_at) VALUES (?, ?, ?, 'queued', ?)`,
      )
      .run(id, taskId, trigger, Date.now());
    return Number(result.changes) === 0 ? null : this.get(id);
  }

  /**
   * The oldest analysis to run. A project in pause holds its automatic analyses until it resumes (they stay queued);
   * the ones its owner asked for run anyway.
   */
  next(): TaskAnalysis | null {
    const row = this.sql
      .prepare(
        `SELECT a.* FROM task_analyses a
         JOIN tasks t ON t.id = a.task_id
         JOIN projects p ON p.id = t.project_id
         WHERE a.status = 'queued' AND (p.paused = 0 OR a."trigger" IN ('manual', 'bulk', 'correction'))
         ORDER BY a.created_at ASC, a.rowid ASC LIMIT 1`,
      )
      .get() as unknown as AnalysisRow | undefined;
    return row === undefined ? null : analysisFromRow(row);
  }

  /**
   * [SPEC-PL-2] Says why the queued analyses do not start (null: nothing holds them). Only the ones `next()` could take
   * carry it: an analysis held by a project in pause waits for that. Returns the tasks whose line changed.
   */
  setWaiting(waiting: AnalysisWaiting | null): string[] {
    const stored = waiting === null ? null : JSON.stringify(waiting);
    const rows = this.sql
      .prepare(
        `SELECT a.id, a.task_id, a.waiting, (p.paused = 0 OR a."trigger" IN ('manual', 'bulk', 'correction')) AS takable
         FROM task_analyses a
         JOIN tasks t ON t.id = a.task_id
         JOIN projects p ON p.id = t.project_id
         WHERE a.status = 'queued'`,
      )
      .all() as unknown as { id: string; task_id: string; waiting: string | null; takable: number }[];
    const changed: string[] = [];
    for (const row of rows) {
      const wanted = row.takable === 1 ? stored : null;
      if (row.waiting === wanted) continue;
      this.sql.prepare('UPDATE task_analyses SET waiting = ? WHERE id = ?').run(wanted, row.id);
      changed.push(row.task_id);
    }
    return changed;
  }

  start(id: string, fields: { version: string; agent: Agent; model: string | null; effort: Effort | null }): void {
    this.sql
      .prepare(
        `UPDATE task_analyses SET status = 'running', waiting = NULL, task_version = ?, agent = ?, model = ?, effort = ?,
           started_at = ?
         WHERE id = ?`,
      )
      .run(fields.version, fields.agent, fields.model, fields.effort, Date.now(), id);
  }

  /** Ends an analysis without a result: failed (with its message), obsolete, or interrupted. */
  close(id: string, status: 'failed' | 'obsolete' | 'interrupted', error: string | null): void {
    this.sql
      .prepare('UPDATE task_analyses SET status = ?, error = ?, finished_at = ? WHERE id = ?')
      .run(status, error, Date.now(), id);
  }

  /**
   * [SPEC-PL-14] An analysis `running` when the server stopped is `interrupted` and replayed through a new one with
   * the same trigger: it changes nothing outside the database, so replaying it is safe. Only these are replayed: a
   * restart never analyzes a task that no analysis was waiting for.
   */
  recoverInterrupted(): number {
    const rows = this.sql
      .prepare(`SELECT id, task_id, "trigger" FROM task_analyses WHERE status = 'running'`)
      .all() as unknown as { id: string; task_id: string; trigger: AnalysisTrigger }[];
    for (const row of rows) {
      this.close(row.id, 'interrupted', 'Interrompue par un redémarrage');
      this.enqueue(row.task_id, row.trigger);
    }
    return rows.length;
  }

  /** A task of another project that was handed this one's work: the copy is analyzed there, not the source. */
  isDelegated(taskId: string): boolean {
    return this.sql.prepare('SELECT 1 FROM tasks WHERE origin_task_id = ? LIMIT 1').get(taskId) !== undefined;
  }

  /** The open tasks of the project that no analysis ever looked at ([SPEC-PL-2], « Analyser les N tâches »). */
  neverAnalyzed(projectId: string): Task[] {
    const rows = this.sql
      .prepare(
        `SELECT t.id FROM tasks t WHERE t.project_id = ?
         AND NOT EXISTS (SELECT 1 FROM task_analyses a WHERE a.task_id = t.id)
         ORDER BY t.created_at ASC, t.rowid ASC`,
      )
      .all(projectId) as unknown as { id: string }[];
    return rows.map((row) => this.db.getTask(row.id)).filter((task): task is Task => task !== null);
  }

  // Sub-tasks and questions

  subtasks(taskId: string): TaskSubtask[] {
    const prerequisites = new Map<string, TaskPrerequisite[]>();
    for (const row of this.sql
      .prepare(
        `SELECT p.subtask_id, p.kind, p.ref FROM subtask_prerequisites p
         JOIN task_subtasks s ON s.id = p.subtask_id WHERE s.task_id = ? ORDER BY p.rowid`,
      )
      .all(taskId) as unknown as { subtask_id: string; kind: 'question' | 'subtask'; ref: string }[])
      prerequisites.set(row.subtask_id, [
        ...(prerequisites.get(row.subtask_id) ?? []),
        { kind: row.kind, ref: row.ref },
      ]);
    return (
      this.sql
        .prepare('SELECT * FROM task_subtasks WHERE task_id = ? ORDER BY position ASC')
        .all(taskId) as unknown as SubtaskRow[]
    ).map((row) => ({
      id: row.id,
      taskId: row.task_id,
      position: row.position,
      title: row.title,
      detail: row.detail,
      doneCriterion: row.done_criterion,
      confidence: row.confidence,
      status: row.status,
      summary: row.summary,
      sessionId: row.session_id,
      analysisId: row.analysis_id,
      reviewDismissedAt: row.review_dismissed_at,
      prerequisites: prerequisites.get(row.id) ?? [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  getQuestion(id: string): TaskQuestion | null {
    return this.question(id);
  }

  /** [SPEC-PL-3] The answer lifts the prerequisite at once: a question that is not `open` blocks nothing. */
  markAnswered(id: string, answer: string, note: string | null): void {
    this.sql
      .prepare(`UPDATE task_questions SET status = 'answered', answer = ?, note = ?, answered_at = ? WHERE id = ?`)
      .run(answer, note, Date.now(), id);
  }

  /** [SPEC-PL-3] The open actions that other sub-tasks come before, and the ones the end of `subtaskId` brings. */
  plannedRequests(taskId: string, subtaskId: string): PlannedRequest[] {
    const subtasks = this.subtasks(taskId);
    const openQuestions = this.questions(taskId).filter((question) => question.status === 'open');
    const prerequisites = subtasks.flatMap((subtask) =>
      subtask.prerequisites.map((prerequisite) => ({ subtaskId: subtask.id, ...prerequisite })),
    );
    const input = { subtasks, prerequisites, openQuestions };
    const due = new Set(actionsDueAfter(input, subtaskId));
    return openQuestions
      .filter((question) => stepsBefore(input, question).length > 0)
      .map(({ id, text }) => ({ id, text, due: due.has(id) }));
  }

  /**
   * [SPEC-PL-3] An action rewritten once what it speaks of exists. It is asked from now on: an answer given before is not
   * an answer to it, and what was explained of the old text goes.
   */
  rewriteAction(id: string, text: string): void {
    this.sql
      .prepare('UPDATE task_questions SET text = ?, created_at = ?, details = NULL WHERE id = ?')
      .run(text, Date.now(), id);
  }

  /** [SPEC-PL-3] « Demander des détails »: the state of the request and what was explained. */
  setDetails(id: string, details: QuestionDetails): void {
    this.sql.prepare('UPDATE task_questions SET details = ? WHERE id = ?').run(JSON.stringify(details), id);
  }

  /** The questions whose details an agent was looking for. */
  detailsRunning(): TaskQuestion[] {
    return (
      this.sql
        .prepare(`SELECT * FROM task_questions WHERE json_extract(details, '$.status') = 'running'`)
        .all() as unknown as QuestionRow[]
    ).map(questionFromRow);
  }

  /** [SPEC-SL-3] The questions a direct message told the owner about: they are not told again. */
  markQuestionsNotified(ids: readonly string[], at: number): void {
    const mark = this.sql.prepare('UPDATE task_questions SET notified_at = ? WHERE id = ? AND notified_at IS NULL');
    for (const id of ids) mark.run(at, id);
  }

  /**
   * [SPEC-PL-9] A question a sub-task session asked with `cerebro-notify --ask`. A session asks one at a time: the one it
   * asked before is dropped.
   */
  openSessionQuestion(taskId: string, sessionId: string, text: string): TaskQuestion {
    const id = randomUUID();
    this.db.transaction(() => {
      this.sql
        .prepare(
          `UPDATE task_questions SET status = 'dropped' WHERE kind = 'session' AND status = 'open' AND session_id = ?`,
        )
        .run(sessionId);
      this.sql
        .prepare(
          `INSERT INTO task_questions (id, task_id, kind, text, options, status, session_id, created_at)
           VALUES (?, ?, 'session', ?, '[]', 'open', ?, ?)`,
        )
        .run(id, taskId, text, sessionId, Date.now());
    });
    return this.question(id) as TaskQuestion;
  }

  /** The answers the owner gave that nobody typed into their session yet, the oldest first. */
  answersToType(): TaskQuestion[] {
    const rows = this.sql
      .prepare(
        `SELECT id FROM task_questions
         WHERE kind = 'session' AND status = 'answered' AND answer IS NOT NULL AND delivered_at IS NULL
         ORDER BY answered_at ASC, rowid ASC`,
      )
      .all() as unknown as { id: string }[];
    return rows.map((row) => this.question(row.id) as TaskQuestion);
  }

  /** Taken before the answer is typed, so that the prompt it causes is not taken for a hand-typed one. */
  claimDelivery(id: string): boolean {
    return (
      Number(
        this.sql
          .prepare(`UPDATE task_questions SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL`)
          .run(Date.now(), id).changes,
      ) > 0
    );
  }

  releaseDelivery(id: string): void {
    this.sql.prepare(`UPDATE task_questions SET delivered_at = NULL WHERE id = ?`).run(id);
  }

  /**
   * [SPEC-PL-9] A prompt typed by hand in the session answers its open question, without a text, and cancels the answer
   * that was waiting to be typed. Returns the tasks it touched.
   */
  settleByHand(sessionId: string): string[] {
    const now = Date.now();
    const rows = this.sql
      .prepare(
        `SELECT id, task_id FROM task_questions
         WHERE kind = 'session' AND session_id = ? AND (status = 'open' OR (status = 'answered' AND delivered_at IS NULL))`,
      )
      .all(sessionId) as unknown as { id: string; task_id: string }[];
    const settle = this.sql.prepare(
      `UPDATE task_questions SET status = 'answered', answered_at = COALESCE(answered_at, ?), delivered_at = ? WHERE id = ?`,
    );
    for (const row of rows) settle.run(now, now, row.id);
    return [...new Set(rows.map((row) => row.task_id))];
  }

  /** The confirmations still open on a task are answered by the owner's gesture (launch, take over). */
  resolveConfirmations(taskId: string, answer: string): void {
    this.sql
      .prepare(
        `UPDATE task_questions SET status = 'answered', answer = ?, answered_at = ?
         WHERE task_id = ? AND kind = 'confirm' AND status = 'open'`,
      )
      .run(answer, Date.now(), taskId);
  }

  dropOpenQuestions(taskId: string): void {
    this.sql.prepare(`UPDATE task_questions SET status = 'dropped' WHERE task_id = ? AND status = 'open'`).run(taskId);
  }

  /** An action asked of the owner, waited for by `subtaskId` when given (else by the whole task). */
  openAction(taskId: string, text: string, label: string, subtaskId: string | null): TaskQuestion {
    const id = randomUUID();
    this.sql
      .prepare(
        `INSERT INTO task_questions (id, task_id, kind, text, options, status, created_at)
         VALUES (?, ?, 'action', ?, ?, 'open', ?)`,
      )
      .run(id, taskId, text, JSON.stringify([{ label, detail: '', proposed: true }]), Date.now());
    if (subtaskId !== null)
      this.sql
        .prepare(`INSERT INTO subtask_prerequisites (subtask_id, kind, ref) VALUES (?, 'question', ?)`)
        .run(subtaskId, id);
    return this.question(id) as TaskQuestion;
  }

  /** [SPEC-PL-4] The correction of the verdict is an analysis of its own; the original one stays in the history. */
  recordCorrection(taskId: string, verdict: TaskVerdict, note: string, dependsOn: string[]): TaskAnalysis {
    const id = randomUUID();
    const now = Date.now();
    this.sql
      .prepare(
        `INSERT INTO task_analyses (id, task_id, "trigger", status, verdict, result, created_at, started_at, finished_at)
         VALUES (?, ?, 'correction', 'done', ?, ?, ?, ?, ?)`,
      )
      .run(id, taskId, verdict, JSON.stringify({ note, dependsOn }), now, now, now);
    return this.get(id) as TaskAnalysis;
  }

  /** Oldest first. */
  questions(taskId: string): TaskQuestion[] {
    return (
      this.sql
        .prepare('SELECT * FROM task_questions WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
        .all(taskId) as unknown as QuestionRow[]
    ).map(questionFromRow);
  }

  // Applying a result

  /**
   * [SPEC-PL-2] Writes the result of an analysis in one transaction: the sub-tasks that are not finished nor under way
   * are replaced; a question already answered keeps its answer, one the agent no longer asks is dropped; the
   * dependencies proposed go through the usual validation and the refused ones are noted in the history.
   */
  apply(task: Task, analysis: TaskAnalysis, result: AnalysisResult, policy: ConfirmationPolicy): AppliedAnalysis {
    return this.db.transaction(() => {
      const now = Date.now();
      const sql = this.sql;
      // Sub-tasks. A splitting the owner edited by hand is kept ([SPEC-PL-10]): the analysis brings its questions and
      // its dependencies only, and what it says blocks a sub-task blocks every sub-task that remains.
      const edited = task.subtasksEditedAt !== null;
      if (!edited)
        sql.prepare(`DELETE FROM task_subtasks WHERE task_id = ? AND status IN ('todo', 'blocked')`).run(task.id);
      // A sub-task that stays may have waited for one that is gone.
      sql
        .prepare(
          `DELETE FROM subtask_prerequisites WHERE kind = 'subtask' AND ref NOT IN (SELECT id FROM task_subtasks)`,
        )
        .run();
      const kept = Number(
        (
          sql
            .prepare('SELECT COALESCE(MAX(position), 0) AS last FROM task_subtasks WHERE task_id = ?')
            .get(task.id) as { last: number }
        ).last,
      );
      const subtaskIds = new Map<string, string>();
      const remainingRows = edited
        ? (sql
            .prepare(`SELECT id, confidence FROM task_subtasks WHERE task_id = ? AND status IN ('todo', 'blocked')`)
            .all(task.id) as unknown as { id: string; confidence: number | null }[])
        : [];
      const idsOf = (key: string): string[] =>
        edited ? remainingRows.map((row) => row.id) : [subtaskIds.get(key) as string];
      (edited ? [] : result.subtasks).forEach((subtask, index) => {
        const id = randomUUID();
        subtaskIds.set(subtask.key, id);
        sql
          .prepare(
            `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, analysis_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?)`,
          )
          .run(
            id,
            task.id,
            kept + index + 1,
            subtask.title,
            subtask.detail,
            subtask.doneCriterion,
            subtask.confidence,
            analysis.id,
            now,
            now,
          );
      });
      // Questions.
      const existing = this.questions(task.id);
      const matched = new Set<string>();
      const opened: TaskQuestion[] = [];
      const questionIds = new Map<string, string>();
      for (const question of result.questions) {
        const wanted = normalizeQuestion(question.text);
        const same =
          existing.find(
            (q) =>
              q.kind !== 'confirm' &&
              q.kind !== 'session' &&
              q.status === 'answered' &&
              normalizeQuestion(q.text) === wanted,
          ) ??
          existing.find(
            (q) =>
              q.kind !== 'confirm' &&
              q.kind !== 'session' &&
              q.status === 'open' &&
              normalizeQuestion(q.text) === wanted,
          );
        if (same !== undefined) {
          matched.add(same.id);
          questionIds.set(question.key, same.id);
          continue;
        }
        const id = randomUUID();
        questionIds.set(question.key, id);
        sql
          .prepare(
            `INSERT INTO task_questions (id, task_id, kind, text, options, status, analysis_id, created_at)
             VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
          )
          .run(id, task.id, question.kind, question.text, JSON.stringify(question.options), analysis.id, now);
        opened.push(this.question(id) as TaskQuestion);
      }
      for (const question of existing)
        if (
          question.status === 'open' &&
          (question.kind === 'question' || question.kind === 'action') &&
          !matched.has(question.id)
        )
          sql.prepare(`UPDATE task_questions SET status = 'dropped' WHERE id = ?`).run(question.id);
      // Prerequisites: both ends of a question's link to its sub-tasks count.
      const addPrerequisite = sql.prepare(
        'INSERT OR IGNORE INTO subtask_prerequisites (subtask_id, kind, ref) VALUES (?, ?, ?)',
      );
      for (const subtask of result.subtasks)
        for (const id of idsOf(subtask.key)) {
          if (!edited)
            for (const key of subtask.after) addPrerequisite.run(id, 'subtask', subtaskIds.get(key) as string);
          for (const key of subtask.questions) addPrerequisite.run(id, 'question', questionIds.get(key) as string);
        }
      for (const question of result.questions)
        for (const key of question.blocks)
          for (const id of idsOf(key)) addPrerequisite.run(id, 'question', questionIds.get(question.key) as string);
      // The confirmation Cerebro asks for itself: under the threshold, or for every task when the project waits for
      // its owner's validation. One at most is open; it blocks the sub-tasks it concerns, and goes when it is useless.
      const fresh = this.db.getTask(task.id) as Task;
      // Sub-tasks written by the owner have no confidence: their own word, taken as sure.
      const concerned = (
        edited
          ? remainingRows.map((row) => ({ id: row.id, confidence: row.confidence ?? 1 }))
          : result.subtasks.map((subtask) => ({
              id: subtaskIds.get(subtask.key) as string,
              confidence: subtask.confidence,
            }))
      ).filter((subtask) => policy.launch === 'validated' || subtask.confidence < policy.threshold);
      const openConfirm = existing.find((q) => q.kind === 'confirm' && q.status === 'open');
      if (fresh.validatedAt !== null || concerned.length === 0) {
        if (openConfirm !== undefined)
          sql.prepare(`UPDATE task_questions SET status = 'dropped' WHERE id = ?`).run(openConfirm.id);
      } else {
        const lowest = Math.min(...concerned.map((subtask) => subtask.confidence));
        const text =
          policy.launch === 'validated'
            ? 'Lancer cette tâche ?'
            : `Confiance de ${frenchNumber(lowest)}, sous le seuil de ${frenchNumber(policy.threshold)} : lancer sans relecture ?`;
        let confirmId: string;
        if (openConfirm === undefined) {
          confirmId = randomUUID();
          sql
            .prepare(
              `INSERT INTO task_questions (id, task_id, kind, text, options, status, analysis_id, created_at)
               VALUES (?, ?, 'confirm', ?, ?, 'open', ?, ?)`,
            )
            .run(confirmId, task.id, text, JSON.stringify(CONFIRM_OPTIONS), analysis.id, now);
          opened.push(this.question(confirmId) as TaskQuestion);
        } else {
          confirmId = openConfirm.id;
          // What was explained speaks of the analysis before this one: another confidence makes it wrong.
          if (text !== openConfirm.text && openConfirm.details?.status !== 'running')
            sql.prepare('UPDATE task_questions SET details = NULL WHERE id = ?').run(confirmId);
          sql.prepare('UPDATE task_questions SET text = ? WHERE id = ?').run(text, confirmId);
        }
        for (const subtask of concerned) addPrerequisite.run(subtask.id, 'question', confirmId);
      }
      // Dependencies.
      const { added, refused } = this.applyDependencies(task, result.dependsOn);
      // The analysis itself.
      sql
        .prepare(
          `UPDATE task_analyses SET status = 'done', verdict = ?, confidence = ?, result = ?, error = NULL, finished_at = ? WHERE id = ?`,
        )
        .run(result.verdict, result.confidence, JSON.stringify(result), now, analysis.id);
      return {
        subtasks: edited ? remainingRows.length : result.subtasks.length,
        questions: opened,
        addedDependencies: added,
        refusedDependencies: refused,
      };
    });
  }

  private question(id: string): TaskQuestion | null {
    const row = this.sql.prepare('SELECT * FROM task_questions WHERE id = ?').get(id) as unknown as
      QuestionRow | undefined;
    return row === undefined ? null : questionFromRow(row);
  }

  /** The dependencies of an analysis, checked like any other: an open task of the project, no cycle. */
  private applyDependencies(task: Task, proposed: string[]): { added: string[]; refused: string[] } {
    const current = this.db.getTask(task.id) as Task;
    const machine = this.db.listTasks();
    const byId = new Map(machine.map((t) => [t.id, t]));
    const projectName = (id: string): string => this.db.getProject(id)?.name ?? id;
    const accepted = [...current.dependsOn];
    const added: string[] = [];
    const refused: string[] = [];
    for (const id of new Set(proposed)) {
      if (accepted.includes(id)) continue;
      const target = byId.get(id);
      const named = target === undefined ? id : `« ${taskExcerpt(target.text)} »`;
      let reason: string | null = null;
      if (target === undefined || target.projectId !== task.projectId)
        reason = 'cette tâche n’est pas une tâche ouverte du projet';
      else if (target.status === 'done') reason = 'cette tâche est déjà terminée';
      else {
        const checked = checkDependencies({ ...current, dependsOn: accepted }, [...accepted, id], machine, projectName);
        if (!checked.ok) reason = checked.message.charAt(0).toLowerCase() + checked.message.slice(1);
      }
      if (reason === null) {
        accepted.push(id);
        added.push(id);
      } else {
        refused.push(id);
        this.db.recordTaskEvent(
          task.id,
          'dependency-refused',
          `Dépendance proposée vers ${named} refusée : ${reason}.`,
        );
      }
    }
    if (added.length > 0) this.db.updateTask(task.id, { dependsOn: accepted });
    return { added, refused };
  }
}
