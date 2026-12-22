import { useState } from 'react';
import { updateSlackSettings } from '../api.ts';
import { errorMessage } from '../format.ts';
import { href, scopeHash } from '../route.ts';
import { projectSlackLabel } from '../settings/slack-settings.ts';
import { NumberSetting, SLACK_ALERT_TOGGLES, SlackWatchSettings, ToggleField } from '../SlackWatchSettings.tsx';
import { useStore } from '../store.tsx';
import type { SlackSettings, SlackStatus } from '../../../shared/machine.ts';

/** Slack alerts and watched threads of the machine: the panel of the Slack item of the status bar. */
export function SlackPanel({
  status,
  onChange,
  onNavigate,
}: {
  status: SlackStatus;
  onChange: (status: SlackStatus) => void;
  /** Called when a link of the panel leaves for another screen: the popover of the status bar closes. */
  onNavigate?: () => void;
}) {
  const [error, setError] = useState<string | null>(null);

  const save = async (patch: Partial<SlackSettings>): Promise<void> => {
    setError(null);
    const previous = status;
    onChange({ ...status, ...patch });
    try {
      onChange(await updateSlackSettings(patch));
    } catch (err) {
      onChange(previous);
      setError(errorMessage(err, 'Enregistrement impossible'));
    }
  };

  return (
    <div className="slack-panel">
      {status.enabled ? null : (
        <p className="empty-hint">Slack n'est pas configuré : ces réglages s'appliqueront une fois le jeton défini.</p>
      )}
      <ProjectSlackOverrides onNavigate={onNavigate} />
      <ToggleField label="Alertes">
        {SLACK_ALERT_TOGGLES.map((toggle) => (
          <label key={toggle.key} className="slack-toggle" title={toggle.hint}>
            <input
              type="checkbox"
              checked={status[toggle.key]}
              onChange={(e) => void save({ [toggle.key]: e.target.checked })}
            />
            {toggle.label}
          </label>
        ))}
      </ToggleField>
      <NumberSetting
        key={`delay-${status.delaySeconds}`}
        label="Délai"
        unit="s avant alerte"
        value={status.delaySeconds}
        min={0}
        max={3600}
        step={5}
        disabled={!status.waiting && !status.idle}
        invalid="Délai entre 0 et 3600 secondes"
        onSave={(value) => void save({ delaySeconds: value })}
        onError={setError}
      />
      <SlackWatchSettings status={status} save={(patch) => void save(patch)} onError={setError} />
      {error ? <p className="form-error">{error}</p> : null}
    </div>
  );
}

// Ces réglages ne valent pas pour les projets qui ont les leurs : on les nomme pour éviter de chercher ici leur effet.
function ProjectSlackOverrides({ onNavigate }: { onNavigate?: () => void }) {
  const { projects } = useStore();
  const overrides = projects.flatMap((project) => {
    const label = projectSlackLabel(project);
    return label === null ? [] : [{ project, label }];
  });
  if (overrides.length === 0) return null;
  return (
    <p className="meta">
      Remplacés par leurs propres réglages :{' '}
      {overrides.map(({ project, label }, index) => (
        <span key={project.id}>
          {index > 0 ? ', ' : null}
          <a
            href={href(scopeHash(project.id, 'settings'))}
            title="Ce projet a ses propres réglages Slack : réglages du projet"
            onClick={onNavigate}
          >
            {project.name}
          </a>{' '}
          ({label})
        </span>
      ))}
      .
    </p>
  );
}
