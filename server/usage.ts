import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Agent } from '../shared/types.ts';
import type { AgentAuth, AgentUsage, UsageWindow } from '../shared/machine.ts';
import { withoutCerebroVariables } from './agent-env.ts';
import { getAgentAvailability } from './agents.ts';
import { codexHome, listCodexRollouts } from './codex-config.ts';
import { readJsonlTail } from './jsonl.ts';
import { asRecord, errorMessage, isEnoent } from './util.ts';
import {
  claudeConfigDir,
  claudeReloginCommand,
  listClaudeAccounts,
  pickClaudeAccount,
  pickResumeClaudeAccount,
  type AccountLoad,
  type ClaudeAccount,
} from './claude-accounts.ts';
import { DATA_DIR } from './config.ts';

const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
// The endpoint is rate limited: never query it more often than this.
const CLAUDE_MIN_INTERVAL_MS = 2 * 60_000;
const CODEX_MIN_INTERVAL_MS = 30_000;
const CODEX_MAX_FILES = 30;
const CODEX_TAIL_BYTES = 512 * 1024;

const WEEKLY_LABEL = 'Semaine';
const CLAUDE_WINDOWS: readonly [key: string, label: string, minutes: number][] = [
  ['five_hour', '5 h', 300],
  ['seven_day', WEEKLY_LABEL, 10_080],
  ['seven_day_opus', 'Semaine Opus', 10_080],
  ['seven_day_sonnet', 'Semaine Sonnet', 10_080],
];

function windowLabel(minutes: number): string {
  if (minutes === 300) return '5 h';
  if (minutes === 10_080) return 'Semaine';
  if (minutes % 1_440 === 0) return `${minutes / 1_440} j`;
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${minutes} min`;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

/** A window whose reset date has passed starts over at 0 %. */
function freshen(window: UsageWindow, now: number): UsageWindow {
  if (window.resetsAt !== null && Date.parse(window.resetsAt) <= now) return { ...window, percent: 0, resetsAt: null };
  return window;
}

const execFileAsync = promisify(execFile);

/**
 * The Keychain « account » Claude Code stores its credentials under: $USER, as the CLI reads it. A CLI started without
 * USER writes a second item of the same service under « unknown », with no `claudeAiOauth` key.
 */
/** Exit status of `security find-generic-password` when no item matches (errSecItemNotFound). */
const KEYCHAIN_ITEM_NOT_FOUND = 44;

function keychainAccount(): string | null {
  const fromEnvironment = process.env.USER;
  if (fromEnvironment !== undefined && fromEnvironment !== '') return fromEnvironment;
  try {
    return userInfo().username;
  } catch {
    // No password entry for this user: the lookup falls back to the item the Keychain picks (without `-a`).
    return null;
  }
}

/**
 * Claude Code's OAuth credentials: a file on Linux, the login Keychain on macOS (service
 * "Claude Code-credentials", suffixed with a hash of CLAUDE_CONFIG_DIR when that is set).
 * [SPEC Comptes Claude] An extra account never falls back to the main account's Keychain item.
 * A service can hold several items (one per Keychain account): `security` without `-a` returns whichever it finds
 * first, which may be the one without the OAuth key. The item of the user comes first, the other one only when the
 * user has none.
 */
async function readClaudeCredentials(account: ClaudeAccount): Promise<string> {
  const customDir = account.configDir ?? process.env.CLAUDE_CONFIG_DIR;
  try {
    return readFileSync(join(claudeConfigDir(account), '.credentials.json'), 'utf8');
  } catch (cause) {
    if (process.platform !== 'darwin') throw cause;
  }
  const service = 'Claude Code-credentials';
  const hashed = (dir: string): string => `${service}-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`;
  const services =
    account.configDir !== null
      ? [hashed(account.configDir)]
      : customDir === undefined
        ? [service]
        : [hashed(customDir), service];
  const owner = keychainAccount();
  for (const name of services) {
    for (const user of owner === null ? [null] : [owner, null]) {
      try {
        const { stdout } = await execFileAsync(
          'security',
          ['find-generic-password', '-s', name, ...(user === null ? [] : ['-a', user]), '-w'],
          { timeout: 10_000 },
        );
        if (stdout.trim() !== '') return stdout;
      } catch (cause) {
        // Only « item not found » moves on to the next lookup; a locked Keychain or a timeout must not end on the other
        // item (the one without the OAuth key) nor on « not signed in ».
        if ((cause as { code?: unknown }).code !== KEYCHAIN_ITEM_NOT_FOUND)
          throw new Error(`Lecture du trousseau macOS impossible : ${errorMessage(cause)}`, { cause });
      }
    }
  }
  throw new NotSignedIn('Identifiants Claude introuvables dans le trousseau macOS');
}

/** No credentials at all: the account cannot run a session (unlike an expired access token). */
class NotSignedIn extends Error {}

function isoFromMillis(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : null;
}

function isoFromString(value: unknown): string | null {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null;
}

/** Expiry of a JWT, read from its payload without checking the signature (display only). */
function jwtExpiry(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  try {
    const payload = asRecord(JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')));
    return typeof payload?.exp === 'number' ? isoFromMillis(payload.exp * 1_000) : null;
  } catch {
    return null;
  }
}

function claudeAuth(oauth: Record<string, unknown> | null): AgentAuth {
  return {
    loginExpiresAt: isoFromMillis(oauth?.refreshTokenExpiresAt),
    accessExpiresAt: isoFromMillis(oauth?.expiresAt),
    renewedAt: null,
    error: oauth === null ? 'Pas de connexion OAuth Claude' : null,
  };
}

function readCodexAuth(): AgentAuth {
  const auth = asRecord(JSON.parse(readFileSync(join(codexHome(), 'auth.json'), 'utf8')));
  const tokens = asRecord(auth?.tokens);
  if (tokens === null) {
    const apiKey = typeof auth?.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY !== '';
    return {
      loginExpiresAt: null,
      accessExpiresAt: null,
      renewedAt: null,
      error: apiKey ? null : 'Pas de connexion Codex',
    };
  }
  return {
    loginExpiresAt: null,
    accessExpiresAt: jwtExpiry(tokens.access_token),
    renewedAt: isoFromString(auth?.last_refresh),
    error: null,
  };
}

/** ~/.grok/auth.json maps "<issuer>::<id>" to a login: take the most recently renewed one. */
function readGrokAuth(): AgentAuth {
  const auth = asRecord(JSON.parse(readFileSync(join(homedir(), '.grok', 'auth.json'), 'utf8')));
  let latest: AgentAuth | null = null;
  for (const value of Object.values(auth ?? {})) {
    const entry = asRecord(value);
    if (entry === null) continue;
    const candidate: AgentAuth = {
      loginExpiresAt: null,
      accessExpiresAt: isoFromString(entry.expires_at) ?? jwtExpiry(entry.key),
      renewedAt: isoFromString(entry.create_time),
      error: null,
    };
    if (latest === null || (candidate.renewedAt ?? '') > (latest.renewedAt ?? '')) latest = candidate;
  }
  return latest ?? { loginExpiresAt: null, accessExpiresAt: null, renewedAt: null, error: 'Pas de connexion Grok' };
}

function readAuth(read: () => AgentAuth): AgentAuth {
  try {
    return read();
  } catch (cause) {
    const missing = (cause as NodeJS.ErrnoException).code === 'ENOENT';
    return {
      loginExpiresAt: null,
      accessExpiresAt: null,
      renewedAt: null,
      error: missing ? 'Non connecté' : errorMessage(cause),
    };
  }
}

async function fetchClaude(oauth: Record<string, unknown> | null): Promise<AgentUsage> {
  const token = oauth?.accessToken;
  if (typeof token !== 'string') throw new NotSignedIn('Pas de connexion OAuth Claude');
  if (typeof oauth?.expiresAt === 'number' && oauth.expiresAt < Date.now()) {
    throw new Error('Jeton Claude expiré : lancez une session claude pour le renouveler');
  }

  const res = await fetch(CLAUDE_USAGE_URL, {
    headers: { authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) throw new NotSignedIn('Connexion Claude refusée (HTTP 401)');
  if (!res.ok) throw new Error(`API Claude : HTTP ${res.status}`);
  const windows = parseClaudeUsage(await res.json());
  return { agent: 'claude', windows, auth: null, updatedAt: new Date().toISOString(), error: null };
}

/**
 * [SPEC Comptes Claude › Jauges] Windows of the OAuth usage endpoint: the fixed keys, then one weekly window per
 * model-scoped entry of `limits` (Fable) whose model has no window yet.
 */
export function parseClaudeUsage(json: unknown): UsageWindow[] {
  const body = asRecord(json);
  const windows: UsageWindow[] = [];
  for (const [key, label, minutes] of CLAUDE_WINDOWS) {
    const entry = asRecord(body?.[key]);
    if (entry === null || typeof entry.utilization !== 'number') continue;
    windows.push({
      label,
      percent: clampPercent(entry.utilization),
      minutes,
      resetsAt: typeof entry.resets_at === 'string' ? entry.resets_at : null,
    });
  }
  for (const value of Array.isArray(body?.limits) ? body.limits : []) {
    const limit = asRecord(value);
    if (limit?.kind !== 'weekly_scoped' || typeof limit.percent !== 'number') continue;
    const model = asRecord(asRecord(limit.scope)?.model)?.display_name;
    if (typeof model !== 'string' || model === '') continue;
    const label = `Semaine ${model}`;
    if (windows.some((w) => w.label === label)) continue;
    windows.push({
      label,
      percent: clampPercent(limit.percent),
      minutes: 10_080,
      resetsAt: typeof limit.resets_at === 'string' ? limit.resets_at : null,
    });
  }
  return windows;
}

/** Runs a filesystem read, returning null when the entry vanished in the meantime (ENOENT). */
function ignoreMissing<T>(read: () => T): T | null {
  try {
    return read();
  } catch (cause) {
    if (isEnoent(cause)) return null;
    throw cause;
  }
}

// Rollouts of the most recent days, ordered by last write.
async function codexRollouts(): Promise<string[]> {
  // Codex may delete or rename a rollout while we scan: skip it rather than fail the whole read.
  const files = (await listCodexRollouts(undefined, CODEX_MAX_FILES)).flatMap((path) => {
    const mtime = ignoreMissing(() => statSync(path).mtimeMs);
    return mtime === null ? [] : [{ path, mtime }];
  });
  return files.sort((a, b) => b.mtime - a.mtime).map((f) => f.path);
}

function codexWindow(value: unknown): UsageWindow | null {
  const entry = asRecord(value);
  if (entry === null || typeof entry.used_percent !== 'number') return null;
  const minutes = typeof entry.window_minutes === 'number' ? entry.window_minutes : null;
  return {
    label: minutes === null ? 'Limite' : windowLabel(minutes),
    percent: clampPercent(entry.used_percent),
    minutes,
    resetsAt: typeof entry.resets_at === 'number' ? new Date(entry.resets_at * 1_000).toISOString() : null,
  };
}

/** Codex only reports its limits inside session rollouts: take the latest token_count event. */
export async function readCodex(): Promise<AgentUsage> {
  let latest: { timestamp: string; limits: Record<string, unknown> } | null = null;
  // Newest rollout first: the first rate_limits event found from the end is the latest one.
  for (const path of await codexRollouts()) {
    for (const record of ignoreMissing(() => readJsonlTail(path, CODEX_TAIL_BYTES, '"rate_limits"')) ?? []) {
      const event = asRecord(record);
      const limits = asRecord(asRecord(event?.payload)?.rate_limits);
      if (limits !== null && typeof event?.timestamp === 'string') {
        latest = { timestamp: event.timestamp, limits };
        break;
      }
    }
    if (latest !== null) break;
  }
  if (latest === null)
    return { agent: 'codex', windows: [], auth: null, updatedAt: null, error: 'Aucune session Codex récente' };
  const windows = [codexWindow(latest.limits.primary), codexWindow(latest.limits.secondary)].filter(
    (w): w is UsageWindow => w !== null,
  );
  return { agent: 'codex', windows, auth: null, updatedAt: latest.timestamp, error: null };
}

async function agentAvailable(agent: Agent): Promise<boolean> {
  return (await getAgentAvailability()).some((entry) => entry.agent === agent && entry.available);
}

const GEMINI_MIN_INTERVAL_MS = 2 * 60_000;
const GEMINI_WINDOWS: Readonly<Record<string, number>> = { '5h': 300, weekly: 10_080 };

/** Windows of `agy -p /usage --output-format json`: per model group, the share left of a 5-hour and a weekly limit. */
export function parseGeminiUsage(output: string): UsageWindow[] {
  const groups = asRecord(asRecord(asRecord(JSON.parse(output))?.command)?.data)?.groups;
  if (!Array.isArray(groups)) throw new Error('sortie de `agy -p /usage` illisible');
  return groups.flatMap((value) => {
    const group = asRecord(value);
    const buckets = group?.buckets;
    if (group === null || !Array.isArray(buckets)) return [];
    // « Gemini Models » → « Gemini », « Claude and GPT models » → « Claude/GPT ».
    const name = String(group.name ?? '')
      .replace(/\s+models$/i, '')
      .replace(/\s+and\s+/gi, '/');
    const windows = buckets.flatMap((item): UsageWindow[] => {
      const bucket = asRecord(item);
      if (bucket === null || typeof bucket.remaining_fraction !== 'number') return [];
      const minutes = typeof bucket.window === 'string' ? (GEMINI_WINDOWS[bucket.window] ?? null) : null;
      return [
        {
          label: `${name} ${minutes === null ? String(bucket.window ?? 'limite') : windowLabel(minutes)}`.trim(),
          percent: clampPercent((1 - bucket.remaining_fraction) * 100),
          minutes,
          resetsAt: isoFromString(bucket.reset_time),
        },
      ];
    });
    // agy lists the weekly limit first: shortest window first, as for Claude and Codex (5 h, then the week).
    return windows.sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity));
  });
}

async function readGemini(): Promise<AgentUsage> {
  // Outside any project, without Cerebro's variables: the command only reads the account's quota.
  const { stdout } = await execFileAsync('agy', ['-p', '/usage', '--output-format', 'json'], {
    cwd: tmpdir(),
    env: withoutCerebroVariables(),
    timeout: 30_000,
  });
  return {
    agent: 'gemini',
    windows: parseGeminiUsage(stdout),
    auth: null,
    updatedAt: new Date().toISOString(),
    error: null,
  };
}

const GROK_USAGE: AgentUsage = {
  agent: 'grok',
  windows: [],
  auth: null,
  updatedAt: null,
  error: "Compte d'équipe xAI : aucun quota publié (même /usage dans grok n'en affiche pas)",
};

interface ClaudeAccountState {
  usage: AgentUsage;
  auth: AgentAuth | null;
  fetchedAt: number;
  pending: Promise<void> | null;
  /** false once the account proved to have no credentials. */
  signedIn: boolean;
}

/** [SPEC Comptes Claude › Choix automatique] Last figures per account, kept across restarts. */
const CLAUDE_FIGURES_FILE = join(DATA_DIR, 'claude-usage.json');

function accountKey(id: string | null): string {
  return id ?? '';
}

function readStoredFigures(): Record<string, { windows: UsageWindow[]; updatedAt: string | null }> {
  try {
    const stored = asRecord(JSON.parse(readFileSync(CLAUDE_FIGURES_FILE, 'utf8'))) ?? {};
    const figures: Record<string, { windows: UsageWindow[]; updatedAt: string | null }> = {};
    for (const [key, value] of Object.entries(stored)) {
      const entry = asRecord(value);
      if (entry === null || !Array.isArray(entry.windows)) continue;
      figures[key] = {
        windows: entry.windows as UsageWindow[],
        updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
      };
    }
    return figures;
  } catch (cause) {
    if (isEnoent(cause) || cause instanceof SyntaxError) return {};
    throw cause;
  }
}

export class UsageTracker {
  private claudeAccounts = new Map<string, ClaudeAccountState>();
  private storedFigures: Record<string, { windows: UsageWindow[]; updatedAt: string | null }> | null = null;
  private codex: AgentUsage = { agent: 'codex', windows: [], auth: null, updatedAt: null, error: 'Chargement…' };
  private codexReadAt = 0;
  private codexAuth: AgentAuth | null = null;
  private grokAuth: AgentAuth | null = null;
  private gemini: AgentUsage | null = null;
  private geminiReadAt = 0;
  private geminiPending: Promise<void> | null = null;

  private readonly figuresFile: string | null;

  /** `figuresFile` null keeps the figures in memory only (tests). */
  constructor(figuresFile: string | null = CLAUDE_FIGURES_FILE) {
    this.figuresFile = figuresFile;
  }

  private claudeState(account: ClaudeAccount): ClaudeAccountState {
    const key = accountKey(account.id);
    let state = this.claudeAccounts.get(key);
    if (state === undefined) {
      this.storedFigures ??= this.figuresFile === null ? {} : readStoredFigures();
      const stored = this.storedFigures[key];
      state = {
        usage: {
          agent: 'claude',
          windows: stored?.windows ?? [],
          auth: null,
          updatedAt: stored?.updatedAt ?? null,
          error: 'Chargement…',
        },
        auth: null,
        fetchedAt: 0,
        pending: null,
        signedIn: true,
      };
      this.claudeAccounts.set(key, state);
    }
    return state;
  }

  private storeFigures(): void {
    if (this.figuresFile === null) return;
    const figures = Object.fromEntries(
      [...this.claudeAccounts].map(([key, state]) => [
        key,
        { windows: state.usage.windows, updatedAt: state.usage.updatedAt },
      ]),
    );
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(this.figuresFile, `${JSON.stringify(figures)}\n`, { mode: 0o600 });
  }

  /** Reads each account whose figures are older than the endpoint's minimum interval. */
  async refreshClaude(now = Date.now()): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const account of listClaudeAccounts()) {
      const state = this.claudeState(account);
      if (now - state.fetchedAt >= CLAUDE_MIN_INTERVAL_MS) {
        state.fetchedAt = now;
        state.pending = readClaudeCredentials(account)
          .then(async (raw) => {
            const oauth = asRecord(asRecord(JSON.parse(raw))?.claudeAiOauth);
            state.auth = claudeAuth(oauth);
            state.signedIn = typeof oauth?.accessToken === 'string';
            state.usage = await fetchClaude(oauth);
            this.storeFigures();
          })
          .catch((cause: unknown) => {
            const signedOut = cause instanceof NotSignedIn || isEnoent(cause);
            if (signedOut) state.signedIn = false;
            // Keep the last good figures and say why they are not refreshed, with the command that signs back in.
            const reason = isEnoent(cause) ? 'Non connecté' : errorMessage(cause);
            const message = signedOut ? `${reason}. Reconnexion : ${claudeReloginCommand(account.id)}` : reason;
            state.usage = { ...state.usage, error: message };
            state.auth ??= { loginExpiresAt: null, accessExpiresAt: null, renewedAt: null, error: message };
          })
          .finally(() => {
            state.pending = null;
          });
      }
      if (state.pending !== null) pending.push(state.pending);
    }
    await Promise.all(pending);
  }

  /** [SPEC Comptes Claude › Choix automatique] Highest window of each account; null when it is not signed in. */
  claudeLoads(now = Date.now()): AccountLoad[] {
    return listClaudeAccounts().map((account) => {
      const state = this.claudeState(account);
      const windows = state.usage.windows.map((w) => freshen(w, now));
      const load = Math.max(0, ...windows.map((w) => w.percent));
      const weeklyReset = windows.find((w) => w.label === WEEKLY_LABEL)?.resetsAt ?? null;
      // A lapsed login cannot run a session: every launch would stop on its sign-in screen.
      const loginEnd = state.auth?.loginExpiresAt;
      const lapsed = loginEnd != null && Date.parse(loginEnd) <= now;
      return {
        id: account.id,
        load: state.signedIn && !lapsed ? load : null,
        weeklyResetAt: weeklyReset === null ? null : Date.parse(weeklyReset),
      };
    });
  }

  async get(): Promise<AgentUsage[]> {
    const now = Date.now();
    await this.refreshClaude(now);
    const accounts = listClaudeAccounts();
    const claude = accounts.map((account) => {
      const state = this.claudeState(account);
      return {
        ...state.usage,
        auth: state.auth,
        ...(accounts.length > 1 ? { account: { id: account.id, label: account.label } } : {}),
      };
    });

    if (now - this.codexReadAt >= CODEX_MIN_INTERVAL_MS) {
      this.codexReadAt = now;
      try {
        this.codex = await readCodex();
      } catch (cause) {
        this.codex = { ...this.codex, error: errorMessage(cause) };
      }
      this.codexAuth = readAuth(readCodexAuth);
      this.grokAuth = readAuth(readGrokAuth);
    }

    // Only where agy is installed, like the other CLIs' figures that need a local login.
    if (now - this.geminiReadAt >= GEMINI_MIN_INTERVAL_MS && (await agentAvailable('gemini'))) {
      this.geminiReadAt = now;
      this.geminiPending = readGemini()
        .then((usage) => {
          this.gemini = usage;
        })
        .catch((cause: unknown) => {
          const usage = this.gemini ?? {
            agent: 'gemini' as const,
            windows: [],
            auth: null,
            updatedAt: null,
            error: null,
          };
          this.gemini = { ...usage, error: errorMessage(cause) };
        })
        .finally(() => {
          this.geminiPending = null;
        });
    }
    if (this.geminiPending !== null) await this.geminiPending;

    const others = [
      { ...this.codex, auth: this.codexAuth },
      { ...GROK_USAGE, auth: this.grokAuth },
      ...(this.gemini === null ? [] : [{ ...this.gemini, auth: null }]),
    ];
    return [...claude, ...others].map((usage) => ({
      ...usage,
      windows: usage.windows.map((w) => freshen(w, now)),
    }));
  }
}

/** One tracker per server: the gauges and the account choice share its figures and its rate limit. */
export const usageTracker = new UsageTracker();

// [SPEC Comptes Claude › Choix automatique]
const CLAUDE_ACCOUNT_WAIT_MS = 3_000;

/** Waits at most 3 s for figures under 2 min old. */
export async function freshClaudeLoads(tracker: UsageTracker = usageTracker): Promise<AccountLoad[]> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    tracker.refreshClaude(),
    new Promise<void>((done) => {
      timer = setTimeout(done, CLAUDE_ACCOUNT_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  return tracker.claudeLoads();
}

/**
 * Account for a new Claude conversation (see `pickClaudeAccount`). `running` counts the Claude sessions in
 * progress per account, to break ties.
 */
export async function chooseClaudeAccount(
  running: ReadonlyMap<string | null, number> = new Map(),
  tracker: UsageTracker = usageTracker,
): Promise<string | null> {
  if (listClaudeAccounts().length < 2) return null;
  return pickClaudeAccount(await freshClaudeLoads(tracker), running);
}

/** [SPEC Comptes Claude › Session] Account for a resumed Claude conversation (see `pickResumeClaudeAccount`). */
export async function chooseResumeClaudeAccount(
  current: string | null,
  running: ReadonlyMap<string | null, number> = new Map(),
  tracker: UsageTracker = usageTracker,
): Promise<string | null> {
  const accounts = listClaudeAccounts();
  if (accounts.length < 2) return accounts.some((account) => account.id === current) ? current : null;
  return pickResumeClaudeAccount(current, await freshClaudeLoads(tracker), running);
}
