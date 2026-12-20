import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEnoent } from './util.ts';

// The constants below are read from process.env when this module is evaluated, so the optional
// secrets file (e.g. Slack token, kept out of the shell profile and the repo) is loaded first.
// Nothing is written to disk on import: the server creates its directories with ensureDataDirs().
const ENV_FILE = join(process.env.CEREBRO_DATA_DIR ?? join(homedir(), '.cerebro'), 'env');
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const HOST = process.env.CEREBRO_HOST ?? '127.0.0.1';
export const DEFAULT_PORT = 4317;

// Strict: Number() would turn '', '12abc' or '4317.5' into 0/NaN/a float and listen() would then pick a random port or fail obscurely.
export function parsePort(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT;
  const port = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`CEREBRO_PORT invalide : « ${value} » (entier entre 1 et 65535 attendu)`);
  }
  return port;
}

export const PORT = (() => {
  try {
    return parsePort(process.env.CEREBRO_PORT);
  } catch (caught) {
    console.error(`[config] ${(caught as Error).message}`);
    process.exit(1);
  }
})();
export const BIND_TOKEN = process.env.CEREBRO_BIND_TOKEN;
export const KILL_ON_EXIT = process.env.CEREBRO_KILL_ON_EXIT === '1';
export const DATA_DIR = process.env.CEREBRO_DATA_DIR ?? join(homedir(), '.cerebro');
export const MACHINE_NAME = process.env.CEREBRO_MACHINE_NAME ?? hostname();
export const LOG_DIR = join(DATA_DIR, 'logs');
export const SESSIONS_DIR = join(DATA_DIR, 'sessions');
export const ATTACHMENTS_DIR = join(DATA_DIR, 'attachments');
export const REMOTES_FILE = join(DATA_DIR, 'remotes.json');
export const HOOK_SCRIPT = join(ROOT, 'bin', 'cerebro-hook.mjs');
export const SLACK_TOKEN = process.env.CEREBRO_SLACK_TOKEN;
export const SLACK_USER = process.env.CEREBRO_SLACK_USER;
// User token (xoxp), read-only: watched threads and channels are read as the user, DMs and private channels included.
// Optional: without it, watches are disabled and their routes answer SLACK_WATCH_UNCONFIGURED.
export const SLACK_USER_TOKEN = process.env.CEREBRO_SLACK_USER_TOKEN?.trim() || undefined;
export const SLACK_WATCH_ENABLED = SLACK_USER_TOKEN !== undefined;
export const SLACK_WATCH_UNCONFIGURED = 'Surveillance Slack non configurée (CEREBRO_SLACK_USER_TOKEN)';
// Overridable for tests against a fake Slack API.
export const SLACK_API_URL = process.env.CEREBRO_SLACK_API_URL ?? 'https://slack.com/api';
// Published Outlook calendar (ICS link, secret): shown in the next-meeting chip of the top bar. Optional.
export const CALENDAR_ICS_URL = process.env.CEREBRO_CALENDAR_ICS_URL?.trim() || undefined;
export const SLACK_ALERTS = process.env.CEREBRO_SLACK_ALERTS ?? 'all';
export const SLACK_DELAY_MS = Number(process.env.CEREBRO_SLACK_DELAY ?? 30) * 1_000;
// Beyond this, setTimeout overflows and fires at once.
const MAX_TIMEOUT_SECONDS = Math.floor(2 ** 31 / 1_000) - 1;

/**
 * Reads a duration in seconds from `name`. Anything but a finite, strictly positive number within
 * setTimeout's range (empty, `1m`, `0`…) would fire the timer at once: the default is kept and the variable named.
 */
export function timeoutSeconds(name: string, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[name];
  if (raw === undefined) return fallback;
  const value = raw.trim() === '' ? Number.NaN : Number(raw);
  if (Number.isFinite(value) && value > 0 && value <= MAX_TIMEOUT_SECONDS) return value;
  console.warn(
    `[config] ${name}=${JSON.stringify(raw)} invalide (nombre de secondes > 0 et ≤ ${MAX_TIMEOUT_SECONDS} attendu) : valeur par défaut ${fallback} s utilisée`,
  );
  return fallback;
}

// Seconds before a Git process (and its hooks) is killed: reads stay short, merges, commits and pushes may run hooks.
export const GIT_TIMEOUTS_MS = {
  read: timeoutSeconds('CEREBRO_GIT_TIMEOUT_READ', 60) * 1_000,
  write: timeoutSeconds('CEREBRO_GIT_TIMEOUT_WRITE', 600) * 1_000,
  network: timeoutSeconds('CEREBRO_GIT_TIMEOUT_NETWORK', 600) * 1_000,
};
export const SLACK_ENABLED = SLACK_TOKEN !== undefined && SLACK_USER !== undefined;
export const PUBLIC_URL = process.env.CEREBRO_PUBLIC_URL ?? `http://${HOST}:${PORT}`;
// URL used by hook scripts (always local, even when the UI is exposed elsewhere).
export const INTERNAL_URL = `http://127.0.0.1:${PORT}`;

export interface RemoteMachine {
  id: string;
  name: string;
  url: string;
  token?: string;
}

const REMOTE_ID = /^[a-z0-9-]{1,32}$/;

export function loadRemotes(): RemoteMachine[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(REMOTES_FILE, 'utf8')) as unknown;
  } catch (caught) {
    if (isEnoent(caught)) return [];
    console.warn(`[remotes] Impossible de lire ${REMOTES_FILE}:`, caught instanceof Error ? caught.message : caught);
    return [];
  }
  if (!Array.isArray(parsed)) {
    console.warn(`[remotes] ${REMOTES_FILE} doit contenir un tableau`);
    return [];
  }

  const remotes: RemoteMachine[] = [];
  const ids = new Set<string>();
  for (const [index, value] of parsed.entries()) {
    const warn = (reason: string): void => console.warn(`[remotes] Entrée ${index + 1} ignorée: ${reason}`);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      warn('objet attendu');
      continue;
    }
    const record = value as Record<string, unknown>;
    if (typeof record.id !== 'string' || !REMOTE_ID.test(record.id) || record.id === 'local') {
      warn('id invalide');
      continue;
    }
    if (ids.has(record.id)) {
      warn(`id dupliqué: ${record.id}`);
      continue;
    }
    if (record.name !== undefined && typeof record.name !== 'string') {
      warn('name invalide');
      continue;
    }
    if (record.token !== undefined && typeof record.token !== 'string') {
      warn('token invalide');
      continue;
    }
    if (typeof record.url !== 'string') {
      warn('url invalide');
      continue;
    }
    let url: URL;
    try {
      url = new URL(record.url);
    } catch {
      warn('url invalide');
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      warn('url non HTTP(S)');
      continue;
    }

    ids.add(record.id);
    remotes.push({
      id: record.id,
      name: record.name ?? record.id,
      url: url.toString().replace(/\/$/, ''),
      ...(record.token === undefined ? {} : { token: record.token }),
    });
  }
  return remotes;
}

export const HOOK_LOG = join(DATA_DIR, 'hooks.jsonl');

/** Creates DATA_DIR and its log and session directories (sockets, configs: owner only). */
export function ensureDataDirs(): void {
  mkdirSync(LOG_DIR, { recursive: true });
  mkdirSync(SESSIONS_DIR, { recursive: true, mode: 0o700 });
  chmodSync(SESSIONS_DIR, 0o700);
}
