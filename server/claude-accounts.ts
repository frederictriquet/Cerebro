// [SPEC Comptes Claude] Claude Code accounts: the main configuration and one CLAUDE_CONFIG_DIR per extra account.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ClaudeAccountInfo } from '../shared/types.ts';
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
}

/**
 * [SPEC Comptes Claude › Choix automatique] Least loaded signed-in account; ties go to the one running the fewest
 * Claude sessions, then to list order. Falls back to the main account when none qualifies.
 */
export function pickClaudeAccount(
  loads: readonly AccountLoad[],
  running: ReadonlyMap<string | null, number>,
): string | null {
  let best: { id: string | null; load: number; running: number } | null = null;
  for (const { id, load } of loads) {
    if (load === null) continue;
    const count = running.get(id) ?? 0;
    if (best === null || load < best.load || (load === best.load && count < best.running))
      best = { id, load, running: count };
  }
  return best?.id ?? null;
}
