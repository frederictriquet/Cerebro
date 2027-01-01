import type { PendingQuestion } from '../../../shared/analysis.ts';
import { href, taskHash } from '../route.ts';
import { QuestionItem } from './DecisionQuestions.tsx';
import { taskTitle } from './tasks.ts';
import './backlog.css';

/**
 * [SPEC-PL-3] The questions to decide, away from the task they come from (the home, the « À traiter » tab of the phone):
 * the task, which opens in its own inspector, then the question and its options.
 */
export function PendingQuestions({ pending }: { pending: readonly PendingQuestion[] }) {
  return (
    <ul className="decision-questions" aria-label="Attend ta réponse">
      {pending.map((item) => (
        <QuestionItem
          key={item.question.id}
          question={item.question}
          holds={item.subtaskLabels}
          earlier={item.earlier}
          context={
            <a href={href(taskHash(item.projectId, item.question.taskId))} title="Ouvrir la tâche">
              {taskTitle(item.taskTitle)}
            </a>
          }
        />
      ))}
    </ul>
  );
}
