import type { Epic } from '../../../shared/types.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { ToggleGroup } from '../ToggleGroup.tsx';
import {
  ALL_EPICS,
  epicFilter,
  NO_EPIC,
  TASK_STATUSES,
  toggleStatus,
  type Grouping,
  type ListView,
  type TaskStatus,
} from './list-model.ts';
import './backlog.css';

/** The statuses as the buttons and the sections of the list name them. */
export const LIST_STATUS_LABEL: Record<TaskStatus, string> = {
  todo: 'À faire',
  started: 'En cours',
  done: 'Terminées',
};
const GROUPINGS: { value: Grouping; label: string }[] = [
  { value: 'epic', label: 'Epic' },
  { value: 'status', label: 'Statut' },
  { value: 'none', label: 'Aucun' },
];
const EPIC_TITLE_MAX = 28;

// [SPEC-DP-3] [SPEC-UI-6] The filters and the grouping of the Liste, as groups of buttons: the statuses listed (each
// one with the tasks it holds), the epic, how the lines are grouped. The triage filter comes with the analysis of the
// tasks ([SPEC-PL-1]).
export function ListFilters({
  view,
  counts,
  epics,
  onChange,
}: {
  view: ListView;
  counts: Record<TaskStatus, number>;
  epics: readonly Epic[];
  onChange: (view: ListView) => void;
}) {
  return (
    <div className="list-filters">
      <div className="list-filter">
        <span className="meta">Statut</span>
        <ToggleGroup<TaskStatus>
          label="Statut"
          compact
          pressed={view.statuses}
          options={TASK_STATUSES.map((status) => ({
            value: status,
            label: `${LIST_STATUS_LABEL[status]} (${counts[status]})`,
          }))}
          onToggle={(status) => onChange(toggleStatus(view, status))}
        />
      </div>
      {epics.length > 0 ? (
        <div className="list-filter">
          <span className="meta">Epic</span>
          <ChoiceGroup<string>
            label="Epic"
            compact
            value={epicFilter(view, epics)}
            options={[
              { value: ALL_EPICS, label: 'Toutes' },
              ...epics.map((candidate) => ({
                value: candidate.id,
                label:
                  candidate.title.length > EPIC_TITLE_MAX
                    ? `${candidate.title.slice(0, EPIC_TITLE_MAX - 1)}…`
                    : candidate.title,
                title: candidate.title,
              })),
              { value: NO_EPIC, label: 'Sans epic' },
            ]}
            onChange={(next) => onChange({ ...view, epic: next })}
          />
        </div>
      ) : null}
      <div className="list-filter">
        <span className="meta">Grouper</span>
        <ChoiceGroup<Grouping>
          label="Grouper"
          compact
          value={view.grouping}
          options={GROUPINGS}
          onChange={(grouping) => onChange({ ...view, grouping })}
        />
      </div>
    </div>
  );
}
