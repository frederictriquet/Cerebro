import { taskExcerpt } from '../shared/analysis.ts';
import { isActiveRun } from '../shared/backlog.ts';
import {
  parseTaskRunSettings,
  type Epic,
  type Task,
  type TaskAutomation,
  type TaskExecution,
  type TaskRunSettings,
  type TaskStatus,
} from '../shared/types.ts';
import { asRecord } from './util.ts';
import { error } from './routes-util.ts';
import { badRequest, conflict, orError, type RouteContext } from './route-context.ts';

export const MAX_TASK_LENGTH = 20_000;
const TASK_STATUSES: readonly TaskStatus[] = ['todo', 'started', 'done'];

function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && (TASK_STATUSES as readonly string[]).includes(value);
}

export const DUE_DATE_ERROR = "L'échéance doit être une date AAAA-MM-JJ, ou null pour l'effacer";

// Échéance proposée : null (aucune) ou une date calendaire AAAA-MM-JJ existante.
export function parseDueDate(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return { ok: false };
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real ? { ok: true, value } : { ok: false };
}

export function taskText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text === '' || text.length > MAX_TASK_LENGTH ? null : text;
}

// Valide l'epic proposé pour une tâche du projet : null (aucun) ou un epic du même projet.
export function checkEpic(
  value: unknown,
  projectId: string,
  epics: Epic[],
): { ok: true; id: string | null } | { ok: false; message: string } {
  if (value === null) return { ok: true, id: null };
  if (typeof value !== 'string' || !epics.some((e) => e.id === value && e.projectId === projectId)) {
    return { ok: false, message: 'Epic introuvable dans ce projet' };
  }
  return { ok: true, id: value };
}

const CYCLE_MESSAGE = 'Cette dépendance créerait un cycle';
const CYCLE_MESSAGE_TASKS = 4;

// [SPEC-DP-2] `chain` runs from the dependency being added to the task that waits for `task`: each one waits for the
// next. A cycle inside one project keeps the short message; one that crosses projects names its tasks and their
// projects (four at most), so that the user knows where to look.
function cycleMessage(task: Task, chain: Task[], projectName: (projectId: string) => string): string {
  if (new Set([task, ...chain].map((t) => t.projectId)).size === 1) return CYCLE_MESSAGE;
  const named = (t: Task): string => `« ${taskExcerpt(t.text)} » (projet ${projectName(t.projectId)})`;
  const [first, ...rest] = chain.slice(0, CYCLE_MESSAGE_TASKS) as [Task, ...Task[]];
  const by = rest.length > 0 ? `, par ${rest.map(named).join(', ')}` : '';
  return `${CYCLE_MESSAGE} : ${named(first)} dépend déjà de cette tâche${by}${chain.length > CYCLE_MESSAGE_TASKS ? ', …' : ''}`;
}

// [SPEC-DP-2] Validates the dependency list proposed for `task`: existing tasks of the machine, from any project,
// without a cycle. `machineTasks` holds every task of the machine: a cycle can run through several projects.
export function checkDependencies(
  task: Task,
  value: unknown,
  machineTasks: Task[],
  projectName: (projectId: string) => string,
): { ok: true; ids: string[] } | { ok: false; message: string } {
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string')) {
    return { ok: false, message: "dependsOn doit être une liste d'identifiants" };
  }
  const ids = [...new Set(value as string[])];
  const byId = new Map(machineTasks.map((t) => [t.id, t]));
  if (ids.some((id) => !byId.has(id))) return { ok: false, message: 'Dépendance introuvable sur cette machine' };
  if (ids.includes(task.id)) return { ok: false, message: "Une tâche ne peut pas dépendre d'elle-même" };
  // Cycle if `task` can be reached from one of the new dependencies; `via` remembers which task led to each one.
  const via = new Map<string, string | null>(ids.map((id) => [id, null]));
  const stack = [...ids];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (id === task.id) {
      const chain: Task[] = [];
      for (let from = via.get(id) ?? null; from !== null; from = via.get(from) ?? null) {
        chain.unshift(byId.get(from) as Task);
      }
      return { ok: false, message: cycleMessage(task, chain, projectName) };
    }
    for (const next of byId.get(id)?.dependsOn ?? []) {
      if (via.has(next)) continue;
      via.set(next, id);
      stack.push(next);
    }
  }
  return { ok: true, ids };
}

/**
 * Deletes a task with its sessions whose turn is over ([SPEC-PL-7]). `by`: the session that asks, kept whatever its
 * state. Throws when a protected session forbids it, before anything is deleted; false when the task is gone.
 */
export async function deleteTaskAndSessions(ctx: RouteContext, taskId: string, by?: string): Promise<boolean> {
  const { db, scheduler, broadcast, broadcastTasks } = ctx;
  const dependents = db.listDependents(taskId);
  await scheduler.execution.forgetSessions([taskId], { open: true, except: by });
  if (!db.deleteTask(taskId)) return false;
  broadcast({ type: 'task-deleted', id: taskId });
  broadcastTasks(dependents);
  broadcast({ type: 'pipeline' });
  return true;
}

export const COMMAND_RUNNING = 'Arrêtez la commande avant de supprimer cette tâche.';

export function registerTaskRoutes(ctx: RouteContext): void {
  const {
    app,
    db,
    commands,
    epicRunner,
    epicWorkspaces,
    scheduler,
    broadcast,
    broadcastTasks,
    found,
    requireProject,
    launchSession,
  } = ctx;

  app.get<{ Params: { id: string } }>('/api/projects/:id/commands', async (request) =>
    commands.commands(request.params.id),
  );
  app.post<{ Params: { id: string } }>('/api/projects/:id/commands', async (request, reply) => {
    return badRequest.attempt(reply, () => commands.configure(request.params.id, request.body), 201);
  });
  app.get<{ Params: { id: string } }>('/api/tasks/:id/runs', async (request) => commands.listRuns(request.params.id));
  app.post<{ Params: { id: string } }>('/api/command-runs/:id/stop', async (request, reply) =>
    commands.stop(request.params.id) ? reply.send({ ok: true }) : error(reply, 409, 'Commande non active'),
  );

  app.get('/api/tasks', async () => db.withTriage(db.listTasks()));

  // [SPEC-PL-12] The history of a task: what happened to its date and its dependencies, notes, validation.
  app.get<{ Params: { id: string } }>('/api/tasks/:id/history', async (request, reply) =>
    db.getTask(request.params.id) === null
      ? error(reply, 404, 'Tâche introuvable')
      : db.listTaskEvents(request.params.id),
  );

  app.delete<{ Params: { id: string } }>('/api/projects/:id/backlog/completed', async (request, reply) => {
    if (requireProject(request, reply) === null) return reply;
    const projectId = request.params.id;
    const activeTaskIds = commands.activeTaskIds();
    if (
      db
        .listTasks()
        .some((task) => task.projectId === projectId && task.status === 'done' && activeTaskIds.has(task.id))
    ) {
      return error(reply, 409, 'Arrêtez les commandes avant de supprimer leurs tâches.');
    }
    await scheduler.execution.forgetSessions(
      db
        .listTasks()
        .filter((task) => task.projectId === projectId && task.status === 'done')
        .map((task) => task.id),
    );
    const { taskIds, epicIds, dependentIds } = db.deleteCompletedBacklog(projectId);
    for (const id of taskIds) broadcast({ type: 'task-deleted', id });
    for (const id of epicIds) broadcast({ type: 'epic-deleted', id });
    broadcastTasks(dependentIds);
    broadcast({ type: 'pipeline' });
    return { taskIds, epicIds };
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/tasks', async (request, reply) => {
    if (requireProject(request, reply) === null) return reply;
    const body = asRecord(request.body);
    const text = taskText(body?.text);
    if (text === null) return error(reply, 400, `Le texte doit contenir entre 1 et ${MAX_TASK_LENGTH} caractères`);
    const source =
      typeof body?.sourceSessionId === 'string' && db.getSession(body.sourceSessionId) !== null
        ? body.sourceSessionId
        : null;
    const epic = checkEpic(body?.epicId ?? null, request.params.id, db.listEpics());
    if (!epic.ok) return error(reply, 400, epic.message);
    const due = parseDueDate(body?.dueDate ?? null);
    if (!due.ok) return error(reply, 400, DUE_DATE_ERROR);
    const execution = await badRequest.orError(reply, () => commands.execution(request.params.id, body?.execution));
    if (!execution.ok) return execution.reply;
    const task = db.createTask(request.params.id, text, source, epic.id, execution.value, null, due.value);
    broadcast({ type: 'task', task });
    return reply.code(201).send(task);
  });

  app.patch<{ Params: { id: string } }>('/api/tasks/:id', async (request, reply) => {
    if (db.getTask(request.params.id) === null) return error(reply, 404, 'Tâche introuvable');
    if (commands.active(request.params.id))
      return error(reply, 409, 'Arrêtez la commande avant de modifier cette tâche.');
    const body = asRecord(request.body);
    if (body === null) return error(reply, 400, 'Corps invalide');
    const changes: {
      text?: string;
      status?: TaskStatus;
      execution?: TaskExecution;
      dependsOn?: string[];
      epicId?: string | null;
      dueDate?: string | null;
      automation?: TaskAutomation;
      runSettings?: TaskRunSettings | null;
    } = {};
    if (body.execution !== undefined) {
      const execution = await badRequest.orError(reply, () =>
        commands.execution(db.getTask(request.params.id)!.projectId, body.execution),
      );
      if (!execution.ok) return execution.reply;
      changes.execution = execution.value;
    }
    if (body.text !== undefined) {
      const text = taskText(body.text);
      if (text === null) return error(reply, 400, `Le texte doit contenir entre 1 et ${MAX_TASK_LENGTH} caractères`);
      changes.text = text;
    }
    if (body.status !== undefined) {
      if (!isTaskStatus(body.status)) return error(reply, 400, 'Statut invalide');
      changes.status = body.status;
    }
    if (body.dependsOn !== undefined) {
      const current = db.getTask(request.params.id) as Task;
      const checked = checkDependencies(current, body.dependsOn, db.listTasks(), (id) => db.getProject(id)?.name ?? id);
      if (!checked.ok) return error(reply, 400, checked.message);
      changes.dependsOn = checked.ids;
    }
    if (body.dueDate !== undefined) {
      const due = parseDueDate(body.dueDate);
      if (!due.ok) return error(reply, 400, DUE_DATE_ERROR);
      changes.dueDate = due.value;
    }
    if (body.epicId !== undefined) {
      const epic = checkEpic(body.epicId, (db.getTask(request.params.id) as Task).projectId, db.listEpics());
      if (!epic.ok) return error(reply, 400, epic.message);
      changes.epicId = epic.id;
    }
    // [SPEC-PL-12] « Remettre en automatique » gives the task back to the queue while no session has started it.
    if (body.automation !== undefined) {
      if (body.automation !== 'auto' && body.automation !== 'manual')
        return error(reply, 400, 'automation attend auto ou manual');
      if (body.automation === 'auto' && (db.getTask(request.params.id) as Task).status !== 'todo')
        return error(reply, 409, 'Une session a démarré cette tâche : elle ne revient pas à l’automatique.');
      changes.automation = body.automation;
    }
    if (body.runSettings !== undefined) {
      const empty = asRecord(body.runSettings) !== null && Object.keys(body.runSettings as object).length === 0;
      const runSettings = body.runSettings === null || empty ? null : parseTaskRunSettings(body.runSettings);
      if (body.runSettings !== null && !empty && runSettings === null)
        return error(reply, 400, 'runSettings attend { agent, model, effort, account, review } ou null');
      changes.runSettings = runSettings;
    }
    const task = db.updateTask(request.params.id, changes);
    if (task === null) return error(reply, 404, 'Tâche introuvable');
    broadcast({ type: 'task', task });
    return reply.send(db.withTriage([task])[0]);
  });

  app.delete<{ Params: { id: string } }>('/api/tasks/:id', async (request, reply) => {
    if (commands.active(request.params.id)) return error(reply, 409, COMMAND_RUNNING);
    if (db.getTask(request.params.id) === null) return error(reply, 404, 'Tâche introuvable');
    const deleted = await orError(reply, () => deleteTaskAndSessions(ctx, request.params.id));
    if (!deleted.ok) return deleted.reply;
    if (!deleted.value) return error(reply, 404, 'Tâche introuvable');
    return reply.code(204).send();
  });

  // Tâches LLM dont la session est en cours de création : deux POST concurrents n'en lancent qu'une.
  const launchingTasks = new Set<string>();
  // Confie la tâche à une nouvelle session ; le prompt peut différer du texte (édité avant lancement).
  app.post<{ Params: { id: string } }>('/api/tasks/:id/start', async (request, reply) => {
    const task = db.getTask(request.params.id);
    if (task === null) return error(reply, 404, 'Tâche introuvable');
    if (epicRunner.reserved(task.id)) return error(reply, 409, 'Tâche réservée par un ordonnanceur d’epic.');
    if (db.listTasks().some((t) => t.originTaskId === task.id))
      return error(reply, 409, 'Tâche traitée dans un autre projet : supprimez sa copie pour la traiter ici.');
    if (task.epicId && epicRunner.list(task.epicId).some(isActiveRun))
      return error(reply, 409, 'Cet epic est en cours : ses tâches sont traitées par son exécution.');
    const project = found(db.getProject(task.projectId), reply, 'Projet introuvable');
    if (project === null) return reply;
    if (task.dependsOn.some((id) => db.getTask(id)?.status !== 'done')) {
      return error(reply, 409, 'Tâche bloquée : ses dépendances ne sont pas toutes terminées');
    }
    if (task.execution.type === 'command') {
      return conflict.attempt(
        reply,
        async () => {
          const start = async () => {
            const context = task.epicId
              ? (epicWorkspaces.current(task.epicId) ?? { path: project.path, mode: 'shared' as const })
              : null;
            if (context) epicWorkspaces.assert(context);
            const run = await commands.start(task.id, context?.path);
            if (task.epicId && context) epicWorkspaces.remember(task.epicId, context);
            return run;
          };
          const run = await (task.epicId ? epicWorkspaces.withPreparation(task.epicId, start) : start());
          return { task: db.getTask(task.id), run };
        },
        202,
      );
    }
    // Comme commands.start : une tâche terminée ne se relance pas, et « Relancer » n'est permis
    // qu'une fois la session précédente arrêtée (sinon elle serait détachée de la tâche).
    if (task.status === 'done') return error(reply, 409, 'Tâche déjà terminée : rouvrez-la avant de la relancer.');
    const previous = task.sessionId === null ? null : db.getSession(task.sessionId);
    if (
      launchingTasks.has(task.id) ||
      (task.status === 'started' && previous !== null && previous.status !== 'exited')
    ) {
      return error(reply, 409, 'Tâche déjà en cours : arrêtez sa session avant de la relancer.');
    }
    const checked = await conflict.orError(reply, () => {
      const context = task.epicId ? epicWorkspaces.current(task.epicId) : null;
      if (context) epicWorkspaces.assert(context);
    });
    if (!checked.ok) return checked.reply;
    launchingTasks.add(task.id);
    try {
      return await launchSession(
        reply,
        project,
        request.body,
        (session) => {
          // [SPEC-PL-4] A task opened by hand in a session leaves the automation.
          const updated = db.updateTask(task.id, { status: 'started', sessionId: session.id, automation: 'manual' });
          if (updated !== null) broadcast({ type: 'task', task: updated });
          return { task: updated, session };
        },
        undefined,
        { epicId: task.epicId },
      );
    } finally {
      launchingTasks.delete(task.id);
    }
  });
}
