import { subtaskLabel, taskExcerpt, type TaskSubtask } from '../shared/analysis.ts';
import {
  DONE_VISIBLE_HOURS,
  PIPELINE_COLUMNS,
  type PipelineCard,
  type PipelineColumn,
  type PipelineView,
  type PipelineWaits,
} from '../shared/pipeline.ts';
import { isActiveRun, type EpicRun } from '../shared/backlog.ts';
import type { Session } from '../shared/types.ts';
import type { CerebroDatabase } from './db.ts';
import type { HoldKind, Scheduler } from './scheduler.ts';
import { pendingQuestions } from './task-questions.ts';

const HOLD_WAITS: Record<HoldKind, PipelineWaits> = {
  suspended: 'suspended',
  hour: 'window',
  window: 'window',
  project: 'place',
  machine: 'place',
  quota: 'quota',
};

const remaining = (subtask: TaskSubtask): boolean => subtask.status !== 'done' && subtask.status !== 'cancelled';

/**
 * [SPEC-PL-10] The columns of the Pipeline screen, each card with what it waits for and who it waits for. `projectId`
 * narrows it to one project. Computed from the rows at each read: nothing is stored.
 */
export async function buildPipeline(
  db: CerebroDatabase,
  scheduler: Scheduler,
  projectId: string | null,
): Promise<PipelineView> {
  const now = Date.now();
  const plan = await scheduler.plan();
  const store = scheduler.analyses;
  const inScope = (id: string): boolean => projectId === null || id === projectId;
  const tasks = db.withTriage(
    db.listTasks().filter((task) => inScope(task.projectId) && task.execution.type === 'llm'),
  );
  const runs = scheduler.runs;
  const openRuns = new Map(runs.listOpen().map((run) => [run.taskId, run]));
  const sessions = new Map(db.listSessions().map((session) => [session.id, session]));
  const projects = new Map(db.listProjects().map((project) => [project.id, project]));
  const openQuestions = new Map<string, { id: string; kind: string; text: string; sessionId: string | null }[]>();
  for (const row of db.connection
    .prepare(
      `SELECT id, task_id, kind, text, session_id FROM task_questions WHERE status = 'open' ORDER BY created_at, rowid`,
    )
    .all() as unknown as { id: string; task_id: string; kind: string; text: string; session_id: string | null }[])
    openQuestions.set(row.task_id, [
      ...(openQuestions.get(row.task_id) ?? []),
      { id: row.id, kind: row.kind, text: row.text, sessionId: row.session_id },
    ]);
  const undelivered = new Set(store.answersToType().map((question) => question.taskId));
  // [SPEC-PL-8] The epics entrusted to a session: their tasks are the run's, the session is its owner's.
  const entrusted = new Map<string, EpicRun>();
  const imposedSessions = new Set<string>();
  for (const row of db.connection.prepare('SELECT data FROM epic_runs').all() as { data: string }[]) {
    const epicRun = JSON.parse(row.data) as EpicRun;
    if (!epicRun.bySubtask || !isActiveRun(epicRun)) continue;
    if (epicRun.epicSessionId) imposedSessions.add(epicRun.epicSessionId);
    for (const id of epicRun.order) entrusted.set(id, epicRun);
  }

  // One place in the queue per task: the sub-task of smallest rank, in the order of the plan.
  const queued = new Map<string, number>();
  for (const item of plan.items) if (!queued.has(item.taskId)) queued.set(item.taskId, queued.size + 1);
  const itemOf = new Map(plan.items.map((item) => [item.taskId, item]));

  const columns = Object.fromEntries(PIPELINE_COLUMNS.map((column) => [column, [] as PipelineCard[]])) as Record<
    PipelineColumn,
    PipelineCard[]
  >;
  const add = (card: Partial<PipelineCard> & Pick<PipelineCard, 'key' | 'column' | 'projectId' | 'title'>): void => {
    columns[card.column].push({
      taskId: null,
      label: '',
      subtask: null,
      waits: 'none',
      detail: '',
      rank: null,
      sessionId: null,
      runId: null,
      questionId: null,
      optional: false,
      byHand: false,
      at: now,
      ...card,
    });
  };

  for (const task of tasks) {
    const run = openRuns.get(task.id) ?? null;
    const subtasks = store.subtasks(task.id);
    const ordered = subtasks.map((subtask) => subtask.id);
    const current = subtasks.find((subtask) => subtask.status === 'in_progress') ?? null;
    const label = (subtaskId?: string): string => subtaskLabel(task.id, ordered, subtaskId ?? '');
    const base = {
      taskId: task.id,
      projectId: task.projectId,
      title: taskExcerpt(task.text),
      runId: run?.id ?? null,
    };
    const subtaskOf = (subtask: TaskSubtask | null): PipelineCard['subtask'] =>
      subtask === null
        ? null
        : { id: subtask.id, position: subtask.position, total: subtasks.length, title: subtask.title };
    const questions = openQuestions.get(task.id) ?? [];

    if (task.status === 'done') {
      const ended =
        [...runs.list(task.id)].reverse().find((candidate) => candidate.status === 'done')?.finishedAt ?? null;
      const at = ended ?? task.updatedAt;
      if ((ended !== null || task.triage !== null) && now - at <= DONE_VISIBLE_HOURS * 3_600_000)
        add({ ...base, key: `${task.id}:done`, column: 'done', label: label(), detail: 'Terminée', at });
      continue;
    }
    const epicRun = entrusted.get(task.id);
    if (epicRun !== undefined && run === null) {
      const where = { ...base, label: label(epicRun.currentSubtaskId ?? undefined), at: epicRun.updatedAt };
      const subtask = subtasks.find((entry) => entry.id === epicRun.currentSubtaskId) ?? null;
      const shared = epicRun.epicSessionId;
      if (epicRun.currentTaskId === task.id) {
        const stalled = epicRun.status !== 'running';
        add({
          ...where,
          key: `${task.id}:epic`,
          column: stalled ? 'answer' : 'running',
          subtask: subtaskOf(subtask),
          waits: stalled ? 'you' : 'session',
          detail: stalled ? (epicRun.error ?? 'Exécution de l’epic arrêtée') : 'Session confiée au travail',
          sessionId: shared ?? null,
        });
      } else {
        const next = epicRun.order.find(
          (id) =>
            db.getTask(id)?.status !== 'done' &&
            db.getTask(id)?.dependsOn.every((d) => db.getTask(d)?.status === 'done'),
        );
        const held = epicRun.blockReason === 'question' && next === task.id;
        const asked = questions.find((question) => question.kind !== 'session');
        add({
          ...where,
          key: `${task.id}:epic`,
          column: held ? 'answer' : 'task',
          waits: held ? 'you' : 'task',
          detail: held ? (epicRun.error ?? 'Attend ta réponse') : 'Attend son tour dans la session confiée',
          questionId: held ? (asked?.id ?? null) : null,
          sessionId: held ? (shared ?? null) : null,
        });
      }
      continue;
    }
    if (task.automation !== 'auto') continue;

    if (run !== null) {
      const at = run.updatedAt;
      const where = { ...base, subtask: subtaskOf(current), at };
      if (run.status === 'failed') {
        add({
          ...where,
          key: `${task.id}:run`,
          column: 'answer',
          label: label(current?.id),
          waits: 'you',
          detail: run.reason ?? 'Exécution en échec',
          sessionId: current?.sessionId ?? null,
        });
      } else if (run.status === 'to-validate') {
        add({
          ...where,
          key: `${task.id}:run`,
          column: 'validate',
          label: label(),
          waits: 'you',
          detail: run.reason ?? (run.review ? 'Relecture demandée' : 'Prête à relire'),
          sessionId: run.keptSessionId,
        });
      } else if (run.status === 'launching') {
        add({
          ...where,
          key: `${task.id}:run`,
          column: 'running',
          label: label(),
          waits: 'session',
          detail: 'Lancement en cours',
        });
      } else if (current !== null && undelivered.has(task.id)) {
        // Its answer waits to be typed: the card below stands for it.
      } else if (current !== null) {
        const session = current.sessionId === null ? null : (sessions.get(current.sessionId) ?? null);
        const asked = questions.find((question) => question.kind === 'session');
        const stalled = (column: 'answer', waits: PipelineWaits, detail: string, questionId: string | null): void =>
          add({
            ...where,
            key: `${task.id}:run`,
            column,
            label: label(current.id),
            waits,
            detail,
            questionId,
            sessionId: current.sessionId,
          });
        if (asked !== undefined) stalled('answer', 'you', `Question : ${taskExcerpt(asked.text)}`, asked.id);
        else if (session?.status === 'waiting')
          stalled('answer', 'you', session.attentionReason ?? 'La session attend une réponse', null);
        else if (session?.status === 'idle')
          stalled('answer', 'you', 'Tour terminé sans clôture de la sous-tâche', null);
        else
          add({
            ...where,
            key: `${task.id}:run`,
            column: 'running',
            label: label(current.id),
            waits: 'session',
            detail: 'Session au travail',
            sessionId: current.sessionId,
          });
      } else {
        const left = subtasks.filter(remaining).length;
        if (left === 0)
          add({
            ...where,
            key: `${task.id}:run`,
            column: 'running',
            label: label(),
            waits: 'session',
            detail: 'Réintégration en cours',
          });
        else {
          const item = itemOf.get(task.id);
          add({
            ...where,
            key: `${task.id}:run`,
            column: 'queue',
            label: label(item?.subtaskId),
            subtask: subtaskOf(subtasks.find((subtask) => subtask.id === item?.subtaskId) ?? null),
            rank: queued.get(task.id) ?? null,
            waits: item?.holdKind === undefined || item.holdKind === null ? 'none' : HOLD_WAITS[item.holdKind],
            detail: item?.hold ?? 'Sous-tâche suivante',
          });
        }
      }
      // The answer of the owner waits for its place to be typed into the session: it comes first in the queue.
      if (undelivered.has(task.id))
        add({
          ...base,
          key: `${task.id}:answer`,
          column: 'queue',
          label: label(current?.id),
          waits: plan.sessionsAtWork >= plan.settings.maxSessions ? 'place' : 'none',
          detail: 'Réponse à taper dans la session',
          rank: 0,
          sessionId: current?.sessionId ?? null,
          at: run.updatedAt,
        });
      continue;
    }

    const analysis = task.triage?.analysis ?? null;
    if (task.triage === null || analysis === null)
      add({
        ...base,
        key: `${task.id}:analysis`,
        column: 'analysis',
        label: label(),
        waits: 'analysis',
        detail: 'Jamais analysée',
        at: task.createdAt,
      });
    else if (analysis.status === 'queued' || analysis.status === 'running')
      add({
        ...base,
        key: `${task.id}:analysis`,
        column: 'analysis',
        label: label(),
        waits: 'analysis',
        detail: analysis.status === 'running' ? 'Analyse en cours' : 'Analyse en file',
        at: task.updatedAt,
      });
    else if (analysis.status === 'failed')
      add({
        ...base,
        key: `${task.id}:analysis`,
        column: 'analysis',
        label: label(),
        waits: 'you',
        detail: `Analyse en échec : ${analysis.error ?? 'raison inconnue'}`,
        at: task.updatedAt,
      });
    const blocking = questions.find((question) => question.kind !== 'session');
    if (
      analysis !== null &&
      (analysis.status === 'done' || analysis.status === 'obsolete' || analysis.status === 'interrupted')
    ) {
      if (blocking !== undefined)
        add({
          ...base,
          key: `${task.id}:question`,
          column: 'answer',
          label: label(),
          waits: 'you',
          detail: taskExcerpt(blocking.text),
          questionId: blocking.id,
          at: task.updatedAt,
        });
      else if (task.triage?.verdict === 'prerequisite')
        add({
          ...base,
          key: `${task.id}:after`,
          column: 'task',
          label: label(),
          waits: 'task',
          detail: `Attend ${
            task.dependsOn
              .filter((id) => db.getTask(id)?.status !== 'done')
              .map((id) => id.slice(0, 4))
              .join(', ') || 'une autre tâche'
          }`,
          at: task.updatedAt,
        });
      else if (itemOf.has(task.id)) {
        const item = itemOf.get(task.id)!;
        add({
          ...base,
          key: `${task.id}:queue`,
          column: 'queue',
          label: label(item.subtaskId),
          subtask: subtaskOf(subtasks.find((subtask) => subtask.id === item.subtaskId) ?? null),
          rank: queued.get(task.id) ?? null,
          waits: item.holdKind === null ? 'none' : HOLD_WAITS[item.holdKind],
          detail: item.hold ?? 'Part au prochain passage',
          at: task.updatedAt,
        });
      }
    }
  }

  // Optional review of the sub-tasks that ended within 48 h and whose task is not waiting for its own validation.
  const limit = now - DONE_VISIBLE_HOURS * 3_600_000;
  for (const task of tasks) {
    const run = openRuns.get(task.id);
    if (run?.status === 'to-validate') continue;
    const subtasks = store.subtasks(task.id);
    for (const subtask of subtasks) {
      if (subtask.status !== 'done' || subtask.reviewDismissedAt !== null || subtask.sessionId === null) continue;
      if (subtask.updatedAt < limit) continue;
      add({
        key: `${subtask.id}:review`,
        column: 'validate',
        taskId: task.id,
        projectId: task.projectId,
        title: taskExcerpt(task.text),
        label: subtaskLabel(
          task.id,
          subtasks.map((s) => s.id),
          subtask.id,
        ),
        subtask: { id: subtask.id, position: subtask.position, total: subtasks.length, title: subtask.title },
        waits: 'you',
        detail: 'Relecture facultative',
        optional: true,
        sessionId: subtask.sessionId,
        at: subtask.updatedAt,
      });
    }
  }

  // Sessions at work that no task started: « à la main ».
  const byHand = (session: Session): boolean =>
    session.subtaskId === null &&
    !imposedSessions.has(session.id) &&
    inScope(session.projectId) &&
    (session.status === 'starting' || session.status === 'running');
  for (const session of sessions.values())
    if (byHand(session))
      add({
        key: `${session.id}:hand`,
        column: 'running',
        projectId: session.projectId,
        title: session.title,
        waits: 'session',
        detail: 'à la main',
        sessionId: session.id,
        byHand: true,
        at: session.updatedAt,
      });

  columns.queue.sort(
    (a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) || a.at - b.at,
  );
  for (const column of ['analysis', 'answer', 'task', 'running', 'validate', 'done'] as const)
    columns[column].sort((a, b) => b.at - a.at);

  const runningLabels = columns.running.filter((card) => card.taskId !== null).map((card) => card.label);
  const used = new Map<string, number>();
  for (const run of openRuns.values()) {
    if (run.status !== 'launching' && run.status !== 'active') continue;
    const owner = db.getTask(run.taskId)?.projectId;
    if (owner !== undefined) used.set(owner, (used.get(owner) ?? 0) + 1);
  }
  const waiting = new Set(
    [...columns.answer, ...columns.validate]
      .filter((card) => !card.optional && card.taskId !== null)
      .map((card) => card.taskId),
  );
  return {
    generatedAt: now,
    launch: {
      state: plan.settingsError !== null ? 'error' : plan.settings.suspended ? 'suspended' : 'on',
      error: plan.settingsError,
    },
    places: {
      machine: { used: plan.sessionsAtWork, max: plan.settings.maxSessions },
      projects: [...projects.values()]
        .filter((project) => inScope(project.id))
        .map((project) => ({
          projectId: project.id,
          name: project.name,
          used: used.get(project.id) ?? 0,
          max: project.planningSettings.parallel,
        })),
    },
    waitingForYou: waiting.size,
    blockedSubtasks: tasks.reduce(
      (sum, task) => sum + (task.status === 'done' ? 0 : (task.triage?.blockedSubtasks ?? 0)),
      0,
    ),
    nextPlace: runningLabels.length === 0 ? null : `fin de ${runningLabels.slice(0, 3).join(' ou de ')}`,
    columns,
    decisions: pendingQuestions(db, store).filter((entry) => inScope(entry.projectId)),
  };
}
