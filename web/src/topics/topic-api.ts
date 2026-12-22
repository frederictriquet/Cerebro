import { api, apiParsed, apiPath } from '../api.ts';
import type { TopicItemsPage, TopicListEntry } from '../../../shared/topic-api.ts';
import type { SynthesisVersion } from '../../../shared/topic-synthesis.ts';
import type { ClassifiedSource, ItemSource, TopicSource, TopicStatus } from '../../../shared/topics.ts';
import {
  parseSynthesisVersions,
  parseTopicNeighbours,
  type TopicNeighbourEntry,
  parseTopicTaskMade,
  type TopicTaskMade,
  parseTopicEntry,
  parseTopicItemList,
  parseTopicItemsPage,
  parseTopicList,
} from '../../../shared/topic-views.ts';

// [SPEC-TP-7] [SPEC-TP-9] The calls of the Topics space. The server broadcasts `{ type: 'topics' }` after each change,
// which the store counts and the lists read again: nothing is kept here.

const send = (method: string, body?: unknown) => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export const loadTopicList = () => apiParsed('/api/topics?status=all', parseTopicList);
export const loadUnclassifiedItems = () => apiParsed('/api/topic-items?unclassified=1', parseTopicItemList);

export async function createTopic(fields: { title: string; projectId: string | null }): Promise<TopicListEntry> {
  return apiParsed('/api/topics', parseTopicEntry, send('POST', fields));
}

/** « Rattacher à… » on an item « À classer ». */
export async function attachItem(itemId: string, topicId: string): Promise<void> {
  await api(apiPath`/api/topic-items/${itemId}/attach`, send('POST', { topicId }));
}

/** « Ignorer » an item « À classer »: it is deleted. */
export async function ignoreItem(itemId: string): Promise<void> {
  await api(apiPath`/api/topic-items/${itemId}`, send('DELETE'));
}

/** « Suivre un fil Slack »: the thread joins the sources of the topic, and the server starts to watch it. */
export async function followSlackThread(
  topic: Pick<TopicListEntry, 'id' | 'title' | 'sources'>,
  ref: string,
): Promise<void> {
  if (topic.sources.some((source) => source.kind === 'slack' && source.ref === ref))
    throw new Error(`« ${topic.title} » suit déjà ce fil`);
  await api(apiPath`/api/topics/${topic.id}`, send('PATCH', { sources: [...topic.sources, { kind: 'slack', ref }] }));
}

/** « Versions de la synthèse »: the latest first. */
export const loadTopicVersions = (topicId: string): Promise<SynthesisVersion[]> =>
  apiParsed(apiPath`/api/topics/${topicId}/versions`, parseSynthesisVersions);

/** A page of the chronology of a topic, newest first: `before` is the `next` of the page before. */
export function loadTopicItems(
  topicId: string,
  { source, before, limit }: { source: ItemSource | null; before: string | null; limit: number },
): Promise<TopicItemsPage> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (source !== null) query.set('source', source);
  if (before !== null) query.set('before', before);
  return apiParsed(`${apiPath`/api/topics/${topicId}/items`}?${query.toString()}`, parseTopicItemsPage);
}

/** Opening a topic marks it seen: what arrived before is no longer « new ». */
export async function markTopicSeen(topicId: string): Promise<void> {
  await api(apiPath`/api/topics/${topicId}/seen`, send('POST'));
}

/** « Suivre » and « Ne plus suivre » in the header of a topic. */
export async function setTopicFollowed(topicId: string, followed: boolean): Promise<void> {
  await api(apiPath`/api/topics/${topicId}`, send('PATCH', { followed }));
}

/** « Résumer sur Slack » (`summary`) and « Poser sur Slack » (`question`): a direct message to the owner. */
export async function sendToSlack(
  topicId: string,
  message: { kind: 'summary' } | { kind: 'question'; question: string },
): Promise<void> {
  await api(apiPath`/api/topics/${topicId}/slack`, send('POST', message));
}

/** « Créer une tâche »: a task of the project of the topic, linked to it; of the global backlog for a topic of no project. */
export const createTaskFromTopic = (topicId: string, text: string): Promise<TopicTaskMade> =>
  apiParsed(apiPath`/api/topics/${topicId}/tasks`, parseTopicTaskMade, send('POST', { text }));

/** « Injecter dans une session… »: the session reads the synthesis of the topic at its next turn. */
export async function subscribeSession(topicId: string, sessionId: string): Promise<void> {
  await api(apiPath`/api/topics/${topicId}/subscriptions`, send('POST', { sessionId }));
}

/** The session stops reading the topic. */
export async function unsubscribeSession(topicId: string, sessionId: string): Promise<void> {
  await api(apiPath`/api/topics/${topicId}/subscriptions`, send('DELETE', { sessionId }));
}

/** What the tab « Alimentation » can change of a topic: `PATCH /api/topics/:id`, `sources` being the whole list. */
export interface TopicFeedFields {
  description?: string;
  keywords?: string[];
  threshold?: number;
  accepts?: ClassifiedSource[];
  sources?: TopicSource[];
  status?: TopicStatus;
}

export async function patchTopic(topicId: string, fields: TopicFeedFields): Promise<void> {
  await api(apiPath`/api/topics/${topicId}`, send('PATCH', fields));
}

/** The topics close to this one, the candidates of a merge. */
export const loadTopicNeighbours = (topicId: string): Promise<TopicNeighbourEntry[]> =>
  apiParsed(apiPath`/api/topics/${topicId}/neighbours`, parseTopicNeighbours);

/** « Proposer une fusion »: the contributions, the sources and the subscriptions of `fromId` pass to `intoId`. */
export async function mergeTopic(fromId: string, intoId: string): Promise<void> {
  await api(apiPath`/api/topics/${fromId}/merge`, send('POST', { into: intoId }));
}
