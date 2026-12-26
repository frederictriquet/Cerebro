import { subtaskLabel, subtasksBlockedBy, taskExcerpt, type PendingQuestion } from '../shared/analysis.ts';
import type { CerebroDatabase } from './db.ts';
import type { TaskAnalysisStore } from './task-analysis-store.ts';
import { loadTriageInputs } from './task-triage.ts';

/**
 * [SPEC-PL-3] « À trancher »: the open questions, the ones that block the most sub-tasks first, then the oldest. The
 * questions of sessions at work ([SPEC-PL-9]) are in it too: they are answered the same way.
 */
export function pendingQuestions(db: CerebroDatabase, store: TaskAnalysisStore): PendingQuestion[] {
  const rows = db.connection
    .prepare(`SELECT q.id FROM task_questions q WHERE q.status = 'open' ORDER BY q.created_at ASC, q.rowid ASC`)
    .all() as unknown as { id: string }[];
  const inputs = loadTriageInputs(db.connection, null);
  const pending: PendingQuestion[] = [];
  for (const { id } of rows) {
    const question = store.getQuestion(id);
    const task = question === null ? null : db.getTask(question.taskId);
    if (question === null || task === null) continue;
    const input = inputs.get(task.id);
    const blocked = input === undefined ? [] : subtasksBlockedBy(input, question.id);
    const ordered = store.subtasks(task.id).map((subtask) => subtask.id);
    const direct = (input?.prerequisites ?? [])
      .filter((row) => row.kind === 'question' && row.ref === question.id)
      .map((row) => subtaskLabel(task.id, ordered, row.subtaskId));
    pending.push({
      question,
      projectId: task.projectId,
      taskTitle: taskExcerpt(task.text),
      blockedSubtasks: blocked.length,
      blockedIds: blocked,
      subtaskLabels: direct,
    });
  }
  return pending.sort((a, b) => b.blockedSubtasks - a.blockedSubtasks);
}
