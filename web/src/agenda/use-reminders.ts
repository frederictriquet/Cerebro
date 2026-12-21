import { useCallback, useRef, useState } from 'react';
import type { ReminderSettings, ReminderView } from '../../../shared/agenda-reminders.ts';
import { errorMessage } from '../format.ts';
import { usePolling } from '../polling.tsx';
import { loadReminders, saveReminders } from '../settings/agenda-reminders-api.ts';
import { useStore } from '../store.tsx';

// [SPEC-AG-4] The reminders of the machine (`/api/agenda/reminders`), read by the card Machine › Agenda Outlook and by the
// bar of the Agenda screen.

const REFRESH_MS = 30_000;

export interface Reminders {
  /** The last reading that succeeded; null before the first. */
  view: ReminderView | null;
  /** Why the last reading failed, if it did. */
  failure: string | null;
  reload: () => void;
  /** Saves; refuses (rejects) with the reason when the machine does not keep the change. */
  save: (patch: Partial<ReminderSettings>) => Promise<ReminderView>;
}

/**
 * The reminders of the machine, read again every 30 s: a refusal of Slack happens in the server, whenever. A reading
 * that began before a save is older than it, so its answer is dropped.
 */
export function useReminders(): Reminders {
  const { connected } = useStore();
  const [view, setView] = useState<ReminderView | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const saves = useRef(0);
  const read = useCallback(async () => ({ at: saves.current, loaded: await loadReminders() }), []);
  const refresh = usePolling(read, REFRESH_MS, {
    enabled: connected,
    onData: ({ at, loaded }) => {
      if (at !== saves.current) return;
      setView(loaded);
      setFailure(null);
    },
    onError: (cause) => setFailure(errorMessage(cause, 'Lecture des rappels impossible')),
  });
  return {
    view,
    failure,
    reload: () => void refresh(),
    save: async (patch) => {
      saves.current += 1;
      try {
        const saved = await saveReminders(patch);
        setView(saved);
        setFailure(null);
        return saved;
      } finally {
        saves.current += 1;
      }
    },
  };
}
