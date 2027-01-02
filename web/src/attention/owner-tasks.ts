import type { PendingQuestion } from '../../../shared/analysis.ts';
import type { OwnerAnswers, PipelineCard } from '../../../shared/pipeline.ts';
import type { Session } from '../../../shared/types.ts';
import type { PendingIntegration } from '../../../shared/worktrees.ts';
import { taskTitle } from '../backlog/tasks.ts';
import { needsAttention } from '../format.ts';
import { askOrder } from '../pipeline/pipeline-model.ts';

// [SPEC-UI-3] [SPEC-PL-3] What the tasks ask of their owner, as « À traiter » lists it. No state, no network.

/** One task of the panel: why it stopped, and the questions it asks. */
export interface OwnerTask {
  key: string;
  /** Null for work that belongs to no task. */
  taskId: string | null;
  projectId: string;
  title: string;
  /** Sub-tasks its questions block together: one that waits for two answers counts once. */
  blocked: number;
  stopped: PipelineCard[];
  questions: PendingQuestion[];
}

/** What the owner can answer, or has answered, in the sessions of the sub-tasks ([SPEC-PL-9]). */
export interface SessionAnswers {
  /** The open question of a session, by session. */
  questions: ReadonlyMap<string, PendingQuestion>;
  /** Sessions whose answer is given and waits for a free place to be typed. */
  answered: ReadonlySet<string>;
}

export function sessionAnswers(now: readonly PendingQuestion[], queue: readonly PipelineCard[]): SessionAnswers {
  return {
    questions: new Map(
      now.flatMap((item) =>
        item.question.kind === 'session' && item.question.sessionId !== null ? [[item.question.sessionId, item]] : [],
      ),
    ),
    answered: new Set(
      queue.flatMap((card) =>
        card.sessionId !== null && card.key === `${card.taskId}:answer` ? [card.sessionId] : [],
      ),
    ),
  };
}

/** An older server gives counts without ids: the largest count is then what is known for sure. */
const blockedBy = (questions: readonly PendingQuestion[]): number =>
  Math.max(
    0,
    new Set(questions.flatMap((item) => item.blockedIds)).size,
    ...questions.map((item) => item.blockedSubtasks),
  );

/**
 * « Attend ta réponse » grouped by task, the tasks that block the most sub-tasks first. What a session of the panel
 * already tells (it asks, or its end is not read yet) and what the list of the integrations tells of the same run are left out: one
 * thing to do has one row, and that list, read from Git, knows first that nothing is asked any more.
 */
export function ownerTasks(
  answers: OwnerAnswers,
  sessions: readonly Pick<Session, 'id' | 'attention' | 'status' | 'pendingFindings'>[],
  pending: readonly PendingIntegration[],
): OwnerTask[] {
  const listed = new Set(sessions.filter(needsAttention).map((session) => session.id));
  // The Pipeline is read again a moment after its session went back to work: what it said before is over.
  const working = new Set(
    sessions.filter(({ status }) => status === 'starting' || status === 'running').map((session) => session.id),
  );
  const integrations = new Set(pending.map((entry) => entry.run.id));
  const told = (sessionId: string | null): boolean => sessionId !== null && listed.has(sessionId);
  const tasks = new Map<string, OwnerTask>();
  const at = (key: string, made: () => Omit<OwnerTask, 'key' | 'blocked' | 'stopped' | 'questions'>): OwnerTask => {
    const known = tasks.get(key);
    if (known !== undefined) return known;
    const task = { ...made(), key, blocked: 0, stopped: [], questions: [] };
    tasks.set(key, task);
    return task;
  };
  for (const card of answers.stopped) {
    if (told(card.sessionId) || (card.sessionId !== null && working.has(card.sessionId))) continue;
    if (card.runId !== null && integrations.has(card.runId)) continue;
    const { taskId, projectId, title } = card;
    at(taskId ?? card.key, () => ({ taskId, projectId, title })).stopped.push(card);
  }
  for (const item of askOrder(answers.now)) {
    const { kind, sessionId, taskId } = item.question;
    if (kind === 'session' && told(sessionId)) continue;
    at(taskId, () => ({ taskId, projectId: item.projectId, title: taskTitle(item.taskTitle) })).questions.push(item);
  }
  return [...tasks.values()]
    .map((task) => ({ ...task, blocked: blockedBy(task.questions) }))
    .sort((a, b) => b.blocked - a.blocked);
}

/** What the tasks ask in all: a task that asks two things counts twice, as in « Attend ta réponse » of the Pipeline. */
export function askedCount(tasks: readonly OwnerTask[]): number {
  return tasks.reduce((sum, task) => sum + task.stopped.length + task.questions.length, 0);
}

/** First words of the row: what is expected from the owner. */
export function ownerTaskState(task: OwnerTask): string {
  if (task.stopped.length > 0) return 'Tâche bloquée';
  const kinds = new Set(task.questions.map((item) => item.question.kind));
  if (kinds.size === 1 && kinds.has('confirm')) return 'Tâche : attend ta confirmation';
  if (kinds.size === 1 && kinds.has('action')) return 'Tâche : attend une action de ta part';
  return 'Tâche : attend ta réponse';
}
