import { createContext, useContext, useEffect } from 'react';
import { useLatest } from '../use-latest.ts';

/** What a floating panel does when it is asked to close: true once it may go, false when it must stay. */
export type Settle = () => Promise<boolean>;

/** The slot of the `Popover` that holds the panel's `Settle`; null outside a floating panel. */
export const CloseGuardContext = createContext<{ current: Settle | null } | null>(null);

/**
 * [SPEC-UI-9] A panel with something under way when it is asked to close, a text to save for instance, tells the
 * floating panel that holds it: a click outside, a click on its trigger and Escape then wait for `settle`, and the panel
 * stays open when it answers false, so that a refused save keeps its error in view. Outside a floating panel it does
 * nothing.
 */
export function useSettleBeforeClose(settle: Settle): void {
  const slot = useContext(CloseGuardContext);
  const latest = useLatest(settle);
  useEffect(() => {
    if (slot === null) return undefined;
    slot.current = () => latest.current();
    return () => {
      slot.current = null;
    };
  }, [slot, latest]);
}

/** Closes through `close` once the panel has settled what it had under way; at once when it has nothing to settle. */
export function settleThenClose(settle: Settle | null, close: () => void): void {
  if (settle === null) close();
  else void settle().then((done) => (done ? close() : undefined));
}
