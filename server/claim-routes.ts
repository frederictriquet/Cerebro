import type { Task } from '../shared/types.ts';
import { claimTasks } from './backlog-ops.ts';
import { asRecord } from './util.ts';
import { error } from './routes-util.ts';
import { typeIntoSession } from './session-input.ts';
import { insertSessionTask } from './session-tasks.ts';
import type { RouteContext } from './route-context.ts';

// Rattachement depuis l'interface ; celui de l'agent (`cerebro-backlog --claim`) est dans backlog-routes.ts et les
// règles communes dans `claimTasks` (backlog-ops.ts).
export function registerClaimRoutes(ctx: RouteContext): void {
  const { app, db, sessions, broadcast, requireSession } = ctx;

  // Depuis l'interface : boutons « Rattacher » du backlog et de la vue session. L'agent l'ignorerait : chaque
  // tâche devient une sous-tâche de la session (rappel qui survit à une compaction) et un message tapé dans
  // son terminal lui en donne le texte. Une session arrêtée ne reprendrait pas la tâche (« Traiter » ou
  // « Relancer » s'en chargent) ; une session qui attend une réponse ou une autorisation recevrait le message
  // dans son dialogue, où Entrée validerait le choix affiché.
  app.post<{ Params: { id: string } }>('/api/sessions/:id/claim', async (request, reply) => {
    const session = requireSession(request, reply);
    if (session === null) return reply;
    if (session.status === 'exited')
      return error(reply, 409, 'Session arrêtée : reprenez-la avant de lui confier une tâche');
    if (session.status === 'waiting')
      return error(
        reply,
        409,
        'La session attend votre réponse ou une autorisation : traitez-la avant de lui confier une tâche',
      );
    const result = claimTasks(ctx, session, asRecord(request.body)?.ids);
    if (!result.ok) return error(reply, result.status, result.message);
    const { claimed, already } = result.value;
    let notified = true;
    for (const task of claimed) {
      insertSessionTask(db, session.id, {
        title: taskTitle(task.text).slice(0, 500),
        note: `Tâche du backlog ${task.id} : ${closing(task.id)}`,
      });
      notified = (await typeIntoSession(sessions, session.id, claimMessage(task))) && notified;
    }
    const updated = db.getSession(session.id);
    if (updated !== null && claimed.length > 0) broadcast({ type: 'session', session: updated });
    return reply.send({ claimed, already, notified });
  });
}

/** [SPEC-MCP-1] How the session closes the task: the MCP tool, then the command for a session started without it. */
const closing = (id: string): string =>
  `une fois terminée et vérifiée, à clore par \`cerebro_backlog\` avec \`action: "done"\` et \`id: "${id}"\` ` +
  `(sans cet outil : cerebro-backlog --done ${id}).`;

function taskTitle(text: string): string {
  return (
    text
      .split('\n')
      .find((line) => line.trim() !== '')
      ?.trim() ?? text.trim()
  );
}

// Tapé dans le terminal : une seule ligne, un retour à la ligne enverrait le message en plusieurs morceaux.
export function claimMessage(task: Pick<Task, 'id' | 'text'>): string {
  const text = task.text.trim().replace(/\s*\n+\s*/g, ' · ');
  return (
    `[Cerebro] Tâche du backlog confiée à cette session (id ${task.id}) : « ${text} ». ` +
    `Traite-la après ton travail en cours ; ${closing(task.id)} Elle figure aussi dans tes sous-tâches.`
  );
}
