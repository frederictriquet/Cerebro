import { DEFAULT_WINDOW, isClock, parseWhole, SESSION_CAP_MESSAGE, windowHint } from './planning.ts';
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
    <Setting
      label="Parallèle"
      unit="sessions au plus"
      hint="Sessions du projet au travail en même temps, dans la limite de la machine. 0 : rien ne part tout seul."
      error={error}
    >
      <input
        className="threshold-field"
        aria-label="Sessions en parallèle"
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
        aria-label={end ? 'Fin de la fenêtre' : 'Début de la fenêtre'}
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() =>
          leave(async (text) => {
            if (!isClock(text)) {
              setError('Une heure, par exemple 09:00');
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
        options={[
          { value: 'all-day', label: 'toute la journée', title: 'Une tâche peut partir à toute heure' },
          { value: 'window', label: 'de … à …', title: 'Rien ne part tout seul en dehors de ces heures' },
        ]}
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
          label="me notifier"
          title="Une exécution en échec est notifiée comme une session à regarder"
          checked={settings.notifyOnFailure}
          toPatch={(notifyOnFailure) => ({ planningSettings: { notifyOnFailure } })}
        />
        <ProjectToggle
          projectId={project.id}
          label="quota atteint : proposer une nouvelle session"
          title="Quand le compte est au plafond de quota, Cerebro propose d’ouvrir une session sur un autre compte"
          checked={settings.proposeSessionOnQuota}
          toPatch={(proposeSessionOnQuota) => ({ planningSettings: { proposeSessionOnQuota } })}
        />
      </Setting>
      <p className="hint">Les plafonds de la machine s’appliquent en plus : voir la carte Planificateur.</p>
    </>
  );
}
