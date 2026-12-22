// [SPEC-TP-3] What a batch asks of the agent and what it may answer. The answer is read strictly: a word the schema does
// not allow is a failed batch, whose items wait for the next one.

/** Items classified by one batch, the oldest first. */
export const BATCH_ITEMS_MAX = 50;
/** Items already tried that a batch may still gather into a proposal. */
export const BATCH_LEFTOVER_MAX = 60;
/** The text of an item as the agent reads it. */
export const BATCH_TEXT_MAX = 600;
/** Proposals one batch may make. */
export const BATCH_PROPOSALS_MAX = 5;

export interface BatchAnswer {
  /** The item asked about. */
  id: string;
  /** The topic it belongs to; empty when none fits. */
  topicId: string;
  /** How sure the agent is, 0 to 1. */
  score: number;
}

export interface BatchProposal {
  title: string;
  description: string;
  keywords: string[];
  itemIds: string[];
  score: number;
}

export interface BatchResult {
  items: BatchAnswer[];
  proposals: BatchProposal[];
}

/** The answer of the agent does not follow the schema: the message names what is wrong, for « Collecte et classement ». */
export class BatchFormatError extends Error {}

function fail(message: string): never {
  throw new BatchFormatError(`Réponse du lot invalide : ${message}`);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function text(v: unknown, field: string, max: number): string {
  if (typeof v !== 'string') return fail(`${field} doit être un texte`);
  if (v.length > max) return fail(`${field} dépasse ${max} caractères`);
  return v.trim();
}

function score(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1)
    return fail(`${field} doit être un nombre de 0 à 1`);
  return v;
}

function list(v: unknown, field: string): unknown[] {
  if (!Array.isArray(v)) return fail(`${field} doit être une liste`);
  return v;
}

/** Reads the answer of a batch. An item named twice keeps its first answer. */
export function parseBatchResult(raw: unknown): BatchResult {
  if (!isRecord(raw)) return fail('un objet est attendu');
  const items: BatchAnswer[] = [];
  for (const entry of list(raw.items, 'items')) {
    if (!isRecord(entry)) return fail('chaque élément de items est un objet');
    const id = text(entry.id, 'items[].id', 200);
    if (id === '') return fail('items[].id est vide');
    if (items.some((answer) => answer.id === id)) continue;
    items.push({
      id,
      topicId: text(entry.topicId, 'items[].topicId', 200),
      score: score(entry.score, 'items[].score'),
    });
  }
  const proposals: BatchProposal[] = [];
  for (const entry of list(raw.proposals, 'proposals')) {
    if (!isRecord(entry)) return fail('chaque proposition est un objet');
    const title = text(entry.title, 'proposals[].title', 120);
    if (title === '') return fail('proposals[].title est vide');
    const keywords = list(entry.keywords, 'proposals[].keywords').map((word) =>
      text(word, 'proposals[].keywords[]', 40),
    );
    const itemIds = list(entry.itemIds, 'proposals[].itemIds').map((id) => text(id, 'proposals[].itemIds[]', 200));
    proposals.push({
      title,
      description: text(entry.description, 'proposals[].description', 2000),
      keywords: keywords.filter((word, index) => word !== '' && keywords.indexOf(word) === index),
      itemIds: itemIds.filter((id, index) => id !== '' && itemIds.indexOf(id) === index),
      score: score(entry.score, 'proposals[].score'),
    });
  }
  if (proposals.length > BATCH_PROPOSALS_MAX) return fail(`au plus ${BATCH_PROPOSALS_MAX} propositions`);
  return { items, proposals };
}
