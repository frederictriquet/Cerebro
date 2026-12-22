import type { FastifyReply } from 'fastify';
import {
  AGENDA_MAX_DAYS,
  AGENDA_MAX_SPAN_MS,
  parseVirtualOccurrenceId,
  type AgendaOccurrence,
} from '../shared/agenda.ts';
import type { Recurrence } from '../shared/recurrence.ts';
import {
  MOVABLE_STATUSES,
  RUN_STATUS_LABELS,
  parseItemInput,
  parseItemPatch,
  type ItemHistory,
  type LabelledItem,
  type ScheduledExecution,
  type ScheduledItem,
  type ScheduledRun,
} from '../shared/scheduled.ts';
import { buildAgenda, givesOccurrence, itemLabel, itemProject } from './agenda.ts';
import type { RouteContext } from './route-context.ts';
import { error } from './routes-util.ts';
import { ScheduledStore } from './scheduled-store.ts';
import { DecisionError, TaskDecisions } from './task-decisions.ts';
import { asRecord } from './util.ts';

/** A refusal with the HTTP status that goes with it. */
class AgendaError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** « Nombre entier » of a query parameter, or null. */
function instant(value: string | undefined): number | null {
  return value !== undefined && /^\d{1,16}$/.test(value) ? Number(value) : null;
}

/**
 * [SPEC-AG-7] `GET /api/agenda`, the scheduled items and their runs. Nothing here runs an item: the routes write the
 * rows that say when and how, and tell the clients with `{ type: 'agenda' }`. `now` is the clock of the routes.
 */
export function registerAgendaRoutes(context: RouteContext, now: () => number = Date.now): void {
  const { app, db, calendar, reminders, broadcast } = context;
  const store = new ScheduledStore(db);
  const changed = (): void => broadcast({ type: 'agenda' });

  const labelOf = (item: ScheduledItem): string => itemLabel(db, item);
  const projectOf = (item: ScheduledItem): string | null => itemProject(db, item);
  const NO_HISTORY: ItemHistory = { succeeded: 0, total: 0 };
  /** The item as the clients read it: with its name and how its finished runs went ([SPEC-AG-6]). */
  const labelled = (item: ScheduledItem, histories = store.histories()): LabelledItem => ({
    ...item,
    label: labelOf(item),
    ownerProjectId: projectOf(item),
    history: histories.get(item.id) ?? NO_HISTORY,
  });
  const stored = (run: ScheduledRun): AgendaOccurrence => ({ ...run, stored: true });

  const guarded = async <T>(reply: FastifyReply, run: () => Promise<T> | T): Promise<T | FastifyReply> => {
    try {
      return await run();
    } catch (cause) {
      if (cause instanceof AgendaError) return error(reply, cause.status, cause.message);
      throw cause;
    }
  };

  const requireItem = (id: string): ScheduledItem => {
    const item = store.getItem(id);
    if (item === null) throw new AgendaError(404, 'Élément planifié introuvable');
    return item;
  };

  /** « Une fois » is an hour to come: what is due now starts with « Lancer maintenant ». */
  const assertFuture = (recurrence: Recurrence): void => {
    if (recurrence.kind === 'once' && recurrence.at <= now())
      throw new AgendaError(400, 'L’heure choisie est déjà passée : « Lancer maintenant » démarre tout de suite');
  };

  const assertProject = (projectId: string | null): void => {
    if (projectId !== null && db.getProject(projectId) === null) throw new AgendaError(404, 'Projet introuvable');
  };

  /**
   * The session an item types into exists; for an epic, it belongs to the project of the epic ([SPEC-PL-8]). Gives the
   * project of that session, null when the item does not type into one.
   */
  const assertSession = (execution: ScheduledExecution | undefined, epicId: string | null): string | null => {
    if (execution?.type !== 'imposed-session') return null;
    const session = db.getSession(execution.sessionId);
    if (session === null) throw new AgendaError(404, 'Session introuvable');
    const epic = epicId === null ? null : db.getEpic(epicId);
    if (epic !== null && session.projectId !== epic.projectId)
      throw new AgendaError(409, 'Cette session appartient à un autre projet que l’epic.');
    return session.projectId;
  };

  /** A session always belongs to a project (`sessions.project_id`): a template that opens one needs to name it. */
  const assertProjectForNewSession = (execution: ScheduledExecution | null, projectId: string | null): void => {
    if (execution?.type === 'new-session' && projectId === null)
      throw new AgendaError(400, 'Une nouvelle session s’ouvre dans un projet : choisir un projet');
  };

  app.get<{ Querystring: { from?: string; to?: string } }>('/api/agenda', async (request, reply) =>
    guarded(reply, () => {
      const from = instant(request.query.from);
      const to = instant(request.query.to);
      if (from === null || to === null) throw new AgendaError(400, 'from et to : des instants en millisecondes');
      if (from >= to) throw new AgendaError(400, 'from doit précéder to');
      if (to - from > AGENDA_MAX_SPAN_MS)
        throw new AgendaError(400, `La période est limitée à ${AGENDA_MAX_DAYS} jours`);
      const runs = new Map<string, ScheduledRun>();
      const readAt = now();
      for (const run of [
        ...store.runsDueBetween(from, to),
        ...store.runsPlannedBetween(from, to),
        ...store.runsGoingBetween(from, to, readAt),
      ])
        runs.set(run.id, run);
      const histories = store.histories();
      return buildAgenda({
        from,
        to,
        now: readAt,
        calendar: calendar.between(from, to),
        items: store.listItems(),
        runs: [...runs.values()],
        labelOf,
        projectOf,
        historyOf: (item) => histories.get(item.id) ?? NO_HISTORY,
        todos: db.listTodos(),
      });
    }),
  );

  // [SPEC-AG-4] The reminders of the meetings: the lead, and whether Slack carries them.
  app.get('/api/agenda/reminders', async () => reminders.view());
  app.patch('/api/agenda/reminders', async (request, reply) => {
    const updated = reminders.update(request.body);
    return 'error' in updated ? error(reply, 400, updated.error) : updated.view;
  });

  app.get('/api/scheduled-items', async () => {
    const histories = store.histories();
    return store.listItems().map((item) => labelled(item, histories));
  });

  app.post('/api/scheduled-items', async (request, reply) =>
    guarded(reply, () => {
      const input = parseItemInput(request.body);
      if ('error' in input) throw new AgendaError(400, input.error);
      assertFuture(input.recurrence);
      assertProject(input.projectId);
      const task = input.taskId === null ? null : db.getTask(input.taskId);
      if (input.taskId !== null) {
        if (task === null) throw new AgendaError(404, 'Tâche introuvable');
        if (store.itemOfTask(input.taskId) !== null) throw new AgendaError(409, 'Cette tâche est déjà planifiée');
        // A task the owner took over stays theirs: the queue would not start it at the hour.
        if (task.execution.type === 'llm' && task.automation !== 'auto')
          throw new AgendaError(
            409,
            'Cette tâche est hors de l’automatisation : la file ne la lancera pas à l’heure posée',
          );
      }
      if (input.epicId !== null) {
        if (db.getEpic(input.epicId) === null) throw new AgendaError(404, 'Epic introuvable');
        if (store.itemOfEpic(input.epicId) !== null) throw new AgendaError(409, 'Cet epic est déjà planifié');
      }
      const sessionProject = assertSession(input.execution, input.epicId);
      // A template that types into a session works in the project of that session unless it names another: the
      // project is what replaces the session when it is deleted ([SPEC-AG-3]).
      const projectId = input.projectId ?? (input.kind === 'template' ? sessionProject : null);
      assertProjectForNewSession(input.execution, projectId);
      // [SPEC-PL-4] Posing an hour validates the task, whatever its score: the queue starts it at that hour. Done last,
      // so that a refused item leaves the task as it was. A command takes no validation.
      if (task?.execution.type === 'llm')
        try {
          new TaskDecisions(db, context.scheduler.analyses).validate(task.id, false);
        } catch (cause) {
          if (cause instanceof DecisionError) throw new AgendaError(cause.status, cause.message);
          throw cause;
        }
      const item = store.createItem({ ...input, projectId }, now());
      changed();
      return reply.code(201).send(labelled(item));
    }),
  );

  app.patch<{ Params: { id: string } }>('/api/scheduled-items/:id', async (request, reply) =>
    guarded(reply, () => {
      const item = requireItem(request.params.id);
      const patch = parseItemPatch(request.body, item.kind);
      if ('error' in patch) throw new AgendaError(400, patch.error);
      if (patch.recurrence !== undefined) assertFuture(patch.recurrence);
      if (patch.projectId !== undefined) assertProject(patch.projectId);
      const sessionProject = assertSession(patch.execution, item.epicId);
      const named = patch.projectId === undefined ? item.projectId : patch.projectId;
      const projectId = named ?? (item.kind === 'template' ? sessionProject : null);
      assertProjectForNewSession(patch.execution ?? item.execution, projectId);
      const next = patch.projectId === undefined && projectId === item.projectId ? patch : { ...patch, projectId };
      const updated = store.updateItem(item.id, next, now());
      if (updated === null) throw new AgendaError(404, 'Élément planifié introuvable');
      // What was moved or held for the item as it was does not hold for the item as it is now.
      if (patch.recurrence !== undefined) store.cancelWaitingRuns(item.id, 'Récurrence modifiée', now());
      else if (patch.enabled === false) store.cancelWaitingRuns(item.id, 'Élément désactivé', now());
      changed();
      return reply.send(labelled(updated));
    }),
  );

  // The runs it made go with it (`scheduled_runs.item_id` cascades, [SPEC-AG-8]); the sessions they started stay.
  app.delete<{ Params: { id: string } }>('/api/scheduled-items/:id', async (request, reply) =>
    guarded(reply, () => {
      if (!store.deleteItem(requireItem(request.params.id).id))
        throw new AgendaError(404, 'Élément planifié introuvable');
      changed();
      return reply.code(204).send();
    }),
  );

  // « Lancer maintenant »: a run due now with no time of the recurrence; whoever executes the runs picks it up.
  app.post<{ Params: { id: string } }>('/api/scheduled-items/:id/run-now', async (request, reply) =>
    guarded(reply, () => {
      const item = requireItem(request.params.id);
      if (item.problem !== null) throw new AgendaError(409, `Cet élément est illisible : ${item.problem}`);
      const run = store.insertRun({ itemId: item.id, dueAt: now(), originalDueAt: null, status: 'pending' });
      changed();
      return reply.code(202).send(stored(run));
    }),
  );

  /**
   * The row of an occurrence: the stored run, or the one that its id (`<item>@<time>`) stands for, written now. Refused
   * when the recurrence of the item no longer gives that time.
   */
  const resolveRun = (id: string): ScheduledRun => {
    const run = store.getRun(id);
    if (run !== null) return run;
    const virtual = parseVirtualOccurrenceId(id);
    if (virtual === null) throw new AgendaError(404, 'Exécution introuvable');
    const item = requireItem(virtual.itemId);
    const written = store.runOfOccurrence(item.id, virtual.originalDueAt);
    if (written !== null) return written;
    if (!item.enabled || !givesOccurrence(item, virtual.originalDueAt))
      throw new AgendaError(404, 'Cette occurrence n’existe plus');
    return store.insertRun({
      itemId: item.id,
      dueAt: virtual.originalDueAt,
      originalDueAt: virtual.originalDueAt,
      status: 'pending',
    });
  };

  // [SPEC-AG-3] « Demander confirmation avant de lancer » : the owner answers in « À traiter », the run starts.
  app.post<{ Params: { id: string } }>('/api/scheduled-runs/:id/confirm', async (request, reply) =>
    guarded(reply, async () => {
      const run = store.getRun(request.params.id);
      if (run === null) throw new AgendaError(404, 'Exécution introuvable');
      const confirmed = await context.scheduler.confirmRun(run.id);
      if (confirmed === null) {
        const state = store.getRun(run.id) ?? run;
        throw new AgendaError(
          409,
          `Cette exécution est ${RUN_STATUS_LABELS[state.status]} : elle n’attend pas de confirmation`,
        );
      }
      return reply.code(202).send(confirmed);
    }),
  );

  app.patch<{ Params: { id: string } }>('/api/scheduled-runs/:id', async (request, reply) =>
    guarded(reply, () => {
      const body = asRecord(request.body);
      const keys = body === null ? [] : Object.keys(body);
      if (body === null || keys.length !== 1 || !['dueAt', 'status'].includes(keys[0]!))
        throw new AgendaError(400, 'Un seul champ attendu : dueAt (déplacer) ou status (« skipped »)');
      const moveTo = body.dueAt;
      if (keys[0] === 'dueAt') {
        if (typeof moveTo !== 'number' || !Number.isSafeInteger(moveTo))
          throw new AgendaError(400, 'dueAt : un instant en millisecondes attendu');
        if (moveTo <= now()) throw new AgendaError(400, 'dueAt : l’heure choisie est déjà passée');
      } else if (body.status !== 'skipped') {
        throw new AgendaError(400, 'status : seule la valeur « skipped » est acceptée');
      }
      const run = resolveRun(request.params.id);
      if (!MOVABLE_STATUSES.includes(run.status))
        throw new AgendaError(
          409,
          `Cette exécution est ${RUN_STATUS_LABELS[run.status]} : elle ne peut plus être ${keys[0] === 'dueAt' ? 'déplacée' : 'sautée'}`,
        );
      // A « Lancer maintenant » is not an occurrence: moved, it would still pass for a gesture of the owner.
      if (keys[0] === 'dueAt' && run.originalDueAt === null)
        throw new AgendaError(
          409,
          'Cette exécution n’a pas d’heure de récurrence : elle ne se déplace pas, elle se saute',
        );
      const updated =
        keys[0] === 'dueAt'
          ? store.updateRun(run.id, { dueAt: moveTo as number, status: 'pending', reason: null })
          : store.updateRun(run.id, { status: 'skipped', finishedAt: now() });
      if (updated === null) throw new AgendaError(404, 'Exécution introuvable');
      changed();
      return reply.send(stored(updated));
    }),
  );
}
