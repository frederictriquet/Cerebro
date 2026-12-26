import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isShadowedExtension, RESERVED_EXTENSION_NAME, type Agent } from '../shared/types.ts';
import { INTERNAL_URL } from './config.ts';
import type { StoredExtension, StoredMcpExtension, StoredSkillExtension } from './db.ts';
import { errorMessage, readExistingText, writeAtomic } from './util.ts';
import { assertValidSkillExtensions, collectSessionSkills, type ResolvedSkillEntry } from './skills.ts';

export interface PreparedExtensions {
  /** Arguments prepended to the agent CLI invocation. */
  args: string[];
  /** Environment variables injected into the session PTY (never exposed in `ps`). */
  env: Record<string, string>;
  /** Additional workspace directories marked trusted for `agy`. */
  trustedDirs: string[];
}

const EMPTY_PREPARED: PreparedExtensions = { args: [], env: {}, trustedDirs: [] };

const BUILTIN_CEREBRO_MCP_ID = 'builtin:cerebro';

/** [SPEC-MCP-1] Codex and Grok tool timeout for Cerebro's server: the first read of a pipeline may take 90 s. */
const CEREBRO_TOOL_TIMEOUT_SEC = 120;

/**
 * [SPEC-MCP-1] Cerebro's own MCP server, scoped to one session by its URL and its hook token. Injected at every launch
 * and resume, never stored in the `extensions` table nor in `session.extensionIds`.
 */
export function builtinCerebroMcpExtension(
  sessionId: string,
  token: string,
  internalUrl = INTERNAL_URL,
): StoredMcpExtension {
  return {
    id: BUILTIN_CEREBRO_MCP_ID,
    kind: 'mcp',
    name: RESERVED_EXTENSION_NAME,
    description: '',
    transport: {
      type: 'http',
      url: `${internalUrl}/api/mcp/${encodeURIComponent(sessionId)}`,
      headers: { 'x-cerebro-token': token },
    },
    createdAt: 0,
    updatedAt: 0,
  };
}

/** [SPEC-MCP-1] A catalog entry older than the reserved name gives way to the built-in server; the launch goes on. */
function withoutShadowedExtensions(extensions: readonly StoredExtension[]): readonly StoredExtension[] {
  if (!extensions.some((ext) => ext.id === BUILTIN_CEREBRO_MCP_ID)) return extensions;
  return extensions.filter((ext) => {
    if (ext.id === BUILTIN_CEREBRO_MCP_ID || !isShadowedExtension(ext)) return true;
    console.warn(`[mcp] extension « ${ext.name} » ignorée : ce nom est réservé au serveur MCP intégré de Cerebro.`);
    return false;
  });
}

export function sessionExtensionsDir(sessionsDir: string, sessionId: string): string {
  return join(sessionsDir, `${sessionId}.ext`);
}

function defaultGrokHome(): string {
  return userGrokHome(process.env.GROK_HOME ?? join(homedir(), '.grok'));
}

function defaultCodexHome(): string {
  return process.env.CODEX_HOME ?? join(homedir(), '.codex');
}

/**
 * [SPEC-MCP-1] The user's Grok home behind `home`. A server started inside a Grok session of Cerebro inherits that
 * session's isolated copy, whose `config.toml` carries its MCP server and token; `sessions` links back to the original.
 */
export function userGrokHome(home: string): string {
  if (!/\.ext[\\/]grok-home[\\/]?$/.test(home)) return home;
  try {
    return dirname(realpathSync(join(home, 'sessions')));
  } catch {
    // The parent session is over: its copy is gone, and its MCP server with it.
    return home;
  }
}

/** Valid TOML basic string (UTF-8 sanitized, standard escapes). */
export function tomlString(value: string): string {
  return JSON.stringify(Buffer.from(value, 'utf8').toString('utf8'));
}

export function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key);
}

function safeEntries(dirPath: string): string[] {
  try {
    return readdirSync(dirPath);
  } catch {
    return [];
  }
}

function symlinkSkillsInto(
  skillsDir: string,
  baseSkillsDir: string | null,
  skills: readonly ResolvedSkillEntry[],
): void {
  mkdirSync(skillsDir, { recursive: true, mode: 0o700 });
  if (baseSkillsDir !== null) {
    for (const existingName of safeEntries(baseSkillsDir)) {
      symlinkSync(join(baseSkillsDir, existingName), join(skillsDir, existingName));
    }
  }
  for (const skill of skills) {
    const linkPath = join(skillsDir, skill.slug);
    try {
      unlinkSync(linkPath);
    } catch {
      // No pre-existing link with the same slug.
    }
    symlinkSync(skill.dirPath, linkPath, 'dir');
  }
}

function prepareClaudeExtensions(
  mcpExtensions: readonly StoredMcpExtension[],
  skills: readonly ResolvedSkillEntry[],
  extDir: string,
): PreparedExtensions {
  mkdirSync(extDir, { recursive: true, mode: 0o700 });
  const args: string[] = [];

  if (mcpExtensions.length > 0) {
    const mcpServers: Record<string, object> = {};
    for (const ext of mcpExtensions) {
      if (ext.transport.type === 'http') {
        const hasHeaders = Object.keys(ext.transport.headers).length > 0;
        mcpServers[ext.name] = {
          type: 'http',
          url: ext.transport.url,
          ...(hasHeaders ? { headers: ext.transport.headers } : {}),
        };
      } else {
        const hasArgs = ext.transport.args.length > 0;
        const hasEnv = Object.keys(ext.transport.env).length > 0;
        mcpServers[ext.name] = {
          type: 'stdio',
          command: ext.transport.command,
          ...(hasArgs ? { args: ext.transport.args } : {}),
          ...(hasEnv ? { env: ext.transport.env } : {}),
        };
      }
    }
    const configPath = join(extDir, 'claude-mcp.json');
    writeFileSync(configPath, `${JSON.stringify({ mcpServers }, null, 2)}\n`, { mode: 0o600 });
    args.push('--mcp-config', configPath);
  }

  if (skills.length > 0) {
    // `--plugin-dir` loads session-scoped skills and explicitly follows symlinks pointing outside the plugin directory.
    const pluginDir = join(extDir, 'claude-plugin');
    const manifestDir = join(pluginDir, '.claude-plugin');
    mkdirSync(manifestDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(manifestDir, 'plugin.json'),
      `${JSON.stringify({ name: 'cerebro', version: '1.0.0', description: 'Skills de session Cerebro' }, null, 2)}\n`,
      { mode: 0o600 },
    );
    symlinkSkillsInto(join(pluginDir, 'skills'), null, skills);
    args.push('--plugin-dir', pluginDir);
  }

  return { args, env: {}, trustedDirs: [] };
}

function isCodexExcludedHomeEntry(name: string): boolean {
  return (
    name === 'skills' ||
    name === 'app-server-control' ||
    name === 'app-server-daemon' ||
    name === 'tmp' ||
    name === '.tmp' ||
    name === '.sqlite-maintenance.lock' ||
    name.endsWith('.sqlite') ||
    name.endsWith('.sqlite-wal') ||
    name.endsWith('.sqlite-shm')
  );
}

function prepareCodexExtensions(
  mcpExtensions: readonly StoredMcpExtension[],
  skills: readonly ResolvedSkillEntry[],
  extDir: string,
  baseCodexHome: string,
): PreparedExtensions {
  // [SPEC-MCP-1] Always in-process: Codex's shared background server knows neither this session's header variables nor
  // its `CODEX_HOME`, and would outlive the latter.
  const args = ['--no-daemon'];
  const env: Record<string, string> = {};

  if (skills.length > 0) {
    const codexHomeDir = join(extDir, 'codex-home');
    mkdirSync(codexHomeDir, { recursive: true, mode: 0o700 });
    mkdirSync(join(baseCodexHome, 'sessions'), { recursive: true, mode: 0o700 });

    for (const name of safeEntries(baseCodexHome)) {
      if (isCodexExcludedHomeEntry(name)) continue;
      symlinkSync(join(baseCodexHome, name), join(codexHomeDir, name));
    }
    symlinkSkillsInto(join(codexHomeDir, 'skills'), join(baseCodexHome, 'skills'), skills);

    // SQLite state and logs stay in `~/.codex`.
    args.push('-c', `sqlite_home=${tomlString(baseCodexHome)}`, '-c', `log_dir=${tomlString(baseCodexHome)}`);
    env.CODEX_HOME = codexHomeDir;
  }

  let headerIndex = 0;
  for (const ext of mcpExtensions) {
    const key = tomlKey(ext.name);
    if (ext.transport.type === 'http') {
      const fields = [`url=${tomlString(ext.transport.url)}`];
      const headerEntries = Object.entries(ext.transport.headers);
      if (headerEntries.length > 0) {
        // Pass HTTP auth header values via PTY environment (0600 holder config) instead of CLI args.
        const pairs = headerEntries.map(([headerName, headerValue]) => {
          const envVar = `CEREBRO_MCP_HDR_${headerIndex++}`;
          env[envVar] = headerValue;
          return `${tomlKey(headerName)}=${tomlString(envVar)}`;
        });
        fields.push(`env_http_headers={${pairs.join(',')}}`);
      }
      if (ext.id === BUILTIN_CEREBRO_MCP_ID) fields.push(`tool_timeout_sec=${CEREBRO_TOOL_TIMEOUT_SEC}`);
      args.push('-c', `mcp_servers.${key}={${fields.join(',')}}`);
    } else {
      const fields = [`command=${tomlString(ext.transport.command)}`];
      if (ext.transport.args.length > 0) {
        fields.push(`args=[${ext.transport.args.map(tomlString).join(',')}]`);
      }
      const envEntries = Object.entries(ext.transport.env);
      if (envEntries.length > 0) {
        // Scoped to the stdio server table so project shell commands do not inherit MCP-only variables.
        const pairs = envEntries.map(([envName, envValue]) => `${tomlKey(envName)}=${tomlString(envValue)}`);
        fields.push(`env={${pairs.join(',')}}`);
      }
      args.push('-c', `mcp_servers.${key}={${fields.join(',')}}`);
    }
  }

  return { args, env, trustedDirs: [] };
}

function prepareGeminiExtensions(
  mcpExtensions: readonly StoredMcpExtension[],
  skills: readonly ResolvedSkillEntry[],
  extDir: string,
): PreparedExtensions {
  const agyWorkspace = join(extDir, 'agy');
  mkdirSync(agyWorkspace, { recursive: true, mode: 0o700 });

  if (mcpExtensions.length > 0) {
    const pluginDir = join(agyWorkspace, '.agents', 'plugins', 'cerebro-mcp');
    mkdirSync(pluginDir, { recursive: true, mode: 0o700 });

    const mcpServers: Record<string, object> = {};
    for (const ext of mcpExtensions) {
      if (ext.transport.type === 'http') {
        const hasHeaders = Object.keys(ext.transport.headers).length > 0;
        mcpServers[ext.name] = {
          url: ext.transport.url,
          ...(hasHeaders ? { headers: ext.transport.headers } : {}),
        };
      } else {
        const hasArgs = ext.transport.args.length > 0;
        const hasEnv = Object.keys(ext.transport.env).length > 0;
        mcpServers[ext.name] = {
          command: ext.transport.command,
          ...(hasArgs ? { args: ext.transport.args } : {}),
          ...(hasEnv ? { env: ext.transport.env } : {}),
        };
      }
    }

    writeFileSync(
      join(pluginDir, 'plugin.json'),
      `${JSON.stringify({ name: 'cerebro-mcp', version: '1.0.0' }, null, 2)}\n`,
      { mode: 0o600 },
    );
    writeFileSync(join(pluginDir, 'mcp_config.json'), `${JSON.stringify({ mcpServers }, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  if (skills.length > 0) {
    // Materialize inside `agyWorkspace` so `agy`'s `os.OpenRoot` workspace confinement never skips cross-root symlinks.
    const skillsDir = join(agyWorkspace, '.agents', 'skills');
    mkdirSync(skillsDir, { recursive: true, mode: 0o700 });
    for (const skill of skills) {
      cpSync(skill.dirPath, join(skillsDir, skill.slug), { recursive: true, dereference: true });
    }
  }

  return { args: ['--add-dir', agyWorkspace], env: {}, trustedDirs: [agyWorkspace] };
}

// Strings and comments are matched whole, so that the brackets and line breaks they contain are not seen.
const TOML_TOKENS = /"""(?:\\[\s\S]|[^\\])*?"{3,5}|'''[\s\S]*?'{3,5}|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|#[^\n]*|[[\]{}\n]/g;
const TOML_KEY_PART = /\s*(?:("(?:\\.|[^"\\\n])*")|'([^'\n]*)'|([A-Za-z0-9_-]+))\s*(\.?)/y;

/** Dotted key starting at `offset` of a TOML statement, as its decoded parts. */
function tomlKeyPath(statement: string, offset: number): string[] {
  const parts: string[] = [];
  TOML_KEY_PART.lastIndex = offset;
  for (;;) {
    const match = TOML_KEY_PART.exec(statement);
    if (match === null) return parts;
    const [, basic, literal, bare, dot] = match;
    if (basic === undefined) parts.push(literal ?? bare);
    else {
      try {
        parts.push(JSON.parse(basic) as string);
      } catch {
        // Escape that only TOML knows (\U, \e): never part of a name to remove.
        parts.push(basic);
      }
    }
    if (dot === '') return parts;
  }
}

/** One statement per item: a table header, a key with its value, a comment or a blank line. */
function tomlStatements(text: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let depth = 0;
  for (const { 0: token, index } of text.matchAll(TOML_TOKENS)) {
    if (token === '[' || token === '{') depth++;
    else if (token === ']' || token === '}') depth--;
    else if (token === '\n' && depth === 0) {
      statements.push(text.slice(start, index + 1));
      start = index + 1;
    }
  }
  if (start < text.length) statements.push(text.slice(start));
  return statements;
}

/**
 * [SPEC-MCP-1] Removes the MCP servers `names` and their sub-tables from a Grok `config.toml`. The session's own tables
 * are appended to that copy, and Grok ignores the whole file when a table is defined twice.
 */
export function withoutMcpServers(config: string, names: ReadonlySet<string>): string {
  const removed = (path: readonly string[]): boolean => path[0] === 'mcp_servers' && names.has(path[1] ?? '');
  let table: string[] = [];
  return tomlStatements(config)
    .filter((statement) => {
      const header = /^\s*\[\[?/.exec(statement);
      if (header !== null) table = tomlKeyPath(statement, header[0].length);
      return !removed(header === null ? [...table, ...tomlKeyPath(statement, 0)] : table);
    })
    .join('');
}

export function formatGrokMcpToml(mcpExtensions: readonly StoredMcpExtension[]): string {
  const blocks: string[] = [];
  for (const ext of mcpExtensions) {
    const key = tomlKey(ext.name);
    const lines = [`[mcp_servers.${key}]`];
    if (ext.transport.type === 'http') {
      lines.push(`url = ${tomlString(ext.transport.url)}`);
      lines.push('enabled = true');
      if (ext.id === BUILTIN_CEREBRO_MCP_ID) lines.push(`tool_timeout_sec = ${CEREBRO_TOOL_TIMEOUT_SEC}`);
      const headers = Object.entries(ext.transport.headers);
      if (headers.length > 0) {
        lines.push('', `[mcp_servers.${key}.headers]`);
        for (const [headerName, headerValue] of headers) {
          lines.push(`${tomlKey(headerName)} = ${tomlString(headerValue)}`);
        }
      }
    } else {
      lines.push(`command = ${tomlString(ext.transport.command)}`);
      if (ext.transport.args.length > 0) {
        lines.push(`args = [${ext.transport.args.map(tomlString).join(', ')}]`);
      }
      lines.push('enabled = true');
      const envEntries = Object.entries(ext.transport.env);
      if (envEntries.length > 0) {
        lines.push('', `[mcp_servers.${key}.env]`);
        for (const [envName, envValue] of envEntries) {
          lines.push(`${tomlKey(envName)} = ${tomlString(envValue)}`);
        }
      }
    }
    blocks.push(lines.join('\n'));
  }
  return `${blocks.join('\n\n')}\n`;
}

/** The session's `config.toml` as written at launch and the MCP servers added to it, to tell what Grok changed since. */
const GROK_LAUNCH_FILE = 'grok-launch.json';

interface GrokLaunch {
  config: string;
  servers: string[];
}

/** Files of the user's Grok home that Grok creates there when they do not exist yet; it writes through links to the others. */
const GROK_CREATED_FILES = ['auth.json', 'mcp_credentials.json', 'pager.toml'];

interface TomlItem {
  /** Key of the statement, or of the `[[table]]` it belongs to; null for a table header, a comment or a blank line. */
  path: string[] | null;
  table: string[];
  text: string;
}

function startsWithPath(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((part, index) => part === path[index]);
}

function tomlItems(text: string): TomlItem[] {
  let table: string[] = [];
  /** Every `[[table]]` of one name counts as a single value: its entries have no key of their own. */
  let list: string[] | null = null;
  return tomlStatements(text === '' || text.endsWith('\n') ? text : `${text}\n`).map((statement) => {
    const header = /^\s*\[\[?/.exec(statement);
    if (header !== null) {
      table = tomlKeyPath(statement, header[0].length);
      if (list === null || !startsWithPath(table, list)) list = header[0].endsWith('[[') ? table : null;
    }
    const key = header === null ? tomlKeyPath(statement, 0) : [];
    const blank = /^\s*(#|$)/.test(statement);
    const path = blank ? null : (list ?? (key.length > 0 ? [...table, ...key] : null));
    return { path, table: list ?? table, text: statement };
  });
}

/** Values compared without their comments: Grok drops those of a file it saves. */
function tomlValues(text: string): Map<string, TomlItem> {
  const values = new Map<string, TomlItem>();
  for (const { path, table, text: statement } of tomlItems(text)) {
    if (path === null) continue;
    const id = JSON.stringify(path);
    const value = statement.replace(TOML_TOKENS, (token) => (token.startsWith('#') ? '' : token));
    values.set(id, { path, table, text: `${values.get(id)?.text ?? ''}${value.trim()}\n` });
  }
  return values;
}

/**
 * [SPEC-MCP-1] Applies to `current` the values that differ between `before` and `after`, and nothing else: sessions
 * that each changed a setting all keep theirs, and the rest of the file stays as the user wrote it.
 */
export function mergeTomlChanges(current: string, before: string, after: string): string {
  const old = tomlValues(before);
  const next = tomlValues(after);
  const changed = new Map([...next].filter(([id, item]) => old.get(id)?.text !== item.text));
  const removed = [...old.keys()].filter((id) => !next.has(id));
  if (changed.size === 0 && removed.length === 0) return current;

  const touched = [...changed.keys(), ...removed].map((id) => JSON.parse(id) as string[]);
  const pending = new Map(changed);
  const items: TomlItem[] = [];
  for (const item of tomlItems(current)) {
    const { path } = item;
    const isHeader = path === null && item.text.trimStart().startsWith('[');
    // Also a table written over a changed inline value, or the reverse: Grok ignores a file that defines both.
    const isTouched = touched.some((other) =>
      path === null
        ? isHeader && startsWithPath(item.table, other)
        : startsWithPath(path, other) || startsWithPath(other, path),
    );
    if (!isTouched || path === null) {
      if (!isTouched) items.push(item);
      continue;
    }
    const id = JSON.stringify(path);
    const replacement = pending.get(id);
    if (replacement !== undefined) items.push(replacement);
    pending.delete(id);
  }
  for (const item of pending.values()) {
    const isList = item.text.startsWith('[[');
    const last = isList
      ? -1
      : items.findLastIndex(
          ({ table, text }) => JSON.stringify(table) === JSON.stringify(item.table) && text.trim() !== '',
        );
    if (last !== -1) items.splice(last + 1, 0, item);
    else if (item.table.length === 0) items.unshift(item);
    else {
      const header = isList ? '' : `[${item.table.map(tomlKey).join('.')}]\n`;
      items.push({ ...item, text: `\n${header}${item.text}` });
    }
  }
  return items.map(({ text }) => text).join('');
}

function prepareGrokExtensions(
  mcpExtensions: readonly StoredMcpExtension[],
  skills: readonly ResolvedSkillEntry[],
  extDir: string,
  baseGrokHome: string,
): PreparedExtensions {
  const grokHomeDir = join(extDir, 'grok-home');
  mkdirSync(grokHomeDir, { recursive: true, mode: 0o700 });
  // Ensure `sessions` and `hooks` exist in the user's Grok home so transcripts and hooks outlive session cleanup.
  for (const shared of ['sessions', 'hooks']) {
    mkdirSync(join(baseGrokHome, shared), { recursive: true, mode: 0o700 });
  }

  for (const name of safeEntries(baseGrokHome)) {
    if (
      name === 'config.toml' ||
      name === 'leader.sock' ||
      name === 'leader.sock.daemon' ||
      name.startsWith('sandbox-blocked') ||
      (skills.length > 0 && name === 'skills')
    ) {
      continue;
    }
    symlinkSync(join(baseGrokHome, name), join(grokHomeDir, name));
  }

  if (skills.length > 0) {
    symlinkSkillsInto(join(grokHomeDir, 'skills'), join(baseGrokHome, 'skills'), skills);
  }

  // Grok writes its settings to this copy: `cleanupSessionExtensions` carries the changes over to the user's file.
  const baseConfigPath = join(baseGrokHome, 'config.toml');
  const names = new Set(mcpExtensions.map((ext) => ext.name));
  const baseConfig = existsSync(baseConfigPath) ? withoutMcpServers(readFileSync(baseConfigPath, 'utf8'), names) : '';
  const separator = baseConfig === '' ? '' : baseConfig.endsWith('\n') ? '\n' : '\n\n';
  const servers = mcpExtensions.length === 0 ? '' : `${separator}${formatGrokMcpToml(mcpExtensions)}`;
  const sessionConfig = `${baseConfig}${servers}`;
  writeFileSync(join(grokHomeDir, 'config.toml'), sessionConfig, { mode: 0o600 });
  const launch: GrokLaunch = { config: sessionConfig, servers: [...names] };
  writeFileSync(join(extDir, GROK_LAUNCH_FILE), JSON.stringify(launch), { mode: 0o600 });

  return {
    // [SPEC-MCP-1] The shared leader ignores `--allow`, and its socket path may exceed the 104 bytes macOS accepts.
    args: ['--no-leader'],
    env: { GROK_HOME: grokHomeDir },
    trustedDirs: [],
  };
}

/**
 * Prepares per-session extension artifacts (MCP servers and skill packs) without writing anything to the project's Git
 * repository:
 * - `claude`: `--mcp-config` (0600 JSON) and/or `--plugin-dir` with symlinked skills;
 * - `codex`: `--no-daemon`, `-c mcp_servers.<name>=...` overrides and/or isolated `CODEX_HOME` sharing `~/.codex/sessions` and SQLite;
 * - `gemini` (`agy`): isolated customization directory passed via `--add-dir` and added to `trustedWorkspaces`;
 * - `grok`: isolated `GROK_HOME` sharing sessions/hooks/auth via symlinks, merged `config.toml` and `skills/`.
 */
export function prepareSessionExtensions(
  agent: Agent,
  requested: readonly StoredExtension[],
  sessionsDir: string,
  sessionId: string,
  grokHome = defaultGrokHome(),
  codexHome = defaultCodexHome(),
): PreparedExtensions {
  const extensions = withoutShadowedExtensions(requested);
  const mcpExtensions = extensions.filter((ext): ext is StoredMcpExtension => ext.kind === 'mcp');
  const skillExtensions = extensions.filter((ext): ext is StoredSkillExtension => ext.kind === 'skill');
  assertValidSkillExtensions(skillExtensions);
  const skills = collectSessionSkills(skillExtensions);
  if (mcpExtensions.length === 0 && skills.length === 0) return EMPTY_PREPARED;

  const extDir = sessionExtensionsDir(sessionsDir, sessionId);
  rmSync(extDir, { recursive: true, force: true });

  switch (agent) {
    case 'claude':
      return prepareClaudeExtensions(mcpExtensions, skills, extDir);
    case 'codex':
      return prepareCodexExtensions(mcpExtensions, skills, extDir, codexHome);
    case 'gemini':
      return prepareGeminiExtensions(mcpExtensions, skills, extDir);
    case 'grok':
      return prepareGrokExtensions(mcpExtensions, skills, extDir, grokHome);
  }
}

function preserveCreatedFiles(isolatedHomeDir: string, realHomeDir: string, names: readonly string[]): void {
  if (!existsSync(realHomeDir)) return;
  for (const name of names) {
    const isolated = join(isolatedHomeDir, name);
    if (lstatSync(isolated, { throwIfNoEntry: false })?.isFile() === true)
      copyFileSync(isolated, join(realHomeDir, name));
  }
}

/** [SPEC-MCP-1] Settings changed during the session go to the user's `config.toml`, without the session's MCP servers. */
function carryOverGrokSettings(extDir: string, grokHome: string): void {
  const launchFile = join(extDir, GROK_LAUNCH_FILE);
  if (!existsSync(launchFile) || !existsSync(grokHome)) return;
  const launch = JSON.parse(readFileSync(launchFile, 'utf8')) as GrokLaunch;
  const servers = new Set(launch.servers);
  const before = withoutMcpServers(launch.config, servers);
  const after = withoutMcpServers(readFileSync(join(extDir, 'grok-home', 'config.toml'), 'utf8'), servers);
  const target = join(grokHome, 'config.toml');
  const { text, mode } = readExistingText(target);
  const merged = mergeTomlChanges(text ?? '', before, after);
  // The user's file may be a link into a dotfiles repository, as Grok itself allows.
  if (merged !== (text ?? '')) writeAtomic(text === null ? target : realpathSync(target), merged, mode);
}

/**
 * Removes per-session extension artifacts. What Grok or Codex saved in its isolated home directory is copied back first:
 * a login, and the settings changed in Grok.
 */
export function cleanupSessionExtensions(
  sessionsDir: string,
  sessionId: string,
  grokHome = defaultGrokHome(),
  codexHome = defaultCodexHome(),
): void {
  const extDir = sessionExtensionsDir(sessionsDir, sessionId);
  if (!existsSync(extDir)) return;
  try {
    preserveCreatedFiles(join(extDir, 'grok-home'), grokHome, GROK_CREATED_FILES);
    preserveCreatedFiles(join(extDir, 'codex-home'), codexHome, ['auth.json']);
    carryOverGrokSettings(extDir, grokHome);
  } catch (error) {
    // The session has ended: its state must still be saved, and its token removed from the disk.
    console.error(`[mcp] réglages ou connexion de la session ${sessionId} non conservés : ${errorMessage(error)}`);
  }
  rmSync(extDir, { recursive: true, force: true });
}
