// Shared notification and blocking-question handler for `POST /api/notify/:id` and the `cerebro_notify` MCP tool
// ([SPEC-PL-9], [SPEC-PL-18]).

import type { TaskQuestion } from '../shared/analysis.ts';
import type { Session } from '../shared/types.ts';
import { SLACK_ENABLED } from './config.ts';
import { appendHookLog } from './hook-log.ts';
import type { SessionManager } from './sessions.ts';
import type { SlackNotifier } from './slack.ts';
import type { TaskExecution } from './task-execution.ts';
import { asRecord } from './util.ts';

export const SESSION_NOTIFY_MAX_LENGTH = 3_000;

export type SessionNotifyKind = 'notify' | 'ask';

export type SessionNotifyTarget = Pick<Session, 'id' | 'agent' | 'subtaskId'>;

export interface SessionNotifyDeps {
  sessions: Pick<SessionManager, 'markAsked'>;
  execution: Pick<TaskExecution, 'askQuestion' | 'noteSlackFailure'>;
  notifier: Pick<SlackNotifier, 'agentMessagesRefusal' | 'queueAgentMessage'>;
  slackEnabled?: boolean;
  appendLog?: (entry: unknown) => void;
}

export type SessionNotifyResult =
  | { ok: true; delivery: 'slack'; queued: boolean; pending: true }
  | { ok: true; delivery: 'registered' }
  | { ok: false; status: 400 | 502 | 503; message: string; askedInUi: boolean };

/**
 * Validates and dispatches an agent notification or blocking question (`kind: 'notify' | 'ask'`, `text` 1..3000 chars
 * after `trim`). Records `event: 'cerebro-notify'` in `hooks.jsonl`, marks `ask` questions in the UI (`markAsked`) and
 * in the active sub-task run (`askQuestion`, `[SPEC-PL-9]`), then queues the Slack message when enabled and permitted.
 * When a sub-task question is registered for its owner, missing/disabled/failing Slack still succeeds (`[SPEC-PL-18]`).
 */
export function notifySession(
  deps: SessionNotifyDeps,
  session: SessionNotifyTarget,
  raw: unknown,
): SessionNotifyResult {
  const body = asRecord(raw);
  if (body === null || (body.kind !== 'notify' && body.kind !== 'ask') || typeof body.text !== 'string') {
    return { ok: false, status: 400, message: 'kind ou text invalide', askedInUi: false };
  }
  const kind: SessionNotifyKind = body.kind;
  const text = body.text.trim();
  if (text === '' || text.length > SESSION_NOTIFY_MAX_LENGTH) {
    return {
      ok: false,
      status: 400,
      message: 'Le texte doit contenir entre 1 et 3 000 caractères',
      askedInUi: false,
    };
  }
  (deps.appendLog ?? appendHookLog)({
    at: new Date().toISOString(),
    session: session.id,
    agent: session.agent,
    event: 'cerebro-notify',
    payload: { kind, text },
  });
  // Even without Slack, the end of the turn must show as a question in the UI.
  let kept: TaskQuestion | null = null;
  const askedInUi = kind === 'ask';
  if (askedInUi) {
    deps.sessions.markAsked(session.id, text);
    // [SPEC-PL-9] A sub-task session that asks stops its task only: the question is kept for the owner.
    if (session.subtaskId !== null) kept = deps.execution.askQuestion(session.id, text);
  }
  // [SPEC-PL-18] The question kept for the owner is enough: the agent is told so and ends its turn, whether Slack is
  // missing, switched off for agent messages, or fails to send (the history of the task then says it).
  const slackEnabled = deps.slackEnabled ?? SLACK_ENABLED;
  if (!slackEnabled) {
    return kept !== null
      ? { ok: true, delivery: 'registered' }
      : { ok: false, status: 503, message: "Slack n'est pas configuré", askedInUi };
  }
  const refusal = deps.notifier.agentMessagesRefusal(session.id);
  if (refusal !== null) {
    return kept !== null
      ? { ok: true, delivery: 'registered' }
      : { ok: false, status: 503, message: refusal, askedInUi };
  }
  // Answered once queued, without waiting for Slack: a slow call (DNS, network) outlasted the CLI's 10 s and the
  // agent took its registered question for lost. `pending`: posted in the background, retried on transient errors.
  // `queued`: a Slack 429 window delays it.
  try {
    const asked = kept;
    const queued = deps.notifier.queueAgentMessage(
      session.id,
      kind,
      text,
      asked === null ? undefined : (cause) => deps.execution.noteSlackFailure(asked.taskId, cause),
    );
    return { ok: true, delivery: 'slack', queued, pending: true };
  } catch (caught) {
    console.error('[slack]', caught instanceof Error ? caught.message : caught);
    if (kept === null) {
      return { ok: false, status: 502, message: "Impossible d'envoyer le message Slack", askedInUi };
    }
    deps.execution.noteSlackFailure(kept.taskId, caught);
    return { ok: true, delivery: 'registered' };
  }
}
