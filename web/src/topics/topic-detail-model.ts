import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { parseSynthesis, type Synthesis, type SynthesisVersion } from '../../../shared/topic-synthesis.ts';
import type { ItemSource, TopicItem } from '../../../shared/topics.ts';
import { formatDateTime, plural, relativeTime, sessionTitle } from '../format.ts';

// [SPEC-TP-7] The detail of a topic: the lines its synthesis, its versions and its chronology show.

/** The filters of the chronology: « Tout », then one source each. */
export const TIMELINE_FILTERS: readonly { value: ItemSource | 'all'; label: string }[] = [
  { value: 'all', label: 'Tout' },
  { value: 'slack', label: 'Slack' },
  { value: 'ci', label: 'CI' },
  { value: 'prompt', label: 'Prompts' },
  { value: 'meeting', label: 'Réunions' },
  { value: 'turn', label: 'Sessions' },
];

/** What a page of the chronology asks for: a page, then more up to this many items when the list is read again. */
export const TIMELINE_PAGE = 50;

/** The synthesis of a topic, null before the first one (or when what is stored no longer reads). */
export const synthesisOf = (topic: Pick<TopicListEntry, 'synthesis'>): Synthesis | null =>
  parseSynthesis(topic.synthesis);

/** « mise à jour il y a 2 min · 2 contributions intégrées »; the versions are the latest first. */
export function synthesisLine(
  topic: Pick<TopicListEntry, 'synthesis'>,
  versions: readonly SynthesisVersion[] | null,
  now: number,
): string {
  if (topic.synthesis === null) return 'pas encore de synthèse';
  const latest = versions?.[0];
  if (latest === undefined) return '';
  return `mise à jour ${relativeTime(latest.createdAt, now)} · ${plural(latest.contributions, 'contribution intégrée', 'contributions intégrées')}`;
}

/** « + D5, fait « flux ICS 403 » · 2 contributions »: what a version added and how much it had read. */
export function versionLine(version: Pick<SynthesisVersion, 'added' | 'contributions'>): string {
  const added = version.added.map((entry) => (entry.kind === 'decision' ? entry.ref : `fait « ${entry.ref} »`));
  const head = added.length === 0 ? 'texte mis à jour' : `+ ${added.join(', ')}`;
  return `${head} · ${plural(version.contributions, 'contribution')}`;
}

export const versionDate = (version: Pick<SynthesisVersion, 'createdAt'>): string => formatDateTime(version.createdAt);

/** What the chronology shows next to a contribution: the decisions and the facts of the synthesis that rest on it. */
export function itemMarks(synthesis: Synthesis | null, itemId: string): string[] {
  if (synthesis === null) return [];
  return [
    ...synthesis.decisions.filter((decision) => decision.itemIds.includes(itemId)).map((decision) => decision.id),
    ...synthesis.facts.filter((fact) => fact.itemIds.includes(itemId)).map((fact) => `fait : ${fact.label}`),
  ];
}

/** A contribution is new when it was collected after the owner last opened the topic (always, for a topic never opened). */
export const isNewItem = (item: Pick<TopicItem, 'collectedAt'>, openedSeenAt: number | null): boolean =>
  openedSeenAt === null || item.collectedAt > openedSeenAt;

/** The link of a contribution when it is a web address, null otherwise. */
export const safeUrl = (item: Pick<TopicItem, 'url'>): string | null =>
  item.url !== null && /^https?:\/\//i.test(item.url) ? item.url : null;

/** The sessions subscribed to a topic, by name; one that is no longer in the list is told as such, without a link. */
export const subscriberNames = (
  ids: readonly string[],
  sessions: readonly { id: string; title: string }[],
): { id: string; title: string; known: boolean }[] =>
  ids.map((id) => {
    const session = sessions.find((candidate) => candidate.id === id);
    return session === undefined
      ? { id, title: 'Session terminée ou supprimée', known: false }
      : { id, title: sessionTitle(session.title), known: true };
  });

/** « 2 sessions abonnées », or that no session follows the topic. */
export const subscribersLine = (count: number): string =>
  count === 0 ? 'aucune session abonnée' : plural(count, 'session abonnée', 'sessions abonnées');
