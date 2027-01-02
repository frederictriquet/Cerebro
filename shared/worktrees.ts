// Worktree inventory and removal of the starting content of a copy, as read by the web UI.
import {
  array,
  boolean,
  literal,
  nullable,
  number,
  object,
  optional,
  parser,
  record,
  string,
  variant,
  type Parser,
  type Schema,
} from './parse.ts';
import { commitSettingsSchema } from './git.ts';
import type { CommitSettings } from './types.ts';

export interface WorktreeRecord {
  id: string;
  commonDir: string;
  path: string;
  source: string;
  projectId: string | null;
  projectName: string;
  sessionId: string | null;
  sessionTitle: string | null;
  managed: boolean;
  expectedBranch: string | null;
  targetBranch: string | null;
  sharedIgnored?: string[];
  /** [SPEC-WS-2] The task whose sub-tasks work in this copy; `sessionId` is the first of their sessions. */
  taskId?: string;
  createdAt: number;
  removedAt: number | null;
  commitSettings?: CommitSettings;
  /** Last automatic cleanup decision, taken when the conversation ended or was deleted. */
  autoCleanup?: AutomaticCleanup;
  /** Removed from the visible history; retain provenance and cleanup records. */
  historyDeletedAt?: number;
  /** Session launched to resolve the conflicts of the target update in progress, identified by its MERGE_HEAD. */
  conflictResolution?: ConflictResolution;
}
export interface ConflictResolution {
  sessionId: string;
  mergeHead: string;
  startedAt: number;
}
export interface AutomaticCleanup {
  status: 'removed' | 'kept' | 'failed';
  at: number;
  reasons: string[];
}
export interface WorktreeOperation {
  id: string;
  worktreeId: string;
  kind: 'merge' | 'remove';
  status: 'running' | 'succeeded' | 'failed' | 'interrupted';
  targetBranch: string | null;
  sourceHead: string | null;
  targetHead: string | null;
  resultHead: string | null;
  output: string;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
  automatic?: boolean;
}
/**
 * [SPEC-WS-2] What stands between a copy and its integration, named so that a screen can offer what lifts it.
 * - `target-dirty`: uncommitted files in the target folder; `target-operation`: a Git operation left there.
 * - `session`: a session taking its turn in `place`; `busy`: a commit, a push, a pull or a command, over by itself.
 * - `copy-dirty`: uncommitted files in the copy; `conflicts`: conflicts forecast with the target.
 * - `updating`: the target is being merged into the copy, its conflicts resolved there.
 * - `computing`, `unknown`: the forecast is not known yet, or could not be made. Neither forbids an integration.
 * - `nothing`: no commit left to integrate.
 */
export const INTEGRATION_BLOCK_KINDS = [
  'target-dirty',
  'target-operation',
  'session',
  'busy',
  'copy-dirty',
  'conflicts',
  'updating',
  'computing',
  'unknown',
  'nothing',
  'other',
] as const;
/** A Git operation left in a folder; `lock` is the `index.lock` of a Git at work, or that died. */
export interface FolderOperation {
  kind: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'am' | 'lock';
  /** No conflict left: it can be finished. For a lock: old enough to have been left by a Git that died. */
  ready: boolean;
}
export interface IntegrationBlock {
  kind: (typeof INTEGRATION_BLOCK_KINDS)[number];
  text: string;
  /** The files concerned, the first `BLOCK_FILES_LIMIT`; `count` is their number. */
  files?: string[];
  count?: number;
  session?: { id: string; title: string; status: string };
  place?: 'copy' | 'project';
  /** Of `busy`: an automatic commit of `place`, which takes its uncommitted files. */
  commit?: boolean;
  /** Of a `target-operation`; `files` are then those in conflict. */
  operation?: FolderOperation;
}
export const BLOCK_FILES_LIMIT = 100;
/** The merge blocker of the conflicts forecast with the target. */
export const INTEGRATION_CONFLICTS = 'Des conflits sont prévus avec la cible : mettez d’abord la copie à jour.';
/**
 * [SPEC-PL-7] What keeps a copy from receiving the commits of its target, named so that a screen can offer what lifts it.
 * - `busy`: a session, a command, a commit, a push or a recent Git lock in the copy. Over by itself: wait, do not alert.
 * - `missing`: the copy no longer exists. `target`: its target branch does not exist, or is open in no folder.
 * - `starting-content`: files copied from the uncommitted work of the project, that no automatic commit takes.
 * - `copy-dirty`: its automatic commit failed, or set files aside.
 * - `operation`: another Git operation left in the copy, or the lock of a Git that died.
 * - `unfinished`: the target is merged without a conflict left, and its commit is missing (refused, or interrupted).
 * - `git`: any other failure, with its message.
 */
export type CopyUpdateBlock =
  'busy' | 'missing' | 'target' | 'starting-content' | 'copy-dirty' | 'operation' | 'unfinished' | 'git';
/**
 * [SPEC-PL-7] The session « Conflits · … » Cerebro launches by itself for the merge that holds a sub-task: one per merge,
 * so none follows a failure. Absent: not launched yet.
 */
export type ConflictLaunch = { status: 'launching' } | { status: 'launched'; sessionId: string } | { status: 'failed' };
/**
 * [SPEC-PL-7] What the update of a copy between two sub-tasks is doing while the next sub-task waits for it, kept in
 * `task_runs.copy_update`; its text is the `reason` of the run. `head`: the commit of the copy when it was recorded, to
 * tell a merge given up from a merge finished. `fingerprint`: the state of Git the refusal was made on.
 */
export type CopyUpdateHold =
  | { status: 'running' }
  /** The server stopped during the update: the next launch resumes it, a clean merge left uncommitted included. */
  | { status: 'interrupted' }
  | { status: 'conflict'; head: string | null; resolution?: ConflictLaunch }
  | {
      status: 'blocked';
      /** `abandoned`: the owner gave the merge up. It would come back at once if nothing held it. */
      kind: CopyUpdateBlock | 'abandoned';
      head: string | null;
      fingerprint: string | null;
      /** An interrupted update that found the copy busy: it is resumed afterwards. */
      interrupted?: true;
    };
/**
 * [SPEC-PL-7] What the screens say of the update that holds the next sub-task, read from `CopyUpdateHold` and from the
 * session that resolves the conflicts:
 * - `updating`: the target is being merged into the copy.
 * - `waiting`: goes on by itself, once what works in the copy is over or once the resolution session is launched.
 * - `resolving`: that session is at work.
 * - `owner`: the conflicts are its owner's turn: a question to answer, a resolution to read, or no session to do it.
 * - `blocked`: the update could not be made; `kind` says what lifts it.
 */
export interface CopyUpdateState {
  state: 'updating' | 'waiting' | 'resolving' | 'owner' | 'blocked';
  /** In words, without what the state of the copy adds to it. */
  reason: string;
  /** Of `blocked`, and of `waiting` when something works in the copy (`busy`). */
  kind?: CopyUpdateBlock | 'abandoned';
  /** The session that resolves the conflicts, while it can be opened. */
  sessionId?: string;
}
/**
 * [SPEC-PL-7] What Cerebro is doing now with the copy of a task, by itself or after a click: nothing is asked of the
 * owner meanwhile, whatever the state of the files says.
 * - `start`: the integration begins. `finish-update`: the merge that updates the copy is committed.
 * - `commit`: the automatic commit of the copy. `merge`: the copy goes into its target.
 * - `update`: the target is merged into the copy. `resolve`: the same, then the session that resolves the conflicts.
 * - `launch`: that session is being launched.
 */
export interface CopyRunWork {
  step: 'start' | 'finish-update' | 'commit' | 'merge' | 'update' | 'resolve' | 'launch';
  /** When the step began, in milliseconds. */
  since: number;
}
/** The open run of the task a copy was made for. */
export interface CopyTaskRun {
  id: string;
  status: 'launching' | 'active' | 'failed' | 'to-validate';
  /** Its owner asked to read it before it is integrated. */
  review: boolean;
  /** What the last attempt to integrate it answered, or what holds its next sub-task. */
  reason: string | null;
  /** What holds the next sub-task of an `active` run; absent when nothing does, and from an older machine. */
  update?: CopyUpdateState;
  /** Absent when Cerebro does nothing with the copy, and from an older machine. */
  work?: CopyRunWork;
}
/**
 * [SPEC-PL-7] A task whose copy waits for its target: finished and to be integrated (`to-validate`), or between two
 * sub-tasks, held by the update of its copy (`active`, with `run.update`). `copy`: null when it no longer exists.
 */
export interface PendingIntegration {
  taskId: string;
  projectId: string;
  title: string;
  run: CopyTaskRun;
  /** Milliseconds. */
  since: number;
  copy: WorktreeView | null;
}
export interface WorktreeView extends WorktreeRecord {
  /** Absent from an older machine. */
  integrationBlocks?: IntegrationBlock[];
  /** The open run of the task of the copy, if any; absent from an older machine. */
  taskRun?: CopyTaskRun | null;
  projectExists: boolean;
  session: { id: string; title: string; status: string } | null;
  primary: boolean;
  branch: string | null;
  head: string | null;
  dirty: number | null;
  files: string[];
  ignored: number | null;
  ignoredFiles: string[];
  /** Ignored entries with nothing to lose, deleted on removal instead of blocking it. */
  disposableIgnored: string[];
  ahead: number | null;
  behind: number | null;
  targetPath: string | null;
  targetHead: string | null;
  targets: { branch: string; path: string }[];
  integration: 'integrated' | 'pending' | 'unknown';
  /** Whether the copy's commits are in the target's upstream branch; null without upstream or before integration. */
  published: boolean | null;
  mergeInProgress: boolean;
  /** The Git operation left in the copy, a lock included; absent from an older machine. */
  gitOperation?: FolderOperation | null;
  activeSessions: { id: string; title: string; status: string }[];
  mergeBlockers: string[];
  removeBlockers: string[];
  fingerprint: string | null;
  error: string | null;
  operation: WorktreeOperation | null;
  changesSinceCreation: { count: number; files: string[]; inheritedCount: number; needsReviewCount: number } | null;
  /** Dirty files holding content copied from the project at creation, or not yet confirmed free of it (first 100). */
  startingContent: StartingContent[] | null;
  /** Number of files with uncommitted changes in the target worktree, when it is known. */
  targetDirty: number | null;
  /** Files that merging the copy's commits with the target would leave in conflict; null when not computed. */
  integrationConflicts: string[] | null;
  /** Limits of the conflict forecast, when it only approximates Git's merge. */
  integrationNote: string | null;
  /** Files still in conflict while a merge is in progress in the copy. */
  conflicts: string[];
  /** Files the merge in progress would commit with conflict markers still in them: in conflict, or already staged. */
  remainingMarkers: string[];
  /** Session launched to resolve the conflicts of the merge in progress, while it is still that merge. */
  /** `interrupted`: why it is idle although it never reported the end of its turn. */
  resolver: { sessionId: string; title: string; status: string; interrupted?: string } | null;
}
/** [SPEC-UI-8] A file a copy changes against its target branch: its commits and what it has not committed yet. */
export interface CopyFileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  /** Lines added and removed; null for a binary file or one too large to be counted. */
  added: number | null;
  removed: number | null;
  /** Part of the change is not committed: the file is modified in the folder, or Git does not track it yet. */
  uncommitted: boolean;
}
/** What a copy changes against the target branch (from their common ancestor), read-only, from the folder of the copy. */
export interface CopyChanges {
  /** Short name of the branch the copy is compared with. */
  target: string;
  /** Sorted by path, the first COPY_FILES_LIMIT files. */
  files: CopyFileChange[];
  /** Number of changed files, `files` cut or not. */
  count: number;
  /** Lines added and removed in the files listed. */
  added: number;
  removed: number;
}
/** The change of one file of a copy, as the hunks of a unified diff. */
export interface CopyDiff {
  path: string;
  binary: boolean;
  /** The patch was cut where it reached its size limit. */
  truncated: boolean;
  /** From the first `@@` line, without the header lines of Git; empty for a binary file. */
  patch: string;
}
export const COPY_FILES_LIMIT = 300;
/** A copy removed automatically: still listed so its branch and conversation can be found again. */
export interface CleanedWorktree {
  id: string;
  path: string;
  projectId: string | null;
  projectName: string;
  sessionId: string | null;
  sessionTitle: string | null;
  session: { id: string; title: string; status: string } | null;
  branch: string | null;
  removedAt: number;
}
/** Where the content copied from the project at creation can still be found. */
export type StartingOrigin =
  { kind: 'target-commit'; commit: string; subject: string } | { kind: 'target-worktree' } | { kind: 'snapshot' };
/** A dirty file of the copy that still holds content copied from the project at creation. */
export interface StartingContent {
  path: string;
  /**
   * inherited: unchanged since the copy; mixed: copied content edited since, by the conversation or someone else;
   * settled: edited since, and the copied content no longer appears in its uncommitted changes.
   */
  state: 'inherited' | 'mixed' | 'settled';
  /** null: this content now only exists in the copy. */
  origin: StartingOrigin | null;
  /** A mixed file whose starting content can be removed automatically, unless its recent changes overlap it. */
  separable: boolean;
}
/** What removing the starting content does to one file. */
export interface StartingContentStep {
  path: string;
  state: StartingContent['state'];
  origin: StartingOrigin | null;
  /**
   * restore: back to the copy's last commit; separate: keep only the changes made since the copy; settle: no starting
   * content left, the file becomes the conversation's work unchanged; keep: left for a manual review.
   */
  action: 'restore' | 'separate' | 'settle' | 'keep';
  reason: string | null;
  /** Changes left to commit for this file once the action is applied; for a kept file, its current changes. */
  diff: string;
  /** Content the plan was made with: a confirmation applies to this content only. */
  version: string | null;
}
export interface StartingContentPlan {
  /** The copy first receives the target's new commits, so the changes kept apply to its latest version. */
  targetUpdate: { branch: string; commits: number } | null;
  steps: StartingContentStep[];
}
/** Outcome of the removal of the starting content, with the copy as it now stands. */
export interface StartingContentDiscard {
  restored: string[];
  separated: string[];
  settled: string[];
  kept: StartingContentStep[];
  targetUpdate: StartingContentPlan['targetUpdate'];
  view: WorktreeView;
}
/** View of a copy with the token that confirms the merge or removal prepared on it. */
export interface PreparedWorktreeOperation {
  token: string;
  view: WorktreeView;
}
export interface WorktreeInventory {
  worktrees: WorktreeView[];
  /**
   * The branches open in a worktree of each repository, by common directory. The views of a listing carry no list of
   * their own on the wire (200 copies of one repository made it 200 lists of 200 entries, 4.6 MB): the parser gives
   * each view `targets` back, from here, without its own folder. Absent from older servers, whose views carry theirs.
   */
  repositories?: Record<string, WorktreeView['targets']>;
  cleaned: CleanedWorktree[];
  errors: string[];
}

const strings = array(string);

type SessionSummary = { id: string; title: string; status: string };
const sessionSummary = object<SessionSummary>({ id: string, title: string, status: string });

const origin: Schema<StartingOrigin> = variant<StartingOrigin, 'kind'>('kind', {
  'target-commit': object<Extract<StartingOrigin, { kind: 'target-commit' }>>({
    kind: literal('target-commit'),
    commit: string,
    subject: string,
  }),
  'target-worktree': object<Extract<StartingOrigin, { kind: 'target-worktree' }>>({ kind: literal('target-worktree') }),
  snapshot: object<Extract<StartingOrigin, { kind: 'snapshot' }>>({ kind: literal('snapshot') }),
});

const startingState = literal('inherited', 'mixed', 'settled');

export const copyUpdateSchema = object<CopyUpdateState>({
  state: literal('updating', 'waiting', 'resolving', 'owner', 'blocked'),
  reason: string,
  kind: optional(
    literal(
      'busy',
      'missing',
      'target',
      'starting-content',
      'copy-dirty',
      'operation',
      'unfinished',
      'git',
      'abandoned',
    ),
  ),
  sessionId: optional(string),
});

const taskRun = object<CopyTaskRun>({
  id: string,
  status: literal('launching', 'active', 'failed', 'to-validate'),
  review: boolean,
  reason: nullable(string),
  update: optional(copyUpdateSchema),
  work: optional(
    object<CopyRunWork>({
      step: literal('start', 'finish-update', 'commit', 'merge', 'update', 'resolve', 'launch'),
      since: number,
    }),
  ),
});

const folderOperation = object<FolderOperation>({
  kind: literal('merge', 'rebase', 'cherry-pick', 'revert', 'am', 'lock'),
  ready: boolean,
});

const worktreeView = object<WorktreeView>({
  integrationBlocks: optional(
    array(
      object<IntegrationBlock>({
        kind: literal(...INTEGRATION_BLOCK_KINDS),
        text: string,
        files: optional(strings),
        count: optional(number),
        session: optional(sessionSummary),
        place: optional(literal('copy', 'project')),
        commit: optional(boolean),
        operation: optional(folderOperation),
      }),
    ),
  ),
  taskRun: optional(nullable(taskRun)),
  id: string,
  commonDir: string,
  path: string,
  source: string,
  projectId: nullable(string),
  projectName: string,
  sessionId: nullable(string),
  sessionTitle: nullable(string),
  managed: boolean,
  expectedBranch: nullable(string),
  targetBranch: nullable(string),
  sharedIgnored: optional(strings),
  taskId: optional(string),
  createdAt: number,
  removedAt: nullable(number),
  commitSettings: optional(commitSettingsSchema),
  autoCleanup: optional(
    object<AutomaticCleanup>({ status: literal('removed', 'kept', 'failed'), at: number, reasons: strings }),
  ),
  historyDeletedAt: optional(number),
  conflictResolution: optional(object<ConflictResolution>({ sessionId: string, mergeHead: string, startedAt: number })),
  projectExists: boolean,
  session: nullable(sessionSummary),
  primary: boolean,
  branch: nullable(string),
  head: nullable(string),
  dirty: nullable(number),
  files: strings,
  ignored: nullable(number),
  ignoredFiles: strings,
  disposableIgnored: strings,
  ahead: nullable(number),
  behind: nullable(number),
  targetPath: nullable(string),
  targetHead: nullable(string),
  targets: array(object<WorktreeView['targets'][number]>({ branch: string, path: string })),
  integration: literal('integrated', 'pending', 'unknown'),
  published: nullable(boolean),
  mergeInProgress: boolean,
  gitOperation: optional(nullable(folderOperation)),
  activeSessions: array(sessionSummary),
  mergeBlockers: strings,
  removeBlockers: strings,
  fingerprint: nullable(string),
  error: nullable(string),
  operation: nullable(
    object<WorktreeOperation>({
      id: string,
      worktreeId: string,
      kind: literal('merge', 'remove'),
      status: literal('running', 'succeeded', 'failed', 'interrupted'),
      targetBranch: nullable(string),
      sourceHead: nullable(string),
      targetHead: nullable(string),
      resultHead: nullable(string),
      output: string,
      error: nullable(string),
      startedAt: number,
      finishedAt: nullable(number),
      automatic: optional(boolean),
    }),
  ),
  changesSinceCreation: nullable(
    object<NonNullable<WorktreeView['changesSinceCreation']>>({
      count: number,
      files: strings,
      inheritedCount: number,
      needsReviewCount: number,
    }),
  ),
  startingContent: nullable(
    array(
      object<StartingContent>({ path: string, state: startingState, origin: nullable(origin), separable: boolean }),
    ),
  ),
  targetDirty: nullable(number),
  integrationConflicts: nullable(strings),
  integrationNote: nullable(string),
  conflicts: strings,
  remainingMarkers: strings,
  resolver: nullable(
    object<NonNullable<WorktreeView['resolver']>>({
      sessionId: string,
      title: string,
      status: string,
      interrupted: optional(string),
    }),
  ),
});

export const parseWorktreeView = parser(worktreeView);
/** `GET /api/integrations`. */
export const parsePendingIntegrations = parser(
  object<{ integrations: PendingIntegration[] }>({
    integrations: array(
      object<PendingIntegration>({
        taskId: string,
        projectId: string,
        title: string,
        run: taskRun,
        since: number,
        copy: nullable(worktreeView),
      }),
    ),
  }),
);

export const parseCopyChanges = parser(
  object<CopyChanges>({
    target: string,
    files: array(
      object<CopyFileChange>({
        path: string,
        status: literal('added', 'modified', 'deleted'),
        added: nullable(number),
        removed: nullable(number),
        uncommitted: boolean,
      }),
    ),
    count: number,
    added: number,
    removed: number,
  }),
);
export const parseCopyDiff = parser(
  object<CopyDiff>({ path: string, binary: boolean, truncated: boolean, patch: string }),
);

const step = object<StartingContentStep>({
  path: string,
  state: startingState,
  origin: nullable(origin),
  action: literal('restore', 'separate', 'settle', 'keep'),
  reason: nullable(string),
  diff: string,
  version: nullable(string),
});

const targetUpdate = nullable(
  object<NonNullable<StartingContentPlan['targetUpdate']>>({ branch: string, commits: number }),
);

const parseInventoryOnTheWire = parser(
  object<WorktreeInventory>({
    worktrees: array(worktreeView),
    repositories: optional(record(array(object<WorktreeView['targets'][number]>({ branch: string, path: string })))),
    cleaned: array(
      object<CleanedWorktree>({
        id: string,
        path: string,
        projectId: nullable(string),
        projectName: string,
        sessionId: nullable(string),
        sessionTitle: nullable(string),
        session: nullable(sessionSummary),
        branch: nullable(string),
        removedAt: number,
      }),
    ),
    errors: strings,
  }),
);
/** The inventory as the page uses it: every view has its `targets`, from the list of its repository. */
export const parseWorktreeInventory: Parser<WorktreeInventory> = (value) => {
  const wire = parseInventoryOnTheWire(value);
  const repositories = wire?.repositories;
  if (wire === null || repositories === undefined) return wire;
  return {
    ...wire,
    worktrees: wire.worktrees.map((view) => {
      const shared = repositories[view.commonDir];
      return view.targets.length > 0 || shared === undefined
        ? view
        : { ...view, targets: shared.filter((target) => target.path !== view.path) };
    }),
  };
};
/** The inventory as it goes on the wire or into storage: the `targets` of its views, which `repositories` holds, left out. */
export function withoutSharedTargets(inventory: WorktreeInventory): WorktreeInventory {
  const repositories = inventory.repositories;
  if (repositories === undefined) return inventory;
  return {
    ...inventory,
    worktrees: inventory.worktrees.map((view) =>
      repositories[view.commonDir] === undefined ? view : { ...view, targets: [] },
    ),
  };
}
export const parseStartingContentPlan = parser(object<StartingContentPlan>({ targetUpdate, steps: array(step) }));
export const parseStartingContentDiscard = parser(
  object<StartingContentDiscard>({
    restored: strings,
    separated: strings,
    settled: strings,
    kept: array(step),
    targetUpdate,
    view: worktreeView,
  }),
);
export const parsePreparedWorktreeOperation = parser(
  object<PreparedWorktreeOperation>({ token: string, view: worktreeView }),
);

/**
 * A declared regenerable path in its canonical form (`web/dist`), or null when it could leave the copy or designate
 * Git's own data: absolute, `.`/`..` segments, `.git`.
 */
export function normalizeRegenerablePath(raw: string): string | null {
  const segments = raw
    .trim()
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '')
    .split(/\/+/);
  if (raw.includes('\0') || raw.includes('\\') || raw.trim().startsWith('/')) return null;
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..' || segment === '.git'))
    return null;
  return segments.join('/');
}
