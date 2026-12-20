import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAdvisor } from '../AdvisorSettings.tsx';
import { getSlackStatus } from '../api.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import { useTrustFolders } from '../TrustFoldersSettings.tsx';
import { useUsage, type UsageState } from '../UsageGauges.tsx';
import type { SlackStatus } from '../../../shared/machine.ts';

// Slack status of the machine, loaded at mount and again at each reconnection while it is missing.
function useSlackStatus(connected: boolean) {
  const [slack, setSlack] = useState<SlackStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(() => {
    void getSlackStatus().then(
      (status) => {
        if (!mounted.current) return;
        setSlack(status);
        setFailure(null);
      },
      (cause: unknown) => {
        if (mounted.current) setFailure(errorMessage(cause, 'Statut Slack indisponible'));
      },
    );
  }, []);
  const loaded = slack !== null;
  useEffect(() => {
    if (!loaded) load();
  }, [connected, loaded, load]);
  return { slack, setSlack, failure, reload: load };
}

export interface MachineSettings {
  slack: SlackStatus | null;
  setSlack: (status: SlackStatus) => void;
  slackFailure: string | null;
  reloadSlack: () => void;
  advisor: ReturnType<typeof useAdvisor>;
  trustFolders: ReturnType<typeof useTrustFolders>;
  usage: UsageState;
}

const MachineSettingsContext = createContext<MachineSettings | null>(null);

/**
 * [SPEC-UI-9] The settings of the machine, read once for the whole frame: the status bar shows them and the Settings
 * space changes them, so a change made in one place shows in the other at once, and the quotas are polled once.
 */
export function MachineSettingsProvider({ children }: { children: ReactNode }) {
  const { connected } = useStore();
  const { slack, setSlack, failure, reload } = useSlackStatus(connected);
  const advisor = useAdvisor();
  const trustFolders = useTrustFolders();
  const usage = useUsage();
  return (
    <MachineSettingsContext.Provider
      value={{ slack, setSlack, slackFailure: failure, reloadSlack: reload, advisor, trustFolders, usage }}
    >
      {children}
    </MachineSettingsContext.Provider>
  );
}

export function useMachineSettings(): MachineSettings {
  const settings = useContext(MachineSettingsContext);
  if (settings === null) throw new Error('useMachineSettings hors du MachineSettingsProvider');
  return settings;
}
