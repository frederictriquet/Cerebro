// Contracts about the machine itself, read by the web UI: version and remote machines, Slack, agent usage and updates.
import {
  array,
  boolean,
  isRecord,
  literal,
  nullable,
  number,
  object,
  optional,
  parser,
  string,
  type Parser,
} from './parse.ts';
import {
  AGENTS,
  WATCH_DELIVERIES,
  WATCH_ENDED_DELIVERIES,
  type Agent,
  type ClaudeAccountInfo,
  type WatchDelivery,
  type WatchEndedDelivery,
} from './types.ts';

export interface VersionInfo {
  version: string;
  commit: string | null;
}

/** same : même version ; compatible : version différente, même majeure ; unknown : instance trop ancienne ou injoignable. */
export type Compatibility = 'same' | 'compatible' | 'incompatible' | 'unknown';
export const COMPATIBILITIES: readonly Compatibility[] = ['same', 'compatible', 'incompatible', 'unknown'];

/** Version d'une machine de remotes.json, vue lors du dernier échange. */
export interface RemoteVersionStatus {
  version: VersionInfo | null;
  compatibility: Compatibility;
  reachable: boolean;
  error: string | null;
  checkedAt: number;
}

export interface MachinesInfo {
  local: { name: string; version: VersionInfo | null };
  // status null : pas encore d'échange avec cette machine.
  remotes: { id: string; name: string; status: RemoteVersionStatus | null }[];
}

/** Prise de main Slack d'un projet présent sur plusieurs machines. */
export interface ProjectSlackStatus {
  shared: boolean;
  conflict: boolean;
  peerMachine: string | null;
  owner: 'local' | 'remote' | null;
  ownerMachine: string | null;
}

export interface PeerNotice {
  id: string;
  at: number;
  projectName: string;
  text: string;
}

// Shared with the per-project Slack settings (types.ts).
export { WATCH_DELIVERIES, WATCH_ENDED_DELIVERIES, type WatchDelivery, type WatchEndedDelivery };

// Notification preferences editable from the web UI; env variables only provide the defaults.
export interface SlackSettings {
  waiting: boolean;
  idle: boolean;
  agentMessages: boolean;
  delaySeconds: number;
  /** Delivery of watched messages while the session runs (never empty). */
  watchDeliveryLive: WatchDelivery[];
  /** Delivery once the session has ended; empty drops the message. */
  watchDeliveryEnded: WatchEndedDelivery[];
  /** Minimum seconds between two reads of the same watch. */
  watchIntervalSec: number;
  /** Lifetime of a watch, renewed each time it is added again. */
  watchTtlDays: number;
  /** Also deliver the user's own messages (those their sessions post through the connector). */
  watchIncludeSelf: boolean;
  /** A session posting to Slack watches that thread on its own. */
  watchAutoOnPost: boolean;
}

// enabled: bot token set (alerts, DM); watchEnabled: user token set (watched threads and channels).
export type SlackStatus = { enabled: boolean; watchEnabled: boolean } & SlackSettings;

/** A Slack thread, or the top level of a channel (threadTs null), watched for a session. */
export interface SlackWatchInfo {
  id: string;
  sessionId: string;
  channel: string;
  threadTs: string | null;
  /** Slack timestamp of the latest message already read. */
  lastTs: string;
  createdAt: number;
  expiresAt: number;
  /** Replaces the delivery settings for this watch. */
  deliver?: WatchDelivery[];
  label?: string;
}

/** [SPEC-PW-6] A pipeline or Actions run watched for a session (`cerebro-pipeline-watch`), as shown by the web UI. */
export interface PipelineWatchInfo {
  id: string;
  sessionId: string;
  /** URL given to `cerebro-pipeline-watch add`. */
  url: string;
  /** Page of the pipeline or run being followed, when there is exactly one; null otherwise. */
  link: string | null;
  label?: string;
  provider: 'gitlab' | 'github';
  project: string;
  kind: 'pipeline' | 'merge_request' | 'run' | 'pull_request';
  number: number;
  /** Last state read by the server (« pipeline #12 : en cours »), null before the first read. */
  state: string | null;
  /** Consecutive failed reads, with the last error. */
  failures: number;
  lastError: string | null;
  createdAt: number;
  expiresAt: number;
  /** [SPEC-UI-8] Start of the pipeline or run followed, when there is exactly one; absent on an older machine. */
  startedAt?: number;
}

/** [SPEC-UI-8] How a watch ended: `expired` when the server stopped following it after 24 h without an end. */
export type PipelineOutcome = 'success' | 'failure' | 'other' | 'expired';

/** Delivery of the end message to the session: `pending` while it waits to be typed or sent. */
export interface PipelineDeliveryInfo {
  status: 'pending' | 'done' | 'lost';
  /** When it was typed in the session or accepted by Slack; only with `done`. */
  at?: number;
}

export interface PipelineFailedJob {
  name: string;
  stage: string | null;
  url: string;
}

/** [SPEC-UI-8] A watch that came to its end, kept 48 h by the server (`finished` of `pipeline-watches.json`). */
export interface FinishedPipelineWatchInfo {
  id: string;
  sessionId: string;
  url: string;
  link: string | null;
  label?: string;
  provider: PipelineWatchInfo['provider'];
  project: string;
  kind: PipelineWatchInfo['kind'];
  number: number;
  /** Final state in words (« pipeline #12 : échec »); the last state read when the watch expired. */
  state: string | null;
  outcome: PipelineOutcome;
  createdAt: number;
  endedAt: number;
  /** Read at the end; null when the provider gave none. */
  durationMs: number | null;
  failedJobs: PipelineFailedJob[];
  delivery: PipelineDeliveryInfo;
}

export interface PipelineWatchList {
  watches: PipelineWatchInfo[];
  /** [SPEC-UI-8] Absent on an older machine: the « Terminées » block is then not shown. */
  finished?: FinishedPipelineWatchInfo[];
}

/** Watches of every session; enabled is false without the user token. */
export interface SlackWatchList {
  enabled: boolean;
  /** Delivery of a watch without its own while its session runs (`watchDeliveryLive`). */
  defaultDeliver: WatchDelivery[];
  /** The bot token is set: the dm and notify modes can post. */
  botEnabled: boolean;
  watches: SlackWatchInfo[];
}

export interface UsageWindow {
  label: string;
  /** 0-100 */
  percent: number;
  /** Window length, to show how much of it has elapsed. */
  minutes: number | null;
  /** ISO date, null when unknown. */
  resetsAt: string | null;
}

/** When the CLI's login lapses, read from its credentials file (no token leaves the server). */
export interface AgentAuth {
  /** Date a new login will be required (ISO), when the CLI records it: only Claude does. */
  loginExpiresAt: string | null;
  /** Access token expiry (ISO): the CLI renews it by itself the next time it runs. */
  accessExpiresAt: string | null;
  /** Last login or token renewal (ISO), when known. */
  renewedAt: string | null;
  error: string | null;
}

export interface AgentUsage {
  agent: Agent;
  /** [SPEC Comptes Claude › Jauges] Claude only, when several accounts exist. */
  account?: ClaudeAccountInfo;
  windows: UsageWindow[];
  auth: AgentAuth | null;
  /** When the figures were measured (ISO); for Codex, the last time it ran. */
  updatedAt: string | null;
  error: string | null;
}

/**
 * [SPEC-AG-1] What the window of a read reached beyond its fetch time on a machine from before the agenda lot: 48 h.
 * Such a machine sends no `windowEnd`: the interface takes this limit instead.
 */
export const LEGACY_CALENDAR_WINDOW_AFTER_MS = 48 * 3_600_000;

/** [SPEC: Calendrier Outlook > Route] One occurrence of the published calendar: title, times and place. */
export interface CalendarEvent {
  title: string;
  /** Epoch milliseconds. */
  start: number;
  end: number;
  /** [SPEC-AG-1] `LOCATION` of the event (« salle Ada », « Teams »); absent when it has none, and from an older machine. */
  location?: string;
}

/**
 * [SPEC-AG-1] An event of 24 hours or more is not a meeting but a span (a leave, an absence, a trip): the Agenda draws
 * it as a band above the grid, and it is counted neither with the meetings, nor in the silence during meetings, nor in
 * the reminders, nor in the chip of the top bar.
 */
export const SPAN_MIN_MS = 24 * 3_600_000;

export const isSpan = (event: Pick<CalendarEvent, 'start' | 'end'>): boolean => event.end - event.start >= SPAN_MIN_MS;

/** The meetings and the spans of a list of events, each in the order of the list. */
export function splitEvents(events: readonly CalendarEvent[]): { meetings: CalendarEvent[]; spans: CalendarEvent[] } {
  return { meetings: events.filter((event) => !isSpan(event)), spans: events.filter(isSpan) };
}

export interface CalendarStatus {
  /** CEREBRO_CALENDAR_ICS_URL is set on this machine. */
  enabled: boolean;
  /** The meetings (less than 24 hours long) not yet ended, sorted by start. */
  events: CalendarEvent[];
  /** [SPEC-AG-1] The spans not yet ended, sorted by start. Absent from an older machine, which has them among `events`. */
  spans?: CalendarEvent[];
  /** Last successful read (epoch ms). */
  fetchedAt: number | null;
  /**
   * [SPEC-AG-1] End of the window of that read (epoch ms, excluded). Null before the first successful read; absent from
   * a machine that reads 48 h ahead (`LEGACY_CALENDAR_WINDOW_AFTER_MS`).
   */
  windowEnd?: number | null;
  /** [SPEC-AG-4] Minutes before a meeting at which it is announced; absent from a machine that always says 5. */
  reminderMinutes?: number;
  /** Last read failed: events are those of the last successful read. */
  error: string | null;
}

export interface TokenCounts {
  /** All input, including cache reads and writes. Cache fields are subsets. */
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
}

export interface SessionTokenUsage {
  sessionId: string;
  tokens: TokenCounts | null;
  /** Global Grok logs can rotate independently of session history. */
  partial: boolean;
}

export interface AgentUpdate {
  agent: Agent;
  installed: string | null;
  latest: string | null;
  available: boolean;
  auto: boolean;
  updating: boolean;
  /** Last check (ISO). */
  checkedAt: string | null;
  /** Outcome of the last `<cli> update`, kept until the next one. */
  lastRun: { at: string; ok: boolean; output: string } | null;
  error: string | null;
}

/** Sub-folders of a folder of the machine, to pick a project path. */
export interface DirListing {
  path: string;
  parent: string | null;
  home: string;
  dirs: string[];
}

const MACHINE_ID = /^[a-z0-9-]{1,32}$/;

function parseVersionInfo(value: unknown): VersionInfo | null {
  if (!isRecord(value) || typeof value.version !== 'string') return null;
  return { version: value.version, commit: typeof value.commit === 'string' ? value.commit : null };
}

function parseRemoteVersionStatus(value: unknown): RemoteVersionStatus | null {
  if (!isRecord(value)) return null;
  const compatibility = COMPATIBILITIES.find((candidate) => candidate === value.compatibility);
  if (compatibility === undefined || typeof value.checkedAt !== 'number') return null;
  return {
    version: parseVersionInfo(value.version),
    compatibility,
    reachable: value.reachable === true,
    error: typeof value.error === 'string' ? value.error : null,
    checkedAt: value.checkedAt,
  };
}

// Instances antérieures : version et statut inconnus ; machines mal nommées ignorées.
export const parseMachinesInfo: Parser<MachinesInfo> = (value) => {
  if (
    !isRecord(value) ||
    !isRecord(value.local) ||
    typeof value.local.name !== 'string' ||
    !Array.isArray(value.remotes)
  )
    return null;
  const remotes: MachinesInfo['remotes'] = [];
  for (const remote of value.remotes) {
    if (!isRecord(remote) || typeof remote.id !== 'string' || typeof remote.name !== 'string') continue;
    if (remote.id === 'local' || !MACHINE_ID.test(remote.id)) continue;
    remotes.push({ id: remote.id, name: remote.name, status: parseRemoteVersionStatus(remote.status) });
  }
  return { local: { name: value.local.name, version: parseVersionInfo(value.local.version) }, remotes };
};

const agent = literal(...AGENTS);
const nullableString = nullable(string);

export const parseSlackStatus = parser(
  object<SlackStatus>({
    enabled: boolean,
    watchEnabled: boolean,
    waiting: boolean,
    idle: boolean,
    agentMessages: boolean,
    delaySeconds: number,
    watchDeliveryLive: array(literal(...WATCH_DELIVERIES)),
    watchDeliveryEnded: array(literal(...WATCH_ENDED_DELIVERIES)),
    watchIntervalSec: number,
    watchTtlDays: number,
    watchIncludeSelf: boolean,
    watchAutoOnPost: boolean,
  }),
);
export const parseSlackWatchList = parser(
  object<SlackWatchList>({
    enabled: boolean,
    defaultDeliver: array(literal(...WATCH_DELIVERIES)),
    botEnabled: boolean,
    watches: array(
      object<SlackWatchInfo>({
        id: string,
        sessionId: string,
        channel: string,
        threadTs: nullable(string),
        lastTs: string,
        createdAt: number,
        expiresAt: number,
        deliver: optional(array(literal(...WATCH_DELIVERIES))),
        label: optional(string),
      }),
    ),
  }),
);
export const parsePipelineWatchList = parser(
  object<PipelineWatchList>({
    watches: array(
      object<PipelineWatchInfo>({
        id: string,
        sessionId: string,
        url: string,
        link: nullableString,
        label: optional(string),
        provider: literal('gitlab', 'github'),
        project: string,
        kind: literal('pipeline', 'merge_request', 'run', 'pull_request'),
        number: number,
        state: nullableString,
        failures: number,
        lastError: nullableString,
        createdAt: number,
        expiresAt: number,
        startedAt: optional(number),
      }),
    ),
    finished: optional(
      array(
        object<FinishedPipelineWatchInfo>({
          id: string,
          sessionId: string,
          url: string,
          link: nullableString,
          label: optional(string),
          provider: literal('gitlab', 'github'),
          project: string,
          kind: literal('pipeline', 'merge_request', 'run', 'pull_request'),
          number: number,
          state: nullableString,
          outcome: literal('success', 'failure', 'other', 'expired'),
          createdAt: number,
          endedAt: number,
          durationMs: nullable(number),
          failedJobs: array(object<PipelineFailedJob>({ name: string, stage: nullableString, url: string })),
          delivery: object<PipelineDeliveryInfo>({
            status: literal('pending', 'done', 'lost'),
            at: optional(number),
          }),
        }),
      ),
    ),
  }),
);
/** Réglage global « advisor » : modèle passé à `claude --advisor` pour toutes les sessions Claude, null si désactivé. */
export interface AdvisorSettings {
  model: string | null;
}

// Nom de modèle valide : jamais une option (pas de tiret initial), ni espace ni caractère de contrôle.
const ADVISOR_MODEL_PATTERN = /^[A-Za-z0-9][\w.:/[\]-]*$/;

/** Modèle d'advisor normalisé : texte vide ou null = désactivé ; undefined si la valeur est invalide. */
export function normalizeAdvisorModel(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const model = value.trim();
  if (model === '') return null;
  return model.length <= 100 && ADVISOR_MODEL_PATTERN.test(model) ? model : undefined;
}

export const parseAdvisorSettings = parser(object<AdvisorSettings>({ model: nullable(string) }));

/** Réglage global d'approbation automatique des dossiers de session au lancement ou à la reprise. */
export interface TrustFoldersSettings {
  enabled: boolean;
}

export const parseTrustFoldersSettings = parser(object<TrustFoldersSettings>({ enabled: boolean }));

export const parseProjectSlackStatus = parser(
  object<ProjectSlackStatus>({
    shared: boolean,
    conflict: boolean,
    peerMachine: nullableString,
    owner: nullable(literal('local', 'remote')),
    ownerMachine: nullableString,
  }),
);
export const parsePeerNotices = parser(
  array(object<PeerNotice>({ id: string, at: number, projectName: string, text: string })),
);

/** [SPEC Comptes Claude › Comptes] GET /api/claude-accounts */
export const parseClaudeAccounts = parser(array(object<ClaudeAccountInfo>({ id: nullableString, label: string })));

export const parseAgentUsages = parser(
  array(
    object<AgentUsage>({
      agent,
      account: optional(object<ClaudeAccountInfo>({ id: nullableString, label: string })),
      windows: array(
        object<UsageWindow>({ label: string, percent: number, minutes: nullable(number), resetsAt: nullableString }),
      ),
      auth: nullable(
        object<AgentAuth>({
          loginExpiresAt: nullableString,
          accessExpiresAt: nullableString,
          renewedAt: nullableString,
          error: nullableString,
        }),
      ),
      updatedAt: nullableString,
      error: nullableString,
    }),
  ),
);

export const calendarEventSchema = object<CalendarEvent>({
  title: string,
  start: number,
  end: number,
  location: optional(string),
});

const parseCalendarStatusOnTheWire = parser(
  object<CalendarStatus>({
    enabled: boolean,
    events: array(calendarEventSchema),
    spans: optional(array(calendarEventSchema)),
    fetchedAt: nullable(number),
    windowEnd: optional(nullable(number)),
    reminderMinutes: optional(number),
    error: nullableString,
  }),
);

/**
 * The status of a calendar as the interface uses it: the meetings in `events`, the spans in `spans`, whatever the
 * machine sent. An older machine puts its spans among its events: they are taken out again here.
 */
export const parseCalendarStatus: Parser<CalendarStatus> = (value) => {
  const status = parseCalendarStatusOnTheWire(value);
  if (status === null) return null;
  const { meetings, spans } = splitEvents(status.events);
  return { ...status, events: meetings, spans: [...(status.spans ?? []), ...spans].sort(byStart) };
};
const byStart = (a: CalendarEvent, b: CalendarEvent): number => a.start - b.start || a.end - b.end;

export const parseSessionTokenUsages = parser(
  array(
    object<SessionTokenUsage>({
      sessionId: string,
      tokens: nullable(
        object<TokenCounts>({
          inputTokens: number,
          outputTokens: number,
          cachedInputTokens: number,
          cacheWriteInputTokens: number,
        }),
      ),
      partial: boolean,
    }),
  ),
);

const agentUpdate = object<AgentUpdate>({
  agent,
  installed: nullableString,
  latest: nullableString,
  available: boolean,
  auto: boolean,
  updating: boolean,
  checkedAt: nullableString,
  lastRun: nullable(object<NonNullable<AgentUpdate['lastRun']>>({ at: string, ok: boolean, output: string })),
  error: nullableString,
});
export const parseAgentUpdate = parser(agentUpdate);
export const parseAgentUpdates = parser(array(agentUpdate));

export const parseDirListing = parser(
  object<DirListing>({ path: string, parent: nullableString, home: string, dirs: array(string) }),
);
