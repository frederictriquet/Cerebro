import { FilesIcon, ResizeIcon } from './SessionIcons.tsx';
import { SessionFilesPanel } from './SessionFiles.tsx';
import { appendToMessage } from './session-files.ts';
import { ClaimTaskButton, SessionBacklogPanel, useSessionBacklogTasks } from './ClaimControls.tsx';
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useLatest } from './use-latest.ts';
import { FindingsNotice, FindingsPanel } from './Findings.tsx';
import { apiParsed, uploadImage } from './api.ts';
import { useAsyncAction } from './async-action.ts';
import { AttachmentStrip, useAttachedField } from './attachments.tsx';
import { AddTaskDialog, LaunchSessionDialog } from './Dialog.tsx';
import {
  displayStatus,
  errorMessage,
  MODE_LABEL,
  SESSION_TASKS_STATE_LABEL,
  STATUS_LABEL,
  sessionTitle,
} from './format.ts';
import { SessionGitActions } from './GitActions.tsx';
import { SessionActions } from './SessionActions.tsx';
import { SessionCouncilButton } from './SessionCouncil.tsx';
import { SlackWatchesPanel, slackWatchSummary, useSlackWatchList } from './SlackWatches.tsx';
import { PipelineWatchesPanel, sessionPipelineWatches, usePipelineWatchList } from './PipelineWatches.tsx';
import { ModeText } from './ModeIcon.tsx';
import { SessionMeta, attentionTone } from './SessionMeta.tsx';
import { SessionPeerName } from './SessionPeerName.tsx';
import { SessionPin } from './SessionPin.tsx';
import { SessionProtection } from './SessionProtection.tsx';
import { go, href, parseHash, replaceRoute } from './route.ts';
import { sessionIsWatched } from './notify.ts';
import { useNow, usePolling } from './polling.tsx';
import { StatusDot } from './StatusDot.tsx';
import { useStoredFlag } from './storage.ts';
import { SessionTasksPanel, useSessionTasks, sessionTasksState } from './SessionTasks.tsx';
import { useStore } from './store.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { Term, type TermApi } from './Term.tsx';
import { removedCopyNotice } from './WorktreeLabel.tsx';
import { SessionEpicBadge } from './SessionEpicBadge.tsx';
import { parseSavedReports, type SavedReport } from '../../shared/backlog.ts';
import { parseProvenance, type Provenance } from '../../shared/git.ts';

type SessionDrawer = 'provenance' | 'findings' | 'tasks' | 'backlog' | 'slack' | 'pipelines' | null;

function useFindingsReports(sessionId: string) {
  const [reports, setReports] = useState<SavedReport[]>([]);
  const fetchReports = useCallback(
    () => apiParsed(`/api/sessions/${sessionId}/findings`, parseSavedReports),
    [sessionId],
  );
  useEffect(() => setReports([]), [sessionId]);
  const refresh = usePolling(fetchReports, 3000, { onData: setReports });
  return { reports, refresh };
}

function useProvenance(sessionId: string) {
  const [data, setData] = useState<Provenance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async (): Promise<void> => {
    try {
      setData(await apiParsed(`/api/sessions/${sessionId}/provenance`, parseProvenance));
      setError(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, [sessionId]);
  useEffect(() => {
    setData(null);
    setError(null);
    void refresh();
  }, [refresh]);
  return { data, error, refresh };
}

const WORKSPACE_PILL: Record<Provenance['workspace']['mode'], { label: string; title: string }> = {
  isolated: {
    label: 'copie isolée',
    title: 'Cette conversation travaille dans sa propre copie du dépôt (worktree), sur sa propre branche',
  },
  shared: {
    label: 'dossier partagé',
    title: 'Cette conversation travaille directement dans le dossier du projet, partagé avec les autres conversations',
  },
  unknown: {
    label: 'provenance inconnue',
    title: 'Cerebro ne sait pas attribuer les changements à cette conversation',
  },
};

function ProvenancePanel({ data, error, refresh }: ReturnType<typeof useProvenance>) {
  return (
    <>
      {error ? <p className="form-error">{error}</p> : null}
      {data ? (
        <>
          <p>
            {data.workspace.path} — branche {data.workspace.branch ?? 'partagée'}
          </p>
          {data.workspace.mode === 'shared' ? (
            <p>
              Cette conversation utilise le dossier du projet et sa branche courante, partagés avec les autres
              conversations qui y travaillent directement. Ses actions Git portent sur le projet entier.
            </p>
          ) : (
            <>
              <p>{data.workspace.reason}</p>
              <p className="hint">{data.warning}</p>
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function PencilIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

function TitleEditor({ sessionId, title }: { sessionId: string; title: string }) {
  const { renameSession } = useStore();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);
  const { run: rename } = useAsyncAction(
    async (next: string) => {
      await renameSession(sessionId, next);
      setEditing(false);
    },
    { fallback: 'Renommage impossible', onError: setError },
  );

  useEffect(() => {
    if (!editing) setDraft(title);
  }, [title, editing]);

  const cancel = (): void => {
    saving.current = false;
    setEditing(false);
    setDraft(title);
    setError(null);
  };

  const save = async (): Promise<void> => {
    const next = draft.trim();
    if (next.length === 0) {
      saving.current = false;
      setError('Le titre ne peut pas être vide');
      return;
    }
    if (next.length > 120) {
      saving.current = false;
      setError('120 caractères maximum');
      return;
    }
    if (next === title) {
      saving.current = false;
      setEditing(false);
      setError(null);
      return;
    }
    saving.current = true;
    await rename(next);
    saving.current = false;
  };

  const startEditing = (): void => {
    saving.current = false;
    setEditing(true);
  };

  if (!editing) {
    return (
      <>
        <h1 title="Double-clic pour renommer" onDoubleClick={startEditing}>
          {sessionTitle(title)}
        </h1>
        <button type="button" className="btn icon" aria-label="Renommer" onClick={startEditing}>
          <PencilIcon />
        </button>
      </>
    );
  }

  return (
    <form
      className="title-edit-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <input
        className="title-edit"
        autoFocus
        value={draft}
        maxLength={120}
        aria-label="Titre de la session"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (!saving.current) cancel();
        }}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            saving.current = true;
            void save();
          }
        }}
      />
      {error ? <p className="form-error">{error}</p> : null}
    </form>
  );
}

function ImageIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  );
}

function QuickReply({
  sessionId,
  disabled,
  send,
  insert,
  onInserted,
}: {
  sessionId: string;
  disabled: boolean;
  send: (data: string) => boolean;
  // Text appended by the « Fichiers » panel, consumed at once: `onInserted` clears it.
  insert: string | null;
  onInserted: () => void;
}) {
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const disabledRef = useLatest(disabled);

  // [SPEC: Interface › Vue session desktop, panneau « Fichiers »] quote appended, caret at the end for the request.
  useEffect(() => {
    if (insert === null) return;
    setText((current) => appendToMessage(current, insert));
    setNote(null);
    onInserted();
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }, [insert, onInserted]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // « [Image #N] » est inséré au curseur ; le chemin réel est substitué à l'envoi.
  const { images, attach, fieldProps, stripProps } = useAttachedField({
    upload: (image) => uploadImage(sessionId, image),
    text,
    setText: (change) => {
      setText(change);
      setNote(null);
    },
    onError: (message) => {
      if (mounted.current) setNote(message);
    },
  });

  const onSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (disabled || sending || images.pending || text.trim().length === 0) return;
    const value = images.expand(text);
    setNote(null);
    if (!send(value)) {
      setNote('Terminal non connecté');
      return;
    }
    setText('');
    images.reset();
    setSending(true);
    // Deux messages distincts : certaines TUI ignorent l'Entrée collée au texte.
    await delay(150);
    if (!mounted.current) return;
    if (!disabledRef.current && !send('\r')) setNote('Entrée non envoyée');
    setSending(false);
  };

  return (
    <div className="quick-bar">
      <form className="quick-send" onSubmit={(e) => void onSubmit(e)}>
        <input
          ref={inputRef}
          value={text}
          disabled={disabled || sending}
          autoComplete="off"
          placeholder="Envoyer un message (Ctrl+V pour joindre une capture d’écran)"
          aria-label="Envoyer un message"
          {...fieldProps}
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) attach(file, inputRef.current);
          }}
        />
        <button
          type="button"
          className="btn icon"
          aria-label="Joindre une image"
          title="Joindre une image"
          disabled={disabled || sending}
          onClick={() => fileRef.current?.click()}
        >
          <ImageIcon />
        </button>
        <button
          type="submit"
          className="btn primary"
          disabled={disabled || sending || images.pending || text.trim().length === 0}
        >
          Envoyer
        </button>
      </form>
      <AttachmentStrip {...stripProps} />
      {note ? <p className="form-error">{note}</p> : null}
      <p className="quick-keys-hint">
        <kbd>Échap</kbd> retour au projet · <kbd>Maj</kbd>+<kbd>Échap</kbd> envoie Échap à l’agent
      </p>
    </div>
  );
}

export function SessionView({ sessionId }: { sessionId: string }) {
  const {
    sessions,
    projects,
    agents,
    killSession,
    refreshSession,
    resumeSession,
    deleteSession,
    markSeen,
    createSession,
  } = useStore();
  const session = sessions.find((s) => s.id === sessionId);
  const project = session ? projects.find((p) => p.id === session.projectId) : undefined;
  const [error, setError] = useState<string | null>(null);
  const { run: act } = useAsyncAction((fn: () => Promise<unknown>) => fn(), {
    fallback: 'Action impossible',
    onError: setError,
  });
  const now = useNow();
  const live = session !== undefined && session.status !== 'exited';
  const termApi = useRef<TermApi | null>(null);
  const onApi = useCallback((api: TermApi | null) => {
    termApi.current = api;
  }, []);
  const send = useCallback((data: string): boolean => {
    const api = termApi.current;
    if (!api) return false;
    return api.sendInput(data);
  }, []);
  const [hasSelection, setHasSelection] = useState(false);
  const [filesOpen, setFilesOpen] = useStoredFlag('cerebro.sessionFilesOpen', false);
  const [quoteInsert, setQuoteInsert] = useState<string | null>(null);
  const clearQuoteInsert = useCallback(() => setQuoteInsert(null), []);
  // Texte capturé au clic : la sélection xterm peut changer pendant que la modale est ouverte.
  const [selectionAction, setSelectionAction] = useState<{ kind: 'session' | 'task'; text: string } | null>(null);
  const openSelection = (kind: 'session' | 'task'): void => {
    const text = termApi.current?.getSelection() ?? '';
    if (text !== '') setSelectionAction({ kind, text });
  };
  const provenance = useProvenance(sessionId);
  const findings = useFindingsReports(sessionId);
  const sessionTasks = useSessionTasks(sessionId);
  const taskState = sessionTasksState(sessionTasks.tasks);
  const backlogTasks = useSessionBacklogTasks(sessionId);
  const slackWatches = useSlackWatchList();
  const pipelineWatches = usePipelineWatchList();
  const [drawer, setDrawer] = useState<SessionDrawer>(null);
  const showDrawer = (next: SessionDrawer): void => {
    const route = parseHash(window.location.hash);
    if (
      next !== 'findings' &&
      route.kind === 'session' &&
      route.sessionId === sessionId &&
      route.panel === 'findings'
    ) {
      replaceRoute(`#/s/${sessionId}`);
    }
    setDrawer(next);
  };
  const toggleDrawer = (next: Exclude<SessionDrawer, null>): void => showDrawer(drawer === next ? null : next);

  useEffect(() => {
    setDrawer(null);
    const onNavigate = (): void => {
      const route = parseHash(window.location.hash);
      if (route.kind === 'session' && route.sessionId === sessionId)
        setDrawer(route.panel === 'findings' ? 'findings' : null);
    };
    onNavigate();
    window.addEventListener('hashchange', onNavigate);
    return () => window.removeEventListener('hashchange', onNavigate);
  }, [sessionId]);

  useEffect(() => {
    void markSeen(sessionId);
  }, [sessionId, markSeen]);

  // Une alerte arrivée fenêtre cachée ou non focalisée reste « À traiter » ; elle est acquittée
  // quand l'utilisateur revient effectivement sur la session.
  const attention = session?.attention === true;
  useEffect(() => {
    if (!attention) return;
    const acknowledge = (): void => {
      if (sessionIsWatched(sessionId)) void markSeen(sessionId);
    };
    window.addEventListener('focus', acknowledge);
    document.addEventListener('visibilitychange', acknowledge);
    return () => {
      window.removeEventListener('focus', acknowledge);
      document.removeEventListener('visibilitychange', acknowledge);
    };
  }, [attention, sessionId, markSeen]);

  if (!session) {
    return (
      <div className="pane padded">
        <p className="empty-hint">Session introuvable.</p>
        <a href={href('#/')}>Retour</a>
      </div>
    );
  }

  const shown = displayStatus(session, now);
  const slack = slackWatchSummary(slackWatches, [session]);
  const pipelines = sessionPipelineWatches(pipelineWatches, session.id);
  const copyNotice = removedCopyNotice(session.worktree);

  return (
    <div className="pane session-pane">
      <header className="session-head">
        <div className="session-head-main">
          <div className="session-title-row">
            <StatusDot status={shown} title={STATUS_LABEL[shown]} />
            <TitleEditor key={session.id} sessionId={session.id} title={session.title} />
          </div>
          <p className="session-meta">
            <SessionMeta
              session={session}
              status={shown}
              beforeStatus={
                <>
                  <span className="pill">
                    <ModeText mode={session.mode} text={MODE_LABEL[session.mode]} />
                  </span>
                  {session.model !== null ? (
                    <span className="pill">
                      {agents.find((a) => a.agent === session.agent)?.models.find((m) => m.value === session.model)
                        ?.label ?? session.model}
                    </span>
                  ) : null}
                  {session.effort !== null ? <span className="pill">effort {session.effort}</span> : null}
                  {provenance.data ? (
                    <button
                      type="button"
                      className={`pill pill-toggle${drawer === 'provenance' ? ' active' : ''}`}
                      aria-expanded={drawer === 'provenance'}
                      title={`${WORKSPACE_PILL[provenance.data.workspace.mode].title} — cliquer pour le détail`}
                      onClick={() => toggleDrawer('provenance')}
                    >
                      {WORKSPACE_PILL[provenance.data.workspace.mode].label}
                    </button>
                  ) : null}
                </>
              }
              afterStatus={
                <>
                  <button
                    type="button"
                    className={`pill pill-toggle session-tasks-indicator${drawer === 'tasks' ? ' active' : ''}`}
                    data-state={sessionTasks.error ? 'empty' : taskState}
                    aria-expanded={drawer === 'tasks'}
                    title={`${sessionTasks.error ? 'Suivi indisponible' : SESSION_TASKS_STATE_LABEL[taskState]} · nombre terminé / total`}
                    aria-label={`Sous-tâches : ${sessionTasks.error ? 'suivi indisponible' : SESSION_TASKS_STATE_LABEL[taskState]}`}
                    onClick={() => toggleDrawer('tasks')}
                  >
                    Sous-tâches
                    {sessionTasks.loaded
                      ? ` · ${sessionTasks.tasks.filter((task) => task.status === 'done').length}/${sessionTasks.tasks.length}`
                      : ''}
                    {sessionTasks.tasks.some((task) => task.status === 'blocked') ? ' · blocage' : ''}
                    {sessionTasks.error ? ' · indisponible' : ''}
                  </button>
                  {backlogTasks.length > 0 ? (
                    <button
                      type="button"
                      className={`pill pill-toggle${drawer === 'backlog' ? ' active' : ''}`}
                      aria-expanded={drawer === 'backlog'}
                      title="Tâches du backlog confiées à cette session · nombre terminé / total"
                      onClick={() => toggleDrawer('backlog')}
                    >
                      Backlog · {backlogTasks.filter((task) => task.status === 'done').length}/{backlogTasks.length}
                    </button>
                  ) : null}
                  {slack.visible ? (
                    <button
                      type="button"
                      className={`pill pill-toggle${drawer === 'slack' ? ' active' : ''}`}
                      aria-expanded={drawer === 'slack'}
                      title="Fils et canaux Slack surveillés pour cette session"
                      onClick={() => toggleDrawer('slack')}
                    >
                      Fils Slack · {slack.shown.length}
                      {slackWatches.error ? ' · indisponible' : ''}
                    </button>
                  ) : null}
                  {pipelines.length > 0 ? (
                    <button
                      type="button"
                      className={`pill pill-toggle${drawer === 'pipelines' ? ' active' : ''}`}
                      aria-expanded={drawer === 'pipelines'}
                      title="Pipelines GitLab et runs GitHub Actions surveillés pour cette session (cerebro-pipeline-watch)"
                      onClick={() => toggleDrawer('pipelines')}
                    >
                      Pipelines · {pipelines.length}
                      {pipelines.some((watch) => watch.failures > 0) ? ' · erreur' : ''}
                    </button>
                  ) : null}
                </>
              }
            >
              <SessionEpicBadge session={session} />
              {project ? (
                <a className="project-crumb" href={href(`#/p/${project.id}`)}>
                  {project.name}
                </a>
              ) : null}
              {session.status === 'exited' && session.exitCode !== null ? (
                <span className="pill">code {session.exitCode}</span>
              ) : null}
            </SessionMeta>
          </p>
        </div>
        <div className="session-toggles">
          <button
            type="button"
            className={`icon-btn session-files-toggle${filesOpen ? ' active' : ''}`}
            aria-pressed={filesOpen}
            aria-label="Fichiers"
            title="Fichiers : lire les fichiers du dossier de la session à côté du terminal"
            onClick={() => setFilesOpen(!filesOpen)}
          >
            <FilesIcon />
          </button>
          <SessionPeerName key={session.id} session={session} onError={setError} />
          <SessionCouncilButton session={session} onError={setError} />
          <SessionGitActions sessionId={session.id} part="review" />
          <SessionGitActions sessionId={session.id} part="commit" />
          {live ? (
            <button
              type="button"
              className="icon-btn"
              aria-label="Redimensionner"
              title="Redimensionner : réajuster le terminal à cette fenêtre et forcer la session à se redessiner"
              onClick={() => {
                if (!termApi.current?.refreshSize()) setError('Terminal non connecté : dimensions non rafraîchies');
              }}
            >
              <ResizeIcon />
            </button>
          ) : null}
          <SessionActions
            session={session}
            emphasizeResume
            explainDelete
            icons
            onKill={() => void act(() => killSession(session.id))}
            onResume={() => void act(() => resumeSession(session.id))}
            onDelete={() => {
              const deletedId = session.id;
              const projectHome = project ? `#/p/${project.id}` : '#/';
              void act(async () => {
                await deleteSession(deletedId);
                // Pendant le délai de rétractation, l'utilisateur a pu ouvrir une autre page : il y reste.
                const route = parseHash(window.location.hash);
                if (route.kind === 'session' && route.sessionId === deletedId) go(projectHome);
              });
            }}
          />
          <SessionPin session={session} onError={setError} />
          <SessionProtection session={session} onError={setError} />
        </div>
        <div className="session-head-actions">
          {session.attentionReason ? (
            <span className={`session-head-reason ${attentionTone(session)}`} title={session.attentionReason}>
              {session.attentionReason}
            </span>
          ) : null}
          <div className="row-actions">
            <ClaimTaskButton session={session} onError={setError} />
          </div>
        </div>
      </header>
      {error ? <p className="form-error session-error">{error}</p> : null}
      {session.status === 'exited' && copyNotice !== null ? (
        <p className="session-notice" role="status">
          {copyNotice}
        </p>
      ) : null}
      <ErrorBoundary zone="Findings" resetKey={session.id}>
        <FindingsNotice
          reports={findings.reports}
          expanded={drawer === 'findings'}
          onToggle={() => toggleDrawer('findings')}
        />
      </ErrorBoundary>
      {drawer === 'tasks' ||
      drawer === 'provenance' ||
      drawer === 'backlog' ||
      (drawer === 'slack' && slack.visible) ||
      (drawer === 'pipelines' && pipelines.length > 0) ? (
        <section className="session-drawer">
          <button
            type="button"
            className="btn session-drawer-close"
            aria-label="Fermer"
            onClick={() => showDrawer(null)}
          >
            ×
          </button>
          <ErrorBoundary zone="Panneau" resetKey={`${session.id}:${drawer}`}>
            {drawer === 'tasks' ? (
              <SessionTasksPanel key={session.id} {...sessionTasks} sessionStatus={session.status} />
            ) : drawer === 'backlog' ? (
              <SessionBacklogPanel session={session} tasks={backlogTasks} />
            ) : drawer === 'slack' ? (
              <SlackWatchesPanel state={slackWatches} sessions={[session]} showSession={false} inDrawer />
            ) : drawer === 'pipelines' ? (
              <PipelineWatchesPanel state={pipelineWatches} sessionId={session.id} />
            ) : (
              <ProvenancePanel {...provenance} />
            )}
          </ErrorBoundary>
        </section>
      ) : null}
      {/* Findings à droite du terminal : il garde sa hauteur ; le panneau se replie en languette. */}
      <div className="session-body">
        {filesOpen ? (
          <ErrorBoundary zone="Fichiers" resetKey={session.id}>
            <SessionFilesPanel key={session.id} sessionId={session.id} live={live} onCite={setQuoteInsert} />
          </ErrorBoundary>
        ) : null}
        <div className="term-wrap">
          <Term
            key={`${session.id}:${live ? 'live' : 'exited'}`}
            sessionId={session.id}
            onApi={onApi}
            onSelectionChange={setHasSelection}
            onEscape={() => go(project ? `#/p/${project.id}` : '#/')}
            onExit={live ? () => void refreshSession(session.id) : undefined}
          />
          {hasSelection ? (
            // preventDefault au mousedown : le clic ne doit pas effacer la sélection du terminal.
            <div className="selection-bar" onMouseDown={(e) => e.preventDefault()}>
              <button type="button" className="btn" onClick={() => openSelection('session')}>
                Nouvelle session
              </button>
              <button type="button" className="btn" onClick={() => openSelection('task')}>
                Ajouter au backlog
              </button>
            </div>
          ) : null}
        </div>
        {drawer === 'findings' ? (
          <aside id="session-findings" className="session-side findings-drawer" aria-label="Résultats de la review">
            <button
              type="button"
              className="btn session-drawer-close"
              aria-label="Masquer le panneau vers la droite"
              title="Masquer le panneau"
              onClick={() => showDrawer(null)}
            >
              ›
            </button>
            <ErrorBoundary zone="Panneau" resetKey={`${session.id}:findings`}>
              <FindingsPanel
                key={session.id}
                sessionId={session.id}
                epic={session.epic}
                reports={findings.reports}
                refresh={findings.refresh}
              />
            </ErrorBoundary>
          </aside>
        ) : findings.reports.length > 0 ? (
          <button
            type="button"
            className="session-side-tab"
            aria-expanded="false"
            aria-controls="session-findings"
            title="Afficher les résultats de la review"
            onClick={() => showDrawer('findings')}
          >
            <span aria-hidden="true">‹</span>
            {session.pendingFindings > 0 ? <span className="count">{session.pendingFindings}</span> : null}
            <span className="session-side-tab-label">Résultats de la review</span>
          </button>
        ) : null}
      </div>
      {selectionAction?.kind === 'session' ? (
        <LaunchSessionDialog
          title="Nouvelle session depuis la sélection"
          projectId={session.projectId}
          initialPrompt={selectionAction.text}
          onClose={() => setSelectionAction(null)}
          onLaunch={async (spec) => {
            const created = await createSession(session.projectId, spec);
            setSelectionAction(null);
            go(`#/s/${created.id}`);
          }}
        />
      ) : null}
      {selectionAction?.kind === 'task' ? (
        <AddTaskDialog
          projectId={session.projectId}
          initialText={selectionAction.text}
          sourceSessionId={session.id}
          onClose={() => setSelectionAction(null)}
        />
      ) : null}
      <QuickReply
        key={session.id}
        sessionId={session.id}
        disabled={!live}
        send={send}
        insert={quoteInsert}
        onInserted={clearQuoteInsert}
      />
    </div>
  );
}
