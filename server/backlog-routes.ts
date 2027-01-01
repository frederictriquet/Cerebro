import type { FastifyReply } from 'fastify';
import type { Session } from '../shared/types.ts';
import {
  addEpic,
  addNote,
  addTasks,
  claimTasks,
  closeStep,
  closeTask,
  editEpic,
  failStep,
  listEpics,
  listProjects,
  listTasks,
  MAX_BACKLOG_TASKS,
  releaseTasks,
  removeEpic,
  removeTask,
  reportEpicResult,
  updateTaskLinks,
} from './backlog-ops.ts';
import { badRequest, type IdRequest, type RouteContext } from './route-context.ts';
import { refused, sendResult, type OpResult } from './routes-util.ts';
import { MAX_TASK_LENGTH } from './task-routes.ts';
import { asRecord } from './util.ts';

// Worst case: 3 UTF-8 bytes per UTF-16 code unit (non-ASCII text), plus JSON escaping and envelope.
export const BACKLOG_BODY_LIMIT = MAX_BACKLOG_TASKS * MAX_TASK_LENGTH * 3 + 1024 * 1024;

type Params = { Params: { id: string } };
type TaskParams = { Params: { id: string; taskId: string } };
type EpicParams = { Params: { id: string; epicId: string } };

const projectOf = (request: { query: unknown }): unknown => asRecord(request.query)?.project;

// Routes of bin/cerebro-backlog, authenticated by the session token: they act on the backlog of the session's project,
// or of the one `?project=` names. The rules are in backlog-ops.ts; a route reads the request and sends the result.
export function registerBacklogRoutes(ctx: RouteContext): void {
  const { app, tokenSession, publishFindings } = ctx;

  const answer = (
    request: IdRequest,
    reply: FastifyReply,
    operation: (session: Session) => OpResult<unknown>,
    status = 200,
  ): FastifyReply => {
    const checked = tokenSession(request, reply);
    return checked.ok ? sendResult(reply, operation(checked.value), status) : checked.reply;
  };

  app.get<Params>('/api/backlog/:id/projects', async (request, reply) =>
    answer(request, reply, (session) => ({ ok: true, value: listProjects(ctx, session) })),
  );

  app.post<Params>('/api/backlog/:id/findings', { bodyLimit: 1024 * 1024 }, async (request, reply) => {
    const checked = tokenSession(request, reply);
    if (!checked.ok) return checked.reply;
    const session = checked.value;
    return badRequest.attempt(reply, () => publishFindings(session.id, request.body));
  });

  app.post<TaskParams>('/api/backlog/:id/tasks/:taskId/result', async (request, reply) =>
    answer(request, reply, (session) => reportEpicResult(ctx, session, request.params.taskId, request.body)),
  );

  app.get<Params>('/api/backlog/:id', async (request, reply) =>
    answer(request, reply, (session) => listTasks(ctx, session, projectOf(request))),
  );

  app.get<Params>('/api/backlog/:id/epics', async (request, reply) =>
    answer(request, reply, (session) => listEpics(ctx, session, projectOf(request))),
  );

  app.post<Params>('/api/backlog/:id/epics', async (request, reply) =>
    answer(request, reply, (session) => addEpic(ctx, session, projectOf(request), request.body), 201),
  );

  app.patch<EpicParams>('/api/backlog/:id/epics/:epicId', async (request, reply) =>
    answer(request, reply, (session) => editEpic(ctx, session, request.params.epicId, request.body)),
  );

  app.delete<EpicParams>('/api/backlog/:id/epics/:epicId', async (request, reply) =>
    answer(request, reply, (session) => removeEpic(ctx, session, request.params.epicId), 204),
  );

  app.post<TaskParams>('/api/backlog/:id/tasks/:taskId/done', async (request, reply) =>
    answer(request, reply, (session) => closeTask(ctx, session, request.params.taskId)),
  );

  // [SPEC-PL-12] Closes or fails the sub-task of this session: `{ action: 'done' | 'fail', text, requests? }`.
  app.post<Params>('/api/backlog/:id/step', async (request, reply) =>
    answer(request, reply, (session) => {
      const body = asRecord(request.body);
      if (body?.action !== 'done' && body?.action !== 'fail')
        return refused(400, 'action doit valoir « done » ou « fail »');
      const result =
        body.action === 'done'
          ? closeStep(ctx, session, body.text, undefined, body.requests)
          : failStep(ctx, session, body.text);
      return result.ok ? { ok: true, value: { ok: true, ...result.value } } : result;
    }),
  );

  app.post<Params>('/api/backlog/:id', { bodyLimit: BACKLOG_BODY_LIMIT }, async (request, reply) =>
    answer(request, reply, (session) => addTasks(ctx, session, projectOf(request), request.body), 201),
  );

  app.patch<TaskParams>('/api/backlog/:id/tasks/:taskId', async (request, reply) =>
    answer(request, reply, (session) => updateTaskLinks(ctx, session, request.params.taskId, request.body)),
  );

  app.post<TaskParams>('/api/backlog/:id/tasks/:taskId/note', async (request, reply) =>
    answer(request, reply, (session) => addNote(ctx, session, request.params.taskId, asRecord(request.body)?.text)),
  );

  app.delete<TaskParams>('/api/backlog/:id/tasks/:taskId', async (request, reply) => {
    const checked = tokenSession(request, reply);
    if (!checked.ok) return checked.reply;
    return sendResult(reply, await removeTask(ctx, checked.value, request.params.taskId), 204);
  });

  app.post<Params>('/api/backlog/:id/claim', async (request, reply) =>
    answer(request, reply, (session) => claimTasks(ctx, session, asRecord(request.body)?.ids)),
  );

  app.post<Params>('/api/backlog/:id/release', async (request, reply) =>
    answer(request, reply, (session) => releaseTasks(ctx, session, asRecord(request.body)?.ids)),
  );
}
