import type { PipelineOutcome, PipelineWatchInfo, PipelineWatchList } from '../../../shared/machine.ts';

/** [SPEC-UI-8] The server keeps a finished watch 48 hours; the interface never reads an older one as a failure. */
export const FINISHED_KEEP_MS = 48 * 3_600_000;

export type CiState = 'failure' | 'running' | 'success' | 'other';

/** The most recent watch of one target, running or finished. */
export interface CiTarget {
  /** Provider, project, kind and number: the same target followed by several sessions or at several times. */
  key: string;
  state: CiState;
  createdAt: number;
  sessionId: string;
  provider: PipelineWatchInfo['provider'];
  project: string;
  kind: PipelineWatchInfo['kind'];
  number: number;
  /** Page to open: the pipeline or run followed when there is one, else the address that was given. */
  page: string;
  /** What the session called it when it asked to follow the target, if it did. */
  label: string | null;
}

export function targetKey(watch: Pick<PipelineWatchInfo, 'provider' | 'project' | 'kind' | 'number'>): string {
  return [watch.provider, watch.project, watch.kind, watch.number].join('\u0000');
}

const OUTCOME_STATE: Record<PipelineOutcome, CiState> = {
  success: 'success',
  failure: 'failure',
  other: 'other',
  expired: 'other',
};

/**
 * [SPEC-UI-8] One entry per target, the watch created last, running or finished: a failure stops counting as soon as a
 * more recent watch of the same target exists. When two watches of a target were created at the same instant, the
 * running one is the more recent. A finished watch older than the 48 hours the server keeps is ignored.
 */
export function latestTargets(list: PipelineWatchList | null, now: number): CiTarget[] {
  const latest = new Map<string, CiTarget>();
  const consider = (candidate: CiTarget): void => {
    const known = latest.get(candidate.key);
    if (
      known === undefined ||
      candidate.createdAt > known.createdAt ||
      (candidate.createdAt === known.createdAt && candidate.state === 'running' && known.state !== 'running')
    ) {
      latest.set(candidate.key, candidate);
    }
  };
  for (const watch of list?.watches ?? []) {
    consider({
      key: targetKey(watch),
      state: 'running',
      createdAt: watch.createdAt,
      sessionId: watch.sessionId,
      provider: watch.provider,
      project: watch.project,
      kind: watch.kind,
      number: watch.number,
      page: watch.link ?? watch.url,
      label: watch.label || null,
    });
  }
  for (const entry of list?.finished ?? []) {
    if (entry.endedAt < now - FINISHED_KEEP_MS) continue;
    consider({
      key: targetKey(entry),
      state: OUTCOME_STATE[entry.outcome],
      createdAt: entry.createdAt,
      sessionId: entry.sessionId,
      provider: entry.provider,
      project: entry.project,
      kind: entry.kind,
      number: entry.number,
      page: entry.link ?? entry.url,
      label: entry.label || null,
    });
  }
  return [...latest.values()];
}

/** The targets whose latest watch ended in failure, the most recent first: what « pipelines en échec » counts. */
export function failingTargets(targets: readonly CiTarget[]): CiTarget[] {
  return targets.filter((target) => target.state === 'failure').sort((a, b) => b.createdAt - a.createdAt);
}

/** The targets followed by the given sessions, for the project of a repository or the scope of the home. */
export function targetsOfSessions(targets: readonly CiTarget[], sessionIds: ReadonlySet<string>): CiTarget[] {
  return targets.filter((target) => sessionIds.has(target.sessionId));
}

const SEVERITY: Record<CiState, number> = { failure: 3, running: 2, success: 1, other: 0 };

export interface RepositoryCi {
  /** The most serious target: a failure, else one running, else a success; the most recent on a tie. */
  shown: CiTarget;
  /** The other targets that fail, beside the one shown. */
  moreFailures: number;
}

/** [SPEC-UI-8] CI cell of a repository; null when none of its sessions follows anything. */
export function repositoryCi(targets: readonly CiTarget[]): RepositoryCi | null {
  if (targets.length === 0) return null;
  const ordered = [...targets].sort((a, b) => SEVERITY[b.state] - SEVERITY[a.state] || b.createdAt - a.createdAt);
  const shown = ordered[0];
  const failures = targets.filter((target) => target.state === 'failure').length;
  return { shown, moreFailures: shown.state === 'failure' ? failures - 1 : 0 };
}
