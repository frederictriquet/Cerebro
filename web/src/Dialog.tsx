import { ActivityStatus } from './ActivityStatus.tsx';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { currentOpener, returnFocus } from './focus-return.ts';
import { Help } from './Help.tsx';
import { useLatest } from './use-latest.ts';
import { NewSessionForm } from './NewSessionForm.tsx';
import { projectPickerItems } from './picker.ts';
import { PickerField } from './PickerField.tsx';
import { useStore } from './store.tsx';
import type { Agent, SessionLaunchSpec } from '../../shared/types.ts';
import { isSubmitShortcut, SUBMIT_HINT } from './keys.ts';
import { apiParsed, uploadProjectImage } from './api.ts';
import { useAsyncAction } from './async-action.ts';
import { AttachmentStrip, removeToken, useAttachedField } from './attachments.tsx';
import { errorMessage } from './format.ts';
import { parseOptionalWorkspaceContext } from '../../shared/git.ts';

// Modale native : Échap et un clic hors du contenu la ferment. `className` ajoute une classe à la fenêtre, `hideTitle`
// garde le titre pour les lecteurs d'écran seulement (la palette n'en montre pas), `head` ajoute au titre, dans une
// barre qui a sa ligne de séparation, ce que la fenêtre dit d'elle-même (projet, machine, touche de fermeture).
export function Modal({
  title,
  onClose,
  className,
  hideTitle = false,
  head,
  help,
  children,
}: {
  title: string;
  onClose: () => void;
  className?: string;
  hideTitle?: boolean;
  head?: ReactNode;
  /** What the window explains, opened from its title ([SPEC-UI-1]); not written in the body. */
  help?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const onCloseRef = useLatest(onClose);
  const heading = help === undefined || hideTitle ? title : <Help text={help}>{title}</Help>;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // [SPEC-UI-1] The control that opened the window gets the focus back, the main content when there is none.
    const opener = currentOpener();
    dialog.showModal();
    const onCancel = (event: Event): void => {
      event.preventDefault();
      onCloseRef.current();
    };
    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.close();
      returnFocus(opener, dialog);
    };
  }, [onCloseRef]);

  return (
    <dialog
      ref={ref}
      className={className === undefined ? 'modal' : `modal ${className}`}
      aria-labelledby={titleId}
      onMouseDown={(e) => {
        // Le backdrop et la barre de défilement ont tous deux le <dialog> pour cible :
        // seul un clic hors de son rectangle vient du backdrop.
        const dialog = ref.current;
        if (e.target !== dialog || !dialog) return;
        const r = dialog.getBoundingClientRect();
        const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        if (!inside) onClose();
      }}
    >
      <div className="modal-body">
        {head === undefined ? (
          <h2 id={titleId} className={hideTitle ? 'sr-only' : undefined}>
            {heading}
          </h2>
        ) : (
          <div className="modal-head">
            <h2 id={titleId}>{heading}</h2>
            {head}
          </div>
        )}
        {children}
      </div>
    </dialog>
  );
}

/** Charge le périmètre affiché avant un lancement ; `load` doit rester stable entre les rendus. */
export function usePrepared<T>(load: (() => Promise<T>) | null): { value: T | null; error: string | null } {
  const [state, setState] = useState<{ value: T | null; error: string | null }>({ value: null, error: null });
  useEffect(() => {
    let cancelled = false;
    setState({ value: null, error: null });
    if (load) {
      void load().then(
        (value) => {
          if (!cancelled) setState({ value, error: null });
        },
        (cause: unknown) => {
          if (!cancelled) setState({ value: null, error: errorMessage(cause) });
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, [load]);
  return state;
}

type LaunchFormProps = Pick<
  Parameters<typeof NewSessionForm>[0],
  'initialPrompt' | 'promptFor' | 'submitLabel' | 'launchDisabled' | 'autoFocus' | 'onLaunch'
>;

/** Modale de lancement : périmètre éventuel (`children`), puis le formulaire de session une fois le périmètre prêt. */
export function LaunchDialog({
  title,
  projectId,
  ready = true,
  error = null,
  children,
  onClose,
  ...form
}: LaunchFormProps & {
  title: string;
  projectId: string;
  ready?: boolean;
  error?: string | null;
  children?: ReactNode;
  onClose: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      {!ready && !error ? (
        <p>
          <ActivityStatus>Préparation du périmètre de review…</ActivityStatus>
        </p>
      ) : null}
      {ready ? (
        <>
          {children}
          <NewSessionForm className="bare" projectId={projectId} {...form} onCancel={onClose} />
        </>
      ) : null}
      {error ? <p className="form-error">{error}</p> : null}
    </Modal>
  );
}

export function LaunchSessionDialog({
  submitLabel,
  epicId,
  children,
  ...props
}: {
  title: string;
  projectId: string;
  initialPrompt: string;
  promptFor?: (agent: Agent) => string;
  submitLabel?: string;
  epicId?: string | null;
  children?: ReactNode;
  onLaunch: (spec: SessionLaunchSpec) => Promise<void>;
  onClose: () => void;
}) {
  const load = useCallback(() => apiParsed(`/api/epics/${epicId}/workspace`, parseOptionalWorkspaceContext), [epicId]);
  // Le dossier de l'epic est facultatif : le formulaire ne l'attend pas, et un échec de chargement reste silencieux.
  const { value: workspace } = usePrepared(epicId ? load : null);
  const contextLabel = workspace
    ? workspace.mode === 'isolated'
      ? 'Poursuivre dans le worktree de l’epic'
      : 'Poursuivre dans le dossier d’origine de l’epic'
    : undefined;
  return (
    <LaunchDialog {...props} submitLabel={submitLabel ?? contextLabel} autoFocus>
      {workspace ? (
        <p className="hint">
          Dossier conservé pour cet epic : <code>{workspace.path}</code>. Le réglage des nouvelles conversations ne le
          modifie pas.
        </p>
      ) : null}
      {children}
    </LaunchDialog>
  );
}

export function AddTaskDialog({
  projectId,
  initialText,
  sourceSessionId,
  onClose,
}: {
  projectId: string;
  initialText: string;
  sourceSessionId?: string;
  onClose: () => void;
}) {
  const { createTask, projects } = useStore();
  const [text, setText] = useState(initialText);
  // Projet du backlog cible : celui de la session par défaut, mais un constat peut concerner un autre projet.
  const [targetId, setTargetId] = useState(projectId);
  const {
    run: createTargetTask,
    busy,
    error,
    setError,
  } = useAsyncAction(
    async () => {
      await createTask(targetId, images.expand(text), { sourceSessionId });
      onClose();
    },
    { fallback: 'Ajout impossible' },
  );
  const imageError = (message: string): void => setError(`Image non envoyée : ${message}`);
  const { images, fieldProps, stripProps } = useAttachedField({
    upload: (image) => uploadProjectImage(targetId, image),
    text,
    setText,
    onError: imageError,
    disabled: busy,
  });

  // Les images vivent dans le dossier du projet qui les a reçues (supprimé avec lui) :
  // changer de backlog les renvoie vers le nouveau projet.
  const changeTarget = (next: string): void => {
    if (next === targetId) return;
    setTargetId(next);
    images.reupload(
      (image) => uploadProjectImage(next, image),
      (failed, message) => {
        setText((current) => removeToken(current, failed));
        imageError(message);
      },
    );
  };

  const add = async (): Promise<void> => {
    if (busy || images.pending || text.trim() === '') return;
    await createTargetTask();
  };

  return (
    <Modal title="Ajouter au backlog" onClose={onClose}>
      <form
        className="task-form"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void add();
        }}
      >
        <textarea
          autoFocus
          rows={10}
          value={text}
          disabled={busy}
          placeholder="Description de la tâche · Ctrl+V pour joindre une image"
          {...fieldProps}
          onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
            if (isSubmitShortcut(e)) {
              e.preventDefault();
              void add();
            }
          }}
        />
        <AttachmentStrip {...stripProps} />
        {projects.length > 1 ? (
          // [SPEC-UI-15] A search field, not a drop-down list, and a div, not a label: a click on a match must not
          // reach the button that opens the field.
          <div className="task-form-project">
            <PickerField
              label="Backlog du projet"
              value={projects.find((project) => project.id === targetId)?.name ?? ''}
              items={projectPickerItems(projects)}
              disabled={busy || images.pending}
              placeholder="Chercher un projet…"
              emptyText="Aucun projet ne correspond."
              onPick={(item) => changeTarget(item.id)}
            />
          </div>
        ) : null}
        {error ? <p className="form-error">{error}</p> : null}
        <div className="row-actions">
          <button type="submit" className="btn primary" disabled={busy || images.pending || text.trim() === ''}>
            <ActivityStatus active={busy || images.pending}>
              {busy ? 'Ajout…' : images.pending ? 'Envoi des images…' : 'Ajouter'}
            </ActivityStatus>
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Annuler
          </button>
          <span className="hint">{SUBMIT_HINT}</span>
        </div>
      </form>
    </Modal>
  );
}
