import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, apiParsed, apiPath, markOperationSeen } from './api.ts';
import { errorMessage } from './format.ts';
import { usePolling } from './polling.tsx';
import { useRunEvents, useStore } from './store.tsx';
import { ACTIVE_RUN_STATUSES, parseEpicRunList, type EpicRun } from '../../shared/backlog.ts';

// Exécutions qui occupent encore l'epic : définition unique dans shared/backlog.ts.
export const RUN_ACTIVE = ACTIVE_RUN_STATUSES;

// Une réponse REST partie avant un événement ne doit pas réafficher un état plus ancien.
export function newerRun(current: EpicRun | null, next: EpicRun | null): EpicRun | null {
  if (current === null || next === null) return next;
  if (next.id === current.id) return next.updatedAt >= current.updatedAt ? next : current;
  return next.startedAt >= current.startedAt ? next : current;
}

// Dernier run de l'epic : chargé une fois (et à chaque reconnexion), puis suivi par les événements epic-run,
// ou relu toutes les runPollMs face à une machine qui ne les diffuse pas.
export function useEpicRun(epicId: string): { run: EpicRun | null; refresh: () => Promise<void> } {
  const { connected, runPollMs } = useStore();
  const [run, setRun] = useState<EpicRun | null>(null);
  const fetchRuns = useCallback(() => apiParsed(apiPath`/api/epics/${epicId}/runs`, parseEpicRunList), [epicId]);
  const refresh = usePolling(fetchRuns, runPollMs ?? 0, {
    enabled: runPollMs !== null,
    onData: (runs) => setRun((current) => newerRun(current, runs[0] ?? null)),
    // Un échec attend la relecture suivante (minuteur, reconnexion ou événement).
    onError: () => {},
  });
  useEffect(() => {
    setRun(null);
  }, [epicId]);
  useEffect(() => {
    if (connected) void refresh();
  }, [connected, refresh]);
  useRunEvents((event) => {
    if (event.type === 'epic-run' && event.run.epicId === epicId) setRun((current) => newerRun(current, event.run));
  });
  return { run, refresh };
}

// L'état affiché de l'exécution a été vu : il ne doit plus être notifié.
export function markEpicRunSeen(run: EpicRun): void {
  markOperationSeen(`epic:${run.id}:${run.status}`);
}

// Arrêter ou reprendre (en recalculant le plan) vaut lecture de l'état courant.
export function controlEpicRun(run: EpicRun, action: 'stop' | 'resume'): Promise<unknown> {
  markEpicRunSeen(run);
  return api(apiPath`/api/epic-runs/${run.id}/${action}`, {
    method: 'POST',
    body: JSON.stringify({ replan: action === 'resume' }),
  });
}

export function setEpicRunAutoValidation(runId: string, enabled: boolean): Promise<unknown> {
  return api(apiPath`/api/epic-runs/${runId}/auto-validation`, { method: 'PATCH', body: JSON.stringify({ enabled }) });
}

export function setEpicRunSingleSession(runId: string, enabled: boolean): Promise<unknown> {
  return api(apiPath`/api/epic-runs/${runId}/single-session`, { method: 'PATCH', body: JSON.stringify({ enabled }) });
}

/**
 * [SPEC-UI-3] Dernier run de chaque epic de `epicIds`, pour le panneau « À traiter » qui doit savoir quelles étapes
 * attendent une validation. Même suivi que `useEpicRun` (chargement à la connexion, événements epic-run, relecture
 * sur une machine qui ne les diffuse pas) ; un epic dont la lecture échoue est signalé par `error`. `loaded` passe à vrai
 * quand chaque epic demandé a été lu (ou a échoué), ou que la machine est injoignable : tant qu'il est faux, `runs`
 * est incomplet et un affichage qui en dépend changerait d'ordre à l'arrivée des réponses.
 */
export function useEpicRuns(epicIds: readonly string[]): {
  runs: ReadonlyMap<string, EpicRun | null>;
  error: string | null;
  loaded: boolean;
  refresh: () => Promise<void>;
} {
  const { connected, runPollMs } = useStore();
  const [runs, setRuns] = useState<ReadonlyMap<string, EpicRun | null>>(() => new Map());
  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  // Une liste d'identifiants qui change de contenu relance la lecture ; la même liste recréée ne la relance pas.
  const key = [...new Set(epicIds)].sort().join('\n');
  const ids = useMemo(() => (key === '' ? [] : key.split('\n')), [key]);
  const fetchRuns = useCallback(async (): Promise<{ id: string; run: EpicRun | null; error: string | null }[]> => {
    return Promise.all(
      ids.map(async (id) => {
        try {
          const list = await apiParsed(apiPath`/api/epics/${id}/runs`, parseEpicRunList);
          return { id, run: list[0] ?? null, error: null };
        } catch (cause) {
          return { id, run: null, error: errorMessage(cause, 'Lecture des exécutions impossible') };
        }
      }),
    );
  }, [ids]);
  const refresh = usePolling(fetchRuns, runPollMs ?? 0, {
    enabled: runPollMs !== null && ids.length > 0,
    onData: (results) => {
      const failed = results.find((result) => result.error !== null);
      setError(failed?.error ?? null);
      setSettled((current) => new Set([...current, ...results.map((result) => result.id)]));
      setRuns((current) => {
        const next = new Map(current);
        for (const result of results) {
          if (result.error === null) next.set(result.id, newerRun(next.get(result.id) ?? null, result.run));
        }
        return next;
      });
    },
    onError: (cause) => {
      setError(errorMessage(cause, 'Lecture des exécutions impossible'));
      setSettled((current) => new Set([...current, ...ids]));
    },
  });
  useEffect(() => {
    if (connected && ids.length > 0) void refresh();
  }, [connected, ids, refresh]);
  useRunEvents((event) => {
    if (event.type !== 'epic-run' || !ids.includes(event.run.epicId)) return;
    const run = event.run;
    setRuns((current) => new Map(current).set(run.epicId, newerRun(current.get(run.epicId) ?? null, run)));
    setSettled((current) => new Set(current).add(run.epicId));
  });
  const loaded = !connected || ids.every((id) => settled.has(id));
  return { runs, error, loaded, refresh };
}
