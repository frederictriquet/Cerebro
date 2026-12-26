import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Session } from '../../../shared/types.ts';
import { parseProvenance, type Provenance } from '../../../shared/git.ts';
import { apiParsed } from '../api.ts';
import { useAsyncAction } from '../async-action.ts';
import { displayStatus, errorMessage, sessionTitle } from '../format.ts';
import { Popover } from '../frame/Popover.tsx';
import { SessionActions } from '../SessionActions.tsx';
import { ListPanelIcon, MoreIcon } from '../SessionIcons.tsx';
import { StatusDot } from '../StatusDot.tsx';
import { useStore } from '../store.tsx';
import type { Drawer } from './drawers.ts';
import type { InspectorTabInfo } from './Inspector.tsx';
import { headerState } from './overview-model.ts';
import { alertTabs } from './shown-tabs.ts';
import './session-view.css';

export interface ProvenanceState {
  data: Provenance | null;
  error: string | null;
  refresh: () => Promise<void>;
}

export function useProvenance(sessionId: string): ProvenanceState {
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

/**
 * [SPEC-UI-5] The header of the session view, on one line: state, renamable title, the panel « Suivi », the menu « … »
 * and stop or resume. The menu holds every other gesture, named, and the facts of the session. In a narrow window the
 * list and the panel open as drawers over the terminal, the list by a button of its own.
 */
export function SessionHeader({
  session,
  now,
  drawer,
  onDrawer,
  tabs,
  inspectorOpen,
  onToggleInspector,
  menu,
  onKill,
  onResume,
}: {
  session: Session;
  now: number;
  // The drawer that is open; the button of the list shows only while the list is out of the grid.
  drawer: Drawer | null;
  onDrawer: (which: Drawer) => void;
  // The tabs of the panel « Suivi »: its button carries the count of the sub-tasks and, while it is closed, names what needs the user.
  tabs: readonly InspectorTabInfo[];
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  // Content of the menu « … », given the way to close it.
  menu: (close: () => void) => ReactNode;
  onKill: () => void;
  onResume: () => void;
}) {
  const state = headerState(session, now);
  const tasks = tabs.find((tab) => tab.id === 'tasks');
  return (
    <header className="sv-head">
      <div className="sv-line">
        <button
          type="button"
          className={`icon-btn sv-drawer-btn sv-list-btn${drawer === 'list' ? ' active' : ''}`}
          aria-label="Sessions du projet"
          aria-expanded={drawer === 'list'}
          title="Sessions du projet : ouvrir la liste par-dessus le terminal"
          onClick={() => onDrawer('list')}
        >
          <ListPanelIcon />
        </button>
        <div className="sv-title">
          <StatusDot status={displayStatus(session, now)} />
          <TitleEditor key={session.id} sessionId={session.id} title={session.title} />
          <span className="sv-state">{state.text}</span>
        </div>
        <button
          type="button"
          className={`btn sv-inspector-btn${inspectorOpen ? ' active' : ''}`}
          aria-expanded={inspectorOpen}
          title={`${inspectorOpen ? 'Fermer' : 'Ouvrir'} le panneau : ${tabs.map((tab) => tab.label).join(', ')}`}
          onClick={onToggleInspector}
        >
          Suivi
          {tasks?.badge === undefined ? null : (
            <span className={`inspector-badge${tasks.tone === 'alert' ? ' alert' : ''}`}>{tasks.badge}</span>
          )}
          {(inspectorOpen ? [] : alertTabs(tabs)).map((tab) => (
            <span key={tab.id} className="inspector-badge alert">
              {tab.label}
              {tab.badge === undefined ? '' : ` ${tab.badge}`}
            </span>
          ))}
        </button>
        <Popover
          label="Actions et détails de la session"
          className="sv-more"
          trigger={({ open, toggle, panelId }) => (
            <button
              type="button"
              className={`icon-btn${open ? ' active' : ''}`}
              aria-label="Actions et détails de la session"
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              title="Actions et détails de la session"
              onClick={toggle}
            >
              <MoreIcon />
            </button>
          )}
        >
          {menu}
        </Popover>
        <SessionActions
          session={session}
          emphasizeResume
          hideDelete
          onKill={onKill}
          onResume={onResume}
          onDelete={() => undefined}
        />
      </div>
    </header>
  );
}
