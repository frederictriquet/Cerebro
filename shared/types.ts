// Contrat des données échangées entre le serveur, l'UI web et les autres machines : une seule définition
// des deux côtés, et les parseurs qui valident ce qui arrive d'un autre processus.
import { asNullableNumber, asNullableString, asNumber, asString, isRecord, parseItems } from './parse.ts';
import type { CommandRun, EpicRun } from './backlog.ts';
import { parseTaskTriage, type TaskTriage } from './analysis.ts';
import { parseOwnerCall, type OwnerCall } from './owner-calls.ts';
import { parseQuotaProposals, type QuotaProposal } from './quota-proposals.ts';
import { parsePlanningSettings, type PlanningSettings } from './scheduler.ts';
import { parseTopicProjectSettings, type TopicProjectSettings } from './topics.ts';

export type Agent = 'claude' | 'codex' | 'grok' | 'gemini';
// « default » (agent configuration) remains a stored mode: sessions launched before its removal keep it.
export type Mode = 'default' | 'auto' | 'acceptEdits' | 'plan' | 'bypass';
export type Status = 'starting' | 'running' | 'waiting' | 'idle' | 'exited';
export type TaskExecution =
  { type: 'llm' } | { type: 'command'; commandId: string; completion: 'manual' | 'exit-zero' };
export type TaskStatus = 'todo' | 'started' | 'done';
export type Effort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export type WorkspaceMode = 'isolated' | 'shared';

export const AGENTS: readonly Agent[] = ['claude', 'codex', 'grok', 'gemini'];
// Executable of each agent's CLI: Gemini runs through Google's Antigravity CLI.
export const AGENT_COMMAND: Readonly<Record<Agent, string>> = {
  claude: 'claude',
  codex: 'codex',
  grok: 'grok',
  gemini: 'agy',
};
export const MODES: readonly Mode[] = ['auto', 'default', 'acceptEdits', 'plan', 'bypass'];
// Modes offered by the widgets and sent for new launches: « default » is not a choice any more.
export type ModeChoice = Exclude<Mode, 'default'>;
export const MODE_CHOICES: readonly ModeChoice[] = ['auto', 'acceptEdits', 'plan', 'bypass'];

// A stored « default » is shown and launched as the default mode, « auto ».
export function normalizeMode(mode: Mode): ModeChoice {
  return mode === 'default' ? 'auto' : mode;
}
// Saved settings are normalized at read, so the widgets only ever receive a ModeChoice.
function parseMode(v: unknown): ModeChoice | null {
  return isMode(v) ? normalizeMode(v) : null;
}
export const EFFORTS: readonly Effort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

// Réglages de lancement d'une session : ce que le formulaire envoie, et ce que le projet mémorise.
export interface SessionDefaults {
  agent: Agent;
  mode: Mode;
  // null: model / effort Cerebro default, resolved by the server (parseTuning).
  model: string | null;
  effort: Effort | null;
  prompt: string;
}

// Paramètres d'un lancement : les défauts mémorisables du projet + une sélection ponctuelle éventuelle d'extensions.
export interface SessionLaunchSpec extends SessionDefaults {
  extensionIds?: string[];
  // Claude seulement, choisi à chaque lancement (jamais mémorisé). [SPEC UI web › Vue projet]
  claudeOptions?: ClaudeOptions;
  // [SPEC Comptes Claude › Session] Absent : choix automatique ; null : compte principal.
  claudeAccount?: string | null;
}

/** [SPEC Comptes Claude] A Claude Code account: id null is the main configuration. */
export interface ClaudeAccountInfo {
  id: string | null;
  label: string;
}

// Options d'une session Claude cochées au lancement ; une session sans elles suit les réglages de ~/.claude.
export interface ClaudeOptions {
  // Mode code expérimental (CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).
  codeMode: boolean;
  // Claude in Chrome (--chrome / --no-chrome) : ses outils n'existent qu'hors mode code.
  chrome: boolean;
}

export function parseClaudeOptions(v: unknown): ClaudeOptions | null {
  return isRecord(v) && typeof v.codeMode === 'boolean' && typeof v.chrome === 'boolean'
    ? { codeMode: v.codeMode, chrome: v.chrome }
    : null;
}

export const DEFAULT_SESSION_DEFAULTS: Readonly<SessionDefaults> = {
  agent: 'claude',
  mode: 'auto',
  model: null,
  effort: null,
  prompt: '',
};

export interface CommitSettings {
  agent: Agent;
  model: string | null;
  effort: Effort | null;
  strategy: 'single' | 'atomic';
}
// Commit messages need no frontier model: Sonnet instead of the account default (possibly a credit-only model).
export const DEFAULT_COMMIT_SETTINGS: Readonly<CommitSettings> = {
  agent: 'claude',
  model: 'sonnet',
  effort: null,
  strategy: 'single',
};

/**
 * [SPEC-PL-11] What a project lets Cerebro do with its tasks: which events analyze a task, who splits it, the
 * confidence from which a sub-task may start without the user, and whether a task starts by itself or after a click.
 * The column is null for a project that follows the defaults.
 */
export type TaskLaunch = 'auto' | 'validated';
export interface AutomationSettings {
  analysis: {
    /** A task is analyzed when it is created, whatever its origin. */
    onCreate: boolean;
    /** … when a task it depends on is finished. */
    onDependencyDone: boolean;
    /** … when its text changes (edit, note, answer to a question). */
    onDescriptionChange: boolean;
  };
  /** Agent that reads the repository and splits a task. */
  split: { agent: Agent; model: string | null; effort: Effort | null };
  /** From 0 to 1. */
  threshold: number;
  launch: TaskLaunch;
}
export const DEFAULT_AUTOMATION_SETTINGS: Readonly<AutomationSettings> = {
  analysis: { onCreate: true, onDependencyDone: true, onDescriptionChange: true },
  split: { agent: 'claude', model: 'sonnet', effort: 'high' },
  threshold: 0.9,
  launch: 'auto',
};

/** Reads stored or received settings; a missing or invalid field takes its default. */
export function parseAutomationSettings(v: unknown): AutomationSettings {
  const defaults = DEFAULT_AUTOMATION_SETTINGS;
  if (!isRecord(v)) return { ...defaults, analysis: { ...defaults.analysis }, split: { ...defaults.split } };
  const analysis = isRecord(v.analysis) ? v.analysis : {};
  const split = isRecord(v.split) ? v.split : {};
  const agent = isAgent(split.agent) ? split.agent : defaults.split.agent;
  const keepsDefaults = agent === defaults.split.agent;
  return {
    analysis: {
      onCreate: typeof analysis.onCreate === 'boolean' ? analysis.onCreate : defaults.analysis.onCreate,
      onDependencyDone:
        typeof analysis.onDependencyDone === 'boolean' ? analysis.onDependencyDone : defaults.analysis.onDependencyDone,
      onDescriptionChange:
        typeof analysis.onDescriptionChange === 'boolean'
          ? analysis.onDescriptionChange
          : defaults.analysis.onDescriptionChange,
    },
    split: {
      agent,
      model:
        typeof split.model === 'string'
          ? split.model
          : 'model' in split || !keepsDefaults
            ? null
            : defaults.split.model,
      effort: isEffort(split.effort)
        ? split.effort
        : 'effort' in split || !keepsDefaults
          ? null
          : defaults.split.effort,
    },
    threshold:
      typeof v.threshold === 'number' && v.threshold >= 0 && v.threshold <= 1 ? v.threshold : defaults.threshold,
    launch: v.launch === 'validated' ? 'validated' : 'auto',
  };
}

/** [SPEC-PL-4] Is the task started by Cerebro's queue (`auto`) or by its owner (`manual`)? */
export type TaskAutomation = 'auto' | 'manual';

/** [SPEC-PL-11] Execution settings of one task; a missing key follows the project. */
export interface TaskRunSettings {
  agent?: Agent;
  model?: string | null;
  effort?: Effort | null;
  /** Claude account id; null: the main account; missing: the least loaded. */
  account?: string | null;
  /** The task is read by its owner before it is merged. */
  review?: boolean;
}

export function parseTaskRunSettings(v: unknown): TaskRunSettings | null {
  if (!isRecord(v)) return null;
  const settings: TaskRunSettings = {};
  if (isAgent(v.agent)) settings.agent = v.agent;
  if (typeof v.model === 'string' || v.model === null) settings.model = v.model;
  if (isEffort(v.effort) || v.effort === null) settings.effort = v.effort;
  if (typeof v.account === 'string' || v.account === null) settings.account = v.account;
  if (typeof v.review === 'boolean') settings.review = v.review;
  return Object.keys(settings).length === 0 ? null : settings;
}

/** Session launched to separate the starting content of a copy from the conversation's work, file by file. */
export type ResolutionSettings = Pick<SessionDefaults, 'agent' | 'mode' | 'model' | 'effort'>;
export const DEFAULT_RESOLUTION_SETTINGS: Readonly<ResolutionSettings> = {
  agent: 'claude',
  mode: 'auto',
  model: null,
  effort: null,
};

// Agent, model and effort (null: Cerebro default, resolved by parseTuning).
export interface Llm {
  agent: Agent;
  model: string | null;
  effort: Effort | null;
}

// Accès dont une persona peut avoir besoin pour être utile : le dépôt du projet (lecture seule) et le web.
export const PERSONA_NEEDS = ['project', 'web'] as const;
export type PersonaNeed = (typeof PERSONA_NEEDS)[number];

// Une persona du catalogue de la machine : un angle de réflexion, indépendant de l'agent qui la joue.
export interface Persona {
  id: string;
  name: string;
  description: string;
  prompt: string;
  // Accès sans lesquels elle invente ses preuves : le lancement d'un council qui ne les donne pas la signale.
  needs: PersonaNeed[];
  // Fournie par Cerebro : modifiable et supprimable comme les autres, jamais réinsérée ; suit les révisions
  // de son texte tant que l'utilisateur ne l'a pas modifiée.
  builtin: boolean;
  createdAt: number;
  updatedAt: number;
}

// `needs` absent : aucun besoin à la création, inchangé en modification.
export type PersonaInput = Pick<Persona, 'name' | 'description' | 'prompt'> & Partial<Pick<Persona, 'needs'>>;

// Un participant à un council : une persona jouée par un agent.
export interface Participant extends Llm {
  personaId: string;
}

// Jeu de personas nommé selon un type de question (technique, produit, décision…) : le choisir au lancement coche
// ses personas, que l'utilisateur ajuste ensuite.
export interface CouncilComposition {
  name: string;
  personaIds: string[];
}

export interface CouncilSettings {
  // Agent, modèle et effort proposés par défaut pour chaque persona (clé : personaId).
  assignments: Record<string, Llm>;
  // Participants cochés par défaut au lancement.
  defaultPersonaIds: string[];
  chairman: Llm;
  // Valeur proposée par défaut pour « laisser les conseillers lire le projet ».
  readProject: boolean;
  // Compositions proposées au lancement, dans l'ordre affiché.
  compositions: CouncilComposition[];
}

// Limites de l'API des personas.
export const MAX_PERSONA_NAME_LENGTH = 80;
export const MAX_PERSONA_DESCRIPTION_LENGTH = 300;
export const MAX_PERSONA_PROMPT_LENGTH = 4000;
export const MIN_PERSONAS = 2;
// Nombre de conseillers d'un council.
export const MIN_ADVISORS = 2;
export const MAX_ADVISORS = 8;
// Compositions : chacune compte de MIN_ADVISORS à MAX_ADVISORS personas.
export const MAX_COUNCIL_COMPOSITIONS = 20;
export const MAX_COMPOSITION_NAME_LENGTH = 60;
export const MAX_COUNCIL_IMAGES = 10;
export const MAX_COUNCIL_OUTCOME_LENGTH = 10_000;

// Copie figée dans un run : un rapport reste lisible si la persona est modifiée ou supprimée ensuite.
// `needs` manque dans les runs enregistrés avant les besoins d'accès.
export interface Advisor extends Participant, PersonaInput {}

export type CouncilStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
export type CouncilPhase = 'answering' | 'reviewing' | 'synthesizing' | 'finished';

// advisorId : personaId du conseiller, unique dans un run.
export interface CouncilAnswer {
  advisorId: string;
  text: string | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface CouncilRanking {
  letter: string;
  reason: string;
}

export interface CouncilReview {
  advisorId: string;
  ranking: CouncilRanking[];
  blindSpot: string | null;
  missed: string | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface CouncilSynthesis {
  agreements: string;
  disagreements: string;
  blindSpots: string;
  recommendation: string;
  firstAction: string;
}

// Image jointe au lancement : `n` est le numéro du jeton « [Image #n] » placé dans la question ou le contexte,
// `path` le fichier enregistré sous le dossier des pièces jointes du serveur.
export interface CouncilImage {
  n: number;
  path: string;
}

export const COUNCIL_VERDICTS = ['good', 'mixed', 'bad'] as const;
export type CouncilVerdict = (typeof COUNCIL_VERDICTS)[number];

// Ce qui s'est réellement passé après la décision, noté à la main une fois ses effets connus : sans cette trace, on
// ne peut pas juger si une composition décide mieux. `verdict` null : issue décrite, pas encore jugée.
export interface CouncilOutcome {
  text: string;
  verdict: CouncilVerdict | null;
  // Dernière saisie.
  recordedAt: number;
}

export interface CouncilRun {
  id: string;
  projectId: string | null;
  origin: 'web' | 'slack';
  question: string;
  // Contexte collé par l'utilisateur.
  context: string;
  // Images jointes, transmises à chaque appel (réponses, relectures, synthèse).
  images: CouncilImage[];
  readProject: boolean;
  // Les conseillers peuvent chercher sur le web et lire des pages pour répondre.
  webAccess: boolean;
  // Copies figées au lancement.
  settings: CouncilSettings;
  advisors: Advisor[];
  status: CouncilStatus;
  phase: CouncilPhase;
  // advisorId -> 'A', 'B'… tirées au hasard pour chaque run.
  letters: Record<string, string>;
  answers: CouncilAnswer[];
  reviews: CouncilReview[];
  synthesis: CouncilSynthesis | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
  // Renseignée après coup sur un run terminé ; null sinon, et dans les runs enregistrés avant ce champ.
  outcome: CouncilOutcome | null;
}

export interface AggregatedRank {
  letter: string;
  advisorId: string;
  // Rang moyen (1 = meilleur) sur les relectures réussies ; null si aucune ne l'a classée.
  averageRank: number | null;
  votes: number;
}

/** How a message read in a watched Slack thread or channel reaches its session. */
export const WATCH_DELIVERIES = ['inject', 'dm', 'notify'] as const;
export type WatchDelivery = (typeof WATCH_DELIVERIES)[number];
/** Once the session has ended, nothing can be typed into it. */
export const WATCH_ENDED_DELIVERIES = ['dm', 'notify'] as const;
export type WatchEndedDelivery = (typeof WATCH_ENDED_DELIVERIES)[number];

/**
 * What Cerebro posts to Slack about one project, in place of the machine's Slack settings. `off`: nothing (alerts,
 * agent messages, operation results, watched messages are only typed into the session); `custom`: these values.
 * The turn end that follows a reply typed in a session thread still comes back in that thread.
 */
export interface ProjectSlackSettings {
  mode: 'off' | 'custom';
  waiting: boolean;
  idle: boolean;
  agentMessages: boolean;
  /** Never empty. */
  watchDeliveryLive: WatchDelivery[];
  /** Empty drops the message. */
  watchDeliveryEnded: WatchEndedDelivery[];
}

export interface Project {
  id: string;
  name: string;
  path: string;
  color: string | null;
  sessionDefaults: SessionDefaults;
  commitSettings: CommitSettings;
  // null : le projet suit les réglages globaux du council.
  councilSettings: CouncilSettings | null;
  // null : le projet suit les réglages Slack de la machine.
  slackSettings: ProjectSlackSettings | null;
  resolutionSettings: ResolutionSettings;
  workspaceMode: WorkspaceMode;
  /** Pushes the project folder's branch as soon as a new commit lands on it. */
  autoPush: boolean;
  /**
   * Ignored paths of a copy, relative to its root, that a build or an install recreates (e.g. `web/dist`): removing
   * the copy deletes them like the regenerable folders at its root.
   */
  regenerablePaths: string[];
  /** Identifiants des extensions (serveurs MCP…) activées par défaut pour les sessions de ce projet. */
  extensionIds: string[];
  /** Projet ouvert en basculant sur cette machine depuis le sélecteur ; un seul par machine. */
  pinned: boolean;
  /** Projet mis en pause : masqué des onglets actifs et exclu du git fetch périodique. */
  paused: boolean;
  /** [SPEC-PL-11] Analysis, splitting, threshold and launch of the tasks of the project. */
  automationSettings: AutomationSettings;
  /** [SPEC-PL-11] Window, parallelism and failure handling of the tasks the scheduler starts. */
  planningSettings: PlanningSettings;
  /** [SPEC-TP-8] Sources, threshold, retention and injection of the topics of the project. */
  topicSettings: TopicProjectSettings;
  createdAt: number;
}

/**
 * Transport d'un serveur MCP exposé à l'interface : seuls les noms d'en-têtes et de variables d'environnement sont
 * diffusés, jamais leurs valeurs secrètes.
 */
export type McpTransport =
  | { type: 'http'; url: string; headerNames: string[] }
  | { type: 'stdio'; command: string; args: string[]; envNames: string[] };

/**
 * En création ou modification : une valeur `string` définit ou remplace le secret, `null` conserve la valeur déjà
 * enregistrée pour cette clé, et l'absence de la clé la retire.
 */
export type SecretEntriesInput = Record<string, string | null>;

export type McpTransportInput =
  | { type: 'http'; url: string; headers?: SecretEntriesInput }
  | { type: 'stdio'; command: string; args?: string[]; env?: SecretEntriesInput };

/**
 * Fonctionnalité supplémentaire déclarée une fois pour toutes sur la machine et activable par projet ou par session.
 * Union discriminée par `kind` (`'mcp'` pour un serveur MCP, `'skill'` pour un dossier de skill ou pack de skills).
 */
export interface McpExtension {
  id: string;
  kind: 'mcp';
  name: string;
  description: string;
  transport: McpTransport;
  createdAt: number;
  updatedAt: number;
}

export interface DiscoveredSkill {
  name: string;
  description: string;
}

export interface SkillExtension {
  id: string;
  kind: 'skill';
  name: string;
  description: string;
  path: string;
  /** Skills détectées sur le disque dans `path` (vide si le dossier est introuvable ou sans `SKILL.md`). */
  skills: DiscoveredSkill[];
  /** Vrai quand `path` n'existe plus sur le disque ou ne contient plus aucun `SKILL.md`. */
  missing: boolean;
  createdAt: number;
  updatedAt: number;
}

export type Extension = McpExtension | SkillExtension;

export interface McpExtensionInput {
  kind: 'mcp';
  name: string;
  description?: string;
  transport: McpTransportInput;
}

export interface SkillExtensionInput {
  kind: 'skill';
  name: string;
  description?: string;
  path: string;
}

export type ExtensionInput = McpExtensionInput | SkillExtensionInput;

export const EXTENSION_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

/** [SPEC-MCP-1] Name of the MCP server Cerebro injects into every interactive session: no catalog entry may take it. */
export const RESERVED_EXTENSION_NAME = 'cerebro';

export function isReservedExtensionName(name: string): boolean {
  return name.toLowerCase() === RESERVED_EXTENSION_NAME;
}

/** An MCP entry saved before the name was reserved: Cerebro's own server replaces it in every session. */
export function isShadowedExtension(ext: { kind: Extension['kind']; name: string }): boolean {
  return ext.kind === 'mcp' && isReservedExtensionName(ext.name);
}
export const MAX_EXTENSION_NAME_LENGTH = 64;
export const MAX_EXTENSION_DESCRIPTION_LENGTH = 300;
export const MAX_MCP_URL_LENGTH = 2048;
export const MAX_MCP_COMMAND_LENGTH = 1024;
export const MAX_MCP_ARGS = 64;
export const MAX_MCP_ARG_LENGTH = 2048;
export const MAX_MCP_HEADERS = 20;
export const MAX_MCP_ENV_VARS = 50;
export const MAX_MCP_SECRET_NAME_LENGTH = 128;
export const MAX_MCP_SECRET_VALUE_LENGTH = 4096;
export const MAX_SKILL_PATH_LENGTH = 4096;

export interface QuestionOption {
  label: string;
  description: string | null;
  preview: string | null;
}

/** Une question posée par l'outil AskUserQuestion (un onglet du dialogue). */
export interface AgentQuestion {
  question: string;
  header: string | null;
  multiSelect: boolean;
  options: QuestionOption[];
}

/** Ce qui attend l'utilisateur, en clair, pour y répondre sans ouvrir la session. */
export type AttentionDetail =
  | { kind: 'questions'; questions: AgentQuestion[] }
  // summary : commande Bash ou fichier visé ; null quand l'agent n'a pas transmis l'outil.
  | { kind: 'permission'; tool: string | null; summary: string | null }
  // asked : la question de `cerebro_notify` (ask) en entier, tant qu'elle attend sa réponse ; `message` peut alors être vide.
  | { kind: 'turn'; message: string; asked?: string };

export interface Session {
  id: string;
  projectId: string;
  agent: Agent;
  // Peut valoir « default » pour une session lancée avant son retrait (voir normalizeMode).
  mode: Mode;
  // null: model / effort Cerebro default, resolved by parseTuning.
  model: string | null;
  effort: Effort | null;
  prompt: string;
  title: string;
  status: Status;
  attention: boolean;
  protected: boolean;
  // Une seule par projet : ouvrir le projet redirige vers elle.
  pinned: boolean;
  attentionReason: string | null;
  // null quand rien de précis n'est connu (heuristique, signal sans détail, instance antérieure).
  attentionDetail: AttentionDetail | null;
  agentSessionId: string | null;
  exitCode: number | null;
  createdAt: number;
  updatedAt: number;
  // Copie de travail isolée de la conversation ; null quand elle travaille dans le dossier du projet.
  worktree: SessionWorktree | null;
  // Origine conservée même après nettoyage du backlog.
  epic: SessionEpic | null;
  // Findings publiés qui n’ont pas encore été importés dans le backlog.
  pendingFindings: number;
  // Sous-tâches à faire, en cours ou bloquées : tant qu'il en reste, la session ne peut pas être supprimée.
  openSubtasks: number;
  // [SPEC-UI-5] Sous-tâches terminées et total hors annulées, pour la colonne Suivi. Absent des serveurs antérieurs :
  // l'interface montre alors `openSubtasks`.
  subtasks?: SessionSubtasks;
  // Identifiants des extensions activées pour cette session (reprises comprises).
  extensionIds: string[];
  // Options cochées au lancement (reprises comprises) ; null : réglages de l'utilisateur.
  claudeOptions: ClaudeOptions | null;
  // [SPEC Comptes Claude › Session] Compte Claude de la session (reprises comprises) ; null : compte principal.
  claudeAccount: string | null;
  /** [SPEC-PL-7] The sub-task of a task this session works on, set when the scheduler started it; null otherwise. */
  subtaskId: string | null;
}

export interface SessionSubtasks {
  done: number;
  total: number;
}

export interface SessionEpic {
  id: string;
  title: string;
}

export interface SessionWorktree {
  name: string;
  path: string;
  branch: string | null;
  removed: boolean;
  removedAt: number | null;
  /** Removed by the automatic cleanup once the conversation was over. */
  removedAutomatically: boolean;
}

// Élément du backlog d'un projet : un texte à confier plus tard à une session.
export interface Task {
  id: string;
  projectId: string;
  text: string;
  status: TaskStatus;
  sessionId: string | null;
  sourceSessionId: string | null;
  // Tasks to finish before this one can be started, from the same project or from another project of this machine
  // ([SPEC-DP-2]).
  dependsOn: string[];
  execution: TaskExecution;
  // Epic du même projet qui regroupe la tâche, ou null.
  epicId: string | null;
  // Tâche d'un autre projet que celle-ci doit traiter à sa place (délégation), ou null. La source reste dans son projet.
  originTaskId: string | null;
  // Échéance (date AAAA-MM-JJ) ou null : les tâches se présentent par échéance croissante, sans échéance en dernier.
  dueDate: string | null;
  /** [SPEC-PL-4] `manual`: the owner takes the task over, Cerebro's queue leaves it alone. */
  automation: TaskAutomation;
  /** [SPEC-PL-4] When the owner accepted the task; kept through a later analysis. */
  validatedAt: number | null;
  /** [SPEC-PL-6] Place the owner gave the task in the queue by dragging a card; null: the order of the queue. */
  queueRank: number | null;
  /** [SPEC-PL-10] When the owner changed the splitting by hand; the analyses that follow leave it alone. */
  subtasksEditedAt: number | null;
  /** [SPEC-PL-11] Execution settings of the task, or null for the project's. */
  runSettings: TaskRunSettings | null;
  /** [SPEC-PL-1] Verdict, confidence and counts of the analysis; null until a task has an analysis. */
  triage: TaskTriage | null;
  /**
   * [SPEC-PL-7] The run of the task that failed and waits for its owner, as the Pipeline shows it; null when none does.
   * Absent from an older machine.
   */
  failedRun?: { id: string; reason: string | null } | null;
  createdAt: number;
  updatedAt: number;
}

// Regroupement de tâches liées à un même sujet, traitable d'un bloc par une seule session.
export interface Epic {
  id: string;
  projectId: string;
  title: string;
  description: string;
  sourceSessionId: string | null;
  // Epic d'un autre projet que celui-ci traite à sa place (délégation), ou null. La source reste dans son projet.
  originEpicId: string | null;
  // Échéance (date AAAA-MM-JJ) ou null.
  dueDate: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ModelChoice {
  value: string;
  label: string;
  description: string;
  efforts: Effort[];
}

// Catalogue découvert par le serveur ; `efforts` : ceux du modèle par défaut de l'agent.
export interface AgentInfo {
  agent: Agent;
  available: boolean;
  models: ModelChoice[];
  efforts: Effort[];
  // Model used when none is chosen; null when the server does not send one (older remote machines).
  defaultModel: string | null;
}

export interface GitCommitPreview {
  upstream: string;
  commits: { hash: string; subject: string; author: string }[];
  truncated: boolean;
}

export interface GitInfo {
  // False only outside any Git work tree; `error` reports a repository whose state could not be read.
  repository: boolean;
  error?: string;
  branch: string | null;
  dirty: number;
  // Chemins comptés par `dirty`, plafonnés ; absent sur une instance antérieure.
  dirtyFiles?: { paths: string[]; truncated: boolean };
  // Fichiers déjà dans l'index : le commit automatique refuse de partir. Absent sur une instance antérieure.
  staged?: number;
  ahead: number | null;
  // Commits sur l'upstream absents localement (`HEAD..@{upstream}`) ; absent sur une instance antérieure.
  behind?: number | null;
  hasCommits: boolean;
  hasUpstream: boolean;
  // [SPEC-UI-8] Sujet et date (ISO 8601) du commit de `HEAD`, lus par un `git log -1` ; absent sans commit, quand la
  // lecture échoue ou sur une instance antérieure : l'interface affiche alors un tiret.
  lastCommit?: { subject: string; date: string };
  pendingCommits?: GitCommitPreview;
  pendingCommitsError?: string;
  incomingCommits?: GitCommitPreview;
  incomingCommitsError?: string;
}

export type EventsMessage =
  // runEvents : l'instance diffuse epic-run et command-run (absent sur une instance antérieure).
  | {
      type: 'snapshot';
      projects: Project[];
      sessions: Session[];
      tasks: Task[];
      epics: Epic[];
      extensions: Extension[];
      runEvents: boolean;
    }
  | { type: 'session'; session: Session }
  | { type: 'session-deleted'; id: string }
  | { type: 'task'; task: Task }
  | { type: 'task-deleted'; id: string }
  | { type: 'epic'; epic: Epic }
  | { type: 'epic-deleted'; id: string }
  | { type: 'projects'; projects: Project[] }
  | { type: 'extensions'; extensions: Extension[] }
  | { type: 'alert'; session: Session }
  | { type: 'findings-available'; session: Session }
  | { type: 'peers' }
  | { type: 'slack-watches' }
  | { type: 'pipeline-watches' }
  // [SPEC-TP-9] A topic, one of its contributions, a proposal or a lot changed.
  | { type: 'topics' }
  // [SPEC-PL-12] The analysis of a task, its questions or its decisions changed.
  | { type: 'pipeline' }
  // [SPEC-PL-3] A task began to wait for its owner: the page beeps and notifies. A server from before this message sends
  // none.
  | { type: 'owner-call'; call: OwnerCall }
  // [SPEC-AG-7] A scheduled item, one of its runs or the place of a to-do item in the grid changed.
  | { type: 'agenda' }
  | { type: 'git-sync' }
  // [SPEC-UI-1] `ps` cannot be read (the cause, « ps a échoué (code 2) »), or can be again (null). A server from before
  // this message sends none.
  | { type: 'proc-failure'; failure: string | null }
  // [SPEC-PL-19] The whole list, each time it changes, and after the snapshot when it is not empty. A server from before
  // this message sends none.
  | { type: 'quota-proposals'; proposals: QuotaProposal[] }
  | { type: 'epic-run'; run: EpicRun }
  | { type: 'command-run'; run: Omit<CommandRun, 'output'> };

export type TermClientMessage =
  // prompt : le texte est un message de l'utilisateur, que les topics collectent ([SPEC-TP-2]).
  | { type: 'input'; data: string; prompt?: boolean }
  // force : l'application est prévenue du redimensionnement même si la taille ne change pas, et se redessine.
  | { type: 'resize'; cols: number; rows: number; force?: boolean };

export type TermServerMessage =
  | { type: 'snapshot'; data: string }
  | { type: 'output'; data: string }
  | { type: 'exit'; exitCode: number | null }
  // The server could not write an `input` message: `reason` says why, for the person who typed it ([SPEC-UI-5]).
  | { type: 'input-refused'; reason: string }
  // Size of the shared PTY: every client renders at exactly this size, whatever its window.
  | { type: 'size'; cols: number; rows: number };

export function isAgent(v: unknown): v is Agent {
  return (AGENTS as readonly unknown[]).includes(v);
}

export function isMode(v: unknown): v is Mode {
  return (MODES as readonly unknown[]).includes(v);
}

export function isEffort(v: unknown): v is Effort {
  return (EFFORTS as readonly unknown[]).includes(v);
}

export function isStatus(v: unknown): v is Status {
  return v === 'starting' || v === 'running' || v === 'waiting' || v === 'idle' || v === 'exited';
}

function parseLlm(v: unknown): Llm | null {
  if (!isRecord(v) || !isAgent(v.agent)) return null;
  return {
    agent: v.agent,
    model: typeof v.model === 'string' ? v.model : null,
    effort: isEffort(v.effort) ? v.effort : null,
  };
}

// Modes known to this version, in their canonical order.
function modesOf<T extends string>(v: unknown, allowed: readonly T[]): T[] {
  return Array.isArray(v) ? allowed.filter((mode) => v.includes(mode)) : [];
}

// Besoins d'accès connus de cette version, sans doublon, dans leur ordre canonique.
export function parsePersonaNeeds(v: unknown): PersonaNeed[] {
  return modesOf(v, PERSONA_NEEDS);
}

export function parseProjectSlackSettings(v: unknown): ProjectSlackSettings | null {
  if (!isRecord(v) || (v.mode !== 'off' && v.mode !== 'custom')) return null;
  const live = modesOf(v.watchDeliveryLive, WATCH_DELIVERIES);
  return {
    mode: v.mode,
    waiting: v.waiting === true,
    idle: v.idle === true,
    agentMessages: v.agentMessages === true,
    watchDeliveryLive: live.length > 0 ? live : ['inject'],
    watchDeliveryEnded: modesOf(v.watchDeliveryEnded, WATCH_ENDED_DELIVERIES),
  };
}

function parseCouncilComposition(v: unknown): CouncilComposition | null {
  if (!isRecord(v) || typeof v.name !== 'string' || !Array.isArray(v.personaIds)) return null;
  return { name: v.name, personaIds: v.personaIds.filter((id): id is string => typeof id === 'string') };
}

export function parseCouncilSettings(v: unknown): CouncilSettings | null {
  if (!isRecord(v) || !isRecord(v.assignments) || !Array.isArray(v.defaultPersonaIds)) return null;
  const chairman = parseLlm(v.chairman);
  if (chairman === null) return null;
  const assignments: Record<string, Llm> = {};
  for (const [personaId, raw] of Object.entries(v.assignments)) {
    const llm = parseLlm(raw);
    if (llm !== null) assignments[personaId] = llm;
  }
  const defaultPersonaIds = v.defaultPersonaIds.filter((id): id is string => typeof id === 'string');
  return {
    assignments,
    defaultPersonaIds,
    chairman,
    readProject: v.readProject !== false,
    // Absent des serveurs antérieurs aux compositions et des runs lancés avant elles.
    compositions: parseItems(v.compositions, parseCouncilComposition),
  };
}

export function parsePersona(v: unknown): Persona | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const name = asString(v.name);
  const prompt = asString(v.prompt);
  if (id === null || name === null || prompt === null) return null;
  const createdAt = asNumber(v.createdAt) ?? 0;
  return {
    id,
    name,
    prompt,
    description: asString(v.description) ?? '',
    needs: parsePersonaNeeds(v.needs),
    builtin: v.builtin === true,
    createdAt,
    updatedAt: asNumber(v.updatedAt) ?? createdAt,
  };
}

export function parsePersonaList(v: unknown): Persona[] {
  return parseItems(v, parsePersona);
}

const COUNCIL_STATUSES: readonly CouncilStatus[] = ['running', 'succeeded', 'failed', 'cancelled', 'interrupted'];
const COUNCIL_PHASES: readonly CouncilPhase[] = ['answering', 'reviewing', 'synthesizing', 'finished'];

function parseAdvisor(v: unknown): Advisor | null {
  if (!isRecord(v)) return null;
  const llm = parseLlm(v);
  const personaId = asString(v.personaId);
  const name = asString(v.name);
  if (llm === null || personaId === null || name === null) return null;
  return {
    ...llm,
    personaId,
    name,
    description: asString(v.description) ?? '',
    prompt: asString(v.prompt) ?? '',
    needs: parsePersonaNeeds(v.needs),
  };
}

function parseCouncilAnswer(v: unknown): CouncilAnswer | null {
  if (!isRecord(v)) return null;
  const advisorId = asString(v.advisorId);
  if (advisorId === null) return null;
  return {
    advisorId,
    text: asString(v.text),
    error: asString(v.error),
    startedAt: asNumber(v.startedAt) ?? 0,
    finishedAt: asNumber(v.finishedAt),
  };
}

function parseCouncilReview(v: unknown): CouncilReview | null {
  if (!isRecord(v)) return null;
  const advisorId = asString(v.advisorId);
  if (advisorId === null) return null;
  const ranking = Array.isArray(v.ranking)
    ? v.ranking.flatMap((r) =>
        isRecord(r) && typeof r.letter === 'string' ? [{ letter: r.letter, reason: asString(r.reason) ?? '' }] : [],
      )
    : [];
  return {
    advisorId,
    ranking,
    blindSpot: asString(v.blindSpot),
    missed: asString(v.missed),
    error: asString(v.error),
    startedAt: asNumber(v.startedAt) ?? 0,
    finishedAt: asNumber(v.finishedAt),
  };
}

function parseCouncilImage(v: unknown): CouncilImage | null {
  if (!isRecord(v)) return null;
  const n = asNumber(v.n);
  const path = asString(v.path);
  return n === null || path === null ? null : { n, path };
}

function parseCouncilSynthesis(v: unknown): CouncilSynthesis | null {
  if (!isRecord(v)) return null;
  return {
    agreements: asString(v.agreements) ?? '',
    disagreements: asString(v.disagreements) ?? '',
    blindSpots: asString(v.blindSpots) ?? '',
    recommendation: asString(v.recommendation) ?? '',
    firstAction: asString(v.firstAction) ?? '',
  };
}

function parseCouncilOutcome(v: unknown): CouncilOutcome | null {
  if (!isRecord(v)) return null;
  const text = asString(v.text);
  const recordedAt = asNumber(v.recordedAt);
  if (text === null || recordedAt === null) return null;
  return { text, verdict: COUNCIL_VERDICTS.find((verdict) => verdict === v.verdict) ?? null, recordedAt };
}

export function parseCouncilRun(v: unknown): CouncilRun | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const question = asString(v.question);
  const settings = parseCouncilSettings(v.settings);
  const status = COUNCIL_STATUSES.find((s) => s === v.status);
  const phase = COUNCIL_PHASES.find((p) => p === v.phase);
  const startedAt = asNumber(v.startedAt);
  if (
    id === null ||
    question === null ||
    settings === null ||
    status === undefined ||
    phase === undefined ||
    startedAt === null
  )
    return null;
  const letters: Record<string, string> = {};
  if (isRecord(v.letters)) {
    for (const [advisorId, letter] of Object.entries(v.letters))
      if (typeof letter === 'string') letters[advisorId] = letter;
  }
  return {
    id,
    projectId: asString(v.projectId),
    origin: v.origin === 'slack' ? 'slack' : 'web',
    question,
    context: asString(v.context) ?? '',
    images: parseItems(v.images, parseCouncilImage),
    readProject: v.readProject === true,
    webAccess: v.webAccess === true,
    settings,
    advisors: parseItems(v.advisors, parseAdvisor),
    status,
    phase,
    letters,
    answers: parseItems(v.answers, parseCouncilAnswer),
    reviews: parseItems(v.reviews, parseCouncilReview),
    synthesis: parseCouncilSynthesis(v.synthesis),
    error: asString(v.error),
    startedAt,
    finishedAt: asNumber(v.finishedAt),
    outcome: parseCouncilOutcome(v.outcome),
  };
}

export function parseCouncilRunList(v: unknown): CouncilRun[] {
  return parseItems(v, parseCouncilRun);
}

export function parseProject(v: unknown): Project | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const name = asString(v.name);
  const path = asString(v.path);
  const createdAt = asNumber(v.createdAt);
  if (id === null || name === null || path === null || createdAt === null) return null;
  const color = typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color) ? v.color : null;
  // Compatibilité avec les machines qui ne mémorisent pas encore les réglages de lancement.
  const saved = isRecord(v.sessionDefaults) ? v.sessionDefaults : {};
  const sessionDefaults: SessionDefaults = {
    agent: isAgent(saved.agent) ? saved.agent : DEFAULT_SESSION_DEFAULTS.agent,
    mode: parseMode(saved.mode) ?? DEFAULT_SESSION_DEFAULTS.mode,
    model: typeof saved.model === 'string' ? saved.model : null,
    effort: isEffort(saved.effort) ? saved.effort : null,
    prompt: typeof saved.prompt === 'string' ? saved.prompt : '',
  };
  const commit = isRecord(v.commitSettings) ? v.commitSettings : {};
  const commitAgent = isAgent(commit.agent) ? commit.agent : sessionDefaults.agent;
  const commitSettings: CommitSettings = {
    agent: commitAgent,
    model:
      typeof commit.model === 'string'
        ? commit.model
        : !('model' in commit) && commitAgent === 'claude'
          ? DEFAULT_COMMIT_SETTINGS.model
          : null,
    effort: isEffort(commit.effort) ? commit.effort : null,
    strategy: commit.strategy === 'atomic' ? 'atomic' : 'single',
  };
  // Absent des serveurs antérieurs à la résolution des fichiers par une session.
  const resolution = isRecord(v.resolutionSettings) ? v.resolutionSettings : {};
  const resolutionSettings: ResolutionSettings = {
    agent: isAgent(resolution.agent) ? resolution.agent : 'claude',
    mode: parseMode(resolution.mode) ?? 'auto',
    model: typeof resolution.model === 'string' ? resolution.model : null,
    effort: isEffort(resolution.effort) ? resolution.effort : null,
  };
  const workspaceMode: WorkspaceMode = v.workspaceMode === 'shared' ? 'shared' : 'isolated';
  const councilSettings = parseCouncilSettings(v.councilSettings);
  // Absent des serveurs antérieurs aux réglages Slack par projet.
  const slackSettings = parseProjectSlackSettings(v.slackSettings);
  // Absent des serveurs antérieurs aux chemins régénérables déclarés.
  const regenerablePaths = Array.isArray(v.regenerablePaths)
    ? v.regenerablePaths.filter((item): item is string => typeof item === 'string')
    : [];
  const extensionIds = Array.isArray(v.extensionIds)
    ? v.extensionIds.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    id,
    name,
    path,
    color,
    sessionDefaults,
    commitSettings,
    resolutionSettings,
    councilSettings,
    slackSettings,
    workspaceMode,
    // Absent des serveurs antérieurs au push automatique.
    autoPush: v.autoPush === true,
    regenerablePaths,
    extensionIds,
    // Absent des serveurs antérieurs à l'épingle des projets.
    pinned: v.pinned === true,
    // Absent des serveurs antérieurs à la mise en pause des projets.
    paused: v.paused === true,
    // Absent des serveurs antérieurs à l'analyse des tâches : les défauts.
    automationSettings: parseAutomationSettings(v.automationSettings),
    // Absent des serveurs antérieurs au planificateur : les défauts.
    planningSettings: parsePlanningSettings(v.planningSettings),
    // Absent des serveurs antérieurs aux topics : les défauts.
    topicSettings: parseTopicProjectSettings(v.topicSettings),
    createdAt,
  };
}

function parseMcpTransport(v: unknown): McpTransport | null {
  if (!isRecord(v)) return null;
  if (v.type === 'http') {
    const url = asString(v.url);
    if (url === null) return null;
    const headerNames = Array.isArray(v.headerNames)
      ? v.headerNames.filter((item): item is string => typeof item === 'string')
      : [];
    return { type: 'http', url, headerNames };
  }
  if (v.type === 'stdio') {
    const command = asString(v.command);
    if (command === null) return null;
    const args = Array.isArray(v.args) ? v.args.filter((item): item is string => typeof item === 'string') : [];
    const envNames = Array.isArray(v.envNames)
      ? v.envNames.filter((item): item is string => typeof item === 'string')
      : [];
    return { type: 'stdio', command, args, envNames };
  }
  return null;
}

function parseDiscoveredSkill(v: unknown): DiscoveredSkill | null {
  if (!isRecord(v)) return null;
  const name = asString(v.name);
  if (name === null) return null;
  return { name, description: asString(v.description) ?? '' };
}

export function parseExtension(v: unknown): Extension | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const name = asString(v.name);
  if (id === null || name === null) return null;
  const createdAt = asNumber(v.createdAt) ?? 0;
  const updatedAt = asNumber(v.updatedAt) ?? createdAt;
  const description = asString(v.description) ?? '';
  if (v.kind === 'mcp') {
    const transport = parseMcpTransport(v.transport);
    if (transport === null) return null;
    return {
      id,
      kind: 'mcp',
      name,
      description,
      transport,
      createdAt,
      updatedAt,
    };
  }
  if (v.kind === 'skill') {
    const path = asString(v.path);
    if (path === null) return null;
    return {
      id,
      kind: 'skill',
      name,
      description,
      path,
      skills: parseItems(v.skills, parseDiscoveredSkill),
      missing: v.missing === true,
      createdAt,
      updatedAt,
    };
  }
  return null;
}

export function parseExtensionList(v: unknown): Extension[] {
  return parseItems(v, parseExtension);
}

function parseQuestion(v: unknown): AgentQuestion | null {
  if (!isRecord(v) || typeof v.question !== 'string' || !Array.isArray(v.options)) return null;
  const options = v.options.flatMap((option): QuestionOption[] =>
    isRecord(option) && typeof option.label === 'string'
      ? [
          {
            label: option.label,
            description: typeof option.description === 'string' ? option.description : null,
            preview: typeof option.preview === 'string' ? option.preview : null,
          },
        ]
      : [],
  );
  return {
    question: v.question,
    header: typeof v.header === 'string' ? v.header : null,
    multiSelect: v.multiSelect === true,
    options,
  };
}

/** Détail d'attention reçu d'une autre instance ou relu en base ; null quand il est absent ou illisible. */
export function parseAttentionDetail(v: unknown): AttentionDetail | null {
  if (!isRecord(v)) return null;
  if (v.kind === 'questions' && Array.isArray(v.questions)) {
    const questions = v.questions.map(parseQuestion);
    return questions.length > 0 && questions.every((question) => question !== null)
      ? { kind: 'questions', questions: questions as AgentQuestion[] }
      : null;
  }
  if (v.kind === 'permission') {
    return {
      kind: 'permission',
      tool: typeof v.tool === 'string' ? v.tool : null,
      summary: typeof v.summary === 'string' ? v.summary : null,
    };
  }
  if (v.kind === 'turn' && typeof v.message === 'string')
    return { kind: 'turn', message: v.message, ...(typeof v.asked === 'string' ? { asked: v.asked } : {}) };
  return null;
}

export function parseSession(v: unknown): Session | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const projectId = asString(v.projectId);
  const title = asString(v.title);
  const prompt = asString(v.prompt);
  const createdAt = asNumber(v.createdAt);
  const updatedAt = asNumber(v.updatedAt);
  if (
    id === null ||
    projectId === null ||
    title === null ||
    prompt === null ||
    createdAt === null ||
    updatedAt === null ||
    !isAgent(v.agent) ||
    !isMode(v.mode) ||
    !isStatus(v.status) ||
    typeof v.attention !== 'boolean'
  ) {
    return null;
  }
  const attentionReason = asNullableString(v.attentionReason);
  const agentSessionId = asNullableString(v.agentSessionId);
  const exitCode = asNullableNumber(v.exitCode);
  if (attentionReason === undefined || agentSessionId === undefined || exitCode === undefined) {
    return null;
  }
  // Absents des serveurs antérieurs (machines distantes) : défaut de l'agent.
  const model = typeof v.model === 'string' ? v.model : null;
  const effort = isEffort(v.effort) ? v.effort : null;
  const worktree = parseSessionWorktree(v.worktree);
  return {
    id,
    projectId,
    agent: v.agent,
    mode: v.mode,
    model,
    effort,
    prompt,
    title,
    status: v.status,
    attention: v.attention,
    protected: v.protected === true,
    pinned: v.pinned === true,
    attentionReason,
    // Absent des serveurs antérieurs au détail d'attention.
    attentionDetail: parseAttentionDetail(v.attentionDetail),
    agentSessionId,
    exitCode,
    createdAt,
    updatedAt,
    worktree,
    // Serveurs antérieurs : le lien peut encore être retrouvé par les tâches.
    epic:
      isRecord(v.epic) && typeof v.epic.id === 'string' && typeof v.epic.title === 'string'
        ? { id: v.epic.id, title: v.epic.title }
        : null,
    pendingFindings:
      typeof v.pendingFindings === 'number' && Number.isSafeInteger(v.pendingFindings) && v.pendingFindings >= 0
        ? v.pendingFindings
        : 0,
    openSubtasks:
      typeof v.openSubtasks === 'number' && Number.isSafeInteger(v.openSubtasks) && v.openSubtasks >= 0
        ? v.openSubtasks
        : 0,
    // Absent des serveurs antérieurs, et laissé absent quand il est illisible : la colonne Suivi retombe sur `openSubtasks`.
    ...parseSessionSubtasks(v.subtasks),
    extensionIds: Array.isArray(v.extensionIds)
      ? v.extensionIds.filter((item): item is string => typeof item === 'string')
      : [],
    // Absent des serveurs antérieurs aux options de lancement Claude.
    claudeOptions: parseClaudeOptions(v.claudeOptions),
    // Absent des serveurs antérieurs aux comptes Claude : compte principal.
    claudeAccount: typeof v.claudeAccount === 'string' ? v.claudeAccount : null,
    // Absent des serveurs antérieurs au planificateur : une session qui n'en est pas une de sous-tâche.
    subtaskId: typeof v.subtaskId === 'string' ? v.subtaskId : null,
  };
}

function parseSessionSubtasks(v: unknown): { subtasks?: SessionSubtasks } {
  if (!isRecord(v)) return {};
  const { done, total } = v;
  if (typeof done !== 'number' || typeof total !== 'number') return {};
  if (!Number.isSafeInteger(done) || !Number.isSafeInteger(total) || done < 0 || done > total) return {};
  return { subtasks: { done, total } };
}

// Absent des serveurs antérieurs : la session s'affiche sans worktree.
function parseSessionWorktree(v: unknown): SessionWorktree | null {
  if (!isRecord(v)) return null;
  const name = asString(v.name);
  const path = asString(v.path);
  if (name === null || path === null) return null;
  return {
    name,
    path,
    branch: typeof v.branch === 'string' ? v.branch : null,
    removed: v.removed === true,
    removedAt: typeof v.removedAt === 'number' ? v.removedAt : null,
    removedAutomatically: v.removedAutomatically === true,
  };
}

export function parseTask(v: unknown): Task | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const projectId = asString(v.projectId);
  const text = asString(v.text);
  const createdAt = asNumber(v.createdAt);
  const updatedAt = asNumber(v.updatedAt);
  const sessionId = asNullableString(v.sessionId);
  const sourceSessionId = asNullableString(v.sourceSessionId);
  const dependsOn = Array.isArray(v.dependsOn) ? v.dependsOn.filter((d): d is string => typeof d === 'string') : [];
  // Serveur antérieur aux epics (machine distante) : aucune.
  const epicId = typeof v.epicId === 'string' ? v.epicId : null;
  // Serveur antérieur à la délégation entre projets : aucune.
  const originTaskId = typeof v.originTaskId === 'string' ? v.originTaskId : null;
  // Serveur antérieur aux échéances : aucune.
  const dueDate = typeof v.dueDate === 'string' ? v.dueDate : null;
  if (
    id === null ||
    projectId === null ||
    text === null ||
    createdAt === null ||
    updatedAt === null ||
    sessionId === undefined ||
    sourceSessionId === undefined ||
    (v.status !== 'todo' && v.status !== 'started' && v.status !== 'done')
  ) {
    return null;
  }
  const execution: TaskExecution =
    isRecord(v.execution) && v.execution.type === 'command' && typeof v.execution.commandId === 'string'
      ? {
          type: 'command',
          commandId: v.execution.commandId,
          completion: v.execution.completion === 'exit-zero' ? 'exit-zero' : 'manual',
        }
      : { type: 'llm' };
  return {
    id,
    projectId,
    text,
    execution,
    status: v.status,
    sessionId,
    sourceSessionId,
    dependsOn,
    epicId,
    originTaskId,
    dueDate,
    // Serveur antérieur à l'analyse des tâches ([SPEC-PL-15]) : `auto`, jamais validée, aucun réglage propre.
    automation: v.automation === 'manual' ? 'manual' : 'auto',
    validatedAt: typeof v.validatedAt === 'number' ? v.validatedAt : null,
    // Serveur antérieur au planificateur ([SPEC-PL-15]) : ni rang manuel, ni découpage modifié à la main.
    queueRank: typeof v.queueRank === 'number' ? v.queueRank : null,
    subtasksEditedAt: typeof v.subtasksEditedAt === 'number' ? v.subtasksEditedAt : null,
    runSettings: parseTaskRunSettings(v.runSettings),
    triage: parseTaskTriage(v.triage),
    failedRun:
      isRecord(v.failedRun) && typeof v.failedRun.id === 'string'
        ? { id: v.failedRun.id, reason: typeof v.failedRun.reason === 'string' ? v.failedRun.reason : null }
        : null,
    createdAt,
    updatedAt,
  };
}

export function parseEpic(v: unknown): Epic | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const projectId = asString(v.projectId);
  const title = asString(v.title);
  const description = typeof v.description === 'string' ? v.description : '';
  const sourceSessionId = asNullableString(v.sourceSessionId);
  const originEpicId = typeof v.originEpicId === 'string' ? v.originEpicId : null;
  const dueDate = typeof v.dueDate === 'string' ? v.dueDate : null;
  const createdAt = asNumber(v.createdAt);
  const updatedAt = asNumber(v.updatedAt);
  if (
    id === null ||
    projectId === null ||
    title === null ||
    sourceSessionId === undefined ||
    createdAt === null ||
    updatedAt === null
  ) {
    return null;
  }
  return { id, projectId, title, description, sourceSessionId, originEpicId, dueDate, createdAt, updatedAt };
}

export function parseEpicList(v: unknown): Epic[] {
  return parseItems(v, parseEpic);
}

export function parseTaskList(v: unknown): Task[] {
  return parseItems(v, parseTask);
}

export function parseProjectList(v: unknown): Project[] {
  return parseItems(v, parseProject);
}

export function parseSessionList(v: unknown): Session[] {
  return parseItems(v, parseSession);
}

function parseCommitPreview(preview: unknown): GitCommitPreview | undefined | 'invalid' {
  if (
    !isRecord(preview) ||
    typeof preview.upstream !== 'string' ||
    typeof preview.truncated !== 'boolean' ||
    !Array.isArray(preview.commits)
  )
    return undefined;
  const commits: GitCommitPreview['commits'] = [];
  for (const commit of preview.commits) {
    if (
      !isRecord(commit) ||
      typeof commit.hash !== 'string' ||
      typeof commit.subject !== 'string' ||
      typeof commit.author !== 'string'
    )
      return 'invalid';
    commits.push({ hash: commit.hash, subject: commit.subject, author: commit.author });
  }
  return { upstream: preview.upstream, truncated: preview.truncated, commits };
}

export function parseGitInfo(v: unknown): GitInfo | null {
  if (!isRecord(v)) return null;
  let branch: string | null;
  if (v.branch === null) branch = null;
  else if (typeof v.branch === 'string') branch = v.branch;
  else return null;
  if (typeof v.dirty !== 'number' || !Number.isFinite(v.dirty)) return null;
  let ahead: number | null;
  if (v.ahead === null) ahead = null;
  else if (typeof v.ahead === 'number' && Number.isFinite(v.ahead)) ahead = v.ahead;
  else return null;
  let behind: number | null | undefined;
  if (v.behind === undefined) behind = undefined;
  else if (v.behind === null) behind = null;
  else if (typeof v.behind === 'number' && Number.isFinite(v.behind)) behind = v.behind;
  else return null;
  // Serveurs antérieurs : ne pas déduire de ahead=null qu'il y a des commits à publier.
  if (v.hasCommits !== undefined && typeof v.hasCommits !== 'boolean') return null;
  if (v.hasUpstream !== undefined && typeof v.hasUpstream !== 'boolean') return null;
  const hasCommits = v.hasCommits ?? ahead !== null;
  const hasUpstream = v.hasUpstream ?? ahead !== null;
  if (v.repository !== undefined && typeof v.repository !== 'boolean') return null;
  // Serveurs antérieurs : seul le dépôt absent renvoyait une branche nulle.
  const repository = v.repository ?? branch !== null;
  const error = typeof v.error === 'string' ? v.error : undefined;
  const pendingCommits = parseCommitPreview(v.pendingCommits);
  if (pendingCommits === 'invalid') return null;
  const pendingCommitsError = typeof v.pendingCommitsError === 'string' ? v.pendingCommitsError : undefined;
  const incomingCommits = parseCommitPreview(v.incomingCommits);
  if (incomingCommits === 'invalid') return null;
  const incomingCommitsError = typeof v.incomingCommitsError === 'string' ? v.incomingCommitsError : undefined;
  // Une liste mal formée est ignorée : le compteur et le reste de l'état Git restent affichés.
  const files = v.dirtyFiles;
  const dirtyFiles =
    isRecord(files) &&
    typeof files.truncated === 'boolean' &&
    Array.isArray(files.paths) &&
    files.paths.every((path) => typeof path === 'string')
      ? { paths: files.paths as string[], truncated: files.truncated }
      : undefined;
  const staged = typeof v.staged === 'number' && Number.isSafeInteger(v.staged) && v.staged >= 0 ? v.staged : undefined;
  // Un dernier commit mal formé est ignoré, comme la liste ci-dessus : le reste de l'état Git reste affiché.
  const last = v.lastCommit;
  const lastCommit =
    isRecord(last) &&
    typeof last.subject === 'string' &&
    typeof last.date === 'string' &&
    Number.isFinite(Date.parse(last.date))
      ? { subject: last.subject, date: last.date }
      : undefined;
  return {
    repository,
    ...(error ? { error } : {}),
    branch,
    dirty: v.dirty,
    ...(dirtyFiles ? { dirtyFiles } : {}),
    ...(staged !== undefined ? { staged } : {}),
    ahead,
    ...(behind !== undefined ? { behind } : {}),
    hasCommits,
    hasUpstream,
    ...(lastCommit ? { lastCommit } : {}),
    ...(pendingCommits ? { pendingCommits } : {}),
    ...(pendingCommitsError ? { pendingCommitsError } : {}),
    ...(incomingCommits ? { incomingCommits } : {}),
    ...(incomingCommitsError ? { incomingCommitsError } : {}),
  };
}

/** Réponse de GET /api/projects/git : compteur `behind` par identifiant de projet. */
export function parseProjectGitMap(v: unknown): Record<string, number> | null {
  if (!isRecord(v)) return null;
  const out: Record<string, number> = {};
  for (const [id, entry] of Object.entries(v)) {
    if (isRecord(entry) && typeof entry.behind === 'number' && Number.isSafeInteger(entry.behind) && entry.behind >= 0)
      out[id] = entry.behind;
  }
  return out;
}

// Raison affichée sur le bouton Push désactivé ; null quand un push peut aboutir.
// Une HEAD détachée n'a ni branche ni upstream, et startPush la refuse toujours.
export function pushBlockedReason(git: GitInfo): string | null {
  if (git.branch === null) return 'HEAD détachée : choisissez une branche pour pousser';
  return (git.ahead ?? 0) > 0 || (git.hasCommits && !git.hasUpstream) ? null : 'Rien à pousser';
}

// Raison affichée sur le bouton Pull désactivé ; null quand le dépôt est propre sur une branche suivie.
export function pullBlockedReason(git: GitInfo): string | null {
  if (git.branch === null) return 'HEAD détachée : choisissez une branche pour tirer';
  if (git.dirty > 0) return 'Modifications en attente : commitez ou annulez-les avant de tirer';
  if (!git.hasUpstream) return 'Pas d’upstream configuré pour cette branche';
  return null;
}

export function parseScreenLines(v: unknown): string[] | null {
  if (!isRecord(v) || !Array.isArray(v.lines)) return null;
  const lines: string[] = [];
  for (const line of v.lines) {
    if (typeof line !== 'string') return null;
    lines.push(line);
  }
  return lines;
}

function parseEfforts(v: unknown): Effort[] {
  return Array.isArray(v) ? v.filter(isEffort) : [];
}

function parseModelChoices(v: unknown): ModelChoice[] {
  if (!Array.isArray(v)) return [];
  const out: ModelChoice[] = [];
  for (const item of v) {
    if (!isRecord(item) || typeof item.value !== 'string' || typeof item.label !== 'string') continue;
    const description = typeof item.description === 'string' ? item.description : '';
    out.push({ value: item.value, label: item.label, description, efforts: parseEfforts(item.efforts) });
  }
  return out;
}

export function parseAgentInfoList(v: unknown): AgentInfo[] {
  if (!Array.isArray(v)) return [];
  const out: AgentInfo[] = [];
  for (const item of v) {
    if (!isRecord(item) || !isAgent(item.agent) || typeof item.available !== 'boolean') continue;
    out.push({
      agent: item.agent,
      available: item.available,
      models: parseModelChoices(item.models),
      efforts: parseEfforts(item.efforts),
      defaultModel: typeof item.defaultModel === 'string' ? item.defaultModel : null,
    });
  }
  return out;
}

export function parseEventsMessage(v: unknown): EventsMessage | null {
  if (!isRecord(v) || typeof v.type !== 'string') return null;
  switch (v.type) {
    case 'snapshot':
      return {
        type: 'snapshot',
        projects: parseProjectList(v.projects),
        sessions: parseSessionList(v.sessions),
        tasks: parseTaskList(v.tasks),
        epics: parseEpicList(v.epics),
        extensions: parseExtensionList(v.extensions),
        runEvents: v.runEvents === true,
      };
    case 'session': {
      const session = parseSession(v.session);
      return session ? { type: 'session', session } : null;
    }
    case 'session-deleted': {
      const id = asString(v.id);
      return id ? { type: 'session-deleted', id } : null;
    }
    case 'task': {
      const task = parseTask(v.task);
      return task ? { type: 'task', task } : null;
    }
    case 'task-deleted': {
      const id = asString(v.id);
      return id ? { type: 'task-deleted', id } : null;
    }
    case 'epic': {
      const epic = parseEpic(v.epic);
      return epic ? { type: 'epic', epic } : null;
    }
    case 'epic-deleted': {
      const id = asString(v.id);
      return id ? { type: 'epic-deleted', id } : null;
    }
    case 'projects':
      return { type: 'projects', projects: parseProjectList(v.projects) };
    case 'extensions':
      return { type: 'extensions', extensions: parseExtensionList(v.extensions) };
    case 'alert':
    case 'findings-available': {
      const session = parseSession(v.session);
      return session ? { type: v.type, session } : null;
    }
    case 'peers':
      return { type: 'peers' };
    case 'slack-watches':
      return { type: 'slack-watches' };
    case 'pipeline-watches':
      return { type: 'pipeline-watches' };
    case 'topics':
      return { type: 'topics' };
    case 'pipeline':
      return { type: 'pipeline' };
    case 'owner-call': {
      const call = parseOwnerCall(v.call);
      return call === null ? null : { type: 'owner-call', call };
    }
    case 'agenda':
      return { type: 'agenda' };
    case 'git-sync':
      return { type: 'git-sync' };
    case 'proc-failure':
      return v.failure === null || (typeof v.failure === 'string' && v.failure !== '')
        ? { type: 'proc-failure', failure: v.failure }
        : null;
    case 'quota-proposals':
      return Array.isArray(v.proposals)
        ? { type: 'quota-proposals', proposals: parseQuotaProposals(v.proposals) }
        : null;
    // Runs d'epic et de commande : le serveur et cette interface partagent leur type.
    case 'epic-run':
      return isRecord(v.run) &&
        typeof v.run.id === 'string' &&
        typeof v.run.epicId === 'string' &&
        typeof v.run.startedAt === 'number'
        ? { type: 'epic-run', run: v.run as unknown as EpicRun }
        : null;
    case 'command-run':
      return isRecord(v.run) &&
        typeof v.run.id === 'string' &&
        typeof v.run.taskId === 'string' &&
        typeof v.run.status === 'string'
        ? { type: 'command-run', run: v.run as unknown as Omit<CommandRun, 'output'> }
        : null;
    default:
      return null;
  }
}

export function parseTermServerMessage(v: unknown): TermServerMessage | null {
  if (!isRecord(v) || typeof v.type !== 'string') return null;
  if (v.type === 'snapshot' || v.type === 'output') {
    const data = asString(v.data);
    if (data === null) return null;
    return { type: v.type, data };
  }
  if (v.type === 'input-refused') {
    const reason = asString(v.reason);
    return reason === null || reason === '' ? null : { type: 'input-refused', reason };
  }
  if (v.type === 'size') {
    const { cols, rows } = v;
    if (typeof cols !== 'number' || typeof rows !== 'number') return null;
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return null;
    return { type: 'size', cols, rows };
  }
  if (v.type === 'exit') {
    if (!('exitCode' in v) || v.exitCode === undefined) return { type: 'exit', exitCode: null };
    const exitCode = asNullableNumber(v.exitCode);
    if (exitCode === undefined) return { type: 'exit', exitCode: null };
    return { type: 'exit', exitCode };
  }
  return null;
}
