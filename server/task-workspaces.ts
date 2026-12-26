import { randomUUID } from 'node:crypto';
import type { AutomaticCommitContext, AutomaticCommits } from './automatic-commits.ts';
import { PROJECT_CHANGED } from './provenance.ts';
import type { CreateSessionOptions } from './sessions.ts';
import { errorMessage } from './util.ts';
import type { WorktreeManager } from './worktrees.ts';
import type { IntegrationBlock } from '../shared/worktrees.ts';

/** What happened to the copy of a task: done, or the reason a person has to read. */
export type CopyOutcome = { ok: true; detail: string | null } | { ok: false; reason: string };
export type IntegrationOutcome = (CopyOutcome & { ok: true; merged: boolean }) | { ok: false; reason: string };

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
   * The automatic commit of the project (`commitSettings`, no push) over the copy at the end of the last sub-task. A
   * file the scanner set aside, or a failure, is a reason: the task then waits for its owner.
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
