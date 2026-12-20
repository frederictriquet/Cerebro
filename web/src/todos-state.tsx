import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import type { TodoItem } from '../../shared/todos.ts';
import { errorMessage } from './format.ts';
import { usePolling } from './polling.tsx';
import { getTodos } from './todos.ts';

// [SPEC-UI-2] [SPEC-UI-4] The personal todo list is read once for the whole frame: the button of the top bar and the
// « Todo perso » panel of the home show the same state, so a change made in one is seen in the other at once and the
// list is not read twice every 15 seconds.

function useTodosState() {
  const [items, setItems] = useState<TodoItem[] | null>(null);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const refresh = usePolling(getTodos, 15_000, {
    enabled: !busy,
    onData: (next) => {
      setItems(next);
      setLoadError(null);
      setEditing((current) => (current !== null && !next.some((item) => item.id === current.id) ? null : current));
    },
    onError: (cause) => setLoadError(errorMessage(cause, 'Chargement impossible')),
  });

  const mutate = async (act: () => Promise<void>): Promise<void> => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      await act();
      await refresh();
    } catch (cause) {
      setError(errorMessage(cause, 'Enregistrement impossible'));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const replace = (next: TodoItem): void => {
    setItems((current) => current?.map((item) => (item.id === next.id ? next : item)) ?? null);
  };
  const remaining = items?.filter((item) => !item.done).length ?? 0;
  return {
    items,
    setItems,
    draft,
    setDraft,
    editing,
    setEditing,
    busy,
    error,
    loadError,
    refresh,
    mutate,
    replace,
    remaining,
  };
}

export type Todos = ReturnType<typeof useTodosState>;

const TodosContext = createContext<Todos | null>(null);

export function TodosProvider({ children }: { children: ReactNode }) {
  return <TodosContext.Provider value={useTodosState()}>{children}</TodosContext.Provider>;
}

export function useTodos(): Todos {
  const todos = useContext(TodosContext);
  if (todos === null) throw new Error('useTodos doit être appelé sous TodosProvider');
  return todos;
}
