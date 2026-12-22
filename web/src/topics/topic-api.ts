import { api, apiParsed, apiPath } from '../api.ts';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { parseTopicEntry, parseTopicItemList, parseTopicList } from '../../../shared/topic-views.ts';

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
