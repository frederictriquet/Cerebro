import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DEFAULT_REMINDER_SETTINGS,
  patchReminderSettings,
  slackReminders,
  type ReminderSettings,
  type ReminderView,
} from '../shared/agenda-reminders.ts';
import type { CalendarEvent, CalendarStatus } from '../shared/machine.ts';
import { DATA_DIR } from './config.ts';
import type { CerebroDatabase } from './db.ts';
import { escapeMrkdwn } from './slack-format.ts';
import { errorMessage, isEnoent } from './util.ts';

export const REMINDERS_FILE = 'agenda-reminders.json';
/** A message Slack refused is tried again after this long, until the meeting starts. */
export const RETRY_MS = 60_000;
const TICK_MS = 10_000;

export interface ReminderState {
  settings: ReminderSettings;
  /** Why the file could not be read; the settings are then the defaults. */
  error: string | null;
}

function readFile(raw: unknown): ReminderSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('un objet JSON est attendu');
  const known = Object.fromEntries(Object.entries(raw).filter(([key]) => key in DEFAULT_REMINDER_SETTINGS));
  if (Object.keys(known).length === 0) return { ...DEFAULT_REMINDER_SETTINGS };
  const settings = patchReminderSettings({ ...DEFAULT_REMINDER_SETTINGS }, known);
  if ('error' in settings) throw new Error(settings.error);
  return settings;
}

/**
 * [SPEC-AG-4] `<DATA_DIR>/agenda-reminders.json`: the lead of the reminders and the choice of the direct message in
 * Slack. A file that cannot be read gives the defaults and says why; nothing is written over it.
 */
export class ReminderSettingsStore {
  private readonly file: string;
  private cached: { stamp: string; state: ReminderState } | null = null;

  constructor(directory: string = DATA_DIR) {
    this.file = join(directory, REMINDERS_FILE);
  }

  read(): ReminderState {
    let stamp: string;
    try {
      const stat = statSync(this.file);
      stamp = `${stat.mtimeMs}:${stat.size}`;
    } catch (cause) {
      if (!isEnoent(cause)) return this.failed(cause);
      this.cached = null;
      return { settings: { ...DEFAULT_REMINDER_SETTINGS }, error: null };
    }
    if (this.cached?.stamp === stamp) return this.cached.state;
    let state: ReminderState;
    try {
      state = { settings: readFile(JSON.parse(readFileSync(this.file, 'utf8'))), error: null };
    } catch (cause) {
      return this.failed(cause);
    }
    this.cached = { stamp, state };
    return state;
  }

  /** Merges a patch into what the file says and writes it whole (a temporary file, then a rename). */
  update(patch: unknown): ReminderState | { error: string } {
    const current = this.read();
    if (current.error !== null)
      return { error: `Le fichier ${REMINDERS_FILE} est illisible (${current.error}) : corrige-le ou supprime-le` };
    const merged = patchReminderSettings(current.settings, patch);
    if ('error' in merged) return merged;
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
    this.cached = null;
    return this.read();
  }

  private failed(cause: unknown): ReminderState {
    this.cached = null;
    return { settings: { ...DEFAULT_REMINDER_SETTINGS }, error: `${REMINDERS_FILE} : ${errorMessage(cause)}` };
  }
}

/** « 14:30 », in the time zone of the machine. */
const clock = (at: number): string => new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** [SPEC-AG-4] What the message says: when, the hours, the title and the place. */
export function reminderMessage(event: CalendarEvent, now: number): string {
  const minutes = Math.max(1, Math.ceil((event.start - now) / 60_000));
  const parts = [
    `Rendez-vous dans ${minutes} min`,
    `${clock(event.start)}–${clock(event.end)}`,
    escapeMrkdwn(event.title),
  ];
  if (event.location !== undefined) parts.push(escapeMrkdwn(event.location));
  return parts.join(' · ');
}

/** A meeting is told once: its start and its title make its key, as in `calendar_reminders`. */
export const reminderKey = (event: CalendarEvent): string => `${event.start}|${event.title}`;

export interface AgendaRemindersOptions {
  /** The direct message of the owner in Slack. */
  send: (text: string) => Promise<void>;
  /** The bot token and the user of Slack are set on this machine. */
  slackConfigured: () => boolean;
  /** Machines declared in `remotes.json`. */
  otherMachines: () => number;
  /** Named in the notices when other machines are declared, to say which one is talking. */
  machineName?: string;
  now?: () => number;
  log?: (cause: unknown, message: string) => void;
  intervalMs?: number;
}

/**
 * [SPEC-AG-4] The meeting reminders in Slack, and the notices of the agenda. A reminder goes once per meeting, in the
 * `lead` minutes before it starts, whatever the browsers are doing; the table `calendar_reminders` remembers it across
 * restarts. A message Slack refuses is tried again every minute until the meeting starts, and the refusal stays in
 * `view()` for the Settings screen until a message goes through.
 */
export class AgendaReminders {
  private readonly db: CerebroDatabase;
  private readonly store: ReminderSettingsStore;
  private readonly calendar: { status(): CalendarStatus };
  private readonly options: AgendaRemindersOptions;
  private readonly retryAt = new Map<string, number>();
  private failure: { message: string; at: number } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    db: CerebroDatabase,
    store: ReminderSettingsStore,
    calendar: { status(): CalendarStatus },
    options: AgendaRemindersOptions,
  ) {
    this.db = db;
    this.store = store;
    this.calendar = calendar;
    this.options = options;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  settings(): ReminderSettings {
    return this.store.read().settings;
  }

  view(): ReminderView {
    const { settings, error } = this.store.read();
    const configured = this.options.slackConfigured();
    const others = this.options.otherMachines();
    return {
      ...settings,
      slackConfigured: configured,
      otherMachines: others,
      slackOn: slackReminders(settings, configured, others),
      slackError: this.failure,
      fileError: error,
    };
  }

  update(patch: unknown): { view: ReminderView } | { error: string } {
    const updated = this.store.update(patch);
    return 'settings' in updated ? { view: this.view() } : updated;
  }

  start(): void {
    if (this.timer !== null) return;
    const log = this.options.log ?? (() => {});
    this.timer = setInterval(
      () => void this.tick().catch((cause) => log(cause, 'Agenda : rappels de réunion interrompus.')),
      this.options.intervalMs ?? TICK_MS,
    );
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Tells the meetings whose reminder time has come and that were not told. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const { settings } = this.store.read();
      if (!slackReminders(settings, this.options.slackConfigured(), this.options.otherMachines())) return;
      const now = this.now();
      const lead = settings.reminderMinutes * 60_000;
      for (const event of this.calendar.status().events) {
        if (event.start <= now || event.start - lead > now) continue;
        const key = reminderKey(event);
        if (this.told(key) || (this.retryAt.get(key) ?? 0) > now) continue;
        try {
          await this.options.send(reminderMessage(event, now));
        } catch (cause) {
          this.fail(cause, 'Agenda : rappel de réunion non envoyé.', now);
          this.retryAt.set(key, now + RETRY_MS);
          continue;
        }
        this.retryAt.delete(key);
        this.failure = null;
        this.db.connection
          .prepare('INSERT OR IGNORE INTO calendar_reminders (event_key, sent_at) VALUES (?, ?)')
          .run(key, now);
      }
    } finally {
      this.ticking = false;
    }
  }

  /**
   * A notice of the agenda (a run that failed, one that was not started): sent at once, whatever the reminders
   * are set to, since it is about this machine and nobody else will tell it. Without Slack nothing is sent: the run
   * says it in the agenda.
   */
  notice(text: string): void {
    if (!this.options.slackConfigured()) return;
    const prefix = this.options.otherMachines() > 0 && this.options.machineName ? `[${this.options.machineName}] ` : '';
    this.options.send(`${prefix}${text}`).then(
      () => {
        this.failure = null;
      },
      (cause: unknown) => this.fail(cause, 'Agenda : message Slack non envoyé.', this.now()),
    );
  }

  private told(key: string): boolean {
    return this.db.connection.prepare('SELECT 1 FROM calendar_reminders WHERE event_key = ?').get(key) !== undefined;
  }

  private fail(cause: unknown, message: string, at: number): void {
    this.failure = { message: errorMessage(cause), at };
    (this.options.log ?? (() => {}))(cause, message);
  }
}
