import { apiParsed } from '../api.ts';
import { parseReminderView, type ReminderSettings, type ReminderView } from '../../../shared/agenda-reminders.ts';

// [SPEC-AG-4] `GET` and `PATCH /api/agenda/reminders`: the reminders of the machine the interface looks at.

export function loadReminders(): Promise<ReminderView> {
  return apiParsed('/api/agenda/reminders', parseReminderView);
}

export function saveReminders(patch: Partial<ReminderSettings>): Promise<ReminderView> {
  return apiParsed('/api/agenda/reminders', parseReminderView, { method: 'PATCH', body: JSON.stringify(patch) });
}
