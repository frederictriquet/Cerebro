// [SPEC-TP-5] What a session reads of a topic: the whole synthesis when it has received nothing yet, then what each new
// version added. One formatter for the four places that show it: the answer of the hook at the start of a turn, the
// launch message of a session of the queue, the preview of the Carte and `cerebro_topic` (`cerebro-topic show`).

import { additionLine, type Synthesis, type SynthesisAddition } from './topic-synthesis.ts';

/** What a block may hold, all the topics together. */
export const NEWS_MAX = 8000;
/**
 * What Cerebro types into the terminal of an agent whose hook cannot add context: the largest text `slack-watches` already
 * types in one message (3 000 characters). The hook of Claude is not typed and has the whole of `NEWS_MAX`.
 */
export const NEWS_TYPED_MAX = 3000;
/**
 * Kept free for the line that points to `cerebro_topic` when the text is cut: about 530 characters with five slugs of the
 * longest kind (60 characters and a suffix), the count of the others and the commands for a session without the tool.
 */
const CUT_RESERVE = 600;
/** The topics named in that line, the others stay behind its action `list`. */
const CUT_TOPICS_NAMED = 5;

export type NewsTopic = { slug: string; title: string } & (
  { kind: 'full'; synthesis: Synthesis } | { kind: 'news'; additions: SynthesisAddition[] }
);

/** The synthesis as a session reads it: the text, the decisions, the open questions and the facts. */
export function synthesisLines(synthesis: Synthesis): string[] {
  const lines = synthesis.text.trim() === '' ? [] : synthesis.text.trim().split('\n');
  if (synthesis.decisions.length > 0) {
    lines.push('Décisions :');
    for (const decision of synthesis.decisions)
      lines.push(`- ${decision.id} (${decision.date}) : ${decision.statement}`);
  }
  if (synthesis.questions.length > 0) {
    lines.push('Questions ouvertes :');
    for (const question of synthesis.questions) lines.push(`- ${question}`);
  }
  if (synthesis.facts.length > 0) {
    lines.push('Faits :');
    for (const fact of synthesis.facts) lines.push(`- ${fact.label} : ${fact.text}`);
  }
  return lines;
}

function topicLines(topic: NewsTopic): string[] {
  if (topic.kind === 'full') return [`[Topic « ${topic.title} » · synthèse]`, ...synthesisLines(topic.synthesis)];
  return [
    `[Topic « ${topic.title} » · nouveautés depuis ton dernier tour]`,
    ...topic.additions.map((addition) => `- ${additionLine(addition)}`),
    `Synthèse complète : \`cerebro_topic\` avec \`action: "show"\` et \`slug: "${topic.slug}"\` (sans cet outil : cerebro-topic show ${topic.slug})`,
  ];
}

/**
 * The block for `topics`, one paragraph per topic, null when there is none. Past `max` characters the text stops at the
 * end of a line and says where to read the rest; the length never exceeds `max`.
 */
export function newsText(topics: readonly NewsTopic[], max: number = NEWS_MAX): string | null {
  if (topics.length === 0) return null;
  const lines: { text: string; topic: number }[] = [];
  topics.forEach((topic, index) => {
    if (index > 0) lines.push({ text: '', topic: index });
    for (const text of topicLines(topic)) lines.push({ text, topic: index });
  });
  const whole = lines.map((line) => line.text).join('\n');
  if (whole.length <= max) return whole;

  const room = max - CUT_RESERVE;
  const kept: string[] = [];
  let used = 0;
  let cutAt = 0;
  for (const [index, line] of lines.entries()) {
    const length = line.text.length + 1;
    if (used + length > room) {
      cutAt = index;
      break;
    }
    kept.push(line.text);
    used += length;
  }
  const cut = lines[cutAt]!.topic;
  const named = topics.slice(cut, cut + CUT_TOPICS_NAMED).map((topic) => topic.slug);
  const more = topics.length - cut - named.length;
  kept.push(
    `… Suite coupée (${max} caractères) : \`cerebro_topic\` avec \`action: "show"\` et le \`slug\` ${named.join(', ')}` +
      `${more > 0 ? ` et ${more} autre(s), donnés par \`action: "list"\`` : ''}` +
      ` (sans cet outil : cerebro-topic show <slug>${more > 0 ? ', cerebro-topic list' : ''})`,
  );
  return kept.join('\n');
}
