import type { AgentUsage } from '../shared/machine.ts';
import type { Agent, Session } from '../shared/types.ts';
import type { UsageTracker } from './usage.ts';

export interface SessionUsageReport {
  agent: Agent;
  claudeAccount: string | null;
  usage: AgentUsage[];
}

// The gauges leave Gemini out where agy is missing; cerebro-usage says so instead.
export const GEMINI_NOT_INSTALLED: AgentUsage = {
  agent: 'gemini',
  windows: [],
  auth: null,
  updatedAt: null,
  error: 'agy (Gemini) non installé sur cette machine',
};

const AGENT_NAMES: Readonly<Record<Agent, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  grok: 'Grok',
};
const ORDER: readonly string[] = Object.keys(AGENT_NAMES);

function when(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}

/**
 * [SPEC API REST › GET /api/session-usage/:id] Quotas of every account of every agent on this machine, tagged with the
 * calling session's agent and Claude account so the caller can mark `(cette session)`.
 */
export async function buildSessionUsageReport(
  session: Pick<Session, 'agent' | 'claudeAccount'>,
  tracker: Pick<UsageTracker, 'get'>,
): Promise<SessionUsageReport> {
  const usage = await tracker.get();
  return {
    agent: session.agent,
    claudeAccount: session.agent === 'claude' ? session.claudeAccount : null,
    usage: usage.some((entry) => entry.agent === 'gemini') ? usage : [...usage, GEMINI_NOT_INSTALLED],
  };
}

/** Compact text report shared by `bin/cerebro-usage` and the `cerebro_usage` MCP tool. */
export function formatSessionUsage({ agent, claudeAccount, usage }: SessionUsageReport): string {
  const entries = [...usage].sort((a, b) => ORDER.indexOf(a.agent) - ORDER.indexOf(b.agent));
  const lines: string[] = [];
  for (const entry of entries) {
    const current = entry.agent === agent && (entry.account === undefined || entry.account.id === claudeAccount);
    const account = entry.account === undefined ? '' : ` · compte ${entry.account.label}`;
    lines.push(`${AGENT_NAMES[entry.agent] ?? entry.agent}${account}${current ? ' (cette session)' : ''}`);
    for (const window of entry.windows) {
      const reset = window.resetsAt === null ? '' : `, réinitialisation ${when(window.resetsAt)}`;
      lines.push(`  ${window.label} : ${Math.round(window.percent)} % utilisés${reset}`);
    }
    if (entry.windows.length === 0 && entry.error === null) lines.push('  aucune limite relevée');
    if (entry.error !== null)
      lines.push(`  ${entry.windows.length > 0 ? 'relevé non actualisé' : 'indisponible'} : ${entry.error}`);
    if (entry.updatedAt !== null) lines.push(`  relevé le ${when(entry.updatedAt)}`);
    if (entry.auth?.error) lines.push(`  connexion : ${entry.auth.error}`);
    else if (entry.auth?.loginExpiresAt)
      lines.push(`  reconnexion requise avant le ${when(entry.auth.loginExpiresAt)}`);
  }
  return `${lines.join('\n')}\n`;
}
