import type { FastifyInstance } from 'fastify';
import type { CerebroDatabase } from './db.ts';
import { WorktreeError, WorktreeManager } from './worktrees.ts';
import { readCopyChanges, readCopyDiff } from './worktree-changes.ts';
import type { Services } from './services.ts';
import { assertNoGitOperation } from './git-plan.ts';
import { sessionBusy } from './repository-activity.ts';
import { routeErrors, statusCodeOf } from './routes-util.ts';

/** The inventory is read at most once a minute: every window polls it every 30 s ([SPEC-WS-2]). */
const LIST_FRESH_MS = 60_000;

export function registerWorktreeRoutes(app: FastifyInstance, db: CerebroDatabase, services: Services): WorktreeManager {
  const manager = new WorktreeManager(db, services, { listFreshMs: LIST_FRESH_MS });
  const { attempt } = routeErrors(statusCodeOf(WorktreeError, 409));
  app.get('/api/worktrees', async (_request, reply) => attempt(reply, () => manager.list()));
  // [SPEC-PL-7] The finished tasks that wait to be integrated and those held by the update of their copy, each with why.
  app.get('/api/integrations', async (_request, reply) =>
    attempt(reply, async () => ({ integrations: await manager.pendingIntegrations() })),
  );
  app.delete('/api/worktrees/history', async (request, reply) =>
    attempt(
      reply,
      async () => {
        manager.deleteHistory((request.body as { ids?: unknown })?.ids);
      },
      204,
    ),
  );
  app.get<{ Params: { id: string } }>('/api/projects/:id/worktrees', async (request, reply) =>
    attempt(reply, () => manager.list(request.params.id)),
  );
  app.get<{ Params: { id: string } }>('/api/worktrees/:id', async (request, reply) =>
    attempt(reply, () => manager.get(request.params.id)),
  );
  app.patch<{ Params: { id: string } }>('/api/worktrees/:id/target', async (request, reply) =>
    attempt(reply, () => manager.target(request.params.id, (request.body as { branch?: unknown })?.branch)),
  );
  for (const kind of ['merge', 'remove'] as const) {
    app.post<{ Params: { id: string } }>(`/api/worktrees/:id/prepare-${kind}`, async (request, reply) =>
      attempt(reply, () =>
        manager.prepareAction(
          request.params.id,
          kind,
          (request.body as { deleteIgnored?: unknown } | undefined)?.deleteIgnored === true,
        ),
      ),
    );
    app.post<{ Params: { id: string } }>(`/api/worktrees/:id/${kind}`, async (request, reply) =>
      attempt(reply, () => manager.start(request.params.id, kind, (request.body as { token?: unknown })?.token), 202),
    );
  }
  app.get<{ Params: { id: string } }>('/api/worktrees/:id/starting-content', async (request, reply) =>
    attempt(reply, () => manager.startingContentPlan(request.params.id)),
  );
  app.post<{ Params: { id: string } }>('/api/worktrees/:id/update-from-target', async (request, reply) =>
    attempt(reply, () => manager.updateFromTarget(request.params.id)),
  );
  app.post<{ Params: { id: string } }>('/api/worktrees/:id/update-from-target/abort', async (request, reply) =>
    attempt(reply, () => manager.abortTargetUpdate(request.params.id)),
  );
  app.post<{ Params: { id: string } }>('/api/worktrees/:id/update-from-target/finish', async (request, reply) =>
    attempt(reply, () => manager.finishTargetUpdate(request.params.id)),
  );
  // [SPEC-PL-7] The Git operation left in the project folder, that holds the integration of the copy.
  for (const action of ['finish', 'abort'] as const)
    app.post<{ Params: { id: string } }>(`/api/worktrees/:id/target-operation/${action}`, async (request, reply) =>
      attempt(reply, () =>
        manager.settleTargetOperation(
          request.params.id,
          action,
          (request.body as { kind?: unknown } | undefined)?.kind,
        ),
      ),
    );
  // [SPEC-PL-7] The one left in the copy itself, that holds its update between two sub-tasks.
  for (const action of ['finish', 'abort'] as const)
    app.post<{ Params: { id: string } }>(`/api/worktrees/:id/copy-operation/${action}`, async (request, reply) =>
      attempt(reply, () =>
        manager.settleCopyOperation(request.params.id, action, (request.body as { kind?: unknown } | undefined)?.kind),
      ),
    );
  app.post<{ Params: { id: string } }>('/api/worktrees/:id/discard-inherited', async (request, reply) =>
    attempt(reply, () =>
      manager.discardInherited(
        request.params.id,
        (request.body as { confirmed?: unknown } | undefined)?.confirmed ?? [],
      ),
    ),
  );
  // [SPEC-UI-8] What the copy changes against its target, then the change of one file: reads only.
  app.get<{ Params: { id: string } }>('/api/worktrees/:id/changes', async (request, reply) =>
    attempt(reply, async () => readCopyChanges(await manager.get(request.params.id))),
  );
  app.get<{ Params: { id: string }; Querystring: { path?: unknown } }>(
    '/api/worktrees/:id/diff',
    async (request, reply) =>
      attempt(reply, async () => readCopyDiff(await manager.get(request.params.id), request.query.path)),
  );
  app.get<{ Params: { id: string } }>('/api/worktrees/:id/git/push', async (request, reply) =>
    attempt(reply, async () => {
      const view = await manager.get(request.params.id);
      return services.pushes.current(view.path);
    }),
  );
  // Orphaned worktrees still support explicit Git plans, independently of the deleted conversation.
  app.post<{ Params: { id: string } }>('/api/worktrees/:id/git/prepare-commit', async (request, reply) =>
    attempt(reply, async () => {
      const view = await manager.get(request.params.id);
      if (view.error) throw new WorktreeError(view.error);
      await assertNoGitOperation(view.path);
      return services.git.prepareCommit(view.path, view);
    }),
  );
  app.post<{ Params: { id: string } }>('/api/worktrees/:id/git/commit', async (request, reply) =>
    attempt(reply, async () => {
      const view = await manager.get(request.params.id);
      if (view.error) throw new WorktreeError(view.error);
      if (!view.managed || view.primary) throw new WorktreeError('Worktree externe : opération non disponible.');
      if (view.activeSessions.some((s) => sessionBusy(s.status)))
        throw new WorktreeError('Attendez la fin du tour de la session.');
      services.gate.assertAvailable(view.path);
      const raw = request.body as { snapshotId?: unknown };
      if (typeof raw?.snapshotId !== 'string') throw new WorktreeError('snapshotId requis.', 400);
      await services.git.verifySnapshot(view.path, raw.snapshotId);
      return services.git.executeCommitPlan(view.path, request.body);
    }),
  );
  return manager;
}
