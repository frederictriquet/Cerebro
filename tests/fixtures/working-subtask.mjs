import { randomUUID } from 'node:crypto';

/** A task with one sub-task in progress in a session, and its active run. */
export function working(db, project, { status = 'running', runStatus = 'active', subtaskStatus = 'in_progress' } = {}) {
  const task = db.createTask(project.id, 'Faire le travail', null);
  const subtaskId = randomUUID();
  const session = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: 'sous-tâche',
      title: 'Sous-tâche',
      status,
      agentSessionId: 'fake',
      subtaskId: null,
    },
    'token',
  );
  const sql = db.connection;
  sql
    .prepare(
      `INSERT INTO task_subtasks (id, task_id, position, title, detail, done_criterion, confidence, status, session_id, created_at, updated_at)
       VALUES (?, ?, 1, 'Étape 1', '', 'Fait', 0.95, ?, ?, 1, 1)`,
    )
    .run(subtaskId, task.id, subtaskStatus, session.id);
  sql.prepare('UPDATE sessions SET subtask_id = ? WHERE id = ?').run(subtaskId, session.id);
  const runId = randomUUID();
  sql
    .prepare(`INSERT INTO task_runs (id, task_id, status, review, started_at, updated_at) VALUES (?, ?, ?, 0, 1, 1)`)
    .run(runId, task.id, runStatus);
  db.updateTask(task.id, { status: 'started', sessionId: session.id });
  return { task, session, subtaskId, runId };
}
