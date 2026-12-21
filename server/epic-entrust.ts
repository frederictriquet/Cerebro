import { isActiveRun } from '../shared/backlog.ts';
import type { EpicRunRecord } from './epic-runner.ts';
import { PipelineError } from './pipeline-actions.ts';
import { parseSessionDefaults, type RouteContext } from './route-context.ts';
import { DecisionError, TaskDecisions } from './task-decisions.ts';
import { taskExcerpt } from '../shared/analysis.ts';
import { errorMessage } from './util.ts';

/**
 * [SPEC-PL-8] « Confier à une session » an epic: its tasks are validated, then `EpicRunner` sends their sub-tasks one
 * by one to `sessionId`, which stays its owner's. Refused (409) when the epic is already running, when a task of the
 * epic is held by another execution, or when the session cannot take the work.
 */
export async function entrustEpic(context: RouteContext, epicId: string, sessionId: unknown): Promise<EpicRunRecord> {
  const { db, sessions, epicRunner, scheduler, catalog, broadcast } = context;
  const epic = db.getEpic(epicId);
  if (epic === null) throw new PipelineError(404, 'Epic introuvable');
  if (typeof sessionId !== 'string' || sessionId === '') throw new PipelineError(400, 'sessionId est requis');
  const session = db.getSession(sessionId);
  if (session === null) throw new PipelineError(404, 'Session introuvable');
  if (session.projectId !== epic.projectId)
    throw new PipelineError(409, 'Cette session appartient à un autre projet que l’epic.');
  if (session.subtaskId !== null)
    throw new PipelineError(409, 'Cette session traite déjà une sous-tâche de la file : choisissez-en une autre.');
  const taken = db.connection.prepare('SELECT data FROM epic_runs').all() as { data: string }[];
  if (
    taken.some((row) => {
      const run = JSON.parse(row.data) as EpicRunRecord;
      return isActiveRun(run) && run.epicSessionId === sessionId;
    })
  )
    throw new PipelineError(409, 'Cette session traite déjà un epic.');
  const open = db.listTasks().filter((task) => task.epicId === epic.id && task.status !== 'done');
  for (const task of open) {
    const busy =
      scheduler.runs.open(task.id) !== null ||
      scheduler.analyses.subtasks(task.id).some((subtask) => subtask.status === 'in_progress');
    if (busy)
      throw new PipelineError(
        409,
        `« ${taskExcerpt(task.text)} » est déjà traitée par la file : attendez sa fin ou annulez-la.`,
      );
  }
  try {
    epicRunner.assertStartable(epic.id);
  } catch (cause) {
    throw new PipelineError(409, errorMessage(cause));
  }
  const options = parseSessionDefaults(catalog, db.getProject(epic.projectId)!.sessionDefaults, { prompt: '' });
  if (!options) throw new PipelineError(400, 'Réglages de session invalides');
  if (session.status === 'exited') {
    try {
      await sessions.resume(session.id);
    } catch (cause) {
      throw new PipelineError(409, `La session est terminée et ne peut pas être reprise : ${errorMessage(cause)}`);
    }
  }
  // Entrusting an epic validates its tasks: its owner has just chosen who works on them.
  const decisions = new TaskDecisions(db, scheduler.analyses);
  for (const task of open)
    if (task.execution.type === 'llm' && task.validatedAt === null)
      try {
        decisions.validate(task.id, false);
      } catch (cause) {
        if (cause instanceof DecisionError) throw new PipelineError(cause.status, cause.message);
        throw cause;
      }
  let run: EpicRunRecord;
  try {
    run = await epicRunner.start(epic.id, options, { entrustedSessionId: sessionId });
  } catch (cause) {
    throw new PipelineError(409, errorMessage(cause));
  }
  for (const task of open) {
    const fresh = db.getTask(task.id);
    if (fresh !== null) broadcast({ type: 'task', task: db.withTriage([fresh])[0] });
  }
  broadcast({ type: 'pipeline' });
  return run;
}
