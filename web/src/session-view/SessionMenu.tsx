import { useState } from 'react';
import type { AgentUsage } from '../../../shared/machine.ts';
import type { Session, Task } from '../../../shared/types.ts';
import { getUsage } from '../api.ts';
import { ClaimTaskButton } from '../ClaimControls.tsx';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { errorMessage } from '../format.ts';
import { SessionGitActions } from '../GitActions.tsx';
import { usePolling } from '../polling.tsx';
import { sessionEpic } from '../session-groups.ts';
import { deletionBlock, deletionHint } from '../SessionActions.tsx';
import { SessionCouncilButton } from '../SessionCouncil.tsx';
import { FilesIcon, ResizeIcon, TrashIcon } from '../SessionIcons.tsx';
import { SessionPeerName } from '../SessionPeerName.tsx';
import { SessionPin } from '../SessionPin.tsx';
import { SessionProtection } from '../SessionProtection.tsx';
import { useStore } from '../store.tsx';
import type { InspectorTab } from './Inspector.tsx';
import { sessionModelLabel } from './model-label.ts';
import { quotaText, sessionDetails, usageOf } from './overview-model.ts';
import type { ProvenanceState } from './SessionHeader.tsx';
import './session-view.css';

const USAGE_REFRESH_MS = 30_000;

function ProvenancePanel({ data, error, refresh }: ProvenanceState) {
  return (
    <>
      {error ? <p className="form-error">{error}</p> : null}
      {data ? (
        <>
          <p>
            {data.workspace.path}
            {data.workspace.branch ? ` — branche ${data.workspace.branch}` : ''}
          </p>
          {data.workspace.mode === 'shared' ? (
            <p>
              Cette conversation utilise le dossier du projet et sa branche courante, partagés avec les autres
              conversations qui y travaillent directement. Ses actions Git portent sur le projet entier.
            </p>
          ) : (
            <>
              <p>{data.workspace.reason}</p>
              <p className="state-note">{data.warning}</p>
            </>
          )}
          <p>Changements initiaux exclus de l’attribution : {data.workspace.initialDirty.join(', ') || 'aucun'}</p>
          {data.changes.map((c) => (
            <p key={c.path}>
              {c.path} — {c.certainty} : {c.reason}
            </p>
          ))}
          {data.commits.map((c) => (
            <p key={c.hash}>
              {c.hash} — {c.title} ({c.certainty})
            </p>
          ))}
        </>
      ) : null}
      <button className="btn" onClick={() => void refresh()}>
        Actualiser
      </button>
    </>
  );
}

/**
 * [SPEC-UI-5] The menu « … » of the header of a session: every gesture the header does not show, named in words, then the
 * facts of the session. It is mounted only while it is open, so the quota is read only then.
 */
export function SessionMenu({
  session,
  provenance,
  branch,
  modified,
  backlogTasks,
  filesOpen,
  onToggleFiles,
  onResize,
  addable,
  onOpenTab,
  onDelete,
  onError,
  close,
}: {
  session: Session;
  provenance: ProvenanceState;
  branch: string | null;
  modified: number | null;
  // Backlog tasks entrusted to the session: they replace « Rattacher une tâche… ».
  backlogTasks: readonly Task[];
  filesOpen: boolean;
  onToggleFiles: () => void;
  // Null for a session that is over: its terminal has no size to adjust.
  onResize: (() => void) | null;
  // The tabs of the panel that are empty and where the user can add something.
  addable: readonly { tab: InspectorTab; label: string }[];
  onOpenTab: (tab: InspectorTab) => void;
  // Called once the 5 s to cancel are over.
  onDelete: () => void;
  onError: (message: string | null) => void;
  close: () => void;
}) {
  const { agents, epics, extensions } = useStore();
  const [usage, setUsage] = useState<AgentUsage[] | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);
  usePolling(getUsage, USAGE_REFRESH_MS, {
    onData: (next) => {
      setUsage(next);
      setUsageError(null);
    },
    onError: (cause) => setUsageError(errorMessage(cause)),
  });
  const details = sessionDetails({
    session,
    modelLabel: sessionModelLabel(session, agents),
    workspace: provenance.data?.workspace,
    branch,
    modified,
    epicTitle: sessionEpic(session, epics)?.title ?? null,
    extensionNames: session.extensionIds.map((id) => extensions.find((ext) => ext.id === id)?.name ?? 'supprimée'),
    quota:
      usageError !== null ? `indisponible : ${usageError}` : usage === null ? null : quotaText(usageOf(usage, session)),
  });
  const deleteBlocked = deletionBlock(session);
  const backlogDone = backlogTasks.filter((task) => task.status === 'done').length;
  const andClose = (action: () => void) => (): void => {
    action();
    close();
  };
  return (
    <div className="sv-menu">
      <div className="sv-menu-actions">
        <button
          type="button"
          className="sv-menu-item session-files-toggle"
          aria-pressed={filesOpen}
          onClick={andClose(onToggleFiles)}
        >
          <FilesIcon />
          {filesOpen ? 'Masquer les fichiers' : 'Afficher les fichiers'}
        </button>
        <SessionGitActions sessionId={session.id} part="review" onDone={close} />
        <SessionGitActions sessionId={session.id} part="commit" onDone={close} />
        <SessionCouncilButton session={session} onError={onError} onDone={close} />
        <SessionProtection
          session={session}
          label={session.protected ? 'Protégée contre la suppression' : 'Protéger contre la suppression'}
          onError={onError}
        />
        <SessionPin session={session} onError={onError} />
        <SessionPeerName key={session.id} session={session} onError={onError} />
        {onResize === null ? null : (
          <button
            type="button"
            className="sv-menu-item"
            title="Réajuste le terminal à cette fenêtre et force la session à se redessiner"
            onClick={andClose(onResize)}
          >
            <ResizeIcon />
            Redimensionner le terminal
          </button>
        )}
        {/* Key: the countdown of a session does not pass to the next one opened. */}
        <DelayedActionButton
          key={`delete:${session.id}`}
          className="sv-menu-item"
          disabled={deleteBlocked !== null}
          title={deleteBlocked ?? deletionHint(session)}
          onAction={andClose(onDelete)}
        >
          <TrashIcon />
          Supprimer la session
        </DelayedActionButton>
      </div>
      <div className="sv-menu-links">
        {backlogTasks.length > 0 ? (
          <button type="button" className="btn" onClick={andClose(() => onOpenTab('backlog'))}>
            Backlog · {backlogDone}/{backlogTasks.length}
          </button>
        ) : (
          <ClaimTaskButton session={session} onError={onError} />
        )}
        {addable.map(({ tab, label }) => (
          <button key={tab} type="button" className="btn" onClick={andClose(() => onOpenTab(tab))}>
            {label}
          </button>
        ))}
      </div>
      <dl className="sv-details">
        {details.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {provenance.error === null ? null : (
        <p className="form-error" role="alert">
          {provenance.error}
        </p>
      )}
      <details className="sv-provenance">
        <summary>Provenance des changements</summary>
        <ProvenancePanel {...provenance} />
      </details>
    </div>
  );
}
