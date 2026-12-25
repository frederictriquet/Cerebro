// [SPEC-TP-5] What a session reads of the active topics (`GET /api/topic-session/:id`, `bin/cerebro-topic`, `cerebro_topic`):
// the active list with subscription state (subscribed topics first, then by French title), and the full synthesis of one
// active topic by slug, advancing `last_version` when the session follows it.

import { synthesisLines } from '../shared/topic-news.ts';
import { parseSynthesis } from '../shared/topic-synthesis.ts';
import type { Topic } from '../shared/topics.ts';
import type { TopicStore } from './topic-store.ts';

export interface SessionTopicEntry {
  slug: string;
  title: string;
  version: number;
  updatedAt: number;
  subscribed: boolean;
  received: number | null;
}

export interface SessionTopicView {
  topic: SessionTopicEntry;
  text: string | null;
}

export type SessionTopicReadResult =
  { ok: true; value: SessionTopicView } | { ok: false; status: 404; message: string };

function entryOf(topicStore: Pick<TopicStore, 'receivedVersion'>, sessionId: string, topic: Topic): SessionTopicEntry {
  const received = topicStore.receivedVersion(topic.id, sessionId);
  return {
    slug: topic.slug,
    title: topic.title,
    version: topic.synthesisVersion,
    updatedAt: topic.updatedAt,
    subscribed: received !== null,
    received,
  };
}

/**
 * [SPEC-TP-5] Active topics on this machine for `sessionId`: those the session follows first, then sorted by title (`fr`).
 */
export function listSessionTopics(
  topicStore: Pick<TopicStore, 'listTopics' | 'receivedVersion'>,
  sessionId: string,
): SessionTopicEntry[] {
  return topicStore
    .listTopics({ status: 'active' })
    .map((topic) => entryOf(topicStore, sessionId, topic))
    .sort((a, b) => Number(b.subscribed) - Number(a.subscribed) || a.title.localeCompare(b.title, 'fr'));
}

/**
 * [SPEC-TP-5] Full synthesis of an active topic by `slug` for `sessionId`. Reading it counts as receiving its current
 * synthesis version when the session follows the topic; unknown or archived topics return 404.
 */
export function readSessionTopic(
  topicStore: Pick<TopicStore, 'getTopicBySlug' | 'markReceived' | 'receivedVersion'>,
  sessionId: string,
  slug: string,
): SessionTopicReadResult {
  const topic = topicStore.getTopicBySlug(slug);
  if (topic === null || topic.status !== 'active') {
    return { ok: false, status: 404, message: 'Topic introuvable' };
  }
  const synthesis = parseSynthesis(topic.synthesis);
  // Nothing moves for a session that does not follow the topic, nor before a first version.
  topicStore.markReceived(sessionId, [{ topicId: topic.id, version: topic.synthesisVersion }]);
  return {
    ok: true,
    value: {
      topic: entryOf(topicStore, sessionId, topic),
      text: synthesis === null ? null : synthesisLines(synthesis).join('\n'),
    },
  };
}
