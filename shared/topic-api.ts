import {
  CLASSIFIED_SOURCES,
  ITEM_SOURCES,
  TOPIC_DESCRIPTION_MAX,
  TOPIC_KEYWORDS_MAX,
  TOPIC_KEYWORD_MAX,
  TOPIC_SOURCE_KINDS,
  TOPIC_TITLE_MAX,
  readSources,
  type ClassifiedSource,
  type ItemSource,
  type Topic,
  type TopicItem,
  type TopicProposal,
  type TopicSource,
  type TopicStatus,
} from './topics.ts';

// [SPEC-TP-9] What `/api/topics*` sends and receives. A request is read strictly and says what is wrong; the answers
// are read in the interface by the same types.

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isScore = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1;

export type Parsed<T> = { value: T } | { error: string };

/** A topic as the list shows it: with what has arrived since the owner last opened it, and who is subscribed. */
export interface TopicListEntry extends Topic {
  /** Contributions. */
  items: number;
  /** Contributions that arrived after `seenAt`. */
  unseen: number;
  /** Contributions by source; a source without contribution is not there. */
  bySource: Partial<Record<ItemSource, number>>;
  /** Ids of the sessions subscribed to the topic. */
  subscribers: string[];
}

export interface TopicList {
  topics: TopicListEntry[];
  /** Items « À classer ». */
  unclassified: number;
}

/** One page of the chronology of a topic, newest first; `next` is the `before` of the following page, null at the end. */
export interface TopicItemsPage {
  items: TopicItem[];
  next: string | null;
}

export const TOPIC_ITEMS_PAGE_MAX = 200;
export const TOPIC_ITEMS_PAGE_DEFAULT = 50;
export const TOPIC_SOURCES_MAX = 50;
export const NOTE_KEY_MAX = 200;
export const NOTE_TITLE_MAX = 200;
export const NOTE_TEXT_MAX = 20_000;

const SLACK_REF = /^[A-Z0-9]{2,20}(:\d{1,12}\.\d{1,9})?$/;
const SOURCE_REF_MAX = 300;

/** A source a topic follows, with the shape its kind asks for; the existence of a task or a project is the server's check. */
export function parseTopicSource(raw: unknown): Parsed<TopicSource> {
  if (!isRecord(raw) || Object.keys(raw).some((key) => key !== 'kind' && key !== 'ref'))
    return { error: 'Une source est { kind, ref }' };
  const { kind } = raw;
  if (!TOPIC_SOURCE_KINDS.includes(kind as never))
    return { error: `Le type d’une source est à choisir parmi ${TOPIC_SOURCE_KINDS.join(', ')}` };
  if (typeof raw.ref !== 'string') return { error: 'La référence d’une source est un texte' };
  const ref = raw.ref.trim();
  if (ref === '' || ref.length > SOURCE_REF_MAX)
    return { error: `La référence d’une source compte de 1 à ${SOURCE_REF_MAX} caractères` };
  if (kind === 'slack' && !SLACK_REF.test(ref))
    return { error: 'Une source Slack est un canal (C0123ABC) ou un fil (C0123ABC:1700000000.000100)' };
  if (kind === 'branch' && /\s/.test(ref)) return { error: 'Un nom de branche ne contient pas d’espace' };
  if (
    kind === 'file' &&
    (ref.startsWith('/') || ref.includes('\\') || ref.split('/').includes('..') || ref.includes('\0'))
  )
    return { error: 'Un fichier suivi est un chemin relatif au dossier du projet' };
  return { value: { kind: kind as TopicSource['kind'], ref } };
}

function parseSources(raw: unknown): Parsed<TopicSource[]> {
  if (!Array.isArray(raw) || raw.length > TOPIC_SOURCES_MAX)
    return { error: `Les sources sont une liste de ${TOPIC_SOURCES_MAX} au plus` };
  const sources: TopicSource[] = [];
  for (const entry of raw) {
    const parsed = parseTopicSource(entry);
    if ('error' in parsed) return parsed;
    if (!sources.some((other) => other.kind === parsed.value.kind && other.ref === parsed.value.ref))
      sources.push(parsed.value);
  }
  return { value: sources };
}

function parseKeywords(raw: unknown): Parsed<string[]> {
  if (!Array.isArray(raw)) return { error: 'Les mots-clés sont une liste de textes' };
  const words: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') return { error: 'Les mots-clés sont une liste de textes' };
    const word = entry.trim();
    if (word === '') continue;
    if (word.length > TOPIC_KEYWORD_MAX) return { error: `Un mot-clé compte ${TOPIC_KEYWORD_MAX} caractères au plus` };
    if (!words.includes(word)) words.push(word);
  }
  if (words.length > TOPIC_KEYWORDS_MAX) return { error: `Au plus ${TOPIC_KEYWORDS_MAX} mots-clés` };
  return { value: words };
}

/** The fields a request may carry, each read the same way for a creation and for a patch. */
const FIELDS = [
  'title',
  'description',
  'keywords',
  'projectId',
  'threshold',
  'accepts',
  'followed',
  'sources',
] as const;

export interface TopicFields {
  title: string;
  description: string;
  keywords: string[];
  projectId: string | null;
  threshold: number;
  accepts: ClassifiedSource[];
  followed: boolean;
  sources: TopicSource[];
}

function readFields(raw: Record<string, unknown>, allowed: readonly string[]): Parsed<Partial<TopicFields>> {
  const fields: Partial<TopicFields> = {};
  if ('title' in raw && allowed.includes('title')) {
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (title === '' || title.length > TOPIC_TITLE_MAX)
      return { error: `Le titre compte de 1 à ${TOPIC_TITLE_MAX} caractères` };
    fields.title = title;
  }
  if ('description' in raw && allowed.includes('description')) {
    if (typeof raw.description !== 'string' || raw.description.length > TOPIC_DESCRIPTION_MAX)
      return { error: `La description compte ${TOPIC_DESCRIPTION_MAX} caractères au plus` };
    fields.description = raw.description.trim();
  }
  if ('keywords' in raw && allowed.includes('keywords')) {
    const keywords = parseKeywords(raw.keywords);
    if ('error' in keywords) return keywords;
    fields.keywords = keywords.value;
  }
  if ('projectId' in raw && allowed.includes('projectId')) {
    if (raw.projectId !== null && (typeof raw.projectId !== 'string' || raw.projectId === ''))
      return { error: 'Le projet est un identifiant, ou null pour un topic sans projet' };
    fields.projectId = raw.projectId;
  }
  if ('threshold' in raw && allowed.includes('threshold')) {
    if (!isScore(raw.threshold)) return { error: 'Le seuil est un nombre supérieur à 0 et au plus 1' };
    fields.threshold = raw.threshold;
  }
  if ('accepts' in raw && allowed.includes('accepts')) {
    const accepts = readSources(raw.accepts);
    if (accepts === null)
      return { error: `Les sources acceptées sont à choisir parmi ${CLASSIFIED_SOURCES.join(', ')}` };
    fields.accepts = accepts;
  }
  if ('followed' in raw && allowed.includes('followed')) {
    if (typeof raw.followed !== 'boolean') return { error: 'followed attend vrai ou faux' };
    fields.followed = raw.followed;
  }
  if ('sources' in raw && allowed.includes('sources')) {
    const sources = parseSources(raw.sources);
    if ('error' in sources) return sources;
    fields.sources = sources.value;
  }
  return { value: fields };
}

function unknownKey(raw: Record<string, unknown>, allowed: readonly string[]): string | null {
  return Object.keys(raw).find((key) => !allowed.includes(key)) ?? null;
}

/** `POST /api/topics`: a title, and whatever else the owner chose; the rest is up to the settings of the project. */
export function parseNewTopic(raw: unknown): Parsed<Partial<TopicFields> & { title: string }> {
  if (!isRecord(raw)) return { error: 'Corps invalide' };
  const unknown = unknownKey(raw, FIELDS);
  if (unknown !== null) return { error: `Champ inconnu : ${unknown}` };
  if (!('title' in raw)) return { error: 'Le titre est requis' };
  const fields = readFields(raw, FIELDS);
  if ('error' in fields) return fields;
  return { value: { ...fields.value, title: fields.value.title as string } };
}

export interface TopicPatch extends Partial<TopicFields> {
  status?: TopicStatus;
}

/** `PATCH /api/topics/:id`: the fields to change; `sources` is the whole list the topic must follow. */
export function parseTopicPatch(raw: unknown): Parsed<TopicPatch> {
  if (!isRecord(raw)) return { error: 'Corps invalide' };
  const allowed = [...FIELDS, 'status'];
  const unknown = unknownKey(raw, allowed);
  if (unknown !== null) return { error: `Champ inconnu : ${unknown}` };
  const fields = readFields(raw, FIELDS);
  if ('error' in fields) return fields;
  const patch: TopicPatch = { ...fields.value };
  if ('status' in raw) {
    if (raw.status !== 'active' && raw.status !== 'archived') return { error: 'Le statut est active ou archived' };
    patch.status = raw.status;
  }
  return Object.keys(patch).length === 0 ? { error: 'Rien à modifier' } : { value: patch };
}

/** A proposal as the list shows it, with the items it gathers (those that still exist). */
export interface TopicProposalEntry extends TopicProposal {
  items: TopicItem[];
}

/** `POST /api/topic-proposals/:id/create`: what the owner changes of the topic the proposal describes. */
export function parseProposalCreate(
  raw: unknown,
): Parsed<Partial<Pick<TopicFields, 'title' | 'description' | 'keywords' | 'projectId'>>> {
  if (raw === undefined || raw === null) return { value: {} };
  if (!isRecord(raw)) return { error: 'Corps invalide' };
  const allowed = ['title', 'description', 'keywords', 'projectId'];
  const unknown = unknownKey(raw, allowed);
  if (unknown !== null) return { error: `Champ inconnu : ${unknown}` };
  return readFields(raw, allowed);
}

export interface NoteInput {
  eventKey: string;
  title: string;
  start: number;
  text: string;
}

/** `POST /api/meetings/notes`. */
export function parseNoteInput(raw: unknown): Parsed<NoteInput> {
  if (!isRecord(raw)) return { error: 'Corps invalide' };
  const unknown = unknownKey(raw, ['eventKey', 'title', 'start', 'text']);
  if (unknown !== null) return { error: `Champ inconnu : ${unknown}` };
  const eventKey = typeof raw.eventKey === 'string' ? raw.eventKey.trim() : '';
  if (eventKey === '' || eventKey.length > NOTE_KEY_MAX)
    return { error: `La clé de la réunion compte de 1 à ${NOTE_KEY_MAX} caractères` };
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (title === '' || title.length > NOTE_TITLE_MAX)
    return { error: `Le titre de la réunion compte de 1 à ${NOTE_TITLE_MAX} caractères` };
  if (typeof raw.start !== 'number' || !Number.isSafeInteger(raw.start) || raw.start < 0)
    return { error: 'Le début de la réunion est un instant en millisecondes' };
  if (typeof raw.text !== 'string' || raw.text.length > NOTE_TEXT_MAX)
    return { error: `Le texte de la note compte ${NOTE_TEXT_MAX} caractères au plus` };
  return { value: { eventKey, title, start: raw.start, text: raw.text } };
}

/** The query of `GET /api/topics/:id/items`. */
export function parseItemsQuery(
  query: unknown,
): Parsed<{ before: string | null; limit: number; source: ItemSource | null }> {
  const q = isRecord(query) ? query : {};
  const before = q.before === undefined ? null : String(q.before);
  if (before !== null && !/^\d{1,16}\.\d{1,16}$/.test(before))
    return { error: 'before est le next de la page précédente' };
  const limit = q.limit === undefined ? TOPIC_ITEMS_PAGE_DEFAULT : Number(q.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > TOPIC_ITEMS_PAGE_MAX)
    return { error: `limit est un nombre de 1 à ${TOPIC_ITEMS_PAGE_MAX}` };
  if (q.source !== undefined && !ITEM_SOURCES.includes(q.source as ItemSource))
    return { error: `source est à choisir parmi ${ITEM_SOURCES.join(', ')}` };
  return { value: { before, limit, source: q.source === undefined ? null : (q.source as ItemSource) } };
}
