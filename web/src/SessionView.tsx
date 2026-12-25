import { SessionFilesPanel } from './SessionFiles.tsx';
import { ClaimTaskButton, SessionBacklogPanel, useSessionBacklogTasks } from './ClaimControls.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FindingsPanel } from './Findings.tsx';
import { apiParsed } from './api.ts';
import { useAsyncAction } from './async-action.ts';
import { QuickReply } from './QuickReply.tsx';
import type { InputOptions } from './session-input.ts';
import { AddTaskDialog, LaunchSessionDialog } from './Dialog.tsx';
import { errorMessage, SESSION_TASKS_STATE_LABEL } from './format.ts';
import { SlackWatchesPanel, useSlackWatchList } from './SlackWatches.tsx';
import { slackWatchSummary } from './slack-watches-model.ts';
import { useDrawers } from './session-view/drawers.ts';
import { findingsTabs } from './session-view/findings-tab.ts';
import { folderState } from './session-view/overview-model.ts';
import { useFolderGit } from './session-view/project-git.ts';
import { SessionOverview } from './session-view/SessionOverview.tsx';
import { SessionHeader, useProvenance } from './session-view/SessionHeader.tsx';
import { Inspector, type InspectorTab, type InspectorTabInfo } from './session-view/Inspector.tsx';
import { subscribedTopics, topicsTab } from './session-view/topics-tab.ts';
import { SessionListPanel } from './session-view/SessionListPanel.tsx';
import { PipelineWatchesPanel, sessionPipelineWatches, usePipelineWatchList } from './PipelineWatches.tsx';
import { attentionTone } from './SessionMeta.tsx';
import { go, href, parseHash, replaceRoute } from './route.ts';
import { sessionIsWatched } from './notify.ts';
import { useNow, usePolling } from './polling.tsx';
import { QuotaProposalNotice } from './QuotaProposalNotice.tsx';
import { useStoredFlag } from './storage.ts';
import { SessionTasksPanel, useSessionTasks, sessionTasksState } from './SessionTasks.tsx';
import { useStore } from './store.tsx';
import { SessionTopics } from './topics/SessionTopics.tsx';
import { useTopicList } from './topics/useTopicList.ts';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { Term, type TermApi } from './Term.tsx';
import { nextRefusal, type InputRefusal } from './input-refusal.ts';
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
  const send = useCallback((data: string, options?: InputOptions): boolean => {
    const api = termApi.current;
    if (!api) return false;
    return api.sendInput(data, options);
  }, []);
  const [hasSelection, setHasSelection] = useState(false);
  // [SPEC-UI-5] The last text the server refused to write, told next to the field « Envoyer un message ».
  const [refused, setRefused] = useState<{ sessionId: string; refusal: InputRefusal } | null>(null);
  const refusal = refused?.sessionId === sessionId ? refused.refusal : null;
  const onInputRefused = useCallback(
    (reason: string) =>
      setRefused((last) => ({
        sessionId,
        refusal: nextRefusal(last?.sessionId === sessionId ? last.refusal : null, reason),
      })),
    [sessionId],
  );
  const [filesOpen, setFilesOpen] = useStoredFlag('cerebro.sessionFilesOpen', true);
  const [quoteInsert, setQuoteInsert] = useState<string | null>(null);
  const clearQuoteInsert = useCallback(() => setQuoteInsert(null), []);
  // Texte capturé au clic : la sélection xterm peut changer pendant que la modale est ouverte.
  const [selectionAction, setSelectionAction] = useState<{ kind: 'session' | 'task'; text: string } | null>(null);
  const openSelection = (kind: 'session' | 'task'): void => {
    const text = termApi.current?.getSelection() ?? '';
    if (text !== '') setSelectionAction({ kind, text });
  };
  const provenance = useProvenance(sessionId);
  // [SPEC-UI-5] The branch and the modified files of the project's own folder come from its Git state.
  const folderGit = useFolderGit(session?.projectId ?? '', provenance.data?.workspace.mode === 'shared');
  // [SPEC-UI-5] In a narrow window the list and the inspector open as drawers over the terminal.
  const drawers = useDrawers(sessionId);
  const findings = useFindingsReports(sessionId);
  const sessionTasks = useSessionTasks(sessionId);
  const taskState = sessionTasksState(sessionTasks.tasks);
  const backlogTasks = useSessionBacklogTasks(sessionId);
  const slackWatches = useSlackWatchList();
  const pipelineWatches = usePipelineWatchList();
  // [SPEC-TP-7] The topics, without the items « À classer »: the tab says how many the session reads.
  const topics = useTopicList(false);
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
    topicsTab(topics, subscribedTopics(topics.topics, session.id).length),
    ...findingsTabs(session.pendingFindings, findings.reports.length, tab),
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
          folderBranch={folderState(provenance.data?.workspace, [], folderGit?.git ?? null).branch}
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
        <QuotaProposalNotice key={`quota:${session.id}`} subject={{ sessionId: session.id }} className="in-session" />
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
              onInputRefused={onInputRefused}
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
          refusal={refusal}
          send={send}
          insert={quoteInsert}
          onInserted={clearQuoteInsert}
        />
      </div>
      <Inspector tabs={tabs} active={tab} onSelect={selectTab}>
        <ErrorBoundary zone="Inspecteur" resetKey={`${session.id}:${tab}`}>
          {tab === 'tasks' ? (
            <>
              <SessionTasksPanel key={session.id} {...sessionTasks} sessionStatus={session.status} />
              <SessionOverview
                key={`overview:${session.id}`}
                session={session}
                provenance={provenance}
                folderGit={folderGit}
                backlogTasks={backlogTasks}
                subscribed={subscribedTopics(topics.topics, session.id)}
                now={now}
                onOpenTab={selectTab}
              />
            </>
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
          ) : tab === 'topics' ? (
            <SessionTopics
              session={session}
              state={topics}
              injectNews={project?.topicSettings.injectNews ?? null}
              projectName={(id) => projects.find((candidate) => candidate.id === id)?.name ?? 'Projet'}
              now={now}
            />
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
