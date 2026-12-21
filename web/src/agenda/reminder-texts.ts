import type { ReminderView } from '../../../shared/agenda-reminders.ts';
import { clock } from '../calendar.ts';

// [SPEC-AG-4] What the reminder settings say beside themselves: the card Machine › Agenda Outlook and the bar of the Agenda
// screen show the same hints and the same errors.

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

/** Why the system notification cannot be shown, when it is on; null when it can. */
export function notificationProblem(channels: {
  notification: boolean;
  permission: NotificationPermission | 'unsupported';
}): string | null {
  if (!channels.notification) return null;
  if (channels.permission === 'denied') return 'Notifications bloquées par le navigateur';
  if (channels.permission === 'unsupported') return 'Notifications système non prises en charge par ce navigateur';
  return null;
}
