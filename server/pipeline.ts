import {
  analysisWaitingShort,
  isLater,
  subtaskLabel,
  taskExcerpt,
  type AnalysisResult,
  type AnalysisWaiting,
  type TaskQuestion,
  type TaskSubtask,
} from '../shared/analysis.ts';
import {
  DONE_VISIBLE_HOURS,
  ownerAnswers,
  PIPELINE_COLUMNS,
  type PipelineCard,
  type PipelineColumn,
  type PipelineHistoryLine,
  type PipelineView,
  type PipelineWaits,
} from '../shared/pipeline.ts';
import { isActiveRun, type EpicRun } from '../shared/backlog.ts';
import { idleStepReason } from '../shared/sessions.ts';
import type { Session } from '../shared/types.ts';
import type { CopyUpdateState } from '../shared/worktrees.ts';
import { copyUpdateState } from './copy-update.ts';
import type { CerebroDatabase } from './db.ts';
import { taskOrder } from './epic-runner.ts';
import type { HoldKind, Scheduler } from './scheduler.ts';
import { pendingQuestions } from './task-questions.ts';
import { errorMessage } from './util.ts';

const HOLD_WAITS: Record<HoldKind, PipelineWaits> = {
  suspended: 'suspended',
  hour: 'window',
  window: 'window',
  project: 'place',
  machine: 'place',
  quota: 'quota',
};

/**
 * [SPEC-PL-7] Where the card of a task held by the update of its copy stands: at work while a session resolves the
 * conflicts, in the queue while the update goes on by itself, in « Attend ta réponse » when its owner has to act.
 */
function heldPlace(update: CopyUpdateState, suspended: boolean): Pick<PipelineCard, 'column' | 'waits' | 'detail'> {
  const detail = update.reason;
  if (update.state === 'resolving') return { column: 'running', waits: 'session', detail };
  if (update.state === 'owner' || update.state === 'blocked') return { column: 'answer', waits: 'you', detail };
  if (update.kind === 'busy') return { column: 'queue', waits: 'session', detail };
  // Conflicts without a session yet: a suspended scheduler launches it once it resumes.
  if (update.state === 'waiting' && suspended)
    return { column: 'queue', waits: 'suspended', detail: `Planificateur suspendu · ${detail}` };
  return { column: 'queue', waits: 'none', detail };
}

const remaining = (subtask: TaskSubtask): boolean => subtask.status !== 'done' && subtask.status !== 'cancelled';

/** « 18:30 » for an hour of today, « 23/12 à 18:30 » for another day, in the time zone of the machine. */
export function startLabel(at: number, now: number): string {
  const date = new Date(at);
  const two = (value: number): string => String(value).padStart(2, '0');
  const time = `${two(date.getHours())}:${two(date.getMinutes())}`;
  return date.toDateString() === new Date(now).toDateString()
    ? time
    : `${two(date.getDate())}/${two(date.getMonth() + 1)} à ${time}`;
}

/** Lines of « Dernières analyses » and « Répondues aujourd'hui »: the screen keeps the latest ones. */
const HISTORY_LINES = 12;

const percent = (value: number): string => value.toFixed(2).replace('.', ',');

/**
 * [SPEC-PL-10] What a finished analysis says in « Dernières analyses »: its prerequisites, the sub-tasks and questions it
 * found, its confidence; « échec » and the reason when it failed.
 */
export function analysisLine(row: {
  status: string;
  error: string | null;
  confidence: number | null;
  result: string | null;
}): string {
  if (row.status === 'failed') return `échec : ${taskExcerpt(row.error ?? 'raison inconnue')}`;
  const parse = (): Partial<AnalysisResult> | null => {
    try {
      return row.result === null ? null : (JSON.parse(row.result) as Partial<AnalysisResult>);
    } catch {
      return null;
    }
  };
  const result = parse();
  const parts: string[] = [];
  const after = (result?.dependsOn ?? []).map((id) => id.slice(0, 4));
  if (after.length > 0) parts.push(`attend ${after.join(', ')}`);
  const subtasks = result?.subtasks?.length ?? 0;
  if (subtasks > 1) parts.push(`${subtasks} sous-tâches`);
  const questions = result?.questions?.length ?? 0;
  if (questions > 0) parts.push(questions === 1 ? '1 question' : `${questions} questions`);
  if (parts.length === 0) parts.push('aucun prérequis');
  if (row.confidence !== null) parts.push(percent(row.confidence));
  return parts.join(' · ');
}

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
  // What the owner can settle now, by task: an action whose turn has not come holds no card in « Attend ta réponse ».
  const decisions = pendingQuestions(db, store).filter((entry) => inScope(entry.projectId));
  const openQuestions = new Map<string, TaskQuestion[]>();
  for (const { question } of decisions.filter((entry) => !isLater(entry)))
    openQuestions.set(question.taskId, [...(openQuestions.get(question.taskId) ?? []), question]);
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

  // [SPEC-PL-10] The epics given to a session at an hour and the command tasks the agenda is about to start: they are
  // not in the queue of the scheduler, so their cards are built from the agenda below, without a rank. The tasks of
  // such an epic show their sub-tasks there instead of a card of the queue.
  const starts = scheduler.agenda.plannedStarts().filter((start) => {
    const owner = start.epicId === null ? null : db.getEpic(start.epicId);
    const task = start.taskId === null ? null : db.getTask(start.taskId);
    const projectOfStart = owner?.projectId ?? task?.projectId;
    return projectOfStart !== undefined && inScope(projectOfStart) && task?.status !== 'done';
  });
  const inPlannedEpic = new Set<string>();
  for (const start of starts)
    if (start.epicId !== null)
      for (const task of db.listTasks()) if (task.epicId === start.epicId) inPlannedEpic.add(task.id);

  // One place in the queue per task: the sub-task of smallest rank, in the order of the plan.
  const queued = new Map<string, number>();
  for (const item of plan.items)
    if (!queued.has(item.taskId) && !inPlannedEpic.has(item.taskId)) queued.set(item.taskId, queued.size + 1);
  const itemOf = new Map(plan.items.map((item) => [item.taskId, item]));

  // The reason the queue of the analyses waits, when it does: the same for every queued analysis of the machine.
  let analysisWaiting: AnalysisWaiting | null = null;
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

  /** The sessions that resolve the conflicts of a held task: its card stands for them. */
  const resolvers = new Set<string>();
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
    // Whatever else the task is doing, the questions the owner can settle have one card, so that the column shows every
    // task its number counts.
    const blocking = questions.find((question) => question.kind !== 'session');
    const askOwner = (): void => {
      if (blocking === undefined || columns.answer.some((card) => card.questionId === blocking.id)) return;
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
    };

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
      askOwner();
      continue;
    }
    if (task.automation !== 'auto') continue;

    if (run !== null) {
      const at = run.updatedAt;
      const where = { ...base, subtask: subtaskOf(current), at };
      const worker = current?.sessionId == null ? undefined : sessions.get(current.sessionId);
      if (run.status === 'failed' && (worker?.status === 'starting' || worker?.status === 'running')) {
        // The owner answered the session after the failure, or it is ending the turn that reported it: it asks nothing yet.
        add({
          ...where,
          key: `${task.id}:run`,
          column: 'running',
          label: label(current?.id),
          waits: 'session',
          detail: 'Session au travail',
          sessionId: worker.id,
        });
      } else if (run.status === 'failed') {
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
        else if (session?.status === 'idle') stalled('answer', 'you', idleStepReason(session), null);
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
        const update = copyUpdateState(run.copyUpdate, run.reason, (id) => sessions.get(id) ?? null);
        if (left === 0)
          add({
            ...where,
            key: `${task.id}:run`,
            column: 'running',
            label: label(),
            waits: 'session',
            detail: 'Réintégration en cours',
          });
        else if (update !== null) {
          const next = subtasks.find((subtask) => subtask.status === 'todo') ?? null;
          if (update.sessionId !== undefined) resolvers.add(update.sessionId);
          add({
            ...where,
            ...heldPlace(update, plan.settings.suspended),
            key: `${task.id}:run`,
            label: label(next?.id),
            subtask: subtaskOf(next),
            sessionId: update.sessionId ?? null,
            copyUpdate: update,
          });
        } else {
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
      askOwner();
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
    else if (analysis.status === 'queued' || analysis.status === 'running') {
      // [SPEC-PL-2] [SPEC-PL-10] A queued analysis that cannot start says why, short on its card (the line of a card is
      // one row), in full over the column.
      const held = analysis.waiting ?? null;
      if (held !== null) analysisWaiting ??= held;
      add({
        ...base,
        key: `${task.id}:analysis`,
        column: 'analysis',
        label: label(),
        waits: 'analysis',
        detail:
          analysis.status === 'running'
            ? 'Analyse en cours'
            : held === null
              ? 'Analyse en file'
              : `En attente : ${analysisWaitingShort(held)}`,
        at: task.updatedAt,
      });
    } else if (analysis.status === 'failed')
      add({
        ...base,
        key: `${task.id}:analysis`,
        column: 'analysis',
        label: label(),
        waits: 'you',
        detail: `Analyse en échec : ${analysis.error ?? 'raison inconnue'}`,
        at: task.updatedAt,
      });
    askOwner();
    if (
      blocking === undefined &&
      analysis !== null &&
      (analysis.status === 'done' || analysis.status === 'obsolete' || analysis.status === 'interrupted')
    ) {
      if (task.triage?.verdict === 'prerequisite')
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
      else if (itemOf.has(task.id) && !inPlannedEpic.has(task.id)) {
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

  for (const start of starts) {
    const waits = start.waiting === null ? 'window' : start.waiting.status === 'waiting-place' ? 'place' : 'session';
    const when = startLabel(start.at, now);
    const why = start.waiting?.reason == null ? '' : ` · ${start.waiting.reason}`;
    if (start.kind === 'task') {
      // A command task: its own card, the command starts at the hour with no session and no place.
      const task = db.getTask(start.taskId!)!;
      add({
        key: `${task.id}:planned`,
        column: 'queue',
        taskId: task.id,
        projectId: task.projectId,
        title: taskExcerpt(task.text),
        label: subtaskLabel(task.id, [], ''),
        waits: 'window',
        detail: `${when} · commande`,
        at: start.at,
      });
      continue;
    }
    // An epic given to a session: one card per sub-task that remains, in the order the run will take them, the first
    // one with the hour and the others after the one before.
    const all = db.listTasks();
    const open = all.filter((task) => task.epicId === start.epicId && task.status !== 'done');
    let ordered = open;
    let problem = '';
    try {
      ordered = taskOrder(open, all);
    } catch (cause) {
      // The epic cannot start as it is: the first card says why, the tasks keep the order of the backlog.
      problem = ` · ${errorMessage(cause)}`;
    }
    let previous: string | null = null;
    for (const task of ordered) {
      if (
        task.execution.type !== 'llm' ||
        task.automation !== 'auto' ||
        openRuns.has(task.id) ||
        task.sessionId !== null
      )
        continue;
      const subtasks = store.subtasks(task.id);
      const ids = subtasks.map((subtask) => subtask.id);
      const left = subtasks.filter(remaining);
      for (const step of left.length === 0 ? [null] : left) {
        const label = subtaskLabel(task.id, ids, step?.id ?? '');
        add({
          key: `${step?.id ?? task.id}:planned`,
          column: 'queue',
          taskId: task.id,
          projectId: task.projectId,
          title: taskExcerpt(task.text),
          label,
          subtask:
            step === null ? null : { id: step.id, position: step.position, total: subtasks.length, title: step.title },
          waits: previous === null ? (problem === '' ? waits : 'you') : 'task',
          detail: previous === null ? `${when} · 1re de la session de l’epic${problem || why}` : `après ${previous}`,
          at: start.at,
        });
        previous = label;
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
    !resolvers.has(session.id) &&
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

  // The sessions at work say who works, with which model, since when and how far the task is.
  for (const card of columns.running) {
    const session = card.sessionId === null ? null : (sessions.get(card.sessionId) ?? null);
    if (session !== null) {
      card.agent = session.agent;
      card.model = session.model;
      card.at = session.createdAt;
    }
    if (card.taskId !== null) {
      const counted = store.subtasks(card.taskId).filter((subtask) => subtask.status !== 'cancelled');
      if (counted.length > 1)
        card.progress = { done: counted.filter((subtask) => subtask.status === 'done').length, total: counted.length };
    }
  }

  const dayStart = new Date(now).setHours(0, 0, 0, 0);
  const history = (rows: { task_id: string; at: number; text: string }[]): PipelineHistoryLine[] =>
    rows
      .filter((row) => {
        const owner = db.getTask(row.task_id)?.projectId;
        return owner !== undefined && inScope(owner);
      })
      .slice(0, HISTORY_LINES)
      .map((row) => ({ at: row.at, label: row.task_id.slice(0, 4), text: row.text }));
  const recentAnalyses = history(
    (
      db.connection
        .prepare(
          `SELECT task_id, status, error, confidence, result, COALESCE(finished_at, created_at) AS at
             FROM task_analyses WHERE status IN ('done', 'failed') ORDER BY at DESC LIMIT 80`,
        )
        .all() as unknown as {
        task_id: string;
        status: string;
        error: string | null;
        confidence: number | null;
        result: string | null;
        at: number;
      }[]
    ).map((row) => ({ task_id: row.task_id, at: row.at, text: analysisLine(row) })),
  );
  const answeredToday = history(
    (
      db.connection
        .prepare(
          `SELECT task_id, text, answer, answered_at FROM task_questions
             WHERE status = 'answered' AND answered_at >= ? ORDER BY answered_at DESC LIMIT 80`,
        )
        .all(dayStart) as unknown as { task_id: string; text: string; answer: string | null; answered_at: number }[]
    ).map((row) => ({
      task_id: row.task_id,
      at: row.answered_at,
      text: `${taskExcerpt(row.answer ?? 'répondue')} · ${taskExcerpt(row.text)}`,
    })),
  );

  const runningLabels = columns.running.filter((card) => card.taskId !== null).map((card) => card.label);
  const used = new Map<string, number>();
  for (const run of openRuns.values()) {
    if (run.status !== 'launching' && run.status !== 'active') continue;
    const owner = db.getTask(run.taskId)?.projectId;
    if (owner !== undefined) used.set(owner, (used.get(owner) ?? 0) + 1);
  }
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
      quotaPercent: plan.settings.quotaPercent,
    },
    waitingForYou: ownerAnswers(columns.answer, decisions).count,
    blockedSubtasks: tasks.reduce(
      (sum, task) => sum + (task.status === 'done' ? 0 : (task.triage?.blockedSubtasks ?? 0)),
      0,
    ),
    nextPlace: runningLabels.length === 0 ? null : `fin de ${runningLabels.slice(0, 3).join(' ou de ')}`,
    columns,
    decisions,
    recentAnalyses,
    answeredToday,
    analysisWaiting,
  };
}
