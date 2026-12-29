import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { modeArgs, tuningArgs, type Tuning } from './agent-args.ts';
import { readCodexString } from './codex-config.ts';
import { HOOK_SCRIPT, SLACK_ENABLED, SLACK_WATCH_ENABLED } from './config.ts';
import { tomlKey } from './mcp.ts';
import {
  AGENT_COMMAND,
  AGENTS,
  RESERVED_EXTENSION_NAME,
  type Agent,
  type ClaudeOptions,
  type Mode,
} from '../shared/types.ts';

export type { Tuning } from './agent-args.ts';

const execFileAsync = promisify(execFile);
// [SPEC-MCP-1] Shared by the four agents: tools are named as the server declares them, never with one agent's prefix.
// Parameters are described by the schemas of the tools; only the rules they cannot carry are written here.
const ASK_INSTRUCTIONS =
  "Tu tournes dans Cerebro. Ses outils MCP `cerebro_*` sont l'interface normale de cette session avec lui. Pour une question dont la réponse conditionne la suite, appelle `cerebro_notify` avec `ask: true` puis termine ton tour, même si l'outil signale que Slack est indisponible : la réponse arrivera comme prochain message. Les questions sémantiques et blocages métier restent à expliquer par toi. Une fin de tour ne prouve jamais la réussite d'une tâche.";
const NOTIFY_INSTRUCTIONS =
  "Les fins de tour et résultats connus sont notifiés automatiquement selon les préférences de l'utilisateur. Réserve `cerebro_notify` avec `ask: false` aux messages apportant un contexte supplémentaire utile, sans répéter ces alertes factuelles.";
const SLACK_WATCH_INSTRUCTIONS =
  'Par défaut, Cerebro surveille les fils Slack où cette session poste avec le connecteur Slack : les réponses des autres y arrivent seules comme prochain message. Ne lance donc aucune boucle pour surveiller Slack. Pour suivre un fil ou un canal existant, donne son permalien à `cerebro_watch` (cible `slack`).';
// [SPEC-PW-5] Toujours donnée : glab et gh sont vérifiés à l'ajout, avec un message d'erreur pour l'agent.
const PIPELINE_WATCH_INSTRUCTIONS =
  "Pour attendre la fin d'un pipeline GitLab ou d'un run GitHub Actions, donne son URL (pipeline, merge request, run ou pull request) à `cerebro_watch` (cible `pipeline`) puis termine ton tour : Cerebro lit son état sans modèle et t'envoie l'état final, la durée et les jobs en échec comme prochain message. Ne relis pas son état en boucle avec glab ou gh et n'attends pas avec sleep.";
const BACKLOG_INSTRUCTIONS =
  "Cerebro tient un backlog de tâches par projet, accessible par `cerebro_backlog`. Si l'utilisateur demande d'y mettre des éléments (par exemple les findings d'une review), ajoute une tâche par élément ; chacune doit se suffire à elle-même (fichier:ligne, problème, scénario, correctif attendu), car elle sera confiée telle quelle à une nouvelle session. Quand plusieurs tâches relèvent d'un même sujet, regroupe-les dans un epic dont la description porte le contexte commun : l'utilisateur peut le traiter d'un bloc, mais chaque tâche reste autonome. Le backlog d'un autre projet (par exemple une limite de Cerebro lui-même repérée en travaillant ici) n'est ouvert qu'à l'ajout et à la consultation. Si l'utilisateur te demande de retrouver dans le backlog les tâches ou epics qu'il traite, ou prévoit de traiter, dans cette session (travail commencé sans passer par le backlog) : consulte les textes complets des tâches et des epics, propose-lui la liste (identifiant, titre, raison du rapprochement) et ne les rattache avec `claim` qu'après sa validation ; `done` clôt une tâche rattachée une fois le travail terminé et vérifié, `release` rend au backlog une tâche rattachée par erreur.";
const SESSION_TASK_INSTRUCTIONS =
  "Pour un travail comportant plusieurs sous-tâches ou sous-objectifs, tiens une liste synthétique et exhaustive dans le suivi persistant de cette session avec `cerebro_tasks`. Relis-la (`list`) au début du travail, après une reprise ou une compaction et avant ton bilan final. Ajoute les points importants à mesure qu'ils sont recensés, puis actualise leur statut pendant le travail. Renseigne une note de résultat, de vérification ou de blocage quand elle est utile. Marque `done` uniquement le travail effectivement réalisé et vérifié ; une fin de tour ou l'arrêt de la session ne clôture rien. Conserve les éléments terminés et utilise `cancelled` pour les objectifs abandonnés, avec la raison ; réserve `delete` aux erreurs de saisie ou doublons. Ce suivi appartient à la conversation, sans créer ni clôturer de tâches du backlog du projet.";
const TOPIC_INSTRUCTIONS =
  "Pour le contexte d'un sujet en cours, `cerebro_topic` liste les topics actifs, ceux que suit cette session en tête, et donne la synthèse complète de l'un d'eux.";
const USAGE_INSTRUCTIONS =
  'Les quotas restants des comptes Claude, Codex, Gemini et Grok de cette machine se lisent avec `cerebro_usage`.';
const CLI_FALLBACK_INSTRUCTIONS =
  'En repli, dans un terminal, un sous-processus ou une session sans ces outils MCP, les commandes `cerebro-*` du `PATH` (`cerebro-tasks`, `cerebro-backlog`, `cerebro-notify`, `cerebro-pipeline-watch`…) rendent les mêmes services et leur aide en donne la syntaxe.';
// La question bloquante est marquée dans Cerebro même sans Slack ([SPEC-PL-18]) ; les messages de contexte exigent
// Slack, et la surveillance Slack le jeton utilisateur.
export const AGENT_INSTRUCTIONS = [
  ASK_INSTRUCTIONS,
  ...(SLACK_ENABLED ? [NOTIFY_INSTRUCTIONS] : []),
  ...(SLACK_WATCH_ENABLED ? [SLACK_WATCH_INSTRUCTIONS] : []),
  PIPELINE_WATCH_INSTRUCTIONS,
  BACKLOG_INSTRUCTIONS,
  SESSION_TASK_INSTRUCTIONS,
  TOPIC_INSTRUCTIONS,
  USAGE_INSTRUCTIONS,
  CLI_FALLBACK_INSTRUCTIONS,
].join(' ');

/**
 * [SPEC-MCP-1] Claude runs the tools of Cerebro's own MCP server without asking, except in plan mode where it still asks
 * for those that write. Adds to the rules of ~/.claude/settings.json; no other server is covered. The option takes
 * several values: the `=` form keeps it from swallowing the prompt.
 */
const CLAUDE_ALLOWED_TOOLS = `--allowedTools=mcp__${RESERVED_EXTENSION_NAME}__*`;

/** [SPEC-MCP-1] The same for Grok: its rules name a tool `server__tool`, without the `mcp__` prefix. */
const GROK_ALLOW_RULE = `--allow=MCPTool(${RESERVED_EXTENSION_NAME}__*)`;

export interface AgentCommand {
  cmd: string;
  args: string[];
  agentSessionId: string | null;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function hookCommand(agent: 'claude' | 'grok', event: string, guarded = false): string {
  const command = `node ${shellQuote(HOOK_SCRIPT)} ${agent} ${event}`;
  return guarded ? `[ -z "$CEREBRO_SESSION_ID" ] || ${command}` : command;
}

function hookSettings(agent: 'claude' | 'grok'): { hooks: Record<string, object[]> } {
  const guarded = agent === 'grok';
  const entry = (event: string): object => ({
    hooks: [{ type: 'command', command: hookCommand(agent, event, guarded) }],
  });
  return {
    hooks: {
      Notification: [entry('Notification')],
      Stop: [entry('Stop')],
      UserPromptSubmit: [entry('UserPromptSubmit')],
      PostToolUse: [entry('PostToolUse')],
      PreToolUse: [
        {
          matcher: agent === 'grok' ? '(?i)ask.*user|^AskUserQuestion$' : 'AskUserQuestion',
          hooks: [{ type: 'command', command: hookCommand(agent, 'PreToolUse', guarded) }],
        },
      ],
      // Claude seul : l'outil et sa commande, montrés dans la file « À traiter ». Le hook ne répond rien, le
      // dialogue d'autorisation reste celui de Claude.
      ...(agent === 'claude' ? { PermissionRequest: [entry('PermissionRequest')] } : {}),
      // Claude only: it runs instead of Stop when an API error ends the turn.
      ...(agent === 'claude' ? { StopFailure: [entry('StopFailure')] } : {}),
      ...(agent === 'grok' ? { SessionStart: [entry('SessionStart')] } : {}),
    },
  };
}

export function getGrokHookSettings(): { hooks: Record<string, object[]> } {
  return hookSettings('grok');
}

/** Tool agy calls to put a question to the user, shown as a dialog in its TUI. */
export const GEMINI_QUESTION_TOOL = 'ask_question';

/**
 * hooks.json of the Cerebro plugin for agy (Antigravity CLI): one named hook, inert outside the agy sessions Cerebro
 * launches since agy loads it in every session. At SessionStart, `injection` (a file holding the `injectSteps` answer) gives the conversation
 * Cerebro's instructions: agy has no flag for them. agy reads each hook's answer on stdout, the node script prints
 * nothing. A resumed conversation does not run SessionStart again and keeps the injected message.
 */
export function getGeminiHookSettings(injection: string): Record<string, Record<string, object[]>> {
  // Only the agy that Cerebro launched: one started from inside another session inherits CEREBRO_SESSION_ID.
  const guard = '[ "$CEREBRO_AGENT" != gemini ] ||';
  const node = (event: string): string => `node ${shellQuote(HOOK_SCRIPT)} gemini ${event}`;
  const command = (event: string): object => ({ type: 'command', command: `${guard} ${node(event)}` });
  const sessionStart = `${guard} { cat ${shellQuote(injection)}; ${node('SessionStart')}; }`;
  return {
    cerebro: {
      SessionStart: [{ type: 'command', command: sessionStart }],
      PreInvocation: [command('PreInvocation')],
      PreToolUse: [{ matcher: `^${GEMINI_QUESTION_TOOL}$`, hooks: [command('PreToolUse')] }],
      PostToolUse: [{ matcher: '*', hooks: [command('PostToolUse')] }],
      Stop: [command('Stop')],
    },
  };
}

/** Answer of the SessionStart hook: Cerebro's instructions as a system message kept in the conversation. */
export function getGeminiSessionInjection(): { injectSteps: object[] } {
  return { injectSteps: [{ systemMessage: { systemMessage: AGENT_INSTRUCTIONS } }] };
}

/**
 * Arguments that depend on the folder the session runs in, known only once its workspace is ready.
 * - `gemini` (`agy`): session settings, never saved; `notifications: true` reports approval prompts over OSC 9, and
 *   when `trustFolders` is enabled the workspace paths are added to `trustedWorkspaces` (alongside Cerebro's own
 *   extension workspace `extraTrustedDirs`).
 * - `codex`: when `trustFolders` is enabled, marks the workspace paths trusted via a session-only `-c projects={...}`
 *   override, without writing `~/.codex/config.toml`.
 */
export function workspaceArgs(
  agent: Agent,
  cwd: string,
  extraTrustedDirs: readonly string[] = [],
  trustFolders = true,
  extraProjectDirs: readonly string[] = [],
): string[] {
  const projectDirs = trustFolders ? [...new Set([cwd, ...extraProjectDirs])] : [];
  if (agent === 'gemini') {
    const trustedWorkspaces = [...new Set([...projectDirs, ...extraTrustedDirs])];
    return [
      '--settings',
      JSON.stringify({
        notifications: true,
        ...(trustedWorkspaces.length > 0 ? { trustedWorkspaces } : {}),
      }),
    ];
  }
  if (agent === 'codex') {
    if (projectDirs.length === 0) return [];
    const entries = projectDirs.map((dir) => `${tomlKey(dir)}={trust_level="trusted"}`);
    return ['-c', `projects={${entries.join(',')}}`];
  }
  return [];
}

// Top-level `developer_instructions` of the user's Codex config: our `-c` override replaces it,
// so Cerebro's instructions are appended to it rather than silently dropping the user's.
export function readCodexDeveloperInstructions(): string | null {
  const value = readCodexString('developer_instructions');
  return value === null || value.trim() === '' ? null : value;
}

function codexConfigArgs(): string[] {
  const args = [
    // En écran alternatif, Codex capte la souris et le terminal web ne peut plus sélectionner de texte.
    // En ligne, il n'active pas le suivi souris : sélection et défilement se comportent comme pour Claude.
    '--no-alt-screen',
    '-c',
    `notify=["node",${JSON.stringify(HOOK_SCRIPT)},"codex","notify"]`,
    '-c',
    'tui.notifications=true',
    '-c',
    'tui.notification_method="osc9"',
  ];
  const userInstructions = readCodexDeveloperInstructions();
  const instructions = userInstructions === null ? AGENT_INSTRUCTIONS : `${userInstructions}\n\n${AGENT_INSTRUCTIONS}`;
  args.push('-c', `developer_instructions=${JSON.stringify(instructions)}`);
  return args;
}

/**
 * [SPEC Lancement des agents] Short name other Claude sessions use to write to this one (SendMessage): project
 * slug and the start of the Cerebro session id, stable across resumes. Without --name, Claude Code names the
 * session after its prompt, a long label.
 */
export function claudePeerName(projectName: string, sessionId: string): string {
  const slug = projectName
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 12)
    .replace(/-+$/, '');
  return `${slug || 'session'}-${sessionId
    .replace(/[^0-9a-f]/gi, '')
    .slice(0, 4)
    .toLowerCase()}`;
}

export function buildAgentCommand(
  agent: Agent,
  mode: Mode,
  prompt: string,
  generatedSessionId: string,
  resumeSessionId: string | null = null,
  tuning: Tuning = { model: null, effort: null },
  // Claude seulement ; null laisse le mode code et Chrome aux réglages de ~/.claude.
  claudeOptions: ClaudeOptions | null = null,
  // Claude seulement : nom de pair imposé par --name (voir claudePeerName) ; null laisse Claude Code le choisir.
  peerName: string | null = null,
): AgentCommand {
  const args: string[] = [];
  let agentSessionId: string | null = null;

  if (agent === 'claude') {
    agentSessionId = resumeSessionId ?? generatedSessionId;
    if (resumeSessionId === null) args.push('--session-id', agentSessionId);
    else args.push('--resume', resumeSessionId);
    // [SPEC UI web › Vue projet] The env block of --settings takes precedence over the one of ~/.claude/settings.json.
    const env =
      claudeOptions === null ? {} : { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: claudeOptions.codeMode ? '1' : '0' } };
    args.push(
      '--settings',
      JSON.stringify({ ...hookSettings('claude'), ...env }),
      ...modeArgs(agent, mode),
      CLAUDE_ALLOWED_TOOLS,
      ...tuningArgs(agent, tuning),
    );
    if (claudeOptions !== null) args.push(claudeOptions.chrome ? '--chrome' : '--no-chrome');
    if (peerName !== null) args.push('--name', peerName);
    args.push('--append-system-prompt', AGENT_INSTRUCTIONS);
    if (resumeSessionId === null && prompt !== '') args.push(prompt);
  } else if (agent === 'grok') {
    agentSessionId = resumeSessionId ?? generatedSessionId;
    if (resumeSessionId === null) args.push('--session-id', agentSessionId);
    else args.push('--resume', resumeSessionId);
    args.push(...modeArgs(agent, mode), GROK_ALLOW_RULE, ...tuningArgs(agent, tuning));
    args.push('--rules', AGENT_INSTRUCTIONS);
    if (resumeSessionId === null && prompt !== '') args.push(prompt);
  } else if (agent === 'gemini') {
    // agy chooses the conversation id itself: the SessionStart hook reports it.
    agentSessionId = resumeSessionId;
    if (resumeSessionId !== null) args.push('--conversation', resumeSessionId);
    args.push(...modeArgs(agent, mode), ...tuningArgs(agent, tuning));
    if (resumeSessionId === null && prompt !== '') args.push('--prompt-interactive', prompt);
  } else {
    if (resumeSessionId === null) {
      args.push(...codexConfigArgs(), ...modeArgs(agent, mode), ...tuningArgs(agent, tuning));
      if (prompt !== '') args.push(prompt);
    } else {
      agentSessionId = resumeSessionId;
      args.push(
        'resume',
        resumeSessionId,
        ...codexConfigArgs(),
        ...modeArgs(agent, mode),
        ...tuningArgs(agent, tuning),
      );
    }
  }
  return { cmd: AGENT_COMMAND[agent], args, agentSessionId };
}

async function which(command: string): Promise<string> {
  const { stdout } = await execFileAsync('which', [command]);
  return stdout.trim();
}

/** SDK `query()` options shared by every call: the installed `claude` CLI, user settings only, nothing persisted. */
export async function claudeQueryOptions(): Promise<Options> {
  return {
    cwd: homedir(),
    pathToClaudeCodeExecutable: await which('claude'),
    persistSession: false,
    settingSources: ['user'],
  };
}

export type AgentAvailability = { agent: Agent; available: boolean }[];

// Disponibilités mises en cache : `which` ne tourne qu'au premier appel, après expiration ou sur rafraîchissement
// explicite ; les appels concurrents partagent la même recherche.
const AVAILABILITY_TTL_MS = 5 * 60_000;
let availability: { value: Promise<AgentAvailability>; at: number } | null = null;

export function getAgentAvailability(refresh = false): Promise<AgentAvailability> {
  if (refresh || availability === null || Date.now() - availability.at > AVAILABILITY_TTL_MS) {
    const value = Promise.all(
      AGENTS.map(async (agent) => {
        try {
          await which(AGENT_COMMAND[agent]);
          return { agent, available: true };
        } catch {
          return { agent, available: false };
        }
      }),
    );
    availability = { value, at: Date.now() };
  }
  return availability.value;
}
