import type { DatabaseSync } from 'node:sqlite';
import {
  computeTriage,
  parseAnalysisWaiting,
  type AnalysisStatus,
  type AnalysisWaiting,
  type AnalysisTrigger,
  type TaskQuestion,
  type TaskTriage,
  type TaskVerdict,
  type TriageInput,
} from '../shared/analysis.ts';
import type { SessionTaskStatus } from '../shared/backlog.ts';

/** The reason stored with a queued analysis; a value that is not one reads as none. */
export function waitingOf(stored: string | null): AnalysisWaiting | null {
  if (stored === null) return null;
  try {
    return parseAnalysisWaiting(JSON.parse(stored));
  } catch {
    return null;
  }
}

/** [SPEC-PL-1] The rows of the analysis of the tasks `ids` (all of them when null); only tasks that have an analysis. */
export function loadTriageInputs(connection: DatabaseSync, ids: string[] | null): Map<string, TriageInput> {
  const filter = (column: string): string =>
    ids === null ? '' : `WHERE ${column} IN (SELECT value FROM json_each(?))`;
  const params = ids === null ? [] : [JSON.stringify(ids)];
  const inputs = new Map<string, TriageInput>();
  const input = (taskId: string): TriageInput => {
    let found = inputs.get(taskId);
    if (found === undefined) {
      found = { openDependencies: 0, analyses: [], subtasks: [], prerequisites: [], openQuestions: [] };
      inputs.set(taskId, found);
    }
    return found;
  };

  for (const row of connection
    .prepare(
      `SELECT task_id, "trigger", status, verdict, error, waiting FROM task_analyses ${filter('task_id')}
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(...params) as unknown as {
    task_id: string;
    trigger: AnalysisTrigger;
    status: AnalysisStatus;
    verdict: TaskVerdict | null;
    error: string | null;
    waiting: string | null;
  }[])
    input(row.task_id).analyses.push({
      trigger: row.trigger,
      status: row.status,
      verdict: row.verdict,
      error: row.error,
      waiting: waitingOf(row.waiting),
    });
  // Only the tasks that have an analysis have a triage.
  for (const key of [...inputs.keys()]) if (input(key).analyses.length === 0) inputs.delete(key);

  const subtaskOwner = new Map<string, string>();
  for (const row of connection
    .prepare(`SELECT id, task_id, status, confidence FROM task_subtasks ${filter('task_id')} ORDER BY position ASC`)
    .all(...params) as unknown as {
    id: string;
    task_id: string;
    status: SessionTaskStatus;
    confidence: number | null;
  }[]) {
    subtaskOwner.set(row.id, row.task_id);
    if (inputs.has(row.task_id))
      input(row.task_id).subtasks.push({ id: row.id, status: row.status, confidence: row.confidence });
  }
  for (const row of connection
    .prepare('SELECT subtask_id, kind, ref FROM subtask_prerequisites ORDER BY rowid')
    .all() as unknown as { subtask_id: string; kind: 'question' | 'subtask'; ref: string }[]) {
    const owner = subtaskOwner.get(row.subtask_id);
    if (owner !== undefined && inputs.has(owner))
      input(owner).prerequisites.push({ subtaskId: row.subtask_id, kind: row.kind, ref: row.ref });
  }
  for (const row of connection
    .prepare(
      `SELECT id, task_id, kind FROM task_questions ${ids === null ? 'WHERE' : `${filter('task_id')} AND`} status = 'open'`,
    )
    .all(...params) as unknown as { id: string; task_id: string; kind: TaskQuestion['kind'] }[])
    if (inputs.has(row.task_id)) input(row.task_id).openQuestions.push({ id: row.id, kind: row.kind });
  for (const row of connection
    .prepare(
      `SELECT d.task_id, COUNT(*) AS open FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on_id
       WHERE t.status <> 'done' ${ids === null ? '' : 'AND d.task_id IN (SELECT value FROM json_each(?))'}
       GROUP BY d.task_id`,
    )
    .all(...params) as unknown as { task_id: string; open: number }[])
    if (inputs.has(row.task_id)) input(row.task_id).openDependencies = row.open;

  return inputs;
}

/** One triage per task that has an analysis. */
export function loadTriage(connection: DatabaseSync, ids: string[] | null): Map<string, TaskTriage> {
  const triage = new Map<string, TaskTriage>();
  for (const [taskId, value] of loadTriageInputs(connection, ids)) {
    const computed = computeTriage(value);
    if (computed !== null) triage.set(taskId, computed);
  }
  return triage;
}
