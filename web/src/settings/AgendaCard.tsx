import { useReminderChannels } from '../agenda/reminder-channels.ts';
import { notificationProblem, slackFailure, slackHint } from '../agenda/reminder-texts.ts';
import { useReminders } from '../agenda/use-reminders.ts';
import { useCalendarReading } from '../agenda/useCalendar.ts';
import { useAsyncAction } from '../async-action.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { NumberSetting, Setting } from './controls.tsx';
import { parseReminderMinutes, REMINDER_MESSAGE } from './planning.ts';

// [SPEC-AG-4] Machine › Agenda Outlook: when a meeting is announced and by which channel. The lead and the direct message
// in Slack belong to the machine (`agenda-reminders.json`, through `/api/agenda/reminders`); the beep and the system
// notification belong to this browser, like the cards of « Notifications et son ».

export function AgendaCard() {
  const { view, failure, reload, save } = useReminders();
  const calendar = useCalendarReading();
  const channels = useReminderChannels();
  const slack = useAsyncAction((on: boolean) => save({ slack: on }), { fallback: 'Enregistrement impossible' });
  if (view === null)
    return (
      <>
        <p className={failure === null ? 'state-note' : 'form-error'} role={failure === null ? undefined : 'alert'}>
          {failure ?? 'Lecture des rappels…'}
        </p>
        {failure === null ? null : (
          <div className="row-actions">
            <button type="button" className="btn" onClick={reload}>
              Réessayer
            </button>
          </div>
        )}
      </>
    );
  return (
    <>
      {calendar.status !== null && !calendar.status.enabled ? (
        <p className="state-note">Cette machine ne lit aucun agenda Outlook : ces rappels n’ont rien à annoncer.</p>
      ) : null}
      {view.fileError === null ? null : (
        <p className="form-error" role="alert">
          agenda-reminders.json est illisible, les valeurs par défaut s’appliquent et rien n’est enregistré :{' '}
          {view.fileError}
        </p>
      )}
      {failure === null ? null : (
        <p className="form-error" role="alert">
          Lecture des rappels impossible : {failure}
        </p>
      )}
      <NumberSetting
        label="Rappel"
        field="reminderMinutes"
        unit="min avant"
        hint="Minutes avant le début d’une réunion. Vaut pour la puce, la notification et le message Slack."
        stored={String(view.reminderMinutes)}
        parse={parseReminderMinutes}
        message={REMINDER_MESSAGE}
        save={(reminderMinutes) => save({ reminderMinutes })}
      />
      <Setting
        label="Navigateur"
        hint="Joués par la puce de la barre du haut tant que cette page est ouverte ; ces deux réglages valent pour ce navigateur."
        error={channels.storeError ?? notificationProblem(channels)}
      >
        <label className="slack-toggle">
          <input type="checkbox" checked={channels.beep} onChange={(event) => channels.setBeep(event.target.checked)} />
          bip
        </label>
        <label className="slack-toggle">
          <input
            type="checkbox"
            checked={channels.notification}
            onChange={(event) => channels.setNotification(event.target.checked)}
          />
          notification système
        </label>
      </Setting>
      <Setting label="Message direct Slack" hint={slackHint(view)} error={slack.error ?? slackFailure(view)}>
        <ChoiceGroup
          compact
          label="Message direct Slack"
          value={view.slackOn ? 'on' : 'off'}
          disabled={!view.slackConfigured || slack.busy}
          options={[
            { value: 'on', label: 'activé' },
            { value: 'off', label: 'désactivé' },
          ]}
          onChange={(next) => {
            if ((next === 'on') !== view.slackOn) void slack.run(next === 'on');
          }}
        />
      </Setting>
    </>
  );
}
