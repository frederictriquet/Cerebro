import type { QuotaProposal } from '../../shared/quota-proposals.ts';

// [SPEC-PL-19] What the interface says of a proposal made at the quota cap.

/** The object on screen: an open session, or a task whose sub-task waits. */
export type ProposalSubject = { sessionId: string } | { taskId: string };

export function proposalFor(proposals: readonly QuotaProposal[], subject: ProposalSubject): QuotaProposal | null {
  return (
    proposals.find((proposal) =>
      proposal.kind === 'session'
        ? 'sessionId' in subject && proposal.sessionId === subject.sessionId
        : 'taskId' in subject && proposal.taskId === subject.taskId,
    ) ?? null
  );
}

/** « claude à 96 %, claude 2 à 12 % ». */
export function proposalLoads({ from, to }: QuotaProposal): string {
  return `${from.name} à ${from.percent} %, ${to.name} à ${to.percent} %`;
}

export function proposalAction({ kind, to }: QuotaProposal): string {
  return kind === 'session' ? `Nouvelle session sur ${to.name}` : `Lancer sur ${to.name}`;
}

/** The tooltip of the button: what the click does. */
export function proposalHelp({ kind, from, to }: QuotaProposal): string {
  return kind === 'session'
    ? `Ouvre une session neuve sur ${to.name}, dans le même dossier, avec le même modèle, le même effort et le même mode. Aucun message n’est envoyé et cette session reste ouverte.`
    : `Remplace ${from.name} par ${to.name} dans les réglages de la tâche, puis lance la sous-tâche qui attend`;
}
