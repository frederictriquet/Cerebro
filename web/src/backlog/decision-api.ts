import { api, apiParsed, apiPath } from '../api.ts';
import type { TaskVerdict } from '../../../shared/analysis.ts';
import { parseDecisionTask, parseTaskDecision, type TaskDecision } from '../../../shared/task-decision.ts';
import { parseTaskEventList } from '../../../shared/analysis.ts';
import type { Task } from '../../../shared/types.ts';

// [SPEC-PL-12] The calls of the decision inspector. The server broadcasts the changed task and `{type:'pipeline'}`, which
// the store and the inspector read again: nothing is kept here.

const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });

export function loadDecision(taskId: string): Promise<TaskDecision> {
  return apiParsed(apiPath`/api/tasks/${taskId}/decision`, parseTaskDecision);
}

export function loadHistory(taskId: string) {
  return apiParsed(apiPath`/api/tasks/${taskId}/history`, (raw) =>
    Array.isArray(raw) ? parseTaskEventList(raw) : null,
  );
}

export function answerQuestion(questionId: string, answer: string, note: string): Promise<Task> {
  return apiParsed(apiPath`/api/task-questions/${questionId}/answer`, parseDecisionTask, post({ answer, note }));
}

/** « Valider » ([SPEC-PL-4]): until the scheduler of lot 5 it validates and starts nothing. */
export function validateTask(taskId: string, review: boolean): Promise<Task> {
  return apiParsed(apiPath`/api/tasks/${taskId}/launch`, parseDecisionTask, post({ review }));
}

export function takeOverTask(taskId: string): Promise<Task> {
  return apiParsed(apiPath`/api/tasks/${taskId}/take-over`, parseDecisionTask, post({}));
}

export async function analyzeTask(taskId: string): Promise<void> {
  await api(apiPath`/api/tasks/${taskId}/analyze`, post({}));
}

export function correctVerdict(taskId: string, verdict: TaskVerdict, note: string, dependsOn: string[]): Promise<Task> {
  return apiParsed(apiPath`/api/tasks/${taskId}/verdict`, parseDecisionTask, post({ verdict, note, dependsOn }));
}
