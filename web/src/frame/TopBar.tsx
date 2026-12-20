import { useState } from 'react';
import { MachineSwitcher } from '../MachineSwitcher.tsx';
import { href, useMachine, type Route } from '../route.ts';
import { BellButton } from './BellButton.tsx';
import { NewSessionWindow } from './NewSessionWindow.tsx';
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

function NewSessionButton({ projectId }: { projectId: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="btn primary topbar-new"
        title={projectId === null ? 'Nouvelle session : choisir le projet' : 'Nouvelle session dans le projet courant'}
        onClick={() => setOpen(true)}
      >
        + Session
      </button>
      {open ? <NewSessionWindow projectId={projectId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/**
 * [SPEC-UI-1] Top bar: machine selector, scope, next meeting, bell, todo list, new session. The search field of the
 * palette joins it with the palette.
 */
export function TopBar({ route, projectId }: { route: Route; projectId: string | null }) {
  const machine = useMachine();
  return (
    <header className="topbar">
      <MachineSwitcher />
      <ScopeTabs route={route} />
      <div className="topbar-right">
        <NextMeetingChip key={machine ?? 'local'} machine={machine} />
        <BellButton activeSessionId={route.kind === 'session' ? route.sessionId : null} />
        <TodoButton />
        <NewSessionButton projectId={projectId} />
      </div>
    </header>
  );
}
