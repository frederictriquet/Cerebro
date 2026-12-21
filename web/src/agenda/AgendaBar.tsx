import { useAsyncAction } from '../async-action.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { ToggleGroup, type Toggle } from '../ToggleGroup.tsx';
import { periodTitle, periodWeek, type AgendaMode, type Period } from './period.ts';
import { useReminderChannels } from './reminder-channels.ts';
import { notificationProblem, slackFailure, slackHint } from './reminder-texts.ts';
import type { Reminders } from './use-reminders.ts';

// [SPEC-AG-6] The bar of the Agenda screen: the period (« 14 – 20 décembre 2026, semaine 51 »), « Aujourd'hui », the
// arrows, the display (Jour, Semaine) and the reminders (bip, notif, Slack).

type Channel = 'beep' | 'notification' | 'slack';

const MODES: { value: AgendaMode; label: string }[] = [
  { value: 'day', label: 'Jour' },
  { value: 'week', label: 'Semaine' },
];

/**
 * [SPEC-AG-4] « Rappels » of the bar: the beep and the system notification of this browser, and the direct message in
 * Slack of the machine. What a change cannot do (the browser keeps nothing, the notification is blocked, the machine
 * refuses) is written beside the group, and the group keeps the value that the machine and the browser hold.
 */
export function RemindersGroup({ reminders }: { reminders: Reminders }) {
  const { view, failure, save } = reminders;
  const channels = useReminderChannels();
  const slack = useAsyncAction((on: boolean) => save({ slack: on }), { fallback: 'Enregistrement impossible' });
  const pressed = new Set<Channel>();
  if (channels.beep) pressed.add('beep');
  if (channels.notification) pressed.add('notification');
  if (view?.slackOn) pressed.add('slack');
  const options: Toggle<Channel>[] = [
    { value: 'beep', label: 'Bip', title: 'Bip à l’approche d’un rendez-vous (ce navigateur)' },
    {
      value: 'notification',
      label: 'Notif',
      title: 'Notification système à l’approche d’un rendez-vous (ce navigateur)',
    },
    {
      value: 'slack',
      label: 'Slack',
      title: view === null ? 'Lecture des rappels…' : `Message direct Slack. ${slackHint(view)}`,
      disabled: !view?.slackConfigured || slack.busy,
    },
  ];
  const problems = [
    channels.storeError === null ? null : `Réglage des rappels non gardé par ce navigateur : ${channels.storeError}`,
    notificationProblem(channels),
    slack.error === null ? null : `Slack : ${slack.error}`,
    view === null ? null : slackFailure(view),
    failure === null ? null : `Lecture des rappels impossible : ${failure}`,
  ].filter((problem): problem is string => problem !== null);
  return (
    <div className="agenda-reminders">
      <span className="agenda-reminders-label">Rappels</span>
      <ToggleGroup
        compact
        label="Rappels"
        options={options}
        pressed={pressed}
        onToggle={(channel) => {
          if (channel === 'beep') channels.setBeep(!channels.beep);
          else if (channel === 'notification') channels.setNotification(!channels.notification);
          else if (view !== null) void slack.run(!view.slackOn);
        }}
      />
      {problems.map((problem) => (
        <span key={problem} className="form-error agenda-reminders-problem" role="alert">
          {problem}
        </span>
      ))}
    </div>
  );
}

export function AgendaBar({
  period,
  onToday,
  onShift,
  onMode,
  reminders,
}: {
  period: Period;
  onToday: () => void;
  onShift: (direction: -1 | 1) => void;
  onMode: (mode: AgendaMode) => void;
  reminders: Reminders;
}) {
  const unit = period.mode === 'day' ? { before: 'Jour précédent', after: 'Jour suivant' } : null;
  return (
    <div className="agenda-bar">
      <div className="agenda-nav" role="group" aria-label="Période">
        <button type="button" className="btn" onClick={onToday}>
          Aujourd’hui
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={unit?.before ?? 'Semaine précédente'}
          title={unit?.before ?? 'Semaine précédente'}
          onClick={() => onShift(-1)}
        >
          ‹
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={unit?.after ?? 'Semaine suivante'}
          title={unit?.after ?? 'Semaine suivante'}
          onClick={() => onShift(1)}
        >
          ›
        </button>
      </div>
      <h2 className="agenda-period">
        {periodTitle(period)}
        <span className="agenda-week">, {periodWeek(period)}</span>
      </h2>
      <ChoiceGroup compact label="Affichage" value={period.mode} options={MODES} onChange={onMode} />
      <RemindersGroup reminders={reminders} />
    </div>
  );
}
