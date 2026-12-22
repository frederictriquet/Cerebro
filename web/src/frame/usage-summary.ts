import type { AgentUsage, UsageWindow } from '../../../shared/machine.ts';
import { AGENT_LABEL } from '../format.ts';

// [SPEC-UI-1] What the status bar shows of the readings of the quotas: one entry per account that publishes a quota,
// with the gauges that matter at a glance. Everything else stays in the panel the bar opens (`UsageDetail`).

/** The quota Gemini publishes for the Claude and GPT models it also serves: it is read in the panel, not in the bar. */
const FOREIGN_GROUP = /^Claude\/GPT /i;
const WEEKLY = 'Semaine';

export interface SummaryWindow {
  window: UsageWindow;
  /** The name short enough for the bar: « 5 h », « sem. », « Fable ». The full name stays in the tooltip. */
  label: string;
}

export interface SummaryEntry {
  usage: AgentUsage;
  /** « claude », « claude 2 », « codex »: the agent, numbered when there are several Claude accounts. */
  name: string;
  windows: SummaryWindow[];
}

/** The label of a window without the name of the agent that Gemini puts in front of it: « Gemini Semaine » → « Semaine ». */
function ownLabel(window: UsageWindow, agent: AgentUsage['agent']): string {
  const prefix = `${AGENT_LABEL[agent]} `;
  return window.label.toLowerCase().startsWith(prefix.toLowerCase()) ? window.label.slice(prefix.length) : window.label;
}

/** « Semaine » → « sem. », and the week of a model is named by the model: « Semaine Fable » → « Fable ». */
export function barLabel(window: UsageWindow, agent: AgentUsage['agent']): string {
  const label = ownLabel(window, agent);
  const model = /^Semaine (.+)$/.exec(label);
  return model === null ? label.replace(/\bSemaine\b/g, 'sem.') : model[1]!;
}

/** An account that reads no quota because its login publishes none (the team login of Grok), not because a read failed. */
function publishesNoQuota(usage: AgentUsage): boolean {
  return usage.agent === 'grok' && usage.windows.length === 0;
}

/**
 * The gauges of an account in the bar. The main Claude account (the first one) shows them all. Any other account shows
 * its week, or its own windows when it publishes no week; a gauge that reached the ceiling of the scheduler is always
 * shown, with the account marked « hors lancements ».
 */
function barWindows(usage: AgentUsage, main: boolean, ceiling: number | null): SummaryWindow[] {
  const own = usage.windows.filter((window) => !FOREIGN_GROUP.test(window.label));
  const weekly = own.filter((window) => ownLabel(window, usage.agent) === WEEKLY);
  const chosen = main ? usage.windows : weekly.length > 0 ? weekly : own;
  return usage.windows
    .filter((window) => chosen.includes(window) || (ceiling !== null && window.percent >= ceiling))
    .map((window) => ({ window, label: barLabel(window, usage.agent) }));
}

export function summaryEntries(usage: readonly AgentUsage[], ceiling: number | null): SummaryEntry[] {
  const claude = usage.filter((entry) => entry.agent === 'claude');
  return usage
    .filter((entry) => !publishesNoQuota(entry))
    .map((entry) => {
      const rank = entry.agent === 'claude' ? claude.indexOf(entry) : 0;
      return {
        usage: entry,
        name: rank > 0 ? `${AGENT_LABEL[entry.agent]} ${rank + 1}` : AGENT_LABEL[entry.agent],
        windows: barWindows(entry, entry.agent === 'claude' && rank === 0, ceiling),
      };
    });
}
