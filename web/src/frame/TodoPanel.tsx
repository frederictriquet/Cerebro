import { useId } from 'react';
import { TODO_TEXT_MAX } from '../../../shared/todos.ts';
import { createTodo, deleteTodo, updateTodo } from '../todos.ts';
import { useTodos } from '../todos-state.tsx';

/**
 * The personal todo list: add, tick, edit, delete ([SPEC-UI-2]). The popover of the top bar gives it a heading and the
 * focus on the new-task field; the « Todo perso » panel of the home has its own header and keeps the focus where it is.
 */
export function TodoPanel({ heading, autoFocus = false }: { heading?: string; autoFocus?: boolean }) {
  const todos = useTodos();
  const titleId = useId();
  const { items, setItems, draft, setDraft, editing, setEditing, busy, error, loadError, refresh, mutate, replace } =
    todos;
  const Root = heading === undefined ? 'div' : 'section';
  return (
    <Root
      className={`todo-panel${heading === undefined ? '' : ' popover-section'}`}
      {...(heading === undefined ? {} : { 'aria-labelledby': titleId })}
      aria-busy={busy}
    >
      {heading === undefined ? null : (
        <h2 id={titleId}>
          {heading}
          {todos.remaining > 0 ? (
            <span className="count" title="Tâches restantes">
              {todos.remaining}
            </span>
          ) : null}
        </h2>
      )}
      <form
        className="todo-add"
        onSubmit={(event) => {
          event.preventDefault();
          const text = draft.trim();
          if (!text) return;
          void mutate(async () => {
            const item = await createTodo(text);
            setItems((current) => [...(current ?? []), item]);
            setDraft('');
          });
        }}
      >
        <input
          aria-label="Nouvelle tâche"
          placeholder="Nouvelle tâche…"
          value={draft}
          maxLength={TODO_TEXT_MAX}
          autoFocus={autoFocus}
          disabled={busy || items === null}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" className="btn" disabled={busy || items === null || !draft.trim()}>
          Ajouter
        </button>
      </form>
      {items === null ? (
        loadError === null ? (
          <p className="empty-hint">Chargement…</p>
        ) : null
      ) : items.length === 0 ? (
        <p className="empty-hint">Aucune tâche</p>
      ) : (
        <ul className="todo-list">
          {items.map((item) => (
            <li key={item.id} className={`todo-row${item.done ? ' done' : ''}`}>
              <input
                type="checkbox"
                checked={item.done}
                disabled={busy}
                aria-label={`${item.done ? 'Rouvrir' : 'Terminer'} : ${item.text}`}
                onChange={(event) => {
                  const done = event.target.checked;
                  void mutate(async () => replace(await updateTodo(item.id, { done })));
                }}
              />
              {editing?.id === item.id ? (
                <form
                  className="todo-edit"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && !busy) {
                      // Escape cancels the edit before it closes the panel.
                      event.stopPropagation();
                      setEditing(null);
                    }
                  }}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const text = editing.text.trim();
                    if (!text) return;
                    void mutate(async () => {
                      replace(await updateTodo(item.id, { text }));
                      setEditing(null);
                    });
                  }}
                >
                  <input
                    autoFocus
                    aria-label="Modifier la tâche"
                    value={editing.text}
                    maxLength={TODO_TEXT_MAX}
                    disabled={busy}
                    onChange={(event) => setEditing({ id: item.id, text: event.target.value })}
                  />
                  <div className="todo-edit-actions">
                    <button type="submit" className="btn" disabled={busy || !editing.text.trim()}>
                      Enregistrer
                    </button>
                    <button type="button" className="btn" disabled={busy} onClick={() => setEditing(null)}>
                      Annuler
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <span className="todo-text">{item.text}</span>
                  <span className="todo-actions">
                    <button
                      type="button"
                      className="todo-icon"
                      title="Modifier"
                      aria-label={`Modifier : ${item.text}`}
                      disabled={busy}
                      onClick={() => setEditing({ id: item.id, text: item.text })}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      className="todo-icon todo-delete"
                      title="Supprimer"
                      aria-label={`Supprimer : ${item.text}`}
                      disabled={busy}
                      onClick={() =>
                        void mutate(async () => {
                          await deleteTodo(item.id);
                          setItems((current) => current?.filter((todo) => todo.id !== item.id) ?? null);
                        })
                      }
                    >
                      ×
                    </button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {loadError === null ? null : (
        <div className="todo-load-error">
          <p className="form-error" role="alert">
            {loadError}
          </p>
          <button type="button" className="btn" disabled={busy} onClick={() => void refresh()}>
            Réessayer
          </button>
        </div>
      )}
    </Root>
  );
}
