import type { Topic } from '../shared/topics.ts';
import type { SlackNotifier } from './slack.ts';
import type { TopicStore } from './topic-store.ts';
import { slackTimestampNow } from './slack-format.ts';

/** The channel and thread a Slack source names: `C0123ABC` is a top level, `C0123ABC:1700000000.000100` a thread. */
export function parseSlackRef(ref: string): { channel: string; threadTs: string | null } {
  const [channel, threadTs] = ref.split(':');
  return { channel, threadTs: threadTs ?? null };
}

/**
 * [SPEC-TP-2] [SPEC-TP-6] Makes the Slack watches of a topic what its sources say: one per Slack source while the topic
 * is active, none once it is archived (its sources are stopped). A watch starts at `since`: what was said before the
 * topic followed the thread is not collected. Throws the notifier's error when Slack cannot be read.
 */
export function syncSlackWatches(notifier: SlackNotifier, topic: Topic, since = slackTimestampNow()): void {
  const wanted =
    topic.status === 'active'
      ? topic.sources.filter((source) => source.kind === 'slack').map((source) => parseSlackRef(source.ref))
      : [];
  const current = notifier.topicWatches(topic.id);
  const same = (
    watch: { channel: string; threadTs: string | null },
    other: { channel: string; threadTs: string | null },
  ) => watch.channel === other.channel && watch.threadTs === other.threadTs;
  for (const watch of current)
    if (!wanted.some((other) => same(watch, other))) notifier.removeTopicWatches(topic.id, watch.id);
  for (const target of wanted)
    if (!current.some((watch) => same(watch, target)))
      notifier.addTopicWatch(topic.id, { channel: target.channel, threadTs: target.threadTs, since });
}

/**
 * At start-up: the watches of every topic are made what its sources say, so that a lost state file, a Slack set up since
 * or a topic archived while the server was off leave nothing wrong. A topic whose watches cannot be made is told to
 * `onError`, and the others go on.
 */
export function restoreTopicWatches(
  notifier: SlackNotifier,
  store: TopicStore,
  onError: (cause: unknown) => void,
): void {
  for (const topic of store.listTopics()) {
    try {
      syncSlackWatches(notifier, topic);
    } catch (cause) {
      onError(cause);
    }
  }
}
