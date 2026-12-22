// [SPEC-TP-1] [SPEC-TP-8] [SPEC-TP-10] The vocabulary of the topics: what is collected, how it is attached and what a
// project asks for. Reading is forgiving, field by field, because a row or a file can come from an older version;
// a patch is strict and says what is wrong.

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Where an item comes from ([SPEC-TP-2]). `ci`: the final state of a pipeline; `turn`: the end of a turn of a session. */
export const ITEM_SOURCES = ['slack', 'ci', 'prompt', 'turn', 'meeting', 'file', 'task'] as const;
export type ItemSource = (typeof ITEM_SOURCES)[number];

/** The sources a batch may attach an item from. A tracked file and a linked task attach by rule only. */
export const CLASSIFIED_SOURCES = ['slack', 'ci', 'prompt', 'turn', 'meeting'] as const;
export type ClassifiedSource = (typeof CLASSIFIED_SOURCES)[number];

/** [SPEC-TP-1] Names of the sources in the interface. */
export const SOURCE_LABELS: Readonly<Record<ItemSource, string>> = {
  slack: 'Slack',
  ci: 'CI',
  prompt: 'Prompts',
  turn: 'Sessions',
  meeting: 'Réunions',
  file: 'Fichiers',
  task: 'Tâches',
};

/** What a topic follows by itself ([SPEC-TP-10], `topic_sources.kind`). */
export const TOPIC_SOURCE_KINDS = ['slack', 'branch', 'file', 'task', 'meeting'] as const;
export type TopicSourceKind = (typeof TOPIC_SOURCE_KINDS)[number];

/**
 * [SPEC-TP-1] How an item joined its topic: by thread, by branch, session subscribed, tracked file, linked task, followed
 * meeting (all by rule); classified; by hand.
 */
export const ATTACH_MODES = ['thread', 'branch', 'session', 'file', 'task', 'meeting', 'classified', 'manual'] as const;
export type AttachMode = (typeof ATTACH_MODES)[number];
export const RULE_MODES: readonly AttachMode[] = ['thread', 'branch', 'session', 'file', 'task', 'meeting'];

/** [SPEC-TP-2] The text of an item is kept up to this length, as an end of turn is. */
export const ITEM_TEXT_MAX = 4_000;
export const TOPIC_TITLE_MAX = 120;
export const TOPIC_DESCRIPTION_MAX = 2_000;
export const TOPIC_KEYWORDS_MAX = 20;
export const TOPIC_KEYWORD_MAX = 40;
/** [SPEC-TP-1] */
export const DEFAULT_THRESHOLD = 0.75;
/** [SPEC-TP-3] */
export const AUTO_CREATE_SCORE = 0.9;

export type TopicStatus = 'active' | 'archived';

export interface TopicSource {
  kind: TopicSourceKind;
  /** Slack: `<channel>` or `<channel>:<thread>`; branch: a branch name; file: a path of the project; task: a task id; meeting: an event key. */
  ref: string;
}

export interface Topic {
  id: string;
  slug: string;
  projectId: string | null;
  title: string;
  description: string;
  keywords: string[];
  threshold: number;
  status: TopicStatus;
  followed: boolean;
  /** Last time the owner opened the topic; its news are the contributions that came after. */
  seenAt: number | null;
  mergedInto: string | null;
  /** The current synthesis, as the JSON the synthesis step writes; null before the first one. */
  synthesis: string | null;
  synthesisVersion: number;
  /** The sources a batch may attach to this topic. */
  accepts: ClassifiedSource[];
  createdAt: number;
  updatedAt: number;
  lastContributionAt: number | null;
  sources: TopicSource[];
}

export interface TopicItem {
  id: string;
  source: ItemSource;
  /** What identifies the item at its source (a Slack message, a pipeline watch…); an item with a reference is stored once. */
  sourceRef: string | null;
  projectId: string | null;
  sessionId: string | null;
  author: string | null;
  text: string;
  url: string | null;
  occurredAt: number;
  collectedAt: number;
  /** Null: « À classer » (waiting for a batch when `lotId` is null, tried by `lotId` otherwise). */
  topicId: string | null;
  attachMode: AttachMode | null;
  score: number | null;
  nearestTopicId: string | null;
  nearestScore: number | null;
  lotId: number | null;
}

export type ProposalStatus = 'open' | 'created' | 'attached' | 'ignored';

export interface TopicProposal {
  id: string;
  projectId: string | null;
  title: string;
  description: string;
  itemIds: string[];
  score: number;
  status: ProposalStatus;
  createdAt: number;
  /** When the owner was told by direct message ([SPEC-SL-3]); null: not yet, or not to be. */
  notifiedAt: number | null;
}

/**
 * Where an item comes from, for « at least N threads or sources »: the thread of a Slack message when its link names
 * one (`thread_ts`), else its channel; the source for everything else.
 */
export function originOf(item: TopicItem): string {
  if (item.source !== 'slack') return item.source;
  const thread = item.url === null ? null : /[?&]thread_ts=([0-9.]+)/.exec(item.url)?.[1];
  if (thread !== null && thread !== undefined) return `slack:${thread}`;
  return `slack:${(item.sourceRef ?? '').split(':')[0]}`;
}

/** An open proposal as the message that tells the owner about it describes it. */
export interface ProposalNotice {
  id: string;
  projectId: string | null;
  title: string;
  /** Items the proposal gathers, and the distinct threads or sources they come from. */
  items: number;
  sources: number;
}

export interface TopicLot {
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

export interface MeetingNote {
  id: string;
  eventKey: string;
  title: string;
  /** Start of the meeting, epoch milliseconds. */
  start: number;
  text: string;
  createdAt: number;
  updatedAt: number;
}

/** [SPEC-TP-8] What a project asks for: Projet › Topics du projet. */
export interface TopicProjectSettings {
  /** Sources a new topic of the project accepts from a batch. */
  sources: ClassifiedSource[];
  /** Threshold of a new topic. */
  threshold: number;
  /** Days an item « À classer » is kept ([SPEC-TP-6]). */
  keepUnclassifiedDays: number;
  /** The news of a topic are added before the first message of each turn of a session subscribed to it ([SPEC-TP-5]). */
  injectNews: boolean;
}

export const DEFAULT_TOPIC_PROJECT_SETTINGS: Readonly<TopicProjectSettings> = {
  sources: [...CLASSIFIED_SOURCES],
  threshold: DEFAULT_THRESHOLD,
  keepUnclassifiedDays: 30,
  injectNews: true,
};

const TOPIC_PROJECT_KEYS = Object.keys(DEFAULT_TOPIC_PROJECT_SETTINGS);
export const MAX_KEEP_DAYS = 365;

const isScore = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1;
const isDays = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_KEEP_DAYS;

/** The classified sources a list names, in the order of `CLASSIFIED_SOURCES`, or null when it names anything else. */
export function readSources(v: unknown): ClassifiedSource[] | null {
  if (!Array.isArray(v) || !v.every((entry) => CLASSIFIED_SOURCES.includes(entry as ClassifiedSource))) return null;
  return CLASSIFIED_SOURCES.filter((source) => v.includes(source));
}

/** Reads stored or received settings; a missing or invalid field takes its default. */
export function parseTopicProjectSettings(v: unknown): TopicProjectSettings {
  const d = DEFAULT_TOPIC_PROJECT_SETTINGS;
  if (!isRecord(v)) return { ...d, sources: [...d.sources] };
  return {
    sources: readSources(v.sources) ?? [...d.sources],
    threshold: isScore(v.threshold) ? v.threshold : d.threshold,
    keepUnclassifiedDays: isDays(v.keepUnclassifiedDays) ? v.keepUnclassifiedDays : d.keepUnclassifiedDays,
    injectNews: typeof v.injectNews === 'boolean' ? v.injectNews : d.injectNews,
  };
}

/** A patch of the topic settings of a project; `null` gives the defaults again. */
export function patchTopicProjectSettings(
  previous: TopicProjectSettings,
  raw: unknown,
): TopicProjectSettings | null | { error: string } {
  if (raw === null) return null;
  if (!isRecord(raw) || Object.keys(raw).some((key) => !TOPIC_PROJECT_KEYS.includes(key)))
    return { error: 'Réglages des topics invalides' };
  const merged: TopicProjectSettings = { ...previous, sources: [...previous.sources] };
  if ('sources' in raw) {
    const sources = readSources(raw.sources);
    if (sources === null) return { error: `Les sources sont à choisir parmi ${CLASSIFIED_SOURCES.join(', ')}` };
    merged.sources = sources;
  }
  if ('threshold' in raw) {
    if (!isScore(raw.threshold)) return { error: 'Le seuil est un nombre supérieur à 0 et au plus 1' };
    merged.threshold = raw.threshold;
  }
  if ('keepUnclassifiedDays' in raw) {
    if (!isDays(raw.keepUnclassifiedDays))
      return { error: `La conservation est un nombre entier de jours, de 1 à ${MAX_KEEP_DAYS}` };
    merged.keepUnclassifiedDays = raw.keepUnclassifiedDays;
  }
  if ('injectNews' in raw) {
    if (typeof raw.injectNews !== 'boolean') return { error: 'injectNews attend vrai ou faux' };
    merged.injectNews = raw.injectNews;
  }
  return merged;
}

/** The URL-safe name of a topic: lower case, accents dropped, words joined by « - », at most 60 characters. */
export function topicSlug(title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return slug === '' ? 'topic' : slug;
}

/** `<channel>` for the top level of a channel, `<channel>:<thread>` for a thread: the `ref` of a Slack source. */
export function slackSourceRef(channel: string, threadTs: string | null): string {
  return threadTs === null ? channel : `${channel}:${threadTs}`;
}

/** An item text cut to `ITEM_TEXT_MAX` characters, with an ellipsis when it was cut. */
export function clipItemText(text: string): string {
  return text.length > ITEM_TEXT_MAX ? `${text.slice(0, ITEM_TEXT_MAX - 1)}…` : text;
}
