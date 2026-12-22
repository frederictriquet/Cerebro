import { api, apiParsed, apiPath } from '../api.ts';
import { parseTopicChoices, parseTopicProposals } from '../../../shared/topic-views.ts';

// [SPEC-TP-3] [SPEC-TP-9] The calls that decide a proposal. The server broadcasts `{ type: 'topics' }`, which the store
// counts and the lists read again: nothing is kept here.

const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });

export const loadProposals = () => apiParsed('/api/topic-proposals?status=open', parseTopicProposals);
export const loadActiveTopics = () => apiParsed('/api/topics?status=active', parseTopicChoices);

/** « Créer » : the topic the proposal describes, with its items. */
export async function createFromProposal(proposalId: string): Promise<void> {
  await api(apiPath`/api/topic-proposals/${proposalId}/create`, post({}));
}

/** « Rattacher à… » : the items join a topic that exists. */
export async function attachProposal(proposalId: string, topicId: string): Promise<void> {
  await api(apiPath`/api/topic-proposals/${proposalId}/attach`, post({ topicId }));
}

/** « Ignorer » : the proposal is closed, its items stay « À classer ». */
export async function ignoreProposal(proposalId: string): Promise<void> {
  await api(apiPath`/api/topic-proposals/${proposalId}/ignore`, post({}));
}
