import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CopyRunWork, PendingIntegration, WorktreeView } from '../../../shared/worktrees.ts';
import { AutomaticCommitDialog } from '../AutomaticCommitDialog.tsx';
import { errorMessage } from '../format.ts';
import { usePolling } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { copyTitle } from '../worktrees/model.ts';
import { StartingContentDialog } from '../worktrees/StartingContentDialog.tsx';
import { IntegrationsContext } from './context.ts';
import { loadIntegrations } from './integration-api.ts';

// [SPEC-PL-7] The integrations that wait, read once for the whole frame with what holds each of them now: every screen
// that shows one of these tasks says the same thing and offers the same buttons.

const REFRESH_MS = 5000;

export function IntegrationsProvider({ children }: { children: ReactNode }) {
  const { projects, pipelineVersion } = useStore();
  const [read, setPending] = useState<readonly PendingIntegration[]>([]);
  // What this window asked for, by run: the answer of the server takes a few seconds to say it, and the block that was
  // clicked can leave the screen meanwhile.
  const [begun, setBegun] = useState<ReadonlyMap<string, CopyRunWork>>(new Map());
  const begin = useCallback((runId: string, step: CopyRunWork['step']) => {
    const work: CopyRunWork = { step, since: Date.now() };
    setBegun((known) => new Map(known).set(runId, work));
    return () =>
      setBegun((known) => {
        if (known.get(runId) !== work) return known;
        const left = new Map(known);
        left.delete(runId);
        return left;
      });
  }, []);
  const pending = useMemo(
    () =>
      begun.size === 0
        ? read
        : read.map((entry) => {
            const work = entry.run.work ?? begun.get(entry.run.id);
            return work === undefined ? entry : { ...entry, run: { ...entry.run, work } };
          }),
    [read, begun],
  );
  const [error, setError] = useState<string | null>(null);
  // The window stays while its commit runs, even when the line that opened it is gone.
  const [committing, setCommitting] = useState<{ view: WorktreeView; scope: 'project' | 'copy' } | null>(null);
  const [discarding, setDiscarding] = useState<WorktreeView | null>(null);
  const refresh = usePolling(loadIntegrations, REFRESH_MS, {
    onData: (list) => {
      setPending(list ?? []);
      setError(null);
    },
    onError: (cause) => setError(errorMessage(cause)),
  });
  const seen = useRef(pipelineVersion);
  useEffect(() => {
    if (seen.current === pipelineVersion) return;
    seen.current = pipelineVersion;
    void refresh();
  }, [pipelineVersion, refresh]);
  const commit = useCallback(
    (view: WorktreeView, scope: 'project' | 'copy'): void => setCommitting({ view, scope }),
    [],
  );
  const value = useMemo(
    () => ({ pending, error, refresh, begin, commit, removeStarting: setDiscarding }),
    [pending, error, refresh, begin, commit],
  );
  const project = projects.find((candidate) => candidate.id === committing?.view.projectId);
  const close = (): void => {
    setCommitting(null);
    setDiscarding(null);
    void refresh();
  };
  return (
    <IntegrationsContext.Provider value={value}>
      {children}
      {discarding === null ? null : (
        <StartingContentDialog view={discarding} onClose={close} onDone={close} onResolving={close} />
      )}
      {committing === null ? null : committing.scope === 'copy' ? (
        <AutomaticCommitDialog
          projectId={committing.view.projectId ?? ''}
          endpoint={`/api/worktrees/${committing.view.id}/git`}
          push={false}
          scopeLabel={`Fichiers vérifiables de la copie · ${copyTitle(committing.view)}`}
          onClose={close}
        />
      ) : project === undefined ? null : (
        <AutomaticCommitDialog
          projectId={project.id}
          push={project.autoPush === true}
          strategy={project.commitSettings.strategy}
          scopeLabel="Tous les changements du dossier partagé du projet"
          onClose={close}
        />
      )}
    </IntegrationsContext.Provider>
  );
}
