// [SPEC-TP-7] [SPEC-TP-9] What the routes of the topics answer, read by the web interface: forgiving, one entry at a
// time (an entry that does not follow the contract is dropped), and null when the whole answer is not the expected one.
import { asNullableNumber, asNullableString, asNumber, asString, isRecord, parseItems, type Parser } from './parse.ts';
import type { TopicProposalEntry } from './topic-api.ts';
import { ATTACH_MODES, ITEM_SOURCES, type ProposalStatus, type TopicItem, type TopicStatus } from './topics.ts';

const PROPOSAL_STATUSES: readonly ProposalStatus[] = ['open', 'created', 'attached', 'ignored'];

export function parseTopicItem(v: unknown): TopicItem | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const source = ITEM_SOURCES.find((candidate) => candidate === v.source);
  const text = asString(v.text);
  const occurredAt = asNumber(v.occurredAt);
  const collectedAt = asNumber(v.collectedAt);
  if (id === null || source === undefined || text === null || occurredAt === null || collectedAt === null) return null;
  return {
    id,
    source,
    sourceRef: asNullableString(v.sourceRef) ?? null,
    projectId: asNullableString(v.projectId) ?? null,
    sessionId: asNullableString(v.sessionId) ?? null,
    author: asNullableString(v.author) ?? null,
    text,
    url: asNullableString(v.url) ?? null,
    occurredAt,
    collectedAt,
    topicId: asNullableString(v.topicId) ?? null,
    attachMode: ATTACH_MODES.find((candidate) => candidate === v.attachMode) ?? null,
    score: asNullableNumber(v.score) ?? null,
    nearestTopicId: asNullableString(v.nearestTopicId) ?? null,
    nearestScore: asNullableNumber(v.nearestScore) ?? null,
    lotId: asNullableNumber(v.lotId) ?? null,
  };
}

export function parseTopicProposal(v: unknown): TopicProposalEntry | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const title = asString(v.title);
  const status = PROPOSAL_STATUSES.find((candidate) => candidate === v.status);
  const score = asNumber(v.score);
  const createdAt = asNumber(v.createdAt);
  if (id === null || title === null || status === undefined || score === null || createdAt === null) return null;
  return {
    id,
    projectId: asNullableString(v.projectId) ?? null,
    title,
    description: asString(v.description) ?? '',
    itemIds: Array.isArray(v.itemIds) ? v.itemIds.filter((item): item is string => typeof item === 'string') : [],
    score,
    status,
    createdAt,
    notifiedAt: asNullableNumber(v.notifiedAt) ?? null,
    items: parseItems(v.items, parseTopicItem),
  };
}

/** `GET /api/topic-proposals`. */
export const parseTopicProposals: Parser<TopicProposalEntry[]> = (v) =>
  Array.isArray(v) ? parseItems(v, parseTopicProposal) : null;

/** A topic to pick: what a search field lists to attach something to it. */
export interface TopicChoice {
  id: string;
  title: string;
  projectId: string | null;
  status: TopicStatus;
}

function parseTopicChoice(v: unknown): TopicChoice | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const title = asString(v.title);
  const status = v.status === 'active' || v.status === 'archived' ? v.status : null;
  if (id === null || title === null || status === null) return null;
  return { id, title, projectId: asNullableString(v.projectId) ?? null, status };
}

/** `GET /api/topics`: the topics, reduced to what a choice needs. */
export const parseTopicChoices: Parser<TopicChoice[]> = (v) =>
  isRecord(v) && Array.isArray(v.topics) ? parseItems(v.topics, parseTopicChoice) : null;
