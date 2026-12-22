import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store.tsx';
import { analyse, taskGraph, type MapPick, type TaskGraph } from './graph.ts';
import { layoutGraph, type MapLayout } from './graph-layout.ts';
import { ALL_EPICS } from './list-model.ts';

// [SPEC-DP-4] What the Carte keeps while it is shown: the buttons of « Afficher », the zoom, the card picked, and the graph
// they give. The space that shows the Carte holds it, because the inspector at the side of the map reads the pick.

export interface MapOptions {
  /** « Chemin critique »: the longest chain of open tasks is picked out. */
  critical: boolean;
  /** « Terminées masquées ». */
  hideDone: boolean;
  /** « Autres projets »: the prerequisites and delegations of other projects (never in the scope « Tous »). */
  showOthers: boolean;
  /** The scale of the map: 1 is 100 %. */
  zoom: number;
  /** « Epic »: `ALL_EPICS`, `NO_EPIC` or the id of the one epic whose lane the map keeps (a project's map only). */
  epic: string;
}

export const DEFAULT_MAP_OPTIONS: MapOptions = {
  critical: true,
  hideDone: true,
  showOthers: true,
  zoom: 1,
  epic: ALL_EPICS,
};

/** The scales the buttons − and + go through. */
export const ZOOM_LEVELS: readonly number[] = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5];

/** The scale after one step of the zoom buttons: the level next to `zoom` in the direction asked, or `zoom` itself at the end. */
export function zoomStep(zoom: number, direction: 1 | -1): number {
  const from = ZOOM_LEVELS.reduce(
    (best, level, at) => (Math.abs(level - zoom) < Math.abs((ZOOM_LEVELS[best] ?? 1) - zoom) ? at : best),
    0,
  );
  const at = Math.min(ZOOM_LEVELS.length - 1, Math.max(0, from + direction));
  return ZOOM_LEVELS[at] ?? zoom;
}

/** « 100 % ». */
export function zoomLabel(zoom: number): string {
  return `${Math.round(zoom * 100)} %`;
}

export interface CarteState {
  options: MapOptions;
  setOptions: (options: MapOptions) => void;
  /** What the user picked on the map last, which the map may no longer show. */
  picked: MapPick | null;
  setPicked: (pick: MapPick | null) => void;
  /** Null while the Carte is not shown: nothing is worked out for a Liste. */
  graph: TaskGraph | null;
  layout: MapLayout | null;
}

/**
 * [SPEC-DP-4] The state of the Carte of `projectId` (null: every project of the machine, « Tous »). The levels and cycles
 * are worked out from the tasks of the machine only when they change, not when a button of the map does.
 */
export function useCarteState(projectId: string | null, active: boolean): CarteState {
  const { tasks, epics, projects } = useStore();
  const [options, setOptions] = useState<MapOptions>(DEFAULT_MAP_OPTIONS);
  const [picked, setPicked] = useState<MapPick | null>(null);
  // A map that comes back starts from what the list picked, not from what it had picked before.
  useEffect(() => {
    if (!active) setPicked(null);
  }, [active]);
  const analysis = useMemo(() => (active ? analyse(tasks) : null), [active, tasks]);
  const graph = useMemo(
    () =>
      analysis === null
        ? null
        : taskGraph(
            { tasks, epics, projects, analysis },
            { projectId, hideDone: options.hideDone, showOthers: options.showOthers, epic: options.epic },
          ),
    [analysis, tasks, epics, projects, projectId, options.hideDone, options.showOthers, options.epic],
  );
  const layout = useMemo(() => (graph === null ? null : layoutGraph(graph)), [graph]);
  return { options, setOptions, picked, setPicked, graph, layout };
}
