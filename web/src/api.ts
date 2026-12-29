import { parseAgenda, type AgendaView } from '../../shared/agenda.ts';
import {
  parseAgentUpdate,
  parseAgentUpdates,
  parseAgentUsages,
  parseClaudeAccounts,
  parseCalendarStatus,
  parseMachinesInfo,
  parsePeerNotices,
  parseProjectSlackStatus,
  parseSessionTokenUsages,
  parseSlackStatus,
  parseSlackWatchList,
  parsePipelineWatchList,
  parseTrustFoldersSettings,
  type AgentUpdate,
  type AgentUsage,
  type CalendarStatus,
  type MachinesInfo,
  type PeerNotice,
  type ProjectSlackStatus,
  type SessionTokenUsage,
  type SlackSettings,
  type SlackStatus,
  type SlackWatchList,
  type PipelineWatchList,
  type TrustFoldersSettings,
  type WatchDelivery,
} from '../../shared/machine.ts';
import {
  parseBugReportResult,
  parseBugReportTarget,
  type BugReport,
  type BugReportResult,
  type BugReportTarget,
} from '../../shared/bug-report.ts';
import { array, boolean, object, parser, string, type Parser } from '../../shared/parse.ts';
import { parseGlobalBacklog, parseGlobalEpic, parseGlobalTask, type GlobalBacklog } from '../../shared/backlog.ts';
import {
  parseCouncilRun,
  parseCouncilRunList,
  parseCouncilSettings,
  parseExtension,
  parseExtensionList,
  parsePersona,
  parsePersonaList,
  parseSession,
  type Agent,
  type ClaudeAccountInfo,
  type CouncilImage,
  type CouncilOutcome,
  type CouncilRun,
  type CouncilSettings,
  type Extension,
  type ExtensionInput,
  type Participant,
  type Persona,
  type PersonaInput,
  type Session,
  type SessionLaunchSpec,
} from '../../shared/types.ts';
import { parseMachine } from './route.ts';
import { parseWeeklyMetricsReport, type WeeklyMetricsReport } from '../../shared/weekly-metrics.ts';

const unauthorizedListeners = new Set<() => void>();
let unauthorized = false;

// Machine affichée, lue dans la route (#/m/<id>/…) à chaque appel : aucune base à synchroniser avec le rendu.
export function apiBase(): string {
  const machine = parseMachine(window.location.hash);
  return machine === null ? '' : `/m/${machine}`;
}

export function subscribeUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  if (unauthorized) listener();
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  unauthorized = true;
  for (const listener of unauthorizedListeners) listener();
}

export class ApiError extends Error {
  readonly status: number;
  /** Corps de la réponse, pour les champs qui accompagnent le message (l'identifiant d'une session existante…). */
  readonly body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

function bodyError(parsed: unknown): string | null {
  if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
    const err = (parsed as { error: unknown }).error;
    if (typeof err === 'string' && err.length > 0) return err;
  }
  return null;
}

async function request(url: string, local: boolean, init?: RequestInit): Promise<unknown> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let parsed: unknown;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = text;
    }
  }
  if (!res.ok) {
    // Un 401 relayé ne doit pas ouvrir l'écran « Token requis » de la machine locale.
    if (res.status === 401 && local) notifyUnauthorized();
    throw new ApiError(res.status, bodyError(parsed) ?? res.statusText, parsed);
  }
  return parsed;
}

function validated<T>(value: unknown, parse: Parser<T>, path: string): T {
  const result = parse(value);
  if (result === null) throw new Error(`Réponse du serveur invalide (${path})`);
  return result;
}

// Réponse brute, que l'appelant ignore ou valide avec un parseur partagé (shared/) : jamais de cast.
export async function api(path: string, init?: RequestInit): Promise<unknown> {
  const machineBase = apiBase();
  return request(`${machineBase}${path}`, machineBase === '', init);
}

/**
 * Lecture sur une machine donnée (null : celle-ci) par le relais de ce serveur, quelle que soit la machine affichée :
 * « Sur une autre machine » du Pipeline lit les autres machines pendant qu'on regarde l'une d'elles.
 */
export async function apiOnMachine(machine: string | null, path: string): Promise<unknown> {
  return request(machine === null ? path : `/m/${encodeURIComponent(machine)}${path}`, machine === null);
}

/** Construit un chemin d'API en encodant chaque valeur interpolée : apiPath`/api/sessions/${id}/kill`. */
export function apiPath(strings: TemplateStringsArray, ...params: (string | number)[]): string {
  return strings.reduce((path, part, i) => `${path}${encodeURIComponent(params[i - 1])}${part}`);
}

/** Réponse validée par un parseur partagé : une réponse hors contrat (autre machine, autre version) est une erreur. */
export async function apiParsed<T>(path: string, parse: Parser<T>, init?: RequestInit): Promise<T> {
  return validated(await api(path, init), parse, path);
}

/** Validated answer of the machine that serves the interface, whichever machine is displayed. */
async function localParsed<T>(path: string, parse: Parser<T>, init?: RequestInit): Promise<T> {
  return validated(await request(path, true, init), parse, path);
}

export function getMachines(): Promise<MachinesInfo> {
  return localParsed('/api/machines', parseMachinesInfo);
}

// [SPEC-BR-5] A report concerns the interface on screen, which the local machine serves: so do its images.
export function getBugReportTarget(): Promise<BugReportTarget> {
  return localParsed('/api/bug-reports', parseBugReportTarget);
}

export function sendBugReport(report: BugReport): Promise<BugReportResult> {
  return localParsed('/api/bug-reports', parseBugReportResult, { method: 'POST', body: JSON.stringify(report) });
}

export async function uploadLocalProjectImage(projectId: string, image: Blob): Promise<string> {
  const { path } = await localParsed(
    apiPath`/api/projects/${projectId}/attachments`,
    parseAttachment,
    imageRequest(image),
  );
  return path;
}

export function wsUrl(path: string, machineBase = apiBase()): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${machineBase}${path}`;
}

export function clipboardImage(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (const item of Array.from(data.items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  for (const file of Array.from(data.files)) {
    if (file.type.startsWith('image/')) return file;
  }
  return null;
}

// Repli quand l'événement paste n'expose pas l'image (selon navigateur et source de la copie).
export async function readClipboardImage(): Promise<Blob | null> {
  if (!navigator.clipboard?.read) return null;
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((t) => t.startsWith('image/'));
    if (type) return item.getType(type);
  }
  return null;
}

// Stocke l'image côté serveur et renvoie son chemin absolu, que l'agent sait lire.
export async function uploadImage(sessionId: string, image: Blob): Promise<string> {
  return postImage(apiPath`/api/sessions/${sessionId}/attachments`, image);
}

// Variante pour le prompt d'une nouvelle session : la session n'existe pas encore.
export async function uploadProjectImage(projectId: string, image: Blob): Promise<string> {
  return postImage(apiPath`/api/projects/${projectId}/attachments`, image);
}

// Image collée dans un council : dossier du projet, ou dossier commun des councils hors projet.
export async function uploadCouncilImage(projectId: string | null, image: Blob): Promise<string> {
  return projectId === null ? postImage('/api/council/attachments', image) : uploadProjectImage(projectId, image);
}

export function getTrustFolders(): Promise<TrustFoldersSettings> {
  return apiParsed('/api/trust-folders', parseTrustFoldersSettings);
}

export function setTrustFolders(enabled: boolean): Promise<TrustFoldersSettings> {
  return apiParsed('/api/trust-folders', parseTrustFoldersSettings, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
}

export function getSlackStatus(): Promise<SlackStatus> {
  return apiParsed('/api/slack', parseSlackStatus);
}

export function updateSlackSettings(patch: Partial<SlackSettings>): Promise<SlackStatus> {
  return apiParsed('/api/slack', parseSlackStatus, { method: 'PATCH', body: JSON.stringify(patch) });
}

// [SPEC-PW-6] Watched pipelines and Actions runs of every session.
export function getPipelineWatches(): Promise<PipelineWatchList> {
  return apiParsed('/api/pipelines/watches', parsePipelineWatchList);
}

export async function removePipelineWatch(sessionId: string, watchId: string): Promise<void> {
  await api(apiPath`/api/pipelines/watches/${sessionId}/${watchId}`, { method: 'DELETE' });
}

export function getSlackWatches(): Promise<SlackWatchList> {
  return apiParsed('/api/slack/watches', parseSlackWatchList);
}

// null: the watch follows the Slack settings again.
export async function setSlackWatchDelivery(
  sessionId: string,
  watchId: string,
  deliver: WatchDelivery[] | null,
): Promise<void> {
  await api(apiPath`/api/slack/watches/${sessionId}/${watchId}`, {
    method: 'PATCH',
    body: JSON.stringify({ deliver }),
  });
}

// A Slack link (thread, message or channel), watched for the session; asked again, the watch is renewed.
export async function addSlackWatch(sessionId: string, link: string, label?: string): Promise<void> {
  await api(apiPath`/api/slack/watches/${sessionId}`, {
    method: 'POST',
    body: JSON.stringify({ link, ...(label === undefined ? {} : { label }) }),
  });
}

// Empty label: the watch shows its channel and thread again.
export async function setSlackWatchLabel(sessionId: string, watchId: string, label: string): Promise<void> {
  await api(apiPath`/api/slack/watches/${sessionId}/${watchId}`, { method: 'PATCH', body: JSON.stringify({ label }) });
}

export async function removeSlackWatch(sessionId: string, watchId: string): Promise<void> {
  await api(apiPath`/api/slack/watches/${sessionId}/${watchId}`, { method: 'DELETE' });
}

export function getProjectSlack(projectId: string): Promise<ProjectSlackStatus> {
  return apiParsed(apiPath`/api/projects/${projectId}/slack`, parseProjectSlackStatus);
}

export function acquireProjectSlack(projectId: string): Promise<ProjectSlackStatus> {
  return apiParsed(apiPath`/api/projects/${projectId}/slack/acquire`, parseProjectSlackStatus, { method: 'POST' });
}

export function getPeerNotices(): Promise<PeerNotice[]> {
  return apiParsed('/api/peer/notices', parsePeerNotices);
}

// Rapport de review saisi à la main (JSON structuré), rattaché à la session.
export function publishFindingsReport(sessionId: string, report: unknown): Promise<unknown> {
  return api(apiPath`/api/sessions/${sessionId}/findings`, { method: 'POST', body: JSON.stringify(report) });
}

// Résultat d'une opération affiché (exécution d'epic, commande, council, commit automatique, pull) : il ne doit plus
// être notifié. Sans incidence en cas d'échec.
export function markOperationSeen(id: string): void {
  void api(apiPath`/api/operations/${id}/seen`, { method: 'POST' }).catch(() => {});
}

export async function dismissPeerNotice(id: string): Promise<void> {
  await api(apiPath`/api/peer/notices/${id}/dismiss`, { method: 'POST' });
}

// [SPEC Comptes Claude › Comptes] A machine running an earlier version has no such route: a single account.
export async function getClaudeAccounts(): Promise<ClaudeAccountInfo[]> {
  try {
    return await apiParsed('/api/claude-accounts', parseClaudeAccounts);
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return [];
    throw cause;
  }
}

export function getUsage(): Promise<AgentUsage[]> {
  return apiParsed('/api/usage', parseAgentUsages);
}

// [SPEC-AG-9] The meetings, the scheduled items and their runs of a period. A machine running an earlier version has no
// such route: null, and the screen then shows the meetings of `GET /api/calendar` alone.
export async function getAgenda(from: number, to: number): Promise<AgendaView | null> {
  try {
    return await apiParsed(`/api/agenda?from=${from}&to=${to}`, parseAgenda);
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return null;
    throw cause;
  }
}

// [SPEC: Calendrier Outlook > Route] A machine running an earlier version has no such route: no widget there.
export async function getCalendar(): Promise<CalendarStatus> {
  try {
    return await apiParsed('/api/calendar', parseCalendarStatus);
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) {
      return { enabled: false, events: [], fetchedAt: null, error: null };
    }
    throw cause;
  }
}

export function getSessionTokenUsage(): Promise<SessionTokenUsage[]> {
  return apiParsed('/api/usage/tokens', parseSessionTokenUsages);
}

export function getWeeklyMetrics(): Promise<WeeklyMetricsReport> {
  return apiParsed('/api/weekly-metrics', parseWeeklyMetricsReport);
}

export function getUpdates(): Promise<AgentUpdate[]> {
  return apiParsed('/api/updates', parseAgentUpdates);
}

export function startUpdate(agent: Agent): Promise<AgentUpdate> {
  return apiParsed(apiPath`/api/updates/${agent}`, parseAgentUpdate, { method: 'POST' });
}

export function setAutoUpdate(agent: Agent, auto: boolean): Promise<AgentUpdate> {
  return apiParsed(apiPath`/api/updates/${agent}`, parseAgentUpdate, {
    method: 'PATCH',
    body: JSON.stringify({ auto }),
  });
}

const parseAttachment = parser(object<{ path: string }>({ path: string }));
const parsePeerName = parser(object<{ name: string }>({ name: string }));

/** Nom à donner à `SendMessage` pour qu'une autre session Claude écrive à celle-ci. */
export async function getPeerName(sessionId: string): Promise<string> {
  const { name } = await apiParsed(apiPath`/api/sessions/${sessionId}/peer-name`, parsePeerName);
  return name;
}

function imageRequest(image: Blob): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': image.type }, body: image };
}

async function postImage(url: string, image: Blob): Promise<string> {
  const { path } = await apiParsed(url, parseAttachment, imageRequest(image));
  return path;
}

export async function listPersonas(): Promise<Persona[]> {
  return parsePersonaList(await api('/api/personas'));
}

export function createPersona(input: PersonaInput): Promise<Persona> {
  return apiParsed('/api/personas', parsePersona, { method: 'POST', body: JSON.stringify(input) });
}

export function updatePersona(id: string, patch: Partial<PersonaInput>): Promise<Persona> {
  return apiParsed(`/api/personas/${encodeURIComponent(id)}`, parsePersona, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deletePersona(id: string): Promise<void> {
  await api(`/api/personas/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function listExtensions(): Promise<Extension[]> {
  return parseExtensionList(await api('/api/extensions'));
}

export function createExtension(input: ExtensionInput): Promise<Extension> {
  return apiParsed('/api/extensions', parseExtension, { method: 'POST', body: JSON.stringify(input) });
}

export function updateExtension(id: string, input: ExtensionInput): Promise<Extension> {
  return apiParsed(`/api/extensions/${encodeURIComponent(id)}`, parseExtension, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function deleteExtension(id: string): Promise<void> {
  await api(`/api/extensions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getCouncilSettings(): Promise<CouncilSettings> {
  return apiParsed('/api/council/settings', parseCouncilSettings);
}

// Réglages appliqués au lancement : surcharge du projet, sinon réglages globaux (projectId null).
export function getEffectiveCouncilSettings(projectId: string | null): Promise<CouncilSettings> {
  const query = projectId === null ? '' : `?projectId=${encodeURIComponent(projectId)}`;
  return apiParsed(`/api/council/settings/effective${query}`, parseCouncilSettings);
}

export function putCouncilSettings(settings: CouncilSettings): Promise<CouncilSettings> {
  return apiParsed('/api/council/settings', parseCouncilSettings, { method: 'PUT', body: JSON.stringify(settings) });
}

export interface CouncilStartInput {
  // Rend le lancement idempotent et devient l'identifiant du run.
  requestId: string;
  projectId: string | null;
  question: string;
  context?: string;
  readProject?: boolean;
  // Recherche web et lecture de pages par les conseillers.
  webAccess?: boolean;
  // Absent : participants par défaut des réglages effectifs.
  participants?: Participant[];
  // Images jointes, désignées par « [Image #n] » dans la question ou le contexte.
  images?: CouncilImage[];
}

export function startCouncil(input: CouncilStartInput): Promise<CouncilRun> {
  return apiParsed('/api/councils', parseCouncilRun, { method: 'POST', body: JSON.stringify(input) });
}

export function getCouncil(id: string): Promise<CouncilRun> {
  return apiParsed(`/api/councils/${encodeURIComponent(id)}`, parseCouncilRun);
}

// projectId absent : tous les councils ; null : ceux lancés hors projet.
export async function listCouncils(projectId?: string | null): Promise<CouncilRun[]> {
  const query =
    projectId === undefined ? '' : `?projectId=${projectId === null ? 'none' : encodeURIComponent(projectId)}`;
  return parseCouncilRunList(await api(`/api/councils${query}`));
}

export function cancelCouncil(id: string): Promise<CouncilRun> {
  return apiParsed(`/api/councils/${encodeURIComponent(id)}/cancel`, parseCouncilRun, { method: 'POST' });
}

// Issue observée d'un council terminé ; texte vide et verdict null l'effacent.
export function recordCouncilOutcome(
  id: string,
  outcome: Pick<CouncilOutcome, 'text' | 'verdict'>,
): Promise<CouncilRun> {
  return apiParsed(apiPath`/api/councils/${id}/outcome`, parseCouncilRun, {
    method: 'PUT',
    body: JSON.stringify(outcome),
  });
}

export async function deleteCouncil(id: string): Promise<void> {
  await api(`/api/councils/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function councilImageUrl(id: string, n: number): string {
  return apiBase() + apiPath`/api/councils/${id}/images/${n}`;
}

export function councilExportUrl(id: string): string {
  return apiBase() + apiPath`/api/councils/${id}/export`;
}

// Session qui prend la suite d'un council terminé ; `projectId` sert seulement pour un council hors projet.
export function startCouncilSession(councilId: string, projectId: string, launch: SessionLaunchSpec): Promise<Session> {
  return apiParsed(apiPath`/api/councils/${councilId}/session`, parseSession, {
    method: 'POST',
    body: JSON.stringify({ projectId, launch }),
  });
}

export interface SessionTranscript {
  text: string;
  truncated: boolean;
  // false : transcript introuvable, seule la demande initiale est reprise.
  complete: boolean;
}

const parseSessionTranscript = parser(
  object<SessionTranscript>({ text: string, truncated: boolean, complete: boolean }),
);

// Conversation d'une session mise en forme pour le contexte d'un council.
export function getSessionTranscript(sessionId: string): Promise<SessionTranscript> {
  return apiParsed(apiPath`/api/sessions/${sessionId}/transcript`, parseSessionTranscript);
}

export interface SessionRequests {
  /** Newest first. */
  requests: string[];
  // false: transcript not found, only the launch prompt is known.
  complete: boolean;
}

const parseSessionRequests = parser(object<SessionRequests>({ requests: array(string), complete: boolean }));

// Requests sent to a session's agent, for the mobile « Demandes » tab. [SPEC: vue mobile, écran de session]
export function getSessionRequests(sessionId: string): Promise<SessionRequests> {
  return apiParsed(apiPath`/api/sessions/${sessionId}/requests`, parseSessionRequests);
}

// Backlog global : idées sans projet, dispatchées ensuite dans le projet choisi.
const GLOBAL_BACKLOG = '/api/global-backlog';

export function getGlobalBacklog(): Promise<GlobalBacklog> {
  return apiParsed(GLOBAL_BACKLOG, parseGlobalBacklog);
}

export async function createGlobalTask(text: string, epicId: string | null, dueDate: string | null): Promise<void> {
  await apiParsed(`${GLOBAL_BACKLOG}/tasks`, parseGlobalTask, {
    method: 'POST',
    body: JSON.stringify({ text, epicId, dueDate }),
  });
}

export async function updateGlobalTask(
  id: string,
  patch: { text?: string; epicId?: string | null; dueDate?: string | null },
): Promise<void> {
  await apiParsed(`${GLOBAL_BACKLOG}${apiPath`/tasks/${id}`}`, parseGlobalTask, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteGlobalTask(id: string): Promise<void> {
  await api(`${GLOBAL_BACKLOG}${apiPath`/tasks/${id}`}`, { method: 'DELETE' });
}

export async function createGlobalEpic(title: string, description: string, dueDate: string | null): Promise<void> {
  await apiParsed(`${GLOBAL_BACKLOG}/epics`, parseGlobalEpic, {
    method: 'POST',
    body: JSON.stringify({ title, description, dueDate }),
  });
}

export async function updateGlobalEpic(
  id: string,
  patch: { title?: string; description?: string; dueDate?: string | null },
): Promise<void> {
  await apiParsed(`${GLOBAL_BACKLOG}${apiPath`/epics/${id}`}`, parseGlobalEpic, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteGlobalEpic(id: string): Promise<void> {
  await api(`${GLOBAL_BACKLOG}${apiPath`/epics/${id}`}`, { method: 'DELETE' });
}

// Déplace la tâche ou l'epic (avec ses tâches) dans le backlog du projet ; le serveur diffuse les éléments créés.
export async function dispatchGlobalItem(kind: 'tasks' | 'epics', id: string, projectId: string): Promise<void> {
  await api(`${GLOBAL_BACKLOG}/${kind}/${encodeURIComponent(id)}/dispatch`, {
    method: 'POST',
    body: JSON.stringify({ projectId }),
  });
}

// Délégation : la tâche ou l'epic reste dans son projet, le projet cible en reçoit une copie qui pointe vers elle.
export async function delegateItem(kind: 'tasks' | 'epics', id: string, projectId: string): Promise<void> {
  await api(`/api/${kind}/${encodeURIComponent(id)}/delegate`, {
    method: 'POST',
    body: JSON.stringify({ projectId }),
  });
}

/**
 * Rattache des tâches du backlog à une session en cours : elles passent « démarrées » dans cette session,
 * deviennent ses sous-tâches et un message en prévient l'agent. Rend false si ce message n'a pas pu être tapé.
 */
const parseClaimResult = parser(object<{ notified: boolean }>({ notified: boolean }));
export async function claimTasksForSession(sessionId: string, ids: string[]): Promise<boolean> {
  const { notified } = await apiParsed(apiPath`/api/sessions/${sessionId}/claim`, parseClaimResult, {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
  return notified;
}
