import { useState, type ReactNode } from 'react';
import type { EarlierAnswer, TaskQuestion } from '../../../shared/analysis.ts';
import { useAsyncAction } from '../async-action.ts';
import { answerQuestion } from './decision-api.ts';
import { answerField, optionDetail, QUESTION_KIND_LABELS } from './decision-model.ts';
import { AlreadyAnswered } from './EarlierAnswer.tsx';
import { AskDetails, QuestionExplanation } from './QuestionDetails.tsx';
import './backlog.css';
import './inspector.css';

// [SPEC-PL-3] [SPEC-PL-10] A question of the analysis still open, as the attention panel lists it: the text, what it
// holds, one button per option with what it leads to (a click answers, with the precision typed above), « Demander des
// détails… », and why an answer was refused. The
// inspector of a task draws the same question as a card (`DecisionCards.tsx`).
export function QuestionItem({
  question,
  holds,
  earlier,
  context,
}: {
  question: TaskQuestion;
  /** Names (`c2d8·2`) of the sub-tasks the answer is awaited by. */
  holds: readonly string[];
  /** What the owner already answered to the sub-task before this action. */
  earlier?: EarlierAnswer | null | undefined;
  /** The task it belongs to, when the question is read away from the task. */
  context?: ReactNode;
}) {
  const [note, setNote] = useState('');
  const [other, setOther] = useState('');
  const { run, busy, error } = useAsyncAction((answer: string) => answerQuestion(question.id, answer, note.trim()), {
    fallback: 'Réponse impossible',
  });
  return (
    <li className="decision-question" data-kind={question.kind}>
      {context === undefined ? null : <p className="decision-context">{context}</p>}
      <p className="decision-question-text">
        <span className="pill task-status triage-human">{QUESTION_KIND_LABELS[question.kind]}</span> {question.text}
      </p>
      {holds.length > 0 ? <p className="meta">Retient {holds.join(', ')}</p> : null}
      <QuestionExplanation question={question} />
      <input
        className="decision-note"
        aria-label="Précision"
        placeholder="Précision (facultatif)"
        value={note}
        disabled={busy}
        onChange={(event) => setNote(event.target.value)}
      />
      <div className="row-actions decision-options" role="group" aria-label="Réponses">
        {question.options.map((option, index) => (
          <div key={option.label} className="decision-option">
            <button
              type="button"
              className={option.proposed ? 'btn primary' : 'btn'}
              disabled={busy}
              onClick={() => void run(option.label)}
            >
              {option.label}
              {option.proposed ? ' (proposé)' : ''}
            </button>
            {optionDetail(question, index) === '' ? null : <p className="meta">{optionDetail(question, index)}</p>}
          </div>
        ))}
      </div>
      <AlreadyAnswered earlier={earlier} busy={busy} onAnswer={(answer) => void run(answer)} />
      {question.kind === 'question' ||
      question.kind === 'session' ||
      (question.kind === 'action' && question.options.length === 0) ? (
        // [SPEC-PL-3] « Autre réponse… » : a question also takes an answer of the owner's own. [SPEC-PL-9] A question a
        // session asked has no option: its answer is the owner's text, which Cerebro types into the session. Nor has an
        // action without a button: it would else have no way to be answered.
        <form
          className="decision-other"
          onSubmit={(event) => {
            event.preventDefault();
            if (other.trim() !== '') void run(other.trim());
          }}
        >
          <input
            aria-label={answerField(question)}
            placeholder={`${answerField(question)}…`}
            value={other}
            disabled={busy}
            onChange={(event) => setOther(event.target.value)}
          />
          <button type="submit" className="btn" disabled={busy || other.trim() === ''}>
            Répondre
          </button>
        </form>
      ) : null}
      <AskDetails question={question} />
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
