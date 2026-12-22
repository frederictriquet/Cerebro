import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DEFAULT_TOPIC_MACHINE_SETTINGS,
  parseTopicMachineSettings,
  patchTopicMachineSettings,
  type TopicMachineSettings,
} from '../shared/topic-settings.ts';
import { DATA_DIR } from './config.ts';
import { errorMessage, isEnoent } from './util.ts';

export const TOPICS_FILE = 'topics.json';

/**
 * [SPEC-TP-8] Whether the batches and the syntheses are held: the `held` key of the file, or a file that cannot be read.
 * A hold nobody can read is kept (the other settings take their defaults then): nothing leaves for an agent until the
 * file says so. The only place that decides it.
 */
export function topicsHeld(state: TopicSettingsState): boolean {
  return state.error !== null || state.settings.held;
}

export interface TopicSettingsState {
  settings: TopicMachineSettings;
  /** Why the file could not be read; the settings are then the defaults and the cause is shown. */
  error: string | null;
}

/**
 * [SPEC-TP-8] `<DATA_DIR>/topics.json`: the rules, the batches, the agent and the archiving of the machine. The file is
 * read again whenever it changes on disk. A field it does not have takes its default; a file that cannot be read
 * gives the defaults and says why, so the error reaches the screen.
 */
export class TopicSettingsStore {
  private readonly file: string;
  private cached: { stamp: string; state: TopicSettingsState } | null = null;

  constructor(directory: string = DATA_DIR) {
    this.file = join(directory, TOPICS_FILE);
  }

  get path(): string {
    return this.file;
  }

  read(): TopicSettingsState {
    let stamp: string;
    try {
      const stat = statSync(this.file);
      stamp = `${stat.mtimeMs}:${stat.size}`;
    } catch (cause) {
      this.cached = null;
      if (!isEnoent(cause)) return this.failed(cause);
      return { settings: { ...DEFAULT_TOPIC_MACHINE_SETTINGS }, error: null };
    }
    if (this.cached?.stamp === stamp) return this.cached.state;
    let state: TopicSettingsState;
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('un objet JSON est attendu');
      state = { settings: parseTopicMachineSettings(raw), error: null };
    } catch (cause) {
      return this.failed(cause);
    }
    this.cached = { stamp, state };
    return state;
  }

  /** Merges a patch into what the file says and writes it whole (a temporary file, then a rename). */
  update(patch: unknown): TopicSettingsState | { error: string } {
    const current = this.read();
    if (current.error !== null)
      return { error: `Le fichier ${TOPICS_FILE} est illisible (${current.error}) : corrige-le ou supprime-le` };
    const merged = patchTopicMachineSettings(current.settings, patch);
    if ('error' in merged) return merged;
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
    this.cached = null;
    return this.read();
  }

  private failed(cause: unknown): TopicSettingsState {
    this.cached = null;
    return { settings: { ...DEFAULT_TOPIC_MACHINE_SETTINGS }, error: `${TOPICS_FILE} : ${errorMessage(cause)}` };
  }
}
