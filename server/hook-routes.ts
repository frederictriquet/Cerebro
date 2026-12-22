import { SLACK_ENABLED } from './config.ts';
import { appendHookLog } from './hook-log.ts';
import { handleHook, isHookPayload } from './hooks.ts';
import { PipelineWatchError } from './pipeline-watches.ts';
import { WatchError } from './slack.ts';
import { watchRequestFrom } from './slack-state.ts';
import type { TaskQuestion } from '../shared/analysis.ts';
import { synthesisLines } from '../shared/topic-news.ts';
import { parseSynthesis } from '../shared/topic-synthesis.ts';
import type { Topic } from '../shared/topics.ts';
import { isAgent } from '../shared/types.ts';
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
    const session = checked.value;
    const body = asRecord(request.body);
    if (body === null || (body.kind !== 'notify' && body.kind !== 'ask') || typeof body.text !== 'string') {
      return error(reply, 400, 'kind ou text invalide');
    }
    const text = body.text.trim();
    if (text === '' || text.length > 3_000) {
      return error(reply, 400, 'Le texte doit contenir entre 1 et 3 000 caractères');
    }
    appendHookLog({
      at: new Date().toISOString(),
      session: session.id,
      agent: session.agent,
      event: 'cerebro-notify',
      payload: { kind: body.kind, text },
    });
    // Even without Slack, the end of the turn must show as a question in the UI.
    let kept: TaskQuestion | null = null;
    if (body.kind === 'ask') {
      sessions.markAsked(session.id, text);
      // [SPEC-PL-9] A sub-task session that asks stops its task only: the question is kept for the owner.
      if (session.subtaskId !== null) kept = scheduler.execution.askQuestion(session.id, text);
    }
    // [SPEC-PL-18] The question kept for the owner is enough: the agent is told so and ends its turn, whether Slack is
    // missing, switched off for agent messages, or fails to send (the history of the task then says it).
    const keptReply = { ok: true, registered: true };
    if (!SLACK_ENABLED) return kept === null ? error(reply, 503, "Slack n'est pas configuré") : reply.send(keptReply);
    const refusal = notifier.agentMessagesRefusal(session.id);
    if (refusal !== null) return kept === null ? error(reply, 503, refusal) : reply.send(keptReply);
    // Answered once queued, without waiting for Slack: a slow call (DNS, network) outlasted the CLI's 10 s and the
    // agent took its registered question for lost. `pending`: posted in the background, retried on transient errors.
    // `queued`: a Slack 429 window delays it.
    try {
      const asked = kept;
      const queued = notifier.queueAgentMessage(
        session.id,
        body.kind,
        text,
        asked === null ? undefined : (cause) => scheduler.execution.noteSlackFailure(asked.taskId, cause),
      );
      return reply.send({ ok: true, queued, pending: true });
    } catch (caught) {
      console.error('[slack]', caught instanceof Error ? caught.message : caught);
      if (kept === null) return error(reply, 502, "Impossible d'envoyer le message Slack");
      scheduler.execution.noteSlackFailure(kept.taskId, caught);
      return reply.send(keptReply);
    }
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
      const session = checked.value;
      const entryOf = (topic: Topic) => {
        const received = topicStore.receivedVersion(topic.id, session.id);
        return {
          slug: topic.slug,
          title: topic.title,
          version: topic.synthesisVersion,
          updatedAt: topic.updatedAt,
          subscribed: received !== null,
          received,
        };
      };
      const { slug } = request.query;
      if (slug === undefined) {
        // The ones the session follows first, then by title.
        const topics = topicStore
          .listTopics({ status: 'active' })
          .map(entryOf)
          .sort((a, b) => Number(b.subscribed) - Number(a.subscribed) || a.title.localeCompare(b.title, 'fr'));
        return reply.send({ topics });
      }
      const topic = topicStore.getTopicBySlug(slug);
      if (topic === null || topic.status !== 'active') return error(reply, 404, 'Topic introuvable');
      const synthesis = parseSynthesis(topic.synthesis);
      // Nothing moves for a session that does not follow the topic, nor before a first version.
      topicStore.markReceived(session.id, [{ topicId: topic.id, version: topic.synthesisVersion }]);
      return reply.send({
        topic: entryOf(topic),
        text: synthesis === null ? null : synthesisLines(synthesis).join('\n'),
      });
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
    handleHook(sessions, session.id, body.agent, body.event, body.payload, (sessionId, prompt) =>
      topics.userPrompt(sessionId, prompt),
    );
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
