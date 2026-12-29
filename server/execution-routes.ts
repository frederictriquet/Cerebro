import type { FastifyReply } from 'fastify';
import type { RouteContext } from './route-context.ts';
import { error } from './routes-util.ts';
import { ExecutionError } from './task-execution.ts';

/**
 * [SPEC-PL-12] What the owner decides about a run: « Relancer », « Annuler », « Valider », « Réessayer » the update of
 * its copy ([SPEC-PL-7]), and « Marquer terminée » for a sub-task whose turn ended without `--step-done`.
 */
export function registerExecutionRoutes(context: RouteContext): void {
  const { app, scheduler } = context;
  const { execution, runs } = scheduler;

  const guarded = async <T>(reply: FastifyReply, run: () => Promise<T> | T): Promise<T | FastifyReply> => {
    try {
      return await run();
    } catch (cause) {
      if (cause instanceof ExecutionError) return error(reply, cause.status, cause.message);
      throw cause;
    }
  };

  app.post<{ Params: { id: string } }>('/api/task-runs/:id/retry', async (request, reply) =>
    guarded(reply, async () => {
      const result = await execution.retry(request.params.id);
      scheduler.poke();
      return { ...result, run: runs.get(request.params.id) };
    }),
  );
  app.post<{ Params: { id: string } }>('/api/task-runs/:id/cancel', async (request, reply) =>
    guarded(reply, () => {
      execution.cancel(request.params.id);
      scheduler.poke();
      return { run: runs.get(request.params.id) };
    }),
  );
  app.post<{ Params: { id: string } }>('/api/task-runs/:id/validate', async (request, reply) =>
    guarded(reply, async () => {
      const result = await execution.validate(request.params.id);
      scheduler.poke();
      return { ...result, run: runs.get(request.params.id) };
    }),
  );
  app.post<{ Params: { id: string } }>('/api/task-runs/:id/retry-update', async (request, reply) =>
    guarded(reply, async () => {
      const reason = await scheduler.retryUpdate(request.params.id);
      scheduler.poke();
      return { reason, run: runs.get(request.params.id) };
    }),
  );
  app.post<{ Params: { id: string } }>('/api/subtasks/:id/done', async (request, reply) =>
    guarded(reply, () => {
      if (!context.epicRunner.markSubtaskDone(request.params.id)) execution.markDone(request.params.id);
      scheduler.poke();
      return { ok: true };
    }),
  );
}
