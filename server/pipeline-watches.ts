import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  FinishedPipelineWatchInfo,
  PipelineDeliveryInfo,
  PipelineFailedJob,
  PipelineOutcome,
  PipelineWatchInfo,
} from '../shared/machine.ts';
import type { WatchDelivery, WatchEndedDelivery } from '../shared/types.ts';
import { DATA_DIR } from './config.ts';
import type { CerebroDatabase } from './db.ts';
import { parsePipelineUrl, type PipelineKind, type PipelineProvider, type PipelineUrl } from './pipeline-url.ts';
import { typeIntoSession } from './session-input.ts';
import type { SessionManager } from './sessions.ts';
import { errorMessage, isEnoent, isRecord } from './util.ts';

// [SPEC-PW-3] Fixed reading interval, timer, lifetime and failure threshold.
export const PIPELINE_POLL_INTERVAL_MS = 30_000;
const TICK_MS = 5_000;
export const PIPELINE_WATCH_TTL_MS = 24 * 60 * 60 * 1_000;
// [SPEC-PW-3] A watch that came to its end stays in the file this long, for the Git space.
export const FINISHED_WATCH_TTL_MS = 48 * 60 * 60 * 1_000;
export const PIPELINE_FAILURE_THRESHOLD = 3;
export const MAX_PIPELINE_WATCHES_PER_SESSION = 20;
export const PIPELINE_LABEL_MAX = 200;
const COMMAND_TIMEOUT_MS = 20_000;
// Failed jobs listed per pipeline or run; the web page has the rest.
const MAX_LISTED_JOBS = 20;
const STATE_FILE = join(DATA_DIR, 'pipeline-watches.json');

export type PipelineTool = 'glab' | 'gh';

/** A pipeline, merge request, Actions run or pull request, with the host its CLI is authenticated on. */
export interface PipelineTarget extends PipelineUrl {
  apiHost: string;
}

export interface PipelineWatch {
  id: string;
  sessionId: string;
  url: string;
  target: PipelineTarget;
  label?: string;
  createdAt: number;
  expiresAt: number;
  /** Last state read, as shown by `cerebro-pipeline-watch list`. */
  state: string | null;
  /** [SPEC-PW-6] Web page of the pipeline or run followed, when there is exactly one. */
  link: string | null;
  /** [SPEC-UI-8] Start of the pipeline or run followed, when there is exactly one. */
  startedAt: number | null;
  /** Consecutive failed reads. */
  failures: number;
  lastError: string | null;
  /** The current streak of failed reads was already reported to the session. */
  failureReported: boolean;
}

/** A message waiting to be typed into its session; `done`: Slack modes it already went through. */
interface PendingMessage {
  sessionId: string;
  text: string;
  done: WatchEndedDelivery[];
  /** The finished watch whose end this message tells, to record its delivery. */
  finishedId?: string;
}

type FailedJob = PipelineFailedJob;

/** [SPEC-UI-8] A watch that came to its end (pipeline or run finished, or stopped after 24 h), kept for 48 h. */
export interface FinishedWatch {
  id: string;
  sessionId: string;
  url: string;
  target: PipelineTarget;
  label?: string;
  link: string | null;
  state: string | null;
  outcome: PipelineOutcome;
  createdAt: number;
  endedAt: number;
  durationMs: number | null;
  failedJobs: FailedJob[];
  delivery: PipelineDeliveryInfo;
}

/** One pipeline or workflow run. */
interface Unit {
  title: string;
  state: string;
  url: string;
  failedJobs: FailedJob[];
}

interface Observation {
  finished: boolean;
  /** Raw state of the whole: a GitLab status, a GitHub status or conclusion, or `waiting`. */
  state: string;
  /** What is followed: "pipeline #12", "run #34", "commit abc12345 (3 runs)", or why nothing is yet. */
  current: string;
  /** Start of the pipeline or run followed, when there is exactly one. */
  startedAt: number | null;
  durationMs: number | null;
  units: Unit[];
  /** Branches the pipeline or run was started for, for the topics that follow a branch ([SPEC-TP-3]). */
  branches: string[];
}

/** [SPEC-TP-2] What a watch that came to its end tells the topics: its final text and the branches it ran on. */
export interface EndedPipeline {
  /** The finished watch, `allFinished()`. */
  id: string;
  sessionId: string;
  url: string;
  link: string | null;
  text: string;
  branches: string[];
  endedAt: number;
}

export type AddResult =
  { finished: true; summary: string } | { finished: false; watch: PipelineWatch; renewed: boolean };

/** Where messages of a session go (its Slack settings, as for a watched Slack thread) and how they are posted. */
export interface PipelineDelivery {
  modes: (sessionId: string) => { live: WatchDelivery[]; ended: WatchEndedDelivery[] };
  post: (sessionId: string, mode: WatchEndedDelivery, text: string) => Promise<void>;
}

export type ToolRunner = (tool: PipelineTool, args: string[]) => Promise<{ stdout: string; stderr: string }>;

export class PipelineWatchError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

// [SPEC-PW-2] Final states.
const GITLAB_FINAL = new Set(['success', 'failed', 'canceled', 'skipped', 'manual']);
const GITHUB_FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
const STATE_LABELS: Record<string, string> = {
  success: 'réussi',
  failed: 'échec',
  failure: 'échec',
  canceled: 'annulé',
  cancelled: 'annulé',
  skipped: 'ignoré',
  manual: 'bloqué sur un job manuel',
  timed_out: 'délai dépassé',
  startup_failure: 'échec au démarrage',
  action_required: 'action requise',
  neutral: 'neutre',
  stale: 'périmé',
  created: 'créé',
  waiting_for_resource: 'en attente de ressource',
  preparing: 'en préparation',
  pending: 'en attente',
  running: 'en cours',
  scheduled: 'planifié',
  queued: 'en file',
  in_progress: 'en cours',
  requested: 'demandé',
  waiting: 'en attente',
};

function stateLabel(state: string): string {
  return STATE_LABELS[state] ?? state;
}

export function formatDuration(milliseconds: number): string {
  const total = Math.max(0, Math.round(milliseconds / 1_000));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours} h ${String(minutes).padStart(2, '0')} min`;
  if (minutes > 0) return `${minutes} min ${seconds} s`;
  return `${seconds} s`;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** The branch a read names, as a list: nothing for a missing or empty name. */
function branchesOf(value: unknown): string[] {
  const branch = text(value);
  return branch === null ? [] : [branch];
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new PipelineWatchError(502, `Réponse inattendue pour ${what}`);
  return value;
}

function time(value: unknown): number | null {
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function shortSha(sha: string): string {
  return sha.slice(0, 8);
}

function sameTarget(left: PipelineUrl, right: PipelineUrl): boolean {
  return (
    left.provider === right.provider &&
    left.webHost === right.webHost &&
    left.project === right.project &&
    left.kind === right.kind &&
    left.number === right.number
  );
}

const ACCEPTED_FORMS =
  'formes acceptées : https://<gitlab>/<projet>/-/pipelines/<id>, https://<gitlab>/<projet>/-/merge_requests/<iid>, https://github.com/<owner>/<repo>/actions/runs/<id>, https://github.com/<owner>/<repo>/pull/<n>';

const PROVIDERS: readonly PipelineProvider[] = ['gitlab', 'github'];
const KINDS: readonly PipelineKind[] = ['pipeline', 'merge_request', 'run', 'pull_request'];

function targetFrom(value: unknown): PipelineTarget | null {
  if (!isRecord(value)) return null;
  const { provider, webHost, apiHost, project, kind, number } = value;
  if (!PROVIDERS.includes(provider as PipelineProvider) || !KINDS.includes(kind as PipelineKind)) return null;
  if (typeof webHost !== 'string' || typeof apiHost !== 'string' || typeof project !== 'string') return null;
  if (typeof number !== 'number' || !Number.isSafeInteger(number)) return null;
  return { provider: provider as PipelineProvider, webHost, apiHost, project, kind: kind as PipelineKind, number };
}

function watchFrom(value: unknown): PipelineWatch | null {
  if (!isRecord(value)) return null;
  const target = targetFrom(value.target);
  const { id, sessionId, url, label, createdAt, expiresAt, state, failures, lastError } = value;
  if (target === null || typeof id !== 'string' || id === '' || typeof sessionId !== 'string') return null;
  if (typeof url !== 'string' || typeof createdAt !== 'number' || typeof expiresAt !== 'number') return null;
  if (label !== undefined && (typeof label !== 'string' || label.length > PIPELINE_LABEL_MAX)) return null;
  return {
    id,
    sessionId,
    url,
    target,
    ...(typeof label === 'string' && label !== '' ? { label } : {}),
    createdAt,
    expiresAt,
    state: typeof state === 'string' ? state : null,
    link: typeof value.link === 'string' ? value.link : null,
    // Absent from a file written before the Git space: the elapsed time then shows a dash.
    startedAt: typeof value.startedAt === 'number' && Number.isFinite(value.startedAt) ? value.startedAt : null,
    failures: typeof failures === 'number' && Number.isInteger(failures) && failures >= 0 ? failures : 0,
    lastError: typeof lastError === 'string' ? lastError : null,
    failureReported: value.failureReported === true,
  };
}

function pendingFrom(value: unknown): PendingMessage | null {
  if (!isRecord(value) || typeof value.sessionId !== 'string' || typeof value.text !== 'string') return null;
  const done = Array.isArray(value.done) ? value.done.filter((mode) => mode === 'dm' || mode === 'notify') : [];
  const finishedId = typeof value.finishedId === 'string' && value.finishedId !== '' ? value.finishedId : undefined;
  return { sessionId: value.sessionId, text: value.text, done, ...(finishedId === undefined ? {} : { finishedId }) };
}

const OUTCOMES: readonly PipelineOutcome[] = ['success', 'failure', 'other', 'expired'];

function failedJobFrom(value: unknown): FailedJob | null {
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.url !== 'string') return null;
  return { name: value.name, stage: typeof value.stage === 'string' ? value.stage : null, url: value.url };
}

function deliveryFrom(value: unknown): PipelineDeliveryInfo | null {
  if (!isRecord(value)) return null;
  if (value.status === 'pending' || value.status === 'lost') return { status: value.status };
  if (value.status === 'done' && typeof value.at === 'number' && Number.isFinite(value.at))
    return { status: 'done', at: value.at };
  return null;
}

function finishedFrom(value: unknown): FinishedWatch | null {
  if (!isRecord(value)) return null;
  const target = targetFrom(value.target);
  const { id, sessionId, url, label, state, outcome, createdAt, endedAt, durationMs } = value;
  if (target === null || typeof id !== 'string' || id === '' || typeof sessionId !== 'string') return null;
  if (typeof url !== 'string' || typeof createdAt !== 'number' || typeof endedAt !== 'number') return null;
  if (!OUTCOMES.includes(outcome as PipelineOutcome)) return null;
  if (label !== undefined && (typeof label !== 'string' || label.length > PIPELINE_LABEL_MAX)) return null;
  const delivery = deliveryFrom(value.delivery);
  if (delivery === null || !Array.isArray(value.failedJobs)) return null;
  const failedJobs = value.failedJobs.map(failedJobFrom);
  if (failedJobs.includes(null)) return null;
  return {
    id,
    sessionId,
    url,
    target,
    ...(typeof label === 'string' && label !== '' ? { label } : {}),
    link: typeof value.link === 'string' ? value.link : null,
    state: typeof state === 'string' ? state : null,
    outcome: outcome as PipelineOutcome,
    createdAt,
    endedAt,
    durationMs: typeof durationMs === 'number' && Number.isFinite(durationMs) ? durationMs : null,
    failedJobs: failedJobs as FailedJob[],
    delivery,
  };
}

/** [SPEC-UI-8] A final state as the Git space reads it: only a failure counts against a target. */
export function outcomeOf(state: string): PipelineOutcome {
  if (state === 'success') return 'success';
  return state === 'failed' || GITHUB_FAILED.has(state) ? 'failure' : 'other';
}

/** Runs glab or gh without a shell, outside any repository (glab would otherwise take the host from it). */
export const execTool: ToolRunner = (tool, args) =>
  new Promise((resolve, reject) => {
    execFile(
      tool,
      args,
      {
        cwd: tmpdir(),
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: 20 * 1024 * 1024,
        env: { ...process.env, NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1' },
      },
      (error, stdout, stderr) => {
        if (error === null) resolve({ stdout, stderr });
        else reject(Object.assign(error, { stdout, stderr }));
      },
    );
  });

/** [SPEC-PW-2] The tool's failure as the message shown to the agent. */
function toolError(tool: PipelineTool, host: string, path: string, cause: unknown): PipelineWatchError {
  if (cause instanceof PipelineWatchError) return cause;
  if (isEnoent(cause))
    return new PipelineWatchError(
      503,
      `${tool} est introuvable sur cette machine : installe-le ou ajoute-le au PATH du serveur Cerebro`,
    );
  const details = isRecord(cause) ? cause : {};
  if (details.killed === true || details.signal === 'SIGTERM')
    return new PipelineWatchError(504, `${tool} api ${path} n'a pas répondu en ${COMMAND_TIMEOUT_MS / 1_000} s`);
  const output = `${String(details.stderr ?? '')}\n${String(details.stdout ?? '')}`;
  if (/\b401\b|unauthorized|auth login|not logged|no token|authentication/i.test(output))
    return new PipelineWatchError(
      503,
      `${tool} n'est pas authentifié sur ${host} : lance « ${tool} auth login --hostname ${host} »`,
    );
  if (/\b404\b|not found/i.test(output))
    return new PipelineWatchError(404, `Introuvable sur ${host} : ${tool} api ${path}`);
  const message =
    String(details.stderr ?? '')
      .trim()
      .split('\n')
      .filter(Boolean)
      .at(-1) ?? errorMessage(cause);
  return new PipelineWatchError(502, `${tool} api ${path} : ${message}`);
}

/**
 * [SPEC-PW] Pipelines and runs watched for sessions, read with glab and gh and no model: their end is delivered to
 * the session like a reply in a watched Slack thread. Watches and messages not yet typed survive restarts.
 */
export class PipelineWatcher {
  private readonly db: CerebroDatabase;
  private readonly sessions: SessionManager;
  private readonly delivery: PipelineDelivery;
  private readonly run: ToolRunner;
  private readonly intervalMs: number;
  private readonly file: string;
  private watches: PipelineWatch[] = [];
  private pending: PendingMessage[] = [];
  // [SPEC-UI-8] Watches that came to their end, kept FINISHED_WATCH_TTL_MS.
  private finished: FinishedWatch[] = [];
  // Delivery attempts of a finished watch not settled yet (typing, Slack posts); the typing ones are rebuilt from
  // `pending` at start-up, a Slack post in flight when the server stopped is not.
  private readonly attempts = new Map<string, number>();
  private readonly polledAt = new Map<string, number>();
  // Web host → API host where glab is authenticated (GitLab web links may use another host than the API).
  private readonly apiHosts = new Map<string, string>();
  // Told when the watches shown by the web UI change (added, removed, read further).
  private readonly onChange: () => void;
  private readonly onEnded: (ended: EndedPipeline) => void;
  private shownSignature = '';
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(
    db: CerebroDatabase,
    sessions: SessionManager,
    delivery: PipelineDelivery,
    options: {
      run?: ToolRunner;
      intervalMs?: number;
      file?: string;
      onChange?: () => void;
      /** Told of every watch that came to its end, before the session is; must not throw. */
      onEnded?: (ended: EndedPipeline) => void;
    } = {},
  ) {
    this.db = db;
    this.sessions = sessions;
    this.delivery = delivery;
    this.run = options.run ?? execTool;
    this.intervalMs = options.intervalMs ?? PIPELINE_POLL_INTERVAL_MS;
    this.file = options.file ?? STATE_FILE;
    this.onChange = options.onChange ?? (() => {});
    this.onEnded = options.onEnded ?? (() => {});
    this.load();
    this.shownSignature = this.signature();
  }

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => void this.poll(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** [SPEC-PW-6] Watches of every session, for the web UI. */
  all(): PipelineWatchInfo[] {
    return this.watches.map(pipelineWatchInfo);
  }

  /** [SPEC-UI-8] Watches that came to their end in the last 48 h, newest first. */
  allFinished(): FinishedPipelineWatchInfo[] {
    return [...this.finished].sort((left, right) => right.endedAt - left.endedAt).map(finishedWatchInfo);
  }

  list(sessionId: string): PipelineWatch[] {
    return this.watches.filter((watch) => watch.sessionId === sessionId);
  }

  /** [SPEC-PW-3] Reads the target at once: errors reach the caller, a finished pipeline is only summarized. */
  async add(sessionId: string, body: Record<string, unknown>): Promise<AddResult> {
    if (typeof body.url !== 'string' || body.url.trim() === '') throw new PipelineWatchError(400, 'url attendue');
    if (body.label !== undefined && (typeof body.label !== 'string' || body.label.trim().length > PIPELINE_LABEL_MAX))
      throw new PipelineWatchError(400, `Libellé invalide : ${PIPELINE_LABEL_MAX} caractères au plus`);
    const url = body.url.trim();
    const parsed = parsePipelineUrl(url);
    if (parsed === null) throw new PipelineWatchError(400, `URL non reconnue : ${url} (${ACCEPTED_FORMS})`);
    const label = typeof body.label === 'string' ? body.label.trim() : '';
    const target: PipelineTarget = { ...parsed, apiHost: await this.apiHost(parsed) };
    const observation = await this.observe(target);
    const existing = this.watches.find((watch) => watch.sessionId === sessionId && sameTarget(watch.target, target));
    if (observation.finished) {
      if (existing !== undefined) this.drop(existing);
      const draft = { url, target, ...(label === '' ? {} : { label: label }) };
      return { finished: true, summary: finishedText(draft, observation) };
    }
    const now = Date.now();
    if (existing !== undefined) {
      existing.expiresAt = now + PIPELINE_WATCH_TTL_MS;
      if (label !== '') existing.label = label;
      existing.state = stateText(observation);
      existing.link = linkOf(observation);
      existing.startedAt = observation.startedAt;
      this.polledAt.set(existing.id, now);
      this.save();
      return { finished: false, watch: existing, renewed: true };
    }
    if (this.list(sessionId).length >= MAX_PIPELINE_WATCHES_PER_SESSION)
      throw new PipelineWatchError(
        409,
        `Au plus ${MAX_PIPELINE_WATCHES_PER_SESSION} surveillances de pipeline par session`,
      );
    const watch: PipelineWatch = {
      id: randomUUID().slice(0, 8),
      sessionId,
      url,
      target,
      ...(label === '' ? {} : { label }),
      createdAt: now,
      expiresAt: now + PIPELINE_WATCH_TTL_MS,
      state: stateText(observation),
      link: linkOf(observation),
      startedAt: observation.startedAt,
      failures: 0,
      lastError: null,
      failureReported: false,
    };
    this.watches.push(watch);
    this.polledAt.set(watch.id, now);
    this.save();
    return { finished: false, watch, renewed: false };
  }

  /** Watches of the session matching `ref`: an id, or the URL of a watched target. */
  remove(sessionId: string, ref: string): PipelineWatch[] {
    const parsed = parsePipelineUrl(ref);
    const removed = this.list(sessionId).filter(
      (watch) => watch.id === ref || watch.url === ref || (parsed !== null && sameTarget(watch.target, parsed)),
    );
    for (const watch of removed) this.drop(watch);
    if (removed.length > 0) this.save();
    return removed;
  }

  /** [SPEC-PW-3] One cycle: pending messages first, then every watch due. */
  async poll(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      this.dropGone();
      await this.flushAll();
      for (const watch of [...this.watches]) {
        if (this.stopped) return;
        if (!this.watches.includes(watch)) continue;
        const now = Date.now();
        if (watch.expiresAt <= now) {
          this.drop(watch);
          const ended = this.keep(watch, { state: watch.state, outcome: 'expired', durationMs: null, failedJobs: [] });
          this.save();
          await this.deliver(watch.sessionId, expiredText(watch), ended.id);
          continue;
        }
        if (now - (this.polledAt.get(watch.id) ?? Number.NEGATIVE_INFINITY) < this.intervalMs) continue;
        this.polledAt.set(watch.id, now);
        await this.check(watch);
      }
    } catch (error) {
      console.error('[pipelines]', errorMessage(error));
    } finally {
      this.running = false;
    }
  }

  private async check(watch: PipelineWatch): Promise<void> {
    let observation: Observation;
    try {
      observation = await this.observe(watch.target);
    } catch (error) {
      if (!this.watches.includes(watch)) return;
      watch.failures += 1;
      watch.lastError = errorMessage(error);
      const report = watch.failures >= PIPELINE_FAILURE_THRESHOLD && !watch.failureReported;
      if (report) watch.failureReported = true;
      this.save();
      if (report) await this.deliver(watch.sessionId, failureText(watch));
      return;
    }
    // Removed while it was read: nothing to deliver.
    if (!this.watches.includes(watch)) return;
    watch.failures = 0;
    watch.lastError = null;
    watch.failureReported = false;
    watch.state = stateText(observation);
    watch.link = linkOf(observation);
    watch.startedAt = observation.startedAt;
    if (observation.finished) {
      this.drop(watch);
      const ended = this.keep(watch, {
        state: watch.state,
        outcome: outcomeOf(observation.state),
        durationMs: observation.durationMs,
        failedJobs: observation.units.flatMap((unit) => unit.failedJobs),
      });
      this.save();
      const text = finishedText(watch, observation);
      this.onEnded({
        id: ended.id,
        sessionId: watch.sessionId,
        url: watch.url,
        link: watch.link,
        text,
        branches: observation.branches,
        endedAt: ended.endedAt,
      });
      await this.deliver(watch.sessionId, text, ended.id);
      return;
    }
    this.save();
  }

  private drop(watch: PipelineWatch): void {
    this.watches = this.watches.filter((other) => other !== watch);
    this.polledAt.delete(watch.id);
  }

  /** [SPEC-UI-8] Keeps the end of a watch for 48 h; its delivery stays `pending` until `deliver` settles it. */
  private keep(
    watch: PipelineWatch,
    ended: Pick<FinishedWatch, 'state' | 'outcome' | 'durationMs' | 'failedJobs'>,
  ): FinishedWatch {
    const entry: FinishedWatch = {
      id: watch.id,
      sessionId: watch.sessionId,
      url: watch.url,
      target: watch.target,
      ...(watch.label === undefined ? {} : { label: watch.label }),
      link: watch.link,
      ...ended,
      createdAt: watch.createdAt,
      endedAt: Date.now(),
      delivery: { status: 'pending' },
    };
    this.finished.push(entry);
    return entry;
  }

  /**
   * Watches, messages and finished entries of a deleted session go with it; a finished entry also leaves the file
   * FINISHED_WATCH_TTL_MS after its end.
   */
  private dropGone(): void {
    const now = Date.now();
    const exists = (sessionId: string): boolean => this.db.getSession(sessionId) !== null;
    const kept = this.watches.filter((watch) => exists(watch.sessionId));
    const pending = this.pending.filter((message) => exists(message.sessionId));
    const finished = this.finished.filter(
      (entry) => entry.endedAt + FINISHED_WATCH_TTL_MS > now && exists(entry.sessionId),
    );
    if (
      kept.length === this.watches.length &&
      pending.length === this.pending.length &&
      finished.length === this.finished.length
    )
      return;
    for (const watch of this.watches) if (!kept.includes(watch)) this.polledAt.delete(watch.id);
    for (const entry of this.finished) if (!finished.includes(entry)) this.attempts.delete(entry.id);
    this.watches = kept;
    this.pending = pending;
    this.finished = finished;
    this.save();
  }

  // ---- [SPEC-PW-2] Reading ----

  private async api(tool: PipelineTool, host: string, path: string): Promise<unknown> {
    let stdout: string;
    try {
      ({ stdout } = await this.run(tool, ['api', '--hostname', host, path]));
    } catch (error) {
      throw toolError(tool, host, path, error);
    }
    try {
      return JSON.parse(stdout) as unknown;
    } catch {
      throw new PipelineWatchError(502, `${tool} api ${path} : réponse illisible`);
    }
  }

  /** GitLab: the host of the URL, else the first glab host where the project's web URL is on that host. */
  private async apiHost(parsed: PipelineUrl): Promise<string> {
    if (parsed.provider === 'github') return parsed.webHost;
    const cached = this.apiHosts.get(parsed.webHost);
    if (cached !== undefined) return cached;
    const logged = await this.glabHosts();
    const candidates = [parsed.webHost, ...logged].filter((host, index, all) => all.indexOf(host) === index);
    let firstError: PipelineWatchError | null = null;
    for (const host of candidates) {
      try {
        const project = record(
          await this.api('glab', host, `projects/${encodeURIComponent(parsed.project)}`),
          'le projet',
        );
        const webUrl = text(project.web_url);
        if (host === parsed.webHost || (webUrl !== null && new URL(webUrl).host === parsed.webHost)) {
          this.apiHosts.set(parsed.webHost, host);
          return host;
        }
      } catch (error) {
        // Without glab, no other host can do better.
        if (isEnoent(error)) throw toolError('glab', host, 'projects', error);
        firstError ??= toolError('glab', host, 'projects', error);
      }
    }
    // A private project answers 404, not 401, to a host glab is not logged in to.
    if (!logged.includes(parsed.webHost))
      throw new PipelineWatchError(
        503,
        `glab n'est pas authentifié sur ${parsed.webHost}, et aucun hôte où il l'est (${logged.join(', ') || 'aucun'}) ne sert le projet ${parsed.project} : lance « glab auth login --hostname ${parsed.webHost} »`,
      );
    throw (
      firstError ?? new PipelineWatchError(404, `Projet GitLab ${parsed.project} introuvable sur ${parsed.webHost}`)
    );
  }

  /** Hosts glab is logged in to (`glab auth status` exits 1 as soon as one host fails). */
  private async glabHosts(): Promise<string[]> {
    let output: string;
    try {
      // glab writes its status on stderr.
      const { stdout, stderr } = await this.run('glab', ['auth', 'status']);
      output = `${stdout}\n${stderr}`;
    } catch (error) {
      if (isEnoent(error)) throw toolError('glab', '', '', error);
      const details = isRecord(error) ? error : {};
      output = `${String(details.stdout ?? '')}\n${String(details.stderr ?? '')}`;
    }
    return [...output.matchAll(/Logged in to (\S+) as/g)].map((match) => match[1]);
  }

  private observe(target: PipelineTarget): Promise<Observation> {
    switch (target.kind) {
      case 'pipeline':
        return this.gitlabPipeline(target, target.number);
      case 'merge_request':
        return this.gitlabMergeRequest(target);
      case 'run':
        return this.githubRun(target);
      case 'pull_request':
        return this.githubPullRequest(target);
    }
  }

  private gitlabPath(target: PipelineTarget, path: string): string {
    return `projects/${encodeURIComponent(target.project)}/${path}`;
  }

  private async gitlabPipeline(target: PipelineTarget, id: number): Promise<Observation> {
    const pipeline = record(
      await this.api('glab', target.apiHost, this.gitlabPath(target, `pipelines/${id}`)),
      `le pipeline ${id}`,
    );
    const state = text(pipeline.status) ?? 'inconnu';
    const finished = GITLAB_FINAL.has(state);
    const started = time(pipeline.started_at) ?? time(pipeline.created_at);
    const ended = time(pipeline.finished_at);
    const durationMs = !finished
      ? null
      : typeof pipeline.duration === 'number'
        ? pipeline.duration * 1_000
        : started !== null && ended !== null
          ? ended - started
          : null;
    const failedJobs = finished && state === 'failed' ? await this.gitlabFailedJobs(target, id) : [];
    const title = `pipeline #${id}`;
    return {
      finished,
      state,
      current: title,
      startedAt: started,
      durationMs,
      units: [{ title, state, url: text(pipeline.web_url) ?? '', failedJobs }],
      branches: branchesOf(pipeline.ref),
    };
  }

  private async gitlabFailedJobs(target: PipelineTarget, id: number): Promise<FailedJob[]> {
    const [jobs, bridges] = await Promise.all([
      this.api('glab', target.apiHost, this.gitlabPath(target, `pipelines/${id}/jobs?scope[]=failed&per_page=100`)),
      this.api('glab', target.apiHost, this.gitlabPath(target, `pipelines/${id}/bridges?per_page=100`)),
    ]);
    const failed: FailedJob[] = [];
    for (const job of [...(Array.isArray(jobs) ? jobs : []), ...(Array.isArray(bridges) ? bridges : [])]) {
      if (!isRecord(job) || job.status !== 'failed' || job.allow_failure === true) continue;
      const downstream = isRecord(job.downstream_pipeline) ? text(job.downstream_pipeline.web_url) : null;
      failed.push({ name: text(job.name) ?? '?', stage: text(job.stage), url: downstream ?? text(job.web_url) ?? '' });
    }
    return failed;
  }

  private async gitlabMergeRequest(target: PipelineTarget): Promise<Observation> {
    const iid = target.number;
    const mr = record(
      await this.api('glab', target.apiHost, this.gitlabPath(target, `merge_requests/${iid}`)),
      `la merge request !${iid}`,
    );
    const sha = text(mr.sha) ?? '';
    const head = isRecord(mr.head_pipeline) ? mr.head_pipeline : null;
    const followed =
      head !== null &&
      typeof head.id === 'number' &&
      (head.sha === sha || (typeof head.ref === 'string' && head.ref.endsWith(`/merge-requests/${iid}/merge`)))
        ? head.id
        : null;
    if (followed === null) return waiting(`aucun pipeline pour le commit ${shortSha(sha)}`);
    // The pipeline of a merge request runs on a ref of its own: the branch to follow is the request's.
    return { ...(await this.gitlabPipeline(target, followed)), branches: branchesOf(mr.source_branch) };
  }

  private async githubRun(target: PipelineTarget): Promise<Observation> {
    const run = record(
      await this.api('gh', target.apiHost, `repos/${target.project}/actions/runs/${target.number}`),
      `le run ${target.number}`,
    );
    const unit = await this.githubUnit(target, run);
    return {
      finished: run.status === 'completed',
      state: unit.state,
      current: `run #${target.number}`,
      startedAt: runStart(run),
      durationMs: run.status === 'completed' ? runDuration([run]) : null,
      units: [unit],
      branches: branchesOf(run.head_branch),
    };
  }

  private async githubUnit(target: PipelineTarget, run: Record<string, unknown>): Promise<Unit> {
    const completed = run.status === 'completed';
    const state = completed ? (text(run.conclusion) ?? 'completed') : (text(run.status) ?? 'inconnu');
    const id = typeof run.id === 'number' ? run.id : 0;
    let failedJobs: FailedJob[] = [];
    if (completed && GITHUB_FAILED.has(state)) {
      const response = record(
        await this.api(
          'gh',
          target.apiHost,
          `repos/${target.project}/actions/runs/${id}/jobs?filter=latest&per_page=100`,
        ),
        `les jobs du run ${id}`,
      );
      failedJobs = (Array.isArray(response.jobs) ? response.jobs : [])
        .filter((job) => isRecord(job) && GITHUB_FAILED.has(String(job.conclusion)))
        .map((job: Record<string, unknown>) => ({
          name: text(job.name) ?? '?',
          stage: null,
          url: text(job.html_url) ?? '',
        }));
    }
    return { title: `${text(run.name) ?? 'workflow'} (run ${id})`, state, url: text(run.html_url) ?? '', failedJobs };
  }

  private async githubPullRequest(target: PipelineTarget): Promise<Observation> {
    const pull = record(
      await this.api('gh', target.apiHost, `repos/${target.project}/pulls/${target.number}`),
      `la pull request #${target.number}`,
    );
    const sha = isRecord(pull.head) ? (text(pull.head.sha) ?? '') : '';
    const response = record(
      await this.api('gh', target.apiHost, `repos/${target.project}/actions/runs?head_sha=${sha}&per_page=100`),
      'les runs de la pull request',
    );
    const runs = (Array.isArray(response.workflow_runs) ? response.workflow_runs : []).filter(isRecord);
    if (runs.length === 0) return waiting(`aucun run GitHub Actions pour le commit ${shortSha(sha)}`);
    const current = `commit ${shortSha(sha)} (${runs.length} run${runs.length > 1 ? 's' : ''})`;
    const branches = branchesOf(isRecord(pull.head) ? pull.head.ref : null);
    const finished = runs.every((run) => run.status === 'completed');
    // One start only when there is a single run to follow.
    const startedAt = runs.length === 1 ? runStart(runs[0]) : null;
    if (!finished) {
      const done = runs.filter((run) => run.status === 'completed').length;
      return {
        finished,
        state: 'in_progress',
        current: `${current}, ${done} terminé${done > 1 ? 's' : ''}`,
        startedAt,
        durationMs: null,
        units: [],
        branches,
      };
    }
    const units: Unit[] = [];
    for (const run of runs) units.push(await this.githubUnit(target, run));
    const states = units.map((unit) => unit.state);
    const state = states.some((value) => GITHUB_FAILED.has(value))
      ? 'failure'
      : states.includes('cancelled')
        ? 'cancelled'
        : states.includes('action_required')
          ? 'action_required'
          : 'success';
    return { finished, state, current, startedAt, durationMs: runDuration(runs), units, branches };
  }

  // ---- [SPEC-PW-4] Delivery ----

  /** `finishedId`: the finished watch this message tells the end of, whose delivery is recorded as it settles. */
  private async deliver(sessionId: string, message: string, finishedId?: string): Promise<void> {
    const session = this.db.getSession(sessionId);
    if (session === null) return;
    const { live, ended } = this.delivery.modes(sessionId);
    const modes: readonly WatchDelivery[] = session.status === 'exited' ? ended : live;
    const posted = modes.filter((mode): mode is WatchEndedDelivery => mode !== 'inject');
    for (const mode of posted) this.post(sessionId, mode, message, [finishedId]);
    if (modes.includes('inject')) {
      this.beginAttempts(finishedId, 1);
      this.pending.push({
        sessionId,
        text: message,
        done: posted,
        ...(finishedId === undefined ? {} : { finishedId }),
      });
      this.save();
      await this.flush(sessionId);
    } else if (modes.length === 0) {
      lost(sessionId, message);
      this.markLost(finishedId);
    }
  }

  // In the background: a Slack 429 window delays the post, not the next reads.
  private post(
    sessionId: string,
    mode: WatchEndedDelivery,
    message: string,
    finishedIds: (string | undefined)[],
  ): void {
    for (const id of finishedIds) this.beginAttempts(id, 1);
    void this.delivery
      .post(sessionId, mode, message)
      .then(() => {
        for (const id of finishedIds) this.endAttempt(id, true);
      })
      .catch((error: unknown) => {
        console.error('[pipelines] remise Slack impossible :', errorMessage(error));
        for (const id of finishedIds) this.endAttempt(id, false);
      });
  }

  // ---- [SPEC-UI-8] Delivery of the end of a finished watch ----

  private beginAttempts(id: string | undefined, count: number): void {
    if (id !== undefined) this.attempts.set(id, (this.attempts.get(id) ?? 0) + count);
  }

  /** One attempt is over: the first that succeeded makes the delivery `done`; the last one failing makes it `lost`. */
  private endAttempt(id: string | undefined, delivered: boolean): void {
    if (id === undefined) return;
    const left = Math.max(0, (this.attempts.get(id) ?? 0) - 1);
    if (left === 0) this.attempts.delete(id);
    else this.attempts.set(id, left);
    const entry = this.finished.find((candidate) => candidate.id === id);
    if (entry === undefined || entry.delivery.status === 'done') return;
    if (delivered) entry.delivery = { status: 'done', at: Date.now() };
    else if (left === 0) entry.delivery = { status: 'lost' };
    else return;
    this.save();
  }

  /** No delivery mode applies: the result will never reach the session. */
  private markLost(id: string | undefined): void {
    const entry = this.finished.find((candidate) => candidate.id === id);
    if (entry === undefined || entry.delivery.status === 'done') return;
    entry.delivery = { status: 'lost' };
    this.save();
  }

  private async flushAll(): Promise<void> {
    for (const sessionId of new Set(this.pending.map((message) => message.sessionId))) await this.flush(sessionId);
  }

  /** Same rules as a watched Slack thread: never over a dialog or a prompt being typed; ended → Slack modes. */
  private async flush(sessionId: string): Promise<void> {
    const queue = this.pending.filter((message) => message.sessionId === sessionId);
    if (queue.length === 0) return;
    const status = this.db.getSession(sessionId)?.status;
    if (status === undefined) {
      this.pending = this.pending.filter((message) => message.sessionId !== sessionId);
      this.save();
      return;
    }
    if (status === 'starting' || status === 'waiting' || (status !== 'exited' && this.sessions.hasDraft(sessionId)))
      return;
    this.pending = this.pending.filter((message) => !queue.includes(message));
    this.save();
    if (
      status !== 'exited' &&
      (await typeIntoSession(this.sessions, sessionId, queue.map((message) => message.text).join('\n\n')))
    ) {
      for (const message of queue) this.endAttempt(message.finishedId, true);
      return;
    }
    const { ended } = this.delivery.modes(sessionId);
    if (ended.length === 0) for (const message of queue) lost(sessionId, message.text);
    for (const mode of ended) {
      const messages = queue.filter((message) => !message.done.includes(mode));
      if (messages.length > 0)
        this.post(
          sessionId,
          mode,
          messages.map((message) => message.text).join('\n\n'),
          messages.map((message) => message.finishedId),
        );
    }
    // The typing is over without success; the Slack posts just started keep the delivery `pending` until they settle.
    for (const message of queue) this.endAttempt(message.finishedId, false);
  }

  // ---- Persistence ----

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const value: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!isRecord(value)) throw new Error('objet attendu');
      const ids = new Set<string>();
      for (const raw of Array.isArray(value.watches) ? value.watches : []) {
        const watch = watchFrom(raw);
        if (watch === null || ids.has(watch.id)) {
          console.error('[pipelines] surveillance invalide ignorée :', JSON.stringify(raw));
          continue;
        }
        if (this.db.getSession(watch.sessionId) === null) continue;
        ids.add(watch.id);
        this.watches.push(watch);
      }
      for (const raw of Array.isArray(value.pending) ? value.pending : []) {
        const message = pendingFrom(raw);
        if (message === null) console.error('[pipelines] message en attente invalide ignoré');
        else if (this.db.getSession(message.sessionId) !== null) this.pending.push(message);
      }
      // A file written before the Git space has no `finished`.
      const now = Date.now();
      const finishedIds = new Set<string>();
      for (const raw of Array.isArray(value.finished) ? value.finished : []) {
        const entry = finishedFrom(raw);
        if (entry === null || finishedIds.has(entry.id)) {
          console.error('[pipelines] surveillance terminée invalide ignorée :', JSON.stringify(raw));
          continue;
        }
        if (entry.endedAt + FINISHED_WATCH_TTL_MS <= now || this.db.getSession(entry.sessionId) === null) continue;
        finishedIds.add(entry.id);
        this.finished.push(entry);
      }
      // The typing of a queued message goes on; a Slack post in flight when the server stopped cannot be followed.
      for (const message of this.pending) this.beginAttempts(message.finishedId, 1);
      for (const entry of this.finished)
        if (entry.delivery.status === 'pending' && !this.attempts.has(entry.id)) entry.delivery = { status: 'lost' };
    } catch (error) {
      console.error(`[pipelines] ${this.file} illisible :`, errorMessage(error));
    }
  }

  private save(): void {
    try {
      writeFileSync(
        this.file,
        `${JSON.stringify({ watches: this.watches, pending: this.pending, finished: this.finished }, null, 2)}\n`,
      );
    } catch (error) {
      console.error(`[pipelines] écriture de ${this.file} impossible :`, errorMessage(error));
    }
    const signature = this.signature();
    if (signature === this.shownSignature) return;
    this.shownSignature = signature;
    this.onChange();
  }

  /** What the web UI shows: the watches and the finished ones. */
  private signature(): string {
    return JSON.stringify({ watches: this.all(), finished: this.allFinished() });
  }
}

/** The page to open for a watch: the single pipeline or run followed, if any. */
function linkOf(observation: Observation): string | null {
  return observation.units.length === 1 && observation.units[0].url !== '' ? observation.units[0].url : null;
}

export function pipelineWatchInfo(watch: PipelineWatch): PipelineWatchInfo {
  const { target } = watch;
  return {
    id: watch.id,
    sessionId: watch.sessionId,
    url: watch.url,
    link: watch.link,
    ...(watch.label === undefined ? {} : { label: watch.label }),
    provider: target.provider,
    project: target.project,
    kind: target.kind,
    number: target.number,
    state: watch.state,
    failures: watch.failures,
    lastError: watch.lastError,
    createdAt: watch.createdAt,
    expiresAt: watch.expiresAt,
    ...(watch.startedAt === null ? {} : { startedAt: watch.startedAt }),
  };
}

export function finishedWatchInfo(entry: FinishedWatch): FinishedPipelineWatchInfo {
  const { target } = entry;
  return {
    id: entry.id,
    sessionId: entry.sessionId,
    url: entry.url,
    link: entry.link,
    ...(entry.label === undefined ? {} : { label: entry.label }),
    provider: target.provider,
    project: target.project,
    kind: target.kind,
    number: target.number,
    state: entry.state,
    outcome: entry.outcome,
    createdAt: entry.createdAt,
    endedAt: entry.endedAt,
    durationMs: entry.durationMs,
    failedJobs: entry.failedJobs,
    delivery: entry.delivery,
  };
}

function waiting(reason: string): Observation {
  return {
    finished: false,
    state: 'waiting',
    current: reason,
    startedAt: null,
    durationMs: null,
    units: [],
    branches: [],
  };
}

function runStart(run: Record<string, unknown>): number | null {
  return time(run.run_started_at) ?? time(run.created_at);
}

function runDuration(runs: Record<string, unknown>[]): number | null {
  const starts = runs.map(runStart).filter((value) => value !== null);
  const ends = runs.map((run) => time(run.updated_at)).filter((value) => value !== null);
  if (starts.length === 0 || ends.length === 0) return null;
  return Math.max(...ends) - Math.min(...starts);
}

function lost(sessionId: string, message: string): void {
  console.error(
    `[pipelines] aucune remise pour la session ${sessionId} (terminée, sans Slack) : ${message.split('\n')[0]}`,
  );
}

function stateText(observation: Observation): string {
  return observation.state === 'waiting'
    ? observation.current
    : `${observation.current} : ${stateLabel(observation.state)}`;
}

type Described = Pick<PipelineWatch, 'target' | 'url' | 'label'>;

function header(watch: Described, current?: string): string {
  const { target } = watch;
  const name = target.provider === 'gitlab' ? 'Pipeline GitLab' : 'GitHub Actions';
  const parts = [`${name} ${target.project}`];
  if (target.kind === 'merge_request') parts.push(`MR !${target.number}`);
  if (target.kind === 'pull_request') parts.push(`PR #${target.number}`);
  if (current !== undefined) parts.push(current);
  if (watch.label !== undefined) parts.push(watch.label);
  return `[${parts.join(' · ')}]`;
}

function jobLines(jobs: FailedJob[], indent: string): string[] {
  const lines = jobs
    .slice(0, MAX_LISTED_JOBS)
    .map((job) => `${indent}- ${job.name}${job.stage === null ? '' : ` (${job.stage})`} ${job.url}`.trimEnd());
  if (jobs.length > MAX_LISTED_JOBS) lines.push(`${indent}… et ${jobs.length - MAX_LISTED_JOBS} autres`);
  return lines;
}

/** [SPEC-PW-4] Final state, duration, link, and each failed job with its link. */
export function finishedText(watch: Described, observation: Observation): string {
  const duration = observation.durationMs === null ? '' : ` en ${formatDuration(observation.durationMs)}`;
  const lines = [`${header(watch, observation.current)} ${stateLabel(observation.state)}${duration}`];
  if (observation.units.length === 1) {
    const [unit] = observation.units;
    lines.push(unit.url || watch.url);
    if (unit.failedJobs.length > 0) lines.push('Jobs en échec :', ...jobLines(unit.failedJobs, ''));
  } else {
    lines.push(watch.url);
    for (const unit of observation.units) {
      lines.push(`- ${unit.title} : ${stateLabel(unit.state)} ${unit.url}`.trimEnd());
      if (unit.failedJobs.length > 0) lines.push('  Jobs en échec :', ...jobLines(unit.failedJobs, '  '));
    }
  }
  return lines.join('\n');
}

function failureText(watch: PipelineWatch): string {
  return `${header(watch)} lecture impossible ${watch.failures} fois de suite : ${watch.lastError ?? 'erreur inconnue'}. La surveillance continue ; pour l'arrêter : \`cerebro_watch\` avec \`target: "pipeline"\`, \`action: "remove"\` et \`ref: "${watch.id}"\` (sans cet outil : cerebro-pipeline-watch remove ${watch.id}).`;
}

function expiredText(watch: PipelineWatch): string {
  return `${header(watch)} surveillance arrêtée après ${PIPELINE_WATCH_TTL_MS / 3_600_000} h sans fin du pipeline ; dernier état lu : ${watch.state ?? 'aucun'}.\n${watch.url}`;
}
