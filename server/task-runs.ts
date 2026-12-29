import { randomUUID } from 'node:crypto';
import type { CerebroDatabase } from './db.ts';
import { OPEN_RUN_STATUSES, isOpenRun, type TaskRun, type TaskRunStatus } from '../shared/scheduler.ts';
import type { SessionTaskStatus } from '../shared/backlog.ts';
import type { CopyUpdateHold } from '../shared/worktrees.ts';

interface RunRow {
  id: string;
  task_id: string;
  status: TaskRunStatus;
  worktree_id: string | null;
  workspace_path: string | null;
  review: number;
  reason: string | null;
  copy_update: string | null;
  kept_session_id: string | null;
  started_at: number;
  updated_at: number;
  finished_at: number | null;
}

const fromRow = (row: RunRow): TaskRun => ({
  id: row.id,
  taskId: row.task_id,
  status: row.status,
  worktreeId: row.worktree_id,
  workspacePath: row.workspace_path,
  review: row.review === 1,
  reason: row.reason,
  copyUpdate: row.copy_update === null ? null : (JSON.parse(row.copy_update) as CopyUpdateHold),
  keptSessionId: row.kept_session_id,
  startedAt: row.started_at,
  updatedAt: row.updated_at,
  finishedAt: row.finished_at,
});

export type RunChanges = Partial<
  Pick<TaskRun, 'status' | 'worktreeId' | 'workspacePath' | 'review' | 'reason' | 'copyUpdate' | 'keptSessionId'>
>;

/** [SPEC-PL-13] The runs of the tasks the scheduler starts (`task_runs`), and the state of their sub-tasks. */
export class TaskRunStore {
  private readonly db: CerebroDatabase;

  constructor(db: CerebroDatabase) {
    this.db = db;
  }

  get(id: string): TaskRun | null {
    const row = this.db.connection.prepare('SELECT * FROM task_runs WHERE id = ?').get(id) as RunRow | undefined;
    return row === undefined ? null : fromRow(row);
  }

  /** The run of the task that is not over, if any: a task has at most one. */
  open(taskId: string): TaskRun | null {
    const statuses = OPEN_RUN_STATUSES.map(() => '?').join(',');
    const row = this.db.connection
      .prepare(`SELECT * FROM task_runs WHERE task_id = ? AND status IN (${statuses})`)
      .get(taskId, ...OPEN_RUN_STATUSES) as RunRow | undefined;
    return row === undefined ? null : fromRow(row);
  }

  /** Every run, newest first, of one task or of all of them. */
  list(taskId?: string): TaskRun[] {
    const rows = (taskId === undefined
      ? this.db.connection.prepare('SELECT * FROM task_runs ORDER BY started_at DESC, rowid DESC').all()
      : this.db.connection
          .prepare('SELECT * FROM task_runs WHERE task_id = ? ORDER BY started_at DESC, rowid DESC')
          .all(taskId)) as unknown as RunRow[];
    return rows.map(fromRow);
  }

  listOpen(): TaskRun[] {
    return this.list().filter((run) => isOpenRun(run.status));
  }

  /** A run begins `launching`; a second open run for the task is refused by the database. */
  start(taskId: string, review: boolean): TaskRun {
    const now = Date.now();
    const id = randomUUID();
    this.db.connection
      .prepare(
        "INSERT INTO task_runs (id, task_id, status, review, started_at, updated_at) VALUES (?, ?, 'launching', ?, ?, ?)",
      )
      .run(id, taskId, review ? 1 : 0, now, now);
    return this.get(id)!;
  }

  update(id: string, changes: RunChanges): TaskRun {
    const current = this.get(id);
    if (current === null) throw new Error('Exécution introuvable');
    const next = { ...current, ...changes, updatedAt: Date.now() };
    const over = !isOpenRun(next.status);
    this.db.connection
      .prepare(
        `UPDATE task_runs SET status = ?, worktree_id = ?, workspace_path = ?, review = ?, reason = ?,
         copy_update = ?, kept_session_id = ?, updated_at = ?, finished_at = ? WHERE id = ?`,
      )
      .run(
        next.status,
        next.worktreeId,
        next.workspacePath,
        next.review ? 1 : 0,
        next.reason,
        next.copyUpdate === null ? null : JSON.stringify(next.copyUpdate),
        next.keptSessionId,
        next.updatedAt,
        over ? (current.finishedAt ?? next.updatedAt) : null,
        id,
      );
    return this.get(id)!;
  }

  /** The task, rank and state of a sub-task, or null. */
  subtask(
    id: string,
  ): { taskId: string; position: number; title: string; status: SessionTaskStatus; sessionId: string | null } | null {
    const row = this.db.connection
      .prepare('SELECT task_id, position, title, status, session_id FROM task_subtasks WHERE id = ?')
      .get(id) as
      | { task_id: string; position: number; title: string; status: SessionTaskStatus; session_id: string | null }
      | undefined;
    return row === undefined
      ? null
      : {
          taskId: row.task_id,
          position: row.position,
          title: row.title,
          status: row.status,
          sessionId: row.session_id,
        };
  }

  /** Where a sub-task stands, and the session that works on it or the summary it left. */
  setSubtask(
    subtaskId: string,
    fields: { status: SessionTaskStatus; sessionId?: string | null; summary?: string | null },
  ): void {
    const current = this.db.connection
      .prepare('SELECT session_id, summary FROM task_subtasks WHERE id = ?')
      .get(subtaskId) as { session_id: string | null; summary: string | null } | undefined;
    if (current === undefined) throw new Error('Sous-tâche introuvable');
    this.db.connection
      .prepare('UPDATE task_subtasks SET status = ?, session_id = ?, summary = ?, updated_at = ? WHERE id = ?')
      .run(
        fields.status,
        fields.sessionId === undefined ? current.session_id : fields.sessionId,
        fields.summary === undefined ? current.summary : fields.summary,
        Date.now(),
        subtaskId,
      );
  }
}
