import type { EarlierAnswer } from '../../../shared/analysis.ts';
import { formatDateTime } from '../format.ts';
import './inspector.css';

/** Longest answer repeated to the sub-task that follows: the route takes 2 000 characters. */
const MAX_REPEATED = 1500;

/**
 * [SPEC-PL-3] The owner already answered the sub-task that comes before this action: one gesture lets the work go on
 * with that answer, instead of typing it again.
 */
export function AlreadyAnswered({
  earlier,
  busy,
  onAnswer,
}: {
  earlier: EarlierAnswer | null | undefined;
  busy: boolean;
  onAnswer: (answer: string) => void;
}) {
  if (earlier == null) return null;
  const { label, at, answer } = earlier;
  const said =
    answer === null ? 'sa réponse est dans le résumé de cette sous-tâche' : answer.slice(0, MAX_REPEATED).trim();
  return (
    <div className="earlier-answer">
      <button
        type="button"
        className="btn sm"
        disabled={busy}
        onClick={() => onAnswer(`Déjà répondu pendant ${label} : ${said}`)}
      >
        J’ai déjà répondu
      </button>
      <span>
        Tu as répondu à une question de {label} le {formatDateTime(at)}
        {answer === null ? '' : ` : « ${answer} »`}. La suite repart avec cette réponse.
      </span>
    </div>
  );
}
