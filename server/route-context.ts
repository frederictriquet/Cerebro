import { listClaudeAccounts } from './claude-accounts.ts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type WebSocket from 'ws';
import type { ConflictSessions } from './conflict-sessions.ts';
import type { CommandExecutor } from './commands.ts';
import type { AgendaReminders } from './agenda-reminders.ts';
import type { CalendarFeed } from './calendar.ts';
import type { Catalog } from './catalog.ts';
import { CouncilError } from './council-runner.ts';
import { resolveSessionDefaults, SessionProtectionError, type CerebroDatabase } from './db.ts';
import type { EpicRunner } from './epic-runner.ts';
import type { Scheduler } from './scheduler.ts';
import type { EpicWorkspaces } from './epic-workspace.ts';
import { saveReport } from './findings.ts';
import type { PeerSync } from './peers.ts';
import type { PipelineWatcher } from './pipeline-watches.ts';
import type { SessionManager } from './sessions.ts';
import type { SlackNotifier } from './slack.ts';
import type { VscodeServer } from './vscode.ts';
import type { WorktreeManager } from './worktrees.ts';
import type { GitPlanner } from './git-plan.ts';
import type { AutoFetch } from './git-fetch.ts';
import type { GitPulls } from './git-pull.ts';
import type { GitPushes } from './git-push.ts';
import type { Reviews } from './review.ts';
import type { SessionGit } from './session-git.ts';
import {
  isAgent,
  isMode,
  parseClaudeOptions,
  type ClaudeOptions,
  type Epic,
  type Project,
  type Session,
  type SessionDefaults,
  type Task,
} from '../shared/types.ts';
import type { CommitResult } from '../shared/git.ts';
import { asRecord } from './util.ts';
import { parseExtensionIds } from './extension-routes.ts';
import type { TopicCollector } from './topic-collector.ts';
import type { TopicClassifier } from './topic-classifier.ts';
import type { TopicSettingsStore } from './topic-settings.ts';
import type { TopicStore } from './topic-store.ts';
import { error, routeErrors, type Outcome } from './routes-util.ts';

// Erreurs métier connues : session protégée (409), council (son code) ; 500 pour les autres.
export const { orError } = routeErrors((cause) =>
  cause instanceof SessionProtectionError ? 409 : cause instanceof CouncilError ? cause.statusCode : 500,
);
export const badRequest = routeErrors(400);
export const conflict = routeErrors(409);

export function sendSocket(socket: WebSocket, message: unknown): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

export type IdRequest = FastifyRequest<{ Params: { id: string } }>;

// Services du serveur, partagés par les modules de routes.
export interface RouteServices {
  app: FastifyInstance;
  db: CerebroDatabase;
  sessions: SessionManager;
  commands: CommandExecutor;
  notifier: SlackNotifier;
  pipelines: PipelineWatcher;
  peers: PeerSync;
  vscode: VscodeServer;
  epicRunner: EpicRunner;
  scheduler: Scheduler;
  worktrees: WorktreeManager;
  /** The sessions « Conflits · … », launched by their route and by the scheduler. */
  conflictSessions: ConflictSessions;
  catalog: Catalog;
  git: GitPlanner;
  pushes: GitPushes;
  pulls: GitPulls;
  autoFetch: AutoFetch;
  reviews: Reviews;
  sessionGit: SessionGit;
  epicWorkspaces: EpicWorkspaces;
  /** The published calendar of this machine, read every five minutes ([SPEC-AG-1]). */
  calendar: CalendarFeed;
  /** [SPEC-AG-4] The meeting reminders and the notices of the agenda in Slack. */
  reminders: AgendaReminders;
  /** [SPEC-TP-2] Stores what the routes observe (the prompts of the hooks and of the input routes) as topic items. */
  topics: TopicCollector;
  /** [SPEC-TP-9] The store of the topics, read and written by their routes. */
  topicStore: TopicStore;
  /** [SPEC-TP-8] The settings of the machine for the topics (`topics.json`). */
  topicSettings: TopicSettingsStore;
  /** [SPEC-TP-3] The batches; null when the server was built without them (the tests). */
  topicClassifier: TopicClassifier | null;
  broadcast: (event: unknown) => void;
}

export type RouteContext = ReturnType<typeof createRouteContext>;

/**
 * `claudeOptions` of a launch body [SPEC UI web › Vue projet]: absent, ~/.claude settings apply. Claude in Chrome
 * has no tools in code mode, so both checked together are refused.
 */
export function parseClaudeLaunch(
  body: Record<string, unknown> | null,
): { ok: true; value: ClaudeOptions | undefined } | { ok: false; message: string } {
  if (body === null || body.claudeOptions === undefined) return { ok: true, value: undefined };
  const options = parseClaudeOptions(body.claudeOptions);
  if (options === null) return { ok: false, message: 'claudeOptions attend { codeMode: booléen, chrome: booléen }' };
  if (options.codeMode && options.chrome)
    return { ok: false, message: 'Claude in Chrome est indisponible en mode code : décochez l’un des deux.' };
  return { ok: true, value: options };
}

/**
 * [SPEC Comptes Claude › Session] `claudeAccount` of a launch body: absent, chosen automatically; null, the main
 * account; otherwise the name of an account under ~/.claude-accounts.
 */
export function parseClaudeAccount(
  body: Record<string, unknown> | null,
): { ok: true; value: string | null | undefined } | { ok: false; message: string } {
  if (body === null || body.claudeAccount === undefined) return { ok: true, value: undefined };
  const id = body.claudeAccount;
  if (id !== null && typeof id !== 'string')
    return { ok: false, message: 'claudeAccount attend un nom de compte ou null' };
  if (!listClaudeAccounts().some((account) => account.id === id))
    return { ok: false, message: `Compte Claude inconnu : ${String(id)}` };
  return { ok: true, value: id };
}

export function parseSessionDefaults(
  catalog: Catalog,
  defaults: SessionDefaults,
  value: unknown,
): SessionDefaults | null {
  const body = asRecord(value);
  if (
    body === null ||
    ('agent' in body && !isAgent(body.agent)) ||
    ('mode' in body && !isMode(body.mode)) ||
    ('prompt' in body && typeof body.prompt !== 'string')
  )
    return null;
  const resolved = resolveSessionDefaults(defaults, body as Partial<SessionDefaults>);
  const tuning = catalog.parseTuning(resolved.agent, { ...resolved });
  return tuning === null ? null : { ...resolved, ...tuning };
}

export function createRouteContext(services: RouteServices) {
  const { db, sessions, notifier, catalog, broadcast } = services;

  // Préludes des routes `/:id` : rendent l'objet, ou répondent 404 et rendent null (la route rend alors `reply`).
  const found = <T>(value: T | null, reply: FastifyReply, message: string): T | null => {
    if (value === null) error(reply, 404, message);
    return value;
  };
  const requireProject = (request: IdRequest, reply: FastifyReply): Project | null =>
    found(db.getProject(request.params.id), reply, 'Projet introuvable');
  const requireSession = (request: IdRequest, reply: FastifyReply): Session | null =>
    found(db.getSession(request.params.id), reply, 'Session introuvable');
  const requireEpic = (request: IdRequest, reply: FastifyReply): Epic | null =>
    found(db.getEpic(request.params.id), reply, 'Epic introuvable');

  // Routes appelées par les agents : le jeton de la session (en-tête x-cerebro-token) tient lieu d'authentification.
  const sessionTokenValid = (request: IdRequest): boolean => {
    const token = request.headers['x-cerebro-token'];
    return typeof token === 'string' && sessions.tokenMatches(request.params.id, token);
  };
  // The session, or the error reply already sent in its place: the caller returns `reply` as is.
  const tokenSession = (request: IdRequest, reply: FastifyReply): Outcome<Session> => {
    const session = db.getSession(request.params.id);
    if (session === null) return { ok: false, reply: error(reply, 404, 'Session introuvable') };
    if (!sessionTokenValid(request)) return { ok: false, reply: error(reply, 403, 'Token de hook invalide') };
    return { ok: true, value: session };
  };

  const projectTasks = (projectId: string): Task[] => db.listTasks().filter((t) => t.projectId === projectId);

  const broadcastTasks = (ids: Iterable<string>): void => {
    for (const id of ids) {
      const task = db.getTask(id);
      if (task !== null) broadcast({ type: 'task', task });
    }
  };

  // Omitted fields inherit the project's last choices; null resets to the Cerebro default (parseTuning).
  // `claudeOptions` only applies to Claude and is never remembered.
  // `remember` replaces rawBody as the form settings to keep when the prompt embeds generated instructions.
  // The launched prompt is not remembered: only the project's « Nouvelle session » form edits it (PATCH).
  const launchSession = async (
    reply: FastifyReply,
    project: Project,
    rawBody: unknown,
    respond: (session: Session) => unknown,
    validate?: () => Promise<void>,
    { epicId = null, remember, title }: { epicId?: string | null; remember?: unknown; title?: string } = {},
  ): Promise<FastifyReply> => {
    await catalog.ready();
    const defaults = parseSessionDefaults(catalog, project.sessionDefaults, rawBody);
    if (defaults === null) return error(reply, 400, 'Paramètres de session invalides pour cet agent');
    const body = asRecord(rawBody);
    let extensionIds: string[] | undefined;
    if (body !== null && 'extensionIds' in body && body.extensionIds !== undefined) {
      const parsedExtensions = parseExtensionIds(db, body.extensionIds);
      if (!parsedExtensions.ok) return error(reply, 400, parsedExtensions.message);
      extensionIds = parsedExtensions.ids;
    }
    const claude = parseClaudeLaunch(body);
    if (!claude.ok) return error(reply, 400, claude.message);
    const account = parseClaudeAccount(body);
    if (!account.ok) return error(reply, 400, account.message);
    const remembered = remember === undefined ? null : parseSessionDefaults(catalog, project.sessionDefaults, remember);
    try {
      const session = await sessions.create(project, defaults, {
        validate,
        epicId,
        title,
        rememberDefaults: remember === undefined,
        rememberPrompt: false,
        extensionIds,
        claudeOptions: claude.value,
        ...(account.value === undefined ? {} : { claudeAccount: account.value }),
      });
      if (remembered !== null) {
        const { prompt: _prompt, ...settings } = remembered;
        sessions.rememberDefaults(project.id, settings);
      }
      return reply.code(201).send(respond(session));
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Impossible de lancer la session';
      return error(reply, 500, message);
    }
  };

  // Session de review : les consignes de review suivent le prompt saisi au lancement.
  const launchReview = (
    reply: FastifyReply,
    project: Project,
    rawLaunch: unknown,
    instructions: string,
    validate: () => Promise<void>,
  ): Promise<FastifyReply> => {
    const launch = asRecord(rawLaunch) ?? {};
    return launchSession(
      reply,
      project,
      { ...launch, prompt: `${typeof launch.prompt === 'string' ? launch.prompt : ''}\n\n${instructions}` },
      (session) => session,
      validate,
      { remember: launch },
    );
  };

  // Commit lancé depuis l'interface : l'opération est rattachée au plan (snapshotId) et rejoint le journal.
  const recordCommit = (
    result: CommitResult,
    body: unknown,
    projectId: string,
    sessionId: string | null,
    startedAt: number,
  ): void => {
    const id = `commit:${String(asRecord(body)?.snapshotId)}`;
    result.operationId = id;
    notifier.operations.record({
      id,
      projectId,
      sessionId,
      kind: 'commit',
      ok: !result.error,
      summary:
        result.error ??
        [
          ...result.commits.map((c) => `${c.hash} ${c.title}`),
          result.overridden?.length
            ? `Inclus malgré un secret détecté (dérogation) : ${result.overridden.join(', ')}`
            : '',
        ]
          .filter(Boolean)
          .join(' ; '),
      startedAt,
      finishedAt: Date.now(),
    });
  };

  const publishFindings = (sessionId: string, raw: unknown) => {
    const before = db.getSession(sessionId)?.pendingFindings ?? 0;
    const report = saveReport(db, sessionId, raw);
    const session = db.getSession(sessionId);
    if (session) broadcast({ type: session.pendingFindings > before ? 'findings-available' : 'session', session });
    return report;
  };

  return {
    ...services,
    found,
    requireProject,
    requireSession,
    requireEpic,
    sessionTokenValid,
    tokenSession,
    projectTasks,
    broadcastTasks,
    launchSession,
    launchReview,
    recordCommit,
    publishFindings,
  };
}
