import { useAsyncAction } from './async-action.ts';
import { proposalAction, proposalFor, proposalHelp, proposalLoads, type ProposalSubject } from './quota-proposal.ts';
import { go } from './route.ts';
import { useStore } from './store.tsx';
import './quota-proposal.css';

/**
 * [SPEC-PL-19] « Quota atteint »: the load of the two accounts and the button that opens the session on the other one.
 * It stands on the object it is about (session, task) and draws nothing without a proposal. The failure of a click
 * stays on screen even when the proposal has gone meanwhile. Give it the id of the object as `key`.
 */
export function QuotaProposalNotice({
  subject,
  className,
  buttonClass = 'btn sm',
  reasonShown = false,
  onNavigate,
}: {
  subject: ProposalSubject;
  className?: string;
  buttonClass?: string;
  /** The object already says that the quota holds it: only the loads are written. */
  reasonShown?: boolean;
  /** The session opened: a popover that holds the notice closes. */
  onNavigate?: () => void;
}) {
  const { quotaProposals, openQuotaProposal } = useStore();
  const proposal = proposalFor(quotaProposals, subject);
  const { run, busy, error } = useAsyncAction(
    async (id: string) => {
      const session = await openQuotaProposal(id);
      onNavigate?.();
      go(`#/s/${session.id}`);
    },
    { fallback: 'le serveur n’a pas répondu' },
  );
  if (proposal === null && error === null) return null;
  return (
    <div className={`quota-proposal${className === undefined ? '' : ` ${className}`}`}>
      {proposal === null ? null : (
        <>
          <span
            className="quota-proposal-loads"
            role="status"
            title={`Plafond de quota de la machine : ${proposal.cap} %`}
          >
            {reasonShown ? '' : 'Quota atteint : '}
            {proposalLoads(proposal)}
          </span>
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            title={proposalHelp(proposal)}
            onClick={() => void run(proposal.id)}
          >
            {busy ? 'Lancement…' : proposalAction(proposal)}
          </button>
        </>
      )}
      {error === null ? null : (
        <p className="form-error" role="alert">
          Lancement impossible : {error}
        </p>
      )}
    </div>
  );
}
