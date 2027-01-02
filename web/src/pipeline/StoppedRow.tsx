import type { PipelineCard } from '../../../shared/pipeline.ts';
import { ActivityStatus } from '../ActivityStatus.tsx';
import { relativeTime } from '../format.ts';
import { useIntegrations } from '../integrations/context.ts';
import { IntegrationHold } from '../integrations/IntegrationHold.tsx';
import { cardGestures, heldEntry, type CardAction } from './pipeline-model.ts';

/** Work that stopped without a question: why, and the gestures that start it again, or what lifts the hold of its copy. */
export function StoppedRow({
  card,
  now,
  doing = null,
  onAct,
}: {
  card: PipelineCard;
  now: number;
  /** The gesture being carried out on this card. */
  doing?: CardAction | null;
  onAct: (card: PipelineCard, action: CardAction) => void;
}) {
  const held = heldEntry(card, useIntegrations().pending);
  // The title above already opens the task.
  const gestures = cardGestures(card).filter(
    (gesture) => gesture.action !== 'open' && (held === undefined || gesture.action !== 'session'),
  );
  return (
    <li className="pl-q" data-kind="stopped">
      <div className="pl-qm">
        <span className="pl-kind">{doing === 'retry' ? 'Relance en cours' : 'Bloquée'}</span>
        {card.subtask === null ? null : (
          <span className="pl-trunc" title={card.subtask.title}>
            {card.label} {card.subtask.title}
          </span>
        )}
        <span className="pl-when">{relativeTime(card.at, now)}</span>
      </div>
      {held === undefined ? (
        <p className="pl-qt">{card.detail}</p>
      ) : (
        <IntegrationHold copy={held.copy} run={held.run} since={held.since} />
      )}
      {gestures.length === 0 ? null : (
        <div className="pl-qa" role="group" aria-label="Gestes">
          {gestures.map((gesture) => (
            <button
              key={gesture.action}
              type="button"
              className={gesture.primary ? 'btn sm primary' : 'btn sm'}
              disabled={doing !== null}
              onClick={() => onAct(card, gesture.action)}
            >
              {doing === gesture.action ? <ActivityStatus>{gesture.label}…</ActivityStatus> : gesture.label}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}
