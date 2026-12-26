import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { AGENT_COMMAND, type Agent, type Effort } from '../shared/types.ts';
import { tuningArgs } from './agent-args.ts';
import { readCodexConfig } from './codex-config.ts';
import { jsonlFromEnd } from './jsonl.ts';
import { userGrokHome } from './mcp.ts';
import { killWithEscalation } from './proc.ts';
import { withoutCerebroVariables } from './agent-env.ts';
import { claudeAccountEnv, requireClaudeAccount } from './claude-accounts.ts';
import { chooseClaudeAccount } from './usage.ts';

/** `none`: no tool at all. `read-only`: the agent may read files below `cwd`, never write nor run anything that mutates. */
export type HeadlessAccess = 'none' | 'read-only';
export interface HeadlessMessages {
  timeout: string;
  aborted: string;
  failed: string;
}
export interface HeadlessOptions {
  agent: Agent;
  model: string | null;
  effort: Effort | null;
  prompt: string;
  schema: JsonSchema;
  /** Working directory of the agent. Defaults to an empty private directory, removed afterwards. */
  cwd?: string;
  access: HeadlessAccess;
  /** Lets the agent search the web and fetch pages, whatever its file access. */
  web?: boolean;
  timeoutMs: number;
  signal: AbortSignal;
  /** Absolute paths of images attached to the prompt itself, so the agent sees them without any tool. */
  images?: readonly string[];
  /**
   * Claude only: the account to run on (null: the main one). Absent, the least loaded account is chosen here;
   * a caller that has already chosen one, to check its load, passes it so that both agree.
   */
  claudeAccount?: string | null;
  messages?: Partial<HeadlessMessages>;
}

const READ_TOOLS = ['Read', 'Glob', 'Grep'];
const WEB_TOOLS = ['WebSearch', 'WebFetch'];

function toolNames(access: HeadlessAccess, web: boolean): string[] {
  return [...(access === 'none' ? [] : READ_TOOLS), ...(web ? WEB_TOOLS : [])];
}

/** Image formats accepted as attachments, by file extension (lower case, without the dot). */
export const IMAGE_MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

export function imageMediaType(path: string): string | null {
  return IMAGE_MEDIA_TYPES[extname(path).slice(1).toLowerCase()] ?? null;
}

/** Agents able to receive images attached to a headless prompt: Claude (stream-json input) and Codex (`--image`). */
export function supportsImages(agent: Agent): boolean {
  return agent === 'claude' || agent === 'codex';
}

// Claude's stream-json output: one JSON object per line, the final `result` line carries the structured output.
function resultRecord(text: string): unknown {
  for (const record of jsonlFromEnd(text)) if ((record as { type?: unknown } | null)?.type === 'result') return record;
  throw new Error('L’agent n’a pas produit de résultat final.');
}

function decode(text: string): unknown {
  return interpret(JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/, '$1')));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- sortie JSON arbitraire de l'agent, lue champ par champ
function interpret(parsed: any): unknown {
  if (parsed?.is_error || (parsed?.type === 'result' && parsed.subtype && parsed.subtype !== 'success'))
    throw new Error('L’agent n’a pas produit de proposition utilisable.');
  if (parsed?.stopReason && parsed.stopReason !== 'end_turn')
    throw new Error(`L’agent n’a pas terminé sa proposition (${parsed.stopReason}).`);
  if (parsed?.structured_output) return parsed.structured_output;
  if (parsed?.structuredOutput) return parsed.structuredOutput;
  if (typeof parsed?.result === 'string') return decode(parsed.result);
  if (parsed?.result && typeof parsed.result === 'object') return parsed.result;
  if (typeof parsed?.text === 'string') return decode(parsed.text);
  return parsed;
}

/** Error text an agent printed on stdout before a non-zero exit (Claude's JSON `result` record), or null. */
export function stdoutError(stdout: string): string | null {
  for (const record of jsonlFromEnd(stdout)) {
    const result = record as { type?: unknown; result?: unknown } | null;
    if (result?.type === 'result' && typeof result.result === 'string' && result.result.trim())
      return result.result.trim();
  }
  return null;
}

/** Subset of JSON Schema used by Cerebro's own schemas: type, enum, properties, required, additionalProperties:false, items, min/max. */
export interface JsonSchema {
  type?: string | readonly string[];
  enum?: readonly unknown[];
  properties?: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

export function validateSchema(value: unknown, schema: JsonSchema | undefined, path = '$'): void {
  const fail = (reason: string): never => {
    throw new Error(`Réponse de l’agent non conforme au schéma (${path} : ${reason}).`);
  };
  if (!schema || typeof schema !== 'object') return;
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => option === value)) fail('valeur inattendue');
  const types: string[] = schema.type === undefined ? [] : [schema.type].flat();
  const kind =
    value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
  if (types.length && !types.some((type) => type === kind || (type === 'number' && kind === 'integer')))
    fail(`${types.join('|')} attendu`);
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) fail('texte trop court');
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) fail('texte trop long');
  } else if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) fail('valeur trop petite');
    if (typeof schema.maximum === 'number' && value > schema.maximum) fail('valeur trop grande');
  } else if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) fail('trop peu d’éléments');
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) fail('trop d’éléments');
    value.forEach((item, index) => validateSchema(item, schema.items, `${path}[${index}]`));
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const properties = schema.properties ?? {};
    for (const key of schema.required ?? []) if (!(key in record)) fail(`champ « ${key} » manquant`);
    for (const [key, item] of Object.entries(record)) {
      if (key in properties) validateSchema(item, properties[key], `${path}.${key}`);
      else if (schema.additionalProperties === false) fail(`champ « ${key} » inattendu`);
    }
  }
}

// Top-level user settings forwarded to Codex: default model and how to authenticate, never tools nor MCP.
const CODEX_USER_SETTINGS = [
  'model',
  'model_reasoning_effort',
  'openai_base_url',
  'cli_auth_credentials_store',
  'forced_login_method',
  'forced_chatgpt_workspace_id',
];

function codexArgs(
  access: HeadlessAccess,
  web: boolean,
  schema: string,
  output: string,
  model: string | null,
  effort: Effort | null,
  images: readonly string[],
): string[] {
  // In read-only mode the shell stays available for `cat`/`rg`, the read-only sandbox forbids any write.
  // `--ignore-user-config` drops the user's MCP servers, plugins and project trust: an approved project's
  // `.codex/config.toml` (MCP servers, hooks) is then never loaded; `--ignore-rules` drops execpolicy rules.
  // Each image gets its own `--image` so the variadic flag never swallows the `-` prompt argument.
  const args = [
    'exec',
    '--ephemeral',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '--ignore-rules',
    '--sandbox',
    'read-only',
    ...(access === 'none' ? ['--disable', 'shell_tool'] : []),
    '--disable',
    'unified_exec',
    '--disable',
    'multi_agent',
    '-c',
    'approval_policy="never"',
    '-c',
    `web_search="${web ? 'live' : 'disabled'}"`,
    ...images.flatMap((image) => ['--image', image]),
    '--output-schema',
    schema,
    '--output-last-message',
    output,
    '--json',
  ];
  const config = readCodexConfig();
  const explicit = new Set([model === null ? '' : 'model', effort === null ? '' : 'model_reasoning_effort']);
  for (const name of CODEX_USER_SETTINGS) {
    const value = config.get(name);
    if (typeof value === 'string' && !explicit.has(name)) args.push('-c', `${name}=${JSON.stringify(value)}`);
  }
  return [...args, ...tuningArgs('codex', { model, effort })];
}

function claudeArgs(access: HeadlessAccess, web: boolean, schema: string, withImages: boolean): string[] {
  // `dontAsk` refuses web tools unless an allow rule names them, while file reads need no rule.
  // Tool permissions do not constrain hooks or commands from project/local settings.
  // Keep user settings for authentication, and explicitly disable customization hooks.
  // Images can only travel inside a stream-json user message, which requires stream-json output (and `--verbose`).
  const tools = toolNames(access, web);
  const format = withImages
    ? ['--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json']
    : ['--output-format', 'json'];
  return [
    '--print',
    ...format,
    '--json-schema',
    schema,
    '--tools',
    tools.join(','),
    ...(web ? ['--allowedTools', WEB_TOOLS.join(',')] : []),
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--setting-sources',
    'user',
    '--settings',
    '{"disableAllHooks":true}',
    '--permission-mode',
    'dontAsk',
    '--no-session-persistence',
    '--disable-slash-commands',
    ...(tools.length === 0 ? [] : ['--max-turns', '30']),
  ];
}

/** One stream-json user turn: the prompt as text, then each image as a base64 block. */
async function claudeImageMessage(prompt: string, images: readonly string[]): Promise<string> {
  const blocks: unknown[] = [{ type: 'text', text: prompt }];
  for (const image of images) {
    const mediaType = imageMediaType(image);
    if (mediaType === null) throw new Error(`Image non prise en charge : ${image}`);
    blocks.push({
      type: 'image',
      source: { type: 'base64', media_type: mediaType, data: (await readFile(image)).toString('base64') },
    });
  }
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: blocks } })}\n`;
}

function grokArgs(access: HeadlessAccess, web: boolean, schema: string, input: string): string[] {
  // Grok 1.0.67 accepts Claude's tool names: `--tools Read,Glob,Grep,WebSearch,WebFetch` (an unknown name only warns
  // and leaves every tool on).
  // Plan mode is not used: it targets an interactive plan approval, while the tool allow-list plus `dontAsk`
  // already leaves no write or shell tool, and the explicit `--allow` rules keep reads from being refused.
  const names = toolNames(access, web);
  const tools =
    names.length === 0
      ? ['--tools', '', '--deny', '*']
      : ['--tools', names.join(','), ...names.flatMap((tool) => ['--allow', tool])];
  return [
    '--prompt-file',
    input,
    '--output-format',
    'json',
    '--json-schema',
    schema,
    ...tools,
    '--no-subagents',
    ...(web ? [] : ['--disable-web-search']),
    '--max-turns',
    names.length === 0 ? '2' : '30',
    '--permission-mode',
    'dontAsk',
  ];
}

/**
 * agy has no tool allow-list: permission rules, passed as session settings never saved, refuse what the access level
 * excludes (deny wins over allow), and a headless run refuses anything else needing an approval it cannot ask for.
 * The default agent mode is forced: the account's may be « auto », which approves edits by itself. Its web search
 * tool has no permission rule; page reads (`read_url`) do. The folder is not trusted: its own hooks stay off.
 * The prompt goes on stdin as a stream-json message: an argument would be capped at 128 KiB.
 */
function geminiArgs(access: HeadlessAccess, web: boolean, schema: string, cwd: string): string[] {
  const allow = [...(access === 'none' ? [] : [`read_file(${cwd}/)`]), ...(web ? ['read_url(*)'] : [])];
  const deny = [
    'write_file(*)',
    'command(*)',
    'mcp(*)',
    'execute_url(*)',
    ...(access === 'none' ? ['read_file(*)'] : []),
    ...(web ? [] : ['read_url(*)']),
  ];
  return [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--settings',
    JSON.stringify({ agentMode: '', permissions: { allow, deny } }),
    '--json-schema',
    schema,
  ];
}

// agy's stream-json output ends with a `result` event: its structured output, or the reason for the failure.
function geminiResult(text: string): unknown {
  for (const record of jsonlFromEnd(text)) {
    const event = record as { event?: unknown; result?: { status?: unknown; error?: unknown } } | null;
    if (event?.event !== 'result' || event.result === undefined) continue;
    if (event.result.status !== 'SUCCESS')
      throw new Error(
        `L’agent a échoué : ${typeof event.result.error === 'string' && event.result.error !== '' ? event.result.error : String(event.result.status)}`,
      );
    return interpret(event.result);
  }
  throw new Error('L’agent n’a pas produit de résultat final.');
}

/** Runs one non-interactive claude/codex/grok/gemini inference and returns its structured output, validated against `schema`. */
export async function runHeadless(options: HeadlessOptions): Promise<unknown> {
  const { agent, model, effort, prompt, access, timeoutMs, signal } = options;
  const web = options.web === true;
  const images = options.images ?? [];
  const messages: HeadlessMessages = {
    timeout: `L’agent a dépassé le délai de ${Math.round(timeoutMs / 1000)} s.`,
    aborted: 'Exécution annulée.',
    failed: 'n’a pas répondu',
    ...options.messages,
  };
  signal.throwIfAborted();
  if (images.length > 0 && !supportsImages(agent))
    throw new Error(`${agent} ne prend pas en charge les images jointes.`);
  const directory = await mkdtemp(join(tmpdir(), 'cerebro-headless-'));
  try {
    const schema = join(directory, 'schema.json');
    const output = join(directory, 'result.json');
    const input = join(directory, 'prompt.txt');
    const schemaText = JSON.stringify(options.schema);
    await writeFile(schema, schemaText);
    await writeFile(input, prompt, { mode: 0o600 });
    let args: string[];
    // What the CLI reads on stdin: the prompt, or for Claude with images the stream-json turn that embeds them.
    let stdin: string | undefined = prompt;
    if (agent === 'codex') {
      args = [...codexArgs(access, web, schema, output, model, effort, images), '-'];
    } else if (agent === 'gemini') {
      args = [
        ...geminiArgs(access, web, schemaText, options.cwd ?? directory),
        ...tuningArgs(agent, { model, effort }),
      ];
      stdin = `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`;
    } else {
      args =
        agent === 'claude'
          ? claudeArgs(access, web, schemaText, images.length > 0)
          : grokArgs(access, web, schemaText, input);
      if (agent === 'claude' && images.length > 0) stdin = await claudeImageMessage(prompt, images);
      if (agent === 'grok') stdin = undefined;
      args.push(...tuningArgs(agent, { model, effort }));
    }
    // Headless agents need CLI authentication, never Cerebro's server secrets or session helpers.
    const env = withoutCerebroVariables();
    delete env.CLAUDECODE;
    if (agent === 'grok' && env.GROK_HOME !== undefined) env.GROK_HOME = userGrokHome(env.GROK_HOME);
    // [SPEC Comptes Claude › Session] Headless Claude calls draw on the least loaded account too.
    if (agent === 'claude') {
      const account = options.claudeAccount === undefined ? await chooseClaudeAccount() : options.claudeAccount;
      Object.assign(env, claudeAccountEnv(requireClaudeAccount(account)));
      // A `--resume` of a conversation started under another account carries on instead of stopping.
      env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG = '1';
    }
    const text = await new Promise<string>((accept, reject) => {
      signal.throwIfAborted();
      const child = spawn(AGENT_COMMAND[agent], args, {
        cwd: options.cwd ?? directory,
        env,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let failure: Error | null = null;
      let killTimer: NodeJS.Timeout | undefined;
      const kill = (signal: NodeJS.Signals): void => {
        try {
          if (process.platform === 'win32') child.kill(signal);
          else if (child.pid) process.kill(-child.pid, signal);
        } catch (error) {
          // ESRCH: the agent already exited.
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
            console.warn(
              `[headless] arrêt impossible de ${agent} (pid ${child.pid}) :`,
              error instanceof Error ? error.message : error,
            );
        }
      };
      const stop = (reason: Error): void => {
        failure = reason;
        if (killTimer) kill('SIGTERM');
        else {
          killTimer = killWithEscalation(kill, 2000);
          killTimer.unref();
        }
      };
      const abort = (): void => stop(new Error(messages.aborted));
      signal.addEventListener('abort', abort, { once: true });
      const timeout = setTimeout(() => stop(new Error(messages.timeout)), timeoutMs);
      timeout.unref();
      child.stdout.on('data', (data: Buffer) => {
        stdout += data.toString();
        if (Buffer.byteLength(stdout) > 4 * 1024 * 1024) stop(new Error('Réponse de l’agent trop volumineuse.'));
      });
      child.stderr.on('data', (data: Buffer) => {
        stderr = (stderr + data.toString()).slice(-8000);
      });
      const cleanup = (): void => {
        clearTimeout(timeout);
        clearTimeout(killTimer);
        signal.removeEventListener('abort', abort);
      };
      child.on('error', (cause) => {
        cleanup();
        reject(cause);
      });
      child.on('close', (code) => {
        cleanup();
        if (failure) reject(failure);
        else if (code !== 0)
          reject(new Error(`${agent} ${messages.failed} : ${stderr || stdoutError(stdout) || `code ${code}`}`));
        else accept(stdout);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(stdin);
    });
    signal.throwIfAborted();
    const result =
      agent === 'codex'
        ? decode(await readFile(output, 'utf8'))
        : agent === 'gemini'
          ? geminiResult(text)
          : agent === 'claude' && images.length > 0
            ? interpret(resultRecord(text))
            : decode(text);
    validateSchema(result, options.schema);
    return result;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
