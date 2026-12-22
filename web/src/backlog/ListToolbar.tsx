import type { ReactNode } from 'react';
import type { Epic } from '../../../shared/types.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { ToggleGroup } from '../ToggleGroup.tsx';
import { LaunchPill } from './LaunchPill.tsx';
import {
  ALL_EPICS,
  epicFilter,
  NO_EPIC,
  TASK_STATUSES,
  toggleStatus,
  toggleTriage,
  TRIAGE_KEYS,
  type Grouping,
  type ListView,
  type TaskStatus,
  type TriageKey,
} from './list-model.ts';
import { LIST_STATUS_LABEL } from './ListFilters.tsx';
import { TasksViewToggle } from './TasksViewToggle.tsx';
import type { TasksView } from './tasks-view.ts';
import { TriageIcon } from './TriageIcon.tsx';
import './backlog.css';

const GROUPINGS: { value: Grouping; label: string }[] = [
  { value: 'epic', label: 'Epic' },
  { value: 'status', label: 'Statut' },
  { value: 'none', label: 'Aucun' },
];
const TRIAGE_LABEL: Record<TriageKey, string> = {
  autonomous: 'Autonome',
  human: 'Humain',
  prerequisite: 'Prérequis',
};
const TRIAGE_TITLE: Record<TriageKey, string> = {
  autonomous: 'Un agent peut les traiter seuls',
  human: 'Une question, une action ou une confirmation attend ta décision',
  prerequisite: 'Elles attendent la fin d’une autre tâche',
};
const EPIC_TITLE_MAX = 28;

// [SPEC-UI-6] [SPEC-DP-3] The two bars over the Liste, as the mockup has them. The first: the views, the statuses, the
// grouping and the « Filtrer… » field (then what the head of the space adds, such as deleting the finished tasks). The
// second: the verdicts of the analysis with their counts, the epic, and the state of the automatic launch.
export function ListToolbar({
  projectId,
  tasksView,
  onTasksView,
  view,
  counts,
  triageCounts,
  epics,
  onChange,
  withFilters,
  children,
}: {
  projectId: string;
  tasksView: TasksView;
  onTasksView: (view: TasksView) => void;
  view: ListView;
  counts: Record<TaskStatus, number>;
  triageCounts: Record<TriageKey, number>;
  epics: readonly Epic[];
  onChange: (view: ListView) => void;
  /** The filters make no sense on a project without a task. */
  withFilters: boolean;
  /** Next to the « Filtrer… » field: what the head of the space adds (deleting the finished tasks). */
  children?: ReactNode;
}) {
  return (
    <>
      <div className="list-toolbar">
        <TasksViewToggle view={tasksView} onChange={onTasksView} />
        {withFilters ? (
          <>
            <span className="list-vsep" aria-hidden="true" />
            <div className="list-chips">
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
              <span className="meta">Grouper</span>
              <ChoiceGroup<Grouping>
                label="Grouper"
                compact
                value={view.grouping}
                options={GROUPINGS}
                onChange={(grouping) => onChange({ ...view, grouping })}
              />
            </div>
            <div className="list-end">
              <label className="list-search">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="6.5" />
                  <path d="m20 20-4-4" />
                </svg>
                <input
                  type="search"
                  value={view.query}
                  placeholder="Filtrer…"
                  aria-label="Filtrer les tâches par titre ou par code"
                  onChange={(event) => onChange({ ...view, query: event.target.value })}
                />
              </label>
              {children}
            </div>
          </>
        ) : null}
      </div>
      {withFilters ? (
        <div className="list-toolbar">
          <span className="meta">Triage</span>
          <div className="list-chips" role="group" aria-label="Triage">
            {TRIAGE_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={view.triage.has(key)}
                title={TRIAGE_TITLE[key]}
                className={`list-chip triage-${key}${view.triage.has(key) ? ' on' : ''}`}
                onClick={() => onChange(toggleTriage(view, key))}
              >
                <TriageIcon kind={key} />
                {TRIAGE_LABEL[key]} <b>{triageCounts[key]}</b>
              </button>
            ))}
            {epics.length > 0 ? (
              <>
                <span className="meta list-epic-label">Epic</span>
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
              </>
            ) : null}
          </div>
          <div className="list-end">
            <LaunchPill projectId={projectId} />
          </div>
        </div>
      ) : null}
    </>
  );
}
