import type { AgentUsage } from '../../shared/machine.ts';
import type { ClaudeAccountInfo } from '../../shared/types.ts';

/** [SPEC-UI-10] From this load, in percent, an account counts as full: its load shows in the alert color. */
export const SATURATED_LOAD = 100;

/** One button of the « Compte Claude » choice. */
export interface AccountChoice {
  value: string;
  /** « atelier · 61 % », or the name alone when no quota is known: what a screen reader and a test read. */
  label: string;
  name: string;
  /** Rounded percent, as shown; null when unknown. */
  load: number | null;
  saturated: boolean;
  title: string;
}

const AUTO_CHOICE: AccountChoice = {
  value: 'auto',
  label: 'Auto',
  name: 'Auto',
  load: null,
  saturated: false,
  title: 'Le compte le moins chargé (quotas 5 h et semaine)',
};

/** The usage entry of one Claude account: the entries carry their account only when there are several. */
function entryOf(usage: readonly AgentUsage[] | null, account: ClaudeAccountInfo): AgentUsage | undefined {
  return usage?.find((item) => item.agent === 'claude' && item.account !== undefined && item.account.id === account.id);
}

/**
 * Load of an account as the automatic choice weighs it: the highest of its windows, in percent, a window whose reset
 * date has passed counting 0. Null when no window is known.
 */
export function claudeAccountLoad(
  usage: readonly AgentUsage[] | null,
  account: ClaudeAccountInfo,
  now: number,
): number | null {
  const entry = entryOf(usage, account);
  if (entry === undefined || entry.windows.length === 0) return null;
  const percents = entry.windows.map((window) =>
    window.resetsAt !== null && Date.parse(window.resetsAt) <= now ? 0 : window.percent,
  );
  return Math.round(Math.max(...percents));
}

/**
 * [SPEC-UI-10] « Auto » and each account with its load, so the account is chosen knowing which one has room. The title
 * says why a load is missing (account signed out, quota unreadable).
 */
export function claudeAccountChoices(
  accounts: readonly ClaudeAccountInfo[],
  usage: readonly AgentUsage[] | null,
  now: number,
): AccountChoice[] {
  return [
    AUTO_CHOICE,
    ...accounts.map((account) => {
      const load = claudeAccountLoad(usage, account, now);
      const name = account.label.split('@')[0] ?? account.label;
      const error = entryOf(usage, account)?.error ?? null;
      const saturated = load !== null && load >= SATURATED_LOAD;
      return {
        value: account.id ?? 'main',
        label: load === null ? name : `${name} · ${load} %`,
        name,
        load,
        saturated,
        title: [
          account.id === null ? `${account.label} (compte principal)` : account.label,
          load === null
            ? `charge inconnue${error === null ? '' : ` : ${error}`}`
            : `charge ${load} % (la plus haute de ses fenêtres)${saturated ? ', compte saturé' : ''}`,
        ].join('\n'),
      };
    }),
  ];
}
