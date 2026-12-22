import { useState, type FormEvent } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { createTopic } from './topic-api.ts';
import {
  lastContribution,
  sourceCounts,
  tabCounts,
  TOPIC_TABS,
  visibleTopics,
  type TopicTab,
} from './topic-list-model.ts';

// [SPEC-TP-7] The list of topics: search, Suivis / Tous / Archivés, « Nouveau »; per topic its title, what is new, the
// contributions by source, its project and its latest contribution.

function NewTopic({ projectId, onCreated }: { projectId: string | null; onCreated: (topic: TopicListEntry) => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const create = useAsyncAction(
    async () => {
      const created = await createTopic({ title: title.trim(), projectId });
      setOpen(false);
      setTitle('');
      onCreated(created);
    },
    { fallback: 'Création impossible' },
  );
  if (!open)
    return (
      <button type="button" className="btn primary" onClick={() => setOpen(true)}>
        Nouveau
      </button>
    );
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (title.trim() !== '') void create.run();
  };
  return (
    <form className="topic-new" onSubmit={submit}>
      <input
        aria-label="Titre du nouveau topic"
        placeholder="Titre du topic"
        value={title}
        maxLength={120}
        autoFocus
        disabled={create.busy}
        onChange={(event) => setTitle(event.target.value)}
      />
      <button type="submit" className="btn primary" disabled={create.busy || title.trim() === ''}>
        Créer
      </button>
      <button type="button" className="btn" disabled={create.busy} onClick={() => setOpen(false)}>
        Annuler
      </button>
      {create.error === null ? null : (
        <p className="form-error" role="alert">
          {create.error}
        </p>
      )}
    </form>
  );
}

export function TopicList({
  entries,
  projectId,
  selectedId,
  onSelect,
  projectName,
  now,
}: {
  /** The topics of the scope. */
  entries: readonly TopicListEntry[];
  /** The project of the scope, null for « Tous »: where a new topic is created. */
  projectId: string | null;
  selectedId: string | null;
  onSelect: (topicId: string) => void;
  projectName: (projectId: string) => string;
  now: number;
}) {
  const [tab, setTab] = useState<TopicTab>('followed');
  const [query, setQuery] = useState('');
  const counts = tabCounts(entries);
  const shown = visibleTopics(entries, tab, query);
  return (
    <section className="topic-list" aria-label="Liste des topics">
      <div className="topic-list-head">
        <h2>
          Topics <span className="cnt">{counts.all}</span>
        </h2>
        <NewTopic projectId={projectId} onCreated={(topic) => onSelect(topic.id)} />
      </div>
      <input
        type="search"
        aria-label="Chercher dans les topics"
        placeholder="Chercher dans les topics…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <ChoiceGroup
        compact
        label="Topics affichés"
        value={tab}
        options={TOPIC_TABS.map((entry) => ({ value: entry.value, label: `${entry.label} ${counts[entry.value]}` }))}
        onChange={setTab}
      />
      {shown.length === 0 ? (
        <p className="empty-hint">
          {query.trim() === '' ? 'Aucun topic dans cet onglet.' : 'Aucun topic ne correspond à la recherche.'}
        </p>
      ) : (
        <ul className="topic-rows">
          {shown.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                className={`topic-row${entry.id === selectedId ? ' selected' : ''}`}
                aria-current={entry.id === selectedId ? 'true' : undefined}
                onClick={() => onSelect(entry.id)}
              >
                <span className="topic-row-title">{entry.title}</span>
                {entry.unseen > 0 ? <span className="topic-new-badge">+{entry.unseen}</span> : null}
                <span className="topic-row-sources">
                  {sourceCounts(entry).map((source) => (
                    <span key={source.source} className="topic-source-count" title={source.label}>
                      {source.count}
                    </span>
                  ))}
                </span>
                <span className="meta">
                  {entry.projectId === null ? '' : `${projectName(entry.projectId)} · `}
                  {lastContribution(entry, now)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
