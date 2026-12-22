// [SPEC-TP-4] The synthesis of a topic: what the agent is asked, how its answer is read, and how the code builds the
// synthesis from it. The agent writes the text and proposes what is new; the code owns the structure: the numbers of the
// decisions, the citations, what a version adds.

export const SYNTHESIS_ITEMS_MAX = 40;
export const SYNTHESIS_TEXT_MAX = 4000;
export const SYNTHESIS_NEW_DECISIONS_MAX = 10;
export const SYNTHESIS_QUESTIONS_MAX = 20;
export const SYNTHESIS_FACTS_MAX = 30;
export const SYNTHESIS_ACTIONS_MAX = 10;
export const SYNTHESIS_STATEMENT_MAX = 500;
export const SYNTHESIS_LABEL_MAX = 80;
export const SYNTHESIS_ACTION_KINDS = ['task', 'subscribe', 'other'] as const;
export type SynthesisActionKind = (typeof SYNTHESIS_ACTION_KINDS)[number];

export interface SynthesisDecision {
  /** « D1 », « D2 »… given by the code, kept from one version to the next. */
  id: string;
  /** The day it was taken, `YYYY-MM-DD`. */
  date: string;
  statement: string;
  /** The contributions it comes from. */
  itemIds: string[];
}

export interface SynthesisFact {
  /** What the chronology shows next to a contribution (« fait : flux ICS »). */
  label: string;
  text: string;
  itemIds: string[];
}

/** A suggestion the owner may follow with a click; nothing is done without it. */
export interface SynthesisAction {
  kind: SynthesisActionKind;
  label: string;
}

export interface Synthesis {
  text: string;
  decisions: SynthesisDecision[];
  questions: string[];
  facts: SynthesisFact[];
  actions: SynthesisAction[];
}

/** One decision or fact a version brings: the line a session reads at the start of its turn. */
export interface SynthesisAddition {
  kind: 'decision' | 'fact';
  ref: string;
  text: string;
}

/** What the agent answers: the new decisions only, the rest as the complete current lists. */
export interface SynthesisAnswer {
  text: string;
  newDecisions: { date: string; statement: string; itemIds: string[] }[];
  questions: string[];
  facts: SynthesisFact[];
  actions: SynthesisAction[];
}

/** One version of the synthesis of a topic, kept with what it added and how many contributions it had read. */
export interface SynthesisVersion {
  topicId: string;
  version: number;
  added: SynthesisAddition[];
  /** Contributions of the topic a synthesis had read once this version was made. */
  contributions: number;
  createdAt: number;
}

export class SynthesisFormatError extends Error {
  constructor(message: string) {
    super(`Réponse de synthèse invalide : ${message}.`);
    this.name = 'SynthesisFormatError';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (message: string): never => {
  throw new SynthesisFormatError(message);
};

function list(v: unknown, field: string): unknown[] {
  if (!Array.isArray(v)) return fail(`${field} doit être une liste`);
  return v;
}

function text(v: unknown, field: string): string {
  if (typeof v !== 'string') return fail(`${field} doit être un texte`);
  return v.trim();
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function ids(v: unknown, field: string): string[] {
  const out: string[] = [];
  for (const entry of list(v, field)) {
    const id = text(entry, `${field}[]`);
    if (id !== '' && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Reads the answer of the agent. A field of the wrong type is an error; a text that is too long is cut. */
export function parseSynthesisAnswer(raw: unknown): SynthesisAnswer {
  if (!isRecord(raw)) return fail('un objet est attendu');
  const body = clip(text(raw.text, 'text'), SYNTHESIS_TEXT_MAX);
  if (body === '') return fail('text est vide');
  const newDecisions = list(raw.newDecisions, 'newDecisions').map((entry) => {
    if (!isRecord(entry)) return fail('chaque décision est un objet');
    return {
      date: text(entry.date, 'newDecisions[].date'),
      statement: clip(text(entry.statement, 'newDecisions[].statement'), SYNTHESIS_STATEMENT_MAX),
      itemIds: ids(entry.itemIds, 'newDecisions[].itemIds'),
    };
  });
  const questions = list(raw.questions, 'questions').map((entry) =>
    clip(text(entry, 'questions[]'), SYNTHESIS_STATEMENT_MAX),
  );
  const facts = list(raw.facts, 'facts').map((entry) => {
    if (!isRecord(entry)) return fail('chaque fait est un objet');
    return {
      label: clip(text(entry.label, 'facts[].label'), SYNTHESIS_LABEL_MAX),
      text: clip(text(entry.text, 'facts[].text'), SYNTHESIS_STATEMENT_MAX),
      itemIds: ids(entry.itemIds, 'facts[].itemIds'),
    };
  });
  const actions = list(raw.actions, 'actions').map((entry) => {
    if (!isRecord(entry)) return fail('chaque action est un objet');
    const kind = text(entry.kind, 'actions[].kind');
    return {
      kind: (SYNTHESIS_ACTION_KINDS as readonly string[]).includes(kind) ? (kind as SynthesisActionKind) : 'other',
      label: clip(text(entry.label, 'actions[].label'), SYNTHESIS_STATEMENT_MAX),
    };
  });
  return { text: body, newDecisions, questions, facts, actions };
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((entry): entry is string => typeof entry === 'string') : [];

/** The synthesis a topic stores. A text that no longer reads is « no synthesis », as an unreadable list is an empty one. */
export function parseSynthesis(json: string | null): Synthesis | null {
  if (json === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(raw) || typeof raw.text !== 'string') return null;
  const records = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);
  return {
    text: raw.text,
    decisions: records(raw.decisions).flatMap((entry) =>
      typeof entry.id === 'string' && typeof entry.date === 'string' && typeof entry.statement === 'string'
        ? [{ id: entry.id, date: entry.date, statement: entry.statement, itemIds: strings(entry.itemIds) }]
        : [],
    ),
    questions: strings(raw.questions),
    facts: records(raw.facts).flatMap((entry) =>
      typeof entry.label === 'string' && typeof entry.text === 'string'
        ? [{ label: entry.label, text: entry.text, itemIds: strings(entry.itemIds) }]
        : [],
    ),
    actions: records(raw.actions).flatMap((entry) =>
      typeof entry.label === 'string'
        ? [
            {
              kind: (SYNTHESIS_ACTION_KINDS as readonly string[]).includes(entry.kind as string)
                ? (entry.kind as SynthesisActionKind)
                : 'other',
              label: entry.label,
            },
          ]
        : [],
    ),
  };
}

/** The added lines stored with a version; a broken list reads as empty. */
export function parseAdditions(json: string): SynthesisAddition[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) =>
    isRecord(entry) &&
    (entry.kind === 'decision' || entry.kind === 'fact') &&
    typeof entry.ref === 'string' &&
    typeof entry.text === 'string'
      ? [{ kind: entry.kind, ref: entry.ref, text: entry.text }]
      : [],
  );
}

/** « D6 : statement », « Fait · flux ICS : text »: one line per decision or fact a version adds. */
export function additionLine(addition: SynthesisAddition): string {
  return addition.kind === 'decision'
    ? `${addition.ref} : ${addition.text}`
    : `Fait · ${addition.ref} : ${addition.text}`;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const normal = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ');
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const validDay = (value: string): boolean => DAY.test(value) && dayOf(Date.parse(`${value}T00:00:00Z`)) === value;

/** The number the next decision takes: after the highest one so far. */
export function nextDecisionNumber(previous: Synthesis | null): number {
  let highest = 0;
  for (const decision of previous?.decisions ?? []) {
    const number = /^D(\d+)$/.exec(decision.id);
    if (number !== null) highest = Math.max(highest, Number(number[1]));
  }
  return highest + 1;
}

export interface SynthesisBuild {
  synthesis: Synthesis;
  added: SynthesisAddition[];
}

/**
 * The synthesis the answer makes once the code has applied its rules: the decisions already taken are kept as they
 * were and the new ones take the next numbers; a decision or a fact that cites no contribution of the topic is
 * dropped; a citation of an unknown contribution is removed; the lists are cut to their size. `read` is what the
 * agent was given (contribution → day it happened); the contributions the previous synthesis cites are known too.
 * What the version adds is the difference with the previous one, not what the agent says it added.
 */
export function buildSynthesis(
  previous: Synthesis | null,
  answer: SynthesisAnswer,
  read: ReadonlyMap<string, number>,
  now: number,
): SynthesisBuild {
  const known = new Set(read.keys());
  for (const decision of previous?.decisions ?? []) for (const id of decision.itemIds) known.add(id);
  for (const fact of previous?.facts ?? []) for (const id of fact.itemIds) known.add(id);
  const cited = (itemIds: string[]): string[] => itemIds.filter((id) => known.has(id));

  const decisions = [...(previous?.decisions ?? [])];
  const statements = new Set(decisions.map((decision) => normal(decision.statement)));
  const added: SynthesisAddition[] = [];
  let number = nextDecisionNumber(previous);
  let taken = 0;
  for (const candidate of answer.newDecisions) {
    if (taken >= SYNTHESIS_NEW_DECISIONS_MAX) break;
    const itemIds = cited(candidate.itemIds);
    const statement = candidate.statement;
    if (statement === '' || itemIds.length === 0 || statements.has(normal(statement))) continue;
    const latest = Math.max(...itemIds.map((id) => read.get(id) ?? 0));
    const date = validDay(candidate.date) ? candidate.date : dayOf(latest > 0 ? latest : now);
    const decision = { id: `D${number++}`, date, statement, itemIds };
    decisions.push(decision);
    statements.add(normal(statement));
    added.push({ kind: 'decision', ref: decision.id, text: statement });
    taken++;
  }

  const before = new Map((previous?.facts ?? []).map((fact) => [normal(fact.label), normal(fact.text)]));
  const labels = new Set<string>();
  const facts: SynthesisFact[] = [];
  for (const candidate of answer.facts) {
    if (facts.length >= SYNTHESIS_FACTS_MAX) break;
    const itemIds = cited(candidate.itemIds);
    const label = normal(candidate.label);
    if (label === '' || candidate.text === '' || itemIds.length === 0 || labels.has(label)) continue;
    labels.add(label);
    facts.push({ label: candidate.label, text: candidate.text, itemIds });
    if (before.get(label) !== normal(candidate.text))
      added.push({ kind: 'fact', ref: candidate.label, text: candidate.text });
  }

  const questions: string[] = [];
  for (const question of answer.questions)
    if (question !== '' && !questions.some((kept) => normal(kept) === normal(question))) questions.push(question);
  const actions: SynthesisAction[] = [];
  for (const action of answer.actions)
    if (action.label !== '' && !actions.some((kept) => normal(kept.label) === normal(action.label)))
      actions.push(action);

  return {
    synthesis: {
      text: answer.text,
      decisions,
      questions: questions.slice(0, SYNTHESIS_QUESTIONS_MAX),
      facts,
      actions: actions.slice(0, SYNTHESIS_ACTIONS_MAX),
    },
    added,
  };
}
