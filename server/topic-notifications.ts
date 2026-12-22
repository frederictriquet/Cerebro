import type { ProposalNotice } from '../shared/topics.ts';
import type { TopicStore } from './topic-store.ts';

/** What the classifier needs of Slack: the direct message for the topics a batch proposes in one scope. */
export interface ProposalMessenger {
  notifyProposals(projectId: string | null, proposals: readonly ProposalNotice[]): Promise<ProposalNotice[]>;
}

/**
 * [SPEC-SL-3] [SPEC-TP-3] `onProposals` of the classifier: the owner is told by direct message, one per project (and one
 * for the proposals that belong to none), about the topics a batch proposes. The proposals told are marked, so that
 * nothing tells them again; a proposal no message could tell (project in « Aucun envoi », Slack off) stays unmarked and
 * is read in « À classer » and in « À traiter » of the phone. A message that could not be sent goes to `failed`, where
 * the owner reads it with the other errors of the collection; nothing is retried.
 */
export function notifyTopicProposals(
  store: Pick<TopicStore, 'markProposalsNotified'>,
  messenger: ProposalMessenger,
  failed: (cause: unknown) => void,
  now: () => number = Date.now,
): (opened: ProposalNotice[]) => void {
  return (opened) => {
    const scopes = new Map<string | null, ProposalNotice[]>();
    for (const proposal of opened)
      scopes.set(proposal.projectId, [...(scopes.get(proposal.projectId) ?? []), proposal]);
    for (const [projectId, proposals] of scopes)
      void messenger.notifyProposals(projectId, proposals).then(
        (told) =>
          store.markProposalsNotified(
            told.map((proposal) => proposal.id),
            now(),
          ),
        failed,
      );
  };
}
