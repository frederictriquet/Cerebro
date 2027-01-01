import { isActiveRun } from '../shared/backlog.ts';
import type { Epic, Session, Task } from '../shared/types.ts';
import {
  createEpic,
  deleteEpic,
  EPIC_DESCRIPTION_ERROR,
  EPIC_TITLE_ERROR,
  epicDescription,
  epicTitle,
  updateEpic,
} from './epic-routes.ts';
import type { EpicRunView } from './epic-runner.ts';
import type { RouteContext } from './route-context.ts';
import { SessionProtectionError } from './db.ts';
import { refused, type OpResult } from './routes-util.ts';
import { ExecutionError, NoSubtaskError, noSubtaskMessage } from './task-execution.ts';
import {
  checkDependencies,
  checkEpic,
  COMMAND_RUNNING,
  deleteTaskAndSessions,
  MAX_TASK_LENGTH,
  taskText,
} from './task-routes.ts';
import { asRecord, errorMessage } from './util.ts';

// What an agent does to the backlog, whatever carries the call: the routes of bin/cerebro-backlog and the MCP server of
// the session. Every operation takes the session that acts, already authenticated, and returns its value or a refusal
// (HTTP status and message). `project` (name or identifier) targets the backlog of another project, to read and to add only;
// elsewhere a session deletes nothing but the tasks it created there and the epics it created.

export const MAX_BACKLOG_TASKS = 100;
const MAX_CLAIMED = 100;

/** How a refusal names the commands to use instead: those of the CLI, or the actions of an MCP tool. */
export interface BacklogWording {
  /** Closes the sub-task of the session, with its argument. */
  stepDone: string;
  /** The two commands that end a sub-task. */
  steps: string;
  /** Creates an epic together with its new tasks. */
  newEpic: string;
}

export const CLI_WORDING: BacklogWording = {
  stepDone: 'cerebro-backlog --step-done "résumé"',
  steps: '--step-done et --step-fail',
  newEpic: '--new-epic',
};

const done = <T>(value: T): OpResult<T> => ({ ok: true, value });

// Target project: the one of the session unless `wanted` is given (identifier, or name in any case).
function targetProject(ctx: RouteContext, session: Session, wanted: unknown): OpResult<string> {
  if (wanted === undefined || wanted === '') return done(session.projectId);
  if (typeof wanted !== 'string') return refused(400, 'project doit être un texte');
  const projects = ctx.db.listProjects();
  const byId = projects.find((p) => p.id === wanted);
  if (byId !== undefined) return done(byId.id);
  const named = projects.filter((p) => p.name.toLowerCase() === wanted.trim().toLowerCase());
  const [only] = named;
  if (only !== undefined && named.length === 1) return done(only.id);
  const names = (named.length > 1 ? named : projects).map((p) => `${p.name} (${p.id})`).join(', ');
  return named.length > 1
    ? refused(400, `Plusieurs projets s'appellent ainsi, précisez l'identifiant : ${names}`)
    : refused(404, `Projet introuvable : ${wanted}. Projets : ${names}`);
}

function projectEpic(ctx: RouteContext, session: Session, epicId: string): OpResult<Epic> {
  const epic = ctx.db.getEpic(epicId);
  if (epic === null || epic.projectId !== session.projectId) return refused(404, 'Epic introuvable dans ce projet');
  return done(epic);
}

function projectTask(ctx: RouteContext, session: Session, taskId: string): OpResult<Task> {
  const task = ctx.db.getTask(taskId);
  if (task === null || task.projectId !== session.projectId) return refused(404, 'Tâche introuvable dans ce projet');
  return done(task);
}

export function listProjects(ctx: RouteContext, session: Session): { id: string; name: string; current: boolean }[] {
  return ctx.db.listProjects().map(({ id, name }) => ({ id, name, current: id === session.projectId }));
}

export type BacklogEntry = Pick<Task, 'id' | 'status' | 'text' | 'dependsOn' | 'epicId'> & {
  /** Created by the session. */
  mine: boolean;
  /** Entrusted to the session. */
  assigned: boolean;
};

export function listTasks(ctx: RouteContext, session: Session, project?: unknown): OpResult<BacklogEntry[]> {
  const target = targetProject(ctx, session, project);
  if (!target.ok) return target;
  return done(
    ctx.projectTasks(target.value).map(({ id, status, text, dependsOn, epicId, sourceSessionId, sessionId }) => ({
      id,
      status,
      text,
      dependsOn,
      epicId,
      mine: sourceSessionId === session.id,
      assigned: sessionId === session.id,
    })),
  );
}

export type EpicEntry = Pick<Epic, 'id' | 'title' | 'description'> & { mine: boolean; tasks: string[] };

export function listEpics(ctx: RouteContext, session: Session, project?: unknown): OpResult<EpicEntry[]> {
  const target = targetProject(ctx, session, project);
  if (!target.ok) return target;
  const tasks = ctx.projectTasks(target.value);
  return done(
    ctx.db
      .listEpics()
      .filter((e) => e.projectId === target.value)
      .map(({ id, title, description, sourceSessionId }) => ({
        id,
        title,
        description,
        mine: sourceSessionId === session.id,
        tasks: tasks.filter((t) => t.epicId === id).map((t) => t.id),
      })),
  );
}

export interface AddedTasks {
  count: number;
  epic: Pick<Epic, 'id' | 'title'> | null;
  tasks: Pick<Task, 'id' | 'text' | 'dependsOn' | 'epicId'>[];
}

/**
 * Adds `{ tasks, epic? }`. A task is a text or `{ text, dependsOn?, epicId? }`; a dependency is the identifier of a task of
 * the machine, from any project ([SPEC-DP-2]), or the number (from 1) of an earlier task of the same call. `epic` is the
 * epic of every task of the call: an existing one (identifier) or one to create (`{ title, description? }`).
 */
export function addTasks(ctx: RouteContext, session: Session, project: unknown, input: unknown): OpResult<AddedTasks> {
  const { db, broadcast } = ctx;
  const target = targetProject(ctx, session, project);
  if (!target.ok) return target;
  const projectId = target.value;
  const body = asRecord(input);
  if (body === null || !Array.isArray(body.tasks) || body.tasks.length === 0 || body.tasks.length > MAX_BACKLOG_TASKS) {
    return refused(400, `tasks doit contenir entre 1 et ${MAX_BACKLOG_TASKS} tâches`);
  }
  const existing = new Set(db.listTasks().map((t) => t.id));
  const epics = db.listEpics();
  let defaultEpic: string | null = null;
  let newEpic: { title: string; description: string } | null = null;
  if (typeof body.epic === 'string') {
    const checked = checkEpic(body.epic, projectId, epics);
    if (!checked.ok) return refused(400, checked.message);
    defaultEpic = checked.id;
  } else if (body.epic !== undefined && body.epic !== null) {
    const raw = asRecord(body.epic);
    const title = epicTitle(raw?.title);
    if (title === null) return refused(400, EPIC_TITLE_ERROR);
    const description = epicDescription(raw?.description);
    if (description === null) return refused(400, EPIC_DESCRIPTION_ERROR);
    newEpic = { title, description };
  }
  const items: { text: string; deps: (string | number)[]; epicId: string | null | undefined }[] = [];
  for (const [index, raw] of (body.tasks as unknown[]).entries()) {
    const item = typeof raw === 'string' ? { text: raw } : asRecord(raw);
    const text = taskText(item?.text);
    if (text === null)
      return refused(400, `Tâche ${index + 1} : le texte doit contenir entre 1 et ${MAX_TASK_LENGTH} caractères`);
    const deps = item?.dependsOn ?? [];
    if (!Array.isArray(deps)) return refused(400, `Tâche ${index + 1} : dependsOn doit être une liste`);
    for (const dep of deps) {
      const valid =
        typeof dep === 'number'
          ? Number.isInteger(dep) && dep >= 1 && dep <= index
          : typeof dep === 'string' && existing.has(dep);
      if (!valid) {
        return refused(
          400,
          `Tâche ${index + 1} : dépendance invalide ${JSON.stringify(dep)} (identifiant d'une tâche de cette machine ou numéro d'une tâche précédente de l'envoi)`,
        );
      }
    }
    let epicId: string | null | undefined;
    if (item?.epicId !== undefined) {
      const checked = checkEpic(item.epicId, projectId, epics);
      if (!checked.ok) return refused(400, `Tâche ${index + 1} : ${checked.message}`);
      epicId = checked.id;
    }
    items.push({ text, deps: deps as (string | number)[], epicId });
  }
  // Written as one block and broadcast once validated: a failure on the way leaves nothing.
  let createdEpic: Epic | null;
  let created: Task[];
  try {
    ({ createdEpic, created } = db.transaction(() => {
      const createdEpic =
        newEpic === null ? null : db.createEpic(projectId, newEpic.title, newEpic.description, session.id);
      const fallbackEpic = createdEpic?.id ?? defaultEpic;
      // The new tasks only depend on existing or earlier ones: no cycle is possible.
      const tasks: Task[] = [];
      for (const { text, deps, epicId } of items) {
        const task = db.createTask(projectId, text, session.id, epicId === undefined ? fallbackEpic : epicId);
        const dependsOn = deps.map((dep) => (typeof dep === 'number' ? (tasks[dep - 1] as Task).id : dep));
        tasks.push(dependsOn.length === 0 ? task : (db.updateTask(task.id, { dependsOn }) ?? task));
      }
      return { createdEpic, created: tasks };
    }));
  } catch (caught) {
    return refused(500, caught instanceof Error ? caught.message : 'Impossible d’enregistrer les tâches');
  }
  if (createdEpic !== null) broadcast({ type: 'epic', epic: createdEpic });
  for (const task of created) broadcast({ type: 'task', task });
  return done({
    count: created.length,
    epic: createdEpic === null ? null : { id: createdEpic.id, title: createdEpic.title },
    tasks: created.map(({ id, text, dependsOn, epicId }) => ({ id, text, dependsOn, epicId })),
  });
}

/** Creates an epic, empty or with existing tasks (`{ title, description?, taskIds? }`). */
export function addEpic(
  ctx: RouteContext,
  session: Session,
  project: unknown,
  input: unknown,
  wording: BacklogWording = CLI_WORDING,
): OpResult<Pick<Epic, 'id' | 'title' | 'description'> & { tasks: string[] }> {
  const target = targetProject(ctx, session, project);
  if (!target.ok) return target;
  const body = asRecord(input);
  // In another project the session adds without reorganizing: no existing task is moved into the epic.
  if (target.value !== session.projectId && Array.isArray(body?.taskIds) && body.taskIds.length > 0)
    return refused(400, `Dans un autre projet, un epic se crée vide ou avec ses nouvelles tâches (${wording.newEpic})`);
  const result = createEpic(ctx, target.value, body, session.id);
  if (!result.ok) return refused(400, result.message);
  const { id, title, description } = result.epic;
  return done({ id, title, description, tasks: result.taskIds });
}

export function editEpic(
  ctx: RouteContext,
  session: Session,
  epicId: string,
  input: unknown,
): OpResult<Pick<Epic, 'id' | 'title' | 'description'>> {
  const found = projectEpic(ctx, session, epicId);
  if (!found.ok) return found;
  const body = asRecord(input);
  if (body === null) return refused(400, 'Corps invalide');
  const result = updateEpic(ctx, epicId, body);
  if (!result.ok) return result;
  const { id, title, description } = result.epic;
  return done({ id, title, description });
}

/** Deletes an epic this session created, in any project; its tasks stay in the backlog. */
export function removeEpic(ctx: RouteContext, session: Session, epicId: string): OpResult<undefined> {
  if (ctx.db.getEpic(epicId)?.sourceSessionId !== session.id) {
    const found = projectEpic(ctx, session, epicId);
    if (!found.ok) return found;
    return refused(403, 'Seuls les epics créés par cette session peuvent être supprimés ici');
  }
  deleteEpic(ctx, epicId);
  return done(undefined);
}

/** Replaces the dependencies or the epic of a task of the project (`{ dependsOn?, epicId? }`). */
export function updateTaskLinks(
  ctx: RouteContext,
  session: Session,
  taskId: string,
  input: unknown,
): OpResult<Pick<Task, 'id' | 'text' | 'dependsOn' | 'epicId'>> {
  const { db, broadcast } = ctx;
  const found = projectTask(ctx, session, taskId);
  if (!found.ok) return found;
  const current = found.value;
  const body = asRecord(input);
  if (body === null || (body.dependsOn === undefined && body.epicId === undefined))
    return refused(400, 'dependsOn ou epicId attendu');
  const changes: { dependsOn?: string[]; epicId?: string | null } = {};
  if (body.dependsOn !== undefined) {
    const checked = checkDependencies(current, body.dependsOn, db.listTasks(), (id) => db.getProject(id)?.name ?? id);
    if (!checked.ok) return refused(400, checked.message);
    changes.dependsOn = checked.ids;
  }
  if (body.epicId !== undefined) {
    const checked = checkEpic(body.epicId, session.projectId, db.listEpics());
    if (!checked.ok) return refused(400, checked.message);
    changes.epicId = checked.id;
  }
  const task = db.updateTask(current.id, changes);
  if (task === null) return refused(404, 'Tâche introuvable');
  broadcast({ type: 'task', task });
  return done({ id: task.id, text: task.text, dependsOn: task.dependsOn, epicId: task.epicId });
}

/** Puts tasks of the project in one of its epics, or out of theirs (`null`). All or nothing: one refused task moves none. */
export function moveTasksToEpic(
  ctx: RouteContext,
  session: Session,
  taskIds: readonly string[],
  epicId: string | null,
): OpResult<Pick<Task, 'id' | 'epicId'>[]> {
  const { db, broadcast } = ctx;
  const checked = checkEpic(epicId, session.projectId, db.listEpics());
  if (!checked.ok) return refused(404, checked.message);
  const ids = [...new Set(taskIds)];
  for (const id of ids) {
    const found = projectTask(ctx, session, id);
    if (!found.ok) return refused(found.status, `${found.message} : ${id}`);
  }
  const moved = db.transaction(() =>
    ids.map((id) => {
      const task = db.updateTask(id, { epicId: checked.id });
      if (task === null) throw new Error(`Tâche introuvable : ${id}`);
      return task;
    }),
  );
  for (const task of moved) broadcast({ type: 'task', task });
  return done(moved.map(({ id, epicId }) => ({ id, epicId })));
}

/**
 * [SPEC API REST › POST /api/backlog/:sessionId/tasks/:taskId/note] Appends a dated paragraph to the task text. Read and
 * write happen in one synchronous call so that a concurrent edit from the interface is not lost.
 */
export function addNote(
  ctx: RouteContext,
  session: Session,
  taskId: string,
  note: unknown,
): OpResult<Pick<Task, 'id' | 'text'>> {
  const { db, commands, broadcast } = ctx;
  const found = projectTask(ctx, session, taskId);
  if (!found.ok) return found;
  const current = found.value;
  if (commands.active(current.id)) return refused(409, 'Commande en cours sur cette tâche : réessayez à sa fin.');
  if (typeof note !== 'string' || note.trim() === '') return refused(400, 'Note vide');
  const now = new Date();
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const prefix = `\n\nNote du ${day} : `;
  const text = `${current.text}${prefix}${note.trim()}`;
  if (text.length > MAX_TASK_LENGTH) {
    const room = Math.max(0, MAX_TASK_LENGTH - current.text.length - prefix.length);
    return refused(
      400,
      `Note trop longue : le texte de la tâche est limité à ${MAX_TASK_LENGTH} caractères, il reste ${room} caractères pour la note.`,
    );
  }
  // [SPEC-PL-13] The note and the change of text are one write.
  const task = db.transaction(() => {
    const updated = db.updateTask(current.id, { text });
    if (updated !== null) {
      const detail = note.trim();
      db.recordTaskEvent(updated.id, 'note', detail.length > 200 ? `${detail.slice(0, 199)}…` : detail);
    }
    return updated;
  });
  if (task === null) return refused(404, 'Tâche introuvable');
  broadcast({ type: 'task', task });
  return done({ id: task.id, text: task.text });
}

/**
 * Deletes a task for the user who asked this session to (01/01/2027): any task of its project, started or not, unless
 * another session is working on it. In another project, only a task this session created and nothing started.
 */
export async function removeTask(ctx: RouteContext, session: Session, taskId: string): Promise<OpResult<undefined>> {
  const { db, commands } = ctx;
  const task = db.getTask(taskId);
  const elsewhere = task !== null && task.projectId !== session.projectId;
  if (task === null || (elsewhere && task.sourceSessionId !== session.id))
    return refused(404, 'Tâche introuvable dans ce projet');
  if (elsewhere && task.status !== 'todo')
    return refused(409, "Tâche déjà démarrée dans un autre projet : à supprimer depuis l'interface");
  if (commands.active(task.id)) return refused(409, COMMAND_RUNNING);
  if (task.sessionId !== null && task.sessionId !== session.id) {
    const worker = db.getSession(task.sessionId);
    if (worker !== null && (worker.status === 'running' || worker.status === 'starting'))
      return refused(409, `Une autre session travaille sur cette tâche : « ${worker.title} ». Arrêtez-la d'abord.`);
  }
  try {
    if (!(await deleteTaskAndSessions(ctx, task.id, session.id))) return refused(404, 'Tâche introuvable');
  } catch (cause) {
    if (cause instanceof SessionProtectionError) return refused(409, cause.message);
    throw cause;
  }
  return done(undefined);
}

/** Closes a task entrusted to this session (an epic handled task by task, or a task it claimed). */
export function closeTask(
  ctx: RouteContext,
  session: Session,
  taskId: string,
  wording: BacklogWording = CLI_WORDING,
): OpResult<Pick<Task, 'id' | 'status'>> {
  // [SPEC-PL-7] Cerebro ends the task of a sub-task session itself, once its copy is merged.
  if (session.subtaskId !== null)
    return refused(
      409,
      `Dans une session de sous-tâche, clos la sous-tâche avec ${wording.stepDone} : Cerebro termine la tâche après la réintégration.`,
    );
  const found = projectTask(ctx, session, taskId);
  if (!found.ok) return found;
  if (found.value.sessionId !== session.id) return refused(403, "Cette tâche n'est pas confiée à cette session");
  const task = ctx.db.updateTask(found.value.id, { status: 'done' });
  if (task === null) return refused(404, 'Tâche introuvable');
  ctx.broadcast({ type: 'task', task });
  return done({ id: task.id, status: task.status });
}

// A step refused by its rules is an answer for the agent; anything else is a defect and goes up.
function attemptStep<T>(wording: BacklogWording, run: () => T): OpResult<T> {
  try {
    return done(run());
  } catch (cause) {
    if (cause instanceof NoSubtaskError) return refused(cause.status, noSubtaskMessage(wording.steps));
    if (cause instanceof ExecutionError) return refused(cause.status, cause.message);
    throw cause;
  }
}

/** [SPEC-PL-12] Closes the sub-task of this session; `remaining` counts those its task still has. */
export function closeStep(
  ctx: RouteContext,
  session: Session,
  summary: unknown,
  wording: BacklogWording = CLI_WORDING,
  /** [SPEC-PL-3] What becomes of the actions planned for after this sub-task. */
  requests?: unknown,
): OpResult<{ remaining: number }> {
  const { epicRunner, scheduler } = ctx;
  return attemptStep(wording, () => {
    // [SPEC-PL-8] The session an epic was entrusted to closes the sub-task through the epic's run.
    const entrusted = epicRunner.stepDone(session.id, summary, requests);
    if (entrusted !== null) return { remaining: entrusted.remaining };
    const { remaining } = scheduler.execution.stepDone(session.id, summary, requests);
    scheduler.poke();
    return { remaining };
  });
}

/** [SPEC-PL-12] Fails the sub-task of this session. */
export function failStep(
  ctx: RouteContext,
  session: Session,
  reason: unknown,
  wording: BacklogWording = CLI_WORDING,
): OpResult<undefined> {
  return attemptStep(wording, () => {
    if (!ctx.epicRunner.stepFail(session.id, reason)) ctx.scheduler.execution.stepFail(session.id, reason);
    return undefined;
  });
}

export const EPIC_RESULTS = ['failed', 'blocked', 'waiting-validation'] as const;
export const MAX_EPIC_RESULT_MESSAGE = 2000;
type EpicResult = (typeof EPIC_RESULTS)[number];
const isEpicResult = (value: unknown): value is EpicResult => EPIC_RESULTS.some((status) => status === value);

/** Reports the step of an epic this session could not close (`{ status, message }`). */
export function reportEpicResult(
  ctx: RouteContext,
  session: Session,
  taskId: string,
  input: unknown,
): OpResult<EpicRunView> {
  const body = asRecord(input);
  const status = body?.status;
  const message = body?.message;
  if (!isEpicResult(status) || typeof message !== 'string' || message.length > MAX_EPIC_RESULT_MESSAGE)
    return refused(400, 'Résultat invalide.');
  try {
    return done(ctx.epicRunner.report(session.id, taskId, status, message));
  } catch (cause) {
    return refused(409, errorMessage(cause));
  }
}

const label = (t: Task): string => `« ${t.text.split('\n')[0]?.slice(0, 60)} »`;

// Requested identifiers (tasks or epics of the session's project) → the tasks concerned, or the reason of the refusal.
function resolveTasks(
  ctx: RouteContext,
  projectId: string,
  ids: unknown,
  selectMembers: (members: Task[]) => Task[],
): OpResult<{ tasks: Task[]; explicit: Set<string> }> {
  const { db, epicRunner } = ctx;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_CLAIMED || !ids.every((id) => typeof id === 'string'))
    return refused(400, `ids doit lister entre 1 et ${MAX_CLAIMED} identifiants de tâche ou d'epic`);
  const all = db.listTasks();
  const found = new Map<string, Task>();
  const explicit = new Set<string>();
  for (const id of new Set(ids as string[])) {
    const task = all.find((t) => t.id === id);
    if (task !== undefined) {
      if (task.projectId !== projectId) return refused(404, `Introuvable dans ce projet : ${id}`);
      found.set(task.id, task);
      explicit.add(task.id);
      continue;
    }
    const epic = db.getEpic(id);
    if (epic === null || epic.projectId !== projectId) return refused(404, `Introuvable dans ce projet : ${id}`);
    const members = selectMembers(all.filter((t) => t.epicId === epic.id));
    if (members.length === 0) return refused(409, `Aucune tâche concernée dans l'epic « ${epic.title.slice(0, 60)} »`);
    if (epicRunner.list(epic.id).some(isActiveRun))
      return refused(409, `Epic en cours d'exécution : « ${epic.title.slice(0, 60)} »`);
    for (const member of members) found.set(member.id, member);
  }
  return done({ tasks: [...found.values()], explicit });
}

export interface ClaimedTasks {
  claimed: Pick<Task, 'id' | 'text' | 'epicId'>[];
  /** Asked for, and already entrusted to this session. */
  already: string[];
}

/**
 * A session takes tasks (or the open tasks of an epic) that already exist in the backlog of its project, for instance
 * because the user started them without « Traiter ». They get the state of a task launched from the backlog: started,
 * entrusted to this session, which can then close them. All or nothing: one refused task claims none.
 */
export function claimTasks(ctx: RouteContext, session: Session, ids: unknown): OpResult<ClaimedTasks> {
  const { db, epicRunner, topics, broadcast } = ctx;
  const resolved = resolveTasks(ctx, session.projectId, ids, (members) => members.filter((t) => t.status !== 'done'));
  if (!resolved.ok) return resolved;
  const all = db.listTasks();
  const already: string[] = [];
  const toClaim: Task[] = [];
  for (const task of resolved.value.tasks) {
    if (task.status === 'done') return refused(409, `Tâche déjà terminée : ${label(task)}`);
    if (task.status === 'started' && task.sessionId === session.id) {
      already.push(task.id);
      continue;
    }
    if (task.status === 'started') {
      // A stopped or deleted session no longer holds the task (as « Relancer » from the backlog).
      const holder = task.sessionId === null ? null : db.getSession(task.sessionId);
      if (holder !== null && holder.status !== 'exited')
        return refused(409, `Tâche déjà confiée à une autre session en cours : ${label(task)}`);
    }
    if (task.execution.type !== 'llm')
      return refused(409, `Une commande ne se rattache pas à une session : ${label(task)}`);
    if (epicRunner.reserved(task.id)) return refused(409, `Tâche réservée par un epic en cours : ${label(task)}`);
    if (all.some((t) => t.originTaskId === task.id))
      return refused(409, `Tâche traitée dans un autre projet : ${label(task)}`);
    toClaim.push(task);
  }
  const claimed = db.transaction(() =>
    toClaim.map(
      (task) => db.updateTask(task.id, { status: 'started', sessionId: session.id, automation: 'manual' }) ?? task,
    ),
  );
  for (const task of claimed) {
    broadcast({ type: 'task', task });
    // [SPEC-TP-5] A session that takes a task linked to topics follows them; it reads their synthesis at its next turn.
    topics.subscribeTask(task.id, session.id);
  }
  return done({ claimed: claimed.map(({ id, text, epicId }) => ({ id, text, epicId })), already });
}

/**
 * Gives back tasks claimed by mistake: to do again, no longer entrusted to the session, and back in the automation (the
 * claim had taken them out, [SPEC-PL-4]) without the rank set by hand; their validation stays what it was: the queue
 * handles them by its usual rules.
 */
export function releaseTasks(
  ctx: RouteContext,
  session: Session,
  ids: unknown,
): OpResult<{ released: Pick<Task, 'id' | 'text'>[] }> {
  const { db, broadcast } = ctx;
  const mine = (t: Task): boolean => t.status === 'started' && t.sessionId === session.id;
  const resolved = resolveTasks(ctx, session.projectId, ids, (members) => members.filter(mine));
  if (!resolved.ok) return resolved;
  const { tasks, explicit } = resolved.value;
  const foreign = tasks.find((t) => explicit.has(t.id) && !mine(t));
  if (foreign) return refused(409, `Tâche non rattachée à cette session : ${label(foreign)}`);
  const released = db.transaction(() =>
    tasks.map(
      (task) =>
        db.updateTask(task.id, { status: 'todo', sessionId: null, automation: 'auto', queueRank: null }) ?? task,
    ),
  );
  for (const task of released) broadcast({ type: 'task', task });
  return done({ released: released.map(({ id, text }) => ({ id, text })) });
}
