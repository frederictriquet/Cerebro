import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { WorkspaceMode } from '../../../shared/types.ts';
import { Help } from '../Help.tsx';
import {
  parsePreparedWorktreeOperation,
  type StartingContentDiscard,
  type WorktreeView,
} from '../../../shared/worktrees.ts';
import { api, apiBase, apiParsed, ApiError } from '../api.ts';
import { useAsyncAction } from '../async-action.ts';
import { AutomaticCommitDialog } from '../AutomaticCommitDialog.tsx';
import type { EditorTarget } from '../CodeEditor.tsx';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { errorMessage } from '../format.ts';
import { CopiesTable } from '../git/CopiesTable.tsx';
import { CopyInspector } from '../git/CopyInspector.tsx';
import { resolveConflicts, validateIntegration } from '../integrations/integration-api.ts';
import { useIntegrations } from '../integrations/context.ts';
import { useStore } from '../store.tsx';
import '../worktrees.css';
import { CleanedHistory } from './CleanedHistory.tsx';
import { ConfirmationDialog } from './ConfirmationDialog.tsx';
import { useRefreshCopiesToIntegrate } from './CopiesToIntegrate.tsx';
import {
  copyTitle,
  isConversationCopy,
  type Confirmation,
  type Resolver,
  type Reviewed,
  type WorktreeActions,
} from './model.ts';
import { OtherWorktrees } from './OtherWorktrees.tsx';
import { StartingContentDialog } from './StartingContentDialog.tsx';
import { useWorktreeInventory } from './useWorktreeInventory.ts';

/** The inspector goes to the column that the Git space keeps for it, or stays beside the table when there is none. */
export const placeInspector = (inspector: ReactElement, host: HTMLElement | null): ReactNode =>
  host === null ? inspector : createPortal(inspector, host);

/** What the section explains, opened from its title; a project that works in its own folder says so before it. */
function copiesHelp(mode: WorkspaceMode | undefined): string {
  return mode === 'shared'
    ? 'Ses anciennes copies isolées restent accessibles ici.'
    : 'Chaque conversation travaille dans sa copie, sur sa propre branche. Pour récupérer son travail : l’enregistrer (commit) dans la copie, régler les conflits éventuels avec la branche du projet, l’intégrer, puis le publier avec « Push ». Une copie sans rien à conserver est nettoyée automatiquement à la fin de sa conversation.';
}

/**
 * [SPEC-UI-8] The working copies of the scope: the table of the copies in progress and the inspector of the one
 * selected, or the history of those already cleaned up. Keeps preserved work visible, without presenting the main
 * repository as another pending session.
 */
export function Worktrees({
  projectId,
  workspaceMode,
  onEditor,
  inspectorHost,
}: {
  projectId?: string;
  workspaceMode?: WorkspaceMode;
  /** Opens VS Code on the folder of a copy: the Git space swaps its screen for the editor. */
  onEditor: (target: EditorTarget) => void;
  /** [SPEC-UI-8] The column of the Git space that holds the inspector, full height beside the three sections. Without it the inspector sits beside the table. */
  inspectorHost?: HTMLElement | null;
}) {
  const path = projectId ? `/api/projects/${projectId}/worktrees` : '/api/worktrees';
  const machineBase = apiBase();
  // Another machine or scope starts from a fresh panel: no dialog, result or error of the previous one is kept.
  return (
    <WorktreesPanel
      key={`${machineBase}|${path}`}
      path={path}
      machineBase={machineBase}
      projectId={projectId}
      workspaceMode={workspaceMode}
      onEditor={onEditor}
      inspectorHost={inspectorHost ?? null}
    />
  );
}

function WorktreesPanel({
  path,
  machineBase,
  projectId,
  workspaceMode,
  onEditor,
  inspectorHost,
}: {
  path: string;
  machineBase: string;
  projectId?: string;
  workspaceMode?: WorkspaceMode;
  onEditor: (target: EditorTarget) => void;
  inspectorHost: HTMLElement | null;
}) {
  const {
    inventory: visibleInventory,
    loadError,
    refresh: refreshInventory,
    forget,
  } = useWorktreeInventory(path, machineBase, projectId);
  const refreshCopies = useRefreshCopiesToIntegrate();
  const { pending, refresh: refreshIntegrations } = useIntegrations();
  /** The badge and the home count the copies from their own reading: it follows what is done here at once. */
  const refresh = async (): Promise<void> => {
    await Promise.all([refreshInventory(), refreshCopies(), refreshIntegrations()]);
  };
  // An integration or the update of a copy that ended, or changed state, by itself: the table shows it at once.
  const standing = pending
    .map(
      ({ run, copy }) =>
        `${run.id} ${run.update?.state} ${copy?.head} ${copy?.integrationBlocks?.map((b) => b.kind).join()}`,
    )
    .join('|');
  const shown = useRef(standing);
  useEffect(() => {
    if (shown.current === standing) return;
    shown.current = standing;
    void Promise.all([refreshInventory(), refreshCopies()]);
  }, [standing, refreshInventory, refreshCopies]);
  /** One Git action on a copy at a time: it locks the panel and its error replaces the previous one. */
  const { run: perform, busy, error, setError } = useAsyncAction((action: () => Promise<void>) => action());
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [discarding, setDiscarding] = useState<WorktreeView | null>(null);
  const [results, setResults] = useState<Map<string, StartingContentDiscard>>(() => new Map());
  const [resolvers, setResolvers] = useState<Map<string, Resolver>>(() => new Map());
  const [committing, setCommitting] = useState<{ view: WorktreeView; reviewed?: Reviewed } | null>(null);
  /** The copy whose inspector is open. */
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<'active' | 'history'>('active');
  const { projects, updateProject, sessions } = useStore();
  // No apiBase() check after the requests: switching machines remounts the whole tree (StoreProvider keyed by machine).
  const prepare = async (view: WorktreeView, kind: 'merge' | 'remove', deleteIgnored = false): Promise<void> => {
    await perform(async () => {
      // [SPEC-WS-2] Integrating the copy of a task to validate is « Valider »: the task ends the same way.
      if (kind === 'merge' && view.taskRun?.status === 'to-validate') {
        const reason = await validateIntegration(view.taskRun.id);
        await refresh();
        if (reason !== null) throw new Error(reason);
        return;
      }
      const prepared = await apiParsed(`/api/worktrees/${view.id}/prepare-${kind}`, parsePreparedWorktreeOperation, {
        method: 'POST',
        body: JSON.stringify({ deleteIgnored }),
      });
      // The preparation is the reference: files declared regenerable meanwhile no longer need a confirmation.
      setConfirmation({ kind, ...prepared, deleteIgnored: deleteIgnored && !!prepared.view.ignored });
    });
  };
  /** After a removal, started here or by the automatic cleanup: the copy leaves the list once Git is done. */
  const settle = async (): Promise<void> => {
    setConfirmation(null);
    await refresh();
    window.setTimeout(() => void refresh(), 500);
  };
  /**
   * Declares an ignored entry regenerable for the project of the copy. The server then retries its automatic cleanup:
   * a copy whose conversation is over goes by itself, preparing its removal here would only race with it.
   */
  const declareRegenerable = async (view: WorktreeView, entry: string): Promise<void> => {
    const project = projects.find((item) => item.id === view.projectId);
    if (!project) return;
    const declared = await perform(async () => {
      await updateProject(project.id, {
        regenerablePaths: [...project.regenerablePaths, entry.replace(/\/$/, '')],
      });
    });
    if (!declared) return;
    if (!view.session || view.session.status === 'exited') await settle();
    else await prepare(view, 'remove', true);
  };
  const run = async (): Promise<void> => {
    if (!confirmation) return;
    const { view, kind, token } = confirmation;
    await perform(async () => {
      try {
        await api(`/api/worktrees/${view.id}/${kind}`, { method: 'POST', body: JSON.stringify({ token }) });
      } catch (cause) {
        // Already removed, by the automatic cleanup for instance: what the confirmation asked for is done.
        if (!(cause instanceof ApiError && cause.status === 410)) throw cause;
      }
      await settle();
    });
  };
  /** A synchronous Git action on one copy, followed by a refresh. */
  const act = async (view: WorktreeView, action: string): Promise<void> => {
    await perform(async () => {
      await api(`/api/worktrees/${view.id}/${action}`, { method: 'POST' });
      await refresh();
    });
  };
  const resolve = async (view: WorktreeView): Promise<void> => {
    await perform(async () => {
      try {
        await resolveConflicts(view.id);
      } finally {
        await refresh();
      }
    });
  };
  const chooseTarget = async (view: WorktreeView, branch: string): Promise<void> => {
    await perform(async () => {
      await api(`/api/worktrees/${view.id}/target`, { method: 'PATCH', body: JSON.stringify({ branch }) });
      await refresh();
    });
  };
  const toggle = (id: string): void => setSelected((current) => (current === id ? null : id));
  const open = (id: string): void => setSelected(id);
  const forgetHistory = async (ids: string[]): Promise<void> => {
    setError(null);
    try {
      await forget(ids);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };
  const actions: WorktreeActions = {
    prepare,
    act,
    resolve,
    chooseTarget,
    discard: setDiscarding,
    commit: (view, reviewed) => setCommitting({ view, reviewed }),
    open,
    toggle,
    // No navigation to the session: launching from the panel leaves the user on the copy.
    resolving: (view) => {
      open(view.id);
      void refresh();
    },
  };
  const copies = visibleInventory?.worktrees.filter(isConversationCopy) ?? [];
  const other = visibleInventory?.worktrees.filter((view) => !isConversationCopy(view)) ?? [];
  // Missing from servers older than automatic cleanup.
  const cleaned = visibleInventory?.cleaned ?? [];
  const inventoryErrors = visibleInventory?.errors ?? [];
  // [SPEC-UI-8] A session that starts, waits or ends in a copy changes what its row says: it does not wait for the poll.
  const inCopies = new Set(copies.flatMap((view) => view.activeSessions.map((session) => session.id)));
  const working = sessions
    .filter((session) => inCopies.has(session.id) || (session.subtaskId && session.status !== 'exited'))
    .map((session) => `${session.id} ${session.status}`)
    .sort()
    .join('|');
  const lastWorking = useRef(working);
  useEffect(() => {
    if (lastWorking.current === working) return;
    lastWorking.current = working;
    void refreshInventory();
  }, [working, refreshInventory]);
  const historyOnly =
    !!projectId &&
    workspaceMode === 'shared' &&
    !!visibleInventory &&
    copies.length === 0 &&
    other.every((view) => view.primary) &&
    !loadError &&
    !inventoryErrors.length;
  // A shared project usually shows nothing: until its inventory is known, stay hidden rather than appear then vanish.
  if (projectId && workspaceMode === 'shared' && !visibleInventory && !loadError && !error) return null;
  if (
    projectId &&
    workspaceMode === 'shared' &&
    visibleInventory &&
    copies.length === 0 &&
    cleaned.length === 0 &&
    other.every((view) => view.primary) &&
    !loadError &&
    !error &&
    !inventoryErrors.length
  )
    return null;
  const selectedView = copies.find((view) => view.id === selected) ?? null;
  const showHistory = !historyOnly && tab === 'history';
  return (
    <section className="git-section git-copies-section" aria-label="Copies de travail des conversations">
      {!historyOnly ? (
        <>
          <div className="git-section-head">
            <h2>
              {showHistory ? 'Copies de travail' : <Help text={copiesHelp(workspaceMode)}>Copies de travail</Help>}
            </h2>
            <span className="git-section-actions">
              <ChoiceGroup
                label="Copies à afficher"
                compact
                value={tab}
                onChange={setTab}
                options={[
                  {
                    value: 'active',
                    label: (
                      <>
                        Actives <span className="st-count">{visibleInventory ? copies.length : '…'}</span>
                      </>
                    ),
                    title: 'Copies de conversations dont le travail reste à traiter',
                  },
                  {
                    value: 'history',
                    label: (
                      <>
                        Historique <span className="st-count">{visibleInventory ? cleaned.length : '…'}</span>
                      </>
                    ),
                    title: 'Copies déjà nettoyées : aucune action requise',
                  },
                ]}
              />
              <button type="button" className="btn" onClick={() => void refresh()}>
                Actualiser
              </button>
            </span>
          </div>
          {!showHistory && workspaceMode === 'shared' ? (
            <p className="state-note worktrees-explanation">Ce projet utilise directement son dossier.</p>
          ) : null}
        </>
      ) : null}
      {loadError ? (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {inventoryErrors.map((message, index) => (
        <p className="form-error" key={`${index}:${message}`}>
          {message}
        </p>
      ))}
      {showHistory ? (
        cleaned.length ? (
          <CleanedHistory cleaned={cleaned} historyOnly={false} open showProject={!projectId} forget={forgetHistory} />
        ) : (
          <p className="empty-hint">Aucune copie nettoyée dans l’historique.</p>
        )
      ) : (
        <>
          {!historyOnly && visibleInventory && copies.length === 0 ? (
            <p className="empty-hint">Aucune copie de conversation à traiter.</p>
          ) : null}
          {copies.length > 0 ? (
            <div className={`git-copies-body${selectedView && inspectorHost === null ? ' has-inspector' : ''}`}>
              <CopiesTable
                copies={copies}
                showProject={!projectId}
                selectedId={selectedView?.id ?? null}
                locked={busy}
                actions={actions}
                onChanged={() => void refresh()}
              />
              {selectedView
                ? placeInspector(
                    <CopyInspector
                      key={selectedView.id}
                      view={selectedView}
                      locked={busy}
                      result={results.get(selectedView.id)}
                      resolver={resolvers.get(selectedView.id)}
                      actions={actions}
                      onChanged={() => void refresh()}
                      onClose={() => setSelected(null)}
                      onEditor={onEditor}
                    />,
                    inspectorHost,
                  )
                : null}
            </div>
          ) : null}
          {historyOnly && cleaned.length ? (
            <CleanedHistory
              cleaned={cleaned}
              historyOnly
              open={false}
              showProject={!projectId}
              forget={forgetHistory}
            />
          ) : null}
          {!historyOnly && other.length ? (
            <OtherWorktrees other={other} showProject={!projectId} onCommit={(view) => setCommitting({ view })} />
          ) : null}
        </>
      )}
      {confirmation ? (
        <ConfirmationDialog
          key={confirmation.token}
          confirmation={confirmation}
          busy={busy}
          error={error}
          canDeclare={projects.some((item) => item.id === confirmation.view.projectId)}
          onDeclare={(entry) => void declareRegenerable(confirmation.view, entry)}
          onConfirm={() => void run()}
          onClose={() => setConfirmation(null)}
        />
      ) : null}
      {discarding && visibleInventory ? (
        <StartingContentDialog
          view={discarding}
          onClose={() => setDiscarding(null)}
          onDone={(result) => {
            setResults((current) => new Map(current).set(discarding.id, result));
            setDiscarding(null);
            open(discarding.id);
            void refresh();
          }}
          onResolving={(session) => {
            setResolvers((current) => new Map(current).set(discarding.id, session));
            setDiscarding(null);
            open(discarding.id);
            void refresh();
          }}
        />
      ) : null}
      {committing && visibleInventory ? (
        <AutomaticCommitDialog
          projectId={committing.view.projectId ?? ''}
          reviewed={committing.reviewed}
          endpoint={committing.view.primary ? undefined : `/api/worktrees/${committing.view.id}/git`}
          push={committing.view.primary}
          scopeLabel={
            committing.view.primary
              ? 'Tous les changements du dossier partagé du projet'
              : `Fichiers vérifiables de la copie · ${copyTitle(committing.view)}`
          }
          onClose={() => {
            setCommitting(null);
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}
