import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { api, apiParsed, apiPath } from './api.ts';
import { ChoiceGroup } from './ChoiceGroup.tsx';
import { DelayedActionButton } from './DelayedActionButton.tsx';
import { errorMessage, plural, pluralize, SESSION_TASK_STATUS_LABEL } from './format.ts';
import { usePolling } from './polling.tsx';
import { readJson, writeJson } from './storage.ts';
import { neighbourAfterHiding } from './session-task-focus.ts';
import './session-tasks.css';
import {
  parseSessionTasks,
  SESSION_TASK_STATUSES,
  type SessionTask,
  type SessionTaskStatus,
} from '../../shared/backlog.ts';
import type { Status } from '../../shared/types.ts';

// « à faire » et « en cours » sont invariables ; les autres états s'accordent avec le nombre.
const INVARIABLE: readonly SessionTaskStatus[] = ['todo', 'in_progress'];

// Catégories masquées dans la liste, mémorisées par ce navigateur pour toutes les sessions.
const HIDDEN_KEY = 'cerebro.sessionTasksHidden';

function readHidden(): ReadonlySet<SessionTaskStatus> {
  const stored = readJson(HIDDEN_KEY);
  if (!Array.isArray(stored)) return new Set();
  return new Set(SESSION_TASK_STATUSES.filter((status) => stored.includes(status)));
}

const STATUS_CHOICES = SESSION_TASK_STATUSES.map((value) => ({ value, label: SESSION_TASK_STATUS_LABEL[value] }));

/** The mark of a status, as the mockup draws it: a check, a clock, an empty circle; a bar for blocked, a cross for cancelled. */
function StatusIcon({ status }: { status: SessionTaskStatus }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {status === 'done' ? <path d="m5 12.5 4.5 4.5L19 7" /> : null}
      {status === 'in_progress' ? (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3 2" />
        </>
      ) : null}
      {status === 'todo' ? <circle cx="12" cy="12" r="8.5" /> : null}
      {status === 'blocked' ? (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M8.5 12h7" />
        </>
      ) : null}
      {status === 'cancelled' ? (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="m9 9 6 6M15 9l-6 6" />
        </>
      ) : null}
    </svg>
  );
}

/**
 * Status of a subtask [SPEC-UI-15]: an icon button that is the mark of the status, colored like the row (the label is
 * its tooltip and its accessible name), and, once clicked, the five statuses as a group of buttons under the title, in
 * the layout of the row (no drop-down list). Picking the status the subtask already has only closes the group; so does Escape, from the button as well as from the group, and while it is open the
 * wrapper says that it closes itself on Escape, so that a drawer around it stays open for that key. Closing hands the
 * focus back to the button, the group it was in being gone; a new status does it again once its save is over, the save
 * having frozen the button (`disabled`) and lost the focus on the way.
 */
export function TaskStatus({
  title,
  status,
  disabled,
  onChange,
}: {
  title: string;
  status: SessionTaskStatus;
  disabled: boolean;
  onChange: (status: SessionTaskStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const close = (): void => {
    setOpen(false);
    wrap.current?.querySelector<HTMLElement>('.session-task-status')?.focus();
  };
  useEffect(() => {
    if (disabled || !refocus.current) return;
    refocus.current = false;
    const button = wrap.current?.querySelector<HTMLElement>('.session-task-status');
    const focused = document.activeElement;
    // Not when the focus went somewhere on purpose while the save ran.
    if (focused === null || focused === document.body || focused === button) button?.focus();
  }, [disabled]);
  return (
    <div
      ref={wrap}
      className="session-task-status-wrap"
      data-closes-on-escape={open ? '' : undefined}
      onKeyDown={(event) => {
        if (!open || event.key !== 'Escape') return;
        event.stopPropagation();
        close();
      }}
    >
      <button
        type="button"
        className="session-task-status"
        aria-label={`Statut : ${title} (${SESSION_TASK_STATUS_LABEL[status]})`}
        aria-expanded={open}
        disabled={disabled}
        title={`${SESSION_TASK_STATUS_LABEL[status]} · changer le statut`}
        onClick={() => setOpen(!open)}
      >
        <StatusIcon status={status} />
      </button>
      {open ? (
        <div className="session-task-status-field">
          <ChoiceGroup
            label={`Statut : ${title}`}
            value={status}
            options={STATUS_CHOICES}
            disabled={disabled}
            onChange={(next) => {
              close();
              if (next === status) return;
              refocus.current = true;
              onChange(next);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

export function sessionTasksState(tasks: readonly SessionTask[]): SessionTaskStatus | 'empty' {
  for (const status of ['blocked', 'in_progress', 'todo'] as const) {
    if (tasks.some((task) => task.status === status)) return status;
  }
  if (!tasks.length) return 'empty';
  return tasks.some((task) => task.status === 'done') ? 'done' : 'cancelled';
}

export function useSessionTasks(sessionId: string) {
  const [data, setData] = useState<{ sessionId: string; tasks: SessionTask[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fetchTasks = useCallback(
    () => apiParsed(apiPath`/api/sessions/${sessionId}/tasks`, parseSessionTasks),
    [sessionId],
  );
  useEffect(() => {
    setData(null);
    setError(null);
  }, [sessionId]);
  // usePolling rend périmées les réponses d'une autre session (fetchTasks change avec sessionId).
  const refresh = usePolling(fetchTasks, 3000, {
    onData: (tasks) => {
      setData({ sessionId, tasks });
      setError(null);
    },
    onError: (cause) => setError(errorMessage(cause)),
  });
  // Écritures seules : l'appelant relit la liste quand il le juge utile.
  const save = useCallback(
    async (id: string | undefined, changes: SessionTaskChanges): Promise<void> => {
      const path = id ? apiPath`/api/sessions/${sessionId}/tasks/${id}` : apiPath`/api/sessions/${sessionId}/tasks`;
      await api(path, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(changes) });
    },
    [sessionId],
  );
  const remove = useCallback(
    async (id: string): Promise<void> => {
      await api(apiPath`/api/sessions/${sessionId}/tasks/${id}`, { method: 'DELETE' });
    },
    [sessionId],
  );
  // [SPEC UI web › Sous-tâches d’une session] Full list, hidden subtasks included. A refused order (409: the list
  // changed meanwhile) rereads the list before the error reaches the panel.
  const reorder = useCallback(
    async (ids: string[]): Promise<void> => {
      try {
        await api(apiPath`/api/sessions/${sessionId}/tasks/order`, { method: 'PUT', body: JSON.stringify({ ids }) });
      } catch (cause) {
        await refresh();
        throw cause;
      }
    },
    [sessionId, refresh],
  );
  // Bouton « Traiter » : le serveur tape la consigne dans le terminal de la session.
  const prompt = useCallback(
    async (id: string): Promise<void> => {
      await api(apiPath`/api/sessions/${sessionId}/tasks/${id}/prompt`, { method: 'POST' });
    },
    [sessionId],
  );
  return {
    tasks: data?.sessionId === sessionId ? data.tasks : [],
    loaded: data?.sessionId === sessionId,
    error,
    refresh,
    save,
    remove,
    reorder,
    prompt,
  };
}

interface SessionTaskChanges {
  title?: string;
  note?: string;
  status?: SessionTaskStatus;
}

// Tour terminé : seul état où une consigne tapée démarre un tour sans en interrompre un ni valider un dialogue.
const PROMPT_BLOCKED: Partial<Record<Status, string>> = {
  starting: 'La session démarre',
  running: 'L’agent travaille : attendez la fin de son tour',
  waiting: 'La session attend votre réponse ou une autorisation',
};

export function SessionTasksPanel({
  tasks,
  loaded,
  error,
  refresh,
  save,
  remove,
  reorder,
  prompt,
  sessionStatus,
}: ReturnType<typeof useSessionTasks> & { sessionStatus: Status }) {
  const [editing, setEditing] = useState<SessionTask | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [hidden, setHidden] = useState<ReadonlySet<SessionTaskStatus>>(readHidden);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // [SPEC-UI-5] The subtask whose new status the filter hides, and the row that takes the focus when it is gone.
  const leaving = useRef<{ id: string; to: string | null } | null>(null);
  const draggedId = useRef<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; side: 'before' | 'after' } | null>(null);
  useEffect(() => {
    if (formOpen) titleInput.current?.focus();
  }, [formOpen, editing?.id]);
  const reset = (): void => {
    setEditing(null);
    setTitle('');
    setNote('');
    setFormOpen(false);
  };
  const mutate = async (operation: () => Promise<void>, after?: () => void): Promise<void> => {
    setBusy(true);
    setSaveError(null);
    try {
      await operation();
      after?.();
      await refresh();
    } catch (cause) {
      setSaveError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const counts = (Object.keys(SESSION_TASK_STATUS_LABEL) as SessionTaskStatus[])
    .map((status) => ({ status, count: tasks.filter((task) => task.status === status).length }))
    .filter(({ count }) => count > 0);
  const summary = counts.map(({ status, count }) => {
    const label = SESSION_TASK_STATUS_LABEL[status].toLowerCase();
    return plural(count, label, INVARIABLE.includes(status) ? label : undefined);
  });
  const visibleTasks = tasks.filter((task) => !hidden.has(task.status));
  useEffect(() => {
    const pending = leaving.current;
    if (pending === null || busy) return;
    leaving.current = null;
    if (visibleTasks.some((task) => task.id === pending.id)) return;
    const root = panel.current;
    const next =
      pending.to === null
        ? null
        : root?.querySelector<HTMLElement>(`[data-task-id="${pending.to}"] .session-task-status`);
    (next ?? root?.querySelector<HTMLElement>('.session-task-eye, .session-tasks-tools button'))?.focus();
  }, [busy, visibleTasks]);
  const clearDrag = (): void => {
    draggedId.current = null;
    setDragging(null);
    setDropTarget(null);
  };
  const dropSide = (event: DragEvent<HTMLLIElement>): 'before' | 'after' => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };
  // [SPEC UI web › Sous-tâches d’une session] The source moves next to the target within the full list, so a hidden
  // subtask keeps its place relative to the others.
  const dropTask = (event: DragEvent<HTMLLIElement>, targetId: string): void => {
    const sourceId = draggedId.current;
    if (sourceId === null) return;
    event.preventDefault();
    const side = dropSide(event);
    clearDrag();
    if (busy || sourceId === targetId) return;
    const current = tasks.map((task) => task.id);
    const ids = current.filter((id) => id !== sourceId);
    const at = ids.indexOf(targetId);
    if (at < 0 || !current.includes(sourceId)) return;
    ids.splice(side === 'before' ? at : at + 1, 0, sourceId);
    if (ids.every((id, index) => id === current[index])) return;
    void mutate(() => reorder(ids));
  };
  const hiddenCount = tasks.length - visibleTasks.length;
  const toggleHidden = (status: SessionTaskStatus): void => {
    const next = new Set(hidden);
    if (next.has(status)) next.delete(status);
    else next.add(status);
    setHidden(next);
    const failure = writeJson(HIDDEN_KEY, next.size ? [...next] : null);
    if (failure) setSaveError(`Choix d’affichage non mémorisé : ${failure}`);
  };
  return (
    <div className="session-tasks" ref={panel}>
      <div className="session-tasks-toolbar">
        <h2>Sous-tâches</h2>
        {loaded ? (
          <span className="session-task-counts">
            {counts.map(({ status }, index) => {
              const isHidden = hidden.has(status);
              const singular = SESSION_TASK_STATUS_LABEL[status].toLowerCase();
              const label = pluralize(2, singular, INVARIABLE.includes(status) ? singular : undefined);
              return (
                <span key={status} data-state={status} data-hidden={isHidden || undefined}>
                  {summary[index]}
                  <button
                    type="button"
                    className="session-task-eye"
                    aria-pressed={!isHidden}
                    aria-label={`${isHidden ? 'Afficher' : 'Masquer'} les sous-tâches ${label}`}
                    title={isHidden ? 'Afficher' : 'Masquer'}
                    onClick={() => toggleHidden(status)}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      {isHidden ? (
                        <path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9M6.6 6.6A17 17 0 0 0 2 12s4 7 10 7a10 10 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2" />
                      ) : (
                        <>
                          <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" />
                          <circle cx="12" cy="12" r="3" />
                        </>
                      )}
                    </svg>
                  </button>
                </span>
              );
            })}
          </span>
        ) : null}
        <div className="session-tasks-tools">
          <button
            type="button"
            className="btn"
            disabled={busy}
            aria-expanded={formOpen && !editing}
            onClick={() => {
              reset();
              setSaveError(null);
              setFormOpen(true);
            }}
          >
            + Ajouter
          </button>
          <button
            type="button"
            className="btn session-task-icon"
            disabled={busy}
            aria-label="Actualiser les sous-tâches"
            title="Actualiser"
            onClick={() => void refresh()}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <path d="M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 14 6M4 12a8 8 0 0 0 14 6" />
            </svg>
          </button>
        </div>
      </div>
      {loaded && tasks.length > 0 ? (
        <div className="session-task-distribution" role="img" aria-label={summary.join(', ')}>
          {counts.map(({ status, count }, index) => (
            <span key={status} data-state={status} style={{ flex: count }} title={summary[index]} />
          ))}
        </div>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {!loaded && !error ? <p>Chargement…</p> : null}
      {loaded && !tasks.length && !formOpen ? <p className="state-note">Aucun sous-objectif enregistré.</p> : null}
      {formOpen ? (
        <form
          className="session-task-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || !title.trim()) return;
            // An agent may have updated the status or note while the form was open.
            const changes = editing
              ? {
                  ...(title.trim() !== editing.title ? { title: title.trim() } : {}),
                  ...(note !== editing.note ? { note } : {}),
                }
              : { title, note };
            if (editing && !Object.keys(changes).length) {
              reset();
              return;
            }
            void mutate(() => save(editing?.id, changes), reset);
          }}
        >
          <input
            ref={titleInput}
            aria-label={editing ? 'Modifier le sous-objectif' : 'Ajouter un sous-objectif'}
            placeholder="Sous-objectif"
            value={title}
            maxLength={500}
            required
            disabled={busy}
            onChange={(event) => setTitle(event.target.value)}
          />
          <textarea
            aria-label="Résultat, vérification ou blocage"
            placeholder="Résultat, vérification ou blocage (facultatif)"
            value={note}
            maxLength={10000}
            rows={2}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="row-actions">
            <button type="submit" className="btn primary" disabled={busy || !title.trim()}>
              {editing ? 'Enregistrer' : 'Ajouter'}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={reset}>
              Annuler
            </button>
            {editing ? (
              <DelayedActionButton
                disabled={busy}
                title="Supprimer cette sous-tâche"
                onAction={() => void mutate(() => remove(editing.id), reset)}
              >
                Supprimer
              </DelayedActionButton>
            ) : null}
          </div>
        </form>
      ) : null}
      {hiddenCount > 0 ? (
        <p className="hint session-task-hidden">{plural(hiddenCount, 'sous-tâche masquée', 'sous-tâches masquées')}</p>
      ) : null}
      <ol className="session-task-list">
        {visibleTasks.map((task) => (
          <li
            key={task.id}
            className={[
              'session-task',
              task.status,
              dragging === task.id ? 'dragging' : '',
              dropTarget?.id === task.id ? `drop-${dropTarget.side}` : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-state={task.status}
            data-task-id={task.id}
            onDragOver={(event) => {
              if (draggedId.current === null) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              const side = draggedId.current === task.id ? null : dropSide(event);
              setDropTarget((current) =>
                side === null
                  ? null
                  : current?.id === task.id && current.side === side
                    ? current
                    : { id: task.id, side },
              );
            }}
            onDrop={(event) => dropTask(event, task.id)}
          >
            <div className="session-task-heading">
              <TaskStatus
                title={task.title}
                status={task.status}
                disabled={busy}
                onChange={(status) => {
                  if (hidden.has(status)) {
                    leaving.current = {
                      id: task.id,
                      to: neighbourAfterHiding(
                        visibleTasks.map((row) => row.id),
                        task.id,
                      ),
                    };
                  }
                  void mutate(() => save(task.id, { status }));
                }}
              />
              <span className="session-task-title">{task.title}</span>
              {task.status === 'in_progress' || task.status === 'blocked' ? (
                <span className="session-task-pill">{SESSION_TASK_STATUS_LABEL[task.status].toLowerCase()}</span>
              ) : null}
              <span className="session-task-tools">
                <span
                  className="session-task-handle"
                  role="img"
                  aria-label={`Déplacer : ${task.title}`}
                  title="Glisser pour réordonner"
                  draggable={!busy}
                  data-disabled={busy || undefined}
                  onDragStart={(event) => {
                    if (busy) {
                      event.preventDefault();
                      return;
                    }
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('application/x-cerebro-session-task', task.id);
                    const row = event.currentTarget.closest('li');
                    if (row) {
                      const rect = row.getBoundingClientRect();
                      event.dataTransfer.setDragImage(row, event.clientX - rect.left, event.clientY - rect.top);
                    }
                    draggedId.current = task.id;
                    setDragging(task.id);
                    setDropTarget(null);
                    setSaveError(null);
                  }}
                  onDragEnd={clearDrag}
                >
                  <svg viewBox="0 0 12 16" width="10" height="14" aria-hidden="true">
                    <g fill="currentColor">
                      <circle cx="4" cy="3" r="1.2" />
                      <circle cx="8" cy="3" r="1.2" />
                      <circle cx="4" cy="8" r="1.2" />
                      <circle cx="8" cy="8" r="1.2" />
                      <circle cx="4" cy="13" r="1.2" />
                      <circle cx="8" cy="13" r="1.2" />
                    </g>
                  </svg>
                </span>
                {(task.status === 'todo' || task.status === 'blocked') && sessionStatus !== 'exited' ? (
                  <button
                    type="button"
                    className="btn session-task-icon"
                    disabled={busy || PROMPT_BLOCKED[sessionStatus] !== undefined}
                    aria-label={`Traiter : ${task.title}`}
                    title={
                      PROMPT_BLOCKED[sessionStatus] ??
                      'Traiter : demander à l’agent de traiter cette sous-tâche maintenant'
                    }
                    onClick={() => void mutate(() => prompt(task.id))}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M7 4.5v15l12-7.5Z" />
                    </svg>
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn session-task-icon"
                  disabled={busy}
                  aria-label={`Modifier : ${task.title}`}
                  title="Modifier"
                  onClick={() => {
                    setEditing(task);
                    setTitle(task.title);
                    setNote(task.note);
                    setSaveError(null);
                    setFormOpen(true);
                  }}
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    aria-hidden="true"
                  >
                    <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                </button>
              </span>
            </div>
            {task.note ? (
              <button
                type="button"
                className="session-task-note"
                aria-expanded={expanded.has(task.id)}
                title={expanded.has(task.id) ? 'Réduire la note' : 'Afficher toute la note'}
                onClick={() =>
                  setExpanded((previous) => {
                    const next = new Set(previous);
                    if (next.has(task.id)) next.delete(task.id);
                    else next.add(task.id);
                    return next;
                  })
                }
              >
                {task.note}
              </button>
            ) : null}
          </li>
        ))}
      </ol>
      {saveError ? (
        <p className="form-error" role="alert">
          {saveError}
        </p>
      ) : null}
    </div>
  );
}
