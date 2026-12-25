import type { Session } from '../shared/types.ts';
import type { IdRequest, RouteContext } from './route-context.ts';
import { error } from './routes-util.ts';
import { listSessionTopics, readSessionTopic, type SessionTopicEntry } from './topic-session.ts';
import { usageTracker } from './usage.ts';
import { buildSessionUsageReport, formatSessionUsage } from './usage-report.ts';
import { errorMessage, isRecord } from './util.ts';
import { VERSION_INFO } from './version.ts';

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
export const DEFAULT_MCP_PROTOCOL_VERSION = '2025-03-26';

export const JSON_RPC_INVALID_REQUEST = -32600;
export const JSON_RPC_METHOD_NOT_FOUND = -32601;
export const JSON_RPC_INVALID_PARAMS = -32602;

const MAX_BATCH_SIZE = 100;

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
}

export type JsonRpcResponse =
  { jsonrpc: '2.0'; id: JsonRpcId; result: unknown } | { jsonrpc: '2.0'; id: JsonRpcId; error: JsonRpcErrorObject };

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpJsonSchema {
  type: 'object';
  properties?: Record<string, unknown>;
  required?: readonly string[];
  additionalProperties?: boolean | Record<string, unknown>;
  [key: string]: unknown;
}

export interface McpTextContent {
  type: 'text';
  text: string;
}

export interface McpCallToolResult {
  content: McpTextContent[];
  isError?: boolean;
}

export interface McpToolCallContext {
  ctx: RouteContext;
  session: Session;
}

export type McpToolOutput = string | McpCallToolResult;

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: McpJsonSchema;
  annotations?: McpToolAnnotations;
  handler: (args: Record<string, unknown>, call: McpToolCallContext) => McpToolOutput | Promise<McpToolOutput>;
}

export interface McpToolRegistry {
  register: (tool: McpToolDefinition) => () => void;
  unregister: (name: string) => boolean;
  get: (name: string) => McpToolDefinition | undefined;
  list: () => McpToolDefinition[];
}

export interface RegisterCerebroMcpOptions {
  tools?: McpToolRegistry | Iterable<McpToolDefinition>;
}

/** Raised by a tool handler when cross-field arguments violate the tool's input contract (`-32602`). */
export class McpInvalidParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpInvalidParamsError';
  }
}

export function mcpTextResult(text: string, isError = false): McpCallToolResult {
  return isError ? { content: [{ type: 'text', text }], isError: true } : { content: [{ type: 'text', text }] };
}

export function createMcpToolRegistry(initialTools: Iterable<McpToolDefinition> = []): McpToolRegistry {
  const tools = new Map<string, McpToolDefinition>();
  const register = (tool: McpToolDefinition): (() => void) => {
    const name = tool.name.trim();
    if (name === '') throw new Error("Nom d'outil MCP vide");
    if (tools.has(name)) throw new Error(`Outil MCP déjà enregistré : ${name}`);
    const entry = name === tool.name ? tool : { ...tool, name };
    tools.set(name, entry);
    return () => {
      if (tools.get(name) === entry) tools.delete(name);
    };
  };
  for (const tool of initialTools) register(tool);
  return {
    register,
    unregister: (name) => tools.delete(name),
    get: (name) => tools.get(name),
    list: () => [...tools.values()],
  };
}

export const READ_ONLY_MCP_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
};

function formatTopicEntry(topic: SessionTopicEntry): string {
  const version = topic.version === 0 ? 'pas encore de synthèse (v0)' : `synthèse v${topic.version}`;
  const follow = topic.subscribed ? `suivi (reçue v${topic.received ?? 0})` : 'non suivi';
  return `${topic.slug}  « ${topic.title} » · ${version} · ${follow}`;
}

export const cerebroUsageTool: McpToolDefinition = {
  name: 'cerebro_usage',
  description:
    'Quotas restants des comptes Claude, Codex, Gemini et Grok de cette machine (pourcentage utilisé, date de réinitialisation, marqueur « (cette session) »).',
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
  annotations: READ_ONLY_MCP_ANNOTATIONS,
  handler: async (_args, call) => {
    const report = await buildSessionUsageReport(call.session, usageTracker);
    return formatSessionUsage(report);
  },
};

export const cerebroTopicTool: McpToolDefinition = {
  name: 'cerebro_topic',
  description:
    "Topics actifs de Cerebro ([SPEC-TP-5]) : 'list' liste les topics actifs (suivis en tête) avec leur version et l'état de réception ; 'show' renvoie la synthèse complète d'un topic par son slug et avance la version reçue si la session le suit.",
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['list', 'show'],
        description: "Opération : 'list' pour lister les topics actifs, 'show' pour afficher la synthèse d'un topic.",
      },
      slug: {
        type: 'string',
        description: "Slug du topic à afficher (requis lorsque action vaut 'show').",
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
  annotations: READ_ONLY_MCP_ANNOTATIONS,
  handler: (args, call) => {
    if (args.action === 'list') {
      const topics = listSessionTopics(call.ctx.topicStore, call.session.id);
      if (topics.length === 0) return 'Aucun topic actif sur cette machine.';
      return topics.map(formatTopicEntry).join('\n');
    }
    if (args.action === 'show') {
      const slug = typeof args.slug === 'string' ? args.slug.trim() : '';
      if (slug === '') {
        return mcpTextResult(
          "Slug manquant : l'action 'show' exige un paramètre 'slug' non vide (appelez cerebro_topic avec action 'list' pour voir les slugs actifs).",
          true,
        );
      }
      const found = readSessionTopic(call.ctx.topicStore, call.session.id, slug);
      if (!found.ok) {
        return mcpTextResult(
          `${found.message} : « ${slug} » (appelez cerebro_topic avec action 'list' pour voir les topics actifs).`,
          true,
        );
      }
      const { topic, text } = found.value;
      if (text === null || text === '') {
        return `${formatTopicEntry(topic)}\nCe topic n'a pas encore de synthèse.`;
      }
      return `${formatTopicEntry(topic)}\n\n${text}`;
    }
    throw new McpInvalidParamsError(`Action inconnue : ${String(args.action)}`);
  },
};

const defaultRegistry = createMcpToolRegistry([cerebroUsageTool, cerebroTopicTool]);

/** Registers a tool in the default Cerebro MCP registry and returns an idempotent disposer. */
export function registerCerebroMcpTool(tool: McpToolDefinition): () => void {
  return defaultRegistry.register(tool);
}

function isToolRegistry(value: McpToolRegistry | Iterable<McpToolDefinition>): value is McpToolRegistry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'register' in value &&
    typeof value.register === 'function' &&
    'get' in value &&
    typeof value.get === 'function' &&
    'list' in value &&
    typeof value.list === 'function'
  );
}

function isValidRpcId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function rpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function matchesSchemaType(expected: string, value: unknown): boolean {
  switch (expected) {
    case 'object':
      return isRecord(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'null':
      return value === null;
    default:
      return true;
  }
}

function validateSchemaValue(schema: Record<string, unknown>, value: unknown, path: string): string | null {
  if (Array.isArray(schema.anyOf)) {
    const valid = schema.anyOf.some((branch) => isRecord(branch) && validateSchemaValue(branch, value, path) === null);
    if (!valid) return `Argument invalide (${path})`;
  }
  if (Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter(
      (branch) => isRecord(branch) && validateSchemaValue(branch, value, path) === null,
    ).length;
    if (matches !== 1) return `Argument invalide (${path})`;
  }
  if (typeof schema.type === 'string') {
    if (!matchesSchemaType(schema.type, value)) return `Argument invalide (${path}) : ${schema.type} attendu`;
  } else if (Array.isArray(schema.type)) {
    const allowed = schema.type.filter((entry): entry is string => typeof entry === 'string');
    if (allowed.length > 0 && !allowed.some((entry) => matchesSchemaType(entry, value))) {
      return `Argument invalide (${path}) : ${allowed.join(' | ')} attendu`;
    }
  }
  if ('const' in schema && !Object.is(schema.const, value)) {
    return `Argument invalide (${path}) : valeur non autorisée`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((allowed) => Object.is(allowed, value))) {
    return `Argument invalide (${path}) : valeur hors énumération`;
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      return `Argument invalide (${path}) : trop court`;
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      return `Argument invalide (${path}) : trop long`;
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      return `Argument invalide (${path}) : inférieur à ${schema.minimum}`;
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      return `Argument invalide (${path}) : supérieur à ${schema.maximum}`;
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      return `Argument invalide (${path}) : au moins ${schema.minItems} élément(s) attendu(s)`;
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      return `Argument invalide (${path}) : au plus ${schema.maxItems} élément(s) attendu(s)`;
    }
    if (isRecord(schema.items)) {
      for (let i = 0; i < value.length; i += 1) {
        const itemError = validateSchemaValue(schema.items, value[i], `${path}[${i}]`);
        if (itemError !== null) return itemError;
      }
    }
  }
  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : null;
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && (!(key in value) || value[key] === undefined)) {
          return `Argument requis manquant : ${path === 'arguments' ? key : `${path}.${key}`}`;
        }
      }
    }
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      const fieldPath = path === 'arguments' ? key : `${path}.${key}`;
      const propSchema = properties !== null && key in properties ? properties[key] : undefined;
      if (propSchema !== undefined) {
        if (isRecord(propSchema)) {
          const propError = validateSchemaValue(propSchema, entry, fieldPath);
          if (propError !== null) return propError;
        }
      } else if (schema.additionalProperties === false) {
        return `Argument inconnu : ${fieldPath}`;
      } else if (isRecord(schema.additionalProperties)) {
        const extraError = validateSchemaValue(schema.additionalProperties, entry, fieldPath);
        if (extraError !== null) return extraError;
      }
    }
  }
  return null;
}

function negotiateProtocolVersion(requested: string | undefined): string {
  return requested !== undefined && (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : DEFAULT_MCP_PROTOCOL_VERSION;
}

async function handleRpcMessage(
  raw: unknown,
  registry: McpToolRegistry,
  call: McpToolCallContext,
): Promise<JsonRpcResponse | null> {
  if (!isRecord(raw)) return rpcError(null, JSON_RPC_INVALID_REQUEST, 'Requête JSON-RPC invalide');

  const hasId = 'id' in raw && raw.id !== undefined;
  if (hasId && !isValidRpcId(raw.id)) {
    return rpcError(null, JSON_RPC_INVALID_REQUEST, 'Identifiant JSON-RPC invalide');
  }
  const id: JsonRpcId = hasId ? (raw.id as JsonRpcId) : null;

  if (raw.jsonrpc !== '2.0' || typeof raw.method !== 'string' || raw.method.length === 0) {
    return rpcError(id, JSON_RPC_INVALID_REQUEST, 'Requête JSON-RPC invalide');
  }

  if (!hasId) {
    if (raw.params !== undefined && !isRecord(raw.params) && !Array.isArray(raw.params)) {
      return rpcError(null, JSON_RPC_INVALID_REQUEST, 'Notification JSON-RPC invalide');
    }
    return null;
  }

  const { method, params } = raw;

  if (method === 'initialize') {
    if (params !== undefined && !isRecord(params)) {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, 'Paramètres initialize invalides');
    }
    if (params?.protocolVersion !== undefined && typeof params.protocolVersion !== 'string') {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, 'protocolVersion doit être une chaîne');
    }
    return rpcResult(id, {
      protocolVersion: negotiateProtocolVersion(params?.protocolVersion),
      capabilities: { tools: {} },
      serverInfo: { name: 'cerebro', version: VERSION_INFO.version },
    });
  }

  if (method === 'ping') {
    if (params !== undefined && !isRecord(params)) {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, 'Paramètres ping invalides');
    }
    return rpcResult(id, {});
  }

  if (method === 'tools/list') {
    if (params !== undefined && !isRecord(params)) {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, 'Paramètres tools/list invalides');
    }
    if (params?.cursor !== undefined && typeof params.cursor !== 'string') {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, 'cursor doit être une chaîne');
    }
    const tools = registry.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
    }));
    return rpcResult(id, { tools });
  }

  if (method === 'tools/call') {
    if (!isRecord(params) || typeof params.name !== 'string' || params.name.length === 0) {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, "Nom d'outil requis");
    }
    const tool = registry.get(params.name);
    if (tool === undefined) {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, `Outil inconnu : ${params.name}`);
    }
    if (params.arguments !== undefined && !isRecord(params.arguments)) {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, "Arguments d'outil invalides");
    }
    const args = params.arguments ?? {};
    const schemaError = validateSchemaValue(tool.inputSchema, args, 'arguments');
    if (schemaError !== null) {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, schemaError);
    }
    try {
      const output = await tool.handler(args, call);
      return rpcResult(id, typeof output === 'string' ? mcpTextResult(output) : output);
    } catch (caught) {
      if (caught instanceof McpInvalidParamsError) {
        return rpcError(id, JSON_RPC_INVALID_PARAMS, caught.message);
      }
      return rpcResult(id, mcpTextResult(errorMessage(caught), true));
    }
  }

  return rpcError(id, JSON_RPC_METHOD_NOT_FOUND, `Méthode inconnue : ${method}`);
}

function parseRawJson(body: unknown): { ok: true; value: unknown } | { ok: false } {
  if (typeof body === 'string') {
    if (body.trim() === '') return { ok: false };
    try {
      return { ok: true, value: JSON.parse(body) };
    } catch {
      return { ok: false };
    }
  }
  if (body === undefined) return { ok: false };
  return { ok: true, value: body };
}

/**
 * Registers the 100% stateless MCP Streamable HTTP endpoint `/api/mcp/:id` on Fastify, authenticated by session token
 * (`x-cerebro-token`). No `Mcp-Session-Id` header or in-memory session state is kept across requests, so hot restarts
 * of Fastify preserve ongoing agent tool calls seamlessly.
 */
export function registerCerebroMcp(ctx: RouteContext, options: RegisterCerebroMcpOptions = {}): McpToolRegistry {
  const registry =
    options.tools === undefined
      ? defaultRegistry
      : isToolRegistry(options.tools)
        ? options.tools
        : createMcpToolRegistry(options.tools);

  void ctx.app.register(async (mcpApp) => {
    // Parse raw body ourselves after `ctx.tokenSession` so invalid JSON yields a JSON-RPC `-32600` response (and never
    // bypasses 403/404 authentication or breaks empty-body DELETE requests with Content-Type: application/json).
    mcpApp.removeAllContentTypeParsers();
    mcpApp.addContentTypeParser('*', { parseAs: 'string' }, (_request, body, done) => {
      done(null, body);
    });

    const methodNotAllowed = async (request: IdRequest, reply: Parameters<typeof ctx.tokenSession>[1]) => {
      const checked = ctx.tokenSession(request, reply);
      if (!checked.ok) return checked.reply;
      return error(reply.header('Allow', 'POST'), 405, 'Méthode non autorisée');
    };

    mcpApp.get<{ Params: { id: string } }>('/api/mcp/:id', methodNotAllowed);
    mcpApp.delete<{ Params: { id: string } }>('/api/mcp/:id', methodNotAllowed);

    mcpApp.post<{ Params: { id: string } }>('/api/mcp/:id', async (request, reply) => {
      const checked = ctx.tokenSession(request, reply);
      if (!checked.ok) return checked.reply;
      const parsed = parseRawJson(request.body);
      if (!parsed.ok) {
        return reply.send(rpcError(null, JSON_RPC_INVALID_REQUEST, 'JSON invalide'));
      }
      const call: McpToolCallContext = { ctx, session: checked.value };
      const payload = parsed.value;

      if (Array.isArray(payload)) {
        if (payload.length === 0) {
          return reply.send(rpcError(null, JSON_RPC_INVALID_REQUEST, 'Requête JSON-RPC invalide : lot vide'));
        }
        if (payload.length > MAX_BATCH_SIZE) {
          return reply.send(rpcError(null, JSON_RPC_INVALID_REQUEST, 'Requête JSON-RPC invalide : lot trop grand'));
        }
        const responses: JsonRpcResponse[] = [];
        for (const item of payload) {
          const response = await handleRpcMessage(item, registry, call);
          if (response !== null) responses.push(response);
        }
        if (responses.length === 0) return reply.code(202).send();
        return reply.send(responses);
      }

      const response = await handleRpcMessage(payload, registry, call);
      if (response === null) return reply.code(202).send();
      return reply.send(response);
    });
  });

  return registry;
}
