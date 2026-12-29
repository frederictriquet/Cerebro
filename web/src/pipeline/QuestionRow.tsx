import { useState, type CSSProperties } from 'react';
import { isLater, type PendingQuestion } from '../../../shared/analysis.ts';
import { useAsyncAction } from '../async-action.ts';
import { answerQuestion } from '../backlog/decision-api.ts';
import { taskTitle } from '../backlog/tasks.ts';
import { relativeTime } from '../format.ts';
import { KIND_WORDS } from './pipeline-model.ts';

/**
 * [SPEC-PL-3] [SPEC-PL-10] A question to settle in one dense block, as the Pipeline screen draws it: its kind, the
 * task it belongs to, how many sub-tasks it blocks, the text, then a button per option and a field for another answer.
 * A click answers; the note of the answer is typed in the inspector of the task. An action whose turn has not come says
 * what has to end first, and takes no answer yet.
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
  const later = isLater(item);
  // An action without a button of its own is answered in words too: « fait », or what it asks to report.
  const free = question.kind !== 'confirm' && (question.kind !== 'action' || question.options.length === 0);
  const field =
    question.kind === 'session'
      ? 'Réponse à taper dans la session'
      : question.kind === 'action'
        ? 'C’est fait'
        : 'Autre réponse';
  return (
    <li
      className={`pl-q${selected ? ' selected' : ''}${later ? ' later' : ''}`}
      data-task={question.taskId}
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
        {item.blockedSubtasks > 0 && !later ? (
          <span className="pl-blk" title={item.subtaskLabels.join(', ')}>
            bloque {item.blockedSubtasks}
          </span>
        ) : null}
        <span className="pl-when">{relativeTime(question.createdAt, now)}</span>
      </div>
      <p className="pl-qt">{question.text}</p>
      {later ? (
        <p className="pl-after" title={item.after?.map((step) => `${step.label} · ${step.title}`).join('\n')}>
          Possible après {item.after?.map((step) => step.label).join(', ')}
        </p>
      ) : (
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
                aria-label={field}
                placeholder={question.kind === 'action' ? 'C’est fait, ou ce qui est demandé…' : `${field}…`}
                value={other}
                disabled={busy}
                onChange={(event) => setOther(event.target.value)}
              />
            </form>
          ) : null}
        </div>
      )}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
