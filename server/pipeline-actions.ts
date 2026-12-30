import { randomUUID } from 'node:crypto';
import type { CerebroDatabase } from './db.ts';
import type { Scheduler } from './scheduler.ts';

/** A refused gesture of the Pipeline screen: `status` is the HTTP code the route answers with. */
export class PipelineError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_SUBTASKS = 30;
const MAX_TITLE = 200;
const MAX_TEXT = 2000;

/**
 * [SPEC-PL-6] Dragging a card in front of another one freezes the order shown up to this place and puts the card there:
 * the cards that lead it get ranks 1, 2, … and so does it. `before: null` puts it at the end. The ranks that were given
 * further down follow after it, in their order.
 */
export async function moveInQueue(
  db: CerebroDatabase,
  scheduler: Scheduler,
  taskId: string,
  before: string | null,
): Promise<string[]> {
  const items = (await scheduler.plan()).items;
  const order: string[] = [];
  for (const item of items) if (!order.includes(item.taskId)) order.push(item.taskId);
  if (!order.includes(taskId)) throw new PipelineError(409, 'Cette tâche n’est pas dans la file.');
  if (before !== null && !order.includes(before))
    throw new PipelineError(409, 'La tâche visée n’est pas dans la file.');
  const rest = order.filter((id) => id !== taskId);
  const at = before === null ? rest.length : rest.indexOf(before);
  const next = [...rest.slice(0, at), taskId, ...rest.slice(at)];
  db.transaction(() => {
    next.forEach((id, index) => {
      const task = db.getTask(id);
      if (task === null) return;
      if (index <= at || task.queueRank !== null) db.updateTask(id, { queueRank: index + 1 });
    });
  });
  return next;
}

/**
 * « Tout classer » ([SPEC-PL-7]): the optional reviews of these sub-tasks are set aside together. One set aside or gone
 * meanwhile is what was asked for: it is passed over. Returns how many were set aside.
 */
export function dismissReviews(db: CerebroDatabase, body: unknown): number {
  const ids = typeof body === 'object' && body !== null ? (body as { ids?: unknown }).ids : undefined;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string'))
    throw new PipelineError(400, 'ids doit être une liste de sous-tâches');
  const now = Date.now();
  return db.transaction(() => {
    const dismiss = db.connection.prepare(
      "UPDATE task_subtasks SET review_dismissed_at = ? WHERE id = ? AND status = 'done' AND review_dismissed_at IS NULL",
    );
    return ids.reduce<number>((count, id) => count + Number(dismiss.run(now, id as string).changes), 0);
  });
}

/** « Classer » ([SPEC-PL-7]): the optional review of a finished sub-task is set aside. */
export function dismissReview(db: CerebroDatabase, subtaskId: string): void {
  const row = db.connection
    .prepare('SELECT status, review_dismissed_at FROM task_subtasks WHERE id = ?')
    .get(subtaskId) as { status: string; review_dismissed_at: number | null } | undefined;
  if (row === undefined) throw new PipelineError(404, 'Sous-tâche introuvable');
  if (row.status !== 'done' || row.review_dismissed_at !== null)
    throw new PipelineError(409, 'Cette sous-tâche n’a pas de relecture à classer.');
  db.connection.prepare('UPDATE task_subtasks SET review_dismissed_at = ? WHERE id = ?').run(Date.now(), subtaskId);
}

export interface SubtaskEdit {
  id: string | null;
  title: string;
  detail: string;
  doneCriterion: string;
}

function text(value: unknown, field: string, max: number, required: boolean): string {
  const trimmed = typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : null;
  if (trimmed === null) throw new PipelineError(400, `${field} doit être un texte`);
  if (required && trimmed === '') throw new PipelineError(400, `${field} est requis`);
  if (trimmed.length > max) throw new PipelineError(400, `${field} dépasse ${max} caractères`);
  return trimmed;
}

export function parseSubtaskEdits(body: unknown): SubtaskEdit[] {
  const list = typeof body === 'object' && body !== null ? (body as { subtasks?: unknown }).subtasks : undefined;
  if (!Array.isArray(list)) throw new PipelineError(400, 'subtasks doit être une liste');
  if (list.length > MAX_SUBTASKS) throw new PipelineError(400, `Au plus ${MAX_SUBTASKS} sous-tâches`);
  const seen = new Set<string>();
  return list.map((entry, index) => {
    const record = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    const id = record.id === undefined || record.id === null ? null : record.id;
    if (id !== null && typeof id !== 'string')
      throw new PipelineError(400, `La sous-tâche ${index + 1} a un id invalide`);
    if (id !== null) {
      if (seen.has(id)) throw new PipelineError(400, `La sous-tâche ${id} figure deux fois`);
      seen.add(id);
    }
    return {
      id,
      title: text(record.title, `Le titre de la sous-tâche ${index + 1}`, MAX_TITLE, true),
      detail: text(record.detail, `Le détail de la sous-tâche ${index + 1}`, MAX_TEXT, false),
      doneCriterion: text(record.doneCriterion, `Le critère de fin de la sous-tâche ${index + 1}`, MAX_TEXT, false),
    };
  });
}

/**
 * [SPEC-PL-10] « Modifier » the sub-tasks still to do (`todo`, `blocked`): titles, details, criteria, order, additions;
 * the ones left out are cancelled. A sub-task that started meanwhile refuses the edit (409). The splitting is then the
 * owner's: later analyses leave it alone. What the owner writes is taken as sure (confidence 1).
 */
export function editSubtasks(db: CerebroDatabase, taskId: string, edits: SubtaskEdit[]): void {
  if (db.getTask(taskId) === null) throw new PipelineError(404, 'Tâche introuvable');
  db.transaction(() => {
    const sql = db.connection;
    const rows = sql
      .prepare('SELECT id, position, status FROM task_subtasks WHERE task_id = ?')
      .all(taskId) as unknown as { id: string; position: number; status: string }[];
    const editable = new Map(rows.filter((r) => r.status === 'todo' || r.status === 'blocked').map((r) => [r.id, r]));
    const known = new Set(rows.map((r) => r.id));
    for (const edit of edits) {
      if (edit.id === null) continue;
      if (!known.has(edit.id)) throw new PipelineError(404, `Sous-tâche ${edit.id} introuvable dans cette tâche`);
      if (!editable.has(edit.id))
        throw new PipelineError(409, 'Une sous-tâche visée est déjà partie : relis le découpage et recommence.');
    }
    const kept = rows.filter((row) => !editable.has(row.id));
    const base = kept.reduce((last, row) => Math.max(last, row.position), 0);
    const kept_ids = new Set(edits.flatMap((edit) => (edit.id === null ? [] : [edit.id])));
    const dropped = [...editable.keys()].filter((id) => !kept_ids.has(id));
    // Two phases: the positions are unique per task.
    for (const id of editable.keys())
      sql.prepare('UPDATE task_subtasks SET position = position + 1000000 WHERE id = ?').run(id);
    const now = Date.now();
    let position = base;
    for (const edit of edits) {
      position++;
      if (edit.id !== null)
        sql
          .prepare(
            `UPDATE task_subtasks SET position = ?, title = ?, detail = ?, done_criterion = ?, confidence = 1, updated_at = ? WHERE id = ?`,
          )
          .run(position, edit.title, edit.detail, edit.doneCriterion, now, edit.id);
      else
        sql
          .prepare(
            `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, 'todo', ?, ?)`,
          )
          .run(randomUUID(), taskId, position, edit.title, edit.detail, edit.doneCriterion, now, now);
    }
    for (const id of dropped) {
      position++;
      sql
        .prepare(`UPDATE task_subtasks SET position = ?, status = 'cancelled', updated_at = ? WHERE id = ?`)
        .run(position, now, id);
      sql.prepare(`DELETE FROM subtask_prerequisites WHERE kind = 'subtask' AND ref = ?`).run(id);
      sql.prepare(`DELETE FROM subtask_prerequisites WHERE subtask_id = ?`).run(id);
    }
    db.updateTask(taskId, { subtasksEditedAt: now });
    db.recordTaskEvent(taskId, 'note', 'Découpage modifié à la main : les analyses suivantes le gardent.');
  });
}
