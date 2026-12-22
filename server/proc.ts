import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

// Process discovery through /proc on Linux and through `ps` elsewhere (macOS): one `ps` call per reading, without a
// shell. The environment of a process is read from /proc on Linux; on macOS `ps -E` appends it to the arguments of a
// process of the user, but not of a system binary (`/bin/sleep`): `findProcessesByArgumentAndEnvironment` finds those
// by nothing. If `ps` itself fails, the helpers find nothing: the failure is logged once and kept as
// `processReadingFailure()` until a `ps` call works again, which the status bar shows ([SPEC-UI-1]); the cause says how
// `ps` failed, never what it wrote.

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** The session id on Linux; elsewhere the process group id (`ps` gives no usable session id there). */
  sid: number;
  // Guards against PID reuse between the snapshot and the signal.
  startTime: string;
}

const LINUX = process.platform === 'linux';

interface PsEntry {
  info: ProcessInfo;
  args: string;
}

/** `pid ppid pgid lstart args`: lstart is five words (« Tue Dec 22 13:28:08 2026 », the day padded with a space). */
const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})\s*(.*?)\s*$/;
const PS_FIELDS = 'pid=,ppid=,pgid=,lstart=,args=';

/** The output of `ps -ww -o pid=,ppid=,pgid=,lstart=,args=`; a line that is not a process (a wrapped argument) is skipped. */
export function parsePsOutput(output: string): PsEntry[] {
  const entries: PsEntry[] = [];
  for (const line of output.split('\n')) {
    const match = PS_LINE.exec(line);
    if (match === null) continue;
    const [, pid, ppid, pgid, started, args] = match;
    entries.push({
      info: {
        pid: Number(pid),
        ppid: Number(ppid),
        sid: Number(pgid),
        startTime: started!.replace(/\s+/g, ' '),
      },
      args: args ?? '',
    });
  }
  return entries;
}

const reportedFailures = new Set<string>();

/** How often a failed `ps` is tried again while the failure lasts, so that the warning goes away by itself. */
export const PS_PROBE_INTERVAL_MS = 15_000;

let readingFailure: string | null = null;
let probe: NodeJS.Timeout | undefined;
const failureListeners = new Set<(failure: string | null) => void>();

/** Why `ps` cannot be read (« ps a échoué (code 2) »), null while it works. Never holds what `ps` wrote. */
export function processReadingFailure(): string | null {
  return readingFailure;
}

/** Called when `processReadingFailure()` changes; returns the function that stops the calls. */
export function onProcessReadingFailure(listener: (failure: string | null) => void): () => void {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}

function setReadingFailure(failure: string | null): void {
  if (failure === readingFailure) return;
  readingFailure = failure;
  for (const listener of failureListeners) {
    try {
      listener(failure);
    } catch (error) {
      console.error('[proc] a listener of the `ps` failure threw:', error);
    }
  }
  if (failure !== null && probe === undefined) {
    // Nothing may read the processes for a while: ask `ps` about this process until it answers.
    probe = setInterval(() => psRun(['-p', String(process.pid), '-o', 'pid=']), PS_PROBE_INTERVAL_MS);
    probe.unref();
  } else if (failure === null && probe !== undefined) {
    clearInterval(probe);
    probe = undefined;
  }
}

function failureCause(result: SpawnSyncReturns<string>): string | null {
  if (result.error !== undefined) {
    return `ps n’a pas pu être exécuté (${(result.error as NodeJS.ErrnoException).code ?? 'erreur inconnue'})`;
  }
  if (result.status === null) return `ps a été interrompu (${result.signal ?? 'signal inconnu'})`;
  if (result.status !== 0 && result.status !== 1) return `ps a échoué (code ${String(result.status)})`;
  return null;
}

/** The output of one `ps` call, or null when `ps` failed (logged once). A selection that matches nothing exits 1: an empty answer. */
function psRun(args: string[]): string | null {
  const result = spawnSync('ps', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const cause = failureCause(result);
  setReadingFailure(cause);
  if (cause !== null) {
    // The server log keeps what `ps` said; the status bar gets the cause alone.
    const failure = `${cause} ${result.stderr?.trim() ?? ''}`.trim();
    if (!reportedFailures.has(failure)) {
      reportedFailures.add(failure);
      console.error(`[proc] \`ps\` failed, no process is found: ${failure}`);
    }
    return null;
  }
  return result.stdout;
}

/** One `ps` call; `selection` is `-ax` for every process or `-p <list>` for some. */
function ps(selection: string[]): PsEntry[] {
  return parsePsOutput(psRun(['-ww', ...selection, '-o', PS_FIELDS]) ?? '');
}

const psAll = (): PsEntry[] => ps(['-ax']);
const psSome = (pids: number[]): PsEntry[] => ps(['-p', pids.join(',')]);

function readStat(pid: number): ProcessInfo | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The command name is parenthesized and may contain spaces: fields start after the last ')'.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { pid, ppid: Number(fields[1]), sid: Number(fields[3]), startTime: fields[19] ?? '' };
  } catch {
    return null;
  }
}

function listPids(): number[] {
  try {
    return readdirSync('/proc')
      .filter((name) => /^\d+$/.test(name))
      .map(Number);
  } catch {
    return [];
  }
}

function listProcesses(): ProcessInfo[] {
  if (!LINUX) return psAll().map((entry) => entry.info);
  return listPids()
    .map(readStat)
    .filter((info): info is ProcessInfo => info !== null);
}

// The root, its descendants, and every member of a session led by one of them: a process
// that left its parent's process group (job control, `setsid` by a child) is still caught.
export function processTree(rootPid: number): ProcessInfo[] {
  const processes = listProcesses();
  const found = new Map<number, ProcessInfo>();
  const root = processes.find((info) => info.pid === rootPid);
  if (root !== undefined) found.set(rootPid, root);
  let grew = true;
  while (grew) {
    grew = false;
    for (const info of processes) {
      if (found.has(info.pid)) continue;
      if (found.has(info.ppid) || info.sid === rootPid || found.has(info.sid)) {
        found.set(info.pid, info);
        grew = true;
      }
    }
  }
  return [...found.values()];
}

export function isAlive(info: ProcessInfo): boolean {
  if (!LINUX) return psSome([info.pid]).some((entry) => entry.info.startTime === info.startTime);
  return readStat(info.pid)?.startTime === info.startTime;
}

export function signalProcesses(processes: Iterable<ProcessInfo>, signal: NodeJS.Signals): void {
  const all = [...processes];
  // Outside Linux one `ps` call tells which of them are still the processes that were read, not a reused pid.
  const living = LINUX
    ? null
    : new Set(psSome(all.map((info) => info.pid)).map((entry) => `${entry.info.pid} ${entry.info.startTime}`));
  for (const info of all) {
    if (living === null ? !isAlive(info) : !living.has(`${info.pid} ${info.startTime}`)) continue;
    try {
      process.kill(info.pid, signal);
    } catch {
      // Already gone or not ours.
    }
  }
}

/** SIGTERM through `kill` now, SIGKILL after `delayMs` unless the returned timer is cleared first. */
export function killWithEscalation(kill: (signal: NodeJS.Signals) => void, delayMs: number): NodeJS.Timeout {
  kill('SIGTERM');
  return setTimeout(() => kill('SIGKILL'), delayMs);
}

// Holders are found by their command line, so one survives even if its socket file is gone.
export function findProcessesByArgument(argument: string): ProcessInfo[] {
  if (!LINUX)
    return psAll()
      .filter((entry) => entry.info.pid !== process.pid && hasArgument(entry.args, argument))
      .map((entry) => entry.info);
  const found: ProcessInfo[] = [];
  for (const pid of listPids()) {
    if (pid === process.pid) continue;
    try {
      if (!readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').includes(argument)) continue;
    } catch {
      continue;
    }
    const info = readStat(pid);
    if (info !== null) found.push(info);
  }
  return found;
}

/** `ps` joins the arguments with spaces: the argument is one of them when spaces or the ends of the line surround it. */
function hasArgument(args: string, argument: string): boolean {
  return (
    args === argument ||
    args.startsWith(`${argument} `) ||
    args.endsWith(` ${argument}`) ||
    args.includes(` ${argument} `)
  );
}

const ENTRY_START = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * The `NAME=value` entries of the text that `ps -E` writes after the arguments: the entries are separated by spaces and a
 * value may hold some, so a word that does not start like `NAME=` goes on with the value before it.
 */
export function parseEnvironment(text: string): string[] {
  const entries: string[] = [];
  for (const word of text.split(' ')) {
    if (ENTRY_START.test(word) || entries.length === 0) entries.push(word);
    else entries[entries.length - 1] += ` ${word}`;
  }
  return entries.filter((entry) => entry !== '');
}

/**
 * The environment a process was started with, as `NAME=value` entries; null when it cannot be read (the process is gone,
 * belongs to someone else). On macOS a system binary (SIP) has none to show: an empty list. The values are never logged.
 */
export function environmentOf(pid: number): string[] | null {
  if (LINUX) {
    try {
      return readFileSync(`/proc/${pid}/environ`, 'utf8')
        .split('\0')
        .filter((entry) => entry !== '');
    } catch {
      return null;
    }
  }
  const plain = psRun(['-ww', '-p', String(pid), '-o', 'args=']);
  const withEnvironment = psRun(['-wwE', '-p', String(pid), '-o', 'command=']);
  if (plain === null || withEnvironment === null) return null;
  const args = plain.trim();
  const full = withEnvironment.trim();
  if (args === '' || !full.startsWith(args)) return null;
  return parseEnvironment(full.slice(args.length).trimStart());
}

// Like findProcessesByArgument, but also requires `entry` (`NAME=value`) in the initial environment, which
// a program merely naming the same file (an editor, `tail -f`) does not carry.
export function findProcessesByArgumentAndEnvironment(argument: string, entry: string): ProcessInfo[] {
  return findProcessesByArgument(argument).filter((info) => environmentOf(info.pid)?.includes(entry) === true);
}
