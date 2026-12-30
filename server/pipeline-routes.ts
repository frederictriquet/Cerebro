import type { FastifyReply } from 'fastify';
import type { RouteContext } from './route-context.ts';
import { error } from './routes-util.ts';
import { buildPipeline } from './pipeline.ts';
import {
  dismissReview,
  dismissReviews,
  editSubtasks,
  moveInQueue,
  parseSubtaskEdits,
  PipelineError,
} from './pipeline-actions.ts';
import { entrustEpic } from './epic-entrust.ts';

/** [SPEC-PL-12] `GET /api/pipeline?projectId=`: the screen of the queue, computed at each read. */
export function registerPipelineRoutes(context: RouteContext): void {
  const { app, db, scheduler, broadcast } = context;
  const announce = (taskId: string): void => {
    const task = db.getTask(taskId);
    if (task !== null) broadcast({ type: 'task', task: db.withTriage([task])[0] });
    broadcast({ type: 'pipeline' });
  };
  const guarded = async <T>(reply: FastifyReply, run: () => Promise<T> | T): Promise<T | FastifyReply> => {
    try {
      return await run();
    } catch (cause) {
      if (cause instanceof PipelineError) return error(reply, cause.status, cause.message);
      throw cause;
    }
  };
  app.get<{ Querystring: { projectId?: string } }>('/api/pipeline', async (request, reply) => {
    const projectId = request.query.projectId ?? null;
    if (projectId !== null && db.getProject(projectId) === null) return error(reply, 404, 'Projet introuvable');
    return buildPipeline(db, scheduler, projectId);
  });

  // Drag a card in front of another one: `{ before: taskId | null }`.
  app.post<{ Params: { id: string } }>('/api/tasks/:id/queue', async (request, reply) =>
    guarded(reply, async () => {
      const body = (typeof request.body === 'object' && request.body !== null ? request.body : {}) as {
        before?: unknown;
      };
      if (body.before !== null && typeof body.before !== 'string')
        throw new PipelineError(400, 'before doit être un identifiant ou null');
      if (db.getTask(request.params.id) === null) throw new PipelineError(404, 'Tâche introuvable');
      const order = await moveInQueue(db, scheduler, request.params.id, body.before);
      for (const id of order) announce(id);
      return { order };
    }),
  );

  app.post<{ Params: { id: string } }>('/api/subtasks/:id/dismiss-review', async (request, reply) =>
    guarded(reply, () => {
      dismissReview(db, request.params.id);
      broadcast({ type: 'pipeline' });
      return { ok: true };
    }),
  );

  // « Tout classer » : `{ ids }`, the sub-tasks shown when the owner clicked; one that ended since is not among them.
  app.post('/api/subtasks/dismiss-reviews', async (request, reply) =>
    guarded(reply, () => {
      const dismissed = dismissReviews(db, request.body);
      broadcast({ type: 'pipeline' });
      return { dismissed };
    }),
  );

  app.put<{ Params: { id: string } }>('/api/tasks/:id/subtasks', async (request, reply) =>
    guarded(reply, () => {
      editSubtasks(db, request.params.id, parseSubtaskEdits(request.body));
      announce(request.params.id);
      scheduler.poke();
      return { ok: true };
    }),
  );

  // [SPEC-PL-8] « Confier à une session » : `{ sessionId }`.
  app.post<{ Params: { id: string } }>('/api/epics/:id/entrust', async (request, reply) =>
    guarded(reply, async () => {
      await context.catalog.ready();
      const body = (typeof request.body === 'object' && request.body !== null ? request.body : {}) as {
        sessionId?: unknown;
      };
      const run = await entrustEpic(context, request.params.id, body.sessionId);
      reply.code(202);
      return run;
    }),
  );
}
