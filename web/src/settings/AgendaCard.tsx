import { useCallback, useRef, useState } from 'react';
import { useReminderChannels } from '../agenda/reminder-channels.ts';
import { useCalendarReading } from '../agenda/useCalendar.ts';
import { useAsyncAction } from '../async-action.ts';
import { clock } from '../calendar.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { errorMessage } from '../format.ts';
import { usePolling } from '../polling.tsx';
import { useStore } from '../store.tsx';
import type { ReminderSettings, ReminderView } from '../../../shared/agenda-reminders.ts';
import { loadReminders, saveReminders } from './agenda-reminders-api.ts';
import { NumberSetting, Setting } from './controls.tsx';
import { parseReminderMinutes, REMINDER_MESSAGE } from './planning.ts';

// [SPEC-AG-4] Machine › Agenda Outlook: when a meeting is announced and by which channel. The lead and the direct message
// in Slack belong to the machine (`agenda-reminders.json`, through `/api/agenda/reminders`); the beep and the system
// notification belong to this browser, like the cards of « Notifications et son ».

const REFRESH_MS = 30_000;

/**
 * The reminders of the machine, read again every 30 s: a refusal of Slack happens in the server, whenever. A reading
 * that began before a save is older than it, so its answer is dropped.
 */
function useReminders(): {
  view: ReminderView | null;
  failure: string | null;
  reload: () => void;
  save: (patch: Partial<ReminderSettings>) => Promise<ReminderView>;
} {
  const { connected } = useStore();
  const [view, setView] = useState<ReminderView | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const saves = useRef(0);
  const read = useCallback(async () => ({ at: saves.current, loaded: await loadReminders() }), []);
  const refresh = usePolling(read, REFRESH_MS, {
    enabled: connected,
    onData: ({ at, loaded }) => {
      if (at !== saves.current) return;
      setView(loaded);
      setFailure(null);
    },
    onError: (cause) => setFailure(errorMessage(cause, 'Lecture des rappels impossible')),
  });
  return {
    view,
    failure,
    reload: () => void refresh(),
    save: async (patch) => {
      saves.current += 1;
      try {
        const saved = await saveReminders(patch);
        setView(saved);
        setFailure(null);
        return saved;
      } finally {
        saves.current += 1;
      }
    },
  };
}

/** What the direct message in Slack depends on, said once under its setting. */
export function slackHint(view: Pick<ReminderView, 'slack' | 'slackConfigured' | 'slackOn' | 'otherMachines'>): string {
  if (!view.slackConfigured)
    return 'Slack n’est pas configuré sur cette machine (carte Slack) : aucun message ne part.';
  const others = view.otherMachines;
  if (others > 0 && (view.slack === null || view.slackOn)) {
    const many = others > 1;
    const declared = many ? `${others} autres machines sont déclarées` : 'une autre machine est déclarée';
    return view.slack === null
      ? `À activer sur une seule machine : ${declared} et ${many ? 'enverraient chacune' : 'enverrait aussi'} le rappel.`
      : `À activer sur une seule machine : ${declared}, ${many ? 'elles ne doivent pas' : 'elle ne doit pas'} l’activer aussi.`;
  }
  return 'Envoyé par le serveur, navigateur fermé compris, une fois par rendez-vous.';
}

/** Why the last message was refused, beside the setting, with the hour of the refusal. */
export function slackFailure(view: Pick<ReminderView, 'slackError'>): string | null {
  return view.slackError === null
    ? null
    : `Dernier message refusé à ${clock(view.slackError.at)} : ${view.slackError.message}`;
}

export function AgendaCard() {
  const { view, failure, reload, save } = useReminders();
  const calendar = useCalendarReading();
  const channels = useReminderChannels();
  const slack = useAsyncAction((on: boolean) => save({ slack: on }), { fallback: 'Enregistrement impossible' });
  if (view === null)
    return (
      <>
        <p className={failure === null ? 'hint' : 'form-error'} role={failure === null ? undefined : 'alert'}>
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
  const permissionProblem = !channels.notification
    ? null
    : channels.permission === 'denied'
      ? 'Notifications bloquées par le navigateur'
      : channels.permission === 'unsupported'
        ? 'Notifications système non prises en charge par ce navigateur'
        : null;
  return (
    <>
      {calendar.status !== null && !calendar.status.enabled ? (
        <p className="hint">Cette machine ne lit aucun agenda Outlook : ces rappels n’ont rien à annoncer.</p>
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
        hint="Minutes avant le début d’une réunion. Vaut pour la puce, la notification et le message Slack."
        stored={String(view.reminderMinutes)}
        parse={parseReminderMinutes}
        message={REMINDER_MESSAGE}
        save={(reminderMinutes) => save({ reminderMinutes })}
      />
      <Setting
        label="Bip et notification"
        hint="Joués par la puce de la barre du haut tant que cette page est ouverte ; ces deux réglages valent pour ce navigateur."
        error={channels.storeError ?? permissionProblem}
      >
        <label className="slack-toggle">
          <input type="checkbox" checked={channels.beep} onChange={(event) => channels.setBeep(event.target.checked)} />
          Bip
        </label>
        <label className="slack-toggle">
          <input
            type="checkbox"
            checked={channels.notification}
            onChange={(event) => channels.setNotification(event.target.checked)}
          />
          Notification système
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
