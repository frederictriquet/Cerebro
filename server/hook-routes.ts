import { appendHookLog } from './hook-log.ts';
import { handleHook, isHookPayload } from './hooks.ts';
import { PipelineWatchError } from './pipeline-watches.ts';
import { notifySession } from './session-notify.ts';
import { WatchError } from './slack.ts';
import { watchRequestFrom } from './slack-state.ts';
import { isAgent } from '../shared/types.ts';
import { listSessionTopics, readSessionTopic } from './topic-session.ts';
import { asRecord } from './util.ts';
import { error, routeErrors, statusCodeOf } from './routes-util.ts';
import type { RouteContext } from './route-context.ts';

const { orError: watchOrError } = routeErrors(statusCodeOf(WatchError, 500));
const { orError: pipelineOrError } = routeErrors(statusCodeOf(PipelineWatchError, 500));

// Routes appelées par les agents (hooks, cerebro-notify), authentifiées par le jeton de la session.
export function registerHookRoutes(ctx: RouteContext): void {
  const {
    app,
    sessions,
    scheduler,
    notifier,
    pipelines,
    topics,
    topicStore,
    requireSession,
    sessionTokenValid,
    tokenSession,
  } = ctx;

  app.post<{ Params: { id: string } }>('/api/notify/:id', async (request, reply) => {
    const checked = tokenSession(request, reply);
    if (!checked.ok) return checked.reply;
    const result = notifySession({ sessions, execution: scheduler.execution, notifier }, checked.value, request.body);
    if (!result.ok) return error(reply, result.status, result.message);
    if (result.delivery === 'registered') return reply.send({ ok: true, registered: true });
    return reply.send({ ok: true, queued: result.queued, pending: true });
  });

  // Slack threads and channels watched for the session (`cerebro-slack-watch`), read with the user token.
  app.get<{ Params: { id: string } }>('/api/slack-watch/:id', async (request, reply) => {
    const checked = tokenSession(request, reply);
    if (!checked.ok) return checked.reply;
    const listed = await watchOrError(reply, () => notifier.watchesFor(checked.value.id));
    return listed.ok ? reply.send({ watches: listed.value }) : listed.reply;
  });

  app.post<{ Params: { id: string } }>('/api/slack-watch/:id', async (request, reply) => {
    const checked = tokenSession(request, reply);
    if (!checked.ok) return checked.reply;
    const body = asRecord(request.body);
    const asked = body === null ? 'Corps JSON attendu' : watchRequestFrom(body);
    const added = await watchOrError(reply, () => {
      notifier.requireWatches();
      if (typeof asked === 'string') throw new WatchError(400, asked);
      return notifier.addWatch(checked.value.id, asked);
    });
    if (!added.ok) return added.reply;
    return reply.code(added.value.renewed ? 200 : 201).send(added.value);
  });

  app.delete<{ Params: { id: string; ref: string } }>('/api/slack-watch/:id/:ref', async (request, reply) => {
    const checked = tokenSession(request, reply);
    if (!checked.ok) return checked.reply;
    const removed = await watchOrError(reply, () => notifier.removeWatches(checked.value.id, request.params.ref));
    if (!removed.ok) return removed.reply;
    if (removed.value.length === 0) return error(reply, 404, 'Surveillance introuvable pour cette session');
    return reply.send({ removed: removed.value });
  });

  // [SPEC-PW-5] Pipelines and Actions runs watched for the session (`cerebro-pipeline-watch`), read with glab and gh.
  app.get<{ Params: { id: string } }>('/api/pipeline-watch/:id', async (request, reply) => {
    const checked = tokenSession(request, reply);
    if (!checked.ok) return checked.reply;
    return reply.send({ watches: pipelines.list(checked.value.id) });
  });

  app.post<{ Params: { id: string } }>('/api/pipeline-watch/:id', async (request, reply) => {
    const checked = tokenSession(request, reply);
    if (!checked.ok) return checked.reply;
    const body = asRecord(request.body);
    if (body === null) return error(reply, 400, 'Corps JSON attendu');
    const added = await pipelineOrError(reply, () => pipelines.add(checked.value.id, body));
    if (!added.ok) return added.reply;
    return reply.code(!added.value.finished && !added.value.renewed ? 201 : 200).send(added.value);
  });

  app.delete<{ Params: { id: string; ref: string } }>('/api/pipeline-watch/:id/:ref', async (request, reply) => {
    const checked = tokenSession(request, reply);
    if (!checked.ok) return checked.reply;
    const removed = pipelines.remove(checked.value.id, request.params.ref);
    if (removed.length === 0) return error(reply, 404, 'Surveillance de pipeline introuvable pour cette session');
    return reply.send({ removed });
  });

  // [SPEC-TP-5] `cerebro-topic`: the active topics and whether the session follows each; with `?slug=`, the synthesis of
  // one of them. Reading it is receiving it: a session that follows the topic is moved to its version.
  app.get<{ Params: { id: string }; Querystring: { slug?: string } }>(
    '/api/topic-session/:id',
    async (request, reply) => {
      const checked = tokenSession(request, reply);
      if (!checked.ok) return checked.reply;
      const { slug } = request.query;
      if (slug === undefined) return reply.send({ topics: listSessionTopics(topicStore, checked.value.id) });
      const found = readSessionTopic(topicStore, checked.value.id, slug);
      if (!found.ok) return error(reply, found.status, found.message);
      return reply.send(found.value);
    },
  );

  app.post<{ Params: { id: string } }>('/api/hook/:id', async (request, reply) => {
    if (!sessionTokenValid(request)) return error(reply, 403, 'Token de hook invalide');
    const body = asRecord(request.body);
    if (body === null || !isAgent(body.agent) || typeof body.event !== 'string' || !isHookPayload(body.payload)) {
      return error(reply, 400, 'Événement de hook invalide');
    }
    const session = requireSession(request, reply);
    if (session === null) return reply;
    if (body.agent !== session.agent) return error(reply, 400, "L'agent ne correspond pas à la session");
    // Keep a trace of every hook event: invaluable to debug state detection.
    appendHookLog({
      at: new Date().toISOString(),
      session: session.id,
      agent: body.agent,
      event: body.event,
      payload: body.payload,
    });
    const answer = handleHook(sessions, session.id, body.agent, body.event, body.payload, (sessionId, prompt) =>
      topics.userPrompt(sessionId, prompt),
    );
    if (answer !== undefined) return reply.send(answer);
    if (body.event === 'PostToolUse') notifier.watchAfterPost(session.id, body.payload);
    // [SPEC-TP-5] Only the hook of Claude can add context to the turn; the answer is the one it reads, else nothing.
    if (body.agent === 'claude' && body.event === 'UserPromptSubmit') {
      const news = topics.takeNews(session.id);
      if (news !== null) {
        return reply.send({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: news } });
      }
    }
    return reply.code(204).send();
  });
}
