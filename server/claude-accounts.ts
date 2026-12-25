// [SPEC Comptes Claude] Claude Code accounts: the main configuration and one CLAUDE_CONFIG_DIR per extra account.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ClaudeAccountInfo, Session } from '../shared/types.ts';
import { asRecord, isEnoent } from './util.ts';

export interface ClaudeAccount extends ClaudeAccountInfo {
  /** CLAUDE_CONFIG_DIR given to the CLI; null for the main account (the server's own environment applies). */
  configDir: string | null;
}

const ACCOUNT_NAME = /^[a-z0-9][a-z0-9-]*$/;

export function claudeAccountsRoot(): string {
  return process.env.CEREBRO_CLAUDE_ACCOUNTS_DIR ?? join(homedir(), '.claude-accounts');
}

/** Directory holding the account's credentials (Linux) and settings. */
export function claudeConfigDir(account: ClaudeAccount): string {
  return account.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
}

/** The account's .claude.json: folder trust, onboarding and the signed-in account. */
export function claudeStateFile(account: ClaudeAccount | null = null): string {
  if (account?.configDir) return join(account.configDir, '.claude.json');
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  return configDir ? join(configDir, '.claude.json') : join(homedir(), '.claude.json');
}

function signedInEmail(stateFile: string): string | null {
  try {
    const email = asRecord(asRecord(JSON.parse(readFileSync(stateFile, 'utf8')))?.oauthAccount)?.emailAddress;
    return typeof email === 'string' && email !== '' ? email : null;
  } catch (cause) {
    if (isEnoent(cause) || cause instanceof SyntaxError) return null;
    throw cause;
  }
}

function extraAccountNames(): string[] {
  try {
    return readdirSync(claudeAccountsRoot())
      .filter((name) => ACCOUNT_NAME.test(name) && statSync(join(claudeAccountsRoot(), name)).isDirectory())
      .sort();
  } catch (cause) {
    if (isEnoent(cause)) return [];
    throw cause;
  }
}

/** Main account first, then the extra accounts by name. */
export function listClaudeAccounts(): ClaudeAccount[] {
  const main: ClaudeAccount = { id: null, label: '', configDir: null };
  const accounts = [
    main,
    ...extraAccountNames().map((name) => ({ id: name, label: '', configDir: join(claudeAccountsRoot(), name) })),
  ];
  return accounts.map((account) => ({
    ...account,
    label: signedInEmail(claudeStateFile(account)) ?? account.id ?? 'principal',
  }));
}

/** [SPEC Comptes Claude] The name the usage bar gives an account: « claude », « claude 2 »… in the order of the list. */
export function claudeAccountName(id: string | null): string {
  const rank = listClaudeAccounts().findIndex((account) => account.id === id);
  return rank > 0 ? `claude ${rank + 1}` : 'claude';
}

/** The account a session runs under; throws when an extra account's directory is gone. */
export function requireClaudeAccount(id: string | null): ClaudeAccount {
  if (id === null) return listClaudeAccounts()[0]!;
  const account = listClaudeAccounts().find((candidate) => candidate.id === id);
  if (account === undefined || !existsSync(account.configDir ?? ''))
    throw new Error(`Compte Claude « ${id} » introuvable dans ${claudeAccountsRoot()}`);
  return account;
}

/** Variables that point the CLI at the account. */
export function claudeAccountEnv(account: ClaudeAccount): Record<string, string> {
  return account.configDir === null ? {} : { CLAUDE_CONFIG_DIR: account.configDir };
}

export interface AccountLoad {
  id: string | null;
  /** Highest window percent; null when the account is not signed in. */
  load: number | null;
  /** Next reset of the account-wide weekly window (epoch ms); null when unknown. */
  weeklyResetAt?: number | null;
}

/** [SPEC Comptes Claude › Choix automatique] At or above this load, an account is only used when none is below it. */
export const ACCOUNT_SATURATION_PERCENT = 90;

const HOUR_MS = 3_600_000;

/** Claude sessions in progress per account, to break the ties of the automatic choice. */
export function runningClaudeSessions(sessions: readonly Session[]): Map<string | null, number> {
  const running = new Map<string | null, number>();
  for (const session of sessions)
    if (session.agent === 'claude' && session.status !== 'exited')
      running.set(session.claudeAccount, (running.get(session.claudeAccount) ?? 0) + 1);
  return running;
}

/**
 * [SPEC Comptes Claude › Choix automatique] Among signed-in accounts under the saturation threshold, the one whose
 * weekly window resets first (to the hour; unknown last), since weekly quota left at its reset is lost; then the least
 * loaded, the one running the fewest Claude sessions, list order. Without any account under the threshold, the least
 * loaded. Falls back to the main account when none is signed in.
 */
export function pickClaudeAccount(
  loads: readonly AccountLoad[],
  running: ReadonlyMap<string | null, number>,
): string | null {
  const signedIn = loads.flatMap(({ id, load, weeklyResetAt }, order) =>
    load === null
      ? []
      : [
          {
            id,
            load,
            order,
            running: running.get(id) ?? 0,
            resetHour: weeklyResetAt == null ? Infinity : Math.floor(weeklyResetAt / HOUR_MS),
          },
        ],
  );
  const room = signedIn.filter((account) => account.load < ACCOUNT_SATURATION_PERCENT);
  const candidates = room.length > 0 ? room : signedIn;
  candidates.sort(
    (a, b) =>
      (room.length > 0 && a.resetHour !== b.resetHour ? a.resetHour - b.resetHour : 0) ||
      a.load - b.load ||
      a.running - b.running ||
      a.order - b.order,
  );
  return candidates[0]?.id ?? null;
}

/**
 * [SPEC Comptes Claude › Session] Account for a resumed conversation: its own while signed in and under the
 * saturation threshold (another account loses the prompt cache), otherwise the automatic choice.
 */
export function pickResumeClaudeAccount(
  current: string | null,
  loads: readonly AccountLoad[],
  running: ReadonlyMap<string | null, number>,
): string | null {
  const own = loads.find((account) => account.id === current);
  if (own?.load != null && own.load < ACCOUNT_SATURATION_PERCENT) return current;
  return pickClaudeAccount(loads, running);
}

/** [SPEC Comptes Claude › Jauges] Command that signs an account in again. */
export function claudeReloginCommand(id: string | null): string {
  return id === null ? 'claude auth login' : `node scripts/claude-account.mjs ${id} --login`;
}
