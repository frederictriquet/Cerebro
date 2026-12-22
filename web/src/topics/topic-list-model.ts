import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { ITEM_SOURCES, SOURCE_LABELS, type ItemSource, type TopicItem } from '../../../shared/topics.ts';
import { relativeTime } from '../format.ts';

// [SPEC-TP-7] What the list of topics shows and the lines of « À classer »: pure, so that the screens only lay them out.

export type TopicTab = 'followed' | 'all' | 'archived';

export const TOPIC_TABS: readonly { value: TopicTab; label: string }[] = [
  { value: 'followed', label: 'Suivis' },
  { value: 'all', label: 'Tous' },
  { value: 'archived', label: 'Archivés' },
];

/** The topics of a scope: those of the project and those of no project; every topic for « Tous » (`projectId` null). */
export function inScope(entries: readonly TopicListEntry[], projectId: string | null): TopicListEntry[] {
  return projectId === null
    ? [...entries]
    : entries.filter((entry) => entry.projectId === null || entry.projectId === projectId);
}

const inTab = (entry: TopicListEntry, tab: TopicTab): boolean =>
  tab === 'archived' ? entry.status === 'archived' : entry.status === 'active' && (tab === 'all' || entry.followed);

/** « Suivis 8 · Tous 12 · Archivés 5 »: « Suivis » are the active topics the owner follows, « Tous » every active one. */
export function tabCounts(entries: readonly TopicListEntry[]): Record<TopicTab, number> {
  return {
    followed: entries.filter((entry) => inTab(entry, 'followed')).length,
    all: entries.filter((entry) => inTab(entry, 'all')).length,
    archived: entries.filter((entry) => inTab(entry, 'archived')).length,
  };
}

const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** The topics of a tab that contain every word of `query` in their title or keywords (accents and case aside), the latest contribution first. */
export function visibleTopics(entries: readonly TopicListEntry[], tab: TopicTab, query: string): TopicListEntry[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const found = entries.filter((entry) => {
    if (!inTab(entry, tab)) return false;
    const text = fold(`${entry.title} ${entry.keywords.join(' ')}`);
    return words.every((word) => text.includes(word));
  });
  return found.sort(
    (a, b) => (b.lastContributionAt ?? 0) - (a.lastContributionAt ?? 0) || a.title.localeCompare(b.title, 'fr'),
  );
}

/** The contributions of a topic by source, in the order of the sources, without the sources that have none. */
export function sourceCounts(
  entry: Pick<TopicListEntry, 'bySource'>,
): { source: ItemSource; label: string; count: number }[] {
  return ITEM_SOURCES.flatMap((source) => {
    const count = entry.bySource[source] ?? 0;
    return count > 0 ? [{ source, label: SOURCE_LABELS[source], count }] : [];
  });
}

export function lastContribution(entry: Pick<TopicListEntry, 'lastContributionAt'>, now: number): string {
  return entry.lastContributionAt === null ? 'aucune contribution' : relativeTime(entry.lastContributionAt, now);
}

/** `text` on one line, cut at `max` characters with an ellipsis. */
export const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The title a topic created from an item starts with: its first line, cut. */
export function titleFromItem(item: Pick<TopicItem, 'text'>): string {
  return clip(item.text.split('\n').find((line) => line.trim() !== '') ?? '', 120) || 'Nouveau topic';
}

/** « Slack · Ana » then the text of an item « À classer », on one line each. */
export function itemHeading(item: Pick<TopicItem, 'source' | 'author'>): string {
  return item.author === null ? SOURCE_LABELS[item.source] : `${SOURCE_LABELS[item.source]} · ${item.author}`;
}

export const itemExcerpt = (item: Pick<TopicItem, 'text'>): string => clip(item.text, 160);

const formatScore = (score: number): string => String(Math.round(score * 100) / 100).replace('.', ',');

/** What the batches found for an item that stays « À classer »: the nearest topic and how near, or that none waits. */
export function nearestLine(
  item: Pick<TopicItem, 'lotId' | 'nearestTopicId' | 'nearestScore'>,
  titleOf: (topicId: string) => string | null,
): string {
  if (item.lotId === null) return 'en attente du prochain lot';
  const title = item.nearestTopicId === null ? null : titleOf(item.nearestTopicId);
  if (title === null || item.nearestScore === null) return 'aucun topic proche, seul sur ce sujet';
  return `topic le plus proche : ${title}, ${formatScore(item.nearestScore)}`;
}
