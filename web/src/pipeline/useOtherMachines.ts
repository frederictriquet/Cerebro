import { useState } from 'react';
import { ApiError, getMachines } from '../api.ts';
import { errorMessage } from '../format.ts';
import { usePolling } from '../polling.tsx';
import { parseMachine } from '../route.ts';
import { loadPipelineOn } from './pipeline-api.ts';
import { remoteRows, type RemoteRow } from './pipeline-model.ts';

/** Another machine and what it does: its rows, or why they could not be read. */
export interface OtherMachine {
  /** Null for this machine, when a remote one is displayed. */
  id: string | null;
  name: string;
  rows: RemoteRow[];
  error: string | null;
}

const REFRESH_MS = 30_000;

/**
 * [SPEC-PL-10] [SPEC-PL-15] The machines other than the one displayed, each with the sub-tasks its own
 * `GET /api/pipeline` reports. A machine that answers 404 runs a version without the Pipeline: it is left out, without
 * an error. Any other failure is kept and said under the machine's name.
 */
export async function readOtherMachines(): Promise<OtherMachine[]> {
  const info = await getMachines();
  const shown = parseMachine(window.location.hash);
  const targets = [
    { id: null as string | null, name: info.local.name },
    ...info.remotes.map((remote) => ({ id: remote.id as string | null, name: remote.name })),
  ].filter((target) => target.id !== shown);
  const read = async (target: { id: string | null; name: string }): Promise<OtherMachine | null> => {
    try {
      return { ...target, rows: remoteRows(await loadPipelineOn(target.id)), error: null };
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) return null;
      return { ...target, rows: [], error: errorMessage(cause, 'Lecture impossible') };
    }
  };
  return (await Promise.all(targets.map(read))).filter((machine) => machine !== null);
}

/** The other machines, read once and then every 30 seconds; `null` until the first answer. */
export function useOtherMachines(): { machines: OtherMachine[] | null; error: string | null } {
  const [machines, setMachines] = useState<OtherMachine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  usePolling(readOtherMachines, REFRESH_MS, {
    onData: (list) => {
      setMachines(list);
      setError(null);
    },
    onError: (cause) => setError(errorMessage(cause, 'Lecture des autres machines impossible')),
  });
  return { machines, error };
}
