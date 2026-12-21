import { useState } from 'react';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import { plural } from '../format.ts';
import { LlmUsageStats } from '../LlmUsageStats.tsx';
import { WeeklyMetrics } from '../WeeklyMetrics.tsx';
import type { Session } from '../../../shared/types.ts';
import { DEFAULT_PERIOD, PERIODS, periodSessionCount, statsPick, type StatsPick } from './stats-model.ts';
import '../frame/space.css';
import './stats-space.css';

export function StatsRow({
  label,
  count,
  selected,
  onPick,
}: {
  label: string;
  count?: string;
  selected: boolean;
  onPick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className={`stats-row${selected ? ' selected' : ''}`}
        aria-current={selected ? 'true' : undefined}
        onClick={onPick}
      >
        <span>{label}</span>
        {count === undefined ? null : <span className="stats-row-count">{count}</span>}
      </button>
    </li>
  );
}

/**
 * [SPEC-UI-12] The Stats space: the periods at the left (and, for the scope « Tous », the weekly analysis), the use of
 * the LLMs over the period picked at the right. `sessions` are those of the scope.
 */
export function StatsSpace({
  sessions,
  now,
  withWeekly,
}: {
  sessions: readonly Session[];
  now: number;
  withWeekly: boolean;
}) {
  const [picked, setPicked] = useState<StatsPick>(DEFAULT_PERIOD);
  const pick = statsPick(picked, withWeekly);

  return (
    <section className="stats-space" aria-label="Stats">
      <header className="space-head">
        <h1>Stats</h1>
      </header>
      <div className="space-split detail-wide">
        <ul className="stats-list" aria-label="Périodes">
          {PERIODS.map(({ value, label }) => (
            <StatsRow
              key={value}
              label={label}
              count={plural(periodSessionCount(sessions, value, now), 'session')}
              selected={pick === value}
              onPick={() => setPicked(value)}
            />
          ))}
          {withWeekly ? (
            <StatsRow label="Analyse hebdomadaire" selected={pick === 'weekly'} onPick={() => setPicked('weekly')} />
          ) : null}
        </ul>
        <div className="stats-detail">
          {pick === 'weekly' ? (
            <ErrorBoundary zone="Analyse hebdomadaire">
              <WeeklyMetrics />
            </ErrorBoundary>
          ) : (
            <ErrorBoundary zone="Statistiques">
              <LlmUsageStats sessions={sessions} now={now} period={pick} />
            </ErrorBoundary>
          )}
        </div>
      </div>
    </section>
  );
}
