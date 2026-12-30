import { api, apiParsed, apiPath } from '../api.ts';
import type { TaskVerdict } from '../../../shared/analysis.ts';
import {
  parseDecisionTask,
  parseLaunchAnswer,
  parseTaskDecision,
  type LaunchAnswer,
  type TaskDecision,
} from '../../../shared/task-decision.ts';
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

/** [SPEC-PL-3] « Demander des détails »: the explanation is read with the decision once the agent has written it. */
export async function askDetails(questionId: string, asked: string): Promise<void> {
  await api(apiPath`/api/task-questions/${questionId}/details`, post({ asked }));
}

/**
 * « Lancer » ([SPEC-PL-4]): validates the task and starts its first ready sub-task at once, outside the caps. `force` is
 * « Lancer quand même »: the tasks it depends on are left out. The answer says why nothing started when that is so.
 */
export function launchTask(taskId: string, options: { review: boolean; force: boolean }): Promise<LaunchAnswer> {
  return apiParsed(apiPath`/api/tasks/${taskId}/launch`, parseLaunchAnswer, post(options));
}

export function takeOverTask(taskId: string): Promise<Task> {
  return apiParsed(apiPath`/api/tasks/${taskId}/take-over`, parseDecisionTask, post({}));
}

/** `replaceEdited` confirms that a splitting edited by hand may be replaced ([SPEC-PL-10]); the server refuses without. */
export async function analyzeTask(taskId: string, replaceEdited = false): Promise<void> {
  await api(apiPath`/api/tasks/${taskId}/analyze`, post(replaceEdited ? { replaceEdited: true } : {}));
}

export function correctVerdict(taskId: string, verdict: TaskVerdict, note: string, dependsOn: string[]): Promise<Task> {
  return apiParsed(apiPath`/api/tasks/${taskId}/verdict`, parseDecisionTask, post({ verdict, note, dependsOn }));
}
