import { useCallback, useState } from 'react';
import type { AgendaView } from '../../../shared/agenda.ts';
import { getAgenda } from '../api.ts';
import { errorMessage } from '../format.ts';
import { usePolling } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { calendarOnlyView } from './grid-model.ts';
import type { Period } from './period.ts';
import { useCalendarReading } from './useCalendar.ts';

/** The planner moves on its own (a run starts, ends): the screen reads again every minute and at each `agenda` event. */
export const AGENDA_REFRESH_MS = 60_000;

export interface AgendaReading {
  /** What the screen draws: the last reading of this period; null before the first. */
  view: AgendaView | null;
  /** [SPEC-AG-9] The machine has no agenda route (an earlier version): `view` holds its meetings alone. */
  planningUnavailable: boolean;
  /** The reading that followed the last good one failed. */
  failure: string | null;
}

/**
 * [SPEC-AG-6] [SPEC-AG-7] The meetings, the scheduled items and their runs over `period` (`GET /api/agenda`), read again
 * when the period changes or the server says that the agenda changed (`agendaVersion` of the store). A reading of
 * another period is not drawn: it would show the wrong days. `enabled: false` stops the readings (the editor reads the
 * runs to come only while it is open).
 */
export function useAgendaReading(period: Pick<Period, 'from' | 'to'>, enabled = true): AgendaReading {
  const { agendaVersion, connected } = useStore();
  const { from, to } = period;
  const [loaded, setLoaded] = useState<{ from: number; to: number; view: AgendaView | null } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const read = useCallback(
    async () => ({ from, to, view: await getAgenda(from, to) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- wanted: a new `agendaVersion` is a new fetcher, hence a new reading.
    [from, to, agendaVersion],
  );
  usePolling(read, AGENDA_REFRESH_MS, {
    enabled: connected && enabled,
    onData: (reading) => {
      setLoaded(reading);
      setFailure(null);
    },
    onError: (cause) => setFailure(errorMessage(cause, 'erreur inconnue')),
  });
  const current = loaded !== null && loaded.from === from && loaded.to === to ? loaded : null;
  const planningUnavailable = current !== null && current.view === null;
  const calendar = useCalendarReading(planningUnavailable);
  const view =
    current === null
      ? null
      : (current.view ?? (calendar.status === null ? null : calendarOnlyView(calendar.status, period)));
  return { view, planningUnavailable, failure: failure ?? (planningUnavailable ? calendar.failure : null) };
}
