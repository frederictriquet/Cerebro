import { useCallback, useEffect, useRef, useState } from 'react';
import { parseCommandRuns, type CommandRun } from '../../../shared/backlog.ts';
import type { Task } from '../../../shared/types.ts';
import { api, apiParsed, markOperationSeen } from '../api.ts';
import { usePolling } from '../polling.tsx';
import { useRunEvents, useStore } from '../store.tsx';
import { Help } from '../Help.tsx';

// Runs of a command task, latest first. The status follows the command-run events (without the output), or is read
// every runPollMs on a machine that does not broadcast them; the output is read again only while the detail is open,
// every second as long as the command runs. `onActive` hears whether the latest run is running.
export function useCommandRuns(
  taskId: string,
  options: { detailOpen?: boolean; onActive?: (active: boolean) => void } = {},
): { run: CommandRun | undefined; refresh: () => Promise<void> } {
  const { detailOpen = false, onActive } = options;
  const { connected, runPollMs } = useStore();
  const [runs, setRuns] = useState<CommandRun[]>([]);
  const run = runs[0];
  const fetchRuns = useCallback(() => apiParsed(`/api/tasks/${taskId}/runs`, parseCommandRuns), [taskId]);
  const pollMs = detailOpen && run?.status === 'running' ? 1000 : runPollMs;
  const refresh = usePolling(fetchRuns, pollMs ?? 0, {
    enabled: pollMs !== null,
    onData: (list) => {
      setRuns(list);
      onActive?.(list[0]?.status === 'running');
    },
    onError: () => {},
  });
  useEffect(() => {
    if (connected) void refresh();
  }, [connected, refresh]);
  useRunEvents((event) => {
    if (event.type !== 'command-run' || event.run.taskId !== taskId) return;
    setRuns((list) =>
      list[0]?.id === event.run.id
        ? [{ ...list[0], ...event.run }, ...list.slice(1)]
        : [{ ...event.run, output: '' }, ...list],
    );
    onActive?.(event.run.status === 'running');
    if (event.run.status !== 'running') void refresh();
  });
  return { run, refresh };
}

// Mounted by the list for every command task, so that a running command hides its « Traiter » button whichever task
// the inspector is on. Draws nothing.
export function CommandRunTracker({ task, onActive }: { task: Task; onActive: (active: boolean) => void }) {
  useCommandRuns(task.id, { onActive });
  return null;
}

// [SPEC-UI-6] The command of a task in the inspector: status, command line, exit code, output and the stop button.
export function CommandRunView({ task }: { task: Task }) {
  const detail = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const { run, refresh } = useCommandRuns(task.id, { detailOpen: open });
  useEffect(() => {
    if (detail.current?.open && run?.finishedAt) markOperationSeen(run.id);
  }, [run?.id, run?.finishedAt]);
  return (
    <details
      ref={detail}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (e.currentTarget.open) void refresh();
        if (e.currentTarget.open && run?.finishedAt) markOperationSeen(run.id);
      }}
    >
      <summary>
        <Help text="Un code de sortie nul décrit l’exécution. La clôture du travail reste une validation explicite.">
          Commande
        </Help>{' '}
        — {run?.status ?? 'non exécutée'}
        {run?.status === 'succeeded' && task.status !== 'done' ? ' ; travail à valider' : ''}
      </summary>
      {run ? (
        <>
          <p>
            {run.command.executable} {JSON.stringify(run.command.args)} — {run.cwd}
          </p>
          <p>
            Code : {run.exitCode ?? '—'} ; durée : {Math.floor(((run.finishedAt ?? Date.now()) - run.startedAt) / 1000)}{' '}
            s
          </p>
          <pre>{run.output}</pre>
          {run.error ? <p className="form-error">{run.error}</p> : null}
          {run.status === 'running' ? (
            <button className="btn" onClick={() => void api(`/api/command-runs/${run.id}/stop`, { method: 'POST' })}>
              Arrêter la commande
            </button>
          ) : null}
        </>
      ) : null}
    </details>
  );
}
