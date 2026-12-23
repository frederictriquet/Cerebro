import type { ReactNode } from 'react';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { useStore } from '../store.tsx';
import { ToggleGroup } from '../ToggleGroup.tsx';
import { zoomLabel, zoomStep, ZOOM_LEVELS, type MapOptions } from './carte-state.ts';
import { epicChoices } from './epic-choices.ts';
import type { TaskGraph } from './graph.ts';
import { LaunchPill } from './LaunchPill.tsx';
import { epicFilter } from './list-model.ts';
import './backlog.css';

type MapToggle = 'critical' | 'done' | 'others';

// [SPEC-DP-4] [SPEC-UI-6] The two bars of the Carte, at the root of the space like those of the Liste and the Pipeline,
// above the panels: the views, the layout, the epic and the zoom; then what to show and the state of the automatic
// launch.
export function CarteBars({
  graph,
  options,
  onOptions,
  allProjects,
  projectId,
  head,
}: {
  graph: TaskGraph;
  options: MapOptions;
  onOptions: (options: MapOptions) => void;
  /** The scope « Tous »: there is no « Autres projets ». */
  allProjects: boolean;
  /** The project of the map (none for « Tous »): its epics fill the « Epic » filter, its queue the launch pill. */
  projectId?: string;
  /** The first thing of the first bar: the choice of the view. */
  head?: ReactNode;
}) {
  const { epics } = useStore();
  const pressed = new Set<MapToggle>();
  if (options.critical) pressed.add('critical');
  if (options.hideDone) pressed.add('done');
  if (options.showOthers) pressed.add('others');
  const toggles: { value: MapToggle; label: string; title: string }[] = [
    {
      value: 'critical',
      label: 'Chemin critique',
      title: 'Mettre en évidence la plus longue chaîne de tâches ouvertes',
    },
    { value: 'done', label: `Terminées masquées (${graph.done})`, title: 'Masquer les tâches terminées' },
  ];
  if (!allProjects) {
    toggles.push({
      value: 'others',
      label: `Autres projets (${graph.others})`,
      title: 'Montrer les prérequis et les délégations d’autres projets',
    });
  }
  const toggle = (value: MapToggle): void => {
    if (value === 'critical') onOptions({ ...options, critical: !options.critical });
    else if (value === 'done') onOptions({ ...options, hideDone: !options.hideDone });
    else onOptions({ ...options, showOthers: !options.showOthers });
  };
  // [SPEC-DP-4] « Epic »: the lanes of one epic only. A project's map only: « Tous » has an epic per project.
  const ownEpics = projectId === undefined ? [] : epics.filter((candidate) => candidate.projectId === projectId);
  return (
    <div className="tasks-bars">
      <div className="list-toolbar">
        {head === undefined ? null : (
          <>
            {head}
            <span className="list-vsep" aria-hidden="true" />
          </>
        )}
        <div className="list-chips">
          <span className="list-chip on static" title="Une ligne par epic">
            Couloirs : epics
          </span>
          <span className="list-chip on static" title="Une colonne par niveau de dépendances">
            Colonnes : niveaux
          </span>
          {ownEpics.length > 0 ? (
            <>
              <span className="meta list-epic-label">Epic</span>
              <ChoiceGroup<string>
                label="Epic"
                compact
                value={epicFilter({ epic: options.epic }, ownEpics)}
                options={epicChoices(ownEpics)}
                onChange={(next) => onOptions({ ...options, epic: next })}
              />
            </>
          ) : null}
        </div>
        <div className="list-end">
          <div className="carte-zoom" role="group" aria-label="Zoom">
            <button
              type="button"
              className="btn"
              aria-label="Zoom arrière"
              disabled={options.zoom <= (ZOOM_LEVELS[0] ?? 1)}
              onClick={() => onOptions({ ...options, zoom: zoomStep(options.zoom, -1) })}
            >
              −
            </button>
            <button
              type="button"
              className="btn carte-zoom-value"
              title="Revenir à 100 %"
              onClick={() => onOptions({ ...options, zoom: 1 })}
            >
              {zoomLabel(options.zoom)}
            </button>
            <button
              type="button"
              className="btn"
              aria-label="Zoom avant"
              disabled={options.zoom >= (ZOOM_LEVELS[ZOOM_LEVELS.length - 1] ?? 1)}
              onClick={() => onOptions({ ...options, zoom: zoomStep(options.zoom, 1) })}
            >
              +
            </button>
          </div>
        </div>
      </div>
      <div className="list-toolbar">
        <span className="meta">Afficher</span>
        <div className="list-chips">
          <ToggleGroup<MapToggle> label="Afficher" compact pressed={pressed} options={toggles} onToggle={toggle} />
        </div>
        {projectId === undefined ? null : (
          <div className="list-end">
            <LaunchPill projectId={projectId} />
          </div>
        )}
      </div>
    </div>
  );
}
