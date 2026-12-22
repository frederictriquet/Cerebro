import { useState } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { PickAndConfirm } from '../PickerField.tsx';
import { useStore } from '../store.tsx';
import type { TopicProposalEntry } from '../../../shared/topic-api.ts';
import type { TopicChoice } from '../../../shared/topic-views.ts';
import { attachChoices, proposalSamples, proposalSummary } from './proposals.ts';
import { attachProposal, createFromProposal, ignoreProposal } from './topic-proposals-api.ts';
import './topics.css';

/** One topic a batch proposes: what it gathers, and the three ways to settle it ([SPEC-TP-3]). */
export function ProposalItem({
  proposal,
  topics,
  projectName,
}: {
  proposal: TopicProposalEntry;
  topics: readonly TopicChoice[];
  projectName: (projectId: string) => string;
}) {
  const [attachError, setAttachError] = useState<string | null>(null);
  const create = useAsyncAction(() => createFromProposal(proposal.id), { fallback: 'Création impossible' });
  const ignore = useAsyncAction(() => ignoreProposal(proposal.id), { fallback: 'Impossible d’ignorer la proposition' });
  const busy = create.busy || ignore.busy;
  const error = create.error ?? ignore.error ?? attachError;
  return (
    <li className="topic-proposal">
      <div className="topic-proposal-title">{proposal.title}</div>
      {proposal.description === '' ? null : <p className="topic-proposal-description">{proposal.description}</p>}
      <div className="meta">
        {proposalSummary(proposal)}
        {proposal.projectId === null ? '' : ` · ${projectName(proposal.projectId)}`}
      </div>
      <ul className="topic-proposal-samples">
        {proposalSamples(proposal).map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
      <div className="row-actions">
        <button type="button" className="btn primary" disabled={busy} onClick={() => void create.run()}>
          Créer
        </button>
        <PickAndConfirm
          opener="Rattacher à…"
          label="Topic"
          items={attachChoices(proposal, topics, projectName)}
          confirmLabel="Rattacher"
          failure="Rattachement impossible"
          placeholder="Chercher un topic…"
          emptyText="Aucun topic ne correspond."
          onConfirm={(topic) => attachProposal(proposal.id, topic.id)}
          onError={setAttachError}
        />
        <button type="button" className="btn" disabled={busy} onClick={() => void ignore.run()}>
          Ignorer
        </button>
      </div>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** The proposals of topics that wait for the owner: « Créer », « Rattacher à… » or « Ignorer », each with its failure shown. */
export function TopicProposals({
  proposals,
  topics,
}: {
  proposals: readonly TopicProposalEntry[];
  topics: readonly TopicChoice[];
}) {
  const { projects } = useStore();
  const projectName = (projectId: string): string =>
    projects.find((project) => project.id === projectId)?.name ?? 'Projet inconnu';
  return (
    <ul className="topic-proposals" aria-label="Topics proposés">
      {proposals.map((proposal) => (
        <ProposalItem key={proposal.id} proposal={proposal} topics={topics} projectName={projectName} />
      ))}
    </ul>
  );
}
