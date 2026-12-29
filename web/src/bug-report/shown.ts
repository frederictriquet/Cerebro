import { useSyncExternalStore } from 'react';
import { readFlag, writeFlag } from '../storage.ts';

// [SPEC-BR-2] Whether the floating button is on screen: one choice for this browser, read by the widget and by its card
// in the Settings, so that the button comes and goes at the click.

export const BUG_REPORT_KEY = 'cerebro.bugReport';

// The choice of this visit. The browser may refuse to keep it (private window, quota): it applies anyway, and the card
// says that it is not remembered.
let current: boolean | null = null;
const listeners = new Set<() => void>();

function read(): boolean {
  current ??= readFlag(BUG_REPORT_KEY, true);
  return current;
}

/** Applies the choice; returns why the browser could not keep it, or null. */
export function setBugReportShown(shown: boolean): string | null {
  current = shown;
  const failure = writeFlag(BUG_REPORT_KEY, shown);
  for (const listener of listeners) listener();
  return failure;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBugReportShown(): boolean {
  return useSyncExternalStore(subscribe, read, () => true);
}
