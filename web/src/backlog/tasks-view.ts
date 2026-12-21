import { useSyncExternalStore } from 'react';
import { readStored, writeStored } from '../storage.ts';

// [SPEC-UI-6] [SPEC-UI-11] How the Tâches space shows its tasks: as a list or as a map. One choice for the whole machine
// (the browser keeps it under the address of the machine): the shortcut « G puis C », the buttons of the space and the
// palette all read and write it here. « Pipeline » ([SPEC-PL-10]) joins the two with the lot 5.

export type TasksView = 'pipeline' | 'list' | 'map';

const VIEWS: readonly TasksView[] = ['pipeline', 'list', 'map'];

export const TASKS_VIEW_KEY = 'cerebro.tasksView';

// The view asked for this session. The browser may refuse to keep it (private window, quota): the space follows the
// choice anyway, it only is not remembered for the next visit.
let current: TasksView | null = null;
const listeners = new Set<() => void>();

function read(): TasksView {
  const stored = readStored(TASKS_VIEW_KEY);
  current ??= VIEWS.find((view) => view === stored) ?? 'list';
  return current;
}

export function setTasksView(view: TasksView): void {
  if (read() === view) return;
  current = view;
  writeStored(TASKS_VIEW_KEY, view);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The view of the Tâches space, and the way to change it. */
export function useTasksView(): readonly [TasksView, (view: TasksView) => void] {
  const view = useSyncExternalStore(subscribe, read, () => 'list' as const);
  return [view, setTasksView];
}
