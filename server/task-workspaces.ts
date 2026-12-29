import { randomUUID } from 'node:crypto';
import type { AutomaticCommitContext, AutomaticCommits } from './automatic-commits.ts';
import { PROJECT_CHANGED } from './provenance.ts';
import type { CreateSessionOptions } from './sessions.ts';
import { git, GitError } from './git.ts';
import { readOperation } from './git-operation.ts';
import { errorMessage } from './util.ts';
import type { WorktreeManager } from './worktrees.ts';
import type { CopyUpdateBlock, IntegrationBlock, WorktreeView } from '../shared/worktrees.ts';

/** What happened to the copy of a task: done, or the reason a person has to read. */
export type CopyOutcome = { ok: true; detail: string | null } | { ok: false; reason: string };
export type IntegrationOutcome = (CopyOutcome & { ok: true; merged: boolean }) | { ok: false; reason: string };
/** `fingerprint`: the state of the copy and of its target the refusal was made on; null when it could not be read. */
export type CopyUpdate =
  | { status: 'unchanged' }
  | { status: 'updated' }
  | { status: 'conflict'; files: string[] }
  | { status: 'blocked'; kind: CopyUpdateBlock; reason: string; fingerprint: string | null };
/** What `update` would answer now, null when it has commits to bring in, with the commit and the state of the copy. */
export interface CopyUpdateReading {
  answer: CopyUpdate | null;
  head: string | null;
  fingerprint: string | null;
  /** The session launched for the conflicts in progress, whatever became of it since. */
  resolver: string | null;
}

const refusal = (kind: CopyUpdateBlock, reason: string, fingerprint: string | null = null): CopyUpdate => ({
  status: 'blocked',
  kind,
  reason,
  fingerprint,
});
const MISSING_COPY = refusal('missing', 'La copie de la tâche est introuvable.');

/** The session launched to resolve the merge in progress, unlike `WorktreeView.resolver` even once it is deleted. */
async function resolverOf(view: WorktreeView): Promise<string | null> {
  if (!view.conflictResolution) return null;
  const mergeHead = (await git(view.path, ['rev-parse', 'MERGE_HEAD'])).trim();
  return mergeHead === view.conflictResolution.mergeHead ? view.conflictResolution.sessionId : null;
}

/** Whether the merge in progress in the copy is one of its target, which may have moved on since. */
async function mergesTarget(view: WorktreeView): Promise<boolean> {
  try {
    await git(view.path, ['merge-base', '--is-ancestor', 'MERGE_HEAD', view.targetHead!]);
    return true;
  } catch (cause) {
    if (cause instanceof GitError && cause.code === 1) return false;
    throw cause;
  }
}

/**
 * What the state of a copy answers to its update before anything is written: nothing to do, conflicts already being
 * resolved, or what blocks it. Null when it can go on. `failure`: what the attempt just made answered.
 */
async function updateStanding(view: WorktreeView, failure: string | null = null): Promise<CopyUpdate | null> {
  const blocked = (kind: CopyUpdateBlock, reason: string): CopyUpdate => refusal(kind, reason, view.fingerprint);
  if (view.error) return blocked('git', view.error);
  if (view.targetHead === null || view.behind === null)
    return blocked('target', 'La branche cible de la copie n’existe pas, ou est celle de la copie.');
  const operation = await readOperation(view.path);
  // A rebase detaches the copy, sometimes on its target: what it lacks is only known once the rebase ends.
  if (view.behind === 0 && operation?.kind !== 'rebase') return { status: 'unchanged' };
  const updating = operation?.kind === 'merge' && (await mergesTarget(view));
  if (updating && operation.files.length) return { status: 'conflict', files: operation.files };
  const busy = (view.integrationBlocks ?? []).filter(
    ({ kind, place }) => (kind === 'session' || kind === 'busy') && place !== 'project',
  );
  if (busy.length) return blocked('busy', busy.map((block) => block.text).join('\n'));
  if (operation?.kind === 'lock')
    return operation.ready
      ? blocked('operation', 'L’index Git de la copie est resté verrouillé (index.lock) par une commande interrompue.')
      : blocked('busy', 'Une commande Git travaille dans la copie (index.lock récent).');
  if (updating)
    return blocked('unfinished', failure ?? 'La mise à jour de la copie est en cours, sans conflit : terminez-la.');
  if (operation !== null)
    return blocked(
      'operation',
      `Une opération Git (${operation.kind}) est en cours dans la copie : terminez-la ou annulez-la.`,
    );
  if (view.branch === null || view.branch !== view.expectedBranch)
    return blocked('git', 'La branche de la copie a changé, ou est détachée.');
  // A rebase of the target detaches the folder of the project: the branch still is the one of that folder.
  if (view.targetPath === null && !view.integrationBlocks?.some(({ kind }) => kind === 'target-operation'))
    return blocked('target', 'La branche cible n’est ouverte dans aucun dossier.');
  const starting = view.startingContent ?? [];
  if (starting.length)
    return blocked(
      'starting-content',
      `La copie contient encore du contenu recopié du projet à sa création : ${starting.map(({ path }) => path).join(', ')}.`,
    );
  return null;
}

/**
 * [SPEC-WS-2] The copy of a task launched by the scheduler: where its sessions work, the commit that ends the task, the
 * integration that validates it. The copy is made by the first session ([SPEC-PL-7]); every later one joins it.
 */
export class TaskWorkspaces {
  private readonly worktrees: WorktreeManager;
  private readonly commits: AutomaticCommits;
  private readonly contexts: { worktrees: (id: string) => Promise<AutomaticCommitContext> };

  constructor(
    worktrees: WorktreeManager,
    commits: AutomaticCommits,
    contexts: { worktrees: (id: string) => Promise<AutomaticCommitContext> },
  ) {
    this.worktrees = worktrees;
    this.commits = commits;
    this.contexts = contexts;
  }

  /** Where the next session of `taskId` works: a copy made for it, or the copy the previous sub-task left. */
  launchOptions(taskId: string): Pick<CreateSessionOptions, 'isolateForTask' | 'workspace'> {
    const copy = this.worktrees.taskCopy(taskId);
    return copy === null ? { isolateForTask: taskId } : { workspace: { path: copy.path, mode: 'isolated' } };
  }

  /** Path and branch of the copy of the task, for the launch message of its sub-tasks. */
  describe(taskId: string): { path: string; branch: string | null } | null {
    const copy = this.worktrees.taskCopy(taskId);
    return copy === null
      ? null
      : { path: copy.path, branch: copy.expectedBranch?.replace(/^refs\/heads\//, '') ?? null };
  }

  /**
   * The automatic commit of the project (`commitSettings`, no push) over the copy, at the end of the last sub-task and
   * before an update. A file the scanner set aside, or a failure, is a reason: the task then waits for its owner.
   */
  async commit(taskId: string): Promise<CopyOutcome> {
    const copy = this.worktrees.taskCopy(taskId);
    if (copy === null) return { ok: false, reason: 'La copie de la tâche est introuvable.' };
    try {
      const started = await this.commits.start(await this.contexts.worktrees(copy.id), randomUUID(), false);
      const operation = (await this.commits.completion(started.id)) ?? started;
      if (operation.status !== 'succeeded')
        return { ok: false, reason: operation.error ?? 'Le commit automatique n’a pas abouti.' };
      if (operation.exclusions.length)
        return {
          ok: false,
          reason: `Commit automatique incomplet, fichier(s) écarté(s) : ${operation.exclusions
            .map((file) => `${file.path} (${file.reason})`)
            .join(' ; ')}`,
        };
      return { ok: true, detail: operation.commits.length ? `${operation.commits.length} commit(s)` : null };
    } catch (cause) {
      return { ok: false, reason: errorMessage(cause) };
    }
  }

  /**
   * [SPEC-PL-7] Brings the commits its target received into the copy, before the next sub-task: the work of the copy is
   * committed first, conflicts are left in progress in the copy. The target branch and its folder are only read. Called
   * again on conflicts or on a refusal, it answers the same as long as nothing changed.
   */
  async update(taskId: string): Promise<CopyUpdate> {
    const copy = this.worktrees.taskCopy(taskId);
    if (copy === null) return MISSING_COPY;
    // The state is read again after a failure: it may come from a session or a command that started meanwhile.
    const refused = async (kind: CopyUpdateBlock, reason: string): Promise<CopyUpdate> => {
      const view = await this.worktrees.get(copy.id);
      return (await updateStanding(view, reason)) ?? refusal(kind, reason, view.fingerprint);
    };
    try {
      const view = await this.worktrees.get(copy.id);
      const standing = await updateStanding(view);
      if (standing !== null) return standing;
      if (view.dirty) {
        const committed = await this.commit(taskId);
        if (!committed.ok) return await refused('copy-dirty', committed.reason);
      }
      let updated: WorktreeView;
      try {
        updated = await this.worktrees.updateFromTarget(copy.id);
      } catch (cause) {
        return await refused('git', errorMessage(cause));
      }
      if (updated.error) return refusal('git', updated.error);
      return (updated.mergeInProgress ? await updateStanding(updated) : null) ?? { status: 'updated' };
    } catch (cause) {
      return refusal('git', errorMessage(cause));
    }
  }

  /** [SPEC-PL-7] What `update` would answer, read from Git without writing anything nor asking a model. */
  async readUpdate(taskId: string): Promise<CopyUpdateReading> {
    const copy = this.worktrees.taskCopy(taskId);
    if (copy === null) return { answer: MISSING_COPY, head: null, fingerprint: null, resolver: null };
    try {
      const view = await this.worktrees.get(copy.id);
      const answer = await updateStanding(view);
      const resolver = answer?.status === 'conflict' ? await resolverOf(view) : null;
      return { answer, head: view.head, fingerprint: view.fingerprint, resolver };
    } catch (cause) {
      return { answer: refusal('git', errorMessage(cause)), head: null, fingerprint: null, resolver: null };
    }
  }

  /**
   * What holds the integration of the task now, once its conflicts are known; `fingerprint` changes with the state of
   * the copy and of its target. Null without a copy.
   */
  async standing(taskId: string): Promise<{ blocks: IntegrationBlock[]; fingerprint: string | null } | null> {
    const copy = this.worktrees.taskCopy(taskId);
    if (copy === null) return null;
    const view = await this.worktrees.settled(copy.id);
    return {
      blocks: (view.integrationBlocks ?? []).filter((block) => block.kind !== 'nothing'),
      fingerprint: view.fingerprint,
    };
  }

  /**
   * [SPEC-WS-2] The owner validates a copy whose conflicts were resolved: the update in progress is committed first.
   * `resolver`: the session that resolved them, which has nothing left to do. Nothing in progress is a success.
   */
  async finishUpdate(taskId: string): Promise<{ ok: true; resolver: string | null } | { ok: false; reason: string }> {
    const copy = this.worktrees.taskCopy(taskId);
    if (copy === null) return { ok: true, resolver: null };
    try {
      const view = await this.worktrees.get(copy.id);
      if (!view.mergeInProgress) return { ok: true, resolver: null };
      await this.worktrees.finishTargetUpdate(copy.id);
      return { ok: true, resolver: view.resolver?.sessionId ?? null };
    } catch (cause) {
      return { ok: false, reason: errorMessage(cause) };
    }
  }

  /** « Valider » ([SPEC-WS-2]): merges the copy into the branch of the project folder, or names what blocks it. */
  async integrate(taskId: string): Promise<IntegrationOutcome> {
    const copy = this.worktrees.taskCopy(taskId);
    if (copy === null) return { ok: false, reason: 'La copie de la tâche est introuvable.' };
    try {
      const view = await this.worktrees.settled(copy.id);
      // Sub-tasks that changed nothing leave nothing to merge: the task is complete all the same.
      if (view.ahead === 0 && !view.dirty) return { ok: true, merged: false, detail: 'Rien à réintégrer.' };
      const operation = await this.worktrees.integrate(copy.id);
      if (operation.status !== 'succeeded')
        return { ok: false, reason: operation.error ?? 'La réintégration a échoué.' };
      return { ok: true, merged: true, detail: operation.targetBranch };
    } catch (cause) {
      return { ok: false, reason: errorMessage(cause) };
    }
  }

  /** The task has no open run left: the copy follows the automatic cleanup (integrated, clean and unused). */
  release(projectId: string): Promise<void> {
    return this.worktrees.resumeAutomaticCleanup(projectId);
  }
}

/**
 * [SPEC-WS-2] A copy made while someone edited the project fails with PROJECT_CHANGED and nothing left behind: the
 * launch is repeated before the run is classed as failed.
 */
export async function retryWhileProjectChanges<T>(run: () => Promise<T>, attempts = 3, waitMs = 1000): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (cause) {
      if (attempt >= attempts || !errorMessage(cause).startsWith(PROJECT_CHANGED)) throw cause;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}
