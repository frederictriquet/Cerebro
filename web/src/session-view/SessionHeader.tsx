import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Session, Task } from '../../../shared/types.ts';
import { parseProvenance, type Provenance } from '../../../shared/git.ts';
import { apiParsed } from '../api.ts';
import { AgentLabel } from '../AgentLabel.tsx';
import { useAsyncAction } from '../async-action.ts';
import { ClaimTaskButton } from '../ClaimControls.tsx';
import { SessionExtensionsPill } from '../ExtensionControls.tsx';
import {
  AGENT_LABEL,
  displayStatus,
  errorMessage,
  formatDateTime,
  MODE_LABEL,
  sessionTitle,
  STATUS_LABEL,
} from '../format.ts';
import { Popover } from '../frame/Popover.tsx';
import { SessionGitActions } from '../GitActions.tsx';
import { ModeText } from '../ModeIcon.tsx';
import { SessionActions } from '../SessionActions.tsx';
import { SessionCouncilButton } from '../SessionCouncil.tsx';
import { SessionEpicBadge } from '../SessionEpicBadge.tsx';
import { FilesIcon, InspectorPanelIcon, ListPanelIcon, MoreIcon, ResizeIcon } from '../SessionIcons.tsx';
import { branchName } from './overview-model.ts';
import { SessionPeerName } from '../SessionPeerName.tsx';
import { SessionPin } from '../SessionPin.tsx';
import { SessionProtection } from '../SessionProtection.tsx';
import { StatusDot } from '../StatusDot.tsx';
import { useStore } from '../store.tsx';
import { WorktreeLabel } from '../WorktreeLabel.tsx';
import type { Drawer } from './drawers.ts';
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

const WORKSPACE_PILL: Record<Provenance['workspace']['mode'], { label: string; title: string }> = {
  isolated: {
    label: 'copie isolée',
    title: 'Cette conversation travaille dans sa propre copie du dépôt (worktree), sur sa propre branche',
  },
  shared: {
    label: 'dossier du projet',
    title: 'Cette conversation travaille directement dans le dossier du projet, partagé avec les autres conversations',
  },
  unknown: {
    label: 'provenance inconnue',
    title: 'Cerebro ne sait pas attribuer les changements à cette conversation',
  },
};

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

/** Rows of the « Détails de la session » popover: every fact the header drops when it runs out of room. */
export function sessionDetails(
  session: Session,
  modelLabel: string | null,
  workspace: Provenance['workspace'] | undefined,
  branch: string | null,
  started: string,
): [string, string][] {
  const rows: [string, string][] = [
    ['Agent', AGENT_LABEL[session.agent]],
    ['Modèle', modelLabel ?? 'par défaut'],
    ['Effort', session.effort ?? 'par défaut'],
    ['Mode', MODE_LABEL[session.mode]],
  ];
  if (session.claudeAccount !== null) rows.push(['Compte Claude', session.claudeAccount]);
  if (workspace !== undefined) {
    rows.push(['Dossier', `${WORKSPACE_PILL[workspace.mode].label} · ${workspace.path}`]);
    // « Dossier » already says whether the folder is shared: a branch is listed only when it is known.
    if (branch !== null) rows.push(['Branche', branch]);
  }
  rows.push(['Démarrage', started]);
  if (session.worktree !== null) rows.push(['Copie de travail', session.worktree.name]);
  if (session.epic !== null) rows.push(['Epic', session.epic.title]);
  if (session.extensionIds.length > 0) rows.push(['Extensions', session.extensionIds.join(', ')]);
  if (session.status === 'exited' && session.exitCode !== null) rows.push(['Code de sortie', String(session.exitCode)]);
  return rows;
}

/**
 * [SPEC-UI-5] The header of the session view, on two lines like the mockup. First line: renamable title, the tools
 * (protect, pin, files, code review, commit / push, council, resize), stop or resume. Second line: the facts of the
 * session (agent, model, effort, mode, account, folder and branch, start) and its task at the right end. What does not
 * fit on the second line is dropped by priority (`sv-p1` stays, `sv-p4` goes first, see session-view.css) and the
 * « Détails de la session » popover lists it all. In a narrow window the list and
 * the inspector leave the grid, and a button of the header opens each as a drawer over the terminal.
 */
export function SessionHeader({
  session,
  now,
  provenance,
  folderBranch,
  backlogTasks,
  filesOpen,
  onToggleFiles,
  canResize,
  onResize,
  onOpenBacklog,
  drawer,
  onDrawer,
  onKill,
  onResume,
  onError,
}: {
  session: Session;
  now: number;
  provenance: ProvenanceState;
  // Branch of the project's own folder, which a session working there does not record itself; null otherwise.
  folderBranch: string | null;
  // Backlog tasks entrusted to the session: they replace « Rattacher une tâche… ».
  backlogTasks: readonly Task[];
  filesOpen: boolean;
  onToggleFiles: () => void;
  canResize: boolean;
  onResize: () => void;
  onOpenBacklog: () => void;
  // The drawer that is open and the toggle of each one: a button shows only while its panel is out of the grid.
  drawer: Drawer | null;
  onDrawer: (which: Drawer) => void;
  onKill: () => void;
  onResume: () => void;
  onError: (message: string | null) => void;
}) {
  const { agents } = useStore();
  const shown = displayStatus(session, now);
  const workspace = provenance.data?.workspace;
  const branch = branchName(workspace?.branch) ?? folderBranch;
  const modelLabel =
    session.model === null
      ? null
      : (agents.find((a) => a.agent === session.agent)?.models.find((m) => m.value === session.model)?.label ??
        session.model);
  const backlogDone = backlogTasks.filter((task) => task.status === 'done').length;
  const started = formatDateTime(session.createdAt);
  const details = sessionDetails(session, modelLabel, workspace, branch, started);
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
          <StatusDot status={shown} title={STATUS_LABEL[shown]} />
          <TitleEditor key={session.id} sessionId={session.id} title={session.title} />
        </div>
        <div className="session-toggles sv-tools">
          <SessionProtection session={session} onError={onError} />
          <SessionPin session={session} onError={onError} />
          <button
            type="button"
            className={`icon-btn session-files-toggle${filesOpen ? ' active' : ''}`}
            aria-pressed={filesOpen}
            aria-label="Fichiers"
            title="Fichiers : lire les fichiers du dossier de la session à côté du terminal"
            onClick={onToggleFiles}
          >
            <FilesIcon />
          </button>
          <SessionPeerName key={session.id} session={session} onError={onError} />
          <SessionGitActions sessionId={session.id} part="review" />
          <SessionGitActions sessionId={session.id} part="commit" />
          <SessionCouncilButton session={session} onError={onError} />
          {canResize ? (
            <button
              type="button"
              className="icon-btn"
              aria-label="Redimensionner"
              title="Redimensionner : réajuster le terminal à cette fenêtre et forcer la session à se redessiner"
              onClick={onResize}
            >
              <ResizeIcon />
            </button>
          ) : null}
        </div>
        <SessionActions
          session={session}
          emphasizeResume
          hideDelete
          onKill={onKill}
          onResume={onResume}
          onDelete={() => undefined}
        />
        <button
          type="button"
          className={`icon-btn sv-drawer-btn sv-inspector-btn${drawer === 'inspector' ? ' active' : ''}`}
          aria-label="Inspecteur de la session"
          aria-expanded={drawer === 'inspector'}
          title="Inspecteur : suivi, backlog, Slack, CI et findings, par-dessus le terminal"
          onClick={() => onDrawer('inspector')}
        >
          <InspectorPanelIcon />
        </button>
      </div>
      <div className="sv-meta">
        <div className="sv-pills">
          <span className="pill sv-p1">
            <AgentLabel agent={session.agent} />
          </span>
          {modelLabel !== null ? <span className="pill sv-p2 sv-cut">{modelLabel}</span> : null}
          {session.effort !== null ? <span className="pill sv-p3 sv-cut">effort {session.effort}</span> : null}
          <span className="pill sv-p3 sv-cut">
            <ModeText mode={session.mode} text={MODE_LABEL[session.mode]} />
          </span>
          {session.claudeAccount !== null ? (
            <span className="pill sv-p4 sv-cut" title="Compte Claude de la session">
              {session.claudeAccount}
            </span>
          ) : null}
          {workspace !== undefined ? (
            <Popover
              label="Dossier de travail de la session"
              className="sv-p1 sv-folder"
              align="left"
              trigger={({ open, toggle, panelId }) => (
                <button
                  type="button"
                  className={`pill pill-toggle sv-cut${open ? ' active' : ''}`}
                  aria-expanded={open}
                  aria-controls={open ? panelId : undefined}
                  title={`${WORKSPACE_PILL[workspace.mode].title} — cliquer pour le détail`}
                  onClick={toggle}
                >
                  {WORKSPACE_PILL[workspace.mode].label}
                  {branch !== null ? ` · ${branch}` : ''}
                </button>
              )}
            >
              {() => (
                <div className="sv-provenance">
                  <ProvenancePanel {...provenance} />
                </div>
              )}
            </Popover>
          ) : null}
          <span className="sv-p3 sv-group">
            <WorktreeLabel worktree={session.worktree} />
            <SessionEpicBadge session={session} />
            <SessionExtensionsPill extensionIds={session.extensionIds} />
          </span>
          <span className="pill sv-p4" title={`Démarrée le ${started}`}>
            {started}
          </span>
          {session.status === 'exited' && session.exitCode !== null ? (
            <span className="pill">code {session.exitCode}</span>
          ) : null}
        </div>
        <Popover
          label="Détails de la session"
          className="sv-more"
          align="left"
          trigger={({ open, toggle, panelId }) => (
            <button
              type="button"
              className={`icon-btn sv-more-btn${open ? ' active' : ''}`}
              aria-label="Détails de la session"
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              title="Tout ce que l’en-tête ne montre plus faute de place : modèle, effort, mode, compte, dossier, démarrage"
              onClick={toggle}
            >
              <MoreIcon />
            </button>
          )}
        >
          {(close) => (
            <dl className="sv-details">
              {details.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
              <div>
                <dt>Tâche</dt>
                <dd className="sv-details-task">
                  {backlogTasks.length > 0 ? (
                    <button
                      type="button"
                      className="pill pill-toggle"
                      onClick={() => {
                        onOpenBacklog();
                        close();
                      }}
                    >
                      Backlog · {backlogDone}/{backlogTasks.length}
                    </button>
                  ) : (
                    <ClaimTaskButton session={session} onError={onError} />
                  )}
                </dd>
              </div>
            </dl>
          )}
        </Popover>
        <div className="sv-task">
          {backlogTasks.length > 0 ? (
            <button
              type="button"
              className="pill pill-toggle"
              title="Tâches du backlog confiées à cette session · terminées / total"
              onClick={onOpenBacklog}
            >
              Backlog · {backlogDone}/{backlogTasks.length}
            </button>
          ) : (
            <ClaimTaskButton session={session} onError={onError} />
          )}
        </div>
      </div>
    </header>
  );
}
