import { randomUUID } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import { parseRecurrence } from '../shared/recurrence.ts';
import {
  GOING_RUN_STATUSES,
  MOVABLE_STATUSES,
  parseExecution,
  parseGuards,
  runOverlaps,
  type ItemHistory,
  type ScheduledItem,
  type ScheduledItemInput,
  type ScheduledItemPatch,
  type ScheduledKind,
  type ScheduledRun,
  type ScheduledRunStatus,
} from '../shared/scheduled.ts';
import type { CerebroDatabase } from './db.ts';

interface ItemRow {
  id: string;
  kind: ScheduledKind;
  project_id: string | null;
  task_id: string | null;
  epic_id: string | null;
  title: string;
  instructions: string;
  recurrence: string;
  execution: string;
  guards: string;
  max_minutes: number | null;
  enabled: number;
  created_at: number;
  updated_at: number;
}

interface RunRow {
  id: string;
  item_id: string;
  due_at: number;
  original_due_at: number | null;
  status: ScheduledRunStatus;
  reason: string | null;
  session_id: string | null;
  task_run_id: string | null;
  started_at: number | null;
  finished_at: number | null;
  summary: string | null;
}

function readJson<T>(
  text: string,
  parse: (raw: unknown) => T | { error: string },
  label: string,
): T | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: `${label} : JSON illisible` };
  }
  return parse(raw);
}

/** [SPEC-AG-8] A row that no longer reads is returned with the reason, not thrown: the agenda lists it and goes on. */
function itemFromRow(row: ItemRow): ScheduledItem {
  const base = {
    id: row.id,
    kind: row.kind,
    projectId: row.project_id,
    taskId: row.task_id,
    epicId: row.epic_id,
    title: row.title,
    instructions: row.instructions,
    maxMinutes: row.max_minutes,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  const recurrence = readJson(row.recurrence, parseRecurrence, 'Récurrence');
  if ('error' in recurrence)
    return { ...base, problem: recurrence.error, recurrence: null, execution: null, guards: null };
  const execution = readJson(row.execution, parseExecution, 'Exécution');
  if ('error' in execution)
    return { ...base, problem: execution.error, recurrence: null, execution: null, guards: null };
  const guards = readJson(row.guards, parseGuards, 'Garde-fous');
  if ('error' in guards) return { ...base, problem: guards.error, recurrence: null, execution: null, guards: null };
  return { ...base, problem: null, recurrence, execution, guards };
}

function runFromRow(row: RunRow): ScheduledRun {
  return {
    id: row.id,
    itemId: row.item_id,
    dueAt: row.due_at,
    originalDueAt: row.original_due_at,
    status: row.status,
    reason: row.reason,
    sessionId: row.session_id,
    taskRunId: row.task_run_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    summary: row.summary,
  };
}

export interface NewRun {
  itemId: string;
  dueAt: number;
  /** The time the recurrence gave; null for « Lancer maintenant ». */
  originalDueAt: number | null;
  status: ScheduledRunStatus;
  reason?: string | null;
  /** A run that is written already over (an occurrence that did not run). */
  finishedAt?: number | null;
}

export type RunPatch = Partial<
  Pick<ScheduledRun, 'dueAt' | 'status' | 'reason' | 'sessionId' | 'taskRunId' | 'startedAt' | 'finishedAt' | 'summary'>
>;

const RUN_COLUMN: Record<keyof RunPatch, string> = {
  dueAt: 'due_at',
  status: 'status',
  reason: 'reason',
  sessionId: 'session_id',
  taskRunId: 'task_run_id',
  startedAt: 'started_at',
  finishedAt: 'finished_at',
  summary: 'summary',
};

/** [SPEC-AG-8] The scheduled items and their runs, on the tables `CerebroDatabase.migrateAgenda` creates. */
export class ScheduledStore {
  private readonly db: CerebroDatabase;

  constructor(db: CerebroDatabase) {
    this.db = db;
  }

  private get sql(): CerebroDatabase['connection'] {
    return this.db.connection;
  }

  // Items

  listItems(): ScheduledItem[] {
    const rows = this.sql
      .prepare('SELECT * FROM scheduled_items ORDER BY created_at, rowid')
      .all() as unknown as ItemRow[];
    return rows.map(itemFromRow);
  }

  getItem(id: string): ScheduledItem | null {
    const row = this.sql.prepare('SELECT * FROM scheduled_items WHERE id = ?').get(id) as unknown as
      ItemRow | undefined;
    return row === undefined ? null : itemFromRow(row);
  }

  /** A task or an epic has one item at most: it changes hour instead of being planned twice. */
  itemOfTask(taskId: string): ScheduledItem | null {
    const row = this.sql.prepare('SELECT * FROM scheduled_items WHERE task_id = ?').get(taskId) as unknown as
      ItemRow | undefined;
    return row === undefined ? null : itemFromRow(row);
  }

  itemOfEpic(epicId: string): ScheduledItem | null {
    const row = this.sql.prepare('SELECT * FROM scheduled_items WHERE epic_id = ?').get(epicId) as unknown as
      ItemRow | undefined;
    return row === undefined ? null : itemFromRow(row);
  }

  createItem(input: ScheduledItemInput, now = Date.now()): ScheduledItem {
    const id = randomUUID();
    this.sql
      .prepare(
        `INSERT INTO scheduled_items (id, kind, project_id, task_id, epic_id, title, instructions, recurrence, execution,
        guards, max_minutes, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.kind,
        input.projectId,
        input.taskId,
        input.epicId,
        input.title,
        input.instructions,
        JSON.stringify(input.recurrence),
        JSON.stringify(input.execution),
        JSON.stringify(input.guards),
        input.maxMinutes,
        input.enabled ? 1 : 0,
        now,
        now,
      );
    const created = this.getItem(id);
    if (created === null) throw new Error(`Élément planifié ${id} introuvable après sa création`);
    return created;
  }

  updateItem(id: string, patch: ScheduledItemPatch, now = Date.now()): ScheduledItem | null {
    const sets: string[] = [];
    const values: SQLInputValue[] = [];
    const set = (column: string, value: SQLInputValue): void => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (patch.projectId !== undefined) set('project_id', patch.projectId);
    if (patch.title !== undefined) set('title', patch.title);
    if (patch.instructions !== undefined) set('instructions', patch.instructions);
    if (patch.recurrence !== undefined) set('recurrence', JSON.stringify(patch.recurrence));
    if (patch.maxMinutes !== undefined) set('max_minutes', patch.maxMinutes);
    if (patch.execution !== undefined) set('execution', JSON.stringify(patch.execution));
    if (patch.guards !== undefined) set('guards', JSON.stringify(patch.guards));
    if (patch.enabled !== undefined) set('enabled', patch.enabled ? 1 : 0);
    set('updated_at', now);
    const changes = this.sql
      .prepare(`UPDATE scheduled_items SET ${sets.join(', ')} WHERE id = ?`)
      .run(...values, id).changes;
    return changes === 0 ? null : this.getItem(id);
  }

  /** The runs go with the item (`ON DELETE CASCADE`); the sessions they started stay. */
  deleteItem(id: string): boolean {
    return this.sql.prepare('DELETE FROM scheduled_items WHERE id = ?').run(id).changes > 0;
  }

  // Runs

  getRun(id: string): ScheduledRun | null {
    const row = this.sql.prepare('SELECT * FROM scheduled_runs WHERE id = ?').get(id) as unknown as RunRow | undefined;
    return row === undefined ? null : runFromRow(row);
  }

  runOfOccurrence(itemId: string, originalDueAt: number): ScheduledRun | null {
    const row = this.sql
      .prepare('SELECT * FROM scheduled_runs WHERE item_id = ? AND original_due_at = ?')
      .get(itemId, originalDueAt) as unknown as RunRow | undefined;
    return row === undefined ? null : runFromRow(row);
  }

  /**
   * The last occurrence of the item's recurrence that has a run, whatever became of it: what the recurrence gave up to
   * then has been looked at. Null when none was.
   */
  lastOccurrence(itemId: string): number | null {
    const row = this.sql
      .prepare('SELECT MAX(original_due_at) AS last FROM scheduled_runs WHERE item_id = ?')
      .get(itemId) as unknown as { last: number | null };
    return row.last;
  }

  /**
   * [SPEC-AG-6] How the runs that are over went, per item that has some: those that succeeded, failed or were not
   * launched count; a run that was skipped or cancelled says nothing about the item.
   */
  histories(): Map<string, ItemHistory> {
    const rows = this.sql
      .prepare(
        `SELECT item_id, COUNT(*) AS total, SUM(status = 'succeeded') AS succeeded FROM scheduled_runs
         WHERE status IN ('succeeded', 'failed', 'missed') GROUP BY item_id`,
      )
      .all() as unknown as { item_id: string; total: number; succeeded: number }[];
    return new Map(rows.map((row) => [row.item_id, { succeeded: Number(row.succeeded), total: Number(row.total) }]));
  }

  /** The runs that wait for their hour or for a place and are due at `now`, oldest first. */
  dueRuns(now: number): ScheduledRun[] {
    const rows = this.sql
      .prepare(
        `SELECT * FROM scheduled_runs WHERE status IN ('pending', 'waiting-place') AND due_at <= ? ORDER BY due_at, rowid`,
      )
      .all(now) as unknown as RunRow[];
    return rows.map(runFromRow);
  }

  /** The runs in one of `statuses`, oldest first. */
  runsWithStatus(...statuses: ScheduledRunStatus[]): ScheduledRun[] {
    const marks = statuses.map(() => '?').join(', ');
    const rows = this.sql
      .prepare(`SELECT * FROM scheduled_runs WHERE status IN (${marks}) ORDER BY due_at, rowid`)
      .all(...statuses) as unknown as RunRow[];
    return rows.map(runFromRow);
  }

  /** Whether a run is on `sessionId` right now. */
  sessionHasRun(sessionId: string): boolean {
    return (
      this.sql
        .prepare(`SELECT 1 FROM scheduled_runs WHERE session_id = ? AND status IN ('launching', 'running') LIMIT 1`)
        .get(sessionId) !== undefined
    );
  }

  /** How many runs of « new session » templates of the project are going: each one has a session of its own. */
  runsGoingInProject(projectId: string): number {
    const row = this.sql
      .prepare(
        `SELECT COUNT(*) AS n FROM scheduled_runs r JOIN scheduled_items i ON i.id = r.item_id
        WHERE i.project_id = ? AND json_extract(i.execution, '$.type') = 'new-session'
          AND r.status IN ('launching', 'running')`,
      )
      .get(projectId) as unknown as { n: number };
    return Number(row.n);
  }

  /** The runs due in `[from, to)`. */
  runsDueBetween(from: number, to: number): ScheduledRun[] {
    const rows = this.sql
      .prepare('SELECT * FROM scheduled_runs WHERE due_at >= ? AND due_at < ? ORDER BY due_at, rowid')
      .all(from, to) as unknown as RunRow[];
    return rows.map(runFromRow);
  }

  /**
   * The runs that were going on in `[from, to)`: started before `to` and not over before `from`, those that straddle
   * the start of the period (a run left at 23:50 that lasts past midnight) among them. A run that goes on ends at `now`.
   */
  runsGoingBetween(from: number, to: number, now = Date.now()): ScheduledRun[] {
    const marks = GOING_RUN_STATUSES.map(() => '?').join(', ');
    const rows = this.sql
      .prepare(
        `SELECT * FROM scheduled_runs WHERE started_at IS NOT NULL AND started_at < ?
           AND (started_at >= ? OR finished_at > ? OR (finished_at IS NULL AND status IN (${marks})))
         ORDER BY due_at, rowid`,
      )
      .all(to, from, from, ...GOING_RUN_STATUSES) as unknown as RunRow[];
    return rows.map(runFromRow).filter((run) => runOverlaps(run, from, to, now));
  }

  /** The runs whose occurrence of the recurrence falls in `[from, to)`, wherever they were moved. */
  runsPlannedBetween(from: number, to: number): ScheduledRun[] {
    const rows = this.sql
      .prepare('SELECT * FROM scheduled_runs WHERE original_due_at >= ? AND original_due_at < ? ORDER BY due_at, rowid')
      .all(from, to) as unknown as RunRow[];
    return rows.map(runFromRow);
  }

  /**
   * The runs of an item that have not started (they wait for their hour, a confirmation or a place) stop waiting: the
   * item was changed or turned off, and what was moved or held for it no longer holds. Returns how many.
   */
  cancelWaitingRuns(itemId: string, reason: string, now = Date.now()): number {
    const marks = MOVABLE_STATUSES.map(() => '?').join(', ');
    return Number(
      this.sql
        .prepare(
          `UPDATE scheduled_runs SET status = 'cancelled', reason = ?, finished_at = ?
          WHERE item_id = ? AND status IN (${marks})`,
        )
        .run(reason, now, itemId, ...MOVABLE_STATUSES).changes,
    );
  }

  insertRun(input: NewRun): ScheduledRun {
    const id = randomUUID();
    this.sql
      .prepare(
        `INSERT INTO scheduled_runs (id, item_id, due_at, original_due_at, status, reason, finished_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.itemId,
        input.dueAt,
        input.originalDueAt,
        input.status,
        input.reason ?? null,
        input.finishedAt ?? null,
      );
    const created = this.getRun(id);
    if (created === null) throw new Error(`Exécution ${id} introuvable après sa création`);
    return created;
  }

  updateRun(id: string, patch: RunPatch): ScheduledRun | null {
    const sets: string[] = [];
    const values: SQLInputValue[] = [];
    for (const key of Object.keys(RUN_COLUMN) as (keyof RunPatch)[]) {
      const value = patch[key];
      if (value === undefined) continue;
      sets.push(`${RUN_COLUMN[key]} = ?`);
      values.push(value);
    }
    if (sets.length === 0) return this.getRun(id);
    const changes = this.sql
      .prepare(`UPDATE scheduled_runs SET ${sets.join(', ')} WHERE id = ?`)
      .run(...values, id).changes;
    return changes === 0 ? null : this.getRun(id);
  }
}
