import type { TaskQuestion } from '../shared/analysis.ts';
import type { Task } from '../shared/types.ts';
import type { CerebroDatabase } from './db.ts';
import { TaskAnalysisStore } from './task-analysis-store.ts';
import { errorMessage } from './util.ts';

/** What the analyzer needs of Slack: the direct message for the decisions of an analysis. */
export interface DecisionMessenger {
  notifyDecisions(task: Task, questions: readonly TaskQuestion[]): Promise<TaskQuestion[]>;
}

/**
 * [SPEC-SL-3] `onQuestions` of the analyzer: the owner is told by direct message, once per analysis, about the decisions
 * it asks; the questions told are marked so that no later analysis tells them again. A message that could not be
 * sent is written in the history of the task, where the owner reads the decisions, and logged; nothing is retried.
 * `changed` is called when the history of a task changed, so that the interface reads it again.
 */
export function notifyAnalysisQuestions(
  db: CerebroDatabase,
  messenger: DecisionMessenger,
  changed: () => void,
  log: (cause: unknown, message: string) => void,
): (task: Task, questions: TaskQuestion[]) => void {
  const store = new TaskAnalysisStore(db);
  return (task, questions) => {
    void messenger.notifyDecisions(task, questions).then(
      (told) =>
        store.markQuestionsNotified(
          told.map((question) => question.id),
          Date.now(),
        ),
      (cause: unknown) => {
        db.recordTaskEvent(task.id, 'note', `Le message Slack n’a pas pu être envoyé : ${errorMessage(cause)}`);
        changed();
        log(cause, 'Message Slack des décisions d’une analyse non envoyé');
      },
    );
  };
}
