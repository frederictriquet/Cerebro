import {
  parseItemsQuery,
  parseNewTopic,
  parseNoteInput,
  parseProposalCreate,
  parseTopicPatch,
  type TopicItemsPage,
  type TopicList,
  type TopicListEntry,
  type TopicProposalEntry,
} from '../shared/topic-api.ts';
import { synthesisLines } from '../shared/topic-news.ts';
import { topicNeighbours } from '../shared/topic-neighbours.ts';
import { SYNTHESIS_STATEMENT_MAX, parseSynthesis } from '../shared/topic-synthesis.ts';
import type { Topic, TopicSource, TopicStatus } from '../shared/topics.ts';
import type { RouteContext } from './route-context.ts';
import { error, routeErrors } from './routes-util.ts';
import { MAX_TASK_LENGTH, taskText } from './task-routes.ts';
import { topicQuestionMessage, topicSummaryMessage } from './slack-format.ts';
import { WatchError } from './slack.ts';
import { topicsHeld } from './topic-settings.ts';
import { syncSlackWatches } from './topic-watches.ts';
import { asRecord } from './util.ts';

/** A refusal with the HTTP status that goes with it. */
class TopicError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

const { orError } = routeErrors((cause) =>
  cause instanceof TopicError || cause instanceof WatchError ? cause.statusCode : 500,
);

const sameSource = (left: TopicSource, right: TopicSource): boolean =>
  left.kind === right.kind && left.ref === right.ref;

export const LOT_ERRORS_SHOWN = 30;

/** What could not be collected and what could not be classified, the latest first, in one list for « Collecte et classement ». */
export function mergeErrors(
  collection: readonly { source: string; message: string; at: number }[],
  classification: readonly { source: string; message: string; at: number }[],
): { source: string; message: string; at: number }[] {
  return [...collection, ...classification].sort((a, b) => b.at - a.at).slice(0, LOT_ERRORS_SHOWN);
}

/**
 * [SPEC-TP-9] `/api/topics*`, `/api/topic-items*` and `/api/meetings/notes`: what the owner reads and decides about the
 * topics. Nothing here calls an agent; each change tells the clients with `{ type: 'topics' }`.
 */
export function registerTopicRoutes(context: RouteContext, now: () => number = Date.now): void {
  const { app, db, notifier, topics, topicStore: store, topicSettings, topicClassifier, broadcast } = context;
  const changed = (): void => broadcast({ type: 'topics' });

  const entries = (list: Topic[]): TopicListEntry[] => {
    const counts = store.counts();
    const subscribers = store.subscribers();
    return list.map((topic) => ({
      ...topic,
      items: counts.get(topic.id)?.items ?? 0,
      unseen: counts.get(topic.id)?.unseen ?? 0,
      bySource: counts.get(topic.id)?.bySource ?? {},
      subscribers: subscribers.get(topic.id) ?? [],
    }));
  };
  const entryOf = (topic: Topic): TopicListEntry => entries([topic])[0];
  const topicOf = (id: string): Topic => {
    const topic = store.getTopic(id);
    if (topic === null) throw new TopicError(404, 'Topic introuvable');
    return topic;
  };

  /** What a project asks of a new topic ([SPEC-TP-8]); a topic without project takes the defaults. */
  const projectSettings = (projectId: string | null) =>
    projectId === null ? null : (db.getProject(projectId)?.topicSettings ?? null);

  /** A source that cannot be followed is refused before anything is changed. */
  const checkSources = (projectId: string | null, sources: TopicSource[]): void => {
    for (const source of sources) {
      if (source.kind === 'file' && projectId === null)
        throw new TopicError(400, 'Un topic sans projet ne peut pas suivre un fichier : il n’a pas de dossier');
      if (source.kind === 'task' && db.getTask(source.ref) === null)
        throw new TopicError(404, `Tâche introuvable : ${source.ref}`);
    }
    // Following a Slack thread asks the reader of Slack: when it is not there, say so now.
    if (sources.some((source) => source.kind === 'slack')) notifier.requireWatches();
  };

  /** Brings the sources of the topic to `wanted`, then its Slack watches. */
  const applySources = (topic: Topic, wanted: TopicSource[]): void => {
    for (const source of topic.sources)
      if (!wanted.some((other) => sameSource(source, other))) store.removeSource(topic.id, source);
    for (const source of wanted) {
      if (topic.sources.some((other) => sameSource(source, other))) continue;
      store.addSource(topic.id, source, now());
      if (source.kind === 'task') {
        const task = db.getTask(source.ref);
        if (task !== null) topics.taskLinked(topic.id, task);
      }
    }
  };

  /** What « Topics de la machine » shows: the settings, why they could not be read, whether the batches are held. */
  const settingsView = () => {
    const state = topicSettings.read();
    return {
      settings: state.settings,
      error: state.error,
      held: topicsHeld(state),
      pending: store.pendingCount(),
    };
  };

  app.get('/api/topic-settings', async (_request, reply) => reply.send(settingsView()));

  /** « Collecte et classement »: the latest lots, what the batches are doing, and what could not be stored or done. */
  app.get('/api/topic-lots', async (_request, reply) =>
    reply.send({
      lots: store.lots(50),
      status: topicClassifier?.status() ?? { running: false, waitingQuota: false, nextPassAt: null, failures: 0 },
      errors: mergeErrors(
        topics.errors.map((entry) => ({ source: entry.source as string, message: entry.message, at: entry.at })),
        (topicClassifier?.errors ?? []).map((entry) => ({
          source: entry.step as string,
          message: entry.message,
          at: entry.at,
        })),
      ),
    }),
  );

  app.patch('/api/topic-settings', async (request, reply) => {
    const updated = topicSettings.update(request.body);
    if ('error' in updated && !('settings' in updated)) return error(reply, 400, updated.error);
    changed();
    return reply.send(settingsView());
  });

  app.get<{ Querystring: { status?: string } }>('/api/topics', async (request, reply) => {
    const status = request.query.status ?? 'active';
    if (status !== 'active' && status !== 'archived' && status !== 'all')
      return error(reply, 400, 'status est active, archived ou all');
    const list = store.listTopics(status === 'all' ? {} : { status: status as TopicStatus });
    const body: TopicList = { topics: entries(list), unclassified: store.unclassifiedCount() };
    return reply.send(body);
  });

  app.post('/api/topics', async (request, reply) => {
    const parsed = parseNewTopic(request.body);
    if ('error' in parsed) return error(reply, 400, parsed.error);
    const fields = parsed.value;
    const result = await orError(reply, () => {
      const projectId = fields.projectId ?? null;
      if (projectId !== null && db.getProject(projectId) === null) throw new TopicError(404, 'Projet introuvable');
      const sources = fields.sources ?? [];
      checkSources(projectId, sources);
      const settings = projectSettings(projectId);
      const topic = store.createTopic(
        {
          title: fields.title,
          description: fields.description,
          keywords: fields.keywords,
          projectId,
          threshold: fields.threshold ?? settings?.threshold,
          accepts: fields.accepts ?? settings?.sources,
          followed: fields.followed,
        },
        now(),
      );
      try {
        applySources(topic, sources);
        syncSlackWatches(notifier, store.getTopic(topic.id) as Topic);
      } catch (cause) {
        // Nothing of a topic that could not take its sources stays behind.
        store.deleteTopic(topic.id);
        throw cause;
      }
      return entryOf(store.getTopic(topic.id) as Topic);
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.code(201).send(result.value);
  });

  app.get<{ Params: { id: string } }>('/api/topics/:id', async (request, reply) => {
    const result = await orError(reply, () => entryOf(topicOf(request.params.id)));
    return result.ok ? reply.send(result.value) : result.reply;
  });

  /** « Versions de la synthèse »: what each version added and how many contributions it had read, the latest first. */
  app.get<{ Params: { id: string } }>('/api/topics/:id/versions', async (request, reply) => {
    const result = await orError(reply, () => store.synthesisVersions(topicOf(request.params.id).id));
    return result.ok ? reply.send(result.value) : result.reply;
  });

  app.patch<{ Params: { id: string } }>('/api/topics/:id', async (request, reply) => {
    const parsed = parseTopicPatch(request.body);
    if ('error' in parsed) return error(reply, 400, parsed.error);
    const { sources, ...fields } = parsed.value;
    const result = await orError(reply, () => {
      const topic = topicOf(request.params.id);
      if (fields.projectId !== undefined && fields.projectId !== null && db.getProject(fields.projectId) === null)
        throw new TopicError(404, 'Projet introuvable');
      const projectId = fields.projectId === undefined ? topic.projectId : fields.projectId;
      // A topic that comes back follows its Slack sources again, which needs a Slack that can be read.
      const reactivated = fields.status === 'active' && topic.status !== 'active';
      // What the topic already follows is not asked again: a branch can be stopped while Slack cannot be read.
      const followed = (source: TopicSource): boolean => topic.sources.some((other) => sameSource(source, other));
      checkSources(
        projectId,
        sources === undefined
          ? topic.sources.filter((source) => reactivated || source.kind === 'file')
          : sources.filter((source) => reactivated || source.kind === 'file' || !followed(source)),
      );
      store.updateTopic(topic.id, fields, now());
      if (sources !== undefined) applySources(topic, sources);
      const updated = store.getTopic(topic.id) as Topic;
      syncSlackWatches(notifier, updated);
      return entryOf(updated);
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.send(result.value);
  });

  app.delete<{ Params: { id: string } }>('/api/topics/:id', async (request, reply) => {
    const result = await orError(reply, () => {
      const topic = topicOf(request.params.id);
      for (const watch of notifier.topicWatches(topic.id)) notifier.removeTopicWatches(topic.id, watch.id);
      store.deleteTopic(topic.id);
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.code(204).send();
  });

  /** [SPEC-TP-6] The topics close to this one, with why: what « Topics voisins › proposer une fusion » offers. */
  app.get<{ Params: { id: string } }>('/api/topics/:id/neighbours', async (request, reply) => {
    const result = await orError(reply, () => {
      const topic = topicOf(request.params.id);
      const found = topicNeighbours(topic, store.listTopics());
      const rows = entries(found.map((entry) => entry.topic));
      return found.map((entry, index) => ({
        topic: rows[index],
        score: entry.score,
        sharedWords: entry.sharedWords,
        sharedSources: entry.sharedSources,
      }));
    });
    if (!result.ok) return result.reply;
    return reply.send(result.value);
  });

  app.post<{ Params: { id: string } }>('/api/topics/:id/merge', async (request, reply) => {
    const into = asRecord(request.body)?.into;
    if (typeof into !== 'string' || into === '')
      return error(reply, 400, 'into : le topic qui garde les contributions');
    const result = await orError(reply, () => {
      const from = topicOf(request.params.id);
      const target = topicOf(into);
      if (from.id === target.id) throw new TopicError(409, 'Un topic ne fusionne pas avec lui-même');
      if (from.mergedInto !== null) throw new TopicError(409, 'Ce topic est déjà fusionné dans un autre');
      if (target.status !== 'active') throw new TopicError(409, 'Le topic qui reçoit la fusion est archivé');
      const merged = store.mergeTopics(from.id, target.id, now());
      syncSlackWatches(notifier, store.getTopic(from.id) as Topic);
      syncSlackWatches(notifier, merged);
      return entryOf(merged);
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.send(result.value);
  });

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>(
    '/api/topics/:id/items',
    async (request, reply) => {
      const query = parseItemsQuery(request.query);
      if ('error' in query) return error(reply, 400, query.error);
      const result = await orError(reply, () => {
        const topic = topicOf(request.params.id);
        const page: TopicItemsPage = store.topicItemsPage(topic.id, query.value);
        return page;
      });
      return result.ok ? reply.send(result.value) : result.reply;
    },
  );

  app.get<{ Querystring: { unclassified?: string } }>('/api/topic-items', async (request, reply) => {
    if (request.query.unclassified !== '1') return error(reply, 400, 'unclassified=1 est le seul filtre');
    return reply.send(store.unclassifiedItems());
  });

  app.post<{ Params: { id: string } }>('/api/topic-items/:id/attach', async (request, reply) => {
    const topicId = asRecord(request.body)?.topicId;
    if (typeof topicId !== 'string' || topicId === '')
      return error(reply, 400, 'topicId : le topic qui reçoit l’élément');
    const result = await orError(reply, () => {
      const item = store.getItem(request.params.id);
      if (item === null) throw new TopicError(404, 'Élément introuvable');
      const topic = topicOf(topicId);
      if (topic.status !== 'active') throw new TopicError(409, 'Ce topic est archivé');
      if (!store.attachItem(item.id, topic.id, 'manual', null, now()))
        throw new TopicError(409, 'Cet élément est déjà rattaché à un topic');
      return store.getItem(item.id);
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.send(result.value);
  });

  app.delete<{ Params: { id: string } }>('/api/topic-items/:id', async (request, reply) => {
    const result = await orError(reply, () => {
      const item = store.getItem(request.params.id);
      if (item === null) throw new TopicError(404, 'Élément introuvable');
      if (item.topicId !== null)
        throw new TopicError(409, 'Seul un élément à classer s’ignore : celui-ci est une contribution');
      store.deleteItem(item.id);
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/topics/:id/seen', async (request, reply) => {
    const result = await orError(reply, () => {
      const topic = store.markSeen(request.params.id, now());
      if (topic === null) throw new TopicError(404, 'Topic introuvable');
      return entryOf(topic);
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.send(result.value);
  });

  // [SPEC-TP-7] « Créer une tâche »: a task of the project of the topic, linked to it, or of the global backlog when the
  // topic has no project (a task of that backlog has no project to link from: it carries the title of the topic).
  app.post<{ Params: { id: string } }>('/api/topics/:id/tasks', async (request, reply) => {
    const result = await orError(reply, () => {
      const topic = topicOf(request.params.id);
      const text = taskText(asRecord(request.body)?.text);
      if (text === null) throw new TopicError(400, `Le texte doit contenir entre 1 et ${MAX_TASK_LENGTH} caractères`);
      if (topic.projectId === null) {
        const labelled = `${text} (topic « ${topic.title} »)`;
        const task = db.createGlobalTask(labelled.length <= MAX_TASK_LENGTH ? labelled : text, null);
        return { global: true, task };
      }
      const task = db.createTask(topic.projectId, text, null);
      store.addSource(topic.id, { kind: 'task', ref: task.id }, now());
      topics.taskLinked(topic.id, task);
      broadcast({ type: 'task', task });
      changed();
      return { global: false, task };
    });
    return result.ok ? reply.code(201).send(result.value) : result.reply;
  });

  // [SPEC-TP-7] « Résumer sur Slack » and « Poser sur Slack »: a direct message to the owner, never a channel, only when
  // the owner clicks. Slack not set up, or refusing, is told in the answer.
  app.post<{ Params: { id: string } }>('/api/topics/:id/slack', async (request, reply) => {
    const result = await orError(reply, async () => {
      const topic = topicOf(request.params.id);
      const body = asRecord(request.body);
      const projectName = topic.projectId === null ? null : (db.getProject(topic.projectId)?.name ?? null);
      let text: string;
      if (body?.kind === 'summary') {
        const synthesis = parseSynthesis(topic.synthesis);
        if (synthesis === null) throw new TopicError(409, 'Ce topic n’a pas encore de synthèse');
        text = topicSummaryMessage(topic, projectName, synthesisLines(synthesis));
      } else if (body?.kind === 'question') {
        const question = typeof body.question === 'string' ? body.question.trim() : '';
        if (question === '' || question.length > SYNTHESIS_STATEMENT_MAX)
          throw new TopicError(400, `question attendue, de 1 à ${SYNTHESIS_STATEMENT_MAX} caractères`);
        text = topicQuestionMessage(topic, projectName, question);
      } else throw new TopicError(400, 'kind est summary ou question');
      if (!notifier.status().enabled)
        throw new TopicError(409, 'Slack n’est pas configuré sur cette machine : rien n’a été envoyé');
      try {
        await notifier.topicMessage(text);
      } catch (cause) {
        throw new TopicError(
          502,
          `Slack n’a pas reçu le message : ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    });
    return result.ok ? reply.code(204).send() : result.reply;
  });

  // [SPEC-TP-5] A session follows a topic: its next turn reads the synthesis, then the news of each version.
  const subscriberId = (body: unknown): string => {
    const id = asRecord(body)?.sessionId;
    if (typeof id !== 'string' || id.trim() === '') throw new TopicError(400, 'sessionId attendu');
    return id;
  };
  const subscribers = (topicId: string) => ({ subscribers: store.subscribersOf(topicId) });

  app.post<{ Params: { id: string } }>('/api/topics/:id/subscriptions', async (request, reply) => {
    const result = await orError(reply, () => {
      const topic = topicOf(request.params.id);
      if (topic.status !== 'active') throw new TopicError(409, 'Un topic archivé n’a plus de session abonnée');
      const sessionId = subscriberId(request.body);
      if (db.getSession(sessionId) === null) throw new TopicError(404, 'Session introuvable');
      const created = store.subscribe(topic.id, sessionId, 0, now());
      return { created, ...subscribers(topic.id) };
    });
    if (!result.ok) return result.reply;
    if (result.value.created) changed();
    return reply.code(result.value.created ? 201 : 200).send({ subscribers: result.value.subscribers });
  });

  app.delete<{ Params: { id: string } }>('/api/topics/:id/subscriptions', async (request, reply) => {
    const result = await orError(reply, () => {
      const topic = topicOf(request.params.id);
      if (!store.unsubscribe(topic.id, subscriberId(request.body)))
        throw new TopicError(404, 'Cette session n’est pas abonnée à ce topic');
      return subscribers(topic.id);
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.send(result.value);
  });

  const proposalOf = (id: string) => {
    const proposal = store.getProposal(id);
    if (proposal === null) throw new TopicError(404, 'Proposition introuvable');
    if (proposal.status !== 'open') throw new TopicError(409, 'Cette proposition est déjà réglée');
    return proposal;
  };
  /** The items of a proposal that still wait: the retention or a hand may have taken some away. */
  const waitingItems = (itemIds: string[]) =>
    itemIds.flatMap((id) => {
      const item = store.getItem(id);
      return item !== null && item.topicId === null ? [item] : [];
    });

  app.get<{ Querystring: { status?: string } }>('/api/topic-proposals', async (request, reply) => {
    const status = request.query.status ?? 'open';
    if (status !== 'open' && status !== 'created' && status !== 'attached' && status !== 'ignored')
      return error(reply, 400, 'status est open, created, attached ou ignored');
    const entries: TopicProposalEntry[] = store.listProposals(status).map((proposal) => ({
      ...proposal,
      items: proposal.itemIds.flatMap((id) => store.getItem(id) ?? []),
    }));
    return reply.send(entries);
  });

  app.post<{ Params: { id: string } }>('/api/topic-proposals/:id/create', async (request, reply) => {
    const parsed = parseProposalCreate(request.body);
    if ('error' in parsed) return error(reply, 400, parsed.error);
    const result = await orError(reply, () => {
      const proposal = proposalOf(request.params.id);
      const items = waitingItems(proposal.itemIds);
      if (items.length === 0) throw new TopicError(409, 'Les éléments de cette proposition ne sont plus à classer');
      const projectId = parsed.value.projectId === undefined ? proposal.projectId : parsed.value.projectId;
      if (projectId !== null && db.getProject(projectId) === null) throw new TopicError(404, 'Projet introuvable');
      const settings = projectSettings(projectId);
      const created = store.createTopic(
        {
          title: parsed.value.title ?? proposal.title,
          description: parsed.value.description ?? proposal.description,
          keywords: parsed.value.keywords,
          projectId,
          threshold: settings?.threshold,
          accepts: settings?.sources,
        },
        now(),
      );
      db.transaction(() => {
        for (const item of items) store.attachItem(item.id, created.id, 'manual', null, now());
        store.settleProposal(proposal.id, 'created');
      });
      return entryOf(store.getTopic(created.id) as Topic);
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.code(201).send(result.value);
  });

  app.post<{ Params: { id: string } }>('/api/topic-proposals/:id/attach', async (request, reply) => {
    const topicId = asRecord(request.body)?.topicId;
    if (typeof topicId !== 'string' || topicId === '')
      return error(reply, 400, 'topicId : le topic qui reçoit les éléments');
    const result = await orError(reply, () => {
      const proposal = proposalOf(request.params.id);
      const topic = topicOf(topicId);
      if (topic.status !== 'active') throw new TopicError(409, 'Ce topic est archivé');
      db.transaction(() => {
        for (const item of waitingItems(proposal.itemIds)) store.attachItem(item.id, topic.id, 'manual', null, now());
        store.settleProposal(proposal.id, 'attached');
      });
      return entryOf(store.getTopic(topic.id) as Topic);
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.send(result.value);
  });

  app.post<{ Params: { id: string } }>('/api/topic-proposals/:id/ignore', async (request, reply) => {
    const result = await orError(reply, () => {
      const proposal = proposalOf(request.params.id);
      store.settleProposal(proposal.id, 'ignored');
    });
    if (!result.ok) return result.reply;
    changed();
    return reply.code(204).send();
  });

  app.get<{ Querystring: { eventKey?: string } }>('/api/meetings/notes', async (request, reply) => {
    const eventKey = request.query.eventKey?.trim() ?? '';
    if (eventKey === '') return error(reply, 400, 'eventKey : la réunion dont on lit la note');
    const note = store.getNote(eventKey);
    return note === null ? error(reply, 404, 'Pas de note pour cette réunion') : reply.send({ note });
  });

  app.post('/api/meetings/notes', async (request, reply) => {
    const parsed = parseNoteInput(request.body);
    if ('error' in parsed) return error(reply, 400, parsed.error);
    // The collector tells the clients when the note becomes, or changes, a contribution.
    const result = await orError(reply, () => topics.meetingNote(parsed.value));
    if (!result.ok) return result.reply;
    return reply.send({ note: result.value.note, topicId: result.value.item?.topicId ?? null });
  });
}
