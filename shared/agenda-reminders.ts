// [SPEC-AG-4] The reminders of the meetings of the Outlook agenda: what the machine keeps (`<DATA_DIR>/agenda-reminders.json`)
// and what `GET /api/agenda/reminders` tells the Settings screen. The browser's own channels (the beep and the
// notification) are kept by each browser; the direct message in Slack is the machine's, sent by the server.

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Minutes before a meeting at which it is announced, when nothing was chosen. */
export const DEFAULT_REMINDER_MINUTES = 5;
export const MAX_REMINDER_MINUTES = 120;

export interface ReminderSettings {
  /** Minutes before the start of a meeting at which the chip, the notification and the message in Slack announce it. */
  reminderMinutes: number;
  /** The direct message in Slack. Null: not chosen, `slackByDefault` decides. */
  slack: boolean | null;
}

export const DEFAULT_REMINDER_SETTINGS: Readonly<ReminderSettings> = {
  reminderMinutes: DEFAULT_REMINDER_MINUTES,
  slack: null,
};

const REMINDER_KEYS = Object.keys(DEFAULT_REMINDER_SETTINGS);

/** A patch merged into the settings. The error is the message of the 400. */
export function patchReminderSettings(previous: ReminderSettings, raw: unknown): ReminderSettings | { error: string } {
  if (!isRecord(raw) || Object.keys(raw).length === 0 || Object.keys(raw).some((key) => !REMINDER_KEYS.includes(key)))
    return { error: 'Réglages des rappels invalides : reminderMinutes ou slack attendus' };
  const merged = { ...previous };
  if ('reminderMinutes' in raw) {
    const minutes = raw.reminderMinutes;
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_REMINDER_MINUTES)
      return { error: `Le rappel est un nombre entier de minutes, de 1 à ${MAX_REMINDER_MINUTES}` };
    merged.reminderMinutes = minutes;
  }
  if ('slack' in raw) {
    if (typeof raw.slack !== 'boolean' && raw.slack !== null) return { error: 'slack attend vrai, faux ou null' };
    merged.slack = raw.slack;
  }
  return merged;
}

/**
 * Whether the machine sends the reminders in Slack when the owner has not chosen: only when the bot is set up and no
 * other machine is declared, since two machines that read the same agenda would each send the reminder.
 */
export function slackByDefault(configured: boolean, otherMachines: number): boolean {
  return configured && otherMachines === 0;
}

/** The value in force: what was chosen, else the default; never on when Slack is not set up. */
export function slackReminders(settings: ReminderSettings, configured: boolean, otherMachines: number): boolean {
  return configured && (settings.slack ?? slackByDefault(configured, otherMachines));
}

/** What `GET /api/agenda/reminders` answers. */
export interface ReminderView extends ReminderSettings {
  /** The bot token and the user of Slack are set on this machine. */
  slackConfigured: boolean;
  /** Machines declared in `remotes.json`: the default of `slack` depends on it. */
  otherMachines: number;
  /** Whether the machine sends the reminders in Slack now. */
  slackOn: boolean;
  /** The last message Slack refused, until one goes through again. */
  slackError: { message: string; at: number } | null;
  /** Why the file of the settings could not be read: the settings are then the defaults, and none is written. */
  fileError: string | null;
}

export function parseReminderView(v: unknown): ReminderView | null {
  if (!isRecord(v)) return null;
  const { reminderMinutes, slack, slackConfigured, otherMachines, slackOn, slackError, fileError } = v;
  if (typeof reminderMinutes !== 'number' || !Number.isInteger(reminderMinutes)) return null;
  if (typeof slack !== 'boolean' && slack !== null) return null;
  if (typeof slackConfigured !== 'boolean' || typeof slackOn !== 'boolean') return null;
  if (typeof otherMachines !== 'number' || !Number.isInteger(otherMachines)) return null;
  if (fileError !== null && typeof fileError !== 'string') return null;
  let failure: ReminderView['slackError'] = null;
  if (slackError !== null) {
    if (!isRecord(slackError) || typeof slackError.message !== 'string' || typeof slackError.at !== 'number')
      return null;
    failure = { message: slackError.message, at: slackError.at };
  }
  return {
    reminderMinutes,
    slack,
    slackConfigured,
    otherMachines,
    slackOn,
    slackError: failure,
    fileError: fileError ?? null,
  };
}
