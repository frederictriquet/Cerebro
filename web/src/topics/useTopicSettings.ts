import { useEffect, useState } from 'react';
import { ApiError } from '../api.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import type { TopicMachineSettings } from '../../../shared/topic-settings.ts';
import type { TopicSettingsView } from '../../../shared/topic-views.ts';
import { loadTopicSettings, saveTopicSettings } from './topic-settings-api.ts';

export interface TopicSettingsState {
  view: TopicSettingsView | null;
  /** The machine answered 404: it is older than the topics ([SPEC-UI-7]). */
  missing: boolean;
  /** Why the settings could not be read; null when they were. */
  failure: string | null;
  reload: () => void;
  save: (patch: Partial<Omit<TopicMachineSettings, 'held'>>) => Promise<TopicSettingsView>;
}

/**
 * [SPEC-TP-8] The settings of the machine, read again at each connection and at each change of the topics (the line
 * « Lots retenus » counts what waits). A save puts the answer of the server in place at once.
 */
export function useTopicSettings(): TopicSettingsState {
  const { connected, topicsVersion } = useStore();
  const [view, setView] = useState<TopicSettingsView | null>(null);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    loadTopicSettings().then(
      (loaded) => {
        if (!live) return;
        setView(loaded);
        setMissing(false);
        setFailure(null);
      },
      (cause: unknown) => {
        if (!live) return;
        if (cause instanceof ApiError && cause.status === 404) setMissing(true);
        else setFailure(errorMessage(cause, 'Lecture des réglages des topics impossible'));
      },
    );
    return () => {
      live = false;
    };
  }, [connected, topicsVersion, attempt]);
  return {
    view,
    missing,
    failure,
    reload: () => setAttempt((n) => n + 1),
    save: async (patch) => {
      const saved = await saveTopicSettings(patch);
      setView(saved);
      return saved;
    },
  };
}
