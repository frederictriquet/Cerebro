import type { TopicProposalEntry } from '../../../shared/topic-api.ts';
import type { TopicChoice } from '../../../shared/topic-views.ts';
import { originOf } from '../../../shared/topics.ts';
import { plural } from '../format.ts';
import type { PickerItem } from '../picker.ts';

// [SPEC-TP-3] [SPEC-TP-7] What a proposed topic shows and what it may be attached to.

const SAMPLE_COUNT = 3;
const SAMPLE_CHARS = 120;

/** « 4 éléments · 3 sources » : what the proposal gathers, counted like the batch that made it and like the Slack message. */
export function proposalSummary(proposal: Pick<TopicProposalEntry, 'items'>): string {
  const sources = new Set(proposal.items.map(originOf)).size;
  return `${plural(proposal.items.length, 'élément')} · ${plural(sources, 'source')}`;
}

/** The first contributions of a proposal, oldest first, each on one line: who said what. */
export function proposalSamples(proposal: Pick<TopicProposalEntry, 'items'>): string[] {
  return [...proposal.items]
    .sort((a, b) => a.occurredAt - b.occurredAt)
    .slice(0, SAMPLE_COUNT)
    .map((item) => {
      const text = item.text.replace(/\s+/g, ' ').trim();
      const clipped = text.length > SAMPLE_CHARS ? `${text.slice(0, SAMPLE_CHARS - 1)}…` : text;
      return item.author === null ? clipped : `${item.author} : ${clipped}`;
    });
}

/**
 * The topics a proposal may join, as search items: the active ones of its project and the ones of no project (an item
 * of a project is compared with the topics of this project and with the topics without project, [SPEC-TP-3]); a
 * proposal of no project may join any.
 */
export function attachChoices(
  proposal: Pick<TopicProposalEntry, 'projectId'>,
  topics: readonly TopicChoice[],
  projectName: (projectId: string) => string,
): PickerItem[] {
  return topics
    .filter(
      (topic) =>
        topic.status === 'active' &&
        (proposal.projectId === null || topic.projectId === null || topic.projectId === proposal.projectId),
    )
    .map((topic) => ({
      id: topic.id,
      label: topic.title,
      detail: topic.projectId === null ? 'Sans projet' : projectName(topic.projectId),
    }));
}
