import { lazy, Suspense, useCallback, useEffect, useState, type FormEvent } from 'react';
import { dismissPeerNotice, getPeerNotices, subscribeUnauthorized } from './api.ts';
import { setTasksView } from './backlog/tasks-view.ts';
import { BugReportWidget } from './bug-report/BugReportWidget.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { HomeView } from './HomeView.tsx';
import { Brand, TopBar } from './frame/TopBar.tsx';
import { PipelineProvider } from './pipeline/PipelineProvider.tsx';
import { MachineSettingsProvider } from './frame/MachineSettings.tsx';
import { NewSessionWindow } from './frame/NewSessionWindow.tsx';
import { Rail } from './frame/Rail.tsx';
import { railHash, routeProjectId, routeSpace, scopeTabHash, visibleProjects } from './frame/scope.ts';
import { ShortcutHint } from './frame/ShortcutHint.tsx';
import { StatusBar } from './frame/StatusBar.tsx';
import { useShortcuts } from './frame/useShortcuts.ts';
import { Palette, type NewSessionRequest } from './palette/Palette.tsx';
import { ProjectView } from './ProjectView.tsx';
import { usePinnedSessionRedirect } from './pinned-redirect.ts';
import { SessionView } from './SessionView.tsx';
import { MachineCompatNotice, MachineWatchProvider } from './MachineSwitcher.tsx';
import { isMobilePath } from './mobile/redirect.ts';
import { StoreProvider, useStore } from './store.tsx';
import { TodosProvider } from './todos-state.tsx';
import { go, useMachine, useRoute } from './route.ts';
import { NowProvider, usePolling } from './polling.tsx';
import { IntegrationsProvider } from './integrations/Integrations.tsx';
import { CopiesToIntegrateProvider } from './worktrees/CopiesToIntegrate.tsx';
import type { PeerNotice } from '../../shared/machine.ts';

// Chargée à part : la vue mobile n'alourdit pas le desktop.
const MobileShell = lazy(() => import('./mobile/MobileShell.tsx').then((module) => ({ default: module.MobileShell })));

function TokenScreen() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const field = event.currentTarget.elements.namedItem('token');
    const value = field instanceof HTMLInputElement ? field.value.trim() : '';
    if (value.length === 0) return;
    setError(null);
    setBusy(true);
    try {
      // Le serveur pose un cookie persistant : plus besoin de ressaisir le jeton.
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: value }),
      });
      if (res.ok) {
        window.location.reload();
        return;
      }
      setError(res.status === 401 ? 'Jeton invalide' : `Erreur ${res.status}`);
    } catch {
      setError('Serveur injoignable');
    }
    setBusy(false);
  };

  return (
    <div className="token-screen">
      <form className="card token-card" onSubmit={(e) => void submit(e)}>
        <h1>Token requis</h1>
        <p>Cette instance exige un jeton pour accéder à l'API. Il est mémorisé par ce navigateur.</p>
        <label>
          Jeton
          <input name="token" type="password" required autoFocus autoComplete="current-password" spellCheck={false} />
        </label>
        {error ? <p className="form-error">{error}</p> : null}
        <button type="submit" className="btn primary" disabled={busy}>
          Continuer
        </button>
      </form>
    </div>
  );
}

// Avertissements de prise de main Slack entre machines (attribution automatique, perte, conflit de nom).
function PeerNotices() {
  const { peersVersion } = useStore();
  const [notices, setNotices] = useState<PeerNotice[]>([]);

  // peersVersion relance le cycle : un changement de pairs se voit aussitôt.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- dépendance voulue : un nouveau fetcher relance usePolling.
  const load = useCallback(() => getPeerNotices(), [peersVersion]);
  usePolling(load, 15_000, {
    onData: setNotices,
    onError: () => {
      /* machine sans cette fonctionnalité : rien à afficher */
    },
  });

  if (notices.length === 0) return null;
  const dismiss = (id: string): void => {
    setNotices((list) => list.filter((notice) => notice.id !== id));
    void dismissPeerNotice(id).catch(() => {
      /* réapparaîtra au prochain rechargement */
    });
  };
  return (
    <div className="peer-notices">
      {notices.map((notice) => (
        <div key={notice.id} className="peer-notice" role="status">
          <span>{notice.text}</span>
          <button type="button" className="btn" onClick={() => dismiss(notice.id)}>
            OK
          </button>
        </div>
      ))}
    </div>
  );
}

function Shell() {
  const route = useRoute();
  const { sessions, projects } = useStore();
  const [navOpen, setNavOpen] = useState(false);
  // [SPEC-UI-10] [SPEC-UI-11] The window « Nouvelle session » is opened by « + Session » and by the palette, which brings
  // its text: the shell holds the one window.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newSession, setNewSession] = useState<NewSessionRequest | null>(null);
  usePinnedSessionRedirect(route);
  const projectId = routeProjectId(route, sessions);
  const { armed } = useShortcuts({
    onPalette: () => setPaletteOpen(true),
    onProject: (index) => {
      const project = visibleProjects(projects, projectId)[index];
      if (project === undefined) return false;
      go(scopeTabHash(route, project.id));
      return true;
    },
    // [SPEC-UI-11] « G puis T » opens the Tâches as a list and « G puis C » as a map: the view is the one of the machine,
    // which also answers when the space is already open (the address does not change then).
    onSpace: (space) => {
      if (space === 'tasks' || space === 'map') setTasksView(space === 'map' ? 'map' : 'list');
      go(railHash(projectId, space === 'map' ? 'tasks' : space));
    },
  });
  const space = routeSpace(route);
  const routeKey =
    route.kind === 'home'
      ? `home:${space ?? ''}`
      : route.kind === 'project'
        ? `p:${route.projectId}:${space ?? ''}`
        : route.kind === 'council'
          ? `c:${route.councilId}`
          : `s:${route.sessionId}`;

  useEffect(() => {
    setNavOpen(false);
  }, [routeKey]);

  return (
    <MachineSettingsProvider>
      <CopiesToIntegrateProvider>
        <PipelineProvider projectId={projectId}>
          <div className={`frame${navOpen ? ' nav-open' : ''}`}>
            <Brand navOpen={navOpen} onToggleNav={() => setNavOpen((open) => !open)} />
            <ErrorBoundary zone="Barre du haut" className="error-boundary-topbar">
              <TopBar
                route={route}
                projectId={projectId}
                onNewSession={() => setNewSession({ projectId })}
                onPalette={() => setPaletteOpen(true)}
              />
            </ErrorBoundary>
            {navOpen ? (
              <button
                type="button"
                className="nav-backdrop"
                aria-label="Fermer le menu"
                onClick={() => setNavOpen(false)}
              />
            ) : null}
            <ErrorBoundary zone="Rail des espaces" className="error-boundary-rail">
              <Rail route={route} projectId={projectId} onNavigate={() => setNavOpen(false)} />
            </ErrorBoundary>
            <main className="main" tabIndex={-1}>
              <ErrorBoundary zone="Bandeaux">
                <MachineCompatNotice />
                <PeerNotices />
              </ErrorBoundary>
              <ErrorBoundary zone="Vue principale" resetKey={routeKey}>
                {route.kind === 'project' ? (
                  <ProjectView
                    projectId={route.projectId}
                    space={space}
                    taskId={route.taskId}
                    topicId={route.topicId}
                  />
                ) : route.kind === 'session' ? (
                  <SessionView sessionId={route.sessionId} />
                ) : route.kind === 'council' ? (
                  <HomeView space="council" councilId={route.councilId} />
                ) : (
                  <HomeView space={space} topicId={route.topicId} />
                )}
              </ErrorBoundary>
            </main>
            <ErrorBoundary zone="Barre d’état" className="error-boundary-statusbar">
              <StatusBar />
            </ErrorBoundary>
          </div>
        </PipelineProvider>
        <ErrorBoundary zone="Palette" className="error-boundary-palette">
          {paletteOpen ? (
            <Palette scopeProjectId={projectId} onClose={() => setPaletteOpen(false)} onNewSession={setNewSession} />
          ) : null}
          {newSession === null ? null : (
            <NewSessionWindow
              projectId={newSession.projectId}
              {...(newSession.prompt === undefined ? {} : { initialPrompt: newSession.prompt })}
              onClose={() => setNewSession(null)}
            />
          )}
        </ErrorBoundary>
        {armed ? <ShortcutHint /> : null}
      </CopiesToIntegrateProvider>
    </MachineSettingsProvider>
  );
}

export function App() {
  const machine = useMachine();
  const [locked, setLocked] = useState(false);

  useEffect(() => subscribeUnauthorized(() => setLocked(true)), []);

  if (locked) return <TokenScreen />;
  const mobile = isMobilePath(window.location.pathname);

  return (
    <NowProvider>
      <MachineWatchProvider>
        {/* Clé par machine : changer de machine démonte tout l'arbre, donc les requêtes en vol d'un composant
            ne peuvent plus mettre à jour l'interface (React ignore les setState après démontage). Inutile de
            comparer apiBase() à celle du montage ; seuls les caches de module doivent inclure la machine dans leur clé. */}
        <StoreProvider key={machine ?? 'local'}>
          {mobile ? (
            <Suspense fallback={null}>
              <MobileShell />
            </Suspense>
          ) : (
            <TodosProvider>
              <IntegrationsProvider>
                <Shell />
              </IntegrationsProvider>
            </TodosProvider>
          )}
        </StoreProvider>
        {/* [SPEC-BR-1] Desktop only. Outside the tree of the machine: its draft survives a change of machine. */}
        {mobile ? null : (
          <ErrorBoundary zone="Signalement de bug" className="error-boundary-bug-report">
            <BugReportWidget />
          </ErrorBoundary>
        )}
      </MachineWatchProvider>
    </NowProvider>
  );
}
