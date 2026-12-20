import { useMachineSettings } from '../frame/MachineSettings.tsx';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { DELIVERY_LABELS, SLACK_ALERT_TOGGLES } from '../SlackWatchSettings.tsx';
import { SaveError } from './controls.tsx';
import { SlackLead } from './SlackLead.tsx';
import { nextProjectSlack, postingOf, slackChoice, type SlackChange, type SlackChoice } from './slack-settings.ts';
import { useProjectSave } from './use-autosave.ts';
import {
  WATCH_DELIVERIES,
  WATCH_ENDED_DELIVERIES,
  type Project,
  type WatchDelivery,
  type WatchEndedDelivery,
} from '../../../shared/types.ts';

/**
 * [SPEC-UI-9] Card « Slack du projet »: what Cerebro posts to Slack for this project (the settings of the machine,
 * nothing, or its own), saved at each click, and the hand over the project when it lives on several machines.
 */
export function ProjectSlackCard({ project }: { project: Project }) {
  const { slack, slackFailure } = useMachineSettings();
  const { run, busy, error } = useProjectSave(project.id);
  const own = project.slackSettings;
  const choice = slackChoice(own);
  const machine = slack === null ? null : postingOf(slack);

  const change = (what: SlackChange): void => {
    if (what.kind === 'choice' && what.choice === choice) return;
    const next = nextProjectSlack(own, machine, what);
    if (next !== own) void run({ slackSettings: next });
  };
  // Hints name the bot token only once the machine's status is known to lack it.
  const botHint = slack !== null && !slack.enabled ? ' (jeton du bot requis)' : '';

  return (
    <>
      <ChoiceGroup<SlackChoice>
        compact
        label="Envois Slack du projet"
        value={choice}
        disabled={busy}
        options={[
          {
            value: 'machine',
            label: 'Réglages généraux',
            title: 'Les réglages Slack de la machine s’appliquent à ce projet',
          },
          { value: 'off', label: 'Aucun envoi', title: 'Rien de ce projet n’est posté dans Slack' },
          { value: 'custom', label: 'Personnalisé', title: 'Ces réglages remplacent ceux de la machine' },
        ]}
        onChange={(next) => change({ kind: 'choice', choice: next })}
      />
      {choice === 'machine' ? (
        <>
          <p className="hint">Le projet suit les réglages Slack de la machine (carte « Slack », colonne Machine).</p>
          {slack === null && slackFailure !== null ? (
            <p className="meta">
              Statut Slack de la machine indisponible ({slackFailure}) : un réglage personnalisé partira des valeurs par
              défaut.
            </p>
          ) : null}
        </>
      ) : choice === 'off' ? (
        <p className="hint">
          Ni alerte, ni message d’agent (<code>cerebro-notify</code> est refusé), ni résultat d’opération. Les messages
          des fils surveillés sont seulement tapés dans la session, et ignorés une fois celle-ci terminée. La fin de
          tour qui suit une réponse tapée dans le fil d’une session y revient toujours.
        </p>
      ) : own !== null ? (
        <>
          <fieldset className="slack-deliveries">
            <legend>Alertes et messages</legend>
            {SLACK_ALERT_TOGGLES.map((toggle) => (
              <label key={toggle.key} className="slack-toggle" title={toggle.hint}>
                <input
                  type="checkbox"
                  checked={own[toggle.key]}
                  disabled={busy}
                  onChange={(event) => change({ kind: 'alert', key: toggle.key, on: event.target.checked })}
                />
                {toggle.label}
              </label>
            ))}
          </fieldset>
          <fieldset className="slack-deliveries">
            <legend>Fils surveillés, session active</legend>
            {WATCH_DELIVERIES.map((mode: WatchDelivery) => (
              <label key={mode} className="slack-toggle" title={DELIVERY_LABELS[mode].hint}>
                <input
                  type="checkbox"
                  checked={own.watchDeliveryLive.includes(mode)}
                  // At least one mode while the session runs.
                  disabled={busy || (own.watchDeliveryLive.length === 1 && own.watchDeliveryLive[0] === mode)}
                  onChange={(event) => change({ kind: 'live', mode, on: event.target.checked })}
                />
                {DELIVERY_LABELS[mode].label}
                {mode === 'inject' ? '' : botHint}
              </label>
            ))}
          </fieldset>
          <fieldset className="slack-deliveries">
            <legend>Fils surveillés, session terminée</legend>
            {WATCH_ENDED_DELIVERIES.map((mode: WatchEndedDelivery) => (
              <label key={mode} className="slack-toggle" title={DELIVERY_LABELS[mode].hint}>
                <input
                  type="checkbox"
                  checked={own.watchDeliveryEnded.includes(mode)}
                  disabled={busy}
                  onChange={(event) => change({ kind: 'ended', mode, on: event.target.checked })}
                />
                {DELIVERY_LABELS[mode].label}
                {botHint}
              </label>
            ))}
            {own.watchDeliveryEnded.length === 0 ? <p className="meta">Aucun : les messages sont ignorés.</p> : null}
          </fieldset>
          <p className="hint">
            Le délai avant alerte et la lecture des fils (intervalle, durée de vie, mes messages, surveillance après un
            post) restent ceux de la carte « Slack » de la machine.
          </p>
        </>
      ) : null}
      <SaveError message={error} />
      <SlackLead key={`lead-${project.id}`} projectId={project.id} />
    </>
  );
}
