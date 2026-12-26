import { CommitPushIcon, ReviewIcon } from './SessionIcons.tsx';
import { ActivityStatus } from './ActivityStatus.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, apiParsed, apiPath, markOperationSeen } from './api.ts';
import { LaunchDialog, Modal, usePrepared } from './Dialog.tsx';
import { useStore } from './store.tsx';
import './automatic-commits.css';
import { AutomaticCommitDialog } from './AutomaticCommitDialog.tsx';
import { errorMessage } from './format.ts';
import { usePolling } from './polling.tsx';
import {
  parseOptionalPullOperation,
  parseOptionalPushOperation,
  parsePreparedReview,
  parsePullOperation,
  parsePushOperation,
  parseSessionGitContext,
  parseSessionGitSnapshot,
  type PullOperation,
  type PushOperation,
  type PushRemoteResult,
  type SessionGitContext,
} from '../../shared/git.ts';

const REMOTE_STATUS: Record<PushRemoteResult['status'], string> = {
  pending: 'en attente',
  running: 'push en cours…',
  succeeded: 'envoyé',
  failed: 'échec',
};

/** [SPEC-UI-8] A pull started when the component mounts and followed until it ends: one dialog, or one line of « Tout tirer ». */
export function usePullOperation(
  projectId: string,
  onSettled?: () => void,
): {
  operation: PullOperation | null;
  error: string | null;
  running: boolean;
  /** The pull moved HEAD. */
  updated: boolean;
  headLabel: string | undefined;
} {
  const [operation, setOperation] = useState<PullOperation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = useRef<Promise<PullOperation> | null>(null);
  const settled = useRef(false);
  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);

  const apply = useCallback((value: PullOperation | null): void => {
    setOperation(value);
    if (value?.finishedAt) {
      markOperationSeen(value.id);
      if (!settled.current) {
        settled.current = true;
        onSettledRef.current?.();
      }
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    // Reuse the same request in React StrictMode; a double submission returns the running operation.
    start.current ??= apiParsed(apiPath`/api/projects/${projectId}/git/pull`, parsePullOperation, {
      method: 'POST',
    });
    void start.current.then(
      (value) => {
        if (!disposed) apply(value);
      },
      (cause) => {
        if (!disposed) setError(errorMessage(cause));
      },
    );
    return () => {
      disposed = true;
    };
  }, [projectId, apply]);

  // Suivi tant que le pull tourne ; une erreur de suivi l'interrompt.
  const load = useCallback(
    () => apiParsed(apiPath`/api/projects/${projectId}/git/pull`, parseOptionalPullOperation),
    [projectId],
  );
  usePolling(load, 500, {
    enabled: operation?.status === 'running' && error === null,
    immediate: false,
    onData: apply,
    onError: (cause) => setError(errorMessage(cause)),
  });

  const running = !error && (!operation || operation.status === 'running');
  const updated =
    operation?.beforeHead != null && operation.afterHead != null && operation.beforeHead !== operation.afterHead;
  const headLabel = updated
    ? `${operation.beforeHead!.slice(0, 8)} → ${operation.afterHead!.slice(0, 8)}`
    : (operation?.afterHead ?? operation?.beforeHead)?.slice(0, 8);
  return { operation, error, running, updated, headLabel };
}

/** What a pull did, in words: its status, the branch and heads, the error, the output of Git. */
export function PullReport({ pull }: { pull: ReturnType<typeof usePullOperation> }) {
  const { operation, error, running, updated, headLabel } = pull;
  return (
    <>
      <p className="automatic-commit-status">
        <ActivityStatus active={running}>
          {operation?.status === 'succeeded'
            ? operation.resolvedFiles && operation.resolvedFiles.length > 0
              ? 'Projet mis à jour (rebase et conflits résolus par l’IA).'
              : operation.rebased
                ? 'Projet mis à jour (rebase automatique).'
                : updated
                  ? 'Projet mis à jour.'
                  : 'Déjà à jour.'
            : operation?.status === 'failed'
              ? 'Le pull a échoué.'
              : error
                ? operation
                  ? 'Suivi du pull interrompu.'
                  : 'Le pull n’a pas pu démarrer.'
                : 'Synchronisation depuis l’upstream…'}
        </ActivityStatus>
      </p>
      {operation?.branch ? (
        <p className="meta">
          Branche {operation.branch}
          {operation.upstream ? ` ← ${operation.upstream}` : ''}
          {headLabel ? ` · ${headLabel}` : ''}
        </p>
      ) : null}
      {operation?.error ? (
        <p className="form-error" role="alert">
          {operation.error}
        </p>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {operation?.output ? (
        <details>
          <summary>Détails de l’opération</summary>
          <pre>{operation.output}</pre>
        </details>
      ) : null}
    </>
  );
}

export function PullDialog({
  projectId,
  onSettled,
  onClose,
}: {
  projectId: string;
  onSettled?: () => void;
  onClose: () => void;
}) {
  const pull = usePullOperation(projectId, onSettled);
  return (
    <Modal title="Pull" onClose={onClose}>
      <div className="automatic-commit">
        <PullReport pull={pull} />
        <div className="row-actions">
          <button type="button" className="btn" onClick={onClose}>
            {pull.running ? 'Continuer en arrière-plan' : 'Fermer'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function PushDialog({
  projectId,
  onSettled,
  onClose,
}: {
  projectId: string;
  onSettled?: () => void;
  onClose: () => void;
}) {
  const [operation, setOperation] = useState<PushOperation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = useRef<Promise<PushOperation> | null>(null);
  const settled = useRef(false);
  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);
  const apply = useCallback((value: PushOperation | null): void => {
    setOperation(value);
    if (value?.finishedAt) {
      markOperationSeen(value.id);
      if (!settled.current) {
        settled.current = true;
        onSettledRef.current?.();
      }
    }
  }, []);
  useEffect(() => {
    let disposed = false;
    // Reuse the same request in React StrictMode; a double submission returns the running operation.
    start.current ??= apiParsed(apiPath`/api/projects/${projectId}/git/push`, parsePushOperation, {
      method: 'POST',
      body: JSON.stringify({ allowDirty: true }),
    });
    void start.current.then(
      (value) => {
        if (!disposed) apply(value);
      },
      (cause) => {
        if (!disposed) setError(errorMessage(cause));
      },
    );
    return () => {
      disposed = true;
    };
  }, [projectId, apply]);
  // Suivi tant que le push tourne ; une erreur de suivi l'interrompt.
  const load = useCallback(
    () => apiParsed(apiPath`/api/projects/${projectId}/git/push`, parseOptionalPushOperation),
    [projectId],
  );
  usePolling(load, 500, {
    enabled: operation?.status === 'running' && error === null,
    immediate: false,
    onData: apply,
    onError: (cause) => setError(errorMessage(cause)),
  });
  const running = !error && (!operation || operation.status === 'running');
  const syncing =
    running && Boolean(operation?.syncOutput) && operation!.remotes.every((remote) => remote.status === 'pending');
  const rebased = operation?.rebasedFrom != null && operation.head != null && operation.rebasedFrom !== operation.head;
  const headLabel = rebased
    ? `${operation.rebasedFrom!.slice(0, 8)} → ${operation.head!.slice(0, 8)}`
    : operation?.head?.slice(0, 8);
  const hasDetails = Boolean(operation?.syncOutput) || Boolean(operation?.remotes.some((remote) => remote.output));
  return (
    <Modal title="Push" onClose={onClose}>
      <div className="automatic-commit">
        <p className="automatic-commit-status">
          <ActivityStatus active={running}>
            {operation?.status === 'succeeded'
              ? operation.resolvedFiles && operation.resolvedFiles.length > 0
                ? 'Push terminé (rebase et conflits résolus par l’IA).'
                : operation.rebasedFrom
                  ? 'Push terminé (après rebase automatique).'
                  : 'Push terminé.'
              : operation?.status === 'failed'
                ? 'Le push a échoué.'
                : error
                  ? operation
                    ? 'Suivi du push interrompu.'
                    : 'Le push n’a pas pu démarrer.'
                  : syncing
                    ? 'Synchronisation avec l’upstream puis push…'
                    : 'Push vers les remotes…'}
          </ActivityStatus>
        </p>
        {operation?.branch ? (
          <p className="meta">
            Branche {operation.branch}
            {headLabel ? ` · ${headLabel}` : ''}
          </p>
        ) : null}
        {operation?.error ? (
          <p className="form-error" role="alert">
            {operation.error}
          </p>
        ) : null}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        {operation?.remotes.map((remote) => (
          <p className={remote.status === 'failed' ? 'form-error' : 'meta'} key={remote.remote}>
            {remote.remote} : {REMOTE_STATUS[remote.status]}
          </p>
        ))}
        {hasDetails ? (
          <details>
            <summary>Détails de l’opération</summary>
            {operation?.syncOutput ? (
              <div>
                <strong>rebase</strong>
                <pre>{operation.syncOutput}</pre>
              </div>
            ) : null}
            {operation?.remotes
              .filter((remote) => remote.output)
              .map((remote) => (
                <div key={remote.remote}>
                  <strong>{remote.remote}</strong>
                  <pre>{remote.output}</pre>
                </div>
              ))}
          </details>
        ) : null}
        <div className="row-actions">
          <button type="button" className="btn" onClick={onClose}>
            {running ? 'Continuer en arrière-plan' : 'Fermer'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function RepoReviewDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const prepare = useCallback(
    () => apiParsed(`/api/projects/${projectId}/git/prepare-review`, parsePreparedReview, { method: 'POST' }),
    [projectId],
  );
  const { value: review, error } = usePrepared(prepare);
  return (
    <LaunchDialog
      title="Périmètre de code review"
      projectId={projectId}
      ready={review !== null}
      error={error}
      initialPrompt="Recherche les bugs dans le périmètre préparé par Cerebro."
      launchDisabled={review?.scope === 'empty'}
      onLaunch={async (spec) => {
        await api(`/api/projects/${projectId}/git/review`, {
          method: 'POST',
          body: JSON.stringify({ reviewId: review!.id, launch: spec }),
        });
        onClose();
      }}
      onClose={onClose}
    >
      {review ? (
        <>
          <p>
            {review.scope} — HEAD {review.head ?? 'aucun commit'} — upstream {review.upstream ?? 'aucun'}
          </p>
          <p>{review.files.join(', ')}</p>
          <p>{review.commits.join(', ')}</p>
          <details>
            <summary>Contexte Git capturé</summary>
            <pre>{review.context || 'Aucun changement à relire.'}</pre>
          </details>
        </>
      ) : null}
    </LaunchDialog>
  );
}

export function SessionReviewDialog({
  sessionId,
  projectId,
  onClose,
}: {
  sessionId: string;
  projectId: string;
  onClose: () => void;
}) {
  const prepare = useCallback(
    () => apiParsed(`/api/sessions/${sessionId}/git/prepare-commit`, parseSessionGitSnapshot, { method: 'POST' }),
    [sessionId],
  );
  const { value: snapshot, error } = usePrepared(prepare);
  // Sélection proposée par défaut tant que l'utilisateur ne l'a pas modifiée.
  const [edited, setEdited] = useState<string | null>(null);
  const selection =
    edited ??
    (snapshot
      ? JSON.stringify(
          {
            snapshotId: snapshot.id,
            selection: snapshot.files.filter((f) => !f.warnings.length).map((f) => ({ path: f.path, all: true })),
            commits: snapshot.provenance.commits.filter((c) => c.certainty === 'workspace').map((c) => c.hash),
            acknowledged: [],
          },
          null,
          2,
        )
      : '');
  return (
    <LaunchDialog
      title="Périmètre de review de la session"
      projectId={projectId}
      ready={snapshot !== null}
      error={error}
      initialPrompt="Review du périmètre sélectionné"
      onLaunch={async (spec) => {
        await api(`/api/sessions/${sessionId}/git/review`, {
          method: 'POST',
          body: JSON.stringify({ selection: JSON.parse(selection), launch: spec }),
        });
        onClose();
      }}
      onClose={onClose}
    >
      {snapshot ? (
        <>
          <p>{snapshot.scopeNotice}</p>
          {snapshot.files.map((f) => (
            <details key={f.path}>
              <summary>
                {f.path} — {f.warnings.join(' ; ')}
              </summary>
              <pre>{f.diff}</pre>
              {f.hunks.map((h) => (
                <p key={h.id}>Hunk : {h.id}</p>
              ))}
            </details>
          ))}
          {snapshot.provenance.commits.map((c) => (
            <p key={c.hash}>
              {c.hash} — {c.title} ({c.certainty})
            </p>
          ))}
          <p>
            Choisissez les fichiers/hunks et commits explicitement. Confirmez les chemins ou hashes incertains dans
            acknowledged.
          </p>
          <textarea
            aria-label="Sélection de review JSON"
            rows={12}
            value={selection}
            onChange={(e) => setEdited(e.target.value)}
          />
        </>
      ) : null}
    </LaunchDialog>
  );
}

interface SessionGitActionProps {
  sessionId: string;
  part: 'review' | 'commit';
  /** The window is closed: the menu that holds the button closes too. */
  onDone: () => void;
}

// `review` : « Code review » ; `commit` : « Commit / push », deux lignes du menu « … » de l'en-tête de session.
export function SessionGitActions({ sessionId, part, onDone }: SessionGitActionProps) {
  // Une autre session repart d'un état vierge : ni le contexte ni le dialogue de la précédente. Changer de machine
  // remonte déjà tout l'arbre (StoreProvider par machine, App.tsx).
  return <SessionGitActionsPanel key={sessionId} sessionId={sessionId} part={part} onDone={onDone} />;
}

/** Dossier Git d'une session (partagé, copie isolée ou copie retirée), lu au montage : le composant appelant est remonté par session. */
export function useSessionGitContext(sessionId: string): {
  context: SessionGitContext | null;
  error: string | null;
} {
  const [context, setContext] = useState<SessionGitContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    void apiParsed(apiPath`/api/sessions/${sessionId}/git/context`, parseSessionGitContext)
      .then((value) => {
        if (!disposed) setContext(value);
      })
      .catch((cause) => {
        if (!disposed) setError(errorMessage(cause));
      });
    return () => {
      disposed = true;
    };
  }, [sessionId]);
  return { context, error };
}

function SessionGitActionsPanel({ sessionId, part, onDone }: SessionGitActionProps) {
  const { sessions } = useStore();
  const session = sessions.find((s) => s.id === sessionId);
  const [open, setOpen] = useState<'review' | 'commit' | null>(null);
  const { context, error: contextError } = useSessionGitContext(sessionId);
  if (!session) return null;
  const close = (): void => {
    setOpen(null);
    onDone();
  };
  const shared = context?.mode === 'shared';
  return (
    <>
      {part === 'review' ? (
        <button
          type="button"
          className="sv-menu-item"
          title={
            shared
              ? 'Code review du projet : tous les changements du dossier partagé'
              : 'Code review des changements de cette conversation'
          }
          disabled={!context || context.mode === 'removed'}
          onClick={() => setOpen('review')}
        >
          <ReviewIcon />
          {shared ? 'Code review du projet' : 'Code review'}
        </button>
      ) : (
        <button
          type="button"
          className="sv-menu-item"
          disabled={!context || context.mode === 'removed'}
          title={`${shared ? 'Commit / push du projet' : 'Commit / push'}. ${
            contextError ??
            (shared
              ? 'Traite tous les changements du dossier partagé du projet, y compris ceux des autres conversations.'
              : context?.mode === 'removed'
                ? 'La copie de travail de cette conversation a été retirée.'
                : 'Traite les changements vérifiables de la copie de cette conversation.')
          }`}
          onClick={() => setOpen('commit')}
        >
          <CommitPushIcon />
          {shared ? 'Commit / push du projet' : 'Commit / push'}
        </button>
      )}
      {contextError && part === 'review' ? <span className="form-error">{contextError}</span> : null}
      {open === 'commit' ? (
        <AutomaticCommitDialog
          projectId={session.projectId}
          endpoint={shared ? undefined : `/api/sessions/${sessionId}/git`}
          scopeLabel={
            shared
              ? 'Tous les changements du dossier partagé du projet'
              : 'Changements de la copie de cette conversation'
          }
          onClose={close}
        />
      ) : null}
      {open === 'review' ? (
        shared ? (
          <RepoReviewDialog projectId={session.projectId} onClose={close} />
        ) : (
          <SessionReviewDialog sessionId={sessionId} projectId={session.projectId} onClose={close} />
        )
      ) : null}
    </>
  );
}
