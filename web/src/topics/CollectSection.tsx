import { useState, type FormEvent } from 'react';
import { PickAndConfirm } from '../PickerField.tsx';
import { formatDateTime } from '../format.ts';
import { holdLine } from '../settings/topics-settings.ts';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { CLASSIFIED_SOURCES, slackSourceRef, SOURCE_LABELS } from '../../../shared/topics.ts';
import { parseSlackPermalink } from '../../../bin/slack-permalink.mjs';
import { clock, lotLine, nextLotLine } from './collect-model.ts';
import { followSlackThread } from './topic-api.ts';
import { useTopicLots } from './useTopicLots.ts';
import { useTopicSettings } from './useTopicSettings.ts';

// [SPEC-TP-7] « Collecte et classement »: what is collected, the latest batches, the next one, what could not be done,
// and « Suivre un fil Slack ».

const LOTS_SHOWN = 5;

function FollowThread({ topics }: { topics: readonly TopicListEntry[] }) {
  const [link, setLink] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const parsed = parseSlackPermalink(link.trim());
  const active = topics.filter((topic) => topic.status === 'active');
  const submit = (event: FormEvent): void => event.preventDefault();
  return (
    <form className="topic-follow" onSubmit={submit}>
      <span className="field-label">Suivre un fil Slack</span>
      <input
        aria-label="Lien du fil Slack"
        placeholder="Coller le lien d’un message ou d’un fil Slack"
        value={link}
        onChange={(event) => {
          setLink(event.target.value);
          setDone(null);
        }}
      />
      {link.trim() !== '' && parsed === null ? (
        <p className="form-error" role="alert">
          Lien Slack attendu (« Copier le lien » d’un message ou d’un canal)
        </p>
      ) : null}
      {parsed === null ? null : (
        <PickAndConfirm
          opener="Suivre pour le topic…"
          label="Topic"
          items={active.map((topic) => ({
            id: topic.id,
            label: topic.title,
            detail: `${topic.sources.length} sources`,
          }))}
          confirmLabel="Suivre"
          failure="Suivi impossible"
          placeholder="Chercher un topic…"
          emptyText="Aucun topic ne correspond."
          onConfirm={async (choice) => {
            const topic = active.find((entry) => entry.id === choice.id);
            if (topic === undefined) throw new Error('Topic introuvable');
            await followSlackThread(topic, slackSourceRef(parsed.channel, parsed.threadTs));
            setDone(`Le fil est suivi par « ${topic.title} ».`);
            setLink('');
          }}
          onError={setPickError}
        />
      )}
      {pickError === null ? null : (
        <p className="form-error" role="alert">
          {pickError}
        </p>
      )}
      {done === null ? null : <p className="state-note">{done}</p>}
    </form>
  );
}

export function CollectSection({
  topics,
  sources,
}: {
  topics: readonly TopicListEntry[];
  /** The sources the batches read for this scope. */
  sources: readonly (typeof CLASSIFIED_SOURCES)[number][];
}) {
  const machine = useTopicSettings();
  const lots = useTopicLots();
  const line = machine.view === null ? null : holdLine(machine.view);
  return (
    <section className="topic-section" aria-label="Collecte et classement">
      <div className="topic-section-head">
        <h2>Collecte et classement</h2>
      </div>
      <p className="meta">Sources : {sources.map((source) => SOURCE_LABELS[source]).join(', ') || 'aucune'}</p>
      {machine.failure === null ? null : (
        <p className="form-error" role="alert">
          {machine.failure}
        </p>
      )}
      {lots.error === null ? null : (
        <p className="form-error" role="alert">
          {lots.error}
        </p>
      )}
      {machine.view === null ? null : (
        <div className="topic-collect-status">
          <p className={line?.held ? 'settings-warning' : 'meta'}>
            {nextLotLine(machine.view, lots.view?.status ?? null)}
          </p>
          {line === null || line.cause === null ? null : (
            <p
              className={machine.view.error === null ? 'meta' : 'form-error'}
              role={machine.view.error === null ? undefined : 'alert'}
            >
              {line.cause}
            </p>
          )}
        </div>
      )}
      {lots.view === null || lots.view.lots.length === 0 ? (
        <p className="empty-hint">Aucun lot pour le moment.</p>
      ) : (
        <ul className="topic-lots" aria-label="Derniers lots">
          {lots.view.lots.slice(0, LOTS_SHOWN).map((lot) => (
            <li key={lot.id}>
              <span className="meta">{clock(lot.startedAt)}</span> {lotLine(lot)}
            </li>
          ))}
        </ul>
      )}
      {lots.view === null || lots.view.errors.length === 0 ? null : (
        <ul className="topic-errors" aria-label="Erreurs de collecte et de classement">
          {lots.view.errors.map((entry, index) => (
            <li key={index} className="form-error">
              <span className="meta">{formatDateTime(entry.at)}</span> {entry.source} : {entry.message}
            </li>
          ))}
        </ul>
      )}
      <FollowThread topics={topics} />
    </section>
  );
}
