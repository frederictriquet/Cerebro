import { api, apiOnMachine, apiParsed, apiPath } from '../api.ts';
import { parsePipelineView, type PipelineView } from '../../../shared/pipeline.ts';

// [SPEC-PL-12] The calls of the Pipeline screen. The server broadcasts `{type:'pipeline'}` after each of them: the screen
// reads the view again then, nothing is kept here.

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export function loadPipeline(projectId: string | null): Promise<PipelineView> {
  return apiParsed(
    projectId === null ? '/api/pipeline' : apiPath`/api/pipeline?projectId=${projectId}`,
    parsePipelineView,
  );
}

/** [SPEC-PL-10] The view of another machine (null: this one), through the relay: « Sur une autre machine ». */
export async function loadPipelineOn(machine: string | null): Promise<PipelineView> {
  const view = parsePipelineView(await apiOnMachine(machine, '/api/pipeline'));
  if (view === null) throw new Error('Réponse du serveur invalide (/api/pipeline)');
  return view;
}

/** « Suspendre » and « Reprendre »: the state is kept in `scheduler.json` ([SPEC-PL-6]). */
export async function setSuspended(suspended: boolean): Promise<void> {
  await api('/api/scheduler', send('PATCH', { suspended }));
}

/** A card dragged in front of another one, or to the end (`before: null`) ([SPEC-PL-6]). */
export async function moveInQueue(taskId: string, before: string | null): Promise<void> {
  await api(apiPath`/api/tasks/${taskId}/queue`, send('POST', { before }));
}

export async function dismissReview(subtaskId: string): Promise<void> {
  await api(apiPath`/api/subtasks/${subtaskId}/dismiss-review`, send('POST', {}));
}

/** « Tout classer »: in one write, so the cards leave together. */
export async function dismissReviews(subtaskIds: readonly string[]): Promise<void> {
  await api('/api/subtasks/dismiss-reviews', send('POST', { ids: subtaskIds }));
}

export async function markSubtaskDone(subtaskId: string): Promise<void> {
  await api(apiPath`/api/subtasks/${subtaskId}/done`, send('POST', {}));
}

/** « Relancer »: a new session for the same sub-task. A launch that cannot start says why in its answer. */
export async function retryRun(runId: string): Promise<void> {
  const answer = await api(apiPath`/api/task-runs/${runId}/retry`, send('POST', {}));
  const reason = typeof answer === 'object' && answer !== null ? (answer as { reason?: unknown }).reason : null;
  if (typeof reason === 'string' && reason !== '') throw new Error(reason);
}

export async function cancelRun(runId: string): Promise<void> {
  await api(apiPath`/api/task-runs/${runId}/cancel`, send('POST', {}));
}

export async function validateRun(runId: string): Promise<void> {
  const answer = await api(apiPath`/api/task-runs/${runId}/validate`, send('POST', {}));
  const reason = typeof answer === 'object' && answer !== null ? (answer as { reason?: unknown }).reason : null;
  if (typeof reason === 'string' && reason !== '') throw new Error(reason);
}

export interface SubtaskDraft {
  id: string | null;
  title: string;
  detail: string;
  doneCriterion: string;
}

/** « Modifier » the sub-tasks still to do ([SPEC-PL-10]); 409 when one of them started meanwhile. */
export async function editSubtasks(taskId: string, subtasks: readonly SubtaskDraft[]): Promise<void> {
  await api(apiPath`/api/tasks/${taskId}/subtasks`, send('PUT', { subtasks }));
}

/** « Confier à une session » ([SPEC-PL-8]). */
export async function entrustEpic(epicId: string, sessionId: string): Promise<void> {
  await api(apiPath`/api/epics/${epicId}/entrust`, send('POST', { sessionId }));
}
