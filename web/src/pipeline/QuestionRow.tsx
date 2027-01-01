import { useState, type ReactNode } from 'react';
import { isLater, type PendingQuestion } from '../../../shared/analysis.ts';
import { useAsyncAction } from '../async-action.ts';
import { answerQuestion } from '../backlog/decision-api.ts';
import { answerField, optionDetail } from '../backlog/decision-model.ts';
import { AlreadyAnswered } from '../backlog/EarlierAnswer.tsx';
import { AskDetails, QuestionExplanation } from '../backlog/QuestionDetails.tsx';
import { relativeTime } from '../format.ts';
import { Markdown } from '../Markdown.tsx';
import { href } from '../route.ts';
import { KIND_WORDS } from './pipeline-model.ts';

/**
 * [SPEC-PL-3] [SPEC-PL-10] A question to settle with what it takes to settle it: its text in full, what was explained
 * about it, then one line per option, the button that answers beside what the choice leads to, and « Demander des
 * détails… » when that is not enough. The note of an answer is typed in the inspector of the task. An action whose turn
 * has not come says what has to end first, and takes no answer yet.
 */
export function QuestionRow({
  item,
  now,
  sessionLink = true,
  children,
}: {
  item: PendingQuestion;
  now: number;
  /** Off where the row around it already opens the session. */
  sessionLink?: boolean;
  /** What the choice rests on besides the text: the reasons of the analysis for a confirmation. */
  children?: ReactNode;
}) {
  const { question } = item;
  const [other, setOther] = useState('');
  const { run, busy, error } = useAsyncAction((answer: string) => answerQuestion(question.id, answer, ''), {
    fallback: 'Réponse impossible',
  });
  const later = isLater(item);
  // An action without a button of its own is answered in words too: « fait », or what it asks to report.
  const free = question.kind !== 'confirm' && (question.kind !== 'action' || question.options.length === 0);
  const field = answerField(question);
  return (
    <li className={later ? 'pl-q later' : 'pl-q'} data-kind={question.kind}>
      <div className="pl-qm">
        <span className={`pl-kind ${question.kind}`}>{KIND_WORDS[question.kind]}</span>
        {item.subtaskLabels.length === 0 ? null : (
          <span className="pl-trunc">pour {item.subtaskLabels.join(', ')}</span>
        )}
        <span className="pl-when">{relativeTime(question.createdAt, now)}</span>
      </div>
      <Markdown className="pl-qt" text={question.text} />
      {later ? (
        <p className="pl-after" title={item.after?.map((step) => `${step.label} · ${step.title}`).join('\n')}>
          Possible après {item.after?.map((step) => step.label).join(', ')}
        </p>
      ) : (
        <>
          {children}
          <QuestionExplanation question={question} />
          {question.options.length === 0 ? null : (
            <div className="pl-opts" role="group" aria-label="Réponses">
              {question.options.map((option, index) => (
                <div key={option.label} className="pl-opt">
                  <button
                    type="button"
                    className={option.proposed ? 'btn sm primary' : 'btn sm'}
                    disabled={busy}
                    onClick={() => void run(option.label)}
                  >
                    {option.label}
                    {option.proposed ? ' · proposé' : ''}
                  </button>
                  <span>{optionDetail(question, index)}</span>
                </div>
              ))}
            </div>
          )}
          <AlreadyAnswered earlier={item.earlier} busy={busy} onAnswer={(answer) => void run(answer)} />
          {free ? (
            <form
              className="pl-other"
              onSubmit={(event) => {
                event.preventDefault();
                if (other.trim() !== '') void run(other.trim()).then((done) => done && setOther(''));
              }}
            >
              <input
                aria-label={field}
                placeholder={`${field}…`}
                value={other}
                disabled={busy}
                onChange={(event) => setOther(event.target.value)}
              />
              <button type="submit" className="btn sm" disabled={busy || other.trim() === ''}>
                Répondre
              </button>
            </form>
          ) : null}
          {sessionLink && question.kind === 'session' && question.sessionId !== null ? (
            <a className="btn sm pl-session" href={href(`#/s/${encodeURIComponent(question.sessionId)}`)}>
              Ouvrir la session
            </a>
          ) : null}
          <AskDetails question={question} />
        </>
      )}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
