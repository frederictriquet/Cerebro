import type { TopicListEntry } from '../../../shared/topic-api.ts';
import {
  CLASSIFIED_SOURCES,
  TOPIC_DESCRIPTION_MAX,
  TOPIC_KEYWORDS_MAX,
  TOPIC_KEYWORD_MAX,
  type ClassifiedSource,
  type TopicSource,
} from '../../../shared/topics.ts';
import type { TopicNeighbourEntry } from '../../../shared/topic-views.ts';
import { formatDateTime, plural } from '../format.ts';
import type { TopicFeedFields } from './topic-api.ts';

// [SPEC-TP-7] The tab « Alimentation » of a topic: what feeds it, how it is told apart from the others, who it is close to.

/** What the fields of the form hold: text, as typed. */
export interface FeedDraft {
  description: string;
  keywords: string;
  threshold: string;
}

export const feedDraft = (topic: Pick<TopicListEntry, 'description' | 'keywords' | 'threshold'>): FeedDraft => ({
  description: topic.description,
  keywords: topic.keywords.join(', '),
  threshold: String(topic.threshold),
});

/** The fields that differ from the topic, or the reason why the draft cannot be saved. */
export function readFeedDraft(
  topic: Pick<TopicListEntry, 'description' | 'keywords' | 'threshold'>,
  draft: FeedDraft,
): { error: string } | { fields: TopicFeedFields } {
  const description = draft.description.trim();
  if (description.length > TOPIC_DESCRIPTION_MAX)
    return { error: `La description compte ${TOPIC_DESCRIPTION_MAX} caractères au plus` };
  const keywords = [
    ...new Set(
      draft.keywords
        .split(',')
        .map((word) => word.trim())
        .filter((word) => word !== ''),
    ),
  ];
  if (keywords.length > TOPIC_KEYWORDS_MAX) return { error: `Au plus ${TOPIC_KEYWORDS_MAX} mots-clés` };
  if (keywords.some((word) => word.length > TOPIC_KEYWORD_MAX))
    return { error: `Un mot-clé compte ${TOPIC_KEYWORD_MAX} caractères au plus` };
  const threshold = Number(draft.threshold.trim().replace(',', '.'));
  // An empty field reads as 0, which is refused with the rest.
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1)
    return { error: 'Le seuil est un nombre supérieur à 0 et au plus 1' };
  const fields: TopicFeedFields = {};
  if (description !== topic.description) fields.description = description;
  if (keywords.join('\n') !== topic.keywords.join('\n')) fields.keywords = keywords;
  if (threshold !== topic.threshold) fields.threshold = threshold;
  return { fields };
}

/** The sources accepted once `source` is toggled, in the order of the screen. */
export const toggleAccepted = (accepts: readonly ClassifiedSource[], source: ClassifiedSource): ClassifiedSource[] =>
  CLASSIFIED_SOURCES.filter((candidate) =>
    candidate === source ? !accepts.includes(candidate) : accepts.includes(candidate),
  );

/** The branches and the files a topic follows; the other sources are in the tab « Liens ». */
export const trackedSources = (sources: readonly TopicSource[]): TopicSource[] =>
  sources.filter((source) => source.kind === 'branch' || source.kind === 'file');

export const TRACKED_KINDS = [
  { value: 'branch', label: 'Branche' },
  { value: 'file', label: 'Fichier' },
] as const;

export const trackedKindLabel = (source: TopicSource): string => (source.kind === 'file' ? 'Fichier' : 'Branche');

/** What a neighbour has in common with the topic: « 40 % des mots · fix, agenda · 1 source commune ». */
export function neighbourLine(neighbour: Pick<TopicNeighbourEntry, 'score' | 'sharedWords' | 'sharedSources'>): string {
  const parts = [`${Math.round(neighbour.score * 100)} % des mots`];
  if (neighbour.sharedWords.length > 0) parts.push(neighbour.sharedWords.join(', '));
  if (neighbour.sharedSources > 0) parts.push(plural(neighbour.sharedSources, 'source commune', 'sources communes'));
  return parts.join(' · ');
}

/** Both ways a merge can go between the topic and a neighbour: the one that is merged is archived. */
export const mergeChoices = (
  topic: Pick<TopicListEntry, 'id' | 'title'>,
  neighbour: Pick<TopicListEntry, 'id' | 'title'>,
): { from: string; into: string; label: string; done: string }[] => [merge(topic, neighbour), merge(neighbour, topic)];

const merge = (from: Pick<TopicListEntry, 'id' | 'title'>, into: Pick<TopicListEntry, 'id' | 'title'>) => ({
  from: from.id,
  into: into.id,
  label: `Fusionner « ${from.title} » dans « ${into.title} »`,
  done: `« ${from.title} » est fusionné dans « ${into.title} » et archivé.`,
});

/** Days an item « À classer » is kept when the topic has no project to say it ([SPEC-TP-6]). */
export const DEFAULT_KEEP_DAYS = 30;

const DAY_MS = 86_400_000;

/**
 * What is kept of a topic and for how long: the contributions as long as it exists, the items « À classer » of its
 * project, and the day it is archived without a contribution (the machine setting `archiveDays`, null while unread).
 */
export function retentionLines({
  topic,
  keepDays,
  archiveDays,
  now,
}: {
  topic: Pick<TopicListEntry, 'status' | 'createdAt' | 'lastContributionAt'>;
  keepDays: number | null;
  archiveDays: number | null;
  now: number;
}): string[] {
  const lines = [
    'Les contributions sont gardées tant que le topic existe ; supprimer le topic les supprime avec ses versions.',
    `Les éléments « À classer » sont gardés ${plural(keepDays ?? DEFAULT_KEEP_DAYS, 'jour')} (réglage « Topics du projet »).`,
  ];
  if (topic.status !== 'active' || archiveDays === null) return lines;
  const due = (topic.lastContributionAt ?? topic.createdAt) + archiveDays * DAY_MS;
  lines.push(
    `Archivé après ${plural(archiveDays, 'jour')} sans contribution (réglage « Topics de la machine ») : ${
      due <= now ? 'échéance dépassée, au prochain passage du minuteur' : `échéance le ${formatDateTime(due)}`
    }.`,
  );
  return lines;
}

const plain = ({ kind, ref }: TopicSource): TopicSource => ({ kind, ref });
const same = (a: TopicSource, b: TopicSource): boolean => a.kind === b.kind && a.ref === b.ref;

/** The whole list a PATCH names (what is absent is stopped) once `gone` is stopped. */
export const withoutSource = (sources: readonly TopicSource[], gone: TopicSource): TopicSource[] =>
  sources.filter((source) => !same(source, gone)).map(plain);

/** The whole list a PATCH names once `added` is followed; null when it already is. */
export const withSource = (sources: readonly TopicSource[], added: TopicSource): TopicSource[] | null =>
  sources.some((source) => same(source, added)) ? null : [...sources.map(plain), plain(added)];
