import { useSyncExternalStore } from 'react';

// [SPEC-UI-11] « Open » on a result of the palette: the space opens, and it picks the task or the meeting asked for. A
// route carries no item (the routes of [SPEC-UI-15] stop at the space), so the palette leaves a one-shot request that
// the space takes when it shows: the request is gone as soon as it is taken, and a later visit starts as usual. A space
// that does not hold the item leaves the request for the one that does (the previous project is still on screen when
// the request is made); a request nobody takes is dropped after EXPIRES_MS.

/** The spaces that can be asked to pick an item. */
export type FocusSpace = 'tasks' | 'agenda' | 'topics';

export interface FocusRequest {
  space: FocusSpace;
  /** The id of the task, the key of the meeting or the id of the topic; `PLAN_RECURRING` for the editor of the Agenda. */
  key: string;
  /** What the request carries beside its key: the text the editor of the Agenda starts from. Empty otherwise. */
  text: string;
  /** Distinguishes two requests for the same item. */
  seq: number;
}

/** How long a request waits for its space. */
export const EXPIRES_MS = 10_000;

let pending: FocusRequest | null = null;
let counter = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** The key that asks the Agenda for a new recurring model, `text` being its instructions ([SPEC-UI-11], [SPEC-AG-6]). */
export const PLAN_RECURRING = 'plan-recurring';

const PLAN_TASK_PREFIX = 'plan-task:';

/** The key that asks the Agenda to plan a task of the backlog: its editor opens on it ([SPEC-AG-11]). */
export const planTaskKey = (taskId: string): string => `${PLAN_TASK_PREFIX}${taskId}`;

/** The task a key asks to plan, null for any other key. */
export const planTaskId = (key: string): string | null =>
  key.startsWith(PLAN_TASK_PREFIX) ? key.slice(PLAN_TASK_PREFIX.length) : null;

const PLAN_EPIC_PREFIX = 'plan-epic:';

/** The key that asks the Agenda to plan an epic in a session at an hour: its editor opens on it ([SPEC-AG-11]). */
export const planEpicKey = (epicId: string): string => `${PLAN_EPIC_PREFIX}${epicId}`;

/** The epic a key asks to plan, null for any other key. */
export const planEpicId = (key: string): string | null =>
  key.startsWith(PLAN_EPIC_PREFIX) ? key.slice(PLAN_EPIC_PREFIX.length) : null;

export function requestFocus(space: FocusSpace, key: string, text = ''): void {
  counter += 1;
  const seq = counter;
  pending = { space, key, text, seq };
  clearTimeout(expiry);
  expiry = setTimeout(() => consumeFocus(seq), EXPIRES_MS);
  emit();
}

/** Drops the request `seq`, once the space has picked its item. */
export function consumeFocus(seq: number): void {
  if (pending?.seq !== seq) return;
  pending = null;
  clearTimeout(expiry);
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The request waiting for `space`, if any: the space picks the item, then calls `consumeFocus(request.seq)`. */
export function usePendingFocus(space: FocusSpace): FocusRequest | null {
  const request = useSyncExternalStore(
    subscribe,
    () => pending,
    () => null,
  );
  return request !== null && request.space === space ? request : null;
}
