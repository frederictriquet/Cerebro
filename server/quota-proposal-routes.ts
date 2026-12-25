import type { Session } from '../shared/types.ts';
import type { QuotaProposal } from '../shared/quota-proposals.ts';
import { workspaceFor } from './provenance.ts';
import type { QuotaProposals } from './quota-proposals.ts';
import type { RouteContext } from './route-context.ts';
import { error } from './routes-util.ts';
import type { Scheduler } from './scheduler.ts';
import { errorMessage } from './util.ts';

const TITLE_MAX = 120;

/** « Refonte du panier · claude 2 »: the title of the first session, then the account of the new one. */
function titleOn(title: string, { from, to }: QuotaProposal): string {
  const left = ` · ${from.name}`;
  const base = title.endsWith(left) ? title.slice(0, -left.length) : title;
  const suffix = ` · ${to.name}`;
  return `${base.slice(0, TITLE_MAX - suffix.length)}${suffix}`;
}

/** [SPEC-PL-19] The click on a proposal: `POST /api/quota-proposals/:id/open` opens its session and answers with it. */
export function registerQuotaProposalRoutes(
  context: RouteContext,
  proposals: QuotaProposals,
  scheduler: Scheduler,
): void {
  const { app, db, sessions } = context;
  const opening = new Set<string>();

  /** A new session next to the first one: same folder and same settings, nothing sent, on the account proposed. */
  const openBeside = async (proposal: QuotaProposal & { kind: 'session' }): Promise<Session> => {
    const origin = db.getSession(proposal.sessionId);
    const project = origin === null ? null : db.getProject(origin.projectId);
    if (origin === null || project === null) throw new Error('Session ou projet introuvable');
    const folder = workspaceFor(db, origin.id);
    return sessions.create(
      project,
      { agent: origin.agent, mode: origin.mode, model: origin.model, effort: origin.effort, prompt: '' },
      {
        rememberDefaults: false,
        title: titleOn(origin.title, proposal),
        extensionIds: origin.extensionIds,
        claudeAccount: proposal.to.id,
        ...(origin.claudeOptions === null ? {} : { claudeOptions: origin.claudeOptions }),
        ...(folder === null ? {} : { workspace: { mode: folder.mode, path: folder.path } }),
      },
    );
  };

  /** The sub-task held by the quota starts as with « Lancer », its task moved to the account proposed. */
  const launchHeld = async (proposal: QuotaProposal & { kind: 'task' }): Promise<Session> => {
    const launch = await scheduler.launch(proposal.taskId, false, proposal.to.id);
    const session = launch.sessionId === null ? null : db.getSession(launch.sessionId);
    if (session === null) throw new Error(launch.reason ?? 'La session de la sous-tâche est introuvable');
    return session;
  };

  app.post<{ Params: { id: string } }>('/api/quota-proposals/:id/open', async (request, reply) => {
    const { id } = request.params;
    // Before the list: the sub-task under launch leaves the queue, and its proposal with it.
    if (opening.has(id)) return error(reply, 409, 'La session de cette proposition est déjà en cours de lancement.');
    const proposal = proposals.list().find((candidate) => candidate.id === id);
    if (proposal === undefined)
      return error(reply, 409, 'Cette proposition n’est plus d’actualité : le quota, la session ou la tâche a changé.');
    opening.add(id);
    try {
      const session = await (proposal.kind === 'session' ? openBeside(proposal) : launchHeld(proposal));
      proposals.settle(id);
      return await reply.code(201).send(session);
    } catch (cause) {
      return error(reply, 500, errorMessage(cause));
    } finally {
      opening.delete(id);
    }
  });
}
