import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLatest } from './use-latest.ts';
import {
  ApiError,
  api,
  apiParsed,
  apiPath,
  createExtension as apiCreateExtension,
  deleteExtension as apiDeleteExtension,
  listExtensions as apiListExtensions,
  updateExtension as apiUpdateExtension,
  wsUrl,
} from './api.ts';
import {
  armNotificationPermission,
  playAlert,
  readDesktopNotif,
  readMuted,
  sessionIsWatched,
  showAlertNotification,
  showFindingsNotification,
  showOwnerCallNotification,
  updateAttentionFromSessions,
  writeDesktopNotif,
  writeMuted,
} from './notify.ts';
import { errorMessage } from './format.ts';
import type { PendingQuestion } from '../../shared/analysis.ts';
import { parsePendingQuestions } from '../../shared/task-decision.ts';
import { lastKnownData, rememberData, sortSessions, upsertById, upsertSession } from './machine-data.ts';
import { usePolling } from './polling.tsx';
import { openReconnectingSocket } from './reconnectingSocket.ts';
import { parseMachine } from './route.ts';
import {
  parseAgentInfoList,
  parseEpic,
  parseEventsMessage,
  parseProject,
  parseProjectGitMap,
  parseProjectList,
  parseSession,
  parseSessionList,
  parseTask,
  parseTaskList,
  type AgentInfo,
  type Epic,
  type EventsMessage,
  type Extension,
  type ExtensionInput,
  type SessionDefaults,
  type SessionLaunchSpec,
  type TaskAutomation,
  type TaskRunSettings,
  type Project,
  type Session,
  type Task,
  type TaskExecution,
  type TaskStatus,
} from '../../shared/types.ts';
import { parseCompletedBacklogDeletion, parseEpicRun, type EpicRun } from '../../shared/backlog.ts';
import { isRecord } from '../../shared/parse.ts';
import type { QuotaProposal } from '../../shared/quota-proposals.ts';
import { inputPayload, type InputOptions } from './session-input.ts';

export interface Store {
  projects: Project[];
  sessions: Session[];
  tasks: Task[];
  epics: Epic[];
  extensions: Extension[];
  agents: AgentInfo[];
  refreshAgents: () => Promise<void>;
  agentsRefreshing: boolean;
  agentsRefreshError: string | null;
  // Abonne un sélecteur : tant qu'il en reste un et qu'aucun agent n'est disponible,
  // une boucle unique relance refreshAgents toutes les 5 s. Retourne le désabonnement.
  watchAgents: () => () => void;
  connected: boolean;
  // [SPEC-UI-1] Pourquoi le serveur ne lit plus les processus (`ps` en échec), null tant qu'il les lit : la barre d'état
  // l'écrit, sinon des sessions semblent mortes sans cause visible.
  procFailure: string | null;
  // [SPEC-PL-19] Les sessions et sous-tâches au plafond de quota, avec le compte proposé pour chacune.
  quotaProposals: readonly QuotaProposal[];
  /** Opens the session of a proposal, on the account it proposes. */
  openQuotaProposal: (id: string) => Promise<Session>;
  // Vrai dès le premier snapshot : les listes reflètent alors le serveur.
  loaded: boolean;
  // Vrai dès que les listes montrent un état de la machine : son dernier état connu dans cette page, sinon le snapshot.
  hasData: boolean;
  // Intervalle de relecture des runs d'epic et de commande : null tant que la connexion courante diffuse
  // leurs événements (ou que son snapshot n'est pas arrivé), RUN_FALLBACK_POLL_MS face à une instance antérieure.
  runPollMs: number | null;
  // Incrémenté à chaque changement de prise de main Slack entre machines : déclenche un rechargement.
  peersVersion: number;
  // Incrémenté à chaque changement des surveillances Slack (ajout, retrait, lecture, expiration).
  slackWatchesVersion: number;
  // Incrémenté à chaque changement des surveillances de pipelines (ajout, retrait, lecture, fin).
  pipelineWatchesVersion: number;
  // [SPEC-PL-12] Incrémenté à chaque changement d'une analyse, d'une question ou d'une décision de tâche.
  pipelineVersion: number;
  // [SPEC-TP-9] Incrémenté à chaque changement d'un topic, d'une contribution, d'une proposition ou d'un lot.
  topicsVersion: number;
  // [SPEC-PL-3] Les questions ouvertes de la machine (« Attend ta réponse »), les plus bloquantes d'abord.
  questions: PendingQuestion[];
  // Pourquoi la liste des questions n'a pas pu être lue ; null quand elle l'a été.
  questionsError: string | null;
  // Incrémenté quand un remote ou un pull/push fait bouger l'état Git distant d'un projet.
  gitSyncVersion: number;
  // [SPEC-AG-7] Incrémenté à chaque changement d'un élément planifié ou d'une exécution, et quand une tâche, un epic ou
  // un projet change : leurs éléments planifiés partent avec eux ou changent de nom.
  agendaVersion: number;
  // Commits distants absents localement (`behind`) par identifiant de projet.
  projectBehind: Record<string, number>;
  reportProjectBehind: (projectId: string, behind: number) => void;
  muted: boolean;
  setMuted: (value: boolean) => void;
  desktopNotif: boolean;
  setDesktopNotif: (value: boolean) => void;
  createProject: (name: string, path: string) => Promise<Project>;
  deleteProject: (id: string) => Promise<void>;
  reorderProjects: (ids: string[]) => Promise<void>;
  refreshExtensions: () => Promise<void>;
  createExtension: (input: ExtensionInput) => Promise<Extension>;
  updateExtension: (id: string, input: ExtensionInput) => Promise<Extension>;
  deleteExtension: (id: string) => Promise<void>;
  // Champs omis : le serveur reprend les réglages par défaut du projet.
  createSession: (projectId: string, spec: Partial<SessionLaunchSpec>) => Promise<Session>;
  killSession: (id: string) => Promise<void>;
  /** Relit une session sur le serveur, quand le temps réel a pu manquer sa fin. */
  refreshSession: (id: string) => Promise<void>;
  resumeSession: (id: string) => Promise<Session>;
  deleteSession: (id: string) => Promise<void>;
  setSessionProtected: (id: string, value: boolean) => Promise<void>;
  setSessionPinned: (id: string, value: boolean) => Promise<void>;
  setProjectPinned: (id: string, value: boolean) => Promise<void>;
  setProjectPaused: (id: string, value: boolean) => Promise<void>;
  /** [SPEC-PL-2] Queues the analysis of the tasks of the project that never had one; resolves with their number. */
  analyzeOpenTasks: (projectId: string) => Promise<number>;
  purgeProjectSessions: (projectId: string) => Promise<void>;
  /** Supprime les sessions non protégées d'un epic. */
  deleteEpicSessions: (epicId: string) => Promise<void>;
  markSeen: (id: string) => Promise<void>;
  renameSession: (id: string, title: string) => Promise<Session>;
  updateProject: (id: string, patch: ProjectPatch) => Promise<Project>;
  sendSessionInput: (id: string, data: string, options?: InputOptions) => Promise<void>;
  /** Répond aux questions de l'agent : une liste d'options (indices) par question, dans l'ordre. */
  answerSessionQuestions: (id: string, choices: number[][]) => Promise<void>;
  /** Impose une taille au PTY sans terminal ouvert (vue mobile) ; les terminaux ouverts s'y alignent. */
  resizeSession: (id: string, cols: number, rows: number) => Promise<void>;
  createTask: (projectId: string, text: string, options?: NewTaskOptions) => Promise<Task>;
  updateTask: (id: string, patch: TaskPatch) => Promise<Task>;
  deleteTask: (id: string) => Promise<void>;
  deleteCompletedBacklog: (projectId: string) => Promise<void>;
  startTask: (id: string, spec: SessionLaunchSpec) => Promise<Session>;
  /** Lance une tâche « commande » : aucune session, le serveur démarre la commande configurée. */
  startCommandTask: (id: string) => Promise<void>;
  createEpic: (projectId: string, title: string, description?: string, dueDate?: string | null) => Promise<Epic>;
  updateEpic: (id: string, patch: { title?: string; description?: string; dueDate?: string | null }) => Promise<Epic>;
  deleteEpic: (id: string) => Promise<void>;
  /** Sans `spec`, l'epic ne compte que des tâches « commande » : aucun réglage de session. */
  startEpic: (id: string, spec?: SessionLaunchSpec & { singleSession?: boolean }) => Promise<EpicRun>;
  addEpicReviewTask: (epicId: string) => Promise<Task>;
  startEpicReview: (epicId: string, spec: SessionLaunchSpec) => Promise<Session>;
  importFindings: (sessionId: string, reportId: string, selected: string[], epicId: string | null) => Promise<void>;
}

export interface NewTaskOptions {
  sourceSessionId?: string;
  epicId?: string | null;
  execution?: TaskExecution;
  dueDate?: string | null;
}

export interface TaskPatch {
  text?: string;
  status?: TaskStatus;
  dependsOn?: string[];
  epicId?: string | null;
  dueDate?: string | null;
  // [SPEC-PL-4] `auto` : la file de Cerebro peut la lancer ; `manual` : son propriétaire s'en charge.
  automation?: TaskAutomation;
  // [SPEC-PL-11] Réglages d'exécution de la tâche ; null ou objet vide : ceux du projet.
  runSettings?: TaskRunSettings | null;
}

export interface ProjectPatch {
  name?: string;
  path?: string;
  color?: string | null;
  sessionDefaults?: Partial<SessionDefaults>;
  commitSettings?: Partial<import('../../shared/types.ts').CommitSettings>;
  // [SPEC-PL-11] A part of the automation settings, merged by the server; null : the defaults again.
  automationSettings?: {
    analysis?: Partial<import('../../shared/types.ts').AutomationSettings['analysis']>;
    split?: Partial<import('../../shared/types.ts').AutomationSettings['split']>;
    threshold?: number;
    launch?: import('../../shared/types.ts').TaskLaunch;
  } | null;
  // [SPEC-PL-11] A part of the planning settings, merged by the server; null : the defaults again.
  planningSettings?: Partial<import('../../shared/scheduler.ts').PlanningSettings> | null;
  // [SPEC-TP-8] A part of the topic settings of the project, merged by the server; null : the defaults again.
  topicSettings?: Partial<import('../../shared/topics.ts').TopicProjectSettings> | null;
  resolutionSettings?: Partial<import('../../shared/types.ts').ResolutionSettings>;
  workspaceMode?: import('../../shared/types.ts').WorkspaceMode;
  autoPush?: boolean;
  regenerablePaths?: string[];
  extensionIds?: string[];
  // null : le projet revient aux réglages globaux du council.
  councilSettings?: import('../../shared/types.ts').CouncilSettings | null;
  // null : le projet revient aux réglages Slack de la machine.
  slackSettings?: import('../../shared/types.ts').ProjectSlackSettings | null;
}

const StoreContext = createContext<Store | null>(null);

export type RunEvent = Extract<EventsMessage, { type: 'epic-run' | 'command-run' }>;
const runListeners = new Set<(event: RunEvent) => void>();

// Polling de secours des runs face à une machine de même majeure antérieure à leurs événements.
const RUN_FALLBACK_POLL_MS = 5000;
const PROJECT_GIT_POLL_MS = 30_000;

function sameBehindMap(a: Record<string, number>, b: Record<string, number>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

// Avancement des runs d'epic et de commande, diffusé par /ws/events : remplace leur polling (sauf runPollMs).
// Les événements manqués pendant une déconnexion se rattrapent en rechargeant quand `connected` repasse à vrai.
export function useRunEvents(listener: (event: RunEvent) => void): void {
  const current = useLatest(listener);
  useEffect(() => {
    const forward = (event: RunEvent): void => current.current(event);
    runListeners.add(forward);
    return () => {
      runListeners.delete(forward);
    };
  }, [current]);
}

export function StoreProvider({ children }: { children: ReactNode }) {
  // Lue une seule fois : App remonte le store à chaque changement de machine. Suivre le hash laisserait le store
  // sortant enregistrer ses listes sous la clé de la machine suivante.
  const [machineKey] = useState(() => parseMachine(window.location.hash) ?? 'local');
  // Dernier état connu de la machine, affiché sans attendre son snapshot.
  const [cached] = useState(() => lastKnownData(machineKey));
  const [projects, setProjects] = useState<Project[]>(cached?.projects ?? []);
  const [sessions, setSessions] = useState<Session[]>(cached?.sessions ?? []);
  const [tasks, setTasks] = useState<Task[]>(cached?.tasks ?? []);
  const [epics, setEpics] = useState<Epic[]>(cached?.epics ?? []);
  const [extensions, setExtensions] = useState<Extension[]>(cached?.extensions ?? []);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [connected, setConnected] = useState(false);
  const [procFailure, setProcFailure] = useState<string | null>(null);
  const [quotaProposals, setQuotaProposals] = useState<readonly QuotaProposal[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [hasData, setHasData] = useState(cached !== undefined);
  // null : snapshot de la connexion courante pas encore reçu.
  const [runEvents, setRunEvents] = useState<boolean | null>(null);
  const [peersVersion, setPeersVersion] = useState(0);
  const [slackWatchesVersion, setSlackWatchesVersion] = useState(0);
  const [pipelineWatchesVersion, setPipelineWatchesVersion] = useState(0);
  const [pipelineVersion, setPipelineVersion] = useState(0);
  const [topicsVersion, setTopicsVersion] = useState(0);
  const [questions, setQuestions] = useState<PendingQuestion[]>([]);
  const [questionsError, setQuestionsError] = useState<string | null>(null);
  const [gitSyncVersion, setGitSyncVersion] = useState(0);
  const [agendaVersion, setAgendaVersion] = useState(0);
  const [projectBehind, setProjectBehind] = useState<Record<string, number>>({});
  const reportProjectBehind = useCallback((projectId: string, behind: number) => {
    setProjectBehind((prev) => ((prev[projectId] ?? 0) === behind ? prev : { ...prev, [projectId]: behind }));
  }, []);
  const loadProjectBehind = useCallback(async () => parseProjectGitMap(await api('/api/projects/git')), []);
  const activeProjectIdsKey = projects
    .filter((project) => !project.paused)
    .map((project) => project.id)
    .join('\0');
  const refreshProjectBehind = usePolling(loadProjectBehind, PROJECT_GIT_POLL_MS, {
    enabled: hasData && activeProjectIdsKey.length > 0,
    immediate: false,
    onData: (map) => {
      if (map) setProjectBehind((prev) => (sameBehindMap(prev, map) ? prev : map));
    },
    onError: () => {
      /* machine sans cet endpoint ou momentanément injoignable : garder le dernier état */
    },
  });
  useEffect(() => {
    if (!hasData) return;
    if (activeProjectIdsKey.length > 0) void refreshProjectBehind();
    else setProjectBehind((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, [hasData, activeProjectIdsKey, gitSyncVersion, refreshProjectBehind]);
  const [muted, setMutedState] = useState<boolean>(() => readMuted());
  const mutedRef = useLatest(muted);

  const setMuted = useCallback(
    (value: boolean) => {
      mutedRef.current = value;
      setMutedState(value);
      writeMuted(value);
    },
    [mutedRef],
  );

  const [desktopNotif, setDesktopNotifState] = useState<boolean>(() => readDesktopNotif());

  const setDesktopNotif = useCallback((value: boolean) => {
    setDesktopNotifState(value);
    writeDesktopNotif(value);
  }, []);

  useEffect(() => armNotificationPermission(), []);

  // Pas avant les premières données : des listes vides passeraient pour l'état de la machine.
  useEffect(() => {
    if (hasData) rememberData(machineKey, { projects, sessions, tasks, epics, extensions });
  }, [machineKey, hasData, projects, sessions, tasks, epics, extensions]);

  useEffect(() => updateAttentionFromSessions(sessions), [sessions]);

  // Projets, sessions, tâches et epics arrivent par le snapshot que le serveur
  // envoie à l'ouverture de /ws/events : un chargement REST concurrent pourrait
  // écraser un état plus récent. Seuls les agents, absents du snapshot, passent par REST.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const raw = await api('/api/agents');
        if (!cancelled) setAgents(parseAgentInfoList(raw));
      } catch (error) {
        // Liste d'agents vide : refreshAgents permet de réessayer.
        console.warn('[store] chargement des agents impossible :', errorMessage(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const markSeen = useCallback(async (id: string): Promise<void> => {
    setSessions((list) => list.map((s) => (s.id === id ? { ...s, attention: false } : s)));
    try {
      await api(apiPath`/api/sessions/${id}/seen`, { method: 'POST' });
    } catch {
      /* le prochain snapshot corrigera */
    }
  }, []);

  useEffect(() => {
    const socket = openReconnectingSocket(wsUrl('/ws/events'), {
      onOpen: () => {
        setRunEvents(null);
        // The server tells an ongoing failure again after the snapshot: one that ended meanwhile is not kept.
        setProcFailure(null);
        // The same for the proposals: the server sends the list after the snapshot only when it holds one.
        setQuotaProposals([]);
        setConnected(true);
      },
      onMessage: (raw) => {
        const msg = parseEventsMessage(raw);
        if (!msg) return;
        // Le serveur diffuse aussi les éléments modifiés par les cascades de la base
        // (dépendances, epic, session) : ni ce flux ni les actions locales ne les recopient.
        switch (msg.type) {
          case 'snapshot':
            setProjects(msg.projects);
            setSessions(sortSessions(msg.sessions));
            setTasks(msg.tasks);
            setEpics(msg.epics);
            setExtensions(msg.extensions);
            setRunEvents(msg.runEvents);
            setLoaded(true);
            setHasData(true);
            break;
          case 'session':
            setSessions((list) => upsertSession(list, msg.session));
            break;
          case 'session-deleted':
            setSessions((list) => list.filter((s) => s.id !== msg.id));
            break;
          case 'task':
            setTasks((list) => upsertById(list, msg.task));
            break;
          case 'task-deleted':
            setTasks((list) => list.filter((t) => t.id !== msg.id));
            setAgendaVersion((n) => n + 1);
            break;
          case 'epic':
            setEpics((list) => upsertById(list, msg.epic));
            break;
          case 'epic-deleted':
            setEpics((list) => list.filter((e) => e.id !== msg.id));
            setAgendaVersion((n) => n + 1);
            break;
          case 'projects':
            setProjects(msg.projects);
            setAgendaVersion((n) => n + 1);
            break;
          case 'agenda':
            setAgendaVersion((n) => n + 1);
            break;
          case 'extensions':
            setExtensions(msg.extensions);
            break;
          case 'peers':
            setPeersVersion((n) => n + 1);
            break;
          case 'slack-watches':
            setSlackWatchesVersion((n) => n + 1);
            break;
          case 'pipeline-watches':
            setPipelineWatchesVersion((n) => n + 1);
            break;
          case 'pipeline':
            setPipelineVersion((n) => n + 1);
            break;
          case 'topics':
            setTopicsVersion((n) => n + 1);
            break;
          case 'git-sync':
            setGitSyncVersion((n) => n + 1);
            break;
          case 'proc-failure':
            setProcFailure(msg.failure);
            break;
          case 'quota-proposals':
            setQuotaProposals(msg.proposals);
            break;
          case 'alert':
            setSessions((list) => upsertSession(list, msg.session));
            // Session réellement regardée (affichée et fenêtre focalisée) : l'alerte est vue. Sinon
            // l'attention reste posée pour « À traiter » et l'alerte Slack différée.
            if (sessionIsWatched(msg.session.id)) void markSeen(msg.session.id);
            showAlertNotification(msg.session);
            if (!mutedRef.current) playAlert(msg.session.status);
            break;
          case 'findings-available':
            setSessions((list) => upsertSession(list, msg.session));
            showFindingsNotification(msg.session);
            if (!mutedRef.current) playAlert('idle');
            break;
          case 'owner-call':
            showOwnerCallNotification(msg.call);
            if (!mutedRef.current) playAlert('waiting');
            break;
          case 'epic-run':
          case 'command-run':
            setRunEvents(true);
            for (const listener of runListeners) listener(msg);
            break;
        }
      },
      onClose: () => {
        setRunEvents(null);
        setConnected(false);
      },
    });
    return () => {
      socket.close();
    };
  }, [markSeen, mutedRef]);

  // [SPEC-PL-3] The questions to decide are read again at each connection and at each change of an analysis. A machine
  // older than the analysis answers 404: it has nothing to decide, which is not an error.
  useEffect(() => {
    if (!connected) return;
    let live = true;
    void apiParsed('/api/task-questions?status=open', parsePendingQuestions).then(
      (list) => {
        if (!live) return;
        setQuestions(list);
        setQuestionsError(null);
      },
      (cause: unknown) => {
        if (!live) return;
        if (cause instanceof ApiError && cause.status === 404) {
          setQuestions([]);
          setQuestionsError(null);
        } else setQuestionsError(errorMessage(cause, 'Lecture des décisions à prendre impossible'));
      },
    );
    return () => {
      live = false;
    };
  }, [connected, pipelineVersion]);

  const createProject = useCallback(async (name: string, path: string): Promise<Project> => {
    const project = await apiParsed('/api/projects', parseProject, {
      method: 'POST',
      body: JSON.stringify({ name, path }),
    });
    setProjects((list) => (list.some((p) => p.id === project.id) ? list : [...list, project]));
    return project;
  }, []);

  const deleteProject = useCallback(async (id: string): Promise<void> => {
    await api(apiPath`/api/projects/${id}`, { method: 'DELETE' });
    setProjects((list) => list.filter((p) => p.id !== id));
    setProjectBehind((prev) => {
      if (!(id in prev)) return prev;
      const { [id]: _removed, ...rest } = prev;
      return rest;
    });
  }, []);

  const reorderProjects = useCallback(async (ids: string[]): Promise<void> => {
    const raw = await api('/api/projects/order', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    });
    setProjects(parseProjectList(raw));
  }, []);

  const refreshExtensions = useCallback(async (): Promise<void> => {
    const fresh = await apiListExtensions();
    setExtensions([...fresh].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })));
  }, []);

  const createExtension = useCallback(async (input: ExtensionInput): Promise<Extension> => {
    const created = await apiCreateExtension(input);
    setExtensions((list) =>
      [...upsertById(list, created)].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
    );
    return created;
  }, []);

  const updateExtension = useCallback(async (id: string, input: ExtensionInput): Promise<Extension> => {
    const updated = await apiUpdateExtension(id, input);
    setExtensions((list) =>
      [...upsertById(list, updated)].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
    );
    return updated;
  }, []);

  const deleteExtension = useCallback(async (id: string): Promise<void> => {
    await apiDeleteExtension(id);
    setExtensions((list) => list.filter((ext) => ext.id !== id));
    setProjects((list) =>
      list.map((project) =>
        project.extensionIds.includes(id)
          ? { ...project, extensionIds: project.extensionIds.filter((item) => item !== id) }
          : project,
      ),
    );
  }, []);

  const [agentsRefreshing, setAgentsRefreshing] = useState(false);
  const [agentsRefreshError, setAgentsRefreshError] = useState<string | null>(null);
  // Rafraîchissement en cours : les appels concurrents le partagent au lieu d'en lancer un autre.
  const agentsRefreshRef = useRef<Promise<void> | null>(null);
  const refreshAgents = useCallback((): Promise<void> => {
    if (agentsRefreshRef.current) return agentsRefreshRef.current;
    setAgentsRefreshing(true);
    setAgentsRefreshError(null);
    const run = (async () => {
      try {
        setAgents(parseAgentInfoList(await api('/api/agents?refresh=1')));
      } catch (error) {
        setAgentsRefreshError(errorMessage(error));
        throw error;
      } finally {
        agentsRefreshRef.current = null;
        setAgentsRefreshing(false);
      }
    })();
    agentsRefreshRef.current = run;
    return run;
  }, []);

  const [agentWatchers, setAgentWatchers] = useState(0);
  const watchAgents = useCallback(() => {
    setAgentWatchers((n) => n + 1);
    return () => setAgentWatchers((n) => n - 1);
  }, []);
  const watchingAgents = agentWatchers > 0;
  const agentsAvailable = agents.some((a) => a.available);
  useEffect(() => {
    if (!watchingAgents || agentsAvailable || agentsRefreshing) return;
    const timer = window.setTimeout(() => void refreshAgents().catch(() => {}), 5000);
    return () => window.clearTimeout(timer);
  }, [watchingAgents, agentsAvailable, agentsRefreshing, refreshAgents]);

  const markProjectActive = useCallback((projectId: string): void => {
    setProjects((list) =>
      list.some((project) => project.id === projectId && project.paused)
        ? list.map((project) => (project.id === projectId ? { ...project, paused: false } : project))
        : list,
    );
  }, []);

  const createSession = useCallback(
    async (projectId: string, spec: Partial<SessionLaunchSpec>): Promise<Session> => {
      const session = await apiParsed(apiPath`/api/projects/${projectId}/sessions`, parseSession, {
        method: 'POST',
        body: JSON.stringify(spec),
      });
      setSessions((list) => upsertSession(list, session));
      markProjectActive(session.projectId);
      return session;
    },
    [markProjectActive],
  );

  const openQuotaProposal = useCallback(
    async (id: string): Promise<Session> => {
      const session = await apiParsed(apiPath`/api/quota-proposals/${id}/open`, parseSession, { method: 'POST' });
      setSessions((list) => upsertSession(list, session));
      markProjectActive(session.projectId);
      return session;
    },
    [markProjectActive],
  );

  // Seule cette session est remplacée : les autres gardent l'état, peut-être plus récent, du flux /ws/events.
  const refreshSession = useCallback(async (id: string): Promise<void> => {
    const fresh = parseSessionList(await api('/api/sessions')).find((s) => s.id === id);
    if (fresh) setSessions((list) => upsertSession(list, fresh));
  }, []);

  const killSession = useCallback(
    async (id: string): Promise<void> => {
      try {
        await api(apiPath`/api/sessions/${id}/kill`, { method: 'POST' });
      } catch (error) {
        // Un refus vient souvent d'une session déjà terminée dont la page n'a pas reçu la fin : la relire fait
        // apparaître « Reprendre ». L'erreur d'arrêt reste celle qu'on remonte.
        await refreshSession(id).catch((cause: unknown) => {
          console.warn('[store] relecture de la session impossible :', errorMessage(cause));
        });
        throw error;
      }
    },
    [refreshSession],
  );

  const resumeSession = useCallback(
    async (id: string): Promise<Session> => {
      const session = await apiParsed(apiPath`/api/sessions/${id}/resume`, parseSession, { method: 'POST' });
      setSessions((list) => upsertSession(list, session));
      markProjectActive(session.projectId);
      return session;
    },
    [markProjectActive],
  );

  const deleteSession = useCallback(async (id: string): Promise<void> => {
    await api(apiPath`/api/sessions/${id}`, { method: 'DELETE' });
    setSessions((list) => list.filter((s) => s.id !== id));
  }, []);

  const purgeProjectSessions = useCallback(async (projectId: string): Promise<void> => {
    await api(apiPath`/api/projects/${projectId}/purge`, { method: 'POST' });
    const raw = await api('/api/sessions');
    setSessions(sortSessions(parseSessionList(raw)));
  }, []);

  const deleteEpicSessions = useCallback(async (epicId: string): Promise<void> => {
    try {
      await api(apiPath`/api/epics/${epicId}/sessions`, { method: 'DELETE' });
    } finally {
      // Même après un échec partiel : les sessions déjà supprimées disparaissent de la liste.
      const raw = await api('/api/sessions');
      setSessions(sortSessions(parseSessionList(raw)));
    }
  }, []);

  const setSessionProtected = useCallback(async (id: string, value: boolean): Promise<void> => {
    const session = await apiParsed(apiPath`/api/sessions/${id}/protection`, parseSession, {
      method: 'PATCH',
      body: JSON.stringify({ protected: value }),
    });
    setSessions((list) => upsertSession(list, session));
  }, []);

  const setSessionPinned = useCallback(async (id: string, value: boolean): Promise<void> => {
    const session = await apiParsed(apiPath`/api/sessions/${id}/pin`, parseSession, {
      method: 'PATCH',
      body: JSON.stringify({ pinned: value }),
    });
    // L'épingle précédente du projet tombe aussi : la diffusion du serveur le confirmera.
    setSessions((list) =>
      upsertSession(
        session.pinned
          ? list.map((s) => (s.projectId === session.projectId && s.pinned ? { ...s, pinned: false } : s))
          : list,
        session,
      ),
    );
  }, []);

  const setProjectPinned = useCallback(async (id: string, value: boolean): Promise<void> => {
    // Le serveur renvoie la liste entière : l'épingle précédente de la machine tombe aussi.
    // Une réponse qui n'est pas une liste échoue au lieu de vider les onglets de projets.
    const parse = (raw: unknown): Project[] | null => (Array.isArray(raw) ? parseProjectList(raw) : null);
    const list = await apiParsed(apiPath`/api/projects/${id}/pin`, parse, {
      method: 'PATCH',
      body: JSON.stringify({ pinned: value }),
    });
    setProjects(list);
  }, []);

  const setProjectPaused = useCallback(async (id: string, value: boolean): Promise<void> => {
    const parse = (raw: unknown): Project[] | null => (Array.isArray(raw) ? parseProjectList(raw) : null);
    const list = await apiParsed(apiPath`/api/projects/${id}/pause`, parse, {
      method: 'PATCH',
      body: JSON.stringify({ paused: value }),
    });
    setProjects(list);
  }, []);

  const renameSession = useCallback(async (id: string, title: string): Promise<Session> => {
    const session = await apiParsed(apiPath`/api/sessions/${id}`, parseSession, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
    setSessions((list) => upsertSession(list, session));
    return session;
  }, []);

  const analyzeOpenTasks = useCallback(async (projectId: string): Promise<number> => {
    const parse = (raw: unknown): number | null =>
      typeof raw === 'object' && raw !== null && typeof (raw as { queued?: unknown }).queued === 'number'
        ? (raw as { queued: number }).queued
        : null;
    return apiParsed(apiPath`/api/projects/${projectId}/analyze-open`, parse, { method: 'POST', body: '{}' });
  }, []);

  const updateProject = useCallback(async (id: string, patch: ProjectPatch): Promise<Project> => {
    const project = await apiParsed(apiPath`/api/projects/${id}`, parseProject, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    setProjects((list) => list.map((item) => (item.id === project.id ? project : item)));
    return project;
  }, []);

  const sendSessionInput = useCallback(async (id: string, data: string, options?: InputOptions): Promise<void> => {
    await api(apiPath`/api/sessions/${id}/input`, {
      method: 'POST',
      body: JSON.stringify(inputPayload(data, options)),
    });
  }, []);

  const answerSessionQuestions = useCallback(async (id: string, choices: number[][]): Promise<void> => {
    await api(apiPath`/api/sessions/${id}/answer`, {
      method: 'POST',
      body: JSON.stringify({ choices }),
    });
  }, []);

  const resizeSession = useCallback(async (id: string, cols: number, rows: number): Promise<void> => {
    await api(apiPath`/api/sessions/${id}/resize`, {
      method: 'POST',
      body: JSON.stringify({ cols, rows }),
    });
  }, []);

  const createTask = useCallback(
    async (
      projectId: string,
      text: string,
      { sourceSessionId, epicId, execution, dueDate }: NewTaskOptions = {},
    ): Promise<Task> => {
      const task = await apiParsed(apiPath`/api/projects/${projectId}/tasks`, parseTask, {
        method: 'POST',
        body: JSON.stringify({ text, sourceSessionId, epicId: epicId ?? null, execution, dueDate: dueDate ?? null }),
      });
      setTasks((list) => upsertById(list, task));
      return task;
    },
    [],
  );

  const updateTask = useCallback(async (id: string, patch: TaskPatch): Promise<Task> => {
    const task = await apiParsed(apiPath`/api/tasks/${id}`, parseTask, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    setTasks((list) => upsertById(list, task));
    return task;
  }, []);

  const deleteTask = useCallback(async (id: string): Promise<void> => {
    await api(apiPath`/api/tasks/${id}`, { method: 'DELETE' });
    setTasks((list) => list.filter((t) => t.id !== id));
  }, []);

  const deleteCompletedBacklog = useCallback(async (projectId: string): Promise<void> => {
    const { taskIds, epicIds } = await apiParsed(
      apiPath`/api/projects/${projectId}/backlog/completed`,
      parseCompletedBacklogDeletion,
      { method: 'DELETE' },
    );
    const deletedTasks = new Set(taskIds);
    const deletedEpics = new Set(epicIds);
    setTasks((list) => list.filter((task) => !deletedTasks.has(task.id)));
    setEpics((list) => list.filter((epic) => !deletedEpics.has(epic.id)));
  }, []);

  const startTask = useCallback(
    async (id: string, spec: SessionLaunchSpec): Promise<Session> => {
      const raw = await api(apiPath`/api/tasks/${id}/start`, {
        method: 'POST',
        body: JSON.stringify(spec),
      });
      const session = parseSession(isRecord(raw) ? raw.session : null);
      if (!session) throw new Error('Réponse session invalide');
      const task = parseTask(isRecord(raw) ? raw.task : null);
      setSessions((list) => upsertSession(list, session));
      markProjectActive(session.projectId);
      if (task) setTasks((list) => upsertById(list, task));
      return session;
    },
    [markProjectActive],
  );

  const startCommandTask = useCallback(async (id: string): Promise<void> => {
    const raw = await api(apiPath`/api/tasks/${id}/start`, { method: 'POST' });
    const task = parseTask(isRecord(raw) ? raw.task : null);
    if (task) setTasks((list) => upsertById(list, task));
  }, []);

  const createEpic = useCallback(
    async (projectId: string, title: string, description?: string, dueDate?: string | null): Promise<Epic> => {
      const epic = await apiParsed(apiPath`/api/projects/${projectId}/epics`, parseEpic, {
        method: 'POST',
        body: JSON.stringify({ title, description, dueDate: dueDate ?? null }),
      });
      setEpics((list) => upsertById(list, epic));
      return epic;
    },
    [],
  );

  const updateEpic = useCallback(
    async (id: string, patch: { title?: string; description?: string; dueDate?: string | null }): Promise<Epic> => {
      const epic = await apiParsed(apiPath`/api/epics/${id}`, parseEpic, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setEpics((list) => upsertById(list, epic));
      return epic;
    },
    [],
  );

  const deleteEpic = useCallback(async (id: string): Promise<void> => {
    await api(apiPath`/api/epics/${id}`, { method: 'DELETE' });
    setEpics((list) => list.filter((e) => e.id !== id));
  }, []);

  const startEpic = useCallback(
    async (id: string, spec?: SessionLaunchSpec & { singleSession?: boolean }): Promise<EpicRun> => {
      return apiParsed(apiPath`/api/epics/${id}/start`, parseEpicRun, {
        method: 'POST',
        body: JSON.stringify(spec ?? {}),
      });
    },
    [],
  );

  const addEpicReviewTask = useCallback(async (epicId: string): Promise<Task> => {
    const task = await apiParsed(apiPath`/api/epics/${epicId}/review-task`, parseTask, { method: 'POST' });
    setTasks((list) => upsertById(list, task));
    return task;
  }, []);

  const startEpicReview = useCallback(
    async (epicId: string, spec: SessionLaunchSpec): Promise<Session> => {
      const session = await apiParsed(apiPath`/api/epics/${epicId}/review`, parseSession, {
        method: 'POST',
        body: JSON.stringify(spec),
      });
      setSessions((list) => upsertSession(list, session));
      markProjectActive(session.projectId);
      return session;
    },
    [markProjectActive],
  );

  // Le serveur range les findings retenus dans un epic, existant ou nouveau, et rend l'epic et ses tâches créées.
  const importFindings = useCallback(
    async (sessionId: string, reportId: string, selected: string[], epicId: string | null): Promise<void> => {
      const raw = await api(apiPath`/api/sessions/${sessionId}/findings/${reportId}/import`, {
        method: 'POST',
        body: JSON.stringify({ selected, epicId }),
      });
      const epic = parseEpic(isRecord(raw) ? raw.epic : null);
      if (epic) setEpics((list) => upsertById(list, epic));
      const created = parseTaskList(isRecord(raw) ? raw.tasks : null);
      setTasks((list) => created.reduce((next, task) => upsertById(next, task), list));
    },
    [],
  );

  const runPollMs = runEvents === false ? RUN_FALLBACK_POLL_MS : null;

  const value = useMemo<Store>(
    () => ({
      projects,
      sessions,
      tasks,
      epics,
      extensions,
      agents,
      refreshAgents,
      agentsRefreshing,
      agentsRefreshError,
      watchAgents,
      connected,
      procFailure,
      quotaProposals,
      openQuotaProposal,
      loaded,
      hasData,
      runPollMs,
      peersVersion,
      slackWatchesVersion,
      pipelineWatchesVersion,
      pipelineVersion,
      topicsVersion,
      questions,
      questionsError,
      gitSyncVersion,
      agendaVersion,
      projectBehind,
      reportProjectBehind,
      muted,
      setMuted,
      desktopNotif,
      setDesktopNotif,
      createProject,
      deleteProject,
      reorderProjects,
      refreshExtensions,
      createExtension,
      updateExtension,
      deleteExtension,
      createSession,
      killSession,
      refreshSession,
      resumeSession,
      deleteSession,
      setSessionProtected,
      setSessionPinned,
      setProjectPinned,
      setProjectPaused,
      analyzeOpenTasks,
      purgeProjectSessions,
      deleteEpicSessions,
      markSeen,
      renameSession,
      updateProject,
      sendSessionInput,
      answerSessionQuestions,
      resizeSession,
      createTask,
      updateTask,
      deleteTask,
      deleteCompletedBacklog,
      startTask,
      startCommandTask,
      createEpic,
      updateEpic,
      deleteEpic,
      startEpic,
      addEpicReviewTask,
      startEpicReview,
      importFindings,
    }),
    [
      projects,
      sessions,
      tasks,
      epics,
      extensions,
      agents,
      refreshAgents,
      agentsRefreshing,
      agentsRefreshError,
      watchAgents,
      connected,
      procFailure,
      quotaProposals,
      openQuotaProposal,
      loaded,
      hasData,
      runPollMs,
      peersVersion,
      slackWatchesVersion,
      pipelineWatchesVersion,
      pipelineVersion,
      topicsVersion,
      questions,
      questionsError,
      gitSyncVersion,
      agendaVersion,
      projectBehind,
      reportProjectBehind,
      muted,
      setMuted,
      desktopNotif,
      setDesktopNotif,
      createProject,
      deleteProject,
      reorderProjects,
      refreshExtensions,
      createExtension,
      updateExtension,
      deleteExtension,
      createSession,
      killSession,
      refreshSession,
      resumeSession,
      deleteSession,
      setSessionProtected,
      setSessionPinned,
      setProjectPinned,
      setProjectPaused,
      analyzeOpenTasks,
      purgeProjectSessions,
      deleteEpicSessions,
      markSeen,
      renameSession,
      updateProject,
      sendSessionInput,
      answerSessionQuestions,
      resizeSession,
      createTask,
      updateTask,
      deleteTask,
      deleteCompletedBacklog,
      startTask,
      startCommandTask,
      createEpic,
      updateEpic,
      deleteEpic,
      startEpic,
      addEpicReviewTask,
      startEpicReview,
      importFindings,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('Store manquant');
  return ctx;
}

// A hot update that reaches this module evaluates it again and creates another context: the components that keep the old
// one then fail with « Store manquant ». The page reloads instead (the dev server only; the build has no `hot`).
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());
