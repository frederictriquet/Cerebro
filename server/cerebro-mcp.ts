import { firstLine, formatAdded, formatEpics, formatProjects, formatTasks } from '../bin/backlog-format.mjs';
import { parseSlackPermalink } from '../bin/slack-permalink.mjs';
import { SESSION_TASK_STATUSES, type SessionTask } from '../shared/backlog.ts';
import { WATCH_DELIVERIES, type Session } from '../shared/types.ts';
import {
  addEpic,
  addNote,
  addTasks,
  claimTasks,
  closeStep,
  closeTask,
  editEpic,
  EPIC_RESULTS,
  failStep,
  listEpics,
  listProjects,
  listTasks,
  moveTasksToEpic,
  releaseTasks,
  removeEpic,
  removeTask,
  reportEpicResult,
  updateTaskLinks,
  MAX_EPIC_RESULT_MESSAGE,
  type BacklogWording,
  type ClaimedTasks,
} from './backlog-ops.ts';
import { BACKLOG_BODY_LIMIT } from './backlog-routes.ts';
import { PipelineWatchError, type PipelineWatch } from './pipeline-watches.ts';
import type { IdRequest, RouteContext } from './route-context.ts';
import { error, type OpResult } from './routes-util.ts';
import { notifySession, type SessionNotifyResult } from './session-notify.ts';
import {
  deleteSessionTask,
  getSessionTask,
  insertSessionTask,
  listSessionTasks,
  parseFields,
  reorderSessionTasks,
  updateSessionTask,
  type TaskFields,
} from './session-tasks.ts';
import { WatchError } from './slack.ts';
import { watchRequestFrom, type SlackWatch } from './slack-state.ts';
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

const SESSION_TASK_ACTIONS = ['list', 'get', 'add', 'update', 'delete', 'move'] as const;
const SESSION_TASK_POSITIONS = ['first', 'last'] as const;

function formatSessionTask(task: SessionTask): string {
  const line = `[${task.status}] ${task.id} — ${task.title}`;
  return task.note ? `${line}\n  ${task.note.replaceAll('\n', '\n  ')}` : line;
}

function formatSessionTaskList(tasks: readonly SessionTask[]): string {
  if (tasks.length === 0) return 'Aucune sous-tâche enregistrée.';
  const counts: Record<string, number> = {};
  for (const task of tasks) counts[task.status] = (counts[task.status] ?? 0) + 1;
  const lines = [
    `${tasks.length} sous-tâche(s) — ${Object.entries(counts)
      .map(([status, count]) => `${count} ${status}`)
      .join(', ')}`,
  ];
  for (const task of tasks) lines.push(formatSessionTask(task));
  return lines.join('\n');
}

function broadcastSessionChanged(call: McpToolCallContext): void {
  const session = call.ctx.db.getSession(call.session.id);
  if (session !== null) call.ctx.broadcast({ type: 'session', session });
}

function forbidTaskArgs(args: Record<string, unknown>, action: string, forbidden: readonly string[]): void {
  for (const key of forbidden) {
    if (args[key] !== undefined) {
      throw new McpInvalidParamsError(`Paramètre '${key}' non accepté avec l'action '${action}'.`);
    }
  }
}

function requireTaskParamId(value: unknown, name: string, action: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new McpInvalidParamsError(`Paramètre '${name}' requis pour l'action '${action}'.`);
  }
  return value.trim();
}

function parseMcpTaskFields(args: Record<string, unknown>, create: boolean): Partial<TaskFields> {
  const raw: Record<string, unknown> = {};
  for (const key of ['title', 'status', 'note'] as const) {
    if (args[key] !== undefined) raw[key] = args[key];
  }
  try {
    return parseFields(raw, create);
  } catch (caught) {
    throw new McpInvalidParamsError(errorMessage(caught));
  }
}

export const cerebroTasksTool: McpToolDefinition = {
  name: 'cerebro_tasks',
  description:
    "Suivi persistant des sous-tâches de la session courante (indépendant du backlog du projet) : 'list', 'get', 'add', 'update', 'delete' et 'move'.",
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: [...SESSION_TASK_ACTIONS],
        description:
          "Opération : 'list' (lister), 'get' (consulter une sous-tâche), 'add' (créer), 'update' (modifier), 'delete' (supprimer), 'move' (réordonner).",
      },
      id: {
        type: 'string',
        description: "Identifiant de la sous-tâche (requis pour 'get', 'update', 'delete' et 'move').",
      },
      title: {
        type: 'string',
        description: "Titre de la sous-tâche, de 1 à 500 caractères (requis pour 'add', optionnel pour 'update').",
      },
      status: {
        type: 'string',
        enum: [...SESSION_TASK_STATUSES],
        description: "Statut de la sous-tâche ('todo', 'in_progress', 'blocked', 'done', 'cancelled').",
      },
      note: {
        type: 'string',
        description: "Note associée (jusqu'à 10 000 caractères ; chaîne vide '' pour effacer).",
      },
      position: {
        type: 'string',
        enum: [...SESSION_TASK_POSITIONS],
        description: "Pour 'move' : placer en tête ('first') ou en fin ('last') de liste.",
      },
      before: {
        type: 'string',
        description: "Pour 'move' : identifiant de la sous-tâche devant laquelle placer 'id'.",
      },
      after: {
        type: 'string',
        description: "Pour 'move' : identifiant de la sous-tâche après laquelle placer 'id'.",
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handler: (args, call) => {
    const { db } = call.ctx;
    const sessionId = call.session.id;

    switch (args.action) {
      case 'list': {
        forbidTaskArgs(args, 'list', ['id', 'title', 'status', 'note', 'position', 'before', 'after']);
        return formatSessionTaskList(listSessionTasks(db, sessionId));
      }
      case 'get': {
        forbidTaskArgs(args, 'get', ['title', 'status', 'note', 'position', 'before', 'after']);
        const taskId = requireTaskParamId(args.id, 'id', 'get');
        const task = getSessionTask(db, sessionId, taskId);
        if (task === null) {
          return mcpTextResult(`Sous-tâche introuvable dans cette session : ${taskId}`, true);
        }
        return formatSessionTask(task);
      }
      case 'add': {
        forbidTaskArgs(args, 'add', ['id', 'position', 'before', 'after']);
        const fields = parseMcpTaskFields(args, true);
        const task = insertSessionTask(db, sessionId, {
          title: fields.title!,
          status: fields.status,
          note: fields.note,
        });
        broadcastSessionChanged(call);
        return `Sous-tâche créée : ${formatSessionTask(task)}`;
      }
      case 'update': {
        forbidTaskArgs(args, 'update', ['position', 'before', 'after']);
        const taskId = requireTaskParamId(args.id, 'id', 'update');
        const fields = parseMcpTaskFields(args, false);
        const updated = updateSessionTask(db, sessionId, taskId, fields);
        if (updated === null) {
          return mcpTextResult(`Sous-tâche introuvable dans cette session : ${taskId}`, true);
        }
        broadcastSessionChanged(call);
        return `Sous-tâche mise à jour : ${formatSessionTask(updated)}`;
      }
      case 'delete': {
        forbidTaskArgs(args, 'delete', ['title', 'status', 'note', 'position', 'before', 'after']);
        const taskId = requireTaskParamId(args.id, 'id', 'delete');
        if (!deleteSessionTask(db, sessionId, taskId)) {
          return mcpTextResult(`Sous-tâche introuvable dans cette session : ${taskId}`, true);
        }
        broadcastSessionChanged(call);
        return `Sous-tâche supprimée : ${taskId}`;
      }
      case 'move': {
        forbidTaskArgs(args, 'move', ['title', 'status', 'note']);
        const taskId = requireTaskParamId(args.id, 'id', 'move');
        const hasPosition = args.position !== undefined;
        const hasBefore = args.before !== undefined;
        const hasAfter = args.after !== undefined;
        if (Number(hasPosition) + Number(hasBefore) + Number(hasAfter) !== 1) {
          throw new McpInvalidParamsError(
            "L'action 'move' exige exactement un paramètre parmi 'position', 'before' ou 'after'.",
          );
        }
        const beforeId = hasBefore ? requireTaskParamId(args.before, 'before', 'move') : undefined;
        const afterId = hasAfter ? requireTaskParamId(args.after, 'after', 'move') : undefined;
        const targetId = beforeId ?? afterId;
        if (targetId === taskId) {
          throw new McpInvalidParamsError('Une sous-tâche ne se place pas par rapport à elle-même.');
        }
        if (hasPosition && args.position !== 'first' && args.position !== 'last') {
          throw new McpInvalidParamsError("Paramètre 'position' invalide : 'first' ou 'last' attendu.");
        }
        const current = listSessionTasks(db, sessionId).map((task) => task.id);
        for (const checkId of [taskId, targetId]) {
          if (checkId !== undefined && !current.includes(checkId)) {
            return mcpTextResult(`Sous-tâche introuvable dans cette session : ${checkId}`, true);
          }
        }
        const ids = current.filter((entry) => entry !== taskId);
        const at =
          args.position === 'first'
            ? 0
            : args.position === 'last'
              ? ids.length
              : ids.indexOf(targetId!) + (afterId !== undefined ? 1 : 0);
        ids.splice(at, 0, taskId);
        const reordered = reorderSessionTasks(db, sessionId, ids);
        if (reordered === null) {
          return mcpTextResult('La liste des sous-tâches a changé entre-temps : relisez-la puis réessayez.', true);
        }
        broadcastSessionChanged(call);
        return formatSessionTaskList(reordered);
      }
      default:
        throw new McpInvalidParamsError(`Action inconnue : ${String(args.action)}`);
    }
  },
};

export function formatSessionNotifyResult(
  result: Exclude<SessionNotifyResult, { ok: false; status: 400 }>,
  ask: boolean,
): McpToolOutput {
  if (result.ok) {
    if (result.delivery === 'registered') {
      return 'Question enregistrée dans Cerebro : termine ton tour, la réponse sera tapée dans cette session.';
    }
    const delivery = result.queued
      ? 'en file (limite de débit Slack), envoi automatique dès la fin de la fenêtre'
      : "en cours d'envoi sur Slack, avec nouvelles tentatives automatiques en cas d'échec passager";
    return ask
      ? `Question : ${delivery}. Termine ton tour maintenant : la réponse arrivera comme prochain message de l'utilisateur.`
      : `Message ${delivery}.`;
  }
  if (result.askedInUi) {
    return mcpTextResult(
      `${result.message}. La question est néanmoins marquée et s'affichera dans Cerebro : termine ton tour maintenant pour attendre la réponse de l'utilisateur.`,
      true,
    );
  }
  return mcpTextResult(result.message, true);
}

export const cerebroNotifyTool: McpToolDefinition = {
  name: 'cerebro_notify',
  description:
    "Notifie l'utilisateur ou lui pose une question bloquante ([SPEC-PL-9], [SPEC-PL-18]). Sans ask, envoie un message de contexte utile sur Slack. Avec ask: true, marque une question bloquante dans Cerebro (et crée une question de tâche pour le propriétaire en session de sous-tâche) : terminez ensuite votre tour pour attendre la réponse.",
  inputSchema: {
    type: 'object',
    properties: {
      text: {
        type: 'string',
        description: 'Texte du message ou de la question (de 1 à 3 000 caractères après trim).',
      },
      ask: {
        type: 'boolean',
        description:
          'Si vrai, pose une question bloquante dont la réponse conditionne la suite (terminez ensuite votre tour). Défaut : false.',
      },
    },
    required: ['text'],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handler: (args, call) => {
    const ask = args.ask === true;
    const result = notifySession(
      {
        sessions: call.ctx.sessions,
        execution: call.ctx.scheduler.execution,
        notifier: call.ctx.notifier,
      },
      call.session,
      { kind: ask ? 'ask' : 'notify', text: args.text },
    );
    if (!result.ok && result.status === 400) {
      throw new McpInvalidParamsError(result.message);
    }
    return formatSessionNotifyResult(result, ask);
  },
};

const WATCH_TARGETS = ['pipeline', 'slack'] as const;
const WATCH_ACTIONS = ['add', 'list', 'remove'] as const;

export function describePipelineWatch(watch: PipelineWatch): string {
  const label = watch.label === undefined ? '' : ` « ${watch.label} »`;
  const state = watch.state === null ? '' : ` : ${watch.state}`;
  const failing = watch.failures > 0 ? ` (${watch.failures} lecture(s) en échec : ${watch.lastError})` : '';
  const expires = new Date(watch.expiresAt).toLocaleString('fr-FR');
  return `${watch.id}  ${watch.url}${label}${state}${failing}, jusqu'au ${expires}`;
}

export function describeSlackWatch(watch: SlackWatch): string {
  const place = watch.threadTs === null ? `canal ${watch.channel}` : `fil ${watch.channel} ${watch.threadTs}`;
  const label = watch.label === undefined ? '' : ` « ${watch.label} »`;
  const deliver = watch.deliver === undefined ? '' : ` remise ${watch.deliver.join(',')}`;
  const expires = new Date(watch.expiresAt).toLocaleString('fr-FR');
  return `${watch.id}  ${place}${label}${deliver}, jusqu'au ${expires}`;
}

function forbidWatchArgs(args: Record<string, unknown>, scope: string, forbidden: readonly string[]): void {
  for (const key of forbidden) {
    if (args[key] !== undefined) {
      throw new McpInvalidParamsError(`Paramètre '${key}' non accepté pour ${scope}.`);
    }
  }
}

function requireWatchParam(value: unknown, name: string, scope: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new McpInvalidParamsError(`Paramètre '${name}' requis pour ${scope}.`);
  }
  return value.trim();
}

export const cerebroWatchTool: McpToolDefinition = {
  name: 'cerebro_watch',
  description:
    "Surveillance asynchrone par Cerebro ([SPEC-PW-3], [SPEC-PW-5] et surveillance Slack) : 'pipeline' suit un pipeline GitLab, une merge request, un run GitHub Actions ou une pull request (ou résume immédiatement s'il est déjà terminé) ; 'slack' suit un fil ou le niveau principal d'un canal Slack à partir d'un permalien ou de channel + threadTs.",
  inputSchema: {
    type: 'object',
    properties: {
      target: {
        type: 'string',
        enum: [...WATCH_TARGETS],
        description: "Cible à surveiller : 'pipeline' (GitLab CI / GitHub Actions) ou 'slack' (fil ou canal Slack).",
      },
      action: {
        type: 'string',
        enum: [...WATCH_ACTIONS],
        description: "Opération : 'add' (ajouter ou renouveler), 'list' (lister), 'remove' (retirer).",
      },
      url: {
        type: 'string',
        description:
          "Pour target 'pipeline' : URL du pipeline GitLab, de la merge request, du run GitHub Actions ou de la pull request.",
      },
      permalink: {
        type: 'string',
        description:
          "Pour target 'slack' : permalien Slack (« Copier le lien » d'un message, d'une réponse en fil ou d'un canal).",
      },
      channel: {
        type: 'string',
        description: "Pour target 'slack' ('add') : identifiant du canal ou DM Slack (C…, G… ou D…, pas un nom).",
      },
      threadTs: {
        type: ['string', 'null'],
        description:
          "Pour target 'slack' ('add' avec 'channel') : horodatage du fil (ex. '1700000000.000100'), ou null pour le niveau principal du canal.",
      },
      ref: {
        type: 'string',
        description:
          "Pour 'remove' : identifiant de la surveillance, URL du pipeline (target 'pipeline'), ou thread_ts / identifiant de canal / permalien Slack (target 'slack').",
      },
      label: {
        type: 'string',
        description: "Pour 'add' : libellé affiché avec la surveillance (200 caractères au plus).",
      },
      deliver: {
        type: 'array',
        items: {
          type: 'string',
          enum: [...WATCH_DELIVERIES],
        },
        description:
          "Pour target 'slack' ('add') : modes de remise propres à cette surveillance ('inject', 'dm', 'notify').",
      },
      since: {
        type: 'string',
        description:
          "Pour target 'slack' ('add') : horodatage Slack à partir duquel remettre aussi les messages déjà postés.",
      },
    },
    required: ['target', 'action'],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handler: async (args, call) => {
    const sessionId = call.session.id;
    try {
      if (args.target === 'pipeline') {
        forbidWatchArgs(args, "target 'pipeline'", ['permalink', 'channel', 'threadTs', 'deliver', 'since']);
        switch (args.action) {
          case 'list': {
            forbidWatchArgs(args, "target 'pipeline' avec action 'list'", ['url', 'ref', 'label']);
            const watches = call.ctx.pipelines.list(sessionId);
            return watches.length === 0
              ? 'Aucune surveillance de pipeline pour cette session.'
              : watches.map(describePipelineWatch).join('\n');
          }
          case 'add': {
            forbidWatchArgs(args, "target 'pipeline' avec action 'add'", ['ref']);
            const url = requireWatchParam(args.url, 'url', "target 'pipeline' avec action 'add'");
            const result = await call.ctx.pipelines.add(sessionId, {
              url,
              ...(args.label === undefined ? {} : { label: args.label }),
            });
            if (result.finished) {
              return `Déjà terminé, aucune surveillance ajoutée :\n${result.summary}`;
            }
            return `${result.renewed ? 'Surveillance renouvelée' : 'Surveillance ajoutée'} : ${describePipelineWatch(result.watch)}`;
          }
          case 'remove': {
            forbidWatchArgs(args, "target 'pipeline' avec action 'remove'", ['label']);
            if ((args.ref !== undefined) === (args.url !== undefined)) {
              throw new McpInvalidParamsError(
                "Sur 'pipeline' avec 'remove', indiquez exactement un paramètre parmi 'ref' ou 'url'.",
              );
            }
            const ref =
              args.ref !== undefined
                ? requireWatchParam(args.ref, 'ref', "target 'pipeline' avec action 'remove'")
                : requireWatchParam(args.url, 'url', "target 'pipeline' avec action 'remove'");
            const removed = call.ctx.pipelines.remove(sessionId, ref);
            if (removed.length === 0) {
              return mcpTextResult('Surveillance de pipeline introuvable pour cette session', true);
            }
            return `Surveillance retirée : ${removed.map(describePipelineWatch).join('\n')}`;
          }
          default:
            throw new McpInvalidParamsError(`Action inconnue : ${String(args.action)}`);
        }
      }

      if (args.target === 'slack') {
        forbidWatchArgs(args, "target 'slack'", ['url']);
        switch (args.action) {
          case 'list': {
            forbidWatchArgs(args, "target 'slack' avec action 'list'", [
              'permalink',
              'channel',
              'threadTs',
              'ref',
              'label',
              'deliver',
              'since',
            ]);
            call.ctx.notifier.requireWatches();
            const watches = call.ctx.notifier.watchesFor(sessionId);
            return watches.length === 0
              ? 'Aucune surveillance Slack pour cette session.'
              : watches.map(describeSlackWatch).join('\n');
          }
          case 'add': {
            forbidWatchArgs(args, "target 'slack' avec action 'add'", ['ref']);
            const hasPermalink = args.permalink !== undefined;
            const hasChannel = args.channel !== undefined;
            if (hasPermalink && (hasChannel || args.threadTs !== undefined)) {
              throw new McpInvalidParamsError(
                "Sur 'slack' avec 'add', 'permalink' est exclusif de 'channel' et 'threadTs'.",
              );
            }
            if (!hasPermalink && !hasChannel) {
              throw new McpInvalidParamsError("Sur 'slack' avec 'add', indiquez 'permalink' ou 'channel'.");
            }
            call.ctx.notifier.requireWatches();
            let targetFields: { channel: string; threadTs: string | null };
            if (hasPermalink) {
              const link = parseSlackPermalink((args.permalink as string).trim());
              if (link === null) {
                throw new WatchError(400, 'Lien Slack attendu (« Copier le lien » d’un message ou d’un canal)');
              }
              targetFields = link;
            } else {
              const rawThreadTs = args.threadTs;
              targetFields = {
                channel: (args.channel as string).trim(),
                threadTs: typeof rawThreadTs === 'string' ? rawThreadTs.trim() : null,
              };
            }
            const asked = watchRequestFrom({
              ...targetFields,
              ...(args.label === undefined ? {} : { label: args.label }),
              ...(args.deliver === undefined ? {} : { deliver: args.deliver }),
              ...(args.since === undefined
                ? {}
                : { since: typeof args.since === 'string' ? args.since.trim() : args.since }),
            });
            if (typeof asked === 'string') throw new WatchError(400, asked);
            const { watch, renewed } = call.ctx.notifier.addWatch(sessionId, asked);
            return `${renewed ? 'Surveillance renouvelée' : 'Surveillance ajoutée'} : ${describeSlackWatch(watch)}`;
          }
          case 'remove': {
            forbidWatchArgs(args, "target 'slack' avec action 'remove'", [
              'channel',
              'threadTs',
              'label',
              'deliver',
              'since',
            ]);
            if ((args.ref !== undefined) === (args.permalink !== undefined)) {
              throw new McpInvalidParamsError(
                "Sur 'slack' avec 'remove', indiquez exactement un paramètre parmi 'ref' ou 'permalink'.",
              );
            }
            const raw =
              args.ref !== undefined
                ? requireWatchParam(args.ref, 'ref', "target 'slack' avec action 'remove'")
                : requireWatchParam(args.permalink, 'permalink', "target 'slack' avec action 'remove'");
            call.ctx.notifier.requireWatches();
            const link = parseSlackPermalink(raw);
            if (args.permalink !== undefined && link === null) {
              throw new WatchError(400, 'Lien Slack attendu (« Copier le lien » d’un message ou d’un canal)');
            }
            const resolvedRef = link === null ? raw : (link.threadTs ?? link.channel);
            const removed = call.ctx.notifier.removeWatches(sessionId, resolvedRef);
            if (removed.length === 0) {
              return mcpTextResult('Surveillance introuvable pour cette session', true);
            }
            return `Surveillance retirée : ${removed.map(describeSlackWatch).join('\n')}`;
          }
          default:
            throw new McpInvalidParamsError(`Action inconnue : ${String(args.action)}`);
        }
      }

      throw new McpInvalidParamsError(`Cible inconnue : ${String(args.target)}`);
    } catch (caught) {
      if (caught instanceof PipelineWatchError || caught instanceof WatchError) {
        return mcpTextResult(caught.message, true);
      }
      throw caught;
    }
  },
};

const FINDING_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;

// Lengths, counts, unique ids and cycles belong to `parseReport` alone, shared with `bin/cerebro-findings`: the
// descriptions state them for the model, and a violation comes back as `isError` with the message of `parseReport`.
export const cerebroFindingsTool: McpToolDefinition = {
  name: 'cerebro_findings',
  description:
    "Publie les findings structurés d'une review dans la session : l'utilisateur les sélectionne ensuite pour les enregistrer dans le backlog (aucune tâche n'est créée par cet outil). De 1 à 100 findings par rapport, 1 Mio au plus ; chaque finding doit être autonome et étayé. Republier un rapport identique rend le même identifiant.",
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Titre du rapport, de 1 à 200 caractères.' },
      findings: {
        type: 'array',
        description: 'Findings du rapport, de 1 à 100.',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Identifiant unique dans le rapport, de 1 à 100 caractères.' },
            title: { type: 'string', description: 'Titre du finding, de 1 à 200 caractères.' },
            severity: { type: 'string', enum: [...FINDING_SEVERITIES], description: 'Gravité.' },
            file: { type: 'string', description: 'Chemin du fichier concerné, de 1 à 1 000 caractères.' },
            line: { type: 'integer', description: 'Ligne concernée, à partir de 1.' },
            problem: { type: 'string', description: 'Problème constaté, de 1 à 5 000 caractères.' },
            scenario: { type: 'string', description: 'Scénario qui le déclenche, de 1 à 5 000 caractères.' },
            expectedFix: { type: 'string', description: 'Correctif attendu, de 1 à 5 000 caractères.' },
            dependsOn: {
              type: 'array',
              items: { type: 'string' },
              description: 'Identifiants des findings de ce rapport à corriger avant celui-ci, sans cycle.',
            },
            taskDependencies: {
              type: 'array',
              items: { type: 'string' },
              description: 'Identifiants de tâches existantes du backlog du projet à terminer avant ce finding.',
            },
          },
          required: ['id', 'title', 'severity', 'file', 'line', 'problem', 'scenario', 'expectedFix'],
          additionalProperties: false,
        },
      },
    },
    required: ['title', 'findings'],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: (args, call) => {
    const report = call.ctx.publishFindings(call.session.id, args);
    return `Rapport ${report.id} enregistré ; sélection disponible dans la session.`;
  },
};

// Parameters of each action besides `action`; any other one is refused (`-32602`). `project` is accepted by the same
// commands as `PROJECT_COMMANDS` of bin/cerebro-backlog: reading, adding, and deleting what the session created.
const BACKLOG_ACTION_PARAMS = {
  list: ['full', 'project'],
  epics: ['full', 'project'],
  projects: ['project'],
  add: ['tasks', 'epic', 'project'],
  epic_create: ['title', 'description', 'taskIds', 'project'],
  epic_add: ['epicId', 'taskIds'],
  epic_remove: ['taskIds'],
  epic_edit: ['epicId', 'title', 'description'],
  epic_delete: ['epicId', 'project'],
  claim: ['ids'],
  release: ['ids'],
  depends: ['id', 'dependsOn'],
  note: ['id', 'text'],
  delete: ['id', 'project'],
  done: ['id'],
  step_done: ['text', 'requests'],
  step_fail: ['text'],
  epic_result: ['id', 'status', 'message'],
} as const satisfies Record<string, readonly string[]>;
type BacklogAction = keyof typeof BACKLOG_ACTION_PARAMS;

const isBacklogAction = (value: unknown): value is BacklogAction =>
  typeof value === 'string' && Object.hasOwn(BACKLOG_ACTION_PARAMS, value);

const MCP_WORDING: BacklogWording = {
  stepDone: "l'action step_done",
  steps: 'step_done et step_fail',
  newEpic: "action add avec 'epic'",
};

function checkBacklogArgs(args: Record<string, unknown>, action: BacklogAction): void {
  const accepted: readonly string[] = BACKLOG_ACTION_PARAMS[action];
  for (const key of Object.keys(args)) {
    if (key === 'action' || args[key] === undefined || accepted.includes(key)) continue;
    const reason = key === 'project' ? " : elle n'agit que sur le projet de la session" : '';
    throw new McpInvalidParamsError(`Paramètre '${key}' non accepté avec l'action '${action}'${reason}.`);
  }
}

function requireBacklogIds(value: unknown, name: 'taskIds' | 'ids', action: BacklogAction): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new McpInvalidParamsError(`Paramètre '${name}' requis (au moins un identifiant) pour l'action '${action}'.`);
  }
  return value as string[];
}

const opOutput = <T>(result: OpResult<T>, format: (value: T) => string): McpToolOutput =>
  result.ok ? format(result.value) : mcpTextResult(result.message, true);

const taskLine = ({ id, text }: { id: string; text: string }): string => `${id}  ${firstLine(text)}`;

function formatClaimed({ claimed, already }: ClaimedTasks): string {
  const lines: string[] = [];
  if (claimed.length > 0)
    lines.push(`${claimed.length} tâche(s) rattachée(s) à cette session :`, ...claimed.map(taskLine));
  if (already.length > 0) lines.push(`Déjà rattachée(s) : ${already.join(', ')}`);
  return lines.join('\n');
}

export const cerebroBacklogTool: McpToolDefinition = {
  name: 'cerebro_backlog',
  description:
    "Backlog du projet de la session : 'list' (tâches), 'epics', 'projects' (projets de Cerebro), 'add' (ajouter des tâches), 'epic_create', 'epic_add', 'epic_remove', 'epic_edit', 'epic_delete', 'claim' et 'release' (rattacher des tâches à cette session, les rendre), 'depends', 'note', 'delete', 'done' (clore une tâche confiée à cette session), 'step_done' et 'step_fail' (terminer la sous-tâche de cette session), 'epic_result' (étape d'epic non terminée). Chaque tâche ajoutée doit se suffire à elle-même : elle sera confiée telle quelle à une nouvelle session. Un appel refusé n'écrit rien.",
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: Object.keys(BACKLOG_ACTION_PARAMS),
        description:
          "Opération : 'list' et 'epics' (full?, project?), 'projects', 'add' (tasks, epic?, project?), 'epic_create' (title, description?, taskIds?, project?), 'epic_add' (epicId, taskIds), 'epic_remove' (taskIds : sort des tâches de leur epic), 'epic_edit' (epicId, title?, description?), 'epic_delete' (epicId d'un epic créé par cette session ; ses tâches restent dans le backlog), 'claim' (ids : tâches, ou epics pour leurs tâches ouvertes), 'release' (ids : de nouveau à faire et en automatique), 'depends' (id, dependsOn), 'note' (id, text : paragraphe daté ajouté au texte), 'delete' (id d'une tâche du projet, même démarrée ou confiée à cette session ; supprime aussi ses conversations terminées, sans retour possible : seulement si l'utilisateur l'a demandé, ou pour une tâche ajoutée par erreur par cette session ; dans un autre projet, seulement une tâche non démarrée créée par cette session), 'done' (id ; refusé dans une session de sous-tâche, utiliser 'step_done'), 'step_done' (text : résumé ; requests? : ce que deviennent les demandes prévues pour l'utilisateur), 'step_fail' (text : raison), 'epic_result' (id, status, message).",
      },
      project: {
        type: 'string',
        description:
          "Nom ou identifiant d'un autre projet, pour 'list', 'epics', 'add' et 'epic_create' sans taskIds. Sans effet sur 'projects', 'epic_delete' et 'delete', qui portent sur tous les projets. Refusé ailleurs.",
      },
      full: {
        type: 'boolean',
        description: "Pour 'list' et 'epics' : texte complet au lieu de la première ligne. Défaut : false.",
      },
      tasks: {
        type: 'array',
        description: "Pour 'add' : de 1 à 100 tâches, chacune en texte ou en objet.",
        items: {
          type: ['string', 'object'],
          properties: {
            text: { type: 'string', description: 'Texte de la tâche, de 1 à 20 000 caractères.' },
            dependsOn: {
              type: 'array',
              items: { type: ['string', 'integer'] },
              description:
                "Tâches à terminer avant celle-ci : numéro (à partir de 1) d'une tâche précédente du même appel, ou identifiant d'une tâche de n'importe quel projet de cette machine.",
            },
            epicId: {
              type: ['string', 'null'],
              description: "Epic existant de cette tâche, prioritaire sur 'epic' ; null : aucun.",
            },
          },
          required: ['text'],
          additionalProperties: false,
        },
      },
      epic: {
        type: ['string', 'object'],
        description:
          "Pour 'add' : epic de toutes les tâches, par l'identifiant d'un epic existant ou par { title, description? } pour en créer un.",
        properties: {
          title: { type: 'string', description: 'Titre, de 1 à 200 caractères.' },
          description: { type: 'string', description: 'Contexte commun aux tâches.' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      epicId: { type: 'string', description: "Identifiant de l'epic visé." },
      taskIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Identifiants de tâches existantes du projet de la session.',
      },
      ids: {
        type: 'array',
        items: { type: 'string' },
        description:
          "Pour 'claim' et 'release' : de 1 à 100 identifiants de tâches ou d'epics du projet de la session. Un identifiant refusé annule tout l'appel.",
      },
      id: {
        type: 'string',
        description: "Identifiant de la tâche visée par 'depends', 'note', 'delete', 'done' et 'epic_result'.",
      },
      dependsOn: {
        type: 'array',
        items: { type: 'string' },
        description:
          "Pour 'depends' : toutes les tâches à terminer avant 'id', de n'importe quel projet de cette machine ; remplace la liste actuelle, [] la vide.",
      },
      text: {
        type: 'string',
        description:
          "Note ('note'), résumé de ce qui a été fait ('step_done') ou raison de l'échec ('step_fail'), ces deux derniers de 4 000 caractères au plus.",
      },
      requests: {
        type: 'array',
        description:
          "Pour 'step_done' : chaque demande prévue pour l'utilisateur dont le tour vient à la fin de la sous-tâche (liste du message de lancement).",
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Identifiant de la demande prévue.' },
            answer: { type: 'string', description: "Réponse que l'utilisateur a déjà donnée : clôt la demande." },
            text: {
              type: 'string',
              description:
                'Sinon, demande réécrite pour être lue maintenant : la demande sur la première ligne, puis où regarder, les choix possibles et ton avis.',
            },
          },
          required: ['id'],
          additionalProperties: false,
        },
      },
      status: {
        type: 'string',
        enum: [...EPIC_RESULTS],
        description:
          "Pour 'epic_result' : 'failed' (échec), 'blocked' (blocage) ou 'waiting-validation' (validation explicite attendue).",
      },
      message: {
        type: 'string',
        maxLength: MAX_EPIC_RESULT_MESSAGE,
        description: "Pour 'epic_result' : raison, de 1 à 2 000 caractères.",
      },
      title: { type: 'string', description: "Titre de l'epic, de 1 à 200 caractères." },
      description: { type: 'string', description: "Description de l'epic ; '' l'efface avec 'epic_edit'." },
    },
    required: ['action'],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handler: async (args, call) => {
    const { ctx, session } = call;
    const { action } = args;
    if (!isBacklogAction(action)) throw new McpInvalidParamsError(`Action inconnue : ${String(action)}`);
    checkBacklogArgs(args, action);
    const project = args.project === undefined ? undefined : requireTaskParamId(args.project, 'project', action);

    switch (action) {
      case 'list':
      case 'epics': {
        const tasks = listTasks(ctx, session, project);
        if (!tasks.ok) return mcpTextResult(tasks.message, true);
        const full = args.full === true;
        return opOutput(listEpics(ctx, session, project), (epics) =>
          action === 'list' ? formatTasks(tasks.value, epics, full) : formatEpics(epics, tasks.value, full),
        );
      }
      case 'projects':
        return formatProjects(listProjects(ctx, session));
      case 'add': {
        if (args.tasks === undefined) throw new McpInvalidParamsError("Paramètre 'tasks' requis pour l'action 'add'.");
        return opOutput(addTasks(ctx, session, project, { tasks: args.tasks, epic: args.epic }), (added) =>
          formatAdded(added, project ?? null),
        );
      }
      case 'epic_create': {
        const title = requireTaskParamId(args.title, 'title', action);
        const { description, taskIds } = args;
        return opOutput(
          addEpic(ctx, session, project, { title, description, taskIds }, MCP_WORDING),
          ({ id, title, tasks }) =>
            `Epic créé : ${id}  ${firstLine(title)}${tasks.length > 0 ? ` (${tasks.length} tâche(s))` : ''}`,
        );
      }
      case 'epic_add': {
        const epicId = requireTaskParamId(args.epicId, 'epicId', action);
        return opOutput(
          moveTasksToEpic(ctx, session, requireBacklogIds(args.taskIds, 'taskIds', action), epicId),
          (moved) => `${moved.length} tâche(s) rangée(s) dans l'epic ${epicId}.`,
        );
      }
      case 'epic_remove':
        return opOutput(
          moveTasksToEpic(ctx, session, requireBacklogIds(args.taskIds, 'taskIds', action), null),
          (moved) => `${moved.length} tâche(s) sortie(s) de leur epic.`,
        );
      case 'epic_edit': {
        const epicId = requireTaskParamId(args.epicId, 'epicId', action);
        const { title, description } = args;
        if (title === undefined && description === undefined) {
          throw new McpInvalidParamsError("L'action 'epic_edit' exige 'title' ou 'description'.");
        }
        return opOutput(
          editEpic(ctx, session, epicId, { title, description }),
          (epic) => `Epic ${epic.id} : ${firstLine(epic.title)}`,
        );
      }
      case 'epic_delete': {
        const epicId = requireTaskParamId(args.epicId, 'epicId', action);
        return opOutput(
          removeEpic(ctx, session, epicId),
          () => `Epic ${epicId} supprimé (ses tâches restent dans le backlog).`,
        );
      }
      case 'claim':
        return opOutput(claimTasks(ctx, session, requireBacklogIds(args.ids, 'ids', action)), formatClaimed);
      // [SPEC-PL-4] A task given back returns to the automation.
      case 'release':
        return opOutput(releaseTasks(ctx, session, requireBacklogIds(args.ids, 'ids', action)), ({ released }) =>
          [
            `${released.length} tâche(s) rendue(s) au backlog (à faire, en automatique).`,
            ...released.map(taskLine),
          ].join('\n'),
        );
      case 'depends': {
        const id = requireTaskParamId(args.id, 'id', action);
        const { dependsOn } = args;
        if (dependsOn === undefined) {
          throw new McpInvalidParamsError("Paramètre 'dependsOn' requis pour l'action 'depends' ([] : aucune).");
        }
        return opOutput(updateTaskLinks(ctx, session, id, { dependsOn }), (task) =>
          task.dependsOn.length === 0
            ? `${task.id} : plus aucune dépendance.`
            : `${task.id} : après ${task.dependsOn.join(', ')}.`,
        );
      }
      case 'note': {
        const id = requireTaskParamId(args.id, 'id', action);
        const text = requireTaskParamId(args.text, 'text', action);
        return opOutput(addNote(ctx, session, id, text), (task) => `Note ajoutée à ${taskLine(task)}`);
      }
      case 'delete': {
        const id = requireTaskParamId(args.id, 'id', action);
        const own = session.subtaskId !== null && ctx.db.getTask(id)?.sessionId === session.id;
        return opOutput(
          await removeTask(ctx, session, id),
          () =>
            `${id} supprimée.${own ? " C'était la tâche de cette session : plus rien à clore, termine ton tour." : ''}`,
        );
      }
      case 'done': {
        const id = requireTaskParamId(args.id, 'id', action);
        return opOutput(closeTask(ctx, session, id, MCP_WORDING), (task) => `${task.id} terminée.`);
      }
      case 'step_done': {
        const summary = requireTaskParamId(args.text, 'text', action);
        return opOutput(
          closeStep(ctx, session, summary, MCP_WORDING, args.requests),
          ({ remaining }) => `Sous-tâche terminée (${remaining} restante(s) dans la tâche) : termine ton tour.`,
        );
      }
      case 'step_fail': {
        const reason = requireTaskParamId(args.text, 'text', action);
        return opOutput(
          failStep(ctx, session, reason, MCP_WORDING),
          () => 'Échec de la sous-tâche signalé : termine ton tour.',
        );
      }
      case 'epic_result': {
        const id = requireTaskParamId(args.id, 'id', action);
        const { status } = args;
        if (status === undefined) {
          throw new McpInvalidParamsError("Paramètre 'status' requis pour l'action 'epic_result'.");
        }
        const message = requireTaskParamId(args.message, 'message', action);
        return opOutput(reportEpicResult(ctx, session, id, { status, message }), () => `${id} : ${String(status)}.`);
      }
    }
  },
};

const defaultRegistry = createMcpToolRegistry([
  cerebroUsageTool,
  cerebroTopicTool,
  cerebroTasksTool,
  cerebroNotifyTool,
  cerebroWatchTool,
  cerebroFindingsTool,
  cerebroBacklogTool,
]);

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
    // Checked before the body is read: an unauthenticated call never makes the server buffer up to BACKLOG_BODY_LIMIT.
    mcpApp.addHook('onRequest', async (request, reply) => {
      const checked = ctx.tokenSession(request as IdRequest, reply);
      if (!checked.ok) return checked.reply;
    });

    // Parse raw body ourselves so invalid JSON yields a JSON-RPC `-32600` response (and never breaks empty-body DELETE
    // requests with Content-Type: application/json).
    mcpApp.removeAllContentTypeParsers();
    mcpApp.addContentTypeParser('*', { parseAs: 'string' }, (_request, body, done) => {
      done(null, body);
    });

    const methodNotAllowed = async (_request: IdRequest, reply: Parameters<typeof ctx.tokenSession>[1]) =>
      error(reply.header('Allow', 'POST'), 405, 'Méthode non autorisée');

    mcpApp.get<{ Params: { id: string } }>('/api/mcp/:id', methodNotAllowed);
    mcpApp.delete<{ Params: { id: string } }>('/api/mcp/:id', methodNotAllowed);

    mcpApp.post<{ Params: { id: string } }>(
      '/api/mcp/:id',
      { bodyLimit: BACKLOG_BODY_LIMIT },
      async (request, reply) => {
        // Read again: the session may have changed or been deleted while a large body was arriving.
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
      },
    );
  });

  return registry;
}
