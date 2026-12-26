import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { CerebroDatabase } from './db.ts';
import { routeErrors } from './routes-util.ts';
import type { IdRequest } from './route-context.ts';
import { SESSION_TASK_STATUSES, type SessionTask, type SessionTaskStatus } from '../shared/backlog.ts';

export type TaskFields = Pick<SessionTask, 'title' | 'status' | 'note'>;
const SELECT = `SELECT id, session_id AS sessionId, title, status, note,
  created_at AS createdAt, updated_at AS updatedAt FROM session_tasks`;

/** Ajoute une sous-tâche au suivi d'une session (titre déjà validé : 1 à 500 caractères). */
export function insertSessionTask(
  db: CerebroDatabase,
  sessionId: string,
  fields: { title: string; status?: SessionTaskStatus; note?: string },
): SessionTask {
  const now = Date.now();
  const task: SessionTask = {
    id: randomUUID(),
    sessionId,
    title: fields.title,
    status: fields.status ?? 'todo',
    note: fields.note ?? '',
    createdAt: now,
    updatedAt: now,
  };
  db.connection
    .prepare(
      // [SPEC API REST › PUT /api/sessions/:id/tasks/order] A new subtask goes to the end of the chosen order.
      `INSERT INTO session_tasks (id, session_id, title, status, note, created_at, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?,
        (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM session_tasks WHERE session_id = ?))`,
    )
    .run(task.id, task.sessionId, task.title, task.status, task.note, task.createdAt, task.updatedAt, task.sessionId);
  return task;
}

export function parseFields(raw: unknown, create: boolean): Partial<TaskFields> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Objet JSON requis.');
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((key) => !['title', 'status', 'note'].includes(key))) throw new Error('Champ inconnu.');
  const fields: Partial<TaskFields> = {};
  if (create || 'title' in body) {
    if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 500) {
      throw new Error('Titre requis, de 1 à 500 caractères.');
    }
    fields.title = body.title.trim();
  }
  if ('status' in body) {
    if (!SESSION_TASK_STATUSES.includes(body.status as SessionTaskStatus)) throw new Error('Statut invalide.');
    fields.status = body.status as SessionTaskStatus;
  }
  if ('note' in body) {
    if (typeof body.note !== 'string' || body.note.length > 10_000)
      throw new Error('Note limitée à 10 000 caractères.');
    fields.note = body.note;
  }
  if (!create && !Object.keys(fields).length) throw new Error('Aucun champ à modifier.');
  return fields;
}

export function listSessionTasks(db: CerebroDatabase, sessionId: string): SessionTask[] {
  return db.connection
    .prepare(`${SELECT} WHERE session_id = ? ORDER BY sort_order, created_at, rowid`)
    .all(sessionId) as unknown as SessionTask[];
}

/**
 * [SPEC API REST › PUT /api/sessions/:id/tasks/order] Stores the order of every subtask of the session.
 * Returns null when `ids` is not exactly the session's current subtasks (one added or removed meanwhile).
 */
export function reorderSessionTasks(db: CerebroDatabase, sessionId: string, ids: string[]): SessionTask[] | null {
  const known = new Set(listSessionTasks(db, sessionId).map((task) => task.id));
  if (ids.length !== known.size || new Set(ids).size !== ids.length || ids.some((id) => !known.has(id))) return null;
  db.transaction(() => {
    const update = db.connection.prepare('UPDATE session_tasks SET sort_order = ? WHERE session_id = ? AND id = ?');
    ids.forEach((id, index) => update.run(index, sessionId, id));
  });
  return listSessionTasks(db, sessionId);
}

export function getSessionTask(db: CerebroDatabase, sessionId: string, id: string): SessionTask | null {
  return (
    (db.connection.prepare(`${SELECT} WHERE session_id = ? AND id = ?`).get(sessionId, id) as unknown as SessionTask) ??
    null
  );
}

export function updateSessionTask(
  db: CerebroDatabase,
  sessionId: string,
  id: string,
  fields: Partial<TaskFields>,
): SessionTask | null {
  const current = getSessionTask(db, sessionId, id);
  if (!current) return null;
  const next: SessionTask = { ...current, ...fields, updatedAt: Date.now() };
  db.connection
    .prepare(
      `UPDATE session_tasks SET title = ?, status = ?, note = ?, updated_at = ?
      WHERE session_id = ? AND id = ?`,
    )
    .run(next.title, next.status, next.note, next.updatedAt, next.sessionId, next.id);
  return next;
}

export function deleteSessionTask(db: CerebroDatabase, sessionId: string, id: string): boolean {
  const result = db.connection.prepare('DELETE FROM session_tasks WHERE session_id = ? AND id = ?').run(sessionId, id);
  return result.changes > 0;
}

// Browser routes use the application authentication; agent routes require the owning session's token.
const badRequest = routeErrors(400);

export function registerSessionTaskRoutes(
  app: FastifyInstance,
  db: CerebroDatabase,
  sessionTokenValid: (request: IdRequest) => boolean,
  // Called after a subtask is created, changed or removed: the session's open count may have changed.
  onChange: (sessionId: string) => void,
): void {
  type Params = { id: string; taskId: string };
  for (const agent of [false, true]) {
    const base = agent ? '/api/session-tasks/:id' : '/api/sessions/:id/tasks';
    const guard = async (request: FastifyRequest<{ Params: Params }>, reply: FastifyReply): Promise<void> => {
      if (agent && !sessionTokenValid(request)) {
        await reply.code(403).send({ error: 'Token de session invalide.' });
        return;
      }
      if (!db.getSession(request.params.id)) await reply.code(404).send({ error: 'Session introuvable.' });
    };
    const options = { preHandler: guard };
    app.get<{ Params: Params }>(base, options, async (request) => listSessionTasks(db, request.params.id));
    app.put<{ Params: Params }>(`${base}/order`, options, async (request, reply) => {
      const ids = (request.body as { ids?: unknown } | null)?.ids;
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string') || new Set(ids).size !== ids.length) {
        return reply.code(400).send({ error: 'Une liste d’identifiants de sous-tâches sans doublon est requise.' });
      }
      const tasks = reorderSessionTasks(db, request.params.id, ids);
      if (tasks === null) {
        return reply
          .code(409)
          .send({ error: 'La liste des sous-tâches a changé entre-temps : relisez-la puis réessayez.' });
      }
      onChange(request.params.id);
      return tasks;
    });
    app.get<{ Params: Params }>(`${base}/:taskId`, options, async (request, reply) => {
      const task = getSessionTask(db, request.params.id, request.params.taskId);
      return task ?? reply.code(404).send({ error: 'Sous-tâche introuvable dans cette session.' });
    });
    app.post<{ Params: Params }>(base, options, async (request, reply) => {
      const parsed = await badRequest.orError(reply, () => parseFields(request.body, true));
      if (!parsed.ok) return parsed.reply;
      const fields = parsed.value;
      const task = insertSessionTask(db, request.params.id, {
        title: fields.title!,
        status: fields.status,
        note: fields.note,
      });
      onChange(request.params.id);
      return reply.code(201).send(task);
    });
    app.patch<{ Params: Params }>(`${base}/:taskId`, options, async (request, reply) => {
      if (!getSessionTask(db, request.params.id, request.params.taskId)) {
        return reply.code(404).send({ error: 'Sous-tâche introuvable dans cette session.' });
      }
      const parsed = await badRequest.orError(reply, () => parseFields(request.body, false));
      if (!parsed.ok) return parsed.reply;
      const next = updateSessionTask(db, request.params.id, request.params.taskId, parsed.value);
      if (!next) return reply.code(404).send({ error: 'Sous-tâche introuvable dans cette session.' });
      onChange(request.params.id);
      return next;
    });
    app.delete<{ Params: Params }>(`${base}/:taskId`, options, async (request, reply) => {
      if (!deleteSessionTask(db, request.params.id, request.params.taskId)) {
        return reply.code(404).send({ error: 'Sous-tâche introuvable dans cette session.' });
      }
      onChange(request.params.id);
      return reply.code(204).send();
    });
  }
}

// Tapé dans le terminal : une seule ligne, un retour à la ligne enverrait le message en plusieurs morceaux.
export function sessionTaskPrompt(task: Pick<SessionTask, 'id' | 'title' | 'note'>): string {
  const note = task.note.trim().replace(/\s*\n+\s*/g, ' · ');
  return (
    `[Cerebro] Traite maintenant la sous-tâche « ${task.title} » (id ${task.id}).` +
    (note ? ` Note : « ${note} ».` : '') +
    ` Passe-la en in_progress par \`cerebro_tasks\` avec \`action: "update"\`, \`id: "${task.id}"\` et \`status: "in_progress"\`,` +
    ' puis en `done` une fois terminée et vérifiée' +
    ` (sans cet outil : cerebro-tasks update ${task.id} --status in_progress).`
  );
}
