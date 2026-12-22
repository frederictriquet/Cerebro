// [SPEC-TP-6] [SPEC-TP-7] The topics close to a topic, found by the code alone (no agent): the candidates of a merge.
import type { Topic } from './topics.ts';

/** A topic needs this share of the words of both titles and keywords in common to be a neighbour without a shared source. */
export const NEIGHBOUR_MIN_SCORE = 0.25;
export const NEIGHBOURS_MAX = 5;
const WORD_MIN = 3;

export interface TopicNeighbour {
  topic: Topic;
  /** Share of the words (title and keywords) the two topics have in common, 0 to 1. */
  score: number;
  sharedWords: string[];
  /** Sources (a Slack thread, a branch, a file…) both topics follow. */
  sharedSources: number;
}

const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function wordsOf(topic: Topic): Set<string> {
  const words = fold(`${topic.title} ${topic.keywords.join(' ')}`).split(/[^a-z0-9]+/);
  return new Set(words.filter((word) => word.length >= WORD_MIN));
}

/**
 * The active topics of the same project (or of none, on either side) that share a source with `topic`, or a share of
 * their words of at least `NEIGHBOUR_MIN_SCORE`; the ones that share sources first, then the closest. An archived
 * topic has no neighbours: it is merged already, or put aside.
 */
export function topicNeighbours(topic: Topic, others: readonly Topic[]): TopicNeighbour[] {
  if (topic.status !== 'active') return [];
  const mine = wordsOf(topic);
  const found: TopicNeighbour[] = [];
  for (const other of others) {
    if (other.id === topic.id || other.status !== 'active') continue;
    if (topic.projectId !== null && other.projectId !== null && topic.projectId !== other.projectId) continue;
    const theirs = wordsOf(other);
    const sharedWords = [...mine].filter((word) => theirs.has(word)).sort();
    const union = new Set([...mine, ...theirs]).size;
    const score = union === 0 ? 0 : sharedWords.length / union;
    const sharedSources = other.sources.filter((source) =>
      topic.sources.some((own) => own.kind === source.kind && own.ref === source.ref),
    ).length;
    if (sharedSources > 0 || score >= NEIGHBOUR_MIN_SCORE)
      found.push({ topic: other, score, sharedWords, sharedSources });
  }
  return found
    .sort(
      (a, b) =>
        b.sharedSources - a.sharedSources || b.score - a.score || a.topic.title.localeCompare(b.topic.title, 'fr'),
    )
    .slice(0, NEIGHBOURS_MAX);
}
