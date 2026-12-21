import { MachineSwitcher } from '../MachineSwitcher.tsx';
import { PALETTE_HINT } from '../keys.ts';
import { href, useMachine, type Route } from '../route.ts';
import { BellButton } from './BellButton.tsx';
import { NextMeetingChip } from './NextMeetingChip.tsx';
import { ScopeTabs } from './ScopeTabs.tsx';
import { TodoButton } from './TodoButton.tsx';
import './frame.css';

/** Corner above the rail: the logo, which opens the home, and under 800 px the button that opens the rail. */
export function Brand({ navOpen, onToggleNav }: { navOpen: boolean; onToggleNav: () => void }) {
  return (
    <div className="brand">
      <a className="brand-logo" href={href('#/')} title="Cerebro : accueil" aria-label="Cerebro : accueil">
        C
      </a>
      <button
        type="button"
        className="btn nav-toggle"
        aria-expanded={navOpen}
        aria-controls="rail"
        onClick={onToggleNav}
      >
        Menu
      </button>
    </div>
  );
}

/** [SPEC-UI-11] The field that opens the palette: a button, the typing happens in the palette. */
function PaletteButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      className="topbar-search"
      title={`Palette : rechercher, lancer, aller à (${PALETTE_HINT})`}
      aria-label="Palette : rechercher, lancer, aller à"
      aria-keyshortcuts="Meta+K Control+K"
      onClick={onOpen}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="11" cy="11" r="6.5" />
        <path d="m20 20-4.2-4.2" />
      </svg>
      <span className="topbar-search-text">Rechercher, lancer, aller à…</span>
      <kbd>{PALETTE_HINT}</kbd>
    </button>
  );
}

/**
 * [SPEC-UI-1] Top bar: machine selector, scope, next meeting, the palette, bell, todo list, new session. The windows that
 * « + Session » and the palette open belong to the shell, which also opens the first one for the palette.
 */
export function TopBar({
  route,
  projectId,
  onNewSession,
  onPalette,
}: {
  route: Route;
  projectId: string | null;
  onNewSession: () => void;
  onPalette: () => void;
}) {
  const machine = useMachine();
  return (
    <header className="topbar">
      <MachineSwitcher />
      <ScopeTabs route={route} />
      <div className="topbar-right">
        <NextMeetingChip key={machine ?? 'local'} machine={machine} />
        <PaletteButton onOpen={onPalette} />
        <BellButton activeSessionId={route.kind === 'session' ? route.sessionId : null} />
        <TodoButton />
        <button
          type="button"
          className="btn primary topbar-new"
          title={
            projectId === null ? 'Nouvelle session : choisir le projet' : 'Nouvelle session dans le projet courant'
          }
          onClick={onNewSession}
        >
          + Session
        </button>
      </div>
    </header>
  );
}
