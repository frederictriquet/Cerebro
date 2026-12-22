import { useMemo } from 'react';
import { useNow } from '../polling.tsx';
import { remainingToday, todayAndTomorrow } from './runs-today.ts';
import { useAgendaReading, type AgendaReading } from './useAgendaReading.ts';

export interface TodayAgenda extends AgendaReading {
  /** The runs of today that still have to start; null before the first reading and when the machine has no planner. */
  remaining: number | null;
}

/**
 * [SPEC-AG-6] [SPEC-UI-1] The agenda of today and tomorrow (`GET /api/agenda`), which the home panel « Aujourd'hui » lists,
 * and the number of the runs of today that still have to start (`projectId`: only those of a project's items), which
 * the status bar and the strip of the home give.
 */
export function useTodayAgenda(projectId: string | null): TodayAgenda {
  const now = useNow();
  const { from, to } = todayAndTomorrow(now);
  const period = useMemo(() => ({ from, to }), [from, to]);
  const reading = useAgendaReading(period);
  const { view, planningUnavailable } = reading;
  return {
    ...reading,
    remaining: view === null || planningUnavailable ? null : remainingToday(view, now, projectId),
  };
}
