import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type WebSocket from 'ws';
import { AutoPush } from './auto-push.ts';
import { attachDevRestartChannel } from './dev-restart.ts';
import { AutoFetch } from './git-fetch.ts';
import { entrustEpic } from './epic-entrust.ts';
import { EpicRunner } from './epic-runner.ts';
import { CommandExecutor } from './commands.ts';
import { registerWorktreeRoutes } from './worktree-routes.ts';
import { automaticCommitContexts, registerAutomaticCommitRoutes } from './automatic-commit-routes.ts';
import { registerPersonaRoutes } from './persona-routes.ts';
import { registerExtensionRoutes } from './extension-routes.ts';
import { registerCouncilRoutes } from './council-routes.ts';
import type { Catalog } from './catalog.ts';
import { BIND_TOKEN, ensureDataDirs, HOST, PORT, ROOT } from './config.ts';
import { CerebroDatabase } from './db.ts';
import { installGeminiHook, installGrokHook } from './hooks.ts';
import { OwnerCalls } from './owner-calls.ts';
import { buildPipeline } from './pipeline.ts';
import { PeerSync } from './peers.ts';
import { workspaceFor } from './provenance.ts';
import { secretMatches } from './secret-compare.ts';
import { startHeartbeat } from './ws-heartbeat.ts';
import { originAllowed } from './origin.ts';
import { LOGGER_OPTIONS } from './log-redaction.ts';
import { onProcessReadingFailure, processReadingFailure } from './proc.ts';
import { createServices } from './services.ts';
import { assertLoopbackPortFree } from './ports.ts';
import { registerRemoteGateway } from './remotes.ts';
import { SessionManager, type SessionEvent } from './sessions.ts';
import { registerSessionTaskRoutes } from './session-tasks.ts';
import { notifyAnalysisQuestions } from './decision-notifications.ts';
import { notifyTopicProposals } from './topic-notifications.ts';
import { SlackNotifier } from './slack.ts';
import { registerVscodeRelay, VscodeServer } from './vscode.ts';
import { NEWS_TYPED_MAX } from '../shared/topic-news.ts';
import type { Session, Task } from '../shared/types.ts';
import { asRecord } from './util.ts';
import { error } from './routes-util.ts';
import { createRouteContext, sendSocket } from './route-context.ts';
import { registerProjectRoutes } from './project-routes.ts';
import { registerSessionRoutes } from './session-routes.ts';
import { registerAnalysisRoutes } from './analysis-routes.ts';
import { AgendaReminders, ReminderSettingsStore, type AgendaRemindersOptions } from './agenda-reminders.ts';
import { registerAgendaRoutes } from './agenda-routes.ts';
import { CalendarFeed } from './calendar.ts';
import { CALENDAR_ICS_URL, loadRemotes, MACHINE_NAME, SLACK_WATCH_ENABLED } from './config.ts';
import { registerQuotaProposalRoutes } from './quota-proposal-routes.ts';
import { QuotaProposals, type QuotaProposalsOptions } from './quota-proposals.ts';
import { registerSchedulerRoutes } from './scheduler-routes.ts';
import { SchedulerSettingsStore } from './scheduler-settings.ts';
import { registerExecutionRoutes } from './execution-routes.ts';
import { registerPipelineRoutes } from './pipeline-routes.ts';
import { typeIntoSession } from './session-input.ts';
import { ConflictSessions } from './conflict-sessions.ts';
import { Scheduler, type SchedulerOptions } from './scheduler.ts';
import { TaskWorkspaces } from './task-workspaces.ts';
import { TaskAnalyzer, type AnalyzerOptions } from './task-analysis.ts';
import { QuestionExplainer } from './question-details.ts';
import { registerTaskRoutes } from './task-routes.ts';
import { registerEpicRoutes } from './epic-routes.ts';
import { registerBacklogRoutes } from './backlog-routes.ts';
import { registerBugReportRoutes } from './bug-report-routes.ts';
import type { BugReportOptions } from './bug-reports.ts';
import { registerClaimRoutes } from './claim-routes.ts';
import { registerDelegationRoutes } from './delegation-routes.ts';
import { registerGlobalBacklogRoutes } from './global-backlog-routes.ts';
import { registerHookRoutes } from './hook-routes.ts';
import { registerCerebroMcp } from './cerebro-mcp.ts';
import { PipelineWatcher } from './pipeline-watches.ts';
import { TopicCollector } from './topic-collector.ts';
import { registerTopicRoutes } from './topic-routes.ts';
import { TopicClassifier, type ClassifierOptions } from './topic-classifier.ts';
import { restoreTopicWatches, syncSlackWatches } from './topic-watches.ts';
import { TopicSettingsStore } from './topic-settings.ts';
import { TopicStore } from './topic-store.ts';
import { registerSystemRoutes } from './system-routes.ts';
import { registerTranscriptRoutes } from './transcript-routes.ts';
import { registerWeeklyMetricsRoutes } from './weekly-metrics.ts';

const HISTORY_RETENTION_MS = 30 * 86_400_000;

// Préfixes des routes d'agent authentifiées par le jeton de session (`x-cerebro-token`), exemptées du jeton de liaison.
export const SESSION_TOKEN_ROUTE_PREFIXES = [
  '/api/hook/',
  '/api/notify/',
  '/api/session-tasks/',
  '/api/session-usage/',
  '/api/slack-watch/',
  '/api/pipeline-watch/',
  '/api/backlog/',
  '/api/topic-session/',
  '/api/mcp/',
] as const;

export function sessionTokenRoute(path: string): boolean {
  return SESSION_TOKEN_ROUTE_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function tokenMatches(candidate: string | undefined): boolean {
  return secretMatches(BIND_TOKEN, candidate);
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

// Cookie persistant (un an) : le jeton ne se ressaisit pas à chaque redémarrage du navigateur.
function tokenCookie(request: FastifyRequest): string {
  const secure = request.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `cerebro_token=${encodeURIComponent(BIND_TOKEN ?? '')}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000${secure}`;
}

function bearerToken(header: string | undefined): string | undefined {
  const match = /^Bearer\s+(.+)$/i.exec(header ?? '');
  return match?.[1];
}

function requestQueryToken(query: unknown): string | undefined {
  const record = asRecord(query);
  return typeof record?.token === 'string' ? record.token : undefined;
}

/**
 * `catalog`: model lists to start from (fallback lists by default).
 * `refreshCatalog`: discover the installed CLIs' models now and hourly, until the server closes.
 * `analyzer`: analyze the tasks as they are created or changed ([SPEC-PL-2]), with these dependencies (`{}`: the real
 * ones). Absent, nothing listens to the tasks and no analysis starts: the tests build the server that way.
 * `classifier`: classify the items of the topics in batches ([SPEC-TP-3]), with these dependencies (`{}`: the real
 * ones). Absent, no batch starts and nothing is archived by itself: the tests build the server that way.
 * `scheduler`: start the tasks that are ready, every second ([SPEC-PL-6]). Absent, only « Lancer » starts a task.
 * `quotaProposals`: propose another Claude account at the quota cap, looked at every five seconds ([SPEC-PL-19]), with these
 * dependencies (`{}`: the real ones). Absent, nothing is proposed: the tests build the server that way.
 * `calendar`: the feed of meetings; absent, the one of CEREBRO_CALENDAR_ICS_URL.
 * `reminders`: send the meeting reminders in Slack, every ten seconds ([SPEC-AG-4]), with these dependencies (`{}`: the
 * real ones). Absent, nothing is sent by itself: the tests build the server that way.
 * `now`: the clock of the agenda routes ([SPEC-AG-7]); absent, the system clock.
 * `bugReports`: the folder compared with those of the projects ([SPEC-BR-6]); absent, the one of the server.
 */
export async function buildServer(
  options: {
    catalog?: Catalog;
    refreshCatalog?: boolean;
    autoFetch?: boolean;
    analyzer?: AnalyzerOptions;
    classifier?: ClassifierOptions;
    scheduler?: Partial<SchedulerOptions>;
    quotaProposals?: Partial<QuotaProposalsOptions>;
    calendar?: CalendarFeed;
    reminders?: Partial<AgendaRemindersOptions>;
    now?: () => number;
    bugReports?: BugReportOptions;
  } = {},
): Promise<FastifyInstance> {
  ensureDataDirs();
  const app = Fastify({ logger: LOGGER_OPTIONS, forceCloseConnections: true });
  const db = new CerebroDatabase();
  const services = createServices(db, options.catalog);
  const { catalog, epicWorkspaces, git, pulls, pushes, reviews, sessionGit } = services;
  if (options.refreshCatalog) {
    const stopRefresh = catalog.startRefresh();
    app.addHook('onClose', async () => stopRefresh());
  }
  const sessions = new SessionManager(db, services);
  const commands = new CommandExecutor(db, services.gate);
  const interruptedRuns = commands.initialize();
  const eventSockets = new Set<WebSocket>();
  const eventHeartbeat = startHeartbeat();
  const broadcast = (event: unknown): void => {
    // A task leaves the server with its triage ([SPEC-PL-1]), whoever broadcasts it.
    const record = asRecord(event);
    const task = record?.type === 'task' ? (record.task as Task | undefined) : undefined;
    const sent = task === undefined ? event : { ...record, task: db.withTriage([task])[0] };
    for (const socket of eventSockets) sendSocket(socket, sent);
    if (record?.type === 'pipeline' || record?.type === 'task') ownerCalls?.changed();
  };
  // [SPEC-PL-3] Set once the scheduler, whose Pipeline it reads, is there.
  let ownerCalls: OwnerCalls | null = null;
  // [SPEC-UI-1] The status bar says when `ps` cannot be read: the sessions then look dead without any visible cause.
  const stopProcFailure = onProcessReadingFailure((failure) => broadcast({ type: 'proc-failure', failure }));
  const peers = new PeerSync(db, () => broadcast({ type: 'peers' }));
  const notifier = new SlackNotifier(sessions, db, peers, () => broadcast({ type: 'slack-watches' }));
  // [SPEC-TP-2] What the server observes is stored as items of the topics, before any classification.
  const topicStore = new TopicStore(db);
  const topicSettings = new TopicSettingsStore();
  const topicCollector = new TopicCollector(db, topicStore, {
    settings: () => topicSettings.read().settings,
    onChange: () => broadcast({ type: 'topics' }),
    log: (cause, message) => app.log.error(cause, message),
  });
  notifier.setTopicCollector(topicCollector);
  // [SPEC-PL-5] The caps of the machine. The scheduler, the analysis of the tasks and the batches of the topics obey the
  // same quota cap, read again from the file each time they look at it.
  const schedulerSettings = new SchedulerSettingsStore();
  const quotaCapPercent = (): number => schedulerSettings.read().settings.quotaPercent;
  // [SPEC-TP-3] Classifies what waits, proposes topics, keeps the machine tidy. Absent, nothing runs: the tests build the
  // server that way.
  const topicClassifier =
    options.classifier === undefined
      ? null
      : new TopicClassifier(db, topicStore, topicSettings, {
          onChange: () => broadcast({ type: 'topics' }),
          onProposals: notifyTopicProposals(topicStore, notifier, (cause) => topicCollector.fail('proposal', cause)),
          onArchived: (topic) => syncSlackWatches(notifier, topic),
          collectFiles: () => topicCollector.collectFiles(),
          quotaCapPercent,
          log: (cause, message) => app.log.error(cause, message),
          ...options.classifier,
        });
  if (SLACK_WATCH_ENABLED) restoreTopicWatches(notifier, topicStore, (cause) => topicCollector.fail('slack', cause));
  db.onTaskChange((change) => topicCollector.taskChanged(change));
  sessions.setLaunchPromptListener((session, prompt, user) => topicCollector.launchPrompt(session, prompt, user));
  const pipelines = new PipelineWatcher(
    db,
    sessions,
    {
      modes: (sessionId) => notifier.pipelineDeliveries(sessionId),
      post: (sessionId, mode, text) => notifier.postPipelineMessage(sessionId, mode, text),
    },
    {
      onChange: () => broadcast({ type: 'pipeline-watches' }),
      onEnded: (ended) => topicCollector.pipelineEnded(ended),
    },
  );
  pipelines.start();
  const vscode = new VscodeServer();
  // Au-delà de 30 jours, résultats d’opérations et runs terminés ne servent plus : la purge borne les tables.
  const purgeHistory = (): void => {
    const before = Date.now() - HISTORY_RETENTION_MS;
    try {
      notifier.operations.purge(before);
      commands.purge(before);
    } catch (cause) {
      app.log.error(cause, 'Purge de l’historique impossible');
    }
  };
  purgeHistory();
  const purgeTimer = setInterval(purgeHistory, 86_400_000);
  purgeTimer.unref();

  // [SPEC-DEV-5] ~/.grok/hooks/cerebro.json and ~/.gemini/config/plugins/cerebro/ are shared by every instance of the
  // machine: an instance that must not rewrite them (the refonte test instance) defines CEREBRO_SKIP_AGENT_HOOKS,
  // whatever its value. Read here, not at import, so a test can switch it between two builds.
  if (process.env.CEREBRO_SKIP_AGENT_HOOKS === undefined) {
    installGrokHook();
    installGeminiHook();
  }
  await sessions.initialize();
  await app.register(fastifyWebsocket);

  app.addHook('onRequest', async (request, reply) => {
    const queryToken = requestQueryToken(request.query);
    const explicitToken = tokenMatches(queryToken) || tokenMatches(bearerToken(request.headers.authorization));
    if (!originAllowed(request, explicitToken)) return error(reply, 403, 'Origine refusée');
    const path = request.url.split('?', 1)[0];
    if (BIND_TOKEN !== undefined && path === '/' && tokenMatches(queryToken)) {
      reply.header('set-cookie', tokenCookie(request));
    }

    const protectedRoute =
      (path.startsWith('/api/') && path !== '/api/auth' && !sessionTokenRoute(path)) ||
      path.startsWith('/ws/') ||
      path.startsWith('/m/') ||
      path === '/vscode' ||
      path.startsWith('/vscode/');
    if (BIND_TOKEN === undefined || !protectedRoute) return;
    const authorized = explicitToken || tokenMatches(cookieValue(request.headers.cookie, 'cerebro_token'));
    if (!authorized) return error(reply, 401, 'Token requis');
  });

  // Échange du jeton contre le cookie via /api : passe aussi par le proxy de Vite en dev,
  // contrairement à `/?token=`, servi par Vite.
  app.post('/api/auth', async (request, reply) => {
    if (BIND_TOKEN === undefined) return reply.code(204).send();
    const token = asRecord(request.body)?.token;
    if (typeof token !== 'string' || !tokenMatches(token)) return error(reply, 401, 'Jeton invalide');
    return reply.header('set-cookie', tokenCookie(request)).code(204).send();
  });

  registerRemoteGateway(app, peers);
  registerVscodeRelay(app, vscode);

  let detachDevRestart: () => void = () => {};
  app.addHook('onClose', async () => {
    detachDevRestart();
    await analyzer?.stop();
    await explainer?.stop();
    await topicClassifier?.stop();
    await quotaProposals.stop();
    await ownerCalls?.stop();
    await scheduler.stop();
    clearInterval(purgeTimer);
    stopProcFailure();
    eventHeartbeat.stop();
    peers.stop();
    notifier.stop();
    pipelines.stop();
    unsubscribePush();
    unsubscribePull();
    autoPush.stop();
    await autoFetch.stop();
    await vscode.stop();
    await automaticCommits.shutdown();
    await pushes.shutdown();
    await pulls.shutdown();
    await councils.shutdown();
    await worktrees.shutdown();
    await epicRunner.shutdown();
    await commands.shutdown();
    await sessions.shutdown();
    db.close();
  });

  const worktrees = registerWorktreeRoutes(app, db, services);
  const automaticCommits = registerAutomaticCommitRoutes(app, db, worktrees, services);
  detachDevRestart = attachDevRestartChannel(process, {
    isBusy: () => services.gate.busy || pushes.busy || pulls.busy || automaticCommits.busyCritical,
    waitForIdle: async () => {
      await Promise.all([
        services.gate.waitForIdle(),
        pushes.shutdown(),
        pulls.shutdown(),
        automaticCommits.waitForCritical(),
      ]);
    },
  });
  registerPersonaRoutes(app, db);
  const councils = registerCouncilRoutes(app, db, catalog);
  sessions.withProjectDeletion = (id, remove) => councils.withProjectDeletion(id, remove);
  councils.onComplete = (run) => {
    const id = `council:${run.id}`;
    notifier.operations.record({
      id,
      projectId: run.projectId,
      sessionId: null,
      kind: 'council',
      ok: run.status === 'succeeded',
      summary: run.synthesis?.recommendation ?? `${run.status} : ${run.error ?? 'aucune synthèse'}`,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt ?? Date.now(),
    });
    // A run recorded with origin 'slack' (a `council:` command, removed by [SPEC-SL-2]) has no request thread left to
    // answer in: its result is only marked seen, as before.
    if (run.origin === 'slack') notifier.operations.seen(id);
  };
  automaticCommits.onComplete = (operation) => {
    if (operation.projectId)
      notifier.operations.record({
        id: `auto-commit:${operation.id}`,
        projectId: operation.projectId,
        sessionId: operation.sessionId,
        kind: 'commit',
        ok: operation.status === 'succeeded',
        summary:
          [
            ...operation.commits.map((commit) => `${commit.hash} ${commit.title}`),
            operation.commits.length && operation.overridden.length
              ? `Inclus malgré un secret détecté (dérogation) : ${operation.overridden.join(', ')}`
              : '',
            operation.error ?? '',
            operation.pushOperation ? `Push : ${operation.pushOperation.status}` : '',
          ]
            .filter(Boolean)
            .join(' ; ') || 'Aucun changement à commiter.',
        startedAt: operation.startedAt,
        finishedAt: operation.finishedAt ?? Date.now(),
      });
  };
  const epicRunner = new EpicRunner(db, sessions, commands, broadcast, epicWorkspaces, topicCollector);
  epicRunner.onResult = (run) => {
    notifier.operations.record({
      id: `epic:${run.id}:${run.status}`,
      projectId: run.projectId,
      sessionId: run.sessionId,
      kind: 'epic',
      ok: run.status === 'succeeded',
      summary:
        run.status === 'succeeded'
          ? 'Toutes les étapes ont satisfait leur critère de clôture.'
          : `${run.status} : ${run.error ?? 'progression arrêtée'}`,
      startedAt: run.startedAt,
      finishedAt: run.updatedAt,
    });
    // Copies held back while the epic ran become eligible once it ends.
    if (run.status !== 'blocked') void worktrees.resumeAutomaticCleanup(run.projectId);
  };
  const unsubscribePush = pushes.onComplete((path, operation) => {
    if (operation.status === 'succeeded') broadcast({ type: 'git-sync' });
    if (automaticCommits.list().some((commit) => commit.pushOperation?.id === operation.id)) return;
    let project = db.listProjects().find((p) => resolve(p.path) === resolve(path));
    let source: Session | undefined;
    if (!project) {
      source = db.listSessions().find((s) => workspaceFor(db, s.id)?.root === path);
      if (source) project = db.getProject(source.projectId) ?? undefined;
    }
    if (!project) return;
    const pushNote = operation.resolvedFiles?.length
      ? ` (rebase auto, conflits résolus : ${operation.resolvedFiles.join(', ')})`
      : operation.rebasedFrom
        ? ' (après rebase auto)'
        : '';
    notifier.operations.record({
      id: operation.id,
      projectId: project.id,
      sessionId: source?.id ?? null,
      kind: 'push',
      ok: operation.status === 'succeeded',
      summary: operation.error ?? `${operation.remotes.map((r) => `${r.remote} : ${r.status}`).join(' ; ')}${pushNote}`,
      startedAt: operation.startedAt,
      finishedAt: operation.finishedAt ?? Date.now(),
    });
  });
  const unsubscribePull = pulls.onComplete((path, operation) => {
    if (operation.status === 'succeeded') broadcast({ type: 'git-sync' });
    const project = db.listProjects().find((p) => resolve(p.path) === resolve(path));
    if (!project) return;
    const pullNote = operation.resolvedFiles?.length
      ? `, rebase et conflits résolus (${operation.resolvedFiles.join(', ')})`
      : operation.rebased
        ? ', rebase auto'
        : '';
    const updated =
      operation.beforeHead && operation.afterHead && operation.beforeHead !== operation.afterHead
        ? `${operation.branch ?? 'HEAD'} mis à jour (${operation.beforeHead.slice(0, 8)} → ${operation.afterHead.slice(0, 8)}${pullNote})`
        : `${operation.branch ?? 'HEAD'} déjà à jour`;
    notifier.operations.record({
      id: operation.id,
      projectId: project.id,
      sessionId: null,
      kind: 'pull',
      ok: operation.status === 'succeeded',
      summary: operation.error ?? updated,
      startedAt: operation.startedAt,
      finishedAt: operation.finishedAt ?? Date.now(),
    });
  });
  const autoPush = new AutoPush(db, pushes, (path) =>
    automaticCommits.list().some((commit) => commit.status === 'running' && resolve(commit.path) === resolve(path)),
  );
  autoPush.start();
  const autoFetch = new AutoFetch(db, pulls, pushes, () => broadcast({ type: 'git-sync' }));
  autoFetch.start({ immediate: options.autoFetch ?? options.refreshCatalog ?? false });
  epicRunner.initialize();
  const analysisChanged = (taskId: string): void => {
    const task = db.getTask(taskId);
    if (task !== null) broadcast({ type: 'task', task });
    broadcast({ type: 'pipeline' });
  };
  const explainer =
    options.analyzer === undefined
      ? null
      : new QuestionExplainer(db, {
          onChange: analysisChanged,
          log: (cause, message) => app.log.error(cause, message),
          ...options.analyzer,
        });
  explainer?.start();
  const analyzer =
    options.analyzer === undefined
      ? null
      : new TaskAnalyzer(db, {
          // The task leaves with its triage: the list, the cards and the inspector show the state of its analysis.
          onChange: analysisChanged,
          onQuestions: notifyAnalysisQuestions(
            db,
            notifier,
            () => broadcast({ type: 'pipeline' }),
            (cause, message) => app.log.error(cause, message),
          ),
          quotaCapPercent,
          log: (cause, message) => app.log.error(cause, message),
          ...options.analyzer,
        });
  analyzer?.start();
  topicClassifier?.start();
  const calendar =
    options.calendar ?? new CalendarFeed(CALENDAR_ICS_URL, { onError: (message) => app.log.warn(message) });
  const reminders = new AgendaReminders(db, new ReminderSettingsStore(), calendar, {
    send: (text) => notifier.agendaMessage(text),
    slackConfigured: () => notifier.status().enabled,
    otherMachines: () => loadRemotes().length,
    machineName: MACHINE_NAME,
    ...(options.now === undefined ? {} : { now: options.now }),
    log: (cause, message) => app.log.error(cause, message),
    ...options.reminders,
  });
  if (options.reminders !== undefined) reminders.start();
  app.addHook('onClose', async () => reminders.stop());
  const conflictSessions = new ConflictSessions(db, catalog, sessions, worktrees);
  const scheduler = new Scheduler(
    db,
    schedulerSettings,
    new TaskWorkspaces(worktrees, automaticCommits, automaticCommitContexts(db, worktrees, services)),
    {
      createSession: (project, overrides, createOptions) => sessions.create(project, overrides, createOptions),
      topics: topicCollector,
      kill: (sessionId) => sessions.kill(sessionId),
      alert: (sessionId, reason) => sessions.alertAttention(sessionId, reason),
      type: (sessionId, text) => typeIntoSession(sessions, sessionId, text),
      deleteSession: (sessionId) => sessions.delete(sessionId, { withTask: true }),
      resolveConflicts: async (taskId) => {
        const copy = worktrees.taskCopy(taskId);
        if (copy === null) throw new Error('La copie de la tâche est introuvable.');
        return (await conflictSessions.launch(copy.id)).id;
      },
      onChange: (taskId) => {
        const task = db.getTask(taskId);
        if (task !== null) broadcast({ type: 'task', task: db.withTriage([task])[0]! });
        broadcast({ type: 'pipeline' });
      },
      resume: (sessionId) => sessions.resume(sessionId),
      entrust: (epicId, sessionId) => entrustEpic(context, epicId, sessionId),
      startCommand: (taskId) => commands.start(taskId),
      epicRuns: (epicId) => epicRunner.list(epicId),
      commandRuns: (taskId) => commands.listRuns(taskId),
      onAgendaChange: () => broadcast({ type: 'agenda' }),
      notify: (text) => reminders.notice(text),
      log: (cause, message) => app.log.error(cause, message),
      ...options.scheduler,
    },
  );
  worktrees.runWork = (taskId, copyId) =>
    scheduler.execution.workOf(taskId) ?? (copyId === null ? null : conflictSessions.workOf(copyId));
  scheduler.recover();
  if (options.scheduler !== undefined) {
    scheduler.start();
    ownerCalls = new OwnerCalls(db, {
      view: () => buildPipeline(db, scheduler, null),
      onCall: (call) => broadcast({ type: 'owner-call', call }),
      log: (cause, message) => app.log.error(cause, message),
    });
    ownerCalls.start();
  }
  const quotaProposals = new QuotaProposals(db, {
    quotaCapPercent,
    queue: async () => (await scheduler.plan()).items,
    onChange: (proposals) => broadcast({ type: 'quota-proposals', proposals }),
    log: (cause, message) => app.log.error(cause, message),
    ...options.quotaProposals,
  });
  if (options.quotaProposals !== undefined) quotaProposals.start();
  sessions.onPromptTyped = (id) => scheduler.execution.answeredByHand(id);
  // [SPEC-TP-5] Claude gets the news through its hook; the other agents, in front of what Cerebro types.
  sessions.promptNews = (id, max = NEWS_TYPED_MAX) =>
    db.getSession(id)?.agent === 'claude' ? null : topicCollector.readNews(id, max);
  sessions.onSessionReleased = (id, root) => {
    void worktrees.releaseSession(id, root);
  };
  sessions.onProjectResumed = () => {
    autoFetch.poke();
    broadcast({ type: 'git-sync' });
  };
  worktrees.onSessionsChanged = (ids) => {
    for (const id of ids) {
      const session = db.getSession(id);
      if (session) broadcast({ type: 'session', session });
    }
  };
  // Copies whose conversation ended while the server was down, or before automatic cleanup existed.
  void worktrees.resumeAutomaticCleanup();
  commands.onChange = (run) => {
    epicRunner.commandChanged(run);
    epicRunner.poke();
    const task = db.getTask(run.taskId);
    if (task && run.finishedAt !== null)
      notifier.operations.record({
        id: run.id,
        projectId: task.projectId,
        sessionId: null,
        kind: 'command',
        ok: run.status === 'succeeded',
        summary: `${run.command.name} : ${run.status}, code ${run.exitCode ?? 'inconnu'}${run.error ? ` ; ${run.error}` : ''} ; clôture du travail distincte.`,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
      });
    if (task) broadcast({ type: 'task', task });
    // Without its output (up to 1 MiB): an open view fetches it through /api/tasks/:id/runs.
    broadcast({ type: 'command-run', run: { ...run, output: undefined } });
  };
  // Runs cut short by the previous shutdown: broadcast and recorded like any other ending.
  for (const run of interruptedRuns) commands.onChange(run);
  // [SPEC-PL-12] The cards and the places taken depend on the state of the sessions: the Pipeline is read again when it
  // changes, those opened by hand included.
  const sessionStates = new Map<string, string>();
  const movesCards = (event: SessionEvent): boolean => {
    if (event.type === 'session-deleted') return sessionStates.delete(event.id);
    if (event.type !== 'session') return false;
    const { id, status } = event.session;
    if (sessionStates.get(id) === status) return false;
    sessionStates.set(id, status);
    return true;
  };
  sessions.onEvent((event) => {
    // Sessions, their copies and project folders all feed the recovery of an epic's folder.
    epicRunner.sessionChanged(event);
    epicRunner.poke();
    if (event.type === 'turn-complete') {
      topicCollector.turnEnded(event.id, event.message);
      return;
    }
    broadcast(event);
    if (movesCards(event)) broadcast({ type: 'pipeline' });
  });

  const context = createRouteContext({
    app,
    db,
    sessions,
    commands,
    notifier,
    pipelines,
    peers,
    vscode,
    epicRunner,
    scheduler,
    worktrees,
    conflictSessions,
    catalog,
    git,
    pushes,
    pulls,
    autoFetch,
    reviews,
    sessionGit,
    epicWorkspaces,
    calendar,
    reminders,
    topics: topicCollector,
    topicStore,
    topicSettings,
    topicClassifier,
    broadcast,
  });
  registerTopicRoutes(context);
  registerSessionTaskRoutes(app, db, context.sessionTokenValid, (sessionId) => {
    const session = db.getSession(sessionId);
    if (session !== null) broadcast({ type: 'session', session });
  });
  registerTranscriptRoutes(app);
  registerWeeklyMetricsRoutes(app);
  registerSystemRoutes(context);
  registerExtensionRoutes(context);
  registerProjectRoutes(context);
  registerSessionRoutes(context);
  registerBugReportRoutes(context, options.bugReports);
  registerTaskRoutes(context);
  registerEpicRoutes(context);
  registerBacklogRoutes(context);
  registerGlobalBacklogRoutes(context);
  registerDelegationRoutes(context);
  registerClaimRoutes(context);
  registerAnalysisRoutes(context, () => analyzer?.poke(), scheduler, explainer);
  registerSchedulerRoutes(context, schedulerSettings, () => scheduler.poke());
  registerQuotaProposalRoutes(context, quotaProposals, scheduler);
  registerExecutionRoutes(context);
  registerPipelineRoutes(context);
  registerAgendaRoutes(context, options.now);
  registerHookRoutes(context);
  registerCerebroMcp(context);

  app.get('/ws/events', { websocket: true }, (socket) => {
    eventSockets.add(socket);
    eventHeartbeat.watch(socket);
    sendSocket(socket, {
      type: 'snapshot',
      projects: db.listProjects(),
      sessions: db.listSessions(),
      tasks: db.withTriage(db.listTasks()),
      epics: db.listEpics(),
      extensions: db.listExtensions(),
      // Annonce les événements epic-run et command-run : sans ce champ (instance antérieure), l'UI les relit périodiquement.
      runEvents: true,
    });
    // After the snapshot: a page that connects while `ps` fails is told at once; the interface forgets it at each connection.
    const procFailure = processReadingFailure();
    if (procFailure !== null) sendSocket(socket, { type: 'proc-failure', failure: procFailure });
    const proposals = quotaProposals.list();
    if (proposals.length > 0) sendSocket(socket, { type: 'quota-proposals', proposals });
    socket.on('close', () => eventSockets.delete(socket));
  });

  const webDist = join(ROOT, 'web', 'dist');
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist });
  }
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/') || request.url.startsWith('/ws/') || request.url.startsWith('/m/')) {
      return error(reply, 404, 'Route introuvable');
    }
    if (existsSync(join(webDist, 'index.html')) && 'sendFile' in reply) return reply.sendFile('index.html');
    return error(reply, 404, 'Interface web non construite');
  });

  return app;
}

export async function startServer(): Promise<FastifyInstance> {
  await assertLoopbackPortFree(HOST, PORT, 'Serveur Cerebro');
  const app = await buildServer({
    refreshCatalog: true,
    analyzer: {},
    classifier: {},
    scheduler: {},
    quotaProposals: {},
    reminders: {},
  });
  await app.listen({ host: HOST, port: PORT });
  return app;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startServer()
    .then((app) => {
      let closing = false;
      const shutdown = async (code = 0): Promise<void> => {
        if (closing) return;
        closing = true;
        try {
          await app.close();
          process.exit(code);
        } catch (caught) {
          const message = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught);
          process.stderr.write(`${message}\n`);
          process.exit(1);
        }
      };
      process.once('SIGINT', () => void shutdown());
      process.once('SIGTERM', () => void shutdown());
      // Dernier filet : une promesse rejetée sans gestionnaire est journalisée sans arrêter le serveur ;
      // une exception synchrone laisse un état incertain, le serveur s'arrête alors proprement.
      process.on('unhandledRejection', (reason) => {
        process.stderr.write(
          `${new Date().toISOString()} Promesse rejetée non gérée : ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}\n`,
        );
      });
      process.on('uncaughtException', (caught) => {
        process.stderr.write(
          `${new Date().toISOString()} Exception non gérée, arrêt du serveur : ${caught.stack ?? caught.message}\n`,
        );
        process.exitCode = 1;
        // Une fermeture bloquée ne doit pas laisser un serveur à moitié arrêté.
        setTimeout(() => process.exit(1), 10_000).unref();
        void shutdown(1);
      });
    })
    .catch((caught: unknown) => {
      const message = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught);
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
    });
}
