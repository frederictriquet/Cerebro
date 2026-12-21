import { useState, type ReactNode } from 'react';
import type { TaskQuestion, TaskSubtask } from '../../../shared/analysis.ts';
import { useAsyncAction } from '../async-action.ts';
import { answerQuestion } from './decision-api.ts';
import { blockedLabels, QUESTION_KIND_LABELS } from './decision-model.ts';
import './backlog.css';

// [SPEC-PL-3] [SPEC-PL-10] The questions of the analysis still open: the text, what it holds, one button per option
// (a click answers, with the precision typed above), and why an answer was refused.
export function QuestionItem({
  question,
  holds,
  context,
}: {
  question: TaskQuestion;
  /** Names (`c2d8·2`) of the sub-tasks the answer is awaited by. */
  holds: readonly string[];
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
      <input
        className="decision-note"
        aria-label="Précision"
        placeholder="Précision (facultatif)"
        value={note}
        disabled={busy}
        onChange={(event) => setNote(event.target.value)}
      />
      <div className="row-actions decision-options" role="group" aria-label="Réponses">
        {question.options.map((option) => (
          <button
            key={option.label}
            type="button"
            className={option.proposed ? 'btn primary' : 'btn'}
            title={option.detail === '' ? undefined : option.detail}
            disabled={busy}
            onClick={() => void run(option.label)}
          >
            {option.label}
            {option.proposed ? ' (proposé)' : ''}
          </button>
        ))}
      </div>
      {question.kind === 'question' || question.kind === 'session' ? (
        // [SPEC-PL-3] « Autre réponse… » : a question also takes an answer of the owner's own. [SPEC-PL-9] A question a
        // session asked has no option: its answer is the owner's text, which Cerebro types into the session.
        <form
          className="decision-other"
          onSubmit={(event) => {
            event.preventDefault();
            if (other.trim() !== '') void run(other.trim());
          }}
        >
          <input
            aria-label={question.kind === 'session' ? 'Réponse à taper dans la session' : 'Autre réponse'}
            placeholder={question.kind === 'session' ? 'Réponse à taper dans la session…' : 'Autre réponse…'}
            value={other}
            disabled={busy}
            onChange={(event) => setOther(event.target.value)}
          />
          <button type="submit" className="btn" disabled={busy || other.trim() === ''}>
            Répondre
          </button>
        </form>
      ) : null}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

export function DecisionQuestions({
  questions,
  subtasks,
}: {
  questions: readonly TaskQuestion[];
  subtasks: readonly TaskSubtask[];
}) {
  const open = questions.filter((question) => question.status === 'open');
  if (open.length === 0) return null;
  return (
    <section className="decision-section" aria-label="À trancher">
      <h3>À trancher</h3>
      <ul className="decision-questions">
        {open.map((question) => (
          <QuestionItem key={question.id} question={question} holds={blockedLabels(question, subtasks)} />
        ))}
      </ul>
    </section>
  );
}
