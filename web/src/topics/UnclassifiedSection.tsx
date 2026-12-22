import { useState } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { errorMessage } from '../format.ts';
import { PickAndConfirm } from '../PickerField.tsx';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import type { TopicItem } from '../../../shared/topics.ts';
import type { TopicChoice } from '../../../shared/topic-views.ts';
import { AttachIcon, CreateIcon, IgnoreIcon } from './TopicIcons.tsx';
import { ProposalItem } from './TopicProposals.tsx';
import { useTopicProposals } from './useTopicProposals.ts';
import { attachItem, createTopic, ignoreItem } from './topic-api.ts';
import { itemExcerpt, itemHeading, nearestLine, titleFromItem } from './topic-list-model.ts';

// [SPEC-TP-3] [SPEC-TP-7] « À classer »: the topics a batch proposes and the items it could not place, each with the
// nearest topic and its score, and the three ways to settle them. A proposed topic keeps its words on its buttons; an
// item is a compact card, its buttons icons with their words in the tooltip. Whatever fails is told under the card.

function UnclassifiedItem({
  item,
  topics,
  titleOf,
  projectName,
}: {
  item: TopicItem;
  topics: readonly TopicListEntry[];
  titleOf: (topicId: string) => string | null;
  projectName: (projectId: string) => string;
}) {
  const [attachError, setAttachError] = useState<string | null>(null);
  const create = useAsyncAction(
    async () => {
      const created = await createTopic({ title: titleFromItem(item), projectId: item.projectId });
      try {
        await attachItem(item.id, created.id);
      } catch (cause) {
        // The topic stays, so the message says it: the owner finds it in the list and attaches the item to it.
        throw new Error(
          `Le topic « ${created.title} » est créé mais l’élément n’y est pas rattaché : ${errorMessage(cause, 'rattachement impossible')}`,
          { cause },
        );
      }
    },
    { fallback: 'Création impossible' },
  );
  const ignore = useAsyncAction(() => ignoreItem(item.id), { fallback: 'Impossible d’ignorer l’élément' });
  const busy = create.busy || ignore.busy;
  const error = create.error ?? ignore.error ?? attachError;
  const choices = topics
    .filter(
      (topic) =>
        topic.status === 'active' &&
        (item.projectId === null || topic.projectId === null || topic.projectId === item.projectId),
    )
    .map((topic) => ({
      id: topic.id,
      label: topic.title,
      detail: topic.projectId === null ? 'Sans projet' : projectName(topic.projectId),
    }));
  return (
    <li className="topic-unclassified">
      <div className="topic-unclassified-line">
        <span className="topic-unclassified-head">{itemHeading(item)}</span>
        <span className="topic-unclassified-text" title={itemExcerpt(item)}>
          {itemExcerpt(item)}
        </span>
      </div>
      <div className="topic-unclassified-foot">
        <span className="meta topic-unclassified-nearest">{nearestLine(item, titleOf)}</span>
        <div className="row-actions">
          <PickAndConfirm
            opener="Rattacher à…"
            openerIcon={<AttachIcon />}
            label="Topic"
            items={choices}
            confirmLabel="Rattacher"
            failure="Rattachement impossible"
            placeholder="Chercher un topic…"
            emptyText="Aucun topic ne correspond."
            onConfirm={(topic) => attachItem(item.id, topic.id)}
            onError={setAttachError}
          />
          <button
            type="button"
            className="btn icon-gesture"
            aria-label="Créer un topic"
            title="Créer un topic"
            disabled={busy}
            onClick={() => void create.run()}
          >
            <CreateIcon />
          </button>
          <button
            type="button"
            className="btn icon-gesture"
            aria-label="Ignorer"
            title="Ignorer"
            disabled={busy}
            onClick={() => void ignore.run()}
          >
            <IgnoreIcon />
          </button>
        </div>
      </div>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

export function UnclassifiedSection({
  topics,
  items,
  keepDays,
  projectName,
}: {
  topics: readonly TopicListEntry[];
  items: readonly TopicItem[];
  /** « gardés 30 j »: the retention of the scope, null when it differs from one project to the next. */
  keepDays: number | null;
  projectName: (projectId: string) => string;
}) {
  const { proposals, error } = useTopicProposals();
  const choices: TopicChoice[] = topics.map((topic) => ({
    id: topic.id,
    title: topic.title,
    projectId: topic.projectId,
    status: topic.status,
  }));
  const titleOf = (topicId: string): string | null => topics.find((topic) => topic.id === topicId)?.title ?? null;
  const count = proposals.length + items.length;
  return (
    <section className="topic-section" aria-label="À classer">
      <div className="topic-section-head">
        <h2>
          À classer <span className="cnt">{count}</span>
        </h2>
        {keepDays === null ? null : <span className="meta">gardés {keepDays} j</span>}
      </div>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {count === 0 ? <p className="empty-hint">Rien à classer.</p> : null}
      {proposals.length === 0 ? null : (
        <ul className="topic-proposals" aria-label="Topics proposés">
          {proposals.map((proposal) => (
            <ProposalItem key={proposal.id} proposal={proposal} topics={choices} projectName={projectName} />
          ))}
        </ul>
      )}
      {items.length === 0 ? null : (
        <ul className="topic-unclassified-list" aria-label="Éléments à classer">
          {items.map((item) => (
            <UnclassifiedItem key={item.id} item={item} topics={topics} titleOf={titleOf} projectName={projectName} />
          ))}
        </ul>
      )}
    </section>
  );
}
