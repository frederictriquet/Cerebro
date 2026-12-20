import { SessionFilesPanel } from './SessionFiles.tsx';
import { appendToMessage } from './session-files.ts';
import { ClaimTaskButton, SessionBacklogPanel, useSessionBacklogTasks } from './ClaimControls.tsx';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useLatest } from './use-latest.ts';
import { FindingsPanel } from './Findings.tsx';
import { apiParsed, uploadImage } from './api.ts';
import { useAsyncAction } from './async-action.ts';
import { AttachmentStrip, useAttachedField } from './attachments.tsx';
import { AddTaskDialog, LaunchSessionDialog } from './Dialog.tsx';
import { errorMessage, SESSION_TASKS_STATE_LABEL } from './format.ts';
import { SlackWatchesPanel, useSlackWatchList } from './SlackWatches.tsx';
import { slackWatchSummary } from './slack-watches-model.ts';
import { useDrawers } from './session-view/drawers.ts';
import { SessionHeader, useProvenance } from './session-view/SessionHeader.tsx';
import { Inspector, type InspectorTab, type InspectorTabInfo } from './session-view/Inspector.tsx';
import { SessionListPanel } from './session-view/SessionListPanel.tsx';
import { PipelineWatchesPanel, sessionPipelineWatches, usePipelineWatchList } from './PipelineWatches.tsx';
import { attentionTone } from './SessionMeta.tsx';
import { go, href, parseHash, replaceRoute } from './route.ts';
import { sessionIsWatched } from './notify.ts';
import { useNow, usePolling } from './polling.tsx';
import { useStoredFlag } from './storage.ts';
import { SessionTasksPanel, useSessionTasks, sessionTasksState } from './SessionTasks.tsx';
import { useStore } from './store.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { Term, type TermApi } from './Term.tsx';
import { removedCopyNotice } from './WorktreeLabel.tsx';
import { parseSavedReports, type SavedReport } from '../../shared/backlog.ts';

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

/** The address is `#/s/<id>/findings`: the Findings tab of the inspector is asked for. */
function opensFindings(sessionId: string): boolean {
  const route = parseHash(window.location.hash);
  return route.kind === 'session' && route.sessionId === sessionId && route.panel === 'findings';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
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
  const { sessions, projects, epics, killSession, refreshSession, resumeSession, markSeen, createSession } = useStore();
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
  // [SPEC-UI-5] In a narrow window the list and the inspector open as drawers over the terminal.
  const drawers = useDrawers(sessionId);
  const findings = useFindingsReports(sessionId);
  const sessionTasks = useSessionTasks(sessionId);
  const taskState = sessionTasksState(sessionTasks.tasks);
  const backlogTasks = useSessionBacklogTasks(sessionId);
  const slackWatches = useSlackWatchList();
  const pipelineWatches = usePipelineWatchList();
  // [SPEC-UI-5] The tab of the inspector. `#/s/<id>/findings` opens the Findings tab; leaving it clears that route.
  // The tab chosen stays when another session of the list is opened.
  const [tab, setTab] = useState<InspectorTab>(() => (opensFindings(sessionId) ? 'findings' : 'tasks'));
  const selectTab = (next: InspectorTab): void => {
    if (next !== 'findings' && opensFindings(sessionId)) replaceRoute(`#/s/${sessionId}`);
    setTab(next);
  };

  useEffect(() => {
    const openFindings = (): void => {
      if (opensFindings(sessionId)) setTab('findings');
    };
    openFindings();
    window.addEventListener('hashchange', openFindings);
    return () => window.removeEventListener('hashchange', openFindings);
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

  const slack = slackWatchSummary(slackWatches, [session]);
  const pipelines = sessionPipelineWatches(pipelineWatches, session.id);
  const copyNotice = removedCopyNotice(session.worktree);
  // As `Session.subtasks` and the list: cancelled sub-tasks are neither done nor part of the total.
  const counted = sessionTasks.tasks.filter((task) => task.status !== 'cancelled');
  const subtasksDone = counted.filter((task) => task.status === 'done').length;
  const backlogDone = backlogTasks.filter((task) => task.status === 'done').length;
  const projectName = project?.name ?? 'Projet';
  const projectSessions = sessions.filter((item) => item.projectId === session.projectId);
  const tabs: InspectorTabInfo[] = [
    {
      id: 'tasks',
      label: 'Suivi',
      badge: sessionTasks.error ? '!' : sessionTasks.loaded ? `${subtasksDone}/${counted.length}` : undefined,
      tone: taskState === 'blocked' ? 'alert' : undefined,
      title: `${sessionTasks.error ? 'Suivi indisponible' : SESSION_TASKS_STATE_LABEL[taskState]} · sous-tâches terminées / total`,
    },
    {
      id: 'backlog',
      label: 'Backlog',
      badge: backlogTasks.length > 0 ? `${backlogDone}/${backlogTasks.length}` : undefined,
      title: 'Tâches du backlog confiées à cette session · terminées / total',
    },
    {
      id: 'slack',
      label: 'Slack',
      badge: slack.visible ? String(slack.shown.length) : undefined,
      tone: slackWatches.error ? 'alert' : undefined,
      title: 'Fils et canaux Slack surveillés pour cette session',
    },
    {
      id: 'ci',
      label: 'CI',
      badge: pipelines.length > 0 ? String(pipelines.length) : undefined,
      tone: pipelines.some((watch) => watch.failures > 0) ? 'alert' : undefined,
      title: 'Pipelines GitLab et runs GitHub Actions surveillés pour cette session',
    },
    {
      id: 'findings',
      label: 'Findings',
      badge: session.pendingFindings > 0 ? String(session.pendingFindings) : undefined,
      tone: session.pendingFindings > 0 ? 'alert' : undefined,
      title: 'Résultats de la review de cette session',
    },
  ];
  const copySelection = async (): Promise<void> => {
    const text = termApi.current?.getSelection() ?? '';
    if (text === '') return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (cause) {
      setError(errorMessage(cause, 'Copie impossible'));
    }
  };

  return (
    <div ref={drawers.screen} className="pane session-pane session-screen" data-drawer={drawers.open ?? undefined}>
      <SessionListPanel
        sessions={projectSessions}
        epics={epics}
        currentId={session.id}
        scopeName={projectName}
        now={now}
      />
      <div className="session-center">
        <SessionHeader
          session={session}
          now={now}
          provenance={provenance}
          backlogTasks={backlogTasks}
          filesOpen={filesOpen}
          onToggleFiles={() => setFilesOpen(!filesOpen)}
          canResize={live}
          onResize={() => {
            if (!termApi.current?.refreshSize()) setError('Terminal non connecté : dimensions non rafraîchies');
          }}
          onOpenBacklog={() => selectTab('backlog')}
          drawer={drawers.open}
          onDrawer={drawers.toggle}
          onKill={() => void act(() => killSession(session.id))}
          onResume={() => void act(() => resumeSession(session.id))}
          onError={setError}
        />
        {session.attentionReason ? (
          <p className={`sv-reason ${attentionTone(session)}`} title={session.attentionReason}>
            {session.attentionReason}
          </p>
        ) : null}
        {error ? <p className="form-error session-error">{error}</p> : null}
        {session.status === 'exited' && copyNotice !== null ? (
          <p className="session-notice" role="status">
            {copyNotice}
          </p>
        ) : null}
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
                <button type="button" className="btn" onClick={() => void copySelection()}>
                  Copier
                </button>
              </div>
            ) : null}
          </div>
        </div>
        <QuickReply
          key={session.id}
          sessionId={session.id}
          disabled={!live}
          send={send}
          insert={quoteInsert}
          onInserted={clearQuoteInsert}
        />
      </div>
      <Inspector tabs={tabs} active={tab} onSelect={selectTab}>
        <ErrorBoundary zone="Inspecteur" resetKey={`${session.id}:${tab}`}>
          {tab === 'tasks' ? (
            <SessionTasksPanel key={session.id} {...sessionTasks} sessionStatus={session.status} />
          ) : tab === 'backlog' ? (
            backlogTasks.length > 0 ? (
              <SessionBacklogPanel session={session} tasks={backlogTasks} />
            ) : (
              <>
                <p className="empty-hint">Aucune tâche du backlog n’est confiée à cette session.</p>
                <ClaimTaskButton session={session} onError={setError} />
              </>
            )
          ) : tab === 'slack' ? (
            slack.visible ? (
              <SlackWatchesPanel state={slackWatches} sessions={[session]} showSession={false} inDrawer />
            ) : (
              <p className="empty-hint">Aucun fil Slack surveillé pour cette session.</p>
            )
          ) : tab === 'ci' ? (
            pipelines.length > 0 ? (
              <PipelineWatchesPanel state={pipelineWatches} sessionId={session.id} />
            ) : (
              <p className="empty-hint">Aucun pipeline surveillé pour cette session.</p>
            )
          ) : (
            <FindingsPanel
              key={session.id}
              sessionId={session.id}
              epic={session.epic}
              reports={findings.reports}
              refresh={findings.refresh}
            />
          )}
        </ErrorBoundary>
      </Inspector>
      {drawers.open !== null ? <div className="sv-drawer-backdrop" aria-hidden="true" onClick={drawers.close} /> : null}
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
    </div>
  );
}
