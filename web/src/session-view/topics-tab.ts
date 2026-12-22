import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { plural } from '../format.ts';
import type { InspectorTabInfo } from './Inspector.tsx';

// [SPEC-TP-7] The tab « Topics » of the inspector of a session: the topics it reads, and the ones it could read.

/** The topics a session is subscribed to, the active ones first, each by title. */
export const subscribedTopics = (entries: readonly TopicListEntry[], sessionId: string): TopicListEntry[] =>
  entries
    .filter((entry) => entry.subscribers.includes(sessionId))
    .sort(
      (a, b) =>
        Number(a.status === 'archived') - Number(b.status === 'archived') || a.title.localeCompare(b.title, 'fr'),
    );

/** The active topics a session could follow: those of its project and those of no project, not followed yet. */
export const subscribableTopics = (
  entries: readonly TopicListEntry[],
  session: { id: string; projectId: string },
): TopicListEntry[] =>
  entries
    .filter(
      (entry) =>
        entry.status === 'active' &&
        !entry.subscribers.includes(session.id) &&
        (entry.projectId === null || entry.projectId === session.projectId),
    )
    .sort((a, b) => a.title.localeCompare(b.title, 'fr'));

/** What the tab shows on its label: how many topics the session reads, and a mark when they could not be read. */
export function topicsTab(reading: { error: string | null; missing: boolean }, subscribed: number): InspectorTabInfo {
  return {
    id: 'topics',
    label: 'Topics',
    badge: reading.error !== null ? '!' : subscribed > 0 ? String(subscribed) : undefined,
    tone: reading.error !== null ? 'alert' : undefined,
    title:
      reading.error !== null
        ? `Topics indisponibles : ${reading.error}`
        : reading.missing
          ? 'Topics indisponibles sur cette machine'
          : `Topics que cette session lit : ${plural(subscribed, 'topic')}`,
  };
}
