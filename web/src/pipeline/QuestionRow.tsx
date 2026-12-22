import { useState, type CSSProperties } from 'react';
import type { PendingQuestion } from '../../../shared/analysis.ts';
import { useAsyncAction } from '../async-action.ts';
import { answerQuestion } from '../backlog/decision-api.ts';
import { taskTitle } from '../backlog/tasks.ts';
import { relativeTime } from '../format.ts';

/** The word before a question, as the mockup writes it (« Confirmer » asks for a go, not for a confirmation page). */
const KIND_WORDS = { question: 'Question', action: 'Action', confirm: 'Confirmer', session: 'Session' } as const;

/**
 * [SPEC-PL-3] [SPEC-PL-10] A question to settle in one dense block, as the Pipeline screen draws it: its kind, the
 * task it belongs to, how many sub-tasks it blocks, the text, then a button per option and a field for another answer.
 * A click answers; the note of the answer is typed in the inspector of the task.
 */
export function QuestionRow({
  item,
  color,
  now,
  selected,
  onPick,
}: {
  item: PendingQuestion;
  /** The color of the project of the task. */
  color: string | undefined;
  now: number;
  selected: boolean;
  onPick: (taskId: string) => void;
}) {
  const { question } = item;
  const [other, setOther] = useState('');
  const { run, busy, error } = useAsyncAction((answer: string) => answerQuestion(question.id, answer, ''), {
    fallback: 'Réponse impossible',
  });
  const label = item.subtaskLabels[0] ?? question.taskId.slice(0, 4);
  const free = question.kind === 'question' || question.kind === 'session';
  return (
    <li
      className={selected ? 'pl-q selected' : 'pl-q'}
      data-kind={question.kind}
      onClick={() => onPick(question.taskId)}
    >
      <div className="pl-qm">
        <span className={`pl-kind ${question.kind}`}>{KIND_WORDS[question.kind]}</span>
        <span className="pl-dot" style={{ '--c': color ?? 'var(--faint)' } as CSSProperties} aria-hidden="true" />
        <span className="pl-id">{label}</span>
        <span className="pl-trunc" title={item.taskTitle}>
          {taskTitle(item.taskTitle)}
        </span>
        {item.blockedSubtasks > 0 ? (
          <span className="pl-blk" title={item.subtaskLabels.join(', ')}>
            bloque {item.blockedSubtasks}
          </span>
        ) : null}
        <span className="pl-when">{relativeTime(question.createdAt, now)}</span>
      </div>
      <p className="pl-qt">{question.text}</p>
      <div className="pl-qa" role="group" aria-label="Réponses" onClick={(event) => event.stopPropagation()}>
        {question.options.map((option) => (
          <button
            key={option.label}
            type="button"
            className={option.proposed ? 'btn sm primary' : 'btn sm'}
            title={option.detail === '' ? undefined : option.detail}
            disabled={busy}
            onClick={() => void run(option.label)}
          >
            {option.label}
            {option.proposed ? ' · proposé' : ''}
          </button>
        ))}
        {free ? (
          <form
            className="pl-other"
            onSubmit={(event) => {
              event.preventDefault();
              if (other.trim() !== '') void run(other.trim()).then((done) => done && setOther(''));
            }}
          >
            <input
              aria-label={question.kind === 'session' ? 'Réponse à taper dans la session' : 'Autre réponse'}
              placeholder={question.kind === 'session' ? 'Réponse à taper dans la session…' : 'Autre réponse…'}
              value={other}
              disabled={busy}
              onChange={(event) => setOther(event.target.value)}
            />
          </form>
        ) : null}
      </div>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
