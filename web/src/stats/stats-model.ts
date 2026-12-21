import { llmStats, type UsagePeriod } from '../llm-stats.ts';
import type { Session } from '../../../shared/types.ts';

// [SPEC-UI-12] What the detail of the Stats space shows: the usage of the LLMs over a period, or the weekly analysis.
export type StatsPick = UsagePeriod | 'weekly';

const PERIOD_LABELS: Record<UsagePeriod, string> = { '7d': '7 jours', '30d': '30 jours', all: 'Tout' };

export const PERIODS: readonly { value: UsagePeriod; label: string }[] = [
  { value: '7d', label: PERIOD_LABELS['7d'] },
  { value: '30d', label: PERIOD_LABELS['30d'] },
  { value: 'all', label: PERIOD_LABELS.all },
];

export const DEFAULT_PERIOD: UsagePeriod = '7d';

export function periodLabel(period: UsagePeriod): string {
  return PERIOD_LABELS[period];
}

/** The weekly analysis reads the whole machine: it exists for the scope « Tous » only. */
export function statsPick(picked: StatsPick, withWeekly: boolean): StatsPick {
  return picked === 'weekly' && !withWeekly ? DEFAULT_PERIOD : picked;
}

/** Sessions created within a period: what the rows of the agents add up to. */
export function periodSessionCount(sessions: readonly Session[], period: UsagePeriod, now: number): number {
  return llmStats(sessions, period, now).reduce((sum, row) => sum + row.count, 0);
}
