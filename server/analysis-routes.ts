import type { FastifyReply } from 'fastify';
import { subtaskLabel, subtasksBlockedBy, taskExcerpt, type PendingQuestion } from '../shared/analysis.ts';
import type { Task } from '../shared/types.ts';
import { error } from './routes-util.ts';
import type { RouteContext } from './route-context.ts';
import type { Scheduler } from './scheduler.ts';
import { TaskAnalysisStore } from './task-analysis-store.ts';
import { taskIneligibility } from './task-analysis.ts';
import { DecisionError, TaskDecisions } from './task-decisions.ts';
import { loadTriageInputs } from './task-triage.ts';

/**
 * [SPEC-PL-12] Routes of the analysis of the tasks: its history, « Ré-analyser », the questions and their answers,
 * « Lancer » (validation only until the scheduler of lot 5), « Je m'en charge », « Corriger le verdict ».
 * `wake` asks the analyzer to look at its queue; absent analyzer, the queue just waits.
 */
export function registerAnalysisRoutes(context: RouteContext, wake: () => void, scheduler: Scheduler): void {
  const { app, db, broadcast } = context;
  const store = new TaskAnalysisStore(db);
  const decisions = new TaskDecisions(db, store);

  const announce = (taskId: string): void => {
    const task = db.getTask(taskId);
    if (task !== null) broadcast({ type: 'task', task });
    broadcast({ type: 'pipeline' });
  };
  const decide = <T>(reply: FastifyReply, run: () => T): T | FastifyReply => {
    try {
      return run();
    } catch (cause) {
      if (cause instanceof DecisionError) return error(reply, cause.status, cause.message);
      throw cause;
    }
  };
  const taskOr404 = (id: string, reply: FastifyReply): Task | null => {
    const task = db.getTask(id);
    if (task === null) error(reply, 404, 'Tâche introuvable');
    return task;
  };

  app.get<{ Params: { id: string } }>('/api/tasks/:id/analyses', async (request, reply) =>
    taskOr404(request.params.id, reply) === null ? reply : store.list(request.params.id),
  );

  // What the decision inspector shows: the task with its triage, its sub-tasks, its questions, its analyses.
  app.get<{ Params: { id: string } }>('/api/tasks/:id/decision', async (request, reply) => {
    const task = taskOr404(request.params.id, reply);
    if (task === null) return reply;
    return {
      task: db.withTriage([task])[0],
      analyses: store.list(task.id),
      subtasks: store.subtasks(task.id),
      questions: store.questions(task.id),
    };
  });

  // « À trancher » ([SPEC-PL-3]): the open questions, the ones that block the most sub-tasks first, then the oldest.
  app.get<{ Querystring: { status?: string } }>('/api/task-questions', async (request, reply) => {
    if (request.query.status !== undefined && request.query.status !== 'open')
      return error(reply, 400, 'Seul status=open est servi');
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
        subtaskLabels: direct,
      });
    }
    return pending.sort((a, b) => b.blockedSubtasks - a.blockedSubtasks);
  });

  app.post<{ Params: { id: string } }>('/api/task-questions/:id/answer', async (request, reply) =>
    decide(reply, () => {
      const { task, question } = decisions.answer(request.params.id, request.body);
      announce(task.id);
      // [SPEC-PL-9] The answer to a session's question is typed into it by the next pass.
      if (question.kind === 'session') scheduler.poke();
      return { task: db.withTriage([task])[0], question };
    }),
  );

  // « Ré-analyser »: queued like the others; 202 whether it waits behind another or not.
  app.post<{ Params: { id: string } }>('/api/tasks/:id/analyze', async (request, reply) => {
    const task = taskOr404(request.params.id, reply);
    if (task === null) return reply;
    const refusal = taskIneligibility(store, task, 'manual');
    if (refusal !== null) return error(reply, 409, refusal);
    const queued = store.enqueue(task.id, 'manual');
    announce(task.id);
    wake();
    return reply.code(202).send({ queued: queued !== null });
  });

  // « Analyser les N tâches ouvertes jamais analysées » ([SPEC-PL-2]).
  app.post<{ Params: { id: string } }>('/api/projects/:id/analyze-open', async (request, reply) => {
    if (db.getProject(request.params.id) === null) return error(reply, 404, 'Projet introuvable');
    const queued = db.transaction(() =>
      store
        .neverAnalyzed(request.params.id)
        .filter((task) => taskIneligibility(store, task, 'bulk') === null && store.enqueue(task.id, 'bulk') !== null),
    );
    for (const task of queued) announce(task.id);
    if (queued.length > 0) wake();
    return reply.code(202).send({ queued: queued.length });
  });

  app.post<{ Params: { id: string } }>('/api/tasks/:id/verdict', async (request, reply) =>
    decide(reply, () => {
      const { analysis, task } = decisions.correct(request.params.id, request.body);
      announce(task.id);
      return { analysis, task: db.withTriage([task])[0] };
    }),
  );

  // [SPEC-PL-4] « Lancer » validates the task and starts its first ready sub-task at once, outside the caps.
  // `anyway` is « Lancer quand même »: the tasks it depends on are left out. `started: false` says why in `reason`.
  app.post<{ Params: { id: string } }>('/api/tasks/:id/launch', async (request, reply) => {
    const body =
      typeof request.body === 'object' && request.body !== null ? (request.body as Record<string, unknown>) : {};
    const validated = decide(reply, () => decisions.validate(request.params.id, body.review === true));
    if (!('id' in validated)) return validated;
    announce(validated.id);
    const launch = await scheduler.launch(validated.id, body.anyway === true);
    const task = db.getTask(validated.id) ?? validated;
    return {
      task: db.withTriage([task])[0],
      started: launch.started,
      reason: launch.reason,
      sessionId: launch.sessionId,
    };
  });

  app.post<{ Params: { id: string } }>('/api/tasks/:id/take-over', async (request, reply) =>
    decide(reply, () => {
      const task = decisions.takeOver(request.params.id);
      announce(task.id);
      return { task: db.withTriage([task])[0] };
    }),
  );
}
