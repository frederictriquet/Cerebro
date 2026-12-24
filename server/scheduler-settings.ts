import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_SCHEDULER_SETTINGS, patchSchedulerSettings, type SchedulerSettings } from '../shared/scheduler.ts';
import { DATA_DIR } from './config.ts';
import { errorMessage, isEnoent } from './util.ts';

export const SCHEDULER_FILE = 'scheduler.json';

export interface SchedulerState {
  settings: SchedulerSettings;
  /** Why the file could not be read; the settings are then those of a suspended scheduler. */
  error: string | null;
}

/**
 * The settings a file says: a field it does not have takes its default, a field it has must be valid (a cap that cannot
 * be read as one must not become the default of 4 sessions), and a key this version does not know is ignored: a file
 * written by an older version (it carries `oneEntrustedRunAtATime`, a setting that was retired) stays readable, and the
 * key is gone from the file at the next write.
 */
function readFile(raw: unknown): SchedulerSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('un objet JSON est attendu');
  const known = Object.fromEntries(Object.entries(raw).filter(([key]) => key in DEFAULT_SCHEDULER_SETTINGS));
  const settings = patchSchedulerSettings({ ...DEFAULT_SCHEDULER_SETTINGS }, known);
  if ('error' in settings) throw new Error(settings.error);
  return settings;
}

/**
 * [SPEC-PL-5] [SPEC-PL-11] `<DATA_DIR>/scheduler.json`: the caps of the machine and « Suspendre ». The file is read again
 * whenever it changes on disk (it can be written by hand, or by the command that holds the launches), so a cap is
 * obeyed from the first tick of the scheduler. A file that cannot be read never lets the defaults start sessions: the
 * scheduler is suspended and the reason is shown.
 */
export class SchedulerSettingsStore {
  private readonly file: string;
  private cached: { stamp: string; state: SchedulerState } | null = null;

  constructor(directory: string = DATA_DIR) {
    this.file = join(directory, SCHEDULER_FILE);
  }

  get path(): string {
    return this.file;
  }

  read(): SchedulerState {
    let stamp: string;
    try {
      const stat = statSync(this.file);
      stamp = `${stat.mtimeMs}:${stat.size}`;
    } catch (cause) {
      if (!isEnoent(cause)) return this.failed(cause);
      this.cached = null;
      return { settings: { ...DEFAULT_SCHEDULER_SETTINGS }, error: null };
    }
    if (this.cached?.stamp === stamp) return this.cached.state;
    let state: SchedulerState;
    try {
      state = { settings: readFile(JSON.parse(readFileSync(this.file, 'utf8'))), error: null };
    } catch (cause) {
      return this.failed(cause);
    }
    this.cached = { stamp, state };
    return state;
  }

  /** Merges a patch into what the file says and writes it whole (a temporary file, then a rename). */
  update(patch: unknown): SchedulerState | { error: string } {
    const current = this.read();
    if (current.error !== null)
      return { error: `Le fichier ${SCHEDULER_FILE} est illisible (${current.error}) : corrige-le ou supprime-le` };
    const merged = patchSchedulerSettings(current.settings, patch);
    if ('error' in merged) return merged;
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
    this.cached = null;
    return this.read();
  }

  private failed(cause: unknown): SchedulerState {
    this.cached = null;
    return {
      settings: { ...DEFAULT_SCHEDULER_SETTINGS, suspended: true },
      error: `${SCHEDULER_FILE} : ${errorMessage(cause)}`,
    };
  }
}
