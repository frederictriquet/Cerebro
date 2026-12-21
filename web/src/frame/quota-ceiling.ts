import type { UsageWindow } from '../../../shared/machine.ts';

// [SPEC-PL-5] [SPEC-UI-1] The ceiling of the quota the scheduler stops at, as the gauges show it: a mark on each gauge
// and « hors lancements » beside an account that reached it. The scheduler reads the load of an account the same way:
// the highest of its windows.

/** The ceiling read from the scheduler of the machine; `percent` null when there is none to show. */
export interface Ceiling {
  percent: number | null;
  /** Why the ceiling could not be read; a machine without the planner is no failure ([SPEC-PL-15]). */
  error: string | null;
}

export const NO_CEILING: Ceiling = { percent: null, error: null };

export function launchLoad(windows: readonly Pick<UsageWindow, 'percent'>[]): number {
  return Math.max(0, ...windows.map((window) => window.percent));
}

/** An account with at least one gauge whose load reached the ceiling: nothing starts by itself on it. */
export function heldOut(windows: readonly Pick<UsageWindow, 'percent'>[], ceiling: number | null): boolean {
  return ceiling !== null && windows.length > 0 && launchLoad(windows) >= ceiling;
}

/** Where the mark sits on a gauge (percent of its width); none at 100 %, where it would hide at the end. */
export function ceilingMark(ceiling: number | null): number | null {
  return ceiling === null || ceiling >= 100 ? null : Math.max(0, ceiling);
}

export function heldOutTitle(ceiling: number): string {
  return `Plafond de lancement atteint (${Math.round(ceiling)} %) : rien ne part tout seul avec ce compte tant que sa consommation ne redescend pas`;
}
