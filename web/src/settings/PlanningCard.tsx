import {
  DEFAULT_WINDOW,
  isClock,
  parseWhole,
  PLANNING_CLOCK_MESSAGE,
  PLANNING_NOTIFY_FAILURE_LABEL,
  PLANNING_NOTIFY_FAILURE_TITLE,
  PLANNING_PARALLEL_ARIA_LABEL,
  PLANNING_PARALLEL_HINT,
  PLANNING_PARALLEL_UNIT,
  PLANNING_PROPOSE_QUOTA_LABEL,
  PLANNING_PROPOSE_QUOTA_TITLE,
  PLANNING_WINDOW_END_LABEL,
  PLANNING_WINDOW_OPTIONS,
  PLANNING_WINDOW_START_LABEL,
  SESSION_CAP_MESSAGE,
  windowHint,
} from './planning.ts';
import { MAX_SESSION_CAP, type PlanningSettings } from '../../../shared/scheduler.ts';
import type { Project } from '../../../shared/types.ts';
import { ProjectChoice, ProjectToggle, Setting } from './controls.tsx';
import { useDraft, useProjectSave } from './use-autosave.ts';

// [SPEC-PL-11] Projet › Planification: when the project may start tasks by itself, how many at once, what a failure does.

/** Sessions of the project at work at the same time, saved when the field is left. */
function ParallelSetting({ project }: { project: Project }) {
  const { run, busy, error, setError } = useProjectSave(project.id);
  const { draft, setDraft, leave } = useDraft(String(project.planningSettings.parallel));
  return (
    <Setting label="Parallèle" unit={PLANNING_PARALLEL_UNIT} hint={PLANNING_PARALLEL_HINT} error={error}>
      <input
        className="threshold-field"
        aria-label={PLANNING_PARALLEL_ARIA_LABEL}
        inputMode="numeric"
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() =>
          leave(async (text) => {
            const parallel = parseWhole(text, MAX_SESSION_CAP);
            if (parallel === null) {
              setError(SESSION_CAP_MESSAGE);
              return false;
            }
            return run({ planningSettings: { parallel } });
          })
        }
      />
    </Setting>
  );
}

/** One hour of the window, saved when the field is left. */
function HourSetting({ project, end }: { project: Project; end: boolean }) {
  const window = project.planningSettings.window as NonNullable<PlanningSettings['window']>;
  const { run, busy, error, setError } = useProjectSave(project.id);
  const stored = end ? window.end : window.start;
  const { draft, setDraft, leave } = useDraft(stored);
  return (
    <label className="window-hour">
      {end ? 'à' : 'de'}
      <input
        type="time"
        aria-label={end ? PLANNING_WINDOW_END_LABEL : PLANNING_WINDOW_START_LABEL}
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() =>
          leave(async (text) => {
            if (!isClock(text)) {
              setError(PLANNING_CLOCK_MESSAGE);
              return false;
            }
            return run({ planningSettings: { window: end ? { ...window, end: text } : { ...window, start: text } } });
          })
        }
      />
      {error === null ? null : (
        <span className="form-error setting-error" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

export function PlanningCard({ project }: { project: Project }) {
  const settings = project.planningSettings;
  return (
    <>
      <ProjectChoice
        projectId={project.id}
        label="Fenêtre"
        hint={windowHint(settings.window)}
        value={settings.window === null ? 'all-day' : 'window'}
        options={PLANNING_WINDOW_OPTIONS}
        toPatch={(choice) => ({ planningSettings: { window: choice === 'all-day' ? null : DEFAULT_WINDOW } })}
      />
      {settings.window === null ? null : (
        <div className="window-hours">
          <HourSetting project={project} end={false} />
          <HourSetting project={project} end />
        </div>
      )}
      <ParallelSetting project={project} />
      <Setting label="Échec" error={null}>
        <ProjectToggle
          projectId={project.id}
          label={PLANNING_NOTIFY_FAILURE_LABEL}
          title={PLANNING_NOTIFY_FAILURE_TITLE}
          checked={settings.notifyOnFailure}
          toPatch={(notifyOnFailure) => ({ planningSettings: { notifyOnFailure } })}
        />
        <ProjectToggle
          projectId={project.id}
          label={PLANNING_PROPOSE_QUOTA_LABEL}
          title={PLANNING_PROPOSE_QUOTA_TITLE}
          checked={settings.proposeSessionOnQuota}
          toPatch={(proposeSessionOnQuota) => ({ planningSettings: { proposeSessionOnQuota } })}
        />
      </Setting>
    </>
  );
}
