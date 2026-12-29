import { useEffect, useRef, type CSSProperties } from 'react';
import { ownerAnswers, type PipelineCard, type PipelineView } from '../../../shared/pipeline.ts';
import { relativeTime } from '../format.ts';
import { Help } from '../Help.tsx';
import { IntegrationHold } from '../integrations/IntegrationHold.tsx';
import { useIntegrations } from '../integrations/context.ts';
import { cardGestures, heldEntry, type CardAction } from './pipeline-model.ts';
import { QuestionRow } from './QuestionRow.tsx';

/** Work that stopped without a question: why, and the gestures that start it again, or what lifts the hold of its copy. */
function StoppedRow({
  card,
  color,
  now,
  selected,
  onPick,
  onAct,
}: {
  card: PipelineCard;
  color: string | undefined;
  now: number;
  selected: boolean;
  onPick: (taskId: string) => void;
  onAct: (card: PipelineCard, action: CardAction) => void;
}) {
  const held = heldEntry(card, useIntegrations().pending);
  const gestures = cardGestures(card).filter((gesture) => held === undefined || gesture.action !== 'session');
  return (
    <li
      className={selected ? 'pl-q selected' : 'pl-q'}
      data-task={card.taskId ?? undefined}
      data-kind="stopped"
      onClick={() => {
        if (card.taskId !== null) onPick(card.taskId);
      }}
    >
      <div className="pl-qm">
        <span className="pl-kind">Bloquée</span>
        <span className="pl-dot" style={{ '--c': color ?? 'var(--faint)' } as CSSProperties} aria-hidden="true" />
        <span className="pl-id">{card.label}</span>
        <span className="pl-trunc" title={card.title}>
          {card.subtask?.title ?? card.title}
        </span>
        <span className="pl-when">{relativeTime(card.at, now)}</span>
      </div>
      {held === undefined ? (
        <p className="pl-qt">{card.detail}</p>
      ) : (
        <div onClick={(event) => event.stopPropagation()}>
          <IntegrationHold copy={held.copy} run={held.run} since={held.since} />
        </div>
      )}
      <div className="pl-qa" role="group" aria-label="Gestes" onClick={(event) => event.stopPropagation()}>
        {gestures.map((gesture) => (
          <button
            key={gesture.action}
            type="button"
            className={gesture.primary ? 'btn sm primary' : 'btn sm'}
            onClick={() => onAct(card, gesture.action)}
          >
            {gesture.label}
          </button>
        ))}
      </div>
    </li>
  );
}

/**
 * [SPEC-PL-3] [SPEC-PL-10] « Attend ta réponse » under the columns: the text of everything the column of the same name
 * counts, and where to answer it. Picking a card of the board brings its rows into view. « Plus tard » lists the actions
 * that other steps have to make possible first: they are in no count.
 */
export function AnswerPanel({
  view,
  colors,
  now,
  pickedTask,
  onPick,
  onAct,
}: {
  view: PipelineView;
  colors: ReadonlyMap<string, string>;
  now: number;
  pickedTask: string | null;
  onPick: (taskId: string) => void;
  onAct: (card: PipelineCard, action: CardAction) => void;
}) {
  const answers = ownerAnswers(view.columns.answer, view.decisions);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pickedTask === null) return;
    body.current?.querySelector(`[data-task="${CSS.escape(pickedTask)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [pickedTask]);
  const questions = (rows: typeof answers.now) =>
    rows.map((item) => (
      <QuestionRow
        key={item.question.id}
        item={item}
        color={colors.get(item.projectId)}
        now={now}
        selected={pickedTask === item.question.taskId}
        onPick={onPick}
      />
    ));
  return (
    <section className="pl-panel pl-answers" aria-label="Attend ta réponse : questions et actions">
      <header className="pl-ph">
        <h3>
          <Help text="Le détail de la colonne du même nom : ce que toi seul peux débloquer maintenant, le plus bloquant d’abord. « Plus tard » : les actions qu’une étape précédente doit d’abord rendre possibles, rien à faire d’ici là.">
            Attend ta réponse
          </Help>
        </h3>
        <span className={answers.count > 0 ? 'pl-cnt w' : 'pl-cnt'}>{answers.count}</span>
      </header>
      <div className="pl-pb" ref={body}>
        {answers.count === 0 ? (
          <p className="pl-empty">Rien n’attend ta réponse.</p>
        ) : (
          <ul className="pl-questions">
            {answers.stopped.map((card) => (
              <StoppedRow
                key={card.key}
                card={card}
                color={colors.get(card.projectId)}
                now={now}
                selected={card.taskId !== null && pickedTask === card.taskId}
                onPick={onPick}
                onAct={onAct}
              />
            ))}
            {questions(answers.now)}
          </ul>
        )}
        {answers.later.length === 0 ? null : (
          <>
            <div className="pl-sec pl-later">
              Plus tard<span className="pl-end">{answers.later.length}</span>
            </div>
            <ul className="pl-questions" aria-label="Plus tard">
              {questions(answers.later)}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
