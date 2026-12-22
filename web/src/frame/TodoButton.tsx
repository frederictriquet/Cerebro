import { useTodos } from '../todos-state.tsx';
import { Popover } from './Popover.tsx';
import { TodoPanel } from './TodoPanel.tsx';

// The personal todo list, reachable from every screen: the button of the top bar and its panel ([SPEC-UI-2]). The
// state is the frame's (`TodosProvider`), shared with the « Todo perso » panel of the home ([SPEC-UI-4]).

export function TodoButton() {
  const todos = useTodos();
  const label = todos.remaining > 0 ? `Todo : ${todos.remaining} à faire` : 'Todo';
  return (
    <Popover
      label="Todo-list"
      className="todo"
      trigger={({ open, toggle, panelId }) => (
        <button
          type="button"
          className={`topbar-button todo-button${todos.loadError === null ? '' : ' failed'}`}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-label={label}
          title={todos.loadError ?? label}
          onClick={toggle}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m5 12.5 4.5 4.5L19 7" />
          </svg>
          <span className="topbar-label">Todo</span>
          {todos.remaining > 0 ? <b className="topbar-total">{todos.remaining}</b> : null}
        </button>
      )}
    >
      {() => <TodoPanel heading="Todo-list" autoFocus />}
    </Popover>
  );
}
