import { useState } from 'react';
import type { CalendarStatus } from '../../../shared/machine.ts';
import { getCalendar } from '../api.ts';
import { errorMessage } from '../format.ts';
import { usePolling } from '../polling.tsx';

/** The machine reads its calendar on a longer cycle: one reading a minute is enough for every screen. */
export const CALENDAR_REFRESH_MS = 60_000;

/**
 * [SPEC-AG-6] The meetings read by `GET /api/calendar`: `status` is the last reading that succeeded (null before the
 * first), `failure` the error of the reading that followed it, if any. The panel « Aujourd'hui » of the home and the
 * Agenda space read the same way. `enabled` false: no reading, for a screen that needs it only some of the time.
 */
export function useCalendarReading(enabled = true): { status: CalendarStatus | null; failure: string | null } {
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  usePolling(getCalendar, CALENDAR_REFRESH_MS, {
    enabled,
    onData: (value) => {
      setStatus(value);
      setFailure(null);
    },
    onError: (cause) => setFailure(errorMessage(cause, 'erreur inconnue')),
  });
  return { status, failure };
}
