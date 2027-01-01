import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Catalog } from './catalog.ts';
import { DATA_DIR } from './config.ts';
import {
  convertLegacyCouncilSettings,
  DEFAULT_PERSONAS,
  defaultCompositions,
  isLegacyCouncilSettings,
  LEGACY_PERSONA_FINGERPRINTS,
  personaFingerprint,
  withoutPersona,
} from './council.ts';
import {
  DEFAULT_COMMIT_SETTINGS,
  DEFAULT_RESOLUTION_SETTINGS,
  DEFAULT_SESSION_DEFAULTS,
  normalizeMode,
  parseAttentionDetail,
  parseAutomationSettings,
  parseClaudeOptions,
  parsePersonaNeeds,
  parseTaskRunSettings,
  type Agent,
  type AttentionDetail,
  type AutomationSettings,
  type ClaudeOptions,
  type CouncilRun,
  type CouncilSettings,
  type Effort,
  type Epic,
  type Extension,
  type McpTransport,
  type Mode,
  type Persona,
  type PersonaInput,
  type Project,
  type Session,
  type SessionDefaults,
  type SessionWorktree,
  type Status,
  type Task,
  type TaskAutomation,
  type TaskExecution,
  type TaskStatus,
  type WorkspaceMode,
} from '../shared/types.ts';
import { taskExcerpt, type TaskEvent, type TaskEventKind } from '../shared/analysis.ts';
import { loadTriage } from './task-triage.ts';
import type { GlobalBacklog, GlobalEpic, GlobalTask } from '../shared/backlog.ts';
import { DEFAULT_PLANNED_MINUTES, type TodoItem } from '../shared/todos.ts';
import { parsePlanningSettings, type PlanningSettings } from '../shared/scheduler.ts';
import { parseTopicProjectSettings, type TopicProjectSettings } from '../shared/topics.ts';
import { inspectSkillDirectory, toPublicDiscoveredSkills, type StoredSkillExtension } from './skills.ts';
import { isRecord } from './util.ts';

export class SessionProtectionError extends Error {}

/** What happened to a task that a listener of `CerebroDatabase.onTaskChange` hears about. */
export type TaskChange =
  | { kind: 'created'; task: Task }
  | { kind: 'text'; task: Task; previous: Task }
  | { kind: 'done'; task: Task; dependents: string[] };
export type TaskChangeListener = (change: TaskChange) => void;

export function openSubtasksMessage(count: number): string {
  const plural = count > 1 ? 's' : '';
  const pronoun = count > 1 ? 'les' : 'la';
  return `Session avec ${count} sous-tâche${plural} non terminée${plural}. Passez-${pronoun} à « Terminée » ou « Annulée » avant de supprimer la session.`;
}

export const OPEN_SUBTASKS_PROJECT_MESSAGE =
  'Ce projet contient des sessions avec des sous-tâches non terminées. Terminez-les ou annulez-les avant de le supprimer.';

type TodoRow = Omit<TodoItem, 'done'> & { done: number };
const TODO_COLUMNS =
  'id, text, done, created_at AS createdAt, updated_at AS updatedAt, planned_at AS plannedAt, planned_minutes AS plannedMinutes';

/** [SPEC-AG-8] A meeting reminder is kept this long after it was sent, then purged at startup. */
const REMINDER_KEPT_MS = 7 * 86_400_000;
const todoFromRow = (row: TodoRow): TodoItem => ({ ...row, done: row.done === 1 });

// Un autre agent ne doit pas recevoir le modèle ou l'effort mémorisé pour le précédent.
// undefined inherits the saved choice; null explicitly resets to the Cerebro default (see parseTuning).
export function resolveSessionDefaults(
  defaults: SessionDefaults,
  overrides: Partial<SessionDefaults>,
): SessionDefaults {
  const agent = overrides.agent ?? defaults.agent;
  return {
    agent,
    mode: normalizeMode(overrides.mode ?? defaults.mode),
    model: overrides.model !== undefined ? overrides.model : agent === defaults.agent ? defaults.model : null,
    effort: overrides.effort !== undefined ? overrides.effort : agent === defaults.agent ? defaults.effort : null,
    prompt: overrides.prompt ?? defaults.prompt,
  };
}

interface ProjectRow {
  id: string;
  name: string;
  path: string;
  color: string | null;
  session_defaults: string | null;
  commit_settings: string | null;
  council_settings: string | null;
  slack_settings: string | null;
  resolution_settings: string | null;
  workspace_mode: WorkspaceMode;
  auto_push: number;
  regenerable_paths: string | null;
  extension_ids: string | null;
  pinned: number;
  paused: number;
  automation_settings: string | null;
  planning_settings: string | null;
  topic_settings: string | null;
  created_at: number;
}

interface SessionRow {
  id: string;
  project_id: string;
  agent: Agent;
  mode: Mode;
  model: string | null;
  effort: Effort | null;
  prompt: string;
  title: string;
  status: Status;
  attention: number;
  protected: number;
  pinned: number;
  attention_reason: string | null;
  attention_detail: string | null;
  agent_session_id: string | null;
  exit_code: number | null;
  hook_token: string | null;
  created_at: number;
  updated_at: number;
  workspace: string | null;
  epic_id: string | null;
  resolved_epic_title: string | null;
  pending_findings: number;
  open_subtasks: number;
  done_subtasks: number;
  subtask_id: string | null;
  extension_ids: string | null;
  claude_options: string | null;
  claude_account: string | null;
}

interface TaskRow {
  execution: string;
  id: string;
  project_id: string;
  text: string;
  status: TaskStatus;
  session_id: string | null;
  source_session_id: string | null;
  epic_id: string | null;
  origin_task_id: string | null;
  due_date: string | null;
  automation: TaskAutomation;
  run_settings: string | null;
  validated_at: number | null;
  queue_rank: number | null;
  subtasks_edited_at: number | null;
  created_at: number;
  updated_at: number;
}

interface EpicRow {
  id: string;
  project_id: string;
  title: string;
  description: string;
  source_session_id: string | null;
  origin_epic_id: string | null;
  due_date: string | null;
  created_at: number;
  updated_at: number;
}

interface GlobalTaskRow {
  id: string;
  text: string;
  epic_id: string | null;
  due_date: string | null;
  created_at: number;
  updated_at: number;
}

interface GlobalEpicRow {
  id: string;
  title: string;
  description: string;
  due_date: string | null;
  created_at: number;
  updated_at: number;
}

function globalTaskFromRow(row: GlobalTaskRow): GlobalTask {
  return {
    id: row.id,
    text: row.text,
    epicId: row.epic_id,
    dueDate: row.due_date ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function globalEpicFromRow(row: GlobalEpicRow): GlobalEpic {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    dueDate: row.due_date ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function epicFromRow(row: EpicRow): Epic {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    sourceSessionId: row.source_session_id,
    originEpicId: row.origin_epic_id ?? null,
    dueDate: row.due_date ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function taskFromRow(row: TaskRow, dependsOn: string[]): Task {
  return {
    id: row.id,
    projectId: row.project_id,
    text: row.text,
    status: row.status,
    sessionId: row.session_id,
    sourceSessionId: row.source_session_id,
    dependsOn,
    execution: row.execution ? JSON.parse(row.execution) : { type: 'llm' },
    epicId: row.epic_id ?? null,
    originTaskId: row.origin_task_id ?? null,
    dueDate: row.due_date ?? null,
    automation: row.automation === 'manual' ? 'manual' : 'auto',
    validatedAt: row.validated_at ?? null,
    queueRank: row.queue_rank ?? null,
    subtasksEditedAt: row.subtasks_edited_at ?? null,
    runSettings:
      row.run_settings === null || row.run_settings === undefined
        ? null
        : parseTaskRunSettings(JSON.parse(row.run_settings)),
    // Computed on the way out, where a task is sent to the interface (`withTriage`).
    triage: null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface PersonaRow {
  id: string;
  name: string;
  description: string;
  prompt: string;
  // Tableau JSON de PersonaNeed.
  needs: string;
  builtin: number;
  created_at: number | null;
  updated_at: number | null;
}

function personaFromRow(row: PersonaRow): Persona {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    prompt: row.prompt,
    needs: parsePersonaNeeds(JSON.parse(row.needs)),
    builtin: row.builtin === 1,
    createdAt: row.created_at ?? 0,
    updatedAt: row.updated_at ?? row.created_at ?? 0,
  };
}

export type StoredMcpTransport =
  | { type: 'http'; url: string; headers: Record<string, string> }
  | { type: 'stdio'; command: string; args: string[]; env: Record<string, string> };

export interface StoredMcpExtension {
  id: string;
  kind: 'mcp';
  name: string;
  description: string;
  transport: StoredMcpTransport;
  createdAt: number;
  updatedAt: number;
}

export type { StoredSkillExtension };

export type StoredExtension = StoredMcpExtension | StoredSkillExtension;

export type StoredExtensionInput =
  | { kind: 'mcp'; name: string; description: string; transport: StoredMcpTransport }
  | { kind: 'skill'; name: string; description: string; path: string };

interface ExtensionRow {
  id: string;
  kind: string;
  name: string;
  description: string;
  config: string;
  created_at: number;
  updated_at: number;
}

function parseStoredStringRecord(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

function storedExtensionFromRow(row: ExtensionRow): StoredExtension | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.config);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (row.kind === 'mcp') {
    let transport: StoredMcpTransport;
    if (parsed.type === 'http' && typeof parsed.url === 'string') {
      transport = { type: 'http', url: parsed.url, headers: parseStoredStringRecord(parsed.headers) };
    } else if (parsed.type === 'stdio' && typeof parsed.command === 'string') {
      const args = Array.isArray(parsed.args)
        ? parsed.args.filter((item): item is string => typeof item === 'string')
        : [];
      transport = { type: 'stdio', command: parsed.command, args, env: parseStoredStringRecord(parsed.env) };
    } else {
      return null;
    }
    return {
      id: row.id,
      kind: 'mcp',
      name: row.name,
      description: row.description,
      transport,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
  if (row.kind === 'skill' && typeof parsed.path === 'string' && parsed.path !== '') {
    return {
      id: row.id,
      kind: 'skill',
      name: row.name,
      description: row.description,
      path: parsed.path,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
  return null;
}

export function toPublicExtension(stored: StoredExtension): Extension {
  if (stored.kind === 'skill') {
    const inspected = inspectSkillDirectory(stored.path);
    return {
      id: stored.id,
      kind: 'skill',
      name: stored.name,
      description: stored.description,
      path: stored.path,
      skills: toPublicDiscoveredSkills(inspected.skills),
      missing: !inspected.exists || inspected.skills.length === 0,
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    };
  }
  const transport: McpTransport =
    stored.transport.type === 'http'
      ? { type: 'http', url: stored.transport.url, headerNames: Object.keys(stored.transport.headers) }
      : {
          type: 'stdio',
          command: stored.transport.command,
          args: stored.transport.args,
          envNames: Object.keys(stored.transport.env),
        };
  return {
    id: stored.id,
    kind: 'mcp',
    name: stored.name,
    description: stored.description,
    transport,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
  };
}

function parseStringIds(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function projectFromRow(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    color: row.color ?? null,
    createdAt: row.created_at,
    sessionDefaults: row.session_defaults === null ? { ...DEFAULT_SESSION_DEFAULTS } : JSON.parse(row.session_defaults),
    commitSettings: row.commit_settings ? JSON.parse(row.commit_settings) : { ...DEFAULT_COMMIT_SETTINGS },
    councilSettings: row.council_settings ? JSON.parse(row.council_settings) : null,
    slackSettings: row.slack_settings ? JSON.parse(row.slack_settings) : null,
    resolutionSettings: row.resolution_settings
      ? JSON.parse(row.resolution_settings)
      : { ...DEFAULT_RESOLUTION_SETTINGS },
    workspaceMode: row.workspace_mode ?? 'isolated',
    autoPush: row.auto_push === 1,
    regenerablePaths: row.regenerable_paths ? JSON.parse(row.regenerable_paths) : [],
    extensionIds: parseStringIds(row.extension_ids),
    pinned: row.pinned === 1,
    paused: row.paused === 1,
    automationSettings: parseAutomationSettings(
      row.automation_settings === null ? null : JSON.parse(row.automation_settings),
    ),
    planningSettings: parsePlanningSettings(row.planning_settings === null ? null : JSON.parse(row.planning_settings)),
    topicSettings: parseTopicProjectSettings(row.topic_settings === null ? null : JSON.parse(row.topic_settings)),
  };
}

function worktreeFromWorkspace(data: string | null): SessionWorktree | null {
  if (data === null) return null;
  const workspace = JSON.parse(data) as {
    mode: string;
    path: string;
    branch: string | null;
    removedAt?: number;
    removedAutomatically?: boolean;
  };
  if (workspace.mode !== 'isolated') return null;
  return {
    name: basename(workspace.path),
    path: workspace.path,
    branch: workspace.branch,
    removed: workspace.removedAt !== undefined,
    removedAt: workspace.removedAt ?? null,
    removedAutomatically: workspace.removedAutomatically === true,
  };
}

const SESSION_SELECT = `SELECT s.*, w.data AS workspace, COALESCE(e.title, s.epic_title) AS resolved_epic_title,
  (SELECT COALESCE(SUM(r.finding_count - (SELECT COUNT(*) FROM finding_imports i WHERE i.report_id = r.id)), 0)
    FROM review_reports r WHERE r.session_id = s.id) AS pending_findings,
  (SELECT COUNT(*) FROM session_tasks t
    WHERE t.session_id = s.id AND t.status IN ('todo', 'in_progress', 'blocked')) AS open_subtasks,
  (SELECT COUNT(*) FROM session_tasks t WHERE t.session_id = s.id AND t.status = 'done') AS done_subtasks
  FROM sessions s LEFT JOIN session_workspaces w ON w.session_id = s.id
  LEFT JOIN epics e ON e.id = s.epic_id AND e.project_id = s.project_id`;

/** Détail illisible (base modifiée à la main, format futur) : la session reste affichée, sans détail. */
function readAttentionDetail(value: string | null): AttentionDetail | null {
  if (value === null) return null;
  try {
    return parseAttentionDetail(JSON.parse(value));
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function sessionFromRow(row: SessionRow): Session {
  return {
    id: row.id,
    projectId: row.project_id,
    agent: row.agent,
    mode: row.mode,
    model: row.model,
    effort: row.effort,
    prompt: row.prompt,
    title: row.title,
    status: row.status,
    attention: row.attention !== 0,
    protected: row.protected !== 0,
    pinned: row.pinned !== 0,
    attentionReason: row.attention_reason,
    attentionDetail: readAttentionDetail(row.attention_detail),
    agentSessionId: row.agent_session_id,
    exitCode: row.exit_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    worktree: worktreeFromWorkspace(row.workspace),
    epic: row.epic_id && row.resolved_epic_title !== null ? { id: row.epic_id, title: row.resolved_epic_title } : null,
    pendingFindings: row.pending_findings,
    openSubtasks: Number(row.open_subtasks),
    // [SPEC-UI-5] The cancelled subtasks are in neither count: the total is what is still to do plus what is done.
    subtasks: { done: Number(row.done_subtasks), total: Number(row.open_subtasks) + Number(row.done_subtasks) },
    extensionIds: parseStringIds(row.extension_ids),
    claudeOptions: readClaudeOptions(row.claude_options),
    claudeAccount: row.claude_account,
    subtaskId: row.subtask_id ?? null,
  };
}

function readClaudeOptions(value: string | null): ClaudeOptions | null {
  if (value === null) return null;
  try {
    return parseClaudeOptions(JSON.parse(value));
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export class CerebroDatabase {
  readonly connection: DatabaseSync;
  private savepoints = 0;
  private readonly taskListeners = new Set<TaskChangeListener>();

  constructor(path = join(DATA_DIR, 'cerebro.db')) {
    this.connection = new DatabaseSync(path);
    this.connection.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS todos (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        agent TEXT NOT NULL CHECK (agent IN ('claude', 'codex', 'grok', 'gemini')),
        mode TEXT NOT NULL CHECK (mode IN ('default', 'auto', 'acceptEdits', 'plan', 'bypass')),
        prompt TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('starting', 'running', 'waiting', 'idle', 'exited')),
        attention INTEGER NOT NULL DEFAULT 0,
        attention_reason TEXT,
        agent_session_id TEXT,
        exit_code INTEGER,
        hook_token TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        model TEXT,
        effort TEXT
      );
      CREATE INDEX IF NOT EXISTS sessions_project_id ON sessions(project_id);
      CREATE INDEX IF NOT EXISTS sessions_updated_at ON sessions(updated_at DESC);
      CREATE TABLE IF NOT EXISTS session_tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('todo', 'in_progress', 'blocked', 'done', 'cancelled')),
        note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS session_tasks_session_id ON session_tasks(session_id);
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('todo', 'started', 'done')),
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        source_session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS tasks_project_id ON tasks(project_id);
      CREATE TABLE IF NOT EXISTS task_dependencies (
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        depends_on_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        PRIMARY KEY (task_id, depends_on_id)
      );
      CREATE INDEX IF NOT EXISTS task_dependencies_depends_on_id ON task_dependencies(depends_on_id);
      CREATE TABLE IF NOT EXISTS epics (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        source_session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS epics_project_id ON epics(project_id);
    `);
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS review_reports (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, digest TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, epic_id TEXT, UNIQUE(session_id,digest));
      CREATE TABLE IF NOT EXISTS finding_imports (report_id TEXT NOT NULL, finding_id TEXT NOT NULL, task_id TEXT NOT NULL, PRIMARY KEY(report_id,finding_id));
    `);
    // Reports are immutable: their size is stored once so session reads never parse the JSON.
    const reportColumns = this.connection.prepare('PRAGMA table_info(review_reports)').all() as unknown as {
      name: string;
    }[];
    if (!reportColumns.some((column) => column.name === 'finding_count')) {
      this.connection.exec(`ALTER TABLE review_reports ADD COLUMN finding_count INTEGER NOT NULL DEFAULT 0;
        UPDATE review_reports SET finding_count = json_array_length(data, '$.findings');`);
    }
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS worktree_inventory (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS worktree_operations (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    `);
    // Workspace records survive session deletion so unmerged work is never silently removed.
    this.connection.exec(
      'CREATE TABLE IF NOT EXISTS session_workspaces (session_id TEXT PRIMARY KEY, data TEXT NOT NULL)',
    );
    // Bumped by every write to session_workspaces, whichever code path writes it: caches derived from the table key on it.
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS table_versions (name TEXT PRIMARY KEY, version INTEGER NOT NULL);
      INSERT OR IGNORE INTO table_versions (name, version) VALUES ('session_workspaces', 0);
      CREATE TRIGGER IF NOT EXISTS session_workspaces_inserted AFTER INSERT ON session_workspaces
        BEGIN UPDATE table_versions SET version = version + 1 WHERE name = 'session_workspaces'; END;
      CREATE TRIGGER IF NOT EXISTS session_workspaces_updated AFTER UPDATE ON session_workspaces
        BEGIN UPDATE table_versions SET version = version + 1 WHERE name = 'session_workspaces'; END;
      CREATE TRIGGER IF NOT EXISTS session_workspaces_deleted AFTER DELETE ON session_workspaces
        BEGIN UPDATE table_versions SET version = version + 1 WHERE name = 'session_workspaces'; END;
    `);
    this.addColumnIfMissing('tasks', 'epic_id', 'TEXT REFERENCES epics(id) ON DELETE SET NULL');
    this.addColumnIfMissing('tasks', 'due_date', 'TEXT');
    this.addColumnIfMissing('epics', 'due_date', 'TEXT');
    this.addColumnIfMissing('tasks', 'origin_task_id', 'TEXT REFERENCES tasks(id) ON DELETE SET NULL');
    this.addColumnIfMissing('epics', 'origin_epic_id', 'TEXT REFERENCES epics(id) ON DELETE SET NULL');
    this.addColumnIfMissing('tasks', 'execution', `TEXT NOT NULL DEFAULT '{"type":"llm"}'`);
    // [SPEC API REST › PUT /api/sessions/:id/tasks/order] Existing subtasks all get 0 and keep their creation order.
    this.addColumnIfMissing('session_tasks', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS project_commands (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS operation_results (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notification_turns (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, started_at INTEGER NOT NULL, ended_at INTEGER, custom_at INTEGER, relayed_at INTEGER, automatic_at INTEGER, automatic_status TEXT);
      CREATE TABLE IF NOT EXISTS epic_runs (id TEXT PRIMARY KEY, epic_id TEXT NOT NULL REFERENCES epics(id) ON DELETE CASCADE, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS epic_workspaces (epic_id TEXT PRIMARY KEY REFERENCES epics(id) ON DELETE CASCADE, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS command_runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS global_epics (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS global_tasks (id TEXT PRIMARY KEY, text TEXT NOT NULL, epic_id TEXT REFERENCES global_epics(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS global_tasks_epic_id ON global_tasks(epic_id);
    `);
    this.addColumnIfMissing('global_tasks', 'due_date', 'TEXT');
    this.addColumnIfMissing('global_epics', 'due_date', 'TEXT');
    const notificationTurnColumns = this.connection
      .prepare('PRAGMA table_info(notification_turns)')
      .all() as unknown as { name: string }[];
    if (!notificationTurnColumns.some((column) => column.name === 'automatic_status'))
      this.connection.exec('ALTER TABLE notification_turns ADD COLUMN automatic_status TEXT');
    this.cascadeNotificationTurns();
    this.cascadeEpicRuns();
    // Colonnes générées depuis le JSON : requêtes ciblées et purge sans parser toute la table.
    const generated = (table: string, column: string, path: string): void => {
      const existing = this.connection.prepare(`PRAGMA table_xinfo(${table})`).all() as unknown as { name: string }[];
      if (!existing.some((c) => c.name === column))
        this.connection.exec(
          `ALTER TABLE ${table} ADD COLUMN ${column} GENERATED ALWAYS AS (json_extract(data,'${path}')) VIRTUAL`,
        );
    };
    generated('command_runs', 'status', '$.status');
    generated('command_runs', 'finished_at', '$.finishedAt');
    generated('operation_results', 'finished_at', '$.finishedAt');
    generated('operation_results', 'project_id', '$.projectId');
    this.connection.exec(`
      CREATE INDEX IF NOT EXISTS command_runs_task_id ON command_runs(task_id);
      CREATE INDEX IF NOT EXISTS command_runs_status ON command_runs(status);
      CREATE INDEX IF NOT EXISTS command_runs_finished_at ON command_runs(finished_at);
      CREATE INDEX IF NOT EXISTS operation_results_finished_at ON operation_results(finished_at);
      CREATE INDEX IF NOT EXISTS operation_results_project_id ON operation_results(project_id);
    `);
    // Contextes mémorisés avant la vérification complète des historiques : ils seront recontrôlés.
    this.addColumnIfMissing('epic_workspaces', 'verified', 'INTEGER NOT NULL DEFAULT 0');
    this.connection.exec('CREATE INDEX IF NOT EXISTS tasks_epic_id ON tasks(epic_id)');
    this.addColumnIfMissing('sessions', 'protected', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('sessions', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
    // Une seule session épinglée par projet.
    this.connection.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS sessions_pinned_project ON sessions(project_id) WHERE pinned = 1',
    );
    this.addColumnIfMissing('sessions', 'hook_token', 'TEXT');
    // Questions, outil à autoriser ou dernier message du tour, en JSON (AttentionDetail).
    this.addColumnIfMissing('sessions', 'attention_detail', 'TEXT');
    this.addColumnIfMissing('sessions', 'extension_ids', 'TEXT');
    this.addColumnIfMissing('sessions', 'claude_options', 'TEXT');
    // [SPEC Comptes Claude › Session] null: main account.
    this.addColumnIfMissing('sessions', 'claude_account', 'TEXT');
    for (const column of ['model', 'effort']) this.addColumnIfMissing('sessions', column, 'TEXT');
    const epicColumns = ['epic_id', 'epic_title'];
    if (epicColumns.some((name) => !this.hasColumn('sessions', name))) {
      // Le schéma et la reprise de l'historique doivent être validés ensemble.
      this.transaction(() => {
        for (const name of epicColumns) this.addColumnIfMissing('sessions', name, 'TEXT');
        this.backfillSessionEpics();
      });
    }
    this.addColumnIfMissing('projects', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing(
      'projects',
      'workspace_mode',
      "TEXT NOT NULL DEFAULT 'isolated' CHECK (workspace_mode IN ('isolated','shared'))",
    );
    this.addColumnIfMissing('projects', 'color', 'TEXT');
    this.addColumnIfMissing('projects', 'auto_push', 'INTEGER NOT NULL DEFAULT 0');
    if (this.addColumnIfMissing('projects', 'session_defaults', 'TEXT')) {
      // Reprendre les derniers choix à l'installation, sans confondre activité récente et création.
      this.connection.exec(`
        UPDATE projects SET session_defaults = (
          SELECT json_object('agent', agent, 'mode', mode, 'model', model, 'effort', effort, 'prompt', prompt)
          FROM sessions WHERE project_id = projects.id ORDER BY created_at DESC, rowid DESC LIMIT 1
        )
      `);
    }
    if (this.addColumnIfMissing('projects', 'commit_settings', 'TEXT')) {
      this.connection.exec(`UPDATE projects SET commit_settings = json_object(
          'agent', COALESCE(json_extract(session_defaults, '$.agent'), 'claude'),
          'model', json_extract(session_defaults, '$.model'),
          'effort', json_extract(session_defaults, '$.effort'), 'strategy', 'single');`);
    }
    this.addColumnIfMissing('projects', 'resolution_settings', 'TEXT');
    this.addColumnIfMissing('projects', 'regenerable_paths', 'TEXT');
    this.addColumnIfMissing('projects', 'extension_ids', 'TEXT');
    this.addColumnIfMissing('projects', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
    // Un seul projet épinglé par machine.
    this.connection.exec('CREATE UNIQUE INDEX IF NOT EXISTS projects_pinned ON projects(pinned) WHERE pinned = 1');
    this.addColumnIfMissing('projects', 'paused', 'INTEGER NOT NULL DEFAULT 0');
    this.migrateTaskAnalysis();
    this.migratePipeline();
    this.migrateAgenda();
    this.migrateTopics();
    this.connection.exec('CREATE TABLE IF NOT EXISTS automatic_commits (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    this.connection.exec(
      'CREATE TABLE IF NOT EXISTS automatic_commit_requests (id TEXT PRIMARY KEY, operation_id TEXT NOT NULL, scope TEXT NOT NULL, push INTEGER NOT NULL)',
    );
    this.connection.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS council_runs (id TEXT PRIMARY KEY, project_id TEXT, data TEXT NOT NULL);`);
    // The Claude Code « advisor » setting was removed (23/12/2026): forget what an older version stored.
    this.connection.prepare('DELETE FROM settings WHERE key = ?').run('claude_advisor');
    this.addColumnIfMissing('projects', 'council_settings', 'TEXT');
    this.addColumnIfMissing('projects', 'slack_settings', 'TEXT');
    this.connection
      .exec(`CREATE TABLE IF NOT EXISTS personas (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL, builtin INTEGER NOT NULL DEFAULT 0, created_at INTEGER, updated_at INTEGER)`);
    this.connection.exec(`CREATE TABLE IF NOT EXISTS extensions (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      config TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
    this.addColumnIfMissing('personas', 'needs', "TEXT NOT NULL DEFAULT '[]'");
    this.seedPersonas();
    this.convertLegacyCouncilSettings();
    this.seedCouncilCompositions();
    this.allowAutoMode();
    this.allowGeminiAgent();
  }

  /**
   * [SPEC-PL-13] Analysis of the tasks: their sub-tasks, questions, prerequisites and history. Every statement is
   * idempotent, and the existing projects ask for their owner's click before anything starts ([SPEC-PL-11]).
   */
  private migrateTaskAnalysis(): void {
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS task_analyses (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        "trigger" TEXT NOT NULL CHECK ("trigger" IN ('created', 'dependency-done', 'description-changed', 'manual', 'bulk', 'correction')),
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'interrupted', 'obsolete')),
        task_version TEXT,
        agent TEXT,
        model TEXT,
        effort TEXT,
        verdict TEXT CHECK (verdict IS NULL OR verdict IN ('autonomous', 'human', 'prerequisite')),
        confidence REAL,
        result TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS task_analyses_task_id ON task_analyses(task_id);
      CREATE UNIQUE INDEX IF NOT EXISTS task_analyses_queued ON task_analyses(task_id) WHERE status = 'queued';
      CREATE TABLE IF NOT EXISTS task_subtasks (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        done_criterion TEXT NOT NULL DEFAULT '',
        confidence REAL,
        status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'blocked', 'done', 'cancelled')),
        summary TEXT,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        analysis_id TEXT REFERENCES task_analyses(id) ON DELETE SET NULL,
        review_dismissed_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (task_id, position)
      );
      CREATE TABLE IF NOT EXISTS task_questions (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('question', 'action', 'confirm', 'session')),
        text TEXT NOT NULL,
        options TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'dropped')),
        answer TEXT,
        note TEXT,
        analysis_id TEXT REFERENCES task_analyses(id) ON DELETE SET NULL,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL,
        answered_at INTEGER,
        delivered_at INTEGER,
        notified_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS task_questions_task_id ON task_questions(task_id);
      CREATE INDEX IF NOT EXISTS task_questions_open ON task_questions(status) WHERE status = 'open';
      CREATE TABLE IF NOT EXISTS subtask_prerequisites (
        subtask_id TEXT NOT NULL REFERENCES task_subtasks(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('question', 'subtask')),
        ref TEXT NOT NULL,
        PRIMARY KEY (subtask_id, kind, ref)
      );
      CREATE TABLE IF NOT EXISTS task_events (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('created', 'due-date', 'dependency-added', 'dependency-refused', 'dependency-removed', 'launched', 'validated', 'note')),
        text TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS task_events_task_id ON task_events(task_id, at);
    `);
    this.addColumnIfMissing(
      'tasks',
      'automation',
      "TEXT NOT NULL DEFAULT 'auto' CHECK (automation IN ('auto', 'manual'))",
    );
    this.addColumnIfMissing('tasks', 'run_settings', 'TEXT');
    this.addColumnIfMissing('tasks', 'validated_at', 'INTEGER');
    // [SPEC-PL-2] Why a queued analysis does not start yet (JSON of `AnalysisWaiting`), set by the analyzer.
    this.addColumnIfMissing('task_analyses', 'waiting', 'TEXT');
    // [SPEC-PL-3] What was explained about a question at its owner's request (JSON of `QuestionDetails`).
    this.addColumnIfMissing('task_questions', 'details', 'TEXT');
    // A column just added holds the settings of the projects that exist before the analysis: the owner starts each task.
    if (this.addColumnIfMissing('projects', 'automation_settings', 'TEXT')) {
      this.connection.exec(`UPDATE projects SET automation_settings = '{"launch":"validated"}'`);
    }
  }

  /**
   * [SPEC-PL-13] The runs of the tasks the scheduler starts, and what the queue and the scheduler keep on the tasks,
   * the sessions and the projects. Every statement is idempotent. An open run is unique per task: a second launch of the
   * same task is refused by the database itself.
   */
  private migratePipeline(): void {
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS task_runs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('launching', 'active', 'failed', 'to-validate', 'done', 'cancelled')),
        worktree_id TEXT,
        workspace_path TEXT,
        review INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        kept_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        finished_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS task_runs_task_id ON task_runs(task_id, started_at);
      CREATE UNIQUE INDEX IF NOT EXISTS task_runs_open ON task_runs(task_id)
        WHERE status IN ('launching', 'active', 'failed', 'to-validate');
    `);
    // [SPEC-PL-7] What the update of the copy does while it holds the next sub-task (JSON of `CopyUpdateHold`).
    this.addColumnIfMissing('task_runs', 'copy_update', 'TEXT');
    this.addColumnIfMissing('tasks', 'queue_rank', 'INTEGER');
    this.addColumnIfMissing('tasks', 'subtasks_edited_at', 'INTEGER');
    this.addColumnIfMissing('sessions', 'subtask_id', 'TEXT REFERENCES task_subtasks(id) ON DELETE SET NULL');
    this.connection.exec('CREATE INDEX IF NOT EXISTS sessions_subtask_id ON sessions(subtask_id)');
    this.addColumnIfMissing('projects', 'planning_settings', 'TEXT');
  }

  /**
   * [SPEC-AG-8] The planner of the agenda: the items to run at a time (a recurring template, a task, an epic), their
   * runs, the meeting reminders already sent, and the time a to-do item holds in the grid. Every statement is
   * idempotent. A run is unique per item and planned time (`original_due_at`, empty for « Lancer maintenant »: SQLite
   * keeps several NULLs apart); a task and an epic are planned at most once at a time (their item moves).
   */
  private migrateAgenda(): void {
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS scheduled_items (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('template', 'task', 'epic')),
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
        epic_id TEXT REFERENCES epics(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        recurrence TEXT NOT NULL,
        max_minutes INTEGER,
        execution TEXT NOT NULL,
        guards TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK (kind <> 'task' OR task_id IS NOT NULL),
        CHECK (kind <> 'epic' OR epic_id IS NOT NULL)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS scheduled_items_task ON scheduled_items(task_id) WHERE task_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS scheduled_items_epic ON scheduled_items(epic_id) WHERE epic_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS scheduled_runs (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES scheduled_items(id) ON DELETE CASCADE,
        due_at INTEGER NOT NULL,
        original_due_at INTEGER,
        status TEXT NOT NULL CHECK (status IN (
          'pending', 'waiting-confirm', 'waiting-place', 'launching', 'running',
          'succeeded', 'failed', 'missed', 'skipped', 'cancelled'
        )),
        reason TEXT,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        task_run_id TEXT REFERENCES task_runs(id) ON DELETE SET NULL,
        started_at INTEGER,
        finished_at INTEGER,
        summary TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS scheduled_runs_occurrence ON scheduled_runs(item_id, original_due_at);
      CREATE INDEX IF NOT EXISTS scheduled_runs_due ON scheduled_runs(due_at);
      CREATE TABLE IF NOT EXISTS calendar_reminders (
        event_key TEXT PRIMARY KEY,
        sent_at INTEGER NOT NULL
      );
    `);
    this.addColumnIfMissing('todos', 'planned_at', 'INTEGER');
    this.addColumnIfMissing('todos', 'planned_minutes', 'INTEGER');
    // A reminder only has to outlive the meeting it announced.
    this.connection.prepare('DELETE FROM calendar_reminders WHERE sent_at < ?').run(Date.now() - REMINDER_KEPT_MS);
  }

  /**
   * [SPEC-TP-10] The topics: what a topic follows, the items collected for them (stored before any classification),
   * the proposals, the syntheses and their versions, the sessions subscribed, the batches and the notes of meetings.
   * Every statement is idempotent. An item with a `source_ref` is stored once (an item read twice, by a session watch
   * and by a topic watch, or again after a restart, adds nothing); an item « waiting for a batch » has neither topic
   * nor batch.
   */
  private migrateTopics(): void {
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS topics (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        keywords TEXT NOT NULL DEFAULT '[]',
        threshold REAL NOT NULL DEFAULT 0.75 CHECK (threshold > 0 AND threshold <= 1),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
        followed INTEGER NOT NULL DEFAULT 1 CHECK (followed IN (0, 1)),
        seen_at INTEGER,
        merged_into TEXT REFERENCES topics(id) ON DELETE SET NULL,
        synthesis TEXT,
        synthesis_version INTEGER NOT NULL DEFAULT 0,
        accepts TEXT NOT NULL DEFAULT '["slack","ci","prompt","turn","meeting"]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_contribution_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS topic_sources (
        topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('slack', 'branch', 'file', 'task', 'meeting')),
        ref TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (topic_id, kind, ref)
      );
      CREATE INDEX IF NOT EXISTS topic_sources_ref ON topic_sources(kind, ref);
      CREATE TABLE IF NOT EXISTS topic_lots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        items INTEGER NOT NULL DEFAULT 0,
        by_rule INTEGER NOT NULL DEFAULT 0,
        classified INTEGER NOT NULL DEFAULT 0,
        unclassified INTEGER NOT NULL DEFAULT 0,
        proposals INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );
      CREATE TABLE IF NOT EXISTS topic_items (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL CHECK (source IN ('slack', 'ci', 'prompt', 'turn', 'meeting', 'file', 'task')),
        source_ref TEXT,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        author TEXT,
        text TEXT NOT NULL,
        url TEXT,
        occurred_at INTEGER NOT NULL,
        collected_at INTEGER NOT NULL,
        topic_id TEXT REFERENCES topics(id) ON DELETE CASCADE,
        attach_mode TEXT CHECK (attach_mode IN ('thread', 'branch', 'session', 'file', 'task', 'meeting', 'classified', 'manual')),
        attached_at INTEGER,
        score REAL,
        nearest_topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
        nearest_score REAL,
        lot_id INTEGER REFERENCES topic_lots(id) ON DELETE SET NULL,
        synthesized INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX IF NOT EXISTS topic_items_ref ON topic_items(source, source_ref) WHERE source_ref IS NOT NULL;
      CREATE INDEX IF NOT EXISTS topic_items_topic ON topic_items(topic_id, occurred_at);
      CREATE INDEX IF NOT EXISTS topic_items_pending ON topic_items(collected_at) WHERE topic_id IS NULL AND lot_id IS NULL;
      CREATE TABLE IF NOT EXISTS topic_proposals (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        item_ids TEXT NOT NULL DEFAULT '[]',
        score REAL NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'created', 'attached', 'ignored')),
        created_at INTEGER NOT NULL,
        notified_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS topic_syntheses (
        topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        content TEXT NOT NULL,
        added TEXT NOT NULL DEFAULT '[]',
        contributions INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (topic_id, version)
      );
      CREATE TABLE IF NOT EXISTS topic_subscriptions (
        topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        last_version INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (topic_id, session_id)
      );
      CREATE INDEX IF NOT EXISTS topic_subscriptions_session ON topic_subscriptions(session_id);
      CREATE TABLE IF NOT EXISTS meeting_notes (
        id TEXT PRIMARY KEY,
        event_key TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        start INTEGER NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    this.addColumnIfMissing('projects', 'topic_settings', 'TEXT');
    this.addColumnIfMissing('topic_sources', 'created_at', 'INTEGER NOT NULL DEFAULT 0');
    // [SPEC-TP-4] 1 once a synthesis has read the contribution as it stands; an edit or a merge sets it back to 0.
    this.addColumnIfMissing('topic_items', 'synthesized', 'INTEGER NOT NULL DEFAULT 0');
    this.connection.exec(
      'CREATE INDEX IF NOT EXISTS topic_items_unread ON topic_items(topic_id) WHERE synthesized = 0 AND topic_id IS NOT NULL',
    );
  }

  private hasColumn(table: string, column: string): boolean {
    return (this.connection.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(
      (c) => c.name === column,
    );
  }

  // Indique si la colonne vient d'être ajoutée, pour reprendre l'historique une seule fois.
  private addColumnIfMissing(table: string, column: string, definition: string): boolean {
    if (this.hasColumn(table, column)) return false;
    this.connection.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    return true;
  }

  // Chaque persona par défaut est semée une seule fois par base : supprimée, elle n'est jamais réinsérée.
  // `personas_seeded` associe chaque persona semée à l'empreinte de sa ligne, relue après l'écriture : une révision de
  // DEFAULT_PERSONAS ne remplace que les personas encore identiques à cette empreinte, jamais celles que l'utilisateur
  // a modifiées.
  private seedPersonas(): void {
    this.transaction(() => {
      const stored = this.getSetting<Record<string, string> | true>('personas_seeded');
      // Ancien marqueur booléen : les cinq personas d'origine ont été semées.
      const seeded = stored === true ? { ...LEGACY_PERSONA_FINGERPRINTS } : (stored ?? {});
      let changed = stored === true;
      const now = Date.now();
      const insert = this.connection.prepare(
        'INSERT OR IGNORE INTO personas (id, name, description, prompt, needs, builtin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      );
      for (const { id, needs = [], ...rest } of DEFAULT_PERSONAS) {
        // Besoins toujours explicites : une révision qui les retire tous doit aussi les effacer.
        const text = { ...rest, needs };
        const fingerprint = personaFingerprint(text);
        const previous = seeded[id];
        if (previous === fingerprint) continue;
        if (previous === undefined) {
          const inserted = insert.run(id, text.name, text.description, text.prompt, JSON.stringify(needs), now, now);
          // Ligne de même id déjà là sans empreinte : rien ne dit qu'elle porte ce texte, elle reste non marquée.
          if (Number(inserted.changes) === 0) continue;
        } else {
          // Texte révisé : la persona doit exister encore telle qu'elle a été semée.
          const current = this.getPersona(id);
          if (current === null || personaFingerprint(current) !== previous) continue;
          this.updatePersona(id, text);
        }
        // Empreinte de la ligne relue, pas du texte visé : après une écriture incomplète, elle diffère de celle du
        // texte, et l'ouverture suivante reprend la persona au lieu de la croire modifiée par l'utilisateur.
        const written = this.getPersona(id);
        if (written === null) continue;
        seeded[id] = personaFingerprint(written);
        changed = true;
      }
      if (changed) this.putSetting('personas_seeded', seeded);
    });
  }

  // Réécrit d'un bloc le réglage global `council` puis chaque surcharge projet. `transform` ne reçoit que les réglages
  // enregistrés, le global d'abord ; seuls ceux pour lesquels il renvoie un objet sont réécrits.
  private rewriteCouncilSettings(transform: (raw: unknown) => object | null): void {
    this.transaction(() => {
      const stored = this.getSetting<unknown>('council');
      const global = stored === null ? null : transform(stored);
      if (global !== null) this.putSetting('council', global);
      const rows = this.connection
        .prepare('SELECT id, council_settings FROM projects WHERE council_settings IS NOT NULL')
        .all() as { id: string; council_settings: string }[];
      const update = this.connection.prepare('UPDATE projects SET council_settings = ? WHERE id = ?');
      for (const row of rows) {
        const settings = transform(JSON.parse(row.council_settings));
        if (settings !== null) update.run(JSON.stringify(settings), row.id);
      }
    });
  }

  // Réglages enregistrés au format `advisors[]` (conseillers embarqués) : passage au catalogue de personas.
  // Runs when the database opens, before any discovery: models resolve against the fallback lists.
  private convertLegacyCouncilSettings(): void {
    this.rewriteCouncilSettings((raw) => {
      if (!isLegacyCouncilSettings(raw)) return null;
      const { settings, created } = convertLegacyCouncilSettings(new Catalog(), raw, this.listPersonas());
      const insert = this.connection.prepare(
        'INSERT INTO personas (id, name, description, prompt, builtin, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
      );
      for (const persona of created)
        insert.run(persona.id, persona.name, persona.description, persona.prompt, persona.createdAt, persona.updatedAt);
      return settings;
    });
  }

  // Réglages enregistrés avant les compositions : ils reçoivent celles par défaut, réduites au catalogue. Une liste
  // vide reste vide : des compositions supprimées ne reviennent pas.
  private seedCouncilCompositions(): void {
    this.rewriteCouncilSettings((raw) =>
      isRecord(raw) && raw.compositions === undefined
        ? { ...raw, compositions: defaultCompositions(this.listPersonas()) }
        : null,
    );
  }

  private backfillSessionEpics(): void {
    const sessions = this.connection.prepare('SELECT id, project_id, prompt FROM sessions').all() as {
      id: string;
      project_id: string;
      prompt: string;
    }[];
    const fromRun = this.connection.prepare(`SELECT e.id, e.title FROM epic_runs r
      JOIN epics e ON e.id = r.epic_id WHERE r.id = ? AND e.project_id = ?`);
    const fromTasks = this.connection.prepare(`SELECT DISTINCT e.id, e.title FROM tasks t
      JOIN epics e ON e.id = t.epic_id WHERE t.session_id = ? AND t.project_id = ? AND e.project_id = t.project_id`);
    const save = this.connection.prepare('UPDATE sessions SET epic_id = ?, epic_title = ? WHERE id = ?');
    for (const session of sessions) {
      // Les marqueurs identifient aussi les anciennes tentatives remplacées sur la tâche.
      const marker = /^\[CEREBRO_EPIC_STEP ([^\s\]]+) [^\s\]]+\](?:\r?\n|$)/.exec(session.prompt);
      const origin = marker
        ? (fromRun.get(marker[1], session.project_id) as { id: string; title: string } | undefined)
        : undefined;
      const candidates = origin
        ? [origin]
        : (fromTasks.all(session.id, session.project_id) as { id: string; title: string }[]);
      // Aucun rapprochement sur le titre : deux epics peuvent porter le même nom.
      if (candidates.length === 1) save.run(candidates[0].id, candidates[0].title, session.id);
    }
  }

  // Les exécutions d'un epic supprimé disparaissent avec lui ; les anciennes bases sans clé étrangère sont reconstruites et purgées.
  private cascadeEpicRuns(): void {
    const row = this.connection
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'epic_runs'")
      .get() as { sql: string };
    if (!/REFERENCES\s+epics/i.test(row.sql))
      this.transaction(() =>
        this.connection.exec(`
      CREATE TABLE epic_runs_new (id TEXT PRIMARY KEY, epic_id TEXT NOT NULL REFERENCES epics(id) ON DELETE CASCADE, data TEXT NOT NULL);
      INSERT INTO epic_runs_new (rowid, id, epic_id, data) SELECT rowid, id, epic_id, data FROM epic_runs WHERE epic_id IN (SELECT id FROM epics);
      DROP TABLE epic_runs;
      ALTER TABLE epic_runs_new RENAME TO epic_runs;
    `),
      );
    this.connection.exec('CREATE INDEX IF NOT EXISTS epic_runs_epic_id ON epic_runs(epic_id)');
  }

  // Anciennes bases : table sans clé étrangère, une ligne survivait à chaque session supprimée.
  // SQLite ne permet pas d'ajouter une contrainte : on reconstruit la table sans les orphelins.
  private cascadeNotificationTurns(): void {
    if ((this.connection.prepare('PRAGMA foreign_key_list(notification_turns)').all() as unknown[]).length > 0) return;
    this.connection.exec('PRAGMA foreign_keys = OFF');
    try {
      this.connection.exec(`
        BEGIN;
        CREATE TABLE notification_turns_new (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, started_at INTEGER NOT NULL, ended_at INTEGER, custom_at INTEGER, relayed_at INTEGER, automatic_at INTEGER, automatic_status TEXT);
        INSERT INTO notification_turns_new (session_id, started_at, ended_at, custom_at, relayed_at, automatic_at, automatic_status)
          SELECT session_id, started_at, ended_at, custom_at, relayed_at, automatic_at, automatic_status FROM notification_turns
          WHERE session_id IN (SELECT id FROM sessions);
        DROP TABLE notification_turns;
        ALTER TABLE notification_turns_new RENAME TO notification_turns;
        COMMIT;
      `);
    } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    } finally {
      this.connection.exec('PRAGMA foreign_keys = ON');
    }
  }

  // SQLite ne permet pas de modifier une contrainte CHECK : on reconstruit la table.
  private allowAutoMode(): void {
    this.rebuildSessions("'auto'", (sql) =>
      sql.replace("('default', 'acceptEdits'", "('default', 'auto', 'acceptEdits'"),
    );
  }

  private allowGeminiAgent(): void {
    this.rebuildSessions("'gemini'", (sql) => sql.replace("'codex', 'grok')", "'codex', 'grok', 'gemini')"));
  }

  /** Rebuilds `sessions` from its own definition rewritten by `rewrite`, unless that definition contains `marker`. */
  private rebuildSessions(marker: string, rewrite: (sql: string) => string): void {
    const row = this.connection
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sessions'")
      .get() as { sql: string } | undefined;
    if (row === undefined || row.sql.includes(marker)) return;
    const rewritten = rewrite(row.sql);
    if (!rewritten.includes(marker)) throw new Error(`Migration de la table sessions impossible : ${marker} absent`);
    const sql = rewritten.replace(/^CREATE TABLE "?sessions"?/, 'CREATE TABLE sessions_new');
    this.connection.exec('PRAGMA foreign_keys = OFF');
    try {
      this.transaction(() =>
        this.connection.exec(`
        ${sql};
        INSERT INTO sessions_new SELECT * FROM sessions;
        DROP TABLE sessions;
        ALTER TABLE sessions_new RENAME TO sessions;
        CREATE INDEX IF NOT EXISTS sessions_project_id ON sessions(project_id);
        CREATE INDEX IF NOT EXISTS sessions_updated_at ON sessions(updated_at DESC);
      `),
      );
    } finally {
      this.connection.exec('PRAGMA foreign_keys = ON');
    }
  }

  listProjects(): Project[] {
    return (
      this.connection
        .prepare('SELECT * FROM projects ORDER BY sort_order ASC, created_at ASC, rowid ASC')
        .all() as unknown as ProjectRow[]
    ).map(projectFromRow);
  }

  reorderProjects(ids: string[]): Project[] | null {
    const projects = this.listProjects();
    const knownIds = new Set(projects.map((project) => project.id));
    if (ids.length !== projects.length || new Set(ids).size !== ids.length || ids.some((id) => !knownIds.has(id)))
      return null;

    this.transaction(() => {
      const update = this.connection.prepare('UPDATE projects SET sort_order = ? WHERE id = ?');
      ids.forEach((id, index) => update.run(index, id));
    });
    return this.listProjects();
  }

  getProject(id: string): Project | null {
    const row = this.connection.prepare('SELECT * FROM projects WHERE id = ?').get(id) as unknown as
      ProjectRow | undefined;
    return row === undefined ? null : projectFromRow(row);
  }

  // [SPEC-WS-1] A new project starts in the project folder ('shared'); 'isolated' is chosen explicitly. The SQL column
  // default stays 'isolated' (rows written before the column existed), and no stored project changes mode.
  createProject(name: string, path: string, workspaceMode: WorkspaceMode = 'shared'): Project {
    const project: Project = {
      id: randomUUID(),
      name,
      path,
      color: null,
      sessionDefaults: { ...DEFAULT_SESSION_DEFAULTS },
      commitSettings: { ...DEFAULT_COMMIT_SETTINGS },
      councilSettings: null,
      slackSettings: null,
      resolutionSettings: { ...DEFAULT_RESOLUTION_SETTINGS },
      workspaceMode,
      autoPush: false,
      regenerablePaths: [],
      extensionIds: [],
      pinned: false,
      paused: false,
      automationSettings: parseAutomationSettings(null),
      planningSettings: parsePlanningSettings(null),
      topicSettings: parseTopicProjectSettings(null),
      createdAt: Date.now(),
    };
    this.connection
      .prepare(
        `INSERT INTO projects (id, name, path, created_at, workspace_mode, sort_order)
      VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM projects))`,
      )
      .run(project.id, project.name, project.path, project.createdAt, project.workspaceMode);
    return project;
  }

  updateProject(
    id: string,
    changes: Partial<
      Pick<
        Project,
        | 'name'
        | 'path'
        | 'color'
        | 'sessionDefaults'
        | 'commitSettings'
        | 'resolutionSettings'
        | 'councilSettings'
        | 'slackSettings'
        | 'workspaceMode'
        | 'autoPush'
        | 'regenerablePaths'
        | 'extensionIds'
      >
    >,
  ): Project | null {
    const current = this.getProject(id);
    if (current === null) return null;
    const next = { ...current, ...changes };
    this.connection
      .prepare(
        'UPDATE projects SET name = ?, path = ?, color = ?, session_defaults = ?, commit_settings = ?, resolution_settings = ?, council_settings = ?, slack_settings = ?, workspace_mode = ?, auto_push = ?, regenerable_paths = ?, extension_ids = ? WHERE id = ?',
      )
      .run(
        next.name,
        next.path,
        next.color,
        JSON.stringify(next.sessionDefaults),
        JSON.stringify(next.commitSettings),
        JSON.stringify(next.resolutionSettings),
        next.councilSettings === null ? null : JSON.stringify(next.councilSettings),
        next.slackSettings === null ? null : JSON.stringify(next.slackSettings),
        next.workspaceMode,
        next.autoPush ? 1 : 0,
        JSON.stringify(next.regenerablePaths),
        JSON.stringify(next.extensionIds),
        id,
      );
    return next;
  }

  /**
   * Épingle (ou désépingle) un projet ; épingler retire l'épingle de l'autre projet de la machine
   * et sort le projet de pause. Retourne la liste des projets, ou null si le projet est introuvable.
   */
  setProjectPinned(id: string, value: boolean): Project[] | null {
    return this.transaction(() => {
      if (this.getProject(id) === null) return null;
      if (value) {
        this.connection.prepare('UPDATE projects SET pinned = 0 WHERE pinned = 1 AND id != ?').run(id);
        this.connection.prepare('UPDATE projects SET pinned = 1, paused = 0 WHERE id = ?').run(id);
      } else {
        this.connection.prepare('UPDATE projects SET pinned = 0 WHERE id = ?').run(id);
      }
      return this.listProjects();
    });
  }

  /**
   * Met en pause (ou reprend) un projet ; mettre en pause retire son épingle éventuelle.
   * Retourne la liste des projets, ou null si le projet est introuvable.
   */
  setProjectPaused(id: string, value: boolean): Project[] | null {
    return this.transaction(() => {
      if (this.getProject(id) === null) return null;
      if (value) this.connection.prepare('UPDATE projects SET paused = 1, pinned = 0 WHERE id = ?').run(id);
      else this.connection.prepare('UPDATE projects SET paused = 0 WHERE id = ?').run(id);
      return this.listProjects();
    });
  }

  // Réglages globaux de la machine, stockés en JSON par clé.
  getSetting<T>(key: string): T | null {
    const row = this.connection.prepare('SELECT data FROM settings WHERE key = ?').get(key) as
      { data: string } | undefined;
    return row === undefined ? null : (JSON.parse(row.data) as T);
  }

  putSetting(key: string, value: unknown): void {
    this.connection
      .prepare('INSERT INTO settings (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data')
      .run(key, JSON.stringify(value));
  }

  // Todo-list personnelle de la machine, conservée indépendamment des projets et de leurs backlogs.
  listTodos(): TodoItem[] {
    const rows = this.connection
      .prepare(`SELECT ${TODO_COLUMNS} FROM todos ORDER BY created_at, rowid`)
      .all() as TodoRow[];
    return rows.map(todoFromRow);
  }

  createTodo(text: string): TodoItem {
    const now = Date.now();
    const item: TodoItem = {
      id: randomUUID(),
      text,
      done: false,
      createdAt: now,
      updatedAt: now,
      plannedAt: null,
      plannedMinutes: null,
    };
    this.connection
      .prepare('INSERT INTO todos (id, text, done, created_at, updated_at) VALUES (?, ?, 0, ?, ?)')
      .run(item.id, text, now, now);
    return item;
  }

  getTodo(id: string): TodoItem | null {
    const row = this.connection.prepare(`SELECT ${TODO_COLUMNS} FROM todos WHERE id = ?`).get(id) as
      TodoRow | undefined;
    return row === undefined ? null : todoFromRow(row);
  }

  /**
   * [SPEC-AG-7] `plannedAt` places the item in the agenda grid (null takes it off, and its length with it); a placed item
   * always has a length, the one it had or `DEFAULT_PLANNED_MINUTES`.
   */
  updateTodo(
    id: string,
    patch: Partial<Pick<TodoItem, 'text' | 'done'>> & { plannedAt?: number | null; plannedMinutes?: number | null },
  ): TodoItem | null {
    const current = this.getTodo(id);
    if (current === null) return null;
    const plannedAt = patch.plannedAt === undefined ? (current.plannedAt ?? null) : patch.plannedAt;
    const plannedMinutes =
      plannedAt === null ? null : (patch.plannedMinutes ?? current.plannedMinutes ?? DEFAULT_PLANNED_MINUTES);
    const row = this.connection
      .prepare(
        `UPDATE todos SET text = COALESCE(?, text), done = COALESCE(?, done), planned_at = ?, planned_minutes = ?,
        updated_at = ? WHERE id = ? RETURNING ${TODO_COLUMNS}`,
      )
      .get(
        patch.text ?? null,
        patch.done === undefined ? null : Number(patch.done),
        plannedAt,
        plannedMinutes,
        Date.now(),
        id,
      ) as TodoRow | undefined;
    return row === undefined ? null : todoFromRow(row);
  }

  deleteTodo(id: string): boolean {
    return this.connection.prepare('DELETE FROM todos WHERE id = ?').run(id).changes > 0;
  }

  // Approbation automatique des dossiers de session (claude, codex, grok, gemini), activée par défaut.
  getTrustFolders(): boolean {
    const stored = this.getSetting<unknown>('trust_folders');
    return typeof stored === 'boolean' ? stored : true;
  }

  setTrustFolders(enabled: boolean): void {
    this.putSetting('trust_folders', enabled);
  }

  listStoredExtensions(): StoredExtension[] {
    const rows = this.connection
      .prepare('SELECT * FROM extensions ORDER BY name COLLATE NOCASE ASC, created_at ASC, rowid ASC')
      .all() as unknown as ExtensionRow[];
    return rows.flatMap((row) => {
      const parsed = storedExtensionFromRow(row);
      return parsed === null ? [] : [parsed];
    });
  }

  listExtensions(): Extension[] {
    return this.listStoredExtensions().map(toPublicExtension);
  }

  getStoredExtension(id: string): StoredExtension | null {
    const row = this.connection.prepare('SELECT * FROM extensions WHERE id = ?').get(id) as ExtensionRow | undefined;
    return row === undefined ? null : storedExtensionFromRow(row);
  }

  getExtension(id: string): Extension | null {
    const stored = this.getStoredExtension(id);
    return stored === null ? null : toPublicExtension(stored);
  }

  findExtensionByName(name: string): StoredExtension | null {
    const row = this.connection.prepare('SELECT * FROM extensions WHERE name = ? COLLATE NOCASE').get(name) as
      ExtensionRow | undefined;
    return row === undefined ? null : storedExtensionFromRow(row);
  }

  /** Extensions existantes correspondant à `ids`, dans leur ordre et sans doublon. */
  getStoredExtensionsByIds(ids: readonly string[]): StoredExtension[] {
    if (ids.length === 0) return [];
    const byId = new Map(this.listStoredExtensions().map((item) => [item.id, item]));
    const seen = new Set<string>();
    const out: StoredExtension[] = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const found = byId.get(id);
      if (found !== undefined) out.push(found);
    }
    return out;
  }

  createExtension(input: StoredExtensionInput): Extension {
    const now = Date.now();
    const id = randomUUID();
    const stored: StoredExtension =
      input.kind === 'mcp'
        ? {
            id,
            kind: 'mcp',
            name: input.name,
            description: input.description,
            transport: input.transport,
            createdAt: now,
            updatedAt: now,
          }
        : {
            id,
            kind: 'skill',
            name: input.name,
            description: input.description,
            path: input.path,
            createdAt: now,
            updatedAt: now,
          };
    const configJson = JSON.stringify(stored.kind === 'mcp' ? stored.transport : { path: stored.path });
    this.connection
      .prepare(
        'INSERT INTO extensions (id, kind, name, description, config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(stored.id, stored.kind, stored.name, stored.description, configJson, stored.createdAt, stored.updatedAt);
    return toPublicExtension(stored);
  }

  updateExtension(id: string, input: StoredExtensionInput): Extension | null {
    const current = this.getStoredExtension(id);
    if (current === null) return null;
    const updatedAt = Date.now();
    const next: StoredExtension =
      input.kind === 'mcp'
        ? {
            id: current.id,
            kind: 'mcp',
            name: input.name,
            description: input.description,
            transport: input.transport,
            createdAt: current.createdAt,
            updatedAt,
          }
        : {
            id: current.id,
            kind: 'skill',
            name: input.name,
            description: input.description,
            path: input.path,
            createdAt: current.createdAt,
            updatedAt,
          };
    const configJson = JSON.stringify(next.kind === 'mcp' ? next.transport : { path: next.path });
    this.connection
      .prepare('UPDATE extensions SET kind = ?, name = ?, description = ?, config = ?, updated_at = ? WHERE id = ?')
      .run(next.kind, next.name, next.description, configJson, next.updatedAt, id);
    return toPublicExtension(next);
  }

  /** Supprime l'extension du catalogue et la retire des sélections par défaut des projets. */
  deleteExtension(id: string): boolean {
    return this.transaction(() => {
      const deleted = Number(this.connection.prepare('DELETE FROM extensions WHERE id = ?').run(id).changes) > 0;
      if (!deleted) return false;
      const rows = this.connection
        .prepare('SELECT id, extension_ids FROM projects WHERE extension_ids IS NOT NULL')
        .all() as { id: string; extension_ids: string }[];
      const update = this.connection.prepare('UPDATE projects SET extension_ids = ? WHERE id = ?');
      for (const row of rows) {
        const ids = parseStringIds(row.extension_ids);
        if (ids.includes(id)) {
          update.run(JSON.stringify(ids.filter((item) => item !== id)), row.id);
        }
      }
      return true;
    });
  }

  listPersonas(): Persona[] {
    return (
      this.connection.prepare('SELECT * FROM personas ORDER BY created_at, rowid').all() as unknown as PersonaRow[]
    ).map(personaFromRow);
  }

  getPersona(id: string): Persona | null {
    const row = this.connection.prepare('SELECT * FROM personas WHERE id = ?').get(id) as PersonaRow | undefined;
    return row === undefined ? null : personaFromRow(row);
  }

  createPersona(input: PersonaInput): Persona {
    const now = Date.now();
    const persona: Persona = {
      id: randomUUID(),
      ...input,
      needs: input.needs ?? [],
      builtin: false,
      createdAt: now,
      updatedAt: now,
    };
    this.connection
      .prepare(
        'INSERT INTO personas (id, name, description, prompt, needs, builtin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
      )
      .run(persona.id, persona.name, persona.description, persona.prompt, JSON.stringify(persona.needs), now, now);
    return persona;
  }

  updatePersona(id: string, changes: Partial<PersonaInput>): Persona | null {
    const current = this.getPersona(id);
    if (current === null) return null;
    const next = { ...current, ...changes, updatedAt: Date.now() };
    this.connection
      .prepare('UPDATE personas SET name = ?, description = ?, prompt = ?, needs = ?, updated_at = ? WHERE id = ?')
      .run(next.name, next.description, next.prompt, JSON.stringify(next.needs), next.updatedAt, id);
    return next;
  }

  // Retire aussi la persona des réglages globaux et des surcharges projet ; les runs gardent leur copie.
  deletePersona(id: string): boolean {
    return this.transaction(() => {
      const deleted = Number(this.connection.prepare('DELETE FROM personas WHERE id = ?').run(id).changes) > 0;
      if (deleted) {
        const remaining = this.listPersonas();
        this.rewriteCouncilSettings((raw) => withoutPersona(raw as CouncilSettings, id, remaining));
      }
      return deleted;
    });
  }

  saveCouncilRun(run: CouncilRun): boolean {
    // Une fin d'appel tardive ne doit jamais recréer un rapport après suppression du projet.
    return (
      Number(
        this.connection
          .prepare(
            `INSERT INTO council_runs (id, project_id, data)
      SELECT ?, ?, ? WHERE ? IS NULL OR EXISTS (SELECT 1 FROM projects WHERE id = ?)
      ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, data = excluded.data`,
          )
          .run(run.id, run.projectId, JSON.stringify(run), run.projectId, run.projectId).changes,
      ) > 0
    );
  }

  // Les runs enregistrés avant les images jointes n'en ont pas, ni d'issue observée ceux d'avant ce champ.
  private readCouncilRun(data: string): CouncilRun {
    const run = JSON.parse(data) as CouncilRun;
    run.images ??= [];
    run.outcome ??= null;
    return run;
  }

  getCouncilRun(id: string): CouncilRun | null {
    const row = this.connection.prepare('SELECT data FROM council_runs WHERE id = ?').get(id) as
      { data: string } | undefined;
    return row === undefined ? null : this.readCouncilRun(row.data);
  }

  // undefined : tous les runs ; null : ceux lancés hors projet. Les plus récents d'abord.
  listCouncilRuns(projectId?: string | null): CouncilRun[] {
    const order = "ORDER BY json_extract(data, '$.startedAt') DESC, rowid DESC";
    const rows =
      projectId === undefined
        ? this.connection.prepare(`SELECT data FROM council_runs ${order}`).all()
        : projectId === null
          ? this.connection.prepare(`SELECT data FROM council_runs WHERE project_id IS NULL ${order}`).all()
          : this.connection.prepare(`SELECT data FROM council_runs WHERE project_id = ? ${order}`).all(projectId);
    return (rows as { data: string }[]).map((row) => this.readCouncilRun(row.data));
  }

  deleteCouncilRun(id: string): boolean {
    return Number(this.connection.prepare('DELETE FROM council_runs WHERE id = ?').run(id).changes) > 0;
  }

  setSessionDefaults(projectId: string, defaults: SessionDefaults): void {
    this.connection
      .prepare('UPDATE projects SET session_defaults = ? WHERE id = ?')
      .run(JSON.stringify(defaults), projectId);
  }

  /** [SPEC-PL-11] Written apart from `updateProject`: a project that follows the defaults keeps a null column. */
  /** `null`: the project follows the defaults again. */
  setProjectAutomationSettings(id: string, settings: AutomationSettings | null): Project | null {
    this.connection
      .prepare('UPDATE projects SET automation_settings = ? WHERE id = ?')
      .run(settings === null ? null : JSON.stringify(settings), id);
    return this.getProject(id);
  }

  /** [SPEC-PL-11] `null`: the project follows the defaults again. */
  setProjectPlanningSettings(id: string, settings: PlanningSettings | null): Project | null {
    this.connection
      .prepare('UPDATE projects SET planning_settings = ? WHERE id = ?')
      .run(settings === null ? null : JSON.stringify(settings), id);
    return this.getProject(id);
  }

  /** [SPEC-TP-8] `null`: the project follows the defaults again. */
  setProjectTopicSettings(id: string, settings: TopicProjectSettings | null): Project | null {
    this.connection
      .prepare('UPDATE projects SET topic_settings = ? WHERE id = ?')
      .run(settings === null ? null : JSON.stringify(settings), id);
    return this.getProject(id);
  }

  deleteProject(id: string): boolean {
    if (this.listProjectSessions(id).some((session) => session.protected)) {
      throw new SessionProtectionError(
        'Ce projet contient des sessions protégées. Décochez leur protection avant de le supprimer.',
      );
    }
    if (this.listProjectSessions(id).some((session) => this.openSubtaskCount(session.id) > 0)) {
      throw new SessionProtectionError(OPEN_SUBTASKS_PROJECT_MESSAGE);
    }
    return this.transaction(() => {
      this.noteDeletedDependencies('SELECT id FROM tasks WHERE project_id = ?', [id], ' avec son projet');
      this.connection.prepare('DELETE FROM council_runs WHERE project_id = ?').run(id);
      this.connection.prepare('DELETE FROM operation_results WHERE project_id = ?').run(id);
      return Number(this.connection.prepare('DELETE FROM projects WHERE id = ?').run(id).changes) > 0;
    });
  }

  listSessions(): Session[] {
    return (
      this.connection
        .prepare(`${SESSION_SELECT} ORDER BY s.created_at DESC, s.rowid DESC`)
        .all() as unknown as SessionRow[]
    ).map(sessionFromRow);
  }

  listProjectSessions(projectId: string): Session[] {
    return (
      this.connection
        .prepare(`${SESSION_SELECT} WHERE s.project_id = ? ORDER BY s.created_at DESC, s.rowid DESC`)
        .all(projectId) as unknown as SessionRow[]
    ).map(sessionFromRow);
  }

  getSession(id: string): Session | null {
    const row = this.connection.prepare(`${SESSION_SELECT} WHERE s.id = ?`).get(id) as unknown as
      SessionRow | undefined;
    return row === undefined ? null : sessionFromRow(row);
  }

  createSession(
    input: Pick<
      Session,
      'id' | 'projectId' | 'agent' | 'mode' | 'model' | 'effort' | 'prompt' | 'title' | 'status' | 'agentSessionId'
    > & {
      extensionIds?: string[];
      claudeOptions?: ClaudeOptions | null;
      claudeAccount?: string | null;
      subtaskId?: string | null;
    },
    hookToken: string,
    epicId: string | null = null,
  ): Session {
    const epic = epicId === null ? null : this.getEpic(epicId);
    if (epicId !== null && (!epic || epic.projectId !== input.projectId))
      throw new Error('Epic introuvable dans ce projet');
    const now = Date.now();
    const extensionIds = input.extensionIds ? [...new Set(input.extensionIds)] : [];
    const session: Session = {
      ...input,
      attention: false,
      protected: false,
      pinned: false,
      attentionReason: null,
      attentionDetail: null,
      exitCode: null,
      createdAt: now,
      updatedAt: now,
      worktree: null,
      epic: epic ? { id: epic.id, title: epic.title } : null,
      pendingFindings: 0,
      openSubtasks: 0,
      subtasks: { done: 0, total: 0 },
      extensionIds,
      claudeOptions: input.claudeOptions ?? null,
      claudeAccount: input.claudeAccount ?? null,
      subtaskId: input.subtaskId ?? null,
    };
    this.connection
      .prepare(
        `
      INSERT INTO sessions (
        id, project_id, agent, mode, prompt, title, status, attention,
        attention_reason, agent_session_id, exit_code, hook_token, created_at, updated_at, model, effort, epic_id, epic_title, extension_ids, claude_options, claude_account, subtask_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        session.id,
        session.projectId,
        session.agent,
        session.mode,
        session.prompt,
        session.title,
        session.status,
        0,
        null,
        session.agentSessionId,
        null,
        hookToken,
        session.createdAt,
        session.updatedAt,
        session.model,
        session.effort,
        session.epic?.id ?? null,
        session.epic?.title ?? null,
        JSON.stringify(session.extensionIds),
        session.claudeOptions === null ? null : JSON.stringify(session.claudeOptions),
        session.claudeAccount,
        session.subtaskId,
      );
    return session;
  }

  getHookToken(id: string): string | null {
    const row = this.connection.prepare('SELECT hook_token FROM sessions WHERE id = ?').get(id) as unknown as
      { hook_token: string | null } | undefined;
    return row?.hook_token ?? null;
  }

  setHookToken(id: string, hookToken: string): boolean {
    return (
      Number(this.connection.prepare('UPDATE sessions SET hook_token = ? WHERE id = ?').run(hookToken, id).changes) > 0
    );
  }

  updateSession(
    id: string,
    changes: Partial<
      Pick<
        Session,
        | 'title'
        | 'status'
        | 'attention'
        | 'attentionReason'
        | 'attentionDetail'
        | 'agentSessionId'
        | 'exitCode'
        | 'claudeAccount'
      >
    >,
  ): Session | null {
    const current = this.getSession(id);
    if (current === null) return null;
    const next = { ...current, ...changes, updatedAt: Date.now() };
    this.connection
      .prepare(
        `
      UPDATE sessions SET title = ?, status = ?, attention = ?, attention_reason = ?, attention_detail = ?,
        agent_session_id = ?, exit_code = ?, claude_account = ?, updated_at = ? WHERE id = ?
    `,
      )
      .run(
        next.title,
        next.status,
        next.attention ? 1 : 0,
        next.attentionReason,
        next.attentionDetail === null ? null : JSON.stringify(next.attentionDetail),
        next.agentSessionId,
        next.exitCode,
        next.claudeAccount,
        next.updatedAt,
        id,
      );
    return next;
  }

  setSessionProtected(id: string, value: boolean): Session | null {
    // Changing protection is not activity: keep the session's age and dormant status.
    this.connection.prepare('UPDATE sessions SET protected = ? WHERE id = ?').run(value ? 1 : 0, id);
    return this.getSession(id);
  }

  /**
   * Épingle (ou désépingle) une session ; épingler retire l'épingle de l'autre session du projet.
   * Retourne les sessions modifiées, la session demandée en dernier, ou null si elle est introuvable.
   */
  setSessionPinned(id: string, value: boolean): Session[] | null {
    return this.transaction(() => {
      const session = this.getSession(id);
      if (session === null) return null;
      // Comme la protection, l'épingle n'est pas une activité : l'âge des sessions est conservé.
      const unpinned = value
        ? this.listProjectSessions(session.projectId).filter((other) => other.pinned && other.id !== id)
        : [];
      const update = this.connection.prepare('UPDATE sessions SET pinned = ? WHERE id = ?');
      for (const other of unpinned) update.run(0, other.id);
      update.run(value ? 1 : 0, id);
      return [...unpinned.map((other) => ({ ...other, pinned: false })), { ...session, pinned: value }];
    });
  }

  /** Subtasks still todo, in progress or blocked: they forbid deleting their session. */
  openSubtaskCount(sessionId: string): number {
    const row = this.connection
      .prepare(
        `SELECT COUNT(*) AS count FROM session_tasks
        WHERE session_id = ? AND status IN ('todo', 'in_progress', 'blocked')`,
      )
      .get(sessionId) as { count: number };
    return Number(row.count);
  }

  /** `withTask`: it goes with the task it worked on, whatever its own follow-up still lists ([SPEC-PL-7]). */
  deleteSession(id: string, { withTask = false } = {}): boolean {
    if (this.getSession(id)?.protected) {
      throw new SessionProtectionError('Session protégée. Décochez sa protection avant de la supprimer.');
    }
    const open = withTask ? 0 : this.openSubtaskCount(id);
    if (open > 0) throw new SessionProtectionError(openSubtasksMessage(open));
    return Number(this.connection.prepare('DELETE FROM sessions WHERE id = ?').run(id).changes) > 0;
  }

  listTasks(): Task[] {
    const edges = this.connection
      .prepare('SELECT task_id, depends_on_id FROM task_dependencies ORDER BY rowid')
      .all() as unknown as {
      task_id: string;
      depends_on_id: string;
    }[];
    const deps = new Map<string, string[]>();
    for (const edge of edges) deps.set(edge.task_id, [...(deps.get(edge.task_id) ?? []), edge.depends_on_id]);
    return (
      this.connection.prepare('SELECT * FROM tasks ORDER BY created_at ASC, rowid ASC').all() as unknown as TaskRow[]
    ).map((row) => taskFromRow(row, deps.get(row.id) ?? []));
  }

  /**
   * The tasks as the interface reads them, with their triage ([SPEC-PL-1]) computed from the analysis rows and the run
   * that failed ([SPEC-PL-7]): the list says « Bloquée » of the tasks the Pipeline says it of.
   */
  withTriage(tasks: Task[]): Task[] {
    const triage = loadTriage(this.connection, tasks.length === 1 ? [(tasks[0] as Task).id] : null);
    const failed = new Map(
      (
        this.connection
          .prepare("SELECT id, task_id, reason FROM task_runs WHERE status = 'failed'")
          .all() as unknown as {
          id: string;
          task_id: string;
          reason: string | null;
        }[]
      ).map((row) => [row.task_id, { id: row.id, reason: row.reason }]),
    );
    return tasks.map((task) => ({
      ...task,
      triage: triage.get(task.id) ?? null,
      failedRun: task.status !== 'done' && task.automation === 'auto' ? (failed.get(task.id) ?? null) : null,
    }));
  }

  getTask(id: string): Task | null {
    const row = this.connection.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow | undefined;
    return row === undefined ? null : taskFromRow(row, this.taskDependencies(id));
  }

  private taskDependencies(id: string): string[] {
    return (
      this.connection
        .prepare('SELECT depends_on_id FROM task_dependencies WHERE task_id = ? ORDER BY rowid')
        .all(id) as unknown as {
        depends_on_id: string;
      }[]
    ).map((row) => row.depends_on_id);
  }

  // Tâches qui dépendent de `id` (à rediffuser quand elle disparaît).
  listDependents(id: string): string[] {
    return (
      this.connection.prepare('SELECT task_id FROM task_dependencies WHERE depends_on_id = ?').all(id) as unknown as {
        task_id: string;
      }[]
    ).map((row) => row.task_id);
  }

  setTaskDependencies(id: string, dependsOn: string[]): void {
    this.transaction(() => {
      this.connection.prepare('DELETE FROM task_dependencies WHERE task_id = ?').run(id);
      const insert = this.connection.prepare('INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (?, ?)');
      for (const dep of new Set(dependsOn)) insert.run(id, dep);
    });
  }

  createTask(
    projectId: string,
    text: string,
    sourceSessionId: string | null,
    epicId: string | null = null,
    execution: TaskExecution = { type: 'llm' },
    originTaskId: string | null = null,
    dueDate: string | null = null,
  ): Task {
    const now = Date.now();
    const task: Task = {
      id: randomUUID(),
      projectId,
      text,
      status: 'todo',
      sessionId: null,
      sourceSessionId,
      dependsOn: [],
      execution,
      epicId,
      originTaskId,
      dueDate,
      automation: 'auto',
      validatedAt: null,
      queueRank: null,
      subtasksEditedAt: null,
      runSettings: null,
      triage: null,
      createdAt: now,
      updatedAt: now,
    };
    this.transaction(() => {
      this.connection
        .prepare(
          `
      INSERT INTO tasks (id, project_id, text, status, session_id, source_session_id, epic_id, created_at, updated_at, execution, origin_task_id, due_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
        )
        .run(
          task.id,
          task.projectId,
          task.text,
          task.status,
          null,
          sourceSessionId,
          epicId,
          now,
          now,
          JSON.stringify(execution),
          originTaskId,
          dueDate,
        );
      this.recordTaskEvent(
        task.id,
        'created',
        originTaskId === null ? '' : 'Copie d’une tâche confiée par un autre projet.',
      );
      this.emitTaskChange({ kind: 'created', task });
    });
    return task;
  }

  updateTask(
    id: string,
    changes: Partial<
      Pick<
        Task,
        | 'text'
        | 'status'
        | 'sessionId'
        | 'dependsOn'
        | 'epicId'
        | 'execution'
        | 'dueDate'
        | 'automation'
        | 'validatedAt'
        | 'queueRank'
        | 'subtasksEditedAt'
        | 'runSettings'
      >
    >,
  ): Task | null {
    const current = this.getTask(id);
    if (current === null) return null;
    const next = { ...current, ...changes, updatedAt: Date.now() };
    // La tâche et ses dépendances changent ensemble.
    return this.transaction(() => {
      this.connection
        .prepare(
          'UPDATE tasks SET text = ?, status = ?, session_id = ?, epic_id = ?, updated_at = ?, execution = ?, due_date = ?, automation = ?, validated_at = ?, queue_rank = ?, subtasks_edited_at = ?, run_settings = ? WHERE id = ?',
        )
        .run(
          next.text,
          next.status,
          next.sessionId,
          next.epicId,
          next.updatedAt,
          JSON.stringify(next.execution),
          next.dueDate,
          next.automation,
          next.validatedAt,
          next.queueRank,
          next.subtasksEditedAt,
          next.runSettings === null ? null : JSON.stringify(next.runSettings),
          id,
        );
      if (changes.dueDate !== undefined && next.dueDate !== current.dueDate) {
        this.recordTaskEvent(
          id,
          'due-date',
          next.dueDate === null ? 'Échéance retirée.' : `Échéance : ${next.dueDate}.`,
        );
      }
      if (changes.dependsOn !== undefined) {
        this.setTaskDependencies(id, changes.dependsOn);
        next.dependsOn = this.taskDependencies(id);
        for (const added of next.dependsOn.filter((dep) => !current.dependsOn.includes(dep)))
          this.recordTaskEvent(id, 'dependency-added', `Dépend de ${this.taskLabel(added, current.projectId)}.`);
        for (const removed of current.dependsOn.filter((dep) => !next.dependsOn.includes(dep)))
          this.recordTaskEvent(
            id,
            'dependency-removed',
            `Ne dépend plus de ${this.taskLabel(removed, current.projectId)}.`,
          );
      }
      if (changes.text !== undefined && next.text !== current.text)
        this.emitTaskChange({ kind: 'text', task: next, previous: current });
      if (changes.status === 'done' && current.status !== 'done')
        this.emitTaskChange({ kind: 'done', task: next, dependents: this.listDependents(id) });
      return next;
    });
  }

  deleteTask(id: string): boolean {
    return this.transaction(() => {
      this.noteDeletedDependencies('SELECT id FROM tasks WHERE id = ?', [id], '');
      return Number(this.connection.prepare('DELETE FROM tasks WHERE id = ?').run(id).changes) > 0;
    });
  }

  /**
   * Registers a listener of the tasks created, of their text changed and of their completion, whatever the code that
   * writes them. It runs inside the write: its own database writes join it, and an error it throws undoes the whole
   * write for the caller to see. Nothing is registered by the constructor: a script that writes through the database
   * alone (the test base) triggers nothing. Returns the function that removes it.
   */
  onTaskChange(listener: TaskChangeListener): () => void {
    this.taskListeners.add(listener);
    return () => this.taskListeners.delete(listener);
  }

  private emitTaskChange(change: TaskChange): void {
    for (const listener of this.taskListeners) listener(change);
  }

  /** `« first line »`, followed by `(projet X)` when the task is not in `fromProjectId`; the id when it is gone. */
  private taskLabel(taskId: string, fromProjectId: string): string {
    const task = this.getTask(taskId);
    if (task === null) return taskId;
    const project = task.projectId === fromProjectId ? null : this.getProject(task.projectId);
    return `« ${taskExcerpt(task.text)} »${project === null ? '' : ` (projet ${project.name})`}`;
  }

  /**
   * [SPEC-DP-1] A task or a project deleted takes the dependencies on its tasks with it (cascade of
   * `task_dependencies`, which knows no callback): each task outside the deletion that waited for one of them
   * notes it, before the rows disappear. `deleted` selects the ids of the tasks about to go.
   */
  private noteDeletedDependencies(deleted: string, params: string[], because: string): void {
    const rows = this.connection
      .prepare(
        `SELECT d.task_id AS waiting, d.depends_on_id AS gone FROM task_dependencies d
         WHERE d.depends_on_id IN (${deleted}) AND d.task_id NOT IN (${deleted}) ORDER BY d.rowid`,
      )
      .all(...params, ...params) as unknown as { waiting: string; gone: string }[];
    for (const { waiting, gone } of rows) {
      const from = this.getTask(waiting)?.projectId ?? '';
      this.recordTaskEvent(
        waiting,
        'dependency-removed',
        `La tâche ${this.taskLabel(gone, from)} a été supprimée${because} : la dépendance est retirée.`,
      );
    }
  }

  recordTaskEvent(taskId: string, kind: TaskEventKind, text = ''): TaskEvent {
    const event: TaskEvent = { id: randomUUID(), taskId, at: Date.now(), kind, text };
    this.connection
      .prepare('INSERT INTO task_events (id, task_id, at, kind, text) VALUES (?, ?, ?, ?, ?)')
      .run(event.id, taskId, event.at, kind, text);
    return event;
  }

  /** The history of a task, oldest first. */
  listTaskEvents(taskId: string): TaskEvent[] {
    return (
      this.connection
        .prepare('SELECT id, task_id, at, kind, text FROM task_events WHERE task_id = ? ORDER BY at ASC, rowid ASC')
        .all(taskId) as unknown as { id: string; task_id: string; at: number; kind: TaskEventKind; text: string }[]
    ).map((row) => ({ id: row.id, taskId: row.task_id, at: row.at, kind: row.kind, text: row.text }));
  }

  deleteCompletedBacklog(projectId: string): { taskIds: string[]; epicIds: string[]; dependentIds: string[] } {
    return this.transaction(() => {
      const tasks = this.listTasks().filter((task) => task.projectId === projectId);
      const taskIds = tasks.filter((task) => task.status === 'done').map((task) => task.id);
      // Identifier les epics terminés avant de retirer leurs tâches. Un epic vide reste à faire.
      const epicIds = this.listEpics()
        .filter((epic) => {
          if (epic.projectId !== projectId) return false;
          const members = tasks.filter((task) => task.epicId === epic.id);
          return members.length > 0 && members.every((task) => task.status === 'done');
        })
        .map((epic) => epic.id);
      const dependentIds = [...new Set(taskIds.flatMap((id) => this.listDependents(id)))];
      for (const id of taskIds) this.deleteTask(id);
      for (const id of epicIds) this.deleteEpic(id);
      return { taskIds, epicIds, dependentIds };
    }, 'IMMEDIATE');
  }

  listEpics(): Epic[] {
    return (
      this.connection.prepare('SELECT * FROM epics ORDER BY created_at ASC, rowid ASC').all() as unknown as EpicRow[]
    ).map(epicFromRow);
  }

  getEpic(id: string): Epic | null {
    const row = this.connection.prepare('SELECT * FROM epics WHERE id = ?').get(id) as unknown as EpicRow | undefined;
    return row === undefined ? null : epicFromRow(row);
  }

  createEpic(
    projectId: string,
    title: string,
    description: string,
    sourceSessionId: string | null,
    originEpicId: string | null = null,
    dueDate: string | null = null,
  ): Epic {
    const now = Date.now();
    const epic: Epic = {
      id: randomUUID(),
      projectId,
      title,
      description,
      sourceSessionId,
      originEpicId,
      dueDate,
      createdAt: now,
      updatedAt: now,
    };
    this.connection
      .prepare(
        `
      INSERT INTO epics (id, project_id, title, description, source_session_id, created_at, updated_at, origin_epic_id, due_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(epic.id, projectId, title, description, sourceSessionId, now, now, originEpicId, dueDate);
    return epic;
  }

  updateEpic(id: string, changes: Partial<Pick<Epic, 'title' | 'description' | 'dueDate'>>): Epic | null {
    const current = this.getEpic(id);
    if (current === null) return null;
    const next = { ...current, ...changes, updatedAt: Date.now() };
    this.connection
      .prepare('UPDATE epics SET title = ?, description = ?, due_date = ?, updated_at = ? WHERE id = ?')
      .run(next.title, next.description, next.dueDate, next.updatedAt, id);
    this.connection.prepare('UPDATE sessions SET epic_title = ? WHERE epic_id = ?').run(next.title, id);
    return next;
  }

  // Les tâches de l'epic restent dans le backlog, sans epic (ON DELETE SET NULL).
  deleteEpic(id: string): boolean {
    return Number(this.connection.prepare('DELETE FROM epics WHERE id = ?').run(id).changes) > 0;
  }

  listGlobalBacklog(): GlobalBacklog {
    const tasks = this.connection
      .prepare('SELECT * FROM global_tasks ORDER BY created_at ASC, rowid ASC')
      .all() as unknown as GlobalTaskRow[];
    const epics = this.connection
      .prepare('SELECT * FROM global_epics ORDER BY created_at ASC, rowid ASC')
      .all() as unknown as GlobalEpicRow[];
    return { tasks: tasks.map(globalTaskFromRow), epics: epics.map(globalEpicFromRow) };
  }

  getGlobalTask(id: string): GlobalTask | null {
    const row = this.connection.prepare('SELECT * FROM global_tasks WHERE id = ?').get(id) as unknown as
      GlobalTaskRow | undefined;
    return row === undefined ? null : globalTaskFromRow(row);
  }

  getGlobalEpic(id: string): GlobalEpic | null {
    const row = this.connection.prepare('SELECT * FROM global_epics WHERE id = ?').get(id) as unknown as
      GlobalEpicRow | undefined;
    return row === undefined ? null : globalEpicFromRow(row);
  }

  createGlobalTask(text: string, epicId: string | null, dueDate: string | null = null): GlobalTask {
    const now = Date.now();
    const task: GlobalTask = { id: randomUUID(), text, epicId, dueDate, createdAt: now, updatedAt: now };
    this.connection
      .prepare(
        'INSERT INTO global_tasks (id, text, epic_id, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(task.id, text, epicId, dueDate, now, now);
    return task;
  }

  updateGlobalTask(id: string, changes: Partial<Pick<GlobalTask, 'text' | 'epicId' | 'dueDate'>>): GlobalTask | null {
    const current = this.getGlobalTask(id);
    if (current === null) return null;
    const next = { ...current, ...changes, updatedAt: Date.now() };
    this.connection
      .prepare('UPDATE global_tasks SET text = ?, epic_id = ?, due_date = ?, updated_at = ? WHERE id = ?')
      .run(next.text, next.epicId, next.dueDate, next.updatedAt, id);
    return next;
  }

  deleteGlobalTask(id: string): boolean {
    return Number(this.connection.prepare('DELETE FROM global_tasks WHERE id = ?').run(id).changes) > 0;
  }

  createGlobalEpic(title: string, description: string, dueDate: string | null = null): GlobalEpic {
    const now = Date.now();
    const epic: GlobalEpic = { id: randomUUID(), title, description, dueDate, createdAt: now, updatedAt: now };
    this.connection
      .prepare(
        'INSERT INTO global_epics (id, title, description, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(epic.id, title, description, dueDate, now, now);
    return epic;
  }

  updateGlobalEpic(
    id: string,
    changes: Partial<Pick<GlobalEpic, 'title' | 'description' | 'dueDate'>>,
  ): GlobalEpic | null {
    const current = this.getGlobalEpic(id);
    if (current === null) return null;
    const next = { ...current, ...changes, updatedAt: Date.now() };
    this.connection
      .prepare('UPDATE global_epics SET title = ?, description = ?, due_date = ?, updated_at = ? WHERE id = ?')
      .run(next.title, next.description, next.dueDate, next.updatedAt, id);
    return next;
  }

  // Les tâches de l'epic restent dans le backlog global, sans epic (ON DELETE SET NULL).
  deleteGlobalEpic(id: string): boolean {
    return Number(this.connection.prepare('DELETE FROM global_epics WHERE id = ?').run(id).changes) > 0;
  }

  // Déplace une tâche globale dans le backlog d'un projet, d'un bloc : elle disparaît du backlog global.
  // L'appelant vérifie l'existence du projet et de la tâche.
  dispatchGlobalTask(id: string, projectId: string): Task {
    return this.transaction(() => {
      const source = this.getGlobalTask(id);
      if (source === null) throw new Error('Tâche globale introuvable');
      const task = this.createTask(projectId, source.text, null, null, { type: 'llm' }, null, source.dueDate);
      this.deleteGlobalTask(id);
      return task;
    });
  }

  // Déplace un epic global et ses tâches dans un projet, d'un bloc.
  dispatchGlobalEpic(id: string, projectId: string): { epic: Epic; tasks: Task[] } {
    return this.transaction(() => {
      const source = this.getGlobalEpic(id);
      if (source === null) throw new Error('Epic global introuvable');
      const members = this.listGlobalBacklog().tasks.filter((t) => t.epicId === id);
      const epic = this.createEpic(projectId, source.title, source.description, null, null, source.dueDate);
      const tasks = members.map((t) =>
        this.createTask(projectId, t.text, null, epic.id, { type: 'llm' }, null, t.dueDate),
      );
      for (const t of members) this.deleteGlobalTask(t.id);
      this.deleteGlobalEpic(id);
      return { epic, tasks };
    });
  }

  // Valide `fn` d'un bloc, ou rien. Appelé dans une transaction déjà ouverte, il pose un SAVEPOINT :
  // l'échec n'annule que son propre travail et l'appelant décide du sort de l'ensemble.
  // `fn` doit être synchrone, sinon la validation précéderait ses écritures.
  transaction<T>(fn: () => T, mode: 'DEFERRED' | 'IMMEDIATE' = 'DEFERRED'): T {
    const nested = this.connection.isTransaction;
    const savepoint = `cerebro_${++this.savepoints}`;
    this.connection.exec(nested ? `SAVEPOINT ${savepoint}` : `BEGIN ${mode}`);
    try {
      const result = fn();
      if (result instanceof Promise) throw new TypeError('db.transaction attend une fonction synchrone');
      this.connection.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT');
      return result;
    } catch (error) {
      // SQLite a pu annuler la transaction de lui-même (disque plein…) : ne pas masquer l'erreur d'origine.
      if (this.connection.isTransaction)
        this.connection.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.connection.close();
  }
}
