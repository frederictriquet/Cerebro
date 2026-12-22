import type { Session } from '../shared/types.ts';
import { PUBLIC_URL } from './config.ts';
import type { CerebroDatabase } from './db.ts';

export const INACTIVE_SESSION_REPLY = 'Session inactive : message non transmis.';
export const DRAFT_HELD_REPLY =
  ':keyboard: Saisie en cours dans le terminal de la session : réponse tapée dès que ce texte sera envoyé (Entrée) ou effacé.';

export function cerebroLink(path: string, label: string): string {
  return `<${PUBLIC_URL.replace(/\/+$/, '')}/${path}|${label}>`;
}

export function isKeyShortcut(text: string): boolean {
  return ['entrée', 'enter', 'échap', 'esc'].includes(text.toLocaleLowerCase('fr-FR'));
}

export function slackTimestampNow(): string {
  return (Date.now() / 1_000).toFixed(6);
}

export function laterThan(left: string, right: string): boolean {
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) return leftNumber > rightNumber;
  return left > right;
}

export function escapeMrkdwn(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// Slack's <…> markup: links, user/channel mentions and special commands. Its labels and URLs are still entity-encoded.
function decodeSlackMarkup(content: string): string {
  const separator = content.indexOf('|');
  const target = separator === -1 ? content : content.slice(0, separator);
  const label = separator === -1 ? '' : content.slice(separator + 1);
  if (target.startsWith('@')) return label !== '' ? `@${label}` : target;
  if (target.startsWith('#')) return label !== '' ? `#${label}` : target;
  if (target.startsWith('!')) {
    if (label !== '') return label;
    const command = target.slice(1).split('^')[0];
    return ['here', 'channel', 'everyone'].includes(command) ? `@${command}` : `<${target}>`;
  }
  if (target === `mailto:${label}`) return label;
  // Auto-linked URLs repeat the URL, possibly without its scheme, as their label.
  if (label === '' || label === target || label === target.replace(/^https?:\/\//, '')) return target;
  return `${label} (${target})`;
}

export function decodeSlackText(value: string): string {
  return value
    .replace(/<([^<>\n]+)>/g, (_, content: string) => decodeSlackMarkup(content))
    .replace(/&(amp|lt|gt);/g, (entity, name: string) => {
      if (name === 'amp') return '&';
      if (name === 'lt') return '<';
      if (name === 'gt') return '>';
      return entity;
    })
    .trim();
}

export function safeCodeBlock(value: string): string {
  return value.replaceAll('```', '``\u200b`');
}

// Converts the agent's Markdown to Slack mrkdwn; code spans and blocks are only escaped.
export function slackMarkdown(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/)
    .map((part, index) => {
      // Slack shows a fence's language tag as text, and requires entities even inside code.
      if (index % 2 === 1) return escapeMrkdwn(part.replace(/^```[\w+#.-]*\n/, '```\n'));
      return escapeMrkdwn(part)
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<$2|$1>')
        .replace(/\*\*(.+?)\*\*/g, '*$1*')
        .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
        .replace(/^(\s*)[-*]\s+/gm, '$1• ');
    })
    .join('');
}

const SLACK_CHUNK = 3_500;

// Cuts an over-long line, preferring whitespace and never inside an entity or a `<url|text>` link.
function hardSplit(text: string): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > SLACK_CHUNK) {
    const window = rest.slice(0, SLACK_CHUNK);
    const space = Math.max(window.lastIndexOf(' '), window.lastIndexOf('\t'));
    let cut = space >= SLACK_CHUNK / 2 ? space + 1 : SLACK_CHUNK;
    const head = rest.slice(0, cut);
    const openLink = head.lastIndexOf('<');
    if (openLink > head.lastIndexOf('>')) cut = openLink;
    else {
      const entity = /&[a-z]{0,3}$/.exec(head);
      if (entity) cut = entity.index;
    }
    // A single link longer than a chunk cannot stay whole: fall back to a plain cut.
    if (cut === 0) cut = SLACK_CHUNK;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest !== '') pieces.push(rest);
  return pieces;
}

// Slack truncates long messages: split on line breaks, keeping code blocks balanced.
export function splitMessage(text: string): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    const candidate = current === '' ? line : `${current}\n${line}`;
    if (candidate.length <= SLACK_CHUNK || current === '') {
      current = candidate;
      continue;
    }
    chunks.push(current);
    current = line;
  }
  if (current !== '') chunks.push(current);
  const balanced: string[] = [];
  let open = false;
  for (const chunk of chunks.flatMap(hardSplit)) {
    const prefix = open ? '```\n' : '';
    if ((chunk.match(/```/g) ?? []).length % 2 === 1) open = !open;
    balanced.push(`${prefix}${chunk}${open ? '\n```' : ''}`);
  }
  return balanced;
}

/** [SPEC-TP-7] The page of a topic in Cerebro, from a message of Slack. */
export function topicLink(topic: { id: string; projectId: string | null }, label: string): string {
  const id = encodeURIComponent(topic.id);
  return cerebroLink(
    topic.projectId === null ? `#/topics/${id}` : `#/p/${encodeURIComponent(topic.projectId)}/topics/${id}`,
    label,
  );
}

/**
 * [SPEC-TP-7] « Résumer sur Slack »: the synthesis of a topic, the lines a session reads (`lines`), then the link to the
 * topic. Sent to the owner alone.
 */
export function topicSummaryMessage(
  topic: { id: string; projectId: string | null; title: string },
  projectName: string | null,
  lines: readonly string[],
): string {
  const where = projectName === null ? '' : ` · ${escapeMrkdwn(projectName)}`;
  return [
    `:memo: *${escapeMrkdwn(topic.title)}*${where}`,
    ...lines.map((line) => escapeMrkdwn(line)),
    topicLink(topic, 'Ouvrir le topic dans Cerebro'),
  ].join('\n');
}

/** [SPEC-TP-7] « Poser sur Slack »: an open question of a topic, as a reminder for the owner alone. */
export function topicQuestionMessage(
  topic: { id: string; projectId: string | null; title: string },
  projectName: string | null,
  question: string,
): string {
  const where = projectName === null ? '' : ` · ${escapeMrkdwn(projectName)}`;
  return [
    `:question: *${escapeMrkdwn(topic.title)}*${where} · question ouverte`,
    `> ${escapeMrkdwn(question).replaceAll('\n', '\n> ')}`,
    topicLink(topic, 'Ouvrir le topic dans Cerebro'),
  ].join('\n');
}

export function sessionHeader(db: CerebroDatabase, session: Session): string {
  const project = db.getProject(session.projectId);
  return `*${escapeMrkdwn(project?.name ?? 'Projet inconnu')}* · ${escapeMrkdwn(session.title)} (${session.agent})`;
}

export function sessionLink(sessionId: string): string {
  return cerebroLink(`#/s/${encodeURIComponent(sessionId)}`, 'Ouvrir dans Cerebro');
}

const DECISION_WORDS: Record<string, string> = { question: 'Question', action: 'Action', confirm: 'Confirmation' };
const MAX_DECISIONS_LISTED = 6;
const MAX_DECISION_TEXT = 160;

/**
 * [SPEC-SL-3] The direct message for the decisions an analysis asks of the owner: the project and the task, one line per
 * decision (the first ones when there are many), and the link to the task in Cerebro. One answers in Cerebro, not here.
 */
/**
 * [SPEC-SL-3] [SPEC-TP-3] One direct message for the topics a batch proposes in one scope (a project, or none): each
 * title with what it gathers, and the link to the screen where the owner decides. The titles come from an agent that
 * read third-party messages: they are escaped and cut.
 */
export function proposalMessage(
  projectName: string | null,
  projectId: string | null,
  proposals: readonly { title: string; items: number; sources: number }[],
): string {
  const count = proposals.length;
  const lines = proposals.slice(0, MAX_DECISIONS_LISTED).map((proposal) => {
    const title =
      proposal.title.length > MAX_DECISION_TEXT ? `${proposal.title.slice(0, MAX_DECISION_TEXT - 1)}…` : proposal.title;
    const sources = `${proposal.sources} ${proposal.sources > 1 ? 'sources' : 'source'}`;
    return `• « ${escapeMrkdwn(title)} » : ${proposal.items} ${proposal.items > 1 ? 'éléments' : 'élément'}, ${sources}`;
  });
  const more = count > MAX_DECISIONS_LISTED ? [`… et ${count - MAX_DECISIONS_LISTED} autres`] : [];
  const link = cerebroLink(
    projectId === null ? '#/topics' : `#/p/${encodeURIComponent(projectId)}/topics`,
    'Ouvrir « À classer » dans Cerebro',
  );
  const where = projectName === null ? '' : ` *${escapeMrkdwn(projectName)}* ·`;
  return [`:bulb:${where} ${count} ${count > 1 ? 'topics proposés' : 'topic proposé'}`, ...lines, ...more, link].join(
    '\n',
  );
}

export function decisionMessage(
  projectName: string,
  taskTitle: string,
  projectId: string,
  taskId: string,
  decisions: readonly { kind: string; text: string }[],
): string {
  const count = decisions.length;
  const lines = decisions.slice(0, MAX_DECISIONS_LISTED).map((decision) => {
    const text =
      decision.text.length > MAX_DECISION_TEXT ? `${decision.text.slice(0, MAX_DECISION_TEXT - 1)}…` : decision.text;
    return `• ${DECISION_WORDS[decision.kind] ?? 'Question'} : ${escapeMrkdwn(text)}`;
  });
  const more = count > MAX_DECISIONS_LISTED ? [`… et ${count - MAX_DECISIONS_LISTED} autres`] : [];
  const link = cerebroLink(
    `#/p/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`,
    'Ouvrir la tâche dans Cerebro',
  );
  return [
    `:question: *${escapeMrkdwn(projectName)}* · ${escapeMrkdwn(taskTitle)} : ${count} ${count > 1 ? 'décisions à prendre' : 'décision à prendre'}`,
    ...lines,
    ...more,
    link,
  ].join('\n');
}
