import type { TopicListEntry } from '../../../shared/topic-api.ts';
import type { TopicItem } from '../../../shared/topics.ts';
import { inScope, visibleTopics } from './topic-list-model.ts';

// [SPEC-TP-7] What the rail, the strip and the panel « Topics actifs » of the home read of the topics of a scope.

/** Topics shown in the panel of the home before « Tous les topics ». */
export const HOME_TOPICS_MAX = 8;

/** The topics of the scope that are followed, active and have news since they were last read. */
export const enrichedTopics = (entries: readonly TopicListEntry[], projectId: string | null): TopicListEntry[] =>
  inScope(entries, projectId).filter((entry) => entry.status === 'active' && entry.followed && entry.unseen > 0);

/** The active topics of the scope, the latest contribution first. */
export const activeTopics = (entries: readonly TopicListEntry[], projectId: string | null): TopicListEntry[] =>
  visibleTopics(inScope(entries, projectId), 'all', '');

/** The items « À classer » of the scope: those of the project and those of no project; every item for « Tous ». */
export const itemsInScope = (items: readonly TopicItem[], projectId: string | null): TopicItem[] =>
  projectId === null ? [...items] : items.filter((item) => item.projectId === null || item.projectId === projectId);

/** « À classer »: the proposals (of every project) and the items of the scope, as the section of the space counts them. */
export const toClassify = (proposals: number, items: readonly TopicItem[], projectId: string | null): number =>
  proposals + itemsInScope(items, projectId).length;
