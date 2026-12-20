import type {
  FinishedPipelineWatchInfo,
  PipelineFailedJob,
  PipelineWatchInfo,
  PipelineWatchList,
} from '../../../shared/machine.ts';
import { formatDateTime, formatDuration, plural, relativeTime } from '../format.ts';
import type { CiState } from './ci.ts';

export type DeliveryTone = 'done' | 'pending' | 'lost';

/** One line of « Pipelines surveillés » ([SPEC-UI-8]): a watch in progress or a finished one. */
export interface PipelineRow {
  id: string;
  sessionId: string;
  provider: PipelineWatchInfo['provider'];
  project: string;
  kind: PipelineWatchInfo['kind'];
  number: number;
  label: string | undefined;
  /** Page of the pipeline or run followed, else the address given to `cerebro-pipeline-watch`. */
  page: string;
  state: CiState;
  /** « en cours », « échec », « réussi »… */
  stateText: string;
  /** Reads that failed in a row, with the last error: only a watch in progress has them. */
  failures: number;
  lastError: string | null;
  /** Elapsed time while it runs (from the start of the pipeline), final duration once finished; null when unknown. */
  durationMs: number | null;
  failedJobs: PipelineFailedJob[];
  /** Finished watch: what became of the message that gives the result to the session; null while it runs. */
  delivery: { tone: DeliveryTone; text: string; title: string } | null;
}

export interface PipelineRows {
  /** In progress, and finished with a result not given to its session yet. */
  open: PipelineRow[];
  /** « Terminées · dernières 48 h »; null on a machine whose answer has no `finished`: the block is not shown. */
  finished: PipelineRow[] | null;
}

const OUTCOME_TEXT: Record<FinishedPipelineWatchInfo['outcome'], string | null> = {
  success: 'réussi',
  failure: 'échec',
  expired: 'surveillance expirée',
  other: null,
};

/** « pipeline #12 : en cours » → « en cours ». */
function lastWords(state: string | null): string | null {
  if (state === null) return null;
  const at = state.lastIndexOf(' : ');
  return at === -1 ? state : state.slice(at + 3);
}

function runningRow(watch: PipelineWatchInfo, now: number): PipelineRow {
  return {
    id: watch.id,
    sessionId: watch.sessionId,
    provider: watch.provider,
    project: watch.project,
    kind: watch.kind,
    number: watch.number,
    label: watch.label,
    page: watch.link ?? watch.url,
    state: 'running',
    stateText: lastWords(watch.state) ?? 'pas encore lu',
    failures: watch.failures,
    lastError: watch.lastError,
    durationMs: watch.startedAt === undefined ? null : Math.max(0, now - watch.startedAt),
    failedJobs: [],
    delivery: null,
  };
}

function deliveryOf(entry: FinishedPipelineWatchInfo, now: number): NonNullable<PipelineRow['delivery']> {
  const { status, at } = entry.delivery;
  if (status === 'done' && at !== undefined) {
    return { tone: 'done', text: relativeTime(at, now), title: `Remis à la session le ${formatDateTime(at)}` };
  }
  if (status === 'pending') {
    return { tone: 'pending', text: 'en attente', title: 'Le message attend d’être tapé dans la session' };
  }
  return {
    tone: 'lost',
    text: 'non remise',
    title: 'Aucun mode de remise ne s’appliquait, ou l’envoi a échoué : le résultat n’a pas été donné à la session',
  };
}

function finishedRow(entry: FinishedPipelineWatchInfo, now: number): PipelineRow {
  return {
    id: entry.id,
    sessionId: entry.sessionId,
    provider: entry.provider,
    project: entry.project,
    kind: entry.kind,
    number: entry.number,
    label: entry.label,
    page: entry.link ?? entry.url,
    state: entry.outcome === 'success' ? 'success' : entry.outcome === 'failure' ? 'failure' : 'other',
    stateText: OUTCOME_TEXT[entry.outcome] ?? lastWords(entry.state) ?? 'terminé',
    failures: 0,
    lastError: null,
    durationMs: entry.durationMs,
    failedJobs: entry.failedJobs,
    delivery: deliveryOf(entry, now),
  };
}

/**
 * [SPEC-UI-8] The two tables: the top one keeps the watches in progress and the finished ones whose result is not
 * given yet, the rest goes under « Terminées ». The most recent first in each.
 */
export function pipelineRows(list: PipelineWatchList, now: number): PipelineRows {
  const running = [...list.watches].sort((a, b) => b.createdAt - a.createdAt).map((watch) => runningRow(watch, now));
  if (list.finished === undefined) return { open: running, finished: null };
  const done = [...list.finished].sort((a, b) => b.endedAt - a.endedAt);
  const pending = done.filter((entry) => entry.delivery.status === 'pending').map((entry) => finishedRow(entry, now));
  const rest = done.filter((entry) => entry.delivery.status !== 'pending').map((entry) => finishedRow(entry, now));
  return { open: [...running, ...pending], finished: rest };
}

/** Duration cell, to the minute (« 14 min »); a dash when the provider gave none. */
export function durationText(durationMs: number | null): string {
  return durationMs === null ? '—' : formatDuration(durationMs);
}

/** Jobs shown beside the state of a failed pipeline, the rest counted: « e2e:chrome, lint +2 ». */
export function failedJobSummary(
  jobs: readonly PipelineFailedJob[],
  shown = 2,
): { shown: PipelineFailedJob[]; more: string | null } {
  return {
    shown: jobs.slice(0, shown),
    more: jobs.length > shown ? `+${jobs.length - shown}` : null,
  };
}

/** Title of the failing reads of a watch in progress. */
export function failuresTitle(row: Pick<PipelineRow, 'failures' | 'lastError'>): string {
  return `${plural(row.failures, 'lecture')} en échec : ${row.lastError ?? 'erreur inconnue'}`;
}

/** The watches of the sessions of one project; every watch when no project is asked for (the scope « Tous »). */
export function scopePipelineList(list: PipelineWatchList, sessionIds: ReadonlySet<string> | null): PipelineWatchList {
  if (sessionIds === null) return list;
  return {
    watches: list.watches.filter((watch) => sessionIds.has(watch.sessionId)),
    ...(list.finished === undefined
      ? {}
      : { finished: list.finished.filter((entry) => sessionIds.has(entry.sessionId)) }),
  };
}
