import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { delimiter, join } from 'node:path';
import type { SerializeAddon } from '@xterm/addon-serialize';
import { withoutCerebroVariables } from './agent-env.ts';
import { claudeAccountEnv, requireClaudeAccount, runningClaudeSessions } from './claude-accounts.ts';
import { chooseClaudeAccount, chooseResumeClaudeAccount } from './usage.ts';
import { trustSessionFolders } from './folder-trust.ts';
import { builtinCerebroMcpExtension, cleanupSessionExtensions, prepareSessionExtensions } from './mcp.ts';
import { assertValidSkillExtensions } from './skills.ts';
import { secretMatches } from './secret-compare.ts';
import { buildAgentCommand, claudePeerName, workspaceArgs, type Tuning } from './agents.ts';
import { ATTACHMENTS_DIR, INTERNAL_URL, KILL_ON_EXIT, LOG_DIR, ROOT, SESSIONS_DIR } from './config.ts';
import {
  CerebroDatabase,
  OPEN_SUBTASKS_PROJECT_MESSAGE,
  openSubtasksMessage,
  resolveSessionDefaults,
  SessionProtectionError,
  type StoredSkillExtension,
} from './db.ts';
import type { AgentQuestion } from './questions.ts';
import { archiveSessionWorktree, restoreSessionWorktree } from './worktrees.ts';
import { createWorkspace, createWorkspaceInContext, joinWorkspace, workspaceAt, workspaceFor } from './provenance.ts';
import type { Services } from './services.ts';
import { HEURISTIC_IDLE_REASON, UNCONFIRMED_IDLE_REASON, isDormant } from '../shared/sessions.ts';
import { findProcessesByArgument, isAlive, processTree, signalProcesses, type ProcessInfo } from './proc.ts';
import type {
  Agent,
  AttentionDetail,
  ClaudeOptions,
  Mode,
  Project,
  Session,
  SessionDefaults,
  Task,
} from '../shared/types.ts';
import type { Workspace, WorkspaceContext } from '../shared/git.ts';
import { appendHolderLog, createTerminal, encodeMessage, holderPaths } from './holder-protocol.ts';
import type { ClientMessage, ExitRecord, HolderConfig } from './holder-protocol.ts';
import { isRecord, removeFile } from './util.ts';

export type SessionEvent =
  | { type: 'session'; session: Session }
  | { type: 'projects'; projects: Project[] }
  | { type: 'session-deleted'; id: string }
  // Tâche modifiée par une cascade de la base (session supprimée).
  | { type: 'task'; task: Task }
  | { type: 'alert'; session: Session }
  // End of an agent turn, with its final message when the agent's hook provides it.
  | { type: 'turn-complete'; id: string; message: string | null };

export type TerminalEvent =
  | { type: 'snapshot'; data: string }
  | { type: 'output'; data: string }
  | { type: 'exit'; exitCode: number | null }
  | { type: 'size'; cols: number; rows: number };

/** Optional settings of SessionManager.create: everything but the project and its form overrides. */
export interface CreateSessionOptions {
  /** Last check run once the workspace is ready, before the terminal starts; a throw aborts the launch. */
  validate?: () => Promise<void>;
  /** Directory the launch comes from; a path inside an existing copy reuses that copy. */
  contextPath?: string;
  title?: string;
  /** false keeps the project's saved form settings untouched (automated launches). */
  rememberDefaults?: boolean;
  /** false keeps the settings but leaves the form's remembered prompt untouched. */
  rememberPrompt?: boolean;
  epicId?: string | null;
  /** Explicit workspace to join, whatever the project's workspace preference. */
  workspace?: WorkspaceContext;
  /** Extensions activées pour cette session ; par défaut, celles configurées sur le projet. */
  extensionIds?: string[];
  /** Claude only: code mode and Chrome checked at launch; absent, ~/.claude settings apply. */
  claudeOptions?: ClaudeOptions;
  /** [SPEC Comptes Claude › Session] Claude only: absent, chosen automatically; null, the main account. */
  claudeAccount?: string | null;
  /** [SPEC-WS-2] The scheduler starts a task: the session works in a copy made for it, whatever the project's mode. */
  isolateForTask?: string;
  /** [SPEC-PL-7] The sub-task this session works on. */
  subtaskId?: string;
}

interface LaunchOptions {
  agent: Agent;
  mode: Mode;
  tuning: Tuning;
  prompt: string;
  /** Agent-side session to resume, null for a fresh conversation. */
  resumeSessionId?: string | null;
  /** Cerebro session relaunched in place (resume), null to create one. */
  existingId?: string | null;
  validate?: () => Promise<void>;
  joined?: Workspace | null;
  title?: string;
  epicId?: string | null;
  context?: WorkspaceContext | null;
  extensionIds?: string[];
  claudeOptions?: ClaudeOptions | null;
  /** Absent: chosen automatically (new Claude conversation); null: the main account. */
  claudeAccount?: string | null;
  isolateForTask?: string;
  subtaskId?: string;
}

interface Runtime {
  agent: Agent;
  socket: Socket | null;
  terminal: import('@xterm/headless').Terminal;
  serializer: SerializeAddon;
  terminalListeners: Set<(event: TerminalEvent) => void>;
  terminalClients: number;
  focusMode: boolean;
  oscTail: string;
  idleTimer: NodeJS.Timeout | null;
  screenTimer: NodeJS.Timeout | null;
  focusTimer: NodeJS.Timeout | null;
  reconnecting: boolean;
  /** Stopping an unreachable holder by signals (no socket to send it the kill message). */
  signalling: boolean;
  detaching: boolean;
  receivedExit: boolean;
  cols: number;
  rows: number;
  exitWaiters: Set<() => void>;
  lastOutputAt: number;
  /**
   * [SPEC-MCP-1] agy process whose first turn is still to come: its MCP servers load with that turn, too late for the
   * tools it offers the model. `pending` until that turn is cut, `cut` until the relaunched one starts. Unknown after a
   * restart of the server: that turn then runs without them.
   */
  mcpFirstTurn?: 'pending' | 'cut';
  /** Directory gating terminal input, resolved on first input and cleared on session or project events. */
  inputCwd?: string | null;
}

const IDLE_DELAY_MS = 20_000;
const BRACKETED_PASTE = /\x1b\[200~[\s\S]*?\x1b\[201~/g;
// Terminal replies (OSC colors, DCS version), CSI and SS3 sequences (arrows, focus reports, mouse events) and
// Alt+key, Alt+Enter included (a new line in the composer). None of them types or sends text.
const ESCAPE_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[\s\S]*?\x1b\\|\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|[\s\S])?/g;

/**
 * Estimated length of the composer draft after a human keystroke chunk: Enter or Ctrl+C (which clears Claude
 * Code's input) empty it, Backspace removes one character, any other printable character adds one. Enter inside
 * a bracketed paste is pasted text, not a submission. Keys the estimate cannot follow (Delete, Ctrl+W, Esc Esc)
 * leave it too high, so automatic input keeps waiting rather than landing in a prompt being written.
 */
export function nextDraftLength(length: number, data: string): number {
  let next = length;
  for (const char of data.replace(BRACKETED_PASTE, 'p').replace(ESCAPE_SEQUENCE, '')) {
    if (char === '\r' || char === '\x03') next = 0;
    else if (char === '\x7f' || char === '\b') next = Math.max(0, next - 1);
    else if (char >= ' ') next += 1;
  }
  return next;
}
export { HEURISTIC_IDLE_REASON, UNCONFIRMED_IDLE_REASON };
const SCREEN_CHECK_DELAY_MS = 2_000;
const CATCH_UP_DELAY_MS = 4_000;
// Interactive dialogs that hooks do not report (folder trust, y/n confirmations, numbered menus...).
const PROMPT_PATTERNS = [
  /trust (this|the) (folder|directory|files)/i,
  // Grok Build: « Do you trust the contents of this directory? ».
  /trust the contents of this (folder|directory)/i,
  /do you want to (proceed|continue|make this edit|create|run|allow)/i,
  /enter to confirm/i,
  /enter continue/i,
  /\((y\/n|yes\/no)\)|\[y\/n\]/i,
  /^\s*[❯›>]\s*1\.\s+\S/m,
  /allow (once|always|this)/i,
];
// Quoted text. « … » may run over several lines; the other marks also appear alone in a command, so they stop at its end.
const QUOTED = /«[^»]{0,400}»|«[^\n]*|“[^”\n]*”?|`[^`\n]*`|"[^"\n]*"/g;
// Inline TUIs (Claude, Codex) draw their dialogs at the very bottom of the screen, in place of the composer.
const PROMPT_WINDOW_LINES = 15;
// Composer line (Claude « ❯ », Codex « › »), as opposed to a numbered dialog option (« ❯ 1. Yes »).
const COMPOSER_LINE = /^[❯›>](?!\s*\d+\.)(\s|$)/;
const FORCE_KILL_DELAY_MS = 3_000;
const FOCUS_OUT_DELAY_MS = 1_500;
const MAX_LOG_SNAPSHOT = 2 * 1024 * 1024;
const HOLDER_START_TIMEOUT_MS = 10_000;
// A holder process still alive after HOLDER_START_TIMEOUT_MS is only slow to boot (node + node-pty under load):
// keep waiting for it up to this bound, then stop it so no agent runs behind an exited session.
const HOLDER_START_HARD_TIMEOUT_MS = 60_000;
const HOLDER_START_RETRY_MS = 100;
const HOLDER_RECONNECT_ATTEMPTS = 3;
const HOLDER_RECONNECT_DELAY_MS = 1_000;
const HOLDER_RECONNECT_MAX_DELAY_MS = 10_000;
const HOLDER_EXIT_GRACE_MS = 1_500;
const HOLDER_KILL_WAIT_MS = 2_000;

function titleFor(agent: Agent, prompt: string): string {
  // Pasted images arrive as long attachment paths: show them as a short marker in the title.
  const text = prompt
    .split(ATTACHMENTS_DIR)
    .join('\0')
    .replace(/\0\/\S+/g, '[image]')
    .trim();
  return text === '' ? `${agent} session` : text.slice(0, 120);
}

function ptyEnvironment(sessionId: string, token: string, agent: Agent): Record<string, string | undefined> {
  const env = withoutCerebroVariables();
  const binPath = join(ROOT, 'bin');
  // Strip markers that make a CLI think it runs nested inside another agent session
  // (e.g. when Cerebro itself is started from Claude Code): they disable transcripts/resume.
  for (const key of Object.keys(env)) {
    if (
      key === 'CLAUDECODE' ||
      key === 'CLAUDE_PID' ||
      key === 'CLAUDE_EFFORT' ||
      key === 'GROK_READ_ONLY_SANDBOX' ||
      /^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|CHILD_SESSION|SESSION_ID|SESSION_ATTENDED|EXECPATH|MESSAGING_)/.test(key)
    ) {
      delete env[key];
    }
  }
  // Only the variables the bin/ helpers and hooks read: never the bind token or Slack credentials.
  return {
    ...env,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    CEREBRO_SESSION_ID: sessionId,
    // Agent launched by Cerebro in this terminal: a CLI started from inside it (an `agy` run by a Claude session)
    // inherits the session's variables, but not this agent.
    CEREBRO_AGENT: agent,
    // [SPEC Comptes Claude › Session] A conversation resumed under another account carries on instead of stopping on
    // « This session belongs to another account ».
    ...(agent === 'claude' ? { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' } : {}),
    CEREBRO_TOKEN: token,
    CEREBRO_URL: INTERNAL_URL,
    CEREBRO_NOTIFY: join(binPath, 'cerebro-notify'),
    CEREBRO_BACKLOG: join(binPath, 'cerebro-backlog'),
    PATH: env.PATH === undefined ? binPath : `${binPath}${delimiter}${env.PATH}`,
  };
}

function readLogTail(path: string): string {
  if (!existsSync(path)) return '';
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, MAX_LOG_SNAPSHOT);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.subarray(length < size ? tailStart(buffer) : 0).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Where a truncated log tail may start without replaying a cut UTF-8 character or escape sequence. */
function tailStart(buffer: Buffer): number {
  // A line feed never occurs inside a multi-byte character, and output after it starts on a fresh line.
  const newline = buffer.indexOf(0x0a);
  if (newline >= 0) return newline + 1;
  const escape = buffer.indexOf(0x1b);
  if (escape >= 0) return escape;
  let start = 0;
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1;
  return start;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class SessionManager {
  readonly db: CerebroDatabase;
  readonly services: Services;
  private readonly runtimes = new Map<string, Runtime>();
  private readonly deleting = new Set<string>();
  /** Launches still preparing their workspace (no holder yet): a deletion waits for them, then they abort. */
  private readonly preparing = new Map<string, Promise<void>>();
  private readonly questions = new Map<string, AgentQuestion[]>();
  /** Outil dont Claude demande l'autorisation (hook PermissionRequest), montré quand la notification arrive. */
  private readonly permissionRequests = new Map<string, { tool: string | null; summary: string | null }>();
  /** Free-text question sent by the agent (`cerebro-notify --ask`), unanswered yet. */
  private readonly askedQuestions = new Map<string, string>();
  private launchPromptListener: ((session: Session, prompt: string, user: boolean) => void) | null = null;
  /** Estimated length of the unsent draft typed in the terminal, per session (see writeUserInput). */
  private readonly draftLength = new Map<string, number>();
  private readonly eventListeners = new Set<(event: SessionEvent) => void>();
  private shuttingDown = false;
  /** The session's process really stopped, or the session was deleted: its isolated copy may now be unused. */
  onSessionReleased: (id: string, workspaceRoot: string | null) => void = () => {};
  /** A prompt was submitted in a session, by hand or typed by Cerebro ([SPEC-PL-9]: an answer to a question). */
  onPromptTyped: ((id: string) => void) | null = null;
  /**
   * [SPEC-TP-5] The news of the topics a session follows, for the agents whose hook cannot add context: they precede the
   * next text Cerebro types. `commit` is called once the text was written. `max`: the characters the text may hold.
   */
  promptNews: ((id: string, max?: number) => { text: string; commit: () => void } | null) | null = null;
  /** A paused project was automatically resumed because a session started on it. */
  onProjectResumed: (projectId: string) => void = () => {};
  /** Stop project-scoped background work and prevent new starts until removal finishes. */
  withProjectDeletion: (id: string, remove: () => Promise<void>) => Promise<void> = async (_id, remove) => remove();
  /** Holder start deadlines: `soft` alone when the holder process is gone, `hard` while it is still alive. */
  holderStartTimeouts = { soft: HOLDER_START_TIMEOUT_MS, hard: HOLDER_START_HARD_TIMEOUT_MS };
  /** Starts the detached holder process for a session config file. */
  spawnHolder: (configPath: string) => ChildProcess = (configPath) =>
    spawn(
      process.execPath,
      [join(ROOT, 'server', 'holder.ts'), configPath],
      // Parent direct de l'agent : son /proc/<pid>/environ lui est lisible, il ne doit donc porter aucun secret.
      { detached: true, stdio: 'ignore', env: withoutCerebroVariables() },
    );

  constructor(db: CerebroDatabase, services: Services) {
    this.db = db;
    this.services = services;
  }

  async initialize(): Promise<void> {
    for (const session of this.db.listSessions()) {
      if (session.status === 'exited') {
        this.cleanupHolderArtifacts(session.id);
        continue;
      }
      if (this.db.getHookToken(session.id) === null) {
        this.db.setHookToken(session.id, randomBytes(32).toString('hex'));
      }
      const runtime = this.newRuntime(session.agent);
      this.runtimes.set(session.id, runtime);
      if (await this.connectOnce(session.id, runtime)) {
        this.resumeAttached(session, runtime);
        continue;
      }
      const exit = this.readExitRecord(session.id);
      // A holder still starting (or briefly stalled) refuses connections: concluding would delete its socket for good.
      if (exit === null && this.holderAlive(session.id)) {
        void this.reconnect(session.id, runtime, () => {
          const current = this.db.getSession(session.id);
          if (current !== null) this.resumeAttached(current, runtime);
        });
        continue;
      }
      this.finishSession(session.id, exit?.exitCode ?? null);
      this.cleanupHolderArtifacts(session.id);
    }
  }

  private resumeAttached(session: Session, runtime: Runtime): void {
    // Codex always enables focus reporting, but that escape sequence predates the reattach.
    if (session.agent === 'codex') runtime.focusMode = true;
    if (session.status === 'idle' || session.status === 'waiting') {
      // Keep the known state: re-alerting every idle session at each server restart would be noise.
      // A dialog that appeared meanwhile is still caught by the screen check below.
      this.emit({ type: 'session', session });
    } else {
      const running = this.db.updateSession(session.id, { status: 'running' });
      if (running !== null) this.emit({ type: 'session', session: running });
      this.scheduleIdleCheck(session.id);
      this.scheduleCatchUpCheck(session.id, runtime);
    }
    this.scheduleImmediateScreenCheck(session.id, runtime);
    this.scheduleFocusOut(session.id, runtime);
  }

  onEvent(listener: (event: SessionEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  private emit(event: SessionEvent): void {
    if (event.type === 'session') delete this.runtimes.get(event.session.id)?.inputCwd;
    else if (event.type === 'projects') this.forgetInputContexts();
    for (const listener of this.eventListeners) listener(event);
  }

  async create(
    project: Project,
    overrides: Partial<SessionDefaults> = {},
    options: CreateSessionOptions = {},
  ): Promise<Session> {
    const create = (): Promise<Session> => this.createInContext(project, overrides, options);
    return options.epicId ? this.services.epicWorkspaces.withPreparation(options.epicId, create) : create();
  }

  private async createInContext(
    project: Project,
    overrides: Partial<SessionDefaults>,
    options: CreateSessionOptions,
  ): Promise<Session> {
    const { validate, contextPath, title, epicId } = options;
    const current = this.db.getProject(project.id);
    if (current === null) throw new Error('Projet introuvable');
    // An explicit workspace (a copy to repair) is joined whatever the project's current preference.
    const context = epicId ? this.services.epicWorkspaces.current(epicId) : (options.workspace ?? null);
    if (epicId && context) this.services.epicWorkspaces.assert(context);
    const userPrompt = options.rememberDefaults !== false;
    // Automated launches must not replace the user's form settings with generated instructions.
    // rememberPrompt:false keeps the settings but leaves the form's remembered prompt untouched.
    const { prompt, ...settings } = overrides;
    const defaults =
      options.rememberDefaults === false
        ? resolveSessionDefaults(current.sessionDefaults, overrides)
        : options.rememberPrompt === false
          ? { ...this.rememberDefaults(project.id, settings), prompt: prompt ?? current.sessionDefaults.prompt }
          : this.rememberDefaults(project.id, overrides);
    const path = context?.path ?? (current.workspaceMode === 'shared' ? current.path : (contextPath ?? current.path));
    this.services.gate.assertAvailable(path);
    // A context inside an existing copy (next epic step) reuses it instead of copying the copy.
    const joined =
      context || current.workspaceMode === 'shared' || !contextPath ? null : workspaceAt(this.db, contextPath);
    const activeProject = this.resumePausedProject(current);
    const selectedExtensionIds = this.db
      .getStoredExtensionsByIds(options.extensionIds ?? current.extensionIds)
      .map((ext) => ext.id);
    const launched = await this.launch(
      { ...activeProject, path },
      {
        agent: defaults.agent,
        mode: defaults.mode,
        tuning: defaults,
        prompt: defaults.prompt,
        validate,
        joined,
        title,
        epicId,
        context,
        extensionIds: selectedExtensionIds,
        claudeOptions: options.claudeOptions,
        ...(options.claudeAccount === undefined ? {} : { claudeAccount: options.claudeAccount }),
        ...(options.isolateForTask === undefined ? {} : { isolateForTask: options.isolateForTask }),
        ...(options.subtaskId === undefined ? {} : { subtaskId: options.subtaskId }),
      },
    );
    this.launchPromptListener?.(launched, defaults.prompt, userPrompt);
    return launched;
  }

  /**
   * [SPEC-TP-2] Told of the prompt of each launch, and whether the user wrote it (the form « Nouvelle session ») or
   * Cerebro composed it (a task, a step of an epic, a review, a recurring model: `rememberDefaults: false`).
   */
  setLaunchPromptListener(listener: ((session: Session, prompt: string, user: boolean) => void) | null): void {
    this.launchPromptListener = listener;
  }

  /**
   * [SPEC Comptes Claude › Choix automatique] Ties go to the account running the fewest Claude sessions. With
   * `resumed` (the account of a resumed conversation), that account unless it is saturated or signed out.
   */
  private async chooseClaudeAccount(resumed?: string | null): Promise<string | null> {
    const running = runningClaudeSessions(this.db.listSessions());
    return resumed === undefined ? chooseClaudeAccount(running) : chooseResumeClaudeAccount(resumed, running);
  }

  private resumePausedProject(project: Project): Project {
    if (!this.db.getProject(project.id)?.paused) return project;
    const projects = this.db.setProjectPaused(project.id, false);
    if (projects === null) return project;
    this.emit({ type: 'projects', projects });
    this.onProjectResumed(project.id);
    return projects.find((candidate) => candidate.id === project.id) ?? { ...project, paused: false };
  }

  rememberDefaults(projectId: string, overrides: Partial<SessionDefaults>): SessionDefaults {
    const project = this.db.getProject(projectId);
    if (project === null) throw new Error('Projet introuvable');
    const defaults = resolveSessionDefaults(project.sessionDefaults, overrides);
    this.db.setSessionDefaults(projectId, defaults);
    this.emit({ type: 'projects', projects: this.db.listProjects() });
    return defaults;
  }

  /** `prompt`: given to the agent with its command line, rather than typed before it is ready ([SPEC-BR-7]). */
  async resume(id: string, prompt = ''): Promise<Session> {
    const oldSession = this.db.getSession(id);
    if (oldSession === null) throw new Error('Session introuvable');
    if (oldSession.status !== 'exited') throw new Error("La session n'est pas terminée");
    if (oldSession.agentSessionId === null) throw new Error('Cette session ne peut pas être reprise');
    const project = this.db.getProject(oldSession.projectId);
    if (project === null) throw new Error('Projet introuvable');
    const workspace = workspaceFor(this.db, id);
    // A removed copy is recreated from its branch once the session is starting, out of reach of the automatic cleanup.
    if (!workspace?.removedAt) this.services.gate.assertAvailable(workspace?.path ?? project.path);
    const activeProject = this.resumePausedProject(project);
    const tuning = { model: oldSession.model, effort: oldSession.effort };
    const launched = await this.launch(activeProject, {
      agent: oldSession.agent,
      mode: oldSession.mode,
      tuning,
      prompt,
      resumeSessionId: oldSession.agentSessionId,
      existingId: oldSession.id,
      extensionIds: oldSession.extensionIds,
      claudeOptions: oldSession.claudeOptions,
      // [SPEC Comptes Claude › Session] Another account takes over when the session's own is saturated or signed
      // out: CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG lets Claude Code carry on with the conversation.
      claudeAccount:
        oldSession.agent === 'claude'
          ? await this.chooseClaudeAccount(oldSession.claudeAccount)
          : oldSession.claudeAccount,
    });
    if (prompt !== '') this.launchPromptListener?.(launched, prompt, false);
    return launched;
  }

  private async launch(project: Project, options: LaunchOptions): Promise<Session> {
    const {
      agent,
      mode,
      tuning,
      prompt,
      resumeSessionId = null,
      existingId = null,
      validate,
      joined = null,
      title,
      epicId = null,
      context = null,
      extensionIds = [],
    } = options;
    const claudeOptions = agent === 'claude' ? (options.claudeOptions ?? null) : null;
    const id = existingId ?? randomUUID();
    if (this.deleting.has(id)) throw new Error('Suppression en cours pour cette session');
    const claudeAccount =
      agent === 'claude'
        ? requireClaudeAccount(
            // [SPEC Comptes Claude › Choix automatique] Chrome does not constrain the account.
            options.claudeAccount !== undefined ? options.claudeAccount : await this.chooseClaudeAccount(),
          )
        : null;
    const peerName = agent === 'claude' ? claudePeerName(project.name, id) : null;
    const command = buildAgentCommand(agent, mode, prompt, id, resumeSessionId, tuning, claudeOptions, peerName);
    const token = this.db.getHookToken(id) ?? randomBytes(32).toString('hex');
    const resolvedExtensions = this.db.getStoredExtensionsByIds(extensionIds);
    assertValidSkillExtensions(resolvedExtensions.filter((ext): ext is StoredSkillExtension => ext.kind === 'skill'));
    let session: Session;
    if (existingId === null) {
      session = this.db.createSession(
        {
          id,
          projectId: project.id,
          agent,
          mode,
          ...tuning,
          prompt,
          title: title ?? titleFor(agent, prompt),
          status: 'starting',
          agentSessionId: command.agentSessionId,
          extensionIds: resolvedExtensions.map((ext) => ext.id),
          claudeOptions,
          claudeAccount: claudeAccount?.id ?? null,
          subtaskId: options.subtaskId ?? null,
        },
        token,
        epicId,
      );
    } else {
      this.db.setHookToken(id, token);
      const updated = this.db.updateSession(id, {
        status: 'starting',
        attention: false,
        attentionReason: null,
        attentionDetail: null,
        exitCode: null,
        ...(agent === 'claude' ? { claudeAccount: claudeAccount?.id ?? null } : {}),
      });
      if (updated === null) throw new Error('Session introuvable');
      session = updated;
    }
    this.resumePausedProject(project);
    this.emit({ type: 'session', session });

    const configPath = holderPaths(SESSIONS_DIR, id).config;
    const preparation = this.prepareWorkspace(
      id,
      project,
      existingId,
      context,
      joined,
      epicId,
      validate,
      options.isolateForTask,
    );
    this.preparing.set(
      id,
      preparation.then(
        () => {},
        () => {},
      ),
    );
    // Any failure before the holder spawn must end the session: left in 'starting' without runtime,
    // it could neither be stopped nor resumed.
    try {
      const { cwd, root } = await preparation;
      if (this.deleting.has(id) || this.db.getSession(id) === null)
        throw new Error('Session supprimée pendant son lancement');
      this.cleanupHolderArtifacts(id);
      const trustFolders = this.db.getTrustFolders();
      const projectTrustedDirs = trustFolders ? trustSessionFolders(agent, cwd, root, claudeAccount) : [];
      // [SPEC-MCP-1] Cerebro's own server comes first, at launch as at resume, and stays out of `session.extensionIds`.
      const prepared = prepareSessionExtensions(
        agent,
        [builtinCerebroMcpExtension(id, token), ...this.db.getStoredExtensionsByIds(extensionIds)],
        SESSIONS_DIR,
        id,
      );
      const config: HolderConfig = {
        cmd: command.cmd,
        args: [
          ...workspaceArgs(agent, cwd, prepared.trustedDirs, trustFolders, projectTrustedDirs),
          ...prepared.args,
          ...command.args,
        ],
        cwd,
        env: {
          ...ptyEnvironment(id, token, agent),
          ...(claudeAccount === null ? {} : claudeAccountEnv(claudeAccount)),
          ...prepared.env,
        },
        cols: 120,
        rows: 32,
      };
      writeFileSync(configPath, `${JSON.stringify(config)}\n`, { mode: 0o600, flag: 'wx' });
    } catch (cause) {
      this.finishSession(id, 1);
      throw cause;
    } finally {
      this.preparing.delete(id);
    }

    const runtime = this.newRuntime(agent);
    if (agent === 'gemini') runtime.mcpFirstTurn = 'pending';
    this.runtimes.set(id, runtime);
    // A new agent process starts with an empty composer.
    this.draftLength.delete(id);
    let spawned = false;
    let failed = false;
    let holderProcess: ChildProcess | null = null;
    let holderExited = false;
    const fail = (error: unknown): void => {
      if (failed) return;
      failed = true;
      this.logHolderError(id, error);
      removeFile(configPath);
      this.finishSession(id, 1);
    };
    try {
      const holder = this.spawnHolder(configPath);
      holderProcess = holder;
      holder.once('spawn', () => {
        spawned = true;
      });
      // Emitted even though the holder is unref'd: tells a slow holder from a dead one during the start wait.
      holder.once('exit', () => {
        holderExited = true;
      });
      // EAGAIN, EMFILE, ENOMEM… arrive as an 'error' event: unhandled, it would crash the server.
      holder.on('error', (error) => {
        if (spawned) this.logHolderError(id, error);
        else fail(error);
      });
      holder.unref();
    } catch (error) {
      fail(error);
    }

    const startedAt = Date.now();
    const softDeadline = startedAt + this.holderStartTimeouts.soft;
    const hardDeadline = startedAt + this.holderStartTimeouts.hard;
    const holderRunning = (): boolean => spawned && !holderExited;
    const mayWait = (): boolean => {
      const now = Date.now();
      return now < softDeadline || (now < hardDeadline && holderRunning());
    };
    let connected = false;
    while (!connected && !failed && this.runtimes.get(id) === runtime && mayWait()) {
      connected = await this.connectOnce(id, runtime);
      if (!connected) {
        const exit = this.readExitRecord(id);
        if (exit !== null) break;
        await delay(HOLDER_START_RETRY_MS);
      }
    }
    const waitedSeconds = Math.round((Date.now() - startedAt) / 1000);
    // Failed, or stopped by kill() before the holder ever listened.
    if (failed || this.runtimes.get(id) !== runtime) return this.db.getSession(id) ?? session;
    if (!connected) {
      // [SPEC Serveur (sessions.ts) — launch] A holder that outlived the wait must not start the agent
      // behind a session already marked exited: nothing could reach it any more.
      const stillRunning = holderRunning();
      const stopped =
        holderProcess !== null && stillRunning
          ? await this.stopStartingHolder(holderProcess, () => holderExited)
          : true;
      const message = `Connexion au holder impossible après ${waitedSeconds} secondes${
        stillRunning ? (stopped ? ' : holder arrêté' : ' : holder toujours actif, arrêt impossible') : ''
      }`;
      this.logHolderError(id, new Error(message));
      this.appendTerminalError(id, `Échec du lancement de la session. ${message}.`);
      return this.finishSession(id, 1) ?? session;
    }
    if (Date.now() > softDeadline)
      this.logHolderError(id, new Error(`Holder lent : connexion établie après ${waitedSeconds} secondes`));

    const running = this.db.updateSession(id, { status: 'running' });
    if (running === null) return session;
    session = running;
    this.emit({ type: 'session', session });
    this.scheduleIdleCheck(id);
    this.scheduleFocusOut(id, runtime);
    return session;
  }

  private async prepareWorkspace(
    id: string,
    project: Project,
    existingId: string | null,
    context: WorkspaceContext | null,
    joined: Workspace | null,
    epicId: string | null,
    validate?: () => Promise<void>,
    isolateForTask?: string,
  ): Promise<{ cwd: string; root: string }> {
    if (existingId !== null)
      for (const restored of await restoreSessionWorktree(this.db, id)) {
        const session = restored === id ? null : this.db.getSession(restored);
        if (session) this.emit({ type: 'session', session });
      }
    const workspace =
      existingId !== null
        ? workspaceFor(this.db, id)
        : context
          ? await createWorkspaceInContext(this.db, id, project, context)
          : joined
            ? await joinWorkspace(this.db, id, joined)
            : await createWorkspace(this.db, id, project, isolateForTask === undefined ? {} : { isolateForTask });
    const cwd = workspace?.path ?? project.path;
    const root = workspace?.root ?? cwd;
    if (workspace?.removedAt) throw new Error('Le worktree de cette conversation a été supprimé.');
    if (epicId && workspace)
      this.services.epicWorkspaces.remember(epicId, { path: workspace.path, mode: workspace.mode });
    this.services.gate.assertAvailable(cwd);
    if (validate) await validate();
    this.services.gate.assertAvailable(cwd);
    if (!existsSync(cwd)) throw new Error(`Espace de session introuvable : ${cwd}`);
    return { cwd, root };
  }

  private newRuntime(agent: Agent): Runtime {
    const { terminal, serializer } = createTerminal();
    return {
      agent,
      socket: null,
      terminal,
      serializer,
      terminalListeners: new Set(),
      terminalClients: 0,
      focusMode: false,
      oscTail: '',
      idleTimer: null,
      screenTimer: null,
      focusTimer: null,
      reconnecting: false,
      signalling: false,
      detaching: false,
      receivedExit: false,
      cols: 120,
      rows: 32,
      exitWaiters: new Set(),
      lastOutputAt: 0,
    };
  }

  private connectOnce(id: string, runtime: Runtime): Promise<boolean> {
    return new Promise((resolve) => {
      if (runtime.detaching || this.runtimes.get(id) !== runtime) {
        resolve(false);
        return;
      }
      const socket = createConnection(holderPaths(SESSIONS_DIR, id).socket);
      socket.setEncoding('utf8');
      let connected = false;
      let settled = false;
      let input = '';
      const settle = (value: boolean): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      socket.on('connect', () => {
        if (runtime.detaching || this.runtimes.get(id) !== runtime) {
          socket.destroy();
          settle(false);
          return;
        }
        connected = true;
        runtime.socket?.destroy();
        runtime.socket = socket;
        settle(true);
      });
      socket.on('data', (chunk) => {
        input += chunk;
        let newline = input.indexOf('\n');
        while (newline >= 0) {
          const line = input.slice(0, newline);
          input = input.slice(newline + 1);
          try {
            const message: unknown = JSON.parse(line);
            if (isRecord(message)) this.handleHolderMessage(id, runtime, message);
          } catch {
            // Ignore malformed holder messages.
          }
          newline = input.indexOf('\n');
        }
      });
      socket.on('error', () => settle(false));
      socket.on('close', () => {
        settle(false);
        if (!connected || runtime.socket !== socket) return;
        runtime.socket = null;
        if (!runtime.detaching && !runtime.receivedExit && !this.shuttingDown) void this.reconnect(id, runtime);
      });
    });
  }

  private handleHolderMessage(id: string, runtime: Runtime, message: Record<string, unknown>): void {
    if (this.runtimes.get(id) !== runtime) return;
    if (message.type === 'hello') {
      if (typeof message.cols === 'number' && Number.isInteger(message.cols) && message.cols > 0)
        runtime.cols = message.cols;
      if (typeof message.rows === 'number' && Number.isInteger(message.rows) && message.rows > 0)
        runtime.rows = message.rows;
      this.broadcastSize(runtime);
      return;
    }
    if (message.type === 'snapshot' && typeof message.data === 'string') {
      runtime.terminal.dispose();
      const replacement = createTerminal(runtime.cols, runtime.rows);
      runtime.terminal = replacement.terminal;
      runtime.serializer = replacement.serializer;
      runtime.terminal.write(message.data, () => this.scheduleImmediateScreenCheck(id, runtime));
      if (runtime.agent === 'codex' && message.data.includes('\x1b[?1004h')) runtime.focusMode = true;
      for (const listener of runtime.terminalListeners) listener({ type: 'snapshot', data: message.data });
      return;
    }
    if (message.type === 'output' && typeof message.data === 'string') {
      this.handleOutput(id, message.data);
      return;
    }
    if (message.type === 'exit' && (typeof message.exitCode === 'number' || message.exitCode === null)) {
      runtime.receivedExit = true;
      const exitCode = typeof message.exitCode === 'number' ? message.exitCode : null;
      runtime.socket?.end();
      this.finishSession(id, exitCode);
    }
  }

  // Beyond the first attempts, only a vanished holder process ends the session: a live one is merely
  // slow (still starting, or this server was stalled), and finishing would strand it without a socket.
  private async reconnect(id: string, runtime: Runtime, onConnected?: () => void): Promise<void> {
    if (runtime.reconnecting) return;
    runtime.reconnecting = true;
    try {
      let wait = HOLDER_RECONNECT_DELAY_MS;
      for (let attempt = 0; attempt < HOLDER_RECONNECT_ATTEMPTS || this.holderAlive(id); attempt += 1) {
        const exit = this.readExitRecord(id);
        if (exit !== null) {
          this.finishSession(id, exit.exitCode);
          return;
        }
        await delay(wait);
        if (attempt >= HOLDER_RECONNECT_ATTEMPTS) wait = Math.min(wait * 2, HOLDER_RECONNECT_MAX_DELAY_MS);
        if (runtime.detaching || this.runtimes.get(id) !== runtime || this.shuttingDown) return;
        if (await this.connectOnce(id, runtime)) {
          onConnected?.();
          return;
        }
      }
      const exit = this.readExitRecord(id);
      this.finishSession(id, exit?.exitCode ?? null);
    } finally {
      runtime.reconnecting = false;
    }
  }

  private handleOutput(id: string, data: string): void {
    const runtime = this.runtimes.get(id);
    if (runtime === undefined) return;
    runtime.terminal.write(data);
    runtime.lastOutputAt = Date.now();
    if (runtime.agent === 'codex' && data.includes('\x1b[?1004h')) runtime.focusMode = true;
    this.inspectOsc(id, runtime, data);
    for (const listener of runtime.terminalListeners) listener({ type: 'output', data });
    this.scheduleIdleCheck(id);
  }

  private inspectOsc(id: string, runtime: Runtime, data: string): void {
    const combined = runtime.oscTail + data;
    runtime.oscTail = '';
    const osc9 = /\x1b\]9;([^\x07]*?)(?:\x07|\x1b\\)/g;
    const osc777 = /\x1b\]777;notify;([^;\x07]*);([^\x07]*?)(?:\x07|\x1b\\)/g;
    let match: RegExpExecArray | null;
    while ((match = osc9.exec(combined)) !== null) this.handleOscMessage(id, match[1] ?? '');
    while ((match = osc777.exec(combined)) !== null) this.handleOscMessage(id, match[2] ?? '');

    const lastOsc = combined.lastIndexOf('\x1b]');
    if (lastOsc >= 0) {
      const suffix = combined.slice(lastOsc);
      if (!suffix.includes('\x07') && !suffix.includes('\x1b\\')) runtime.oscTail = suffix.slice(-4096);
    } else if (combined.endsWith('\x1b')) {
      runtime.oscTail = '\x1b';
    }
  }

  private handleOscMessage(id: string, message: string): void {
    const waiting = /approv|permission|confirm/i.test(message);
    // [SPEC-MCP-1] End of the turn Cerebro cut, about to be relaunched: not the end of the work.
    if (!waiting && this.mcpFirstTurn(id) !== undefined) return;
    // Fin de tour, pas une question : « Claude is waiting for your input », « Antigravity CLI is ready for input » (agy).
    const genericIdle = /waiting for your input|ready for input/i.test(message);
    const reason = waiting ? message || 'Permission demandée' : genericIdle || !message ? 'Tour terminé' : message;
    this.setReliableState(id, waiting ? 'waiting' : 'idle', reason);
  }

  private scheduleIdleCheck(id: string): void {
    const runtime = this.runtimes.get(id);
    if (runtime === undefined) return;
    if (runtime.idleTimer !== null) clearTimeout(runtime.idleTimer);
    if (runtime.screenTimer !== null) clearTimeout(runtime.screenTimer);
    runtime.screenTimer = setTimeout(() => {
      runtime.screenTimer = null;
      if (this.runtimes.get(id) === runtime) this.inspectScreen(id, runtime);
    }, SCREEN_CHECK_DELAY_MS);
    runtime.idleTimer = setTimeout(() => {
      runtime.idleTimer = null;
      const session = this.db.getSession(id);
      if (session?.status === 'running') {
        const updated = this.db.updateSession(id, {
          status: 'idle',
          attention: false,
          attentionReason: HEURISTIC_IDLE_REASON,
        });
        if (updated !== null) this.emit({ type: 'session', session: updated });
      }
    }, IDLE_DELAY_MS);
  }

  /**
   * The session was working when the server went away: its end-of-turn hook may have been lost.
   * Agents redraw constantly while working (spinners), so a quiet screen shortly after reattaching
   * means the turn ended during the outage.
   */
  private scheduleCatchUpCheck(id: string, runtime: Runtime): void {
    const reattachedAt = Date.now();
    setTimeout(() => {
      if (this.runtimes.get(id) !== runtime || runtime.lastOutputAt > reattachedAt) return;
      if (this.db.getSession(id)?.status !== 'running') return;
      this.setReliableState(id, 'idle', 'Terminé pendant la coupure du serveur');
    }, CATCH_UP_DELAY_MS);
  }

  private scheduleImmediateScreenCheck(id: string, runtime: Runtime): void {
    if (runtime.screenTimer !== null) clearTimeout(runtime.screenTimer);
    runtime.screenTimer = setTimeout(() => {
      runtime.screenTimer = null;
      if (this.runtimes.get(id) === runtime) this.inspectScreen(id, runtime);
    }, 0);
  }

  private scheduleFocusOut(id: string, runtime: Runtime): void {
    if (runtime.focusTimer !== null) clearTimeout(runtime.focusTimer);
    runtime.focusTimer = setTimeout(() => {
      runtime.focusTimer = null;
      if (runtime.focusMode && this.runtimes.get(id) === runtime)
        this.sendHolder(runtime, { type: 'input', data: '\x1b[O' });
    }, FOCUS_OUT_DELAY_MS);
  }

  private visibleLines(runtime: Runtime, count = 20): string[] {
    const buffer = runtime.terminal.buffer.active;
    const lines: string[] = [];
    // Scan the whole viewport: full-screen TUIs (alternate buffer) often draw dialogs at the top.
    const end = buffer.baseY + runtime.terminal.rows;
    for (let y = buffer.baseY; y < end; y += 1) {
      const line = buffer.getLine(y)?.translateToString(true).trim();
      if (line) lines.push(line);
    }
    return lines.slice(-count);
  }

  /**
   * Up to `count` lines ending at the last non-empty line of the buffer, scrollback included: indentation
   * and inner blank lines kept, trailing spaces dropped. Anchored on the last non-empty line rather than
   * the bottom row, so that a screen whose content stops above the bottom still shows it.
   */
  private layoutLines(runtime: Runtime, count: number): string[] {
    const buffer = runtime.terminal.buffer.active;
    const text = (y: number): string => buffer.getLine(y)?.translateToString(true).trimEnd() ?? '';
    let last = buffer.baseY + runtime.terminal.rows - 1;
    while (last >= 0 && text(last) === '') last -= 1;
    const lines: string[] = [];
    for (let y = Math.max(0, last - count + 1); y <= last; y += 1) lines.push(text(y));
    return lines;
  }

  /**
   * Text of the live screen, or null when the session has no live terminal. By default, the last `count`
   * non-empty lines of the viewport, trimmed. With `layout`, the last `count` lines of the buffer laid out
   * as displayed (see layoutLines).
   */
  screenText(id: string, count = 20, options: { layout?: boolean } = {}): string[] | null {
    const runtime = this.runtimes.get(id);
    if (runtime === undefined) return null;
    return options.layout === true ? this.layoutLines(runtime, count) : this.visibleLines(runtime, count);
  }

  /**
   * Lines where a pending dialog can be: on an inline screen, only the bottom lines below the last
   * composer, so that transcript text (a `cat` showing « (y/n) », an echoed prompt « ❯ 1. … », a dialog
   * already answered) never passes for a question.
   */
  private promptRegion(runtime: Runtime): string[] {
    const lines = this.visibleLines(runtime, 60);
    // Full-screen TUIs (alternate buffer) draw dialogs anywhere, often at the top.
    if (runtime.terminal.buffer.active.type === 'alternate') return lines;
    const bottom = lines.slice(-PROMPT_WINDOW_LINES);
    return bottom.slice(bottom.findLastIndex((line) => COMPOSER_LINE.test(line)) + 1);
  }

  private inspectScreen(id: string, runtime: Runtime): void {
    const session = this.db.getSession(id);
    if (session === null || session.status === 'exited' || session.status === 'waiting') return;
    // The agent said its turn is over: until the next prompt it has no dialog to show, and a last message that quotes
    // one (« Trust this folder? ») would pass for it while the composer is redrawn.
    if (session.status === 'idle' && session.attentionDetail?.kind === 'turn') return;
    const lines = this.promptRegion(runtime);
    // A dialog does not quote its own question: what is between quotes is a text about one, seen alone at the bottom
    // while an agent at work redraws its screen.
    const screen = lines.join('\n').replace(QUOTED, ' ');
    if (!PROMPT_PATTERNS.some((pattern) => pattern.test(screen))) return;
    // Use the question sentence as the reason (e.g. "Trust this folder?"), else a generic label.
    let question = 'Confirmation requise';
    for (const line of lines) {
      const match = /([^?│|]{6,}\?)/.exec(line);
      if (match?.[1] !== undefined) question = match[1].replace(/^.*[.:]\s+/, '').trim();
    }
    this.setReliableState(id, 'waiting', question.slice(0, 160));
  }

  /** `detail` undefined : le détail connu est gardé (un second signal du même tour n'en apporte pas). */
  setReliableState(
    id: string,
    requested: 'waiting' | 'idle',
    requestedReason: string,
    detail?: AttentionDetail | null,
  ): Session | null {
    const session = this.db.getSession(id);
    if (session === null || session.status === 'exited') return null;
    // The agent asked through cerebro-notify then ended its turn: it is waiting for an answer, not done.
    const asked = requested === 'idle' ? this.askedQuestions.get(id) : undefined;
    const status = asked === undefined ? requested : 'waiting';
    const reason =
      asked === undefined ? requestedReason : `Question : ${asked.replace(/\s+/g, ' ').trim()}`.slice(0, 160);
    const known = detail === undefined ? session.attentionDetail : detail;
    // [SPEC-UI-3] The reason is cut for the lists: the whole question, with its choices, goes with the detail.
    const attentionDetail: AttentionDetail | null =
      asked === undefined ? known : { kind: 'turn', message: known?.kind === 'turn' ? known.message : '', asked };
    if (
      session.status === status &&
      session.attentionReason === reason &&
      JSON.stringify(session.attentionDetail) === JSON.stringify(attentionDetail)
    ) {
      return session;
    }
    // Several signals often report the same transition (codex OSC 9 + notify, Claude Stop + idle_prompt):
    // only the first one alerts, the others just refine the reason.
    // A provisional reason (silent epic step) is not a signal: a real end of turn replaces it.
    const alreadySignaled =
      session.status === status && session.attention && session.attentionReason !== UNCONFIRMED_IDLE_REASON;
    const updated = this.db.updateSession(id, {
      status,
      attention: true,
      attentionReason: alreadySignaled && session.attentionReason !== null ? session.attentionReason : reason,
      attentionDetail,
    });
    if (updated !== null) {
      this.emit({ type: 'session', session: updated });
      if (!alreadySignaled) this.emit({ type: 'alert', session: updated });
    }
    return updated;
  }

  /**
   * Claude sends idle_prompt about 60 s after its Stop hook: it only matters when that Stop was lost.
   * Its message (« Claude is waiting for your input ») reads like a question, so it is never shown.
   */
  reportIdlePrompt(id: string): void {
    const status = this.db.getSession(id)?.status;
    if (status === 'idle' || status === 'waiting') return;
    this.setReliableState(id, 'idle', 'Tour terminé');
  }

  reportTurnComplete(id: string, message: string | null): void {
    this.emit({ type: 'turn-complete', id, message });
  }

  /** Structured questions currently shown by the agent (AskUserQuestion), if any. */
  pendingQuestions(id: string): AgentQuestion[] | null {
    return this.questions.get(id) ?? null;
  }

  /**
   * Flags a session for its owner with a reason and raises the usual alert: the browser notification, and Slack when the
   * session is waiting or idle. A session that has exited keeps its status; only the browser is told.
   */
  alertAttention(id: string, reason: string): void {
    const session = this.db.getSession(id);
    if (session === null) return;
    if (session.status !== 'exited') {
      this.setReliableState(id, 'waiting', reason.slice(0, 160));
      return;
    }
    const updated = this.db.updateSession(id, { attention: true, attentionReason: reason.slice(0, 160) });
    if (updated === null) return;
    this.emit({ type: 'session', session: updated });
    this.emit({ type: 'alert', session: updated });
  }

  /** Called on `cerebro-notify --ask`: the end of the turn will then show as a question. */
  markAsked(id: string, question: string): void {
    this.askedQuestions.set(id, question.trim());
  }

  /** The user answered (prompt submitted): the next end of turn is a plain one again. */
  clearAsked(id: string): void {
    this.askedQuestions.delete(id);
    this.onPromptTyped?.(id);
  }

  /** Hook PermissionRequest : l'outil est retenu jusqu'à la notification qui met la session en attente. */
  rememberPermissionRequest(id: string, request: { tool: string | null; summary: string | null }): void {
    this.permissionRequests.set(id, request);
  }

  /** Détail à afficher pour une demande d'autorisation ; vide (outil inconnu) quand le hook n'a rien transmis. */
  takePermissionRequest(id: string): AttentionDetail {
    const request = this.permissionRequests.get(id);
    this.permissionRequests.delete(id);
    return { kind: 'permission', tool: request?.tool ?? null, summary: request?.summary ?? null };
  }

  setPendingQuestions(id: string, questions: AgentQuestion[] | null): void {
    if (questions === null) this.questions.delete(id);
    else this.questions.set(id, questions);
  }

  setRunning(id: string): Session | null {
    const session = this.db.getSession(id);
    if (session === null || session.status === 'exited') return null;
    if (session.status === 'running') return session;
    // The previous end-of-turn reason ("Tour terminé", a question…) no longer applies once work resumes.
    this.permissionRequests.delete(id);
    const updated = this.db.updateSession(id, {
      status: 'running',
      attention: false,
      attentionReason: null,
      attentionDetail: null,
    });
    if (updated !== null) this.emit({ type: 'session', session: updated });
    this.scheduleIdleCheck(id);
    return updated;
  }

  setAgentSessionId(id: string, agentSessionId: string): Session | null {
    const session = this.db.getSession(id);
    if (session === null || session.agentSessionId === agentSessionId) return session;
    const updated = this.db.updateSession(id, { agentSessionId });
    if (updated !== null) this.emit({ type: 'session', session: updated });
    return updated;
  }

  tokenMatches(id: string, token: string | undefined): boolean {
    return secretMatches(this.db.getHookToken(id), token);
  }

  seen(id: string): Session | null {
    const session = this.db.getSession(id);
    if (session === null) return null;
    if (!session.attention) return session;
    const updated = this.db.updateSession(id, { attention: false });
    if (updated !== null) this.emit({ type: 'session', session: updated });
    return updated;
  }

  rename(id: string, title: string): Session | null {
    const updated = this.db.updateSession(id, { title });
    if (updated !== null) this.emit({ type: 'session', session: updated });
    return updated;
  }

  setProtected(id: string, value: boolean): Session | null {
    if (this.deleting.has(id)) throw new SessionProtectionError('Suppression déjà en cours pour cette session.');
    const updated = this.db.setSessionProtected(id, value);
    if (updated !== null) this.emit({ type: 'session', session: updated });
    return updated;
  }

  setPinned(id: string, value: boolean): Session | null {
    if (this.deleting.has(id)) throw new SessionProtectionError('Suppression déjà en cours pour cette session.');
    const changed = this.db.setSessionPinned(id, value);
    if (changed === null) return null;
    for (const session of changed) this.emit({ type: 'session', session });
    return changed.at(-1) ?? null;
  }

  /**
   * Keystrokes of a person (web terminal, mobile keys), as opposed to text Cerebro types itself: they are
   * tracked so that automatic input does not land in, and submit, a prompt being written.
   */
  writeUserInput(id: string, data: string): boolean {
    const length = this.draftLength.get(id) ?? 0;
    const next = nextDraftLength(length, data);
    // Keys answering an agent dialog (option number, y/n, Enter) do not reach the composer.
    if (next !== length && this.db.getSession(id)?.status !== 'waiting') {
      if (next === 0) this.draftLength.delete(id);
      else this.draftLength.set(id, next);
    }
    return this.writeInput(id, data);
  }

  /**
   * A person is writing a prompt in the session: typed text not yet sent nor erased. It never expires: automatic
   * input waits for Enter or Ctrl+C rather than send a forgotten draft.
   */
  hasDraft(id: string): boolean {
    return (this.draftLength.get(id) ?? 0) > 0;
  }

  /**
   * [SPEC-BR-8] The session can be neither typed into nor resumed for now: it is being deleted, alone or with its
   * project, or a Git operation holds its folder.
   */
  isHeld(id: string): boolean {
    const path = this.inputCwd(id);
    return this.deleting.has(id) || (path !== null && this.services.gate.locked(path));
  }

  /** [SPEC-MCP-1] Where the first turn of an agy process stands, undefined once it went through to the model. */
  mcpFirstTurn(id: string): 'pending' | 'cut' | undefined {
    return this.runtimes.get(id)?.mcpFirstTurn;
  }

  setMcpFirstTurn(id: string, state: 'cut' | undefined): void {
    const runtime = this.runtimes.get(id);
    if (runtime !== undefined) runtime.mcpFirstTurn = state;
  }

  /**
   * [SPEC-UI-5] Why `writeInput` answers false, in a clause for the person who typed (« Non envoyé : … »): no terminal
   * is held for the session, or the link to the process that holds it is down.
   */
  inputRefusal(id: string): string {
    return this.runtimes.get(id) === undefined
      ? 'le terminal de la session n’est plus actif (processus arrêté, session terminée ou serveur redémarré)'
      : 'le lien avec le processus du terminal est coupé';
  }

  writeInput(id: string, data: string): boolean {
    const runtime = this.runtimes.get(id);
    if (runtime === undefined) return false;
    // xterm sends every keystroke: the database is only read to resolve the directory, then on Enter.
    if (runtime.inputCwd === undefined) runtime.inputCwd = this.inputCwd(id);
    if (
      runtime.inputCwd &&
      this.services.gate.deferInput(runtime.inputCwd, () => {
        this.writeInput(id, data);
      })
    )
      return true;
    if (!this.sendHolder(runtime, { type: 'input', data })) return false;
    if (!data.includes('\r')) return true;
    const session = this.db.getSession(id);
    if (session?.status === 'waiting' || session?.status === 'idle') {
      this.clearAsked(id);
      this.setRunning(id);
    }
    return true;
  }

  /** A project moved: shared sessions must gate their input on its new path. */
  forgetInputContexts(): void {
    for (const runtime of this.runtimes.values()) delete runtime.inputCwd;
  }

  private inputCwd(id: string): string | null {
    const workspace = workspaceFor(this.db, id);
    if (workspace) return workspace.path;
    const session = this.db.getSession(id);
    return session ? (this.db.getProject(session.projectId)?.path ?? null) : null;
  }

  resize(id: string, cols: number, rows: number, force = false): boolean {
    const runtime = this.runtimes.get(id);
    if (runtime === undefined) return false;
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return false;
    const changed = cols !== runtime.cols || rows !== runtime.rows;
    runtime.cols = cols;
    runtime.rows = rows;
    runtime.terminal.resize(cols, rows);
    const sent = this.sendHolder(
      runtime,
      force ? { type: 'resize', cols, rows, force } : { type: 'resize', cols, rows },
    );
    if (changed) this.broadcastSize(runtime);
    return sent;
  }

  /** Size of the live PTY, shared by every client: each one renders at exactly this size. */
  terminalSize(id: string): { cols: number; rows: number } | null {
    const runtime = this.runtimes.get(id);
    return runtime === undefined ? null : { cols: runtime.cols, rows: runtime.rows };
  }

  private broadcastSize(runtime: Runtime): void {
    for (const listener of runtime.terminalListeners)
      listener({ type: 'size', cols: runtime.cols, rows: runtime.rows });
  }

  terminalSnapshot(id: string): string | null {
    const runtime = this.runtimes.get(id);
    if (runtime !== undefined) return runtime.serializer.serialize();
    if (this.db.getSession(id) === null) return null;
    return readLogTail(join(LOG_DIR, `${id}.log`));
  }

  onTerminalEvent(id: string, listener: (event: TerminalEvent) => void): (() => void) | null {
    const runtime = this.runtimes.get(id);
    if (runtime === undefined) return null;
    runtime.terminalListeners.add(listener);
    runtime.terminalClients += 1;
    return () => {
      if (!runtime.terminalListeners.delete(listener)) return;
      runtime.terminalClients = Math.max(0, runtime.terminalClients - 1);
      if (runtime.terminalClients === 0 && runtime.focusMode && this.runtimes.get(id) === runtime) {
        this.sendHolder(runtime, { type: 'input', data: '\x1b[O' });
      }
    };
  }

  kill(id: string): boolean {
    const runtime = this.runtimes.get(id);
    if (runtime === undefined) return false;
    if (this.sendHolder(runtime, { type: 'kill', signal: 'SIGTERM' })) return true;
    // A live holder that does not answer (still starting, stalled, socket file gone) keeps the session
    // reconnecting indefinitely: stop it through its processes instead.
    const holders = findProcessesByArgument(holderPaths(SESSIONS_DIR, id).config);
    if (holders.length === 0) return false;
    void this.signalHolder(id, runtime, holders);
    return true;
  }

  private async signalHolder(id: string, runtime: Runtime, holders: ProcessInfo[]): Promise<void> {
    if (runtime.signalling) return;
    runtime.signalling = true;
    try {
      this.logHolderError(
        id,
        new Error(`Holder injoignable, arrêt par signal (pid ${holders.map((h) => h.pid).join(', ')})`),
      );
      const targets = holders.flatMap((holder) => processTree(holder.pid));
      signalProcesses(targets, 'SIGTERM');
      const deadline = Date.now() + FORCE_KILL_DELAY_MS;
      while (targets.some(isAlive) && Date.now() < deadline) await delay(HOLDER_START_RETRY_MS);
      // SIGTERM stays pending on a stopped process: only SIGKILL reaches it.
      signalProcesses(targets, 'SIGKILL');
      const killDeadline = Date.now() + HOLDER_KILL_WAIT_MS;
      while (targets.some(isAlive) && Date.now() < killDeadline) await delay(HOLDER_START_RETRY_MS);
      if (this.runtimes.get(id) !== runtime) return;
      if (targets.some(isAlive)) {
        this.logHolderError(id, new Error("Impossible d'arrêter les processus de la session"));
        return;
      }
      this.finishSession(id, this.readExitRecord(id)?.exitCode ?? null);
    } finally {
      runtime.signalling = false;
    }
  }

  async deleteProject(projectId: string): Promise<boolean> {
    const project = this.db.getProject(projectId);
    if (project === null) return false;
    const projectSessions = this.db.listProjectSessions(projectId);
    if (projectSessions.some((session) => session.protected)) {
      throw new SessionProtectionError(
        'Ce projet contient des sessions protégées. Décochez leur protection avant de le supprimer.',
      );
    }
    if (projectSessions.some((session) => this.db.openSubtaskCount(session.id) > 0)) {
      throw new SessionProtectionError(OPEN_SUBTASKS_PROJECT_MESSAGE);
    }
    if (projectSessions.some((session) => this.deleting.has(session.id))) {
      throw new SessionProtectionError('Suppression déjà en cours pour une session de ce projet.');
    }
    projectSessions.forEach((session) => this.deleting.add(session.id));
    try {
      await this.withProjectDeletion(projectId, async () => {
        const preparations = projectSessions.flatMap((session) => this.preparing.get(session.id) ?? []);
        if (preparations.length > 0) await Promise.all(preparations);
        await Promise.all(projectSessions.map((session) => this.stopProcesses(session.id)));
        await Promise.all(projectSessions.map((session) => archiveSessionWorktree(this.db, session.id)));
        const roots = projectSessions.map((session) => workspaceFor(this.db, session.id)?.root ?? null);
        this.db.deleteProject(projectId);
        projectSessions.forEach((session, index) => this.onSessionReleased(session.id, roots[index] ?? null));
        rmSync(join(ATTACHMENTS_DIR, `project-${projectId}`), { recursive: true, force: true });
        for (const session of projectSessions) {
          this.cleanupAllArtifacts(session.id);
          this.questions.delete(session.id);
          this.askedQuestions.delete(session.id);
          this.permissionRequests.delete(session.id);
          this.emit({ type: 'session-deleted', id: session.id });
        }
      });
      return true;
    } finally {
      projectSessions.forEach((session) => this.deleting.delete(session.id));
    }
  }

  async purgeProject(projectId: string): Promise<number | null> {
    if (this.db.getProject(projectId) === null) return null;
    const inactive = this.db
      .listProjectSessions(projectId)
      .filter((session) => this.deletable(session) && isDormant(session, Date.now()));
    const results = await Promise.allSettled(inactive.map((session) => this.delete(session.id)));
    const failed = results.filter((result) => result.status === 'rejected');
    if (failed.length > 0) {
      const deleted = results.length - failed.length;
      throw new Error(`${failed.length} session(s) impossible(s) à arrêter (${deleted} supprimée(s))`);
    }
    return inactive.length;
  }

  /** Bulk deletions skip what a single deletion would refuse: protected sessions and unfinished subtasks. */
  private deletable(session: Session): boolean {
    // The closed session of a sub-task goes with its task or 30 days after its end ([SPEC-PL-7]), not with a purge.
    if (session.subtaskId !== null && session.status === 'exited') return false;
    return !session.protected && this.db.openSubtaskCount(session.id) === 0;
  }

  /**
   * Deletes the sessions of an epic, open ones stopped first; protected ones and those with unfinished subtasks stay. Returns how many were deleted
   * and how many protected ones were kept.
   */
  async deleteEpicSessions(epicId: string): Promise<{ deleted: number; kept: number }> {
    const sessions = this.db.listSessions().filter((session) => session.epic?.id === epicId);
    const deletable = sessions.filter((session) => this.deletable(session));
    const results = await Promise.allSettled(deletable.map((session) => this.delete(session.id)));
    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed > 0)
      throw new Error(`${failed} session(s) impossible(s) à arrêter (${results.length - failed} supprimée(s))`);
    return { deleted: deletable.length, kept: sessions.length - deletable.length };
  }

  /** `withTask`: deleted with its task or long after it, not by hand: its open follow-up does not stop it. */
  async delete(id: string, { withTask = false } = {}): Promise<boolean> {
    const session = this.db.getSession(id);
    if (session === null) return false;
    if (session.protected)
      throw new SessionProtectionError('Session protégée. Décochez sa protection avant de la supprimer.');
    // Checked before stopping anything: a refused deletion leaves the session running.
    const openSubtasks = withTask ? 0 : this.db.openSubtaskCount(id);
    if (openSubtasks > 0) throw new SessionProtectionError(openSubtasksMessage(openSubtasks));
    if (this.deleting.has(id)) throw new SessionProtectionError('Suppression déjà en cours pour cette session.');
    this.deleting.add(id);
    try {
      // A launch still creating its copy records it first (so it is archived below), then aborts before spawning.
      const preparation = this.preparing.get(id);
      if (preparation !== undefined) await preparation;
      await this.stopProcesses(id);
      await archiveSessionWorktree(this.db, id);
      const root = workspaceFor(this.db, id)?.root ?? null;
      const linked = this.db
        .listTasks()
        .filter((task) => task.sessionId === id)
        .map((task) => task.id);
      this.db.deleteSession(id, { withTask });
      this.onSessionReleased(id, root);
      this.cleanupAllArtifacts(id);
      this.questions.delete(id);
      this.askedQuestions.delete(id);
      this.permissionRequests.delete(id);
      this.emit({ type: 'session-deleted', id });
      // La base délie ces tâches (ON DELETE SET NULL) : diffuser leur nouvel état.
      for (const taskId of linked) {
        const task = this.db.getTask(taskId);
        if (task !== null) this.emit({ type: 'task', task });
      }
      return true;
    } finally {
      this.deleting.delete(id);
    }
  }

  // Deleting a session must not leave its holder running: once its socket file is removed, nothing
  // could reach it again. Graceful stop first, then SIGKILL on whatever is left; throws if it survives.
  private async stopProcesses(id: string): Promise<void> {
    await this.terminate(id);
    const holderArgument = holderPaths(SESSIONS_DIR, id).config;
    const deadline = Date.now() + HOLDER_EXIT_GRACE_MS;
    while (findProcessesByArgument(holderArgument).length > 0 && Date.now() < deadline) {
      await delay(HOLDER_START_RETRY_MS);
    }
    const holders = findProcessesByArgument(holderArgument);
    if (holders.length === 0) return;
    this.logHolderError(
      id,
      new Error(`Holder toujours actif après l'arrêt, SIGKILL (pid ${holders.map((h) => h.pid).join(', ')})`),
    );
    const targets = holders.flatMap((holder) => processTree(holder.pid));
    signalProcesses(targets, 'SIGKILL');
    const killDeadline = Date.now() + HOLDER_KILL_WAIT_MS;
    while (targets.some(isAlive) && Date.now() < killDeadline) await delay(HOLDER_START_RETRY_MS);
    if (targets.some(isAlive)) throw new Error("Impossible d'arrêter les processus de la session");
  }

  // A holder that never listened: no socket to send `kill` through. Signals go to the holder by its pid (works
  // everywhere) and, where /proc lists it, to its process tree. Returns whether everything stopped.
  private async stopStartingHolder(holder: ChildProcess, exited: () => boolean): Promise<boolean> {
    const targets = holder.pid === undefined ? [] : processTree(holder.pid);
    const done = (): boolean => exited() && !targets.some(isAlive);
    const signal = (name: NodeJS.Signals): void => {
      signalProcesses(targets, name);
      if (!exited()) holder.kill(name);
    };
    signal('SIGTERM');
    const deadline = Date.now() + FORCE_KILL_DELAY_MS;
    while (!done() && Date.now() < deadline) await delay(HOLDER_START_RETRY_MS);
    if (done()) return true;
    // SIGTERM stays pending on a stopped process: only SIGKILL reaches it.
    signal('SIGKILL');
    const killDeadline = Date.now() + HOLDER_KILL_WAIT_MS;
    while (!done() && Date.now() < killDeadline) await delay(HOLDER_START_RETRY_MS);
    return done();
  }

  // The terminal log is what the UI replays for an exited session: a launch failure must show there.
  private appendTerminalError(id: string, message: string): void {
    try {
      appendFileSync(join(LOG_DIR, `${id}.log`), `\r\n\x1b[31m${message}\x1b[0m\r\n`);
    } catch (error) {
      this.logHolderError(id, error);
    }
  }

  private holderAlive(id: string): boolean {
    return findProcessesByArgument(holderPaths(SESSIONS_DIR, id).config).length > 0;
  }

  private async terminate(id: string): Promise<void> {
    const runtime = this.runtimes.get(id);
    if (runtime === undefined) return;
    const exited = new Promise<void>((resolve) => runtime.exitWaiters.add(resolve));
    const killDeadline = Date.now() + HOLDER_RECONNECT_ATTEMPTS * HOLDER_RECONNECT_DELAY_MS + 500;
    let killSent = this.kill(id);
    while (!killSent && this.runtimes.get(id) === runtime && Date.now() < killDeadline) {
      await delay(HOLDER_START_RETRY_MS);
      killSent = this.kill(id);
    }
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      exited,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, FORCE_KILL_DELAY_MS + 1_000);
      }),
    ]);
    if (timeout !== undefined) clearTimeout(timeout);
    runtime.exitWaiters.clear();
    if (this.runtimes.get(id) === runtime) this.detachRuntime(id, runtime);
  }

  private finishSession(id: string, exitCode: number | null): Session | null {
    const runtime = this.runtimes.get(id);
    if (runtime !== undefined) {
      this.runtimes.delete(id);
      runtime.receivedExit = true;
      runtime.detaching = true;
      this.clearRuntimeTimers(runtime);
      runtime.socket?.destroy();
      runtime.socket = null;
      runtime.terminal.dispose();
    }
    // A question left unanswered by the stopped agent must not resurface as the reason of a resumed session.
    this.questions.delete(id);
    this.askedQuestions.delete(id);
    this.permissionRequests.delete(id);
    cleanupSessionExtensions(SESSIONS_DIR, id);
    const updated = this.db.updateSession(id, {
      status: 'exited',
      exitCode,
      attention: false,
      attentionReason: null,
      attentionDetail: null,
    });
    if (updated !== null) {
      this.emit({ type: 'session', session: updated });
      this.onSessionReleased(id, workspaceFor(this.db, id)?.root ?? null);
    }
    if (runtime !== undefined) {
      for (const listener of runtime.terminalListeners) listener({ type: 'exit', exitCode });
      for (const resolve of runtime.exitWaiters) resolve();
      runtime.exitWaiters.clear();
    }
    return updated;
  }

  private sendHolder(runtime: Runtime, message: ClientMessage): boolean {
    if (runtime.socket === null || runtime.socket.destroyed || !runtime.socket.writable) return false;
    runtime.socket.write(encodeMessage(message));
    return true;
  }

  private detachRuntime(id: string, runtime: Runtime): void {
    if (this.runtimes.get(id) === runtime) this.runtimes.delete(id);
    runtime.detaching = true;
    this.clearRuntimeTimers(runtime);
    runtime.socket?.destroy();
    runtime.socket = null;
    runtime.terminal.dispose();
    for (const resolve of runtime.exitWaiters) resolve();
    runtime.exitWaiters.clear();
  }

  private clearRuntimeTimers(runtime: Runtime): void {
    if (runtime.idleTimer !== null) clearTimeout(runtime.idleTimer);
    if (runtime.screenTimer !== null) clearTimeout(runtime.screenTimer);
    if (runtime.focusTimer !== null) clearTimeout(runtime.focusTimer);
    runtime.idleTimer = null;
    runtime.screenTimer = null;
    runtime.focusTimer = null;
  }

  private readExitRecord(id: string): ExitRecord | null {
    try {
      const value: unknown = JSON.parse(readFileSync(holderPaths(SESSIONS_DIR, id).exit, 'utf8'));
      if (!isRecord(value)) return null;
      return {
        exitCode: typeof value.exitCode === 'number' ? value.exitCode : null,
      };
    } catch {
      return null;
    }
  }

  // Before a launch as after an exit: the next holder must not find a stale socket or exit record.
  private cleanupHolderArtifacts(id: string): void {
    const paths = holderPaths(SESSIONS_DIR, id);
    removeFile(paths.config);
    removeFile(paths.socket);
    removeFile(paths.exit);
    cleanupSessionExtensions(SESSIONS_DIR, id);
  }

  private cleanupAllArtifacts(id: string): void {
    this.cleanupHolderArtifacts(id);
    removeFile(holderPaths(SESSIONS_DIR, id).holderLog);
    removeFile(join(LOG_DIR, `${id}.log`));
    rmSync(join(ATTACHMENTS_DIR, id), { recursive: true, force: true });
  }

  private logHolderError(id: string, error: unknown): void {
    appendHolderLog(holderPaths(SESSIONS_DIR, id).holderLog, error);
  }

  async shutdown(): Promise<void> {
    if (KILL_ON_EXIT) {
      const pending = [...this.runtimes.keys()].map((id) => this.terminate(id));
      let timeout: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.all(pending),
        new Promise<void>((resolve) => {
          timeout = setTimeout(
            resolve,
            HOLDER_RECONNECT_ATTEMPTS * HOLDER_RECONNECT_DELAY_MS + FORCE_KILL_DELAY_MS + 2_000,
          );
        }),
      ]);
      if (timeout !== undefined) clearTimeout(timeout);
    }
    this.shuttingDown = true;
    for (const [id, runtime] of [...this.runtimes]) this.detachRuntime(id, runtime);
  }
}
