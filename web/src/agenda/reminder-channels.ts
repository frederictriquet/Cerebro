import { useState, useSyncExternalStore } from 'react';
import { readFlag, writeStored } from '../storage.ts';

// [SPEC-AG-4] The two reminder channels that belong to this browser: the beep and the system notification, played by
// the chip of the top bar. The buttons of the chip and the Settings card « Agenda Outlook » read and write the same
// values, so one follows the other at once. The direct message in Slack is the setting of the machine instead.

export type AgendaChannel = 'beep' | 'notification';

export const CHANNEL_KEYS: Readonly<Record<AgendaChannel, string>> = {
  beep: 'cerebro.agendaBeep',
  notification: 'cerebro.agendaNotif',
};

const listeners = new Set<() => void>();
// What was chosen in this page: it holds even when the browser refuses to keep it.
const chosen = new Map<AgendaChannel, boolean>();

/** The channel is on (it is, by default). */
export function channelOn(channel: AgendaChannel): boolean {
  return chosen.get(channel) ?? readFlag(CHANNEL_KEYS[channel], true);
}

/** Chooses the channel; returns the reason when the browser refuses to keep the choice beyond this page. */
export function setChannel(channel: AgendaChannel, on: boolean): string | null {
  chosen.set(channel, on);
  const failure = writeStored(CHANNEL_KEYS[channel], on ? '1' : '0');
  for (const listener of listeners) listener();
  return failure;
}

/** Calls `listener` at each choice made in this page; returns the way to stop. */
export function subscribeChannels(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

/** The beep and the notification, the permission of the browser, and why the last choice was not kept, if it was not. */
export function useReminderChannels() {
  const beep = useSyncExternalStore(subscribeChannels, () => channelOn('beep'));
  const notification = useSyncExternalStore(subscribeChannels, () => channelOn('notification'));
  const [permission, setPermission] = useState(notificationPermission);
  const [storeError, setStoreError] = useState<string | null>(null);
  return {
    beep,
    notification,
    permission,
    storeError,
    setBeep: (on: boolean): void => setStoreError(setChannel('beep', on)),
    setNotification: (on: boolean): void => {
      setStoreError(setChannel('notification', on));
      if (on && notificationPermission() === 'default') {
        void Notification.requestPermission().then(setPermission);
      }
    },
  };
}
