import { parseSession } from '../../../shared/types.ts';
import {
  parsePendingIntegrations,
  parseWorktreeView,
  type FolderOperation,
  type PendingIntegration,
} from '../../../shared/worktrees.ts';
import { api, ApiError, apiParsed, apiPath } from '../api.ts';

/** `null`: the machine runs a version that does not list them. */
export async function loadIntegrations(): Promise<PendingIntegration[] | null> {
  try {
    return (await apiParsed('/api/integrations', parsePendingIntegrations)).integrations;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return null;
    throw cause;
  }
}

/** « Valider »: integrates the copy and ends the task. Answers why it could not be done yet, or null. */
export async function validateIntegration(runId: string): Promise<string | null> {
  const answer = await api(apiPath`/api/task-runs/${runId}/validate`, { method: 'POST', body: '{}' });
  const reason = typeof answer === 'object' && answer !== null ? (answer as { reason?: unknown }).reason : null;
  return typeof reason === 'string' && reason !== '' ? reason : null;
}

export async function resolveWithSession(copyId: string): Promise<void> {
  await apiParsed(apiPath`/api/worktrees/${copyId}/resolve-conflicts`, parseSession, { method: 'POST' });
}

/** « Résoudre les conflits »: merges the target into the copy, then a session resolves what is left in conflict. */
export async function resolveConflicts(copyId: string): Promise<void> {
  const view = await apiParsed(apiPath`/api/worktrees/${copyId}/update-from-target`, parseWorktreeView, {
    method: 'POST',
  });
  if (view.mergeInProgress) await resolveWithSession(copyId);
}

/** Ends the Git operation left in the project folder, or in the copy: finished as it is there, or given up. */
export async function settleOperation(
  copyId: string,
  action: 'finish' | 'abort',
  kind: FolderOperation['kind'],
  place: 'copy' | 'project',
): Promise<void> {
  const where = place === 'copy' ? 'copy-operation' : 'target-operation';
  await api(apiPath`/api/worktrees/${copyId}/${where}/${action}`, {
    method: 'POST',
    body: JSON.stringify({ kind }),
  });
}

export async function endSession(sessionId: string): Promise<void> {
  await api(apiPath`/api/sessions/${sessionId}/kill`, { method: 'POST' });
}

export async function finishUpdate(copyId: string): Promise<void> {
  await api(apiPath`/api/worktrees/${copyId}/update-from-target/finish`, { method: 'POST' });
}

/**
 * [SPEC-PL-7] « Réessayer »: makes the update that holds the next sub-task again at once. What still holds it is on the
 * line, read again after every action.
 */
export async function retryUpdate(runId: string): Promise<void> {
  await api(apiPath`/api/task-runs/${runId}/retry-update`, { method: 'POST', body: '{}' });
}
