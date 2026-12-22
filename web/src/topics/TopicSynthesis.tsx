import { useState } from 'react';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import type { Synthesis, SynthesisVersion } from '../../../shared/topic-synthesis.ts';
import { plural } from '../format.ts';
import { sourceCounts } from './topic-list-model.ts';
import { synthesisLine, versionDate, versionLine } from './topic-detail-model.ts';

// [SPEC-TP-7] What the detail of a topic says of it: the synthesis and its date, the contributions by source, the
// decisions, the facts, the open questions, the actions the synthesis suggests and the versions of the synthesis.

/** The versions shown before « Toutes les versions ». */
const VERSIONS_SHOWN = 5;

const ACTION_KINDS = { task: 'Tâche', subscribe: 'Abonnement', other: 'Autre' } as const;

export function TopicSynthesis({
  topic,
  synthesis,
  versions,
  held,
  now,
}: {
  topic: TopicListEntry;
  synthesis: Synthesis | null;
  /** The latest first; null while they are being read. */
  versions: readonly SynthesisVersion[] | null;
  /** The batches and the syntheses are held on this machine: the reason why a synthesis may not come. */
  held: boolean;
  now: number;
}) {
  const [allVersions, setAllVersions] = useState(false);
  const counts = sourceCounts(topic);
  const listed = versions === null ? [] : allVersions ? versions : versions.slice(0, VERSIONS_SHOWN);
  return (
    <div className="topic-synthesis">
      <div className="topic-detail-sec">
        <h3>Synthèse</h3>
        <span className="meta">{synthesisLine(topic, versions, now)}</span>
      </div>
      {counts.length === 0 ? null : (
        <p className="topic-detail-counts" aria-label="Contributions par source">
          {counts.map((entry) => (
            <span key={entry.source} className="pill">
              {entry.label} {entry.count}
            </span>
          ))}
        </p>
      )}
      {synthesis === null ? (
        <p className="empty-hint">
          Pas encore de synthèse.{held ? ' Les synthèses sont retenues sur cette machine.' : ''}
        </p>
      ) : (
        <>
          {synthesis.text.trim() === '' ? null : <p className="topic-synthesis-text">{synthesis.text.trim()}</p>}
          {synthesis.decisions.length === 0 ? null : (
            <>
              <div className="topic-detail-sec">
                <h3>Décisions</h3>
                <span className="meta">{synthesis.decisions.length}</span>
              </div>
              <ul className="topic-decisions" aria-label="Décisions">
                {synthesis.decisions.map((decision) => (
                  <li key={decision.id}>
                    <span className="mono">
                      <b>{decision.id}</b> {decision.date}
                    </span>
                    <span>{decision.statement}</span>
                    <span className="meta">{plural(decision.itemIds.length, 'contribution')}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {synthesis.facts.length === 0 ? null : (
            <>
              <div className="topic-detail-sec">
                <h3>Faits</h3>
              </div>
              <dl className="topic-facts" aria-label="Faits">
                {synthesis.facts.map((fact, index) => (
                  <div key={`${fact.label}-${index}`}>
                    <dt>{fact.label}</dt>
                    <dd>{fact.text}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {synthesis.questions.length === 0 ? null : (
            <>
              <div className="topic-detail-sec">
                <h3>Questions ouvertes</h3>
                <span className="meta">{synthesis.questions.length}</span>
              </div>
              <ul className="topic-questions" aria-label="Questions ouvertes">
                {synthesis.questions.map((question, index) => (
                  <li key={`${index}-${question}`}>{question}</li>
                ))}
              </ul>
            </>
          )}
          {synthesis.actions.length === 0 ? null : (
            <>
              <div className="topic-detail-sec">
                <h3>Actions suggérées</h3>
              </div>
              <ul className="topic-actions" aria-label="Actions suggérées">
                {synthesis.actions.map((action, index) => (
                  <li key={`${index}-${action.label}`}>
                    <span className="pill">{ACTION_KINDS[action.kind]}</span> {action.label}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {versions === null || versions.length === 0 ? null : (
        <>
          <div className="topic-detail-sec">
            <h3>Versions de la synthèse</h3>
            <span className="meta">{versions.length}</span>
          </div>
          <ul className="topic-versions" aria-label="Versions de la synthèse">
            {listed.map((version) => (
              <li key={version.version}>
                <span className="meta">{versionDate(version)}</span> <span>{versionLine(version)}</span>
              </li>
            ))}
          </ul>
          {versions.length > VERSIONS_SHOWN ? (
            <button type="button" className="btn" onClick={() => setAllVersions((open) => !open)}>
              {allVersions ? 'Dernières versions' : `Toutes les versions (${versions.length})`}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
