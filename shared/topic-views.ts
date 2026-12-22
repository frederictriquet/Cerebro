// [SPEC-TP-7] [SPEC-TP-9] What the routes of the topics answer, read by the web interface: forgiving, one entry at a
// time (an entry that does not follow the contract is dropped), and null when the whole answer is not the expected one.
import { asNullableNumber, asNullableString, asNumber, asString, isRecord, parseItems, type Parser } from './parse.ts';
import type { TopicItemsPage, TopicList, TopicListEntry, TopicProposalEntry } from './topic-api.ts';
import type { SynthesisAddition, SynthesisVersion } from './topic-synthesis.ts';
import { parseTopicMachineSettings, type TopicMachineSettings } from './topic-settings.ts';
import {
  ATTACH_MODES,
  DEFAULT_THRESHOLD,
  ITEM_SOURCES,
  TOPIC_SOURCE_KINDS,
  readSources,
  type ItemSource,
  type ProposalStatus,
  type TopicItem,
  type TopicSource,
  type TopicStatus,
} from './topics.ts';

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

/** `GET /api/topic-settings`: the settings of the machine, why the file could not be read, whether the batches are held. */
export interface TopicSettingsView {
  settings: TopicMachineSettings;
  error: string | null;
  held: boolean;
  /** Items waiting for a batch. */
  pending: number;
}

export const parseTopicSettingsView: Parser<TopicSettingsView> = (v) => {
  if (!isRecord(v) || !isRecord(v.settings) || typeof v.held !== 'boolean') return null;
  const pending = asNumber(v.pending);
  if (pending === null) return null;
  return {
    settings: parseTopicMachineSettings(v.settings),
    error: asNullableString(v.error) ?? null,
    held: v.held,
    pending,
  };
};

/** One line of « Collecte et classement »: a batch. */
export interface TopicLotEntry {
  id: number;
  startedAt: number;
  finishedAt: number | null;
  items: number;
  byRule: number;
  classified: number;
  unclassified: number;
  proposals: number;
  error: string | null;
}

/** What the batches are doing now. */
export interface TopicClassifierStatus {
  running: boolean;
  waitingQuota: boolean;
  nextPassAt: number | null;
  failures: number;
}

export interface TopicCollectError {
  source: string;
  message: string;
  at: number;
}

/** `GET /api/topic-lots`. */
export interface TopicLotsView {
  lots: TopicLotEntry[];
  status: TopicClassifierStatus;
  errors: TopicCollectError[];
}

function parseTopicLot(v: unknown): TopicLotEntry | null {
  if (!isRecord(v)) return null;
  const id = asNumber(v.id);
  const startedAt = asNumber(v.startedAt);
  const items = asNumber(v.items);
  const byRule = asNumber(v.byRule);
  const classified = asNumber(v.classified);
  const unclassified = asNumber(v.unclassified);
  const proposals = asNumber(v.proposals);
  if (
    id === null ||
    startedAt === null ||
    items === null ||
    byRule === null ||
    classified === null ||
    unclassified === null ||
    proposals === null
  )
    return null;
  return {
    id,
    startedAt,
    finishedAt: asNullableNumber(v.finishedAt) ?? null,
    items,
    byRule,
    classified,
    unclassified,
    proposals,
    error: asNullableString(v.error) ?? null,
  };
}

function parseCollectError(v: unknown): TopicCollectError | null {
  if (!isRecord(v)) return null;
  const source = asString(v.source);
  const message = asString(v.message);
  const at = asNumber(v.at);
  return source === null || message === null || at === null ? null : { source, message, at };
}

export const parseTopicLots: Parser<TopicLotsView> = (v) => {
  if (!isRecord(v) || !isRecord(v.status)) return null;
  const { status } = v;
  const failures = asNumber(status.failures);
  if (typeof status.running !== 'boolean' || typeof status.waitingQuota !== 'boolean' || failures === null) return null;
  return {
    lots: parseItems(v.lots, parseTopicLot),
    status: {
      running: status.running,
      waitingQuota: status.waitingQuota,
      nextPassAt: asNullableNumber(status.nextPassAt) ?? null,
      failures,
    },
    errors: parseItems(v.errors, parseCollectError),
  };
};

function parseTopicSourceEntry(v: unknown): TopicSource | null {
  if (!isRecord(v)) return null;
  const kind = TOPIC_SOURCE_KINDS.find((candidate) => candidate === v.kind);
  const ref = asString(v.ref);
  return kind === undefined || ref === null ? null : { kind, ref };
}

/** A topic of the list: the topic, what it holds, what is new in it and who follows it. */
export function parseTopicEntry(v: unknown): TopicListEntry | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const slug = asString(v.slug);
  const title = asString(v.title);
  const status = v.status === 'active' || v.status === 'archived' ? v.status : null;
  const createdAt = asNumber(v.createdAt);
  const updatedAt = asNumber(v.updatedAt);
  const items = asNumber(v.items);
  const unseen = asNumber(v.unseen);
  if (
    id === null ||
    slug === null ||
    title === null ||
    status === null ||
    createdAt === null ||
    updatedAt === null ||
    items === null ||
    unseen === null
  )
    return null;
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  const bySource: Partial<Record<ItemSource, number>> = {};
  if (isRecord(v.bySource))
    for (const source of ITEM_SOURCES) {
      const count = asNumber(v.bySource[source]);
      if (count !== null && count > 0) bySource[source] = count;
    }
  return {
    id,
    slug,
    projectId: asNullableString(v.projectId) ?? null,
    title,
    description: asString(v.description) ?? '',
    keywords: strings(v.keywords),
    threshold: asNumber(v.threshold) ?? DEFAULT_THRESHOLD,
    status,
    followed: v.followed !== false,
    seenAt: asNullableNumber(v.seenAt) ?? null,
    mergedInto: asNullableString(v.mergedInto) ?? null,
    synthesis: asNullableString(v.synthesis) ?? null,
    synthesisVersion: asNumber(v.synthesisVersion) ?? 0,
    accepts: readSources(v.accepts) ?? [],
    createdAt,
    updatedAt,
    lastContributionAt: asNullableNumber(v.lastContributionAt) ?? null,
    sources: parseItems(v.sources, parseTopicSourceEntry),
    items,
    unseen,
    bySource,
    subscribers: strings(v.subscribers),
  };
}

/** `GET /api/topics`. */
export const parseTopicList: Parser<TopicList> = (v) => {
  if (!isRecord(v) || !Array.isArray(v.topics)) return null;
  const unclassified = asNumber(v.unclassified);
  return unclassified === null ? null : { topics: parseItems(v.topics, parseTopicEntry), unclassified };
};

/** `GET /api/topic-items?unclassified=1`. */
export const parseTopicItemList: Parser<TopicItem[]> = (v) => (Array.isArray(v) ? parseItems(v, parseTopicItem) : null);

/** One page of the chronology of a topic: the items, and the cursor of the next page (null at the end). */
export const parseTopicItemsPage: Parser<TopicItemsPage> = (v) => {
  if (!isRecord(v) || !Array.isArray(v.items)) return null;
  if (v.next !== null && typeof v.next !== 'string') return null;
  return { items: parseItems(v.items, parseTopicItem), next: v.next };
};

function parseSynthesisAddition(v: unknown): SynthesisAddition | null {
  if (!isRecord(v)) return null;
  const ref = asString(v.ref);
  const text = asString(v.text);
  if (ref === null || text === null || (v.kind !== 'decision' && v.kind !== 'fact')) return null;
  return { kind: v.kind, ref, text };
}

function parseSynthesisVersion(v: unknown): SynthesisVersion | null {
  if (!isRecord(v)) return null;
  const topicId = asString(v.topicId);
  const version = asNumber(v.version);
  const contributions = asNumber(v.contributions);
  const createdAt = asNumber(v.createdAt);
  if (topicId === null || version === null || contributions === null || createdAt === null) return null;
  return { topicId, version, added: parseItems(v.added, parseSynthesisAddition), contributions, createdAt };
}

/** The versions of the synthesis of a topic, the latest first, as `GET /api/topics/:id/versions` answers. */
export const parseSynthesisVersions: Parser<SynthesisVersion[]> = (v) =>
  Array.isArray(v) ? parseItems(v, parseSynthesisVersion) : null;

/** What « Créer une tâche » made: a task of the project of the topic (linked to it) or of the global backlog. */
export interface TopicTaskMade {
  global: boolean;
  taskId: string;
  /** The project of a task linked to the topic; null for a task of the global backlog. */
  projectId: string | null;
}

export const parseTopicTaskMade: Parser<TopicTaskMade> = (v) => {
  if (!isRecord(v) || typeof v.global !== 'boolean' || !isRecord(v.task)) return null;
  const taskId = asString(v.task.id);
  if (taskId === null) return null;
  return { global: v.global, taskId, projectId: v.global ? null : asString(v.task.projectId) };
};

/** A topic close to another, a candidate of a merge: `GET /api/topics/:id/neighbours`. */
export interface TopicNeighbourEntry {
  topic: TopicListEntry;
  /** Share of the words (title and keywords) the two topics have in common, 0 to 1. */
  score: number;
  sharedWords: string[];
  /** Sources both topics follow. */
  sharedSources: number;
}

function parseNeighbour(v: unknown): TopicNeighbourEntry | null {
  if (!isRecord(v)) return null;
  const topic = parseTopicEntry(v.topic);
  const score = asNumber(v.score);
  const sharedSources = asNumber(v.sharedSources);
  if (topic === null || score === null || sharedSources === null || !Array.isArray(v.sharedWords)) return null;
  return {
    topic,
    score,
    sharedWords: v.sharedWords.filter((word): word is string => typeof word === 'string'),
    sharedSources,
  };
}

export const parseTopicNeighbours: Parser<TopicNeighbourEntry[]> = (v) =>
  Array.isArray(v) ? parseItems(v, parseNeighbour) : null;
