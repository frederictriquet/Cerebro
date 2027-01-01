import type { EpicRun } from '../../shared/backlog.ts';
import { stoppedByError } from '../../shared/sessions.ts';
import type { Session } from '../../shared/types.ts';
import { needsAttention, plural } from './format.ts';

// [SPEC-UI-3] What stops a session, as the « À traiter » panel and the lists say it. A session that stops for several
// reasons is one item, named by its most urgent reason.

/**
 * - `permission`: the agent asks to run a tool (Accepter / Refuser).
 * - `question`: the agent asks a question, or a prompt the screen shows waits for a key.
 * - `epic-step`: the step of an epic that this session finished waits for its validation.
 * - `turn`: a turn ended and its alert is not read yet.
 * - `findings`: a review left findings to import and nothing else stops the session.
 */
export type AttentionKind = 'permission' | 'question' | 'epic-step' | 'turn' | 'findings';

/** Filters of the panel: « Tout », « Bloquées » (permissions and questions), « Terminées » (what is to be read). */
export type AttentionFilter = 'all' | 'questions' | 'reviews';

export const ATTENTION_FILTERS: readonly AttentionFilter[] = ['all', 'questions', 'reviews'];

/** The run of the epic of `session` when it waits for the validation of the step this very session finished. */
export function stepToValidate(session: Session, run: EpicRun | null | undefined): EpicRun | null {
  if (session.epic === null || run === null || run === undefined) return null;
  if (run.epicId !== session.epic.id || run.status !== 'waiting-validation') return null;
  return run.sessionId === session.id && run.currentTaskId !== null ? run : null;
}

/** `run`: the last run of the session's epic, when the caller knows it; without it no item is an epic step. */
export function attentionKind(session: Session, run?: EpicRun | null): AttentionKind | null {
  if (session.status === 'waiting') return session.attentionDetail?.kind === 'permission' ? 'permission' : 'question';
  if (stepToValidate(session, run) !== null) return 'epic-step';
  if (session.attention) return 'turn';
  if (session.pendingFindings > 0) return 'findings';
  return null;
}

/** Where a kind stands in the panel: what blocks the agent, or the epic, comes first ([SPEC-UI-3]). */
export function isBlocking(kind: AttentionKind): boolean {
  return kind === 'permission' || kind === 'question' || kind === 'epic-step';
}

export function matchesAttentionFilter(kind: AttentionKind, filter: AttentionFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'questions') return kind === 'permission' || kind === 'question';
  return kind === 'turn' || kind === 'findings' || kind === 'epic-step';
}

export const ATTENTION_KIND_LABEL: Record<AttentionKind, string> = {
  permission: 'Autorisation',
  question: 'Question',
  'epic-step': 'Étape à valider',
  turn: 'Tour terminé',
  findings: 'Review',
};

const FIRST_LINE = /^[^\n]*/;

/** One short line saying what the session waits for, or null when nothing stops it. */
export function attentionHeadline(session: Session): string | null {
  const kind = attentionKind(session);
  if (kind === null) return null;
  const detail = session.attentionDetail;
  if (kind === 'permission') {
    const tool = detail?.kind === 'permission' ? detail.tool : null;
    return tool ? `Autorisation demandée : ${tool}` : 'Autorisation demandée';
  }
  if (kind === 'question') {
    const first = detail?.kind === 'questions' ? detail.questions[0]?.question : undefined;
    if (first !== undefined && first.trim() !== '') return `Question : ${FIRST_LINE.exec(first.trim())?.[0] ?? ''}`;
    return session.attentionReason ?? 'Attend une réponse';
  }
  if (kind === 'turn') return session.attentionReason ?? 'Tour terminé';
  return null;
}

/** An item of the panel: a counted session, why it stops, and the epic run that names an epic step. */
export interface AttentionItem {
  session: Session;
  kind: AttentionKind;
  /** The run waiting for the validation, for an epic step only. */
  run: EpicRun | null;
  /** Since when it waits, for the order of the panel. */
  since: number;
}

/**
 * The sessions the bell counts (the same set as `attentionCounts`), each with the reason that stops it, in the order of
 * the panel: blocking items first, then from the oldest to the newest. `runs`: last run of each epic by epic id.
 */
export function attentionItems(
  sessions: readonly Session[],
  runs: ReadonlyMap<string, EpicRun | null> = new Map(),
): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const session of sessions) {
    if (!needsAttention(session)) continue;
    const known = session.epic === null ? null : (runs.get(session.epic.id) ?? null);
    const kind = attentionKind(session, known);
    if (kind === null) continue;
    const run = kind === 'epic-step' ? stepToValidate(session, known) : null;
    items.push({ session, kind, run, since: run?.waitingSince ?? session.updatedAt });
  }
  return items.sort(
    (a, b) =>
      Number(isBlocking(b.kind)) - Number(isBlocking(a.kind)) ||
      a.since - b.since ||
      (a.session.id < b.session.id ? -1 : 1),
  );
}

export function filterAttentionItems(items: readonly AttentionItem[], filter: AttentionFilter): AttentionItem[] {
  return items.filter((item) => matchesAttentionFilter(item.kind, filter));
}

export function attentionFilterCounts(items: readonly AttentionItem[]): Record<AttentionFilter, number> {
  return {
    all: items.length,
    questions: filterAttentionItems(items, 'questions').length,
    reviews: filterAttentionItems(items, 'reviews').length,
  };
}

/** What the end of a turn expects from the owner: an answer, nothing, or only to be read when the message does not say. */
export type TurnExpectation = 'answer' | 'nothing' | 'reading';

export interface TurnReading {
  expects: TurnExpectation;
  /** The part of the message to show first, in Markdown: the request itself, or the result when nothing is asked. */
  excerpt: string | null;
  /** The message says more than the excerpt. */
  more: boolean;
}

const NOT_PROSE = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|```|~~~|\||>)/;
const LIST_BLOCK = /^\s*(?:[-*+]|\d+[.)])\s/;
const QUESTION = /\?(?=[\s»”"')*_\]]|$)/;
const REQUEST = /\b(?:dis|dites|indique|confirme|précise)[- ]moi\b|\blet me know\b|\btell me\b/i;
const NOTHING =
  /n['’]attends? (?:plus |donc )?rien|rien à faire de ton côté|nothing (?:is )?(?:needed|required) from you/i;
const WAITING = /\bj['’]attends\b|\bwaiting for your\b/i;

/** Blocks separated by blank lines; a fenced block keeps its own blank lines. */
function markdownBlocks(message: string): string[] {
  const blocks: string[] = [];
  let lines: string[] = [];
  let fenced = false;
  for (const line of message.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    if (line.trim() !== '' || fenced) {
      lines.push(line);
    } else if (lines.length > 0) {
      blocks.push(lines.join('\n'));
      lines = [];
    }
  }
  if (lines.length > 0) blocks.push(lines.join('\n'));
  return blocks;
}

/**
 * [SPEC-UI-3] Agents report first and ask last: the request is read in the closing paragraph (with the list of choices
 * that follows it), the result in the opening one. A message that says neither is only to be read.
 */
export function readTurn(message: string | null): TurnReading {
  const whole = message?.trim() ?? '';
  if (whole === '') return { expects: 'reading', excerpt: null, more: false };
  const blocks = markdownBlocks(whole);
  const opening = blocks.find((block) => !NOT_PROSE.test(block)) ?? blocks[0];
  let start = blocks.length - 1;
  while (start > 0 && LIST_BLOCK.test(blocks[start])) start -= 1;
  const closing = blocks[start];
  // The server cuts a very long message with « … »: its end, where the request would be, is unknown.
  const readable = !NOT_PROSE.test(closing) && !whole.endsWith('…');
  const said = closing.replace(/`[^`]*`/g, '');
  let expects: TurnExpectation = 'reading';
  if (readable) {
    if (QUESTION.test(said) || REQUEST.test(said)) expects = 'answer';
    else if (NOTHING.test(said)) expects = 'nothing';
    else if (WAITING.test(said)) expects = 'answer';
  }
  const excerpt = expects === 'answer' ? blocks.slice(start).join('\n\n') : opening;
  return { expects, excerpt, more: excerpt !== blocks.join('\n\n') };
}

/** Last message of the turn of a session, when the agent sent one. */
export function turnMessage(session: Session): string | null {
  const detail = session.attentionDetail;
  return detail?.kind === 'turn' && detail.message.trim() !== '' ? detail.message.trim() : null;
}

const ASKED_PREFIX = 'Question : ';

/**
 * [SPEC-UI-3] The question a session asked in words (`cerebro_notify`), which takes an answer in words: whole when the
 * server kept it, else what its reason says of it. Null for a prompt drawn on the screen, which waits for a key.
 */
export function askedText(session: Session): string | null {
  const detail = session.attentionDetail;
  if (session.status !== 'waiting' || detail?.kind === 'questions' || detail?.kind === 'permission') return null;
  if (detail?.asked !== undefined) return detail.asked;
  const reason = session.attentionReason ?? '';
  return reason.startsWith(ASKED_PREFIX) ? reason.slice(ASKED_PREFIX.length) : null;
}

const TURN_STATE: Record<TurnExpectation, string> = {
  answer: 'Terminé : attend ta réponse',
  nothing: 'Terminé : n’attend rien de toi',
  reading: 'Terminé : réponse à lire',
};

/** First words of a row: whether the agent is stopped or done, then what is expected from the owner. */
export function attentionState(item: AttentionItem): string {
  switch (item.kind) {
    case 'permission':
      return 'Bloqué : demande ton autorisation';
    case 'question':
      return 'Bloqué : attend ta réponse';
    case 'epic-step':
      return 'Étape terminée : à valider';
    case 'findings':
      return 'Review terminée : findings à importer';
    case 'turn':
      if (stoppedByError(item.session)) return 'Arrêté par une erreur';
      return TURN_STATE[readTurn(turnMessage(item.session)).expects];
  }
}

/** How the panel quotes what the item is about: the command, the question, the message or the findings count. */
export interface AttentionQuote {
  text: string;
  /** `mono`: a command; `plain`: a question; `accent`: an epic step; `review`: findings; `message`: Markdown. */
  tone: 'mono' | 'plain' | 'accent' | 'review' | 'message';
}

export function attentionQuote(item: AttentionItem): AttentionQuote | null {
  const { session, kind, run } = item;
  const detail = session.attentionDetail;
  const message = turnMessage(session);
  switch (kind) {
    case 'permission': {
      if (detail?.kind !== 'permission') {
        return { text: session.attentionReason ?? 'Autorisation demandée', tone: 'plain' };
      }
      const summary = detail.summary?.trim();
      const text = [detail.tool, summary ? FIRST_LINE.exec(summary)?.[0] : null].filter(Boolean).join(' · ');
      return text === '' ? null : { text, tone: 'mono' };
    }
    case 'question': {
      const questions = detail?.kind === 'questions' ? detail.questions : [];
      const first = questions[0]?.question.trim();
      if (first === undefined || first === '') {
        return { text: session.attentionReason ?? 'Attend une réponse', tone: 'plain' };
      }
      const others = questions.length - 1;
      const more = others > 0 ? ` (+ ${plural(others, 'autre question', 'autres questions')})` : '';
      return { text: `« ${first} »${more}`, tone: 'plain' };
    }
    case 'epic-step': {
      const reason = run?.validationReason?.trim();
      return { text: reason || message || 'L’étape est terminée et attend sa validation.', tone: 'accent' };
    }
    case 'findings':
      return {
        text: plural(session.pendingFindings, 'finding non importé', 'findings non importés'),
        tone: 'review',
      };
    case 'turn':
      return {
        text:
          readTurn(message).excerpt ?? 'Cerebro n’a pas reçu le texte de la réponse : ouvre la session pour la lire.',
        tone: 'message',
      };
  }
}
