import { basename } from 'node:path';
import type { Catalog } from './catalog.ts';
import { conflictResolutionPrompt } from './conflict-resolution.ts';
import type { CerebroDatabase } from './db.ts';
import type { SessionManager } from './sessions.ts';
import { TaskRunStore } from './task-runs.ts';
import type { WorktreeManager } from './worktrees.ts';
import { normalizeMode, type Session, type Task } from '../shared/types.ts';
import type { CopyRunWork } from '../shared/worktrees.ts';

/** Why no resolution session was launched: `statusCode` is the HTTP code the route answers with. */
export class ConflictSessionError extends Error {
  readonly statusCode: number;
  /** These conflicts already have a session at work, or one being launched. */
  readonly taken: boolean;
  /** That session, once it exists. */
  readonly sessionId: string | null;
  constructor(statusCode: number, message: string, taken = false, sessionId: string | null = null) {
    super(message);
    this.statusCode = statusCode;
    this.taken = taken;
    this.sessionId = sessionId;
  }
}

/**
 * The sessions « Conflits · … », which resolve in a copy the merge of its target left in conflict: launched by
 * « Résoudre avec l'IA », and by the scheduler between two sub-tasks ([SPEC-PL-7]). One at a time per copy.
 */
export class ConflictSessions {
  private readonly db: CerebroDatabase;
  private readonly catalog: Pick<Catalog, 'ready' | 'parseTuning'>;
  private readonly sessions: Pick<SessionManager, 'create'>;
  private readonly worktrees: WorktreeManager;
  /** The copies a session is being launched for, and since when. */
  private readonly launching = new Map<string, number>();

  constructor(
    db: CerebroDatabase,
    catalog: Pick<Catalog, 'ready' | 'parseTuning'>,
    sessions: Pick<SessionManager, 'create'>,
    worktrees: WorktreeManager,
  ) {
    this.db = db;
    this.catalog = catalog;
    this.sessions = sessions;
    this.worktrees = worktrees;
  }

  /** Throws a ConflictSessionError, or the WorktreeError of a copy that has no conflict to resolve. */
  async launch(copyId: string): Promise<Session> {
    if (this.launching.has(copyId))
      throw new ConflictSessionError(
        409,
        'Une session de résolution est déjà en cours de lancement pour cette copie.',
        true,
      );
    this.launching.set(copyId, Date.now());
    try {
      await this.catalog.ready();
      return await this.start(copyId);
    } finally {
      this.launching.delete(copyId);
    }
  }

  /** [SPEC-PL-7] The launch in progress for the conflicts of `copyId`, as the screens say it; null: none. */
  workOf(copyId: string): CopyRunWork | null {
    const since = this.launching.get(copyId);
    return since === undefined ? null : { step: 'launch', since };
  }

  private async start(copyId: string): Promise<Session> {
    const { db, worktrees } = this;
    const context = await worktrees.conflictResolution(copyId);
    const { view } = context;
    if (view.resolver && view.resolver.status !== 'exited')
      throw new ConflictSessionError(
        409,
        `La session « ${view.resolver.title} » résout déjà ces conflits.`,
        true,
        view.resolver.sessionId,
      );
    const project = view.projectId ? db.getProject(view.projectId) : null;
    if (!project)
      throw new ConflictSessionError(
        409,
        'Le projet de cette copie a été retiré : aucune session ne peut y être lancée.',
      );
    const settings = { ...project.resolutionSettings, mode: normalizeMode(project.resolutionSettings.mode) };
    const tuning = this.catalog.parseTuning(settings.agent, { ...settings });
    if (!tuning)
      throw new ConflictSessionError(
        400,
        'Le modèle ou l’effort de résolution n’est plus proposé par cet agent : modifiez-les dans « Réglages LLM ».',
      );
    const origin = view.sessionId ? db.getSession(view.sessionId) : null;
    const conversation = origin
      ? { title: origin.title, prompt: origin.prompt }
      : view.sessionTitle
        ? { title: view.sessionTitle, prompt: '' }
        : null;
    // Between two sub-tasks, no session is linked to the task: the copy knows which one it was made for.
    const linked =
      (view.taskId ? db.getTask(view.taskId) : null) ?? (origin ? this.latestTaskOf(project.id, origin.id) : undefined);
    const task = linked
      ? {
          title:
            linked.text
              .split('\n')
              .find((line) => line.trim())
              ?.trim() ?? '',
          text: linked.text,
        }
      : null;
    const run = view.taskId ? new TaskRunStore(db).open(view.taskId) : null;
    const betweenSubtasks = run?.status === 'active' && run.copyUpdate !== null;
    const prompt = conflictResolutionPrompt(context, conversation, task, betweenSubtasks);
    let session: Session;
    try {
      session = await this.sessions.create(
        project,
        { ...settings, ...tuning, prompt },
        {
          contextPath: view.path,
          title: `Conflits · ${conversation?.title ?? basename(view.path)}`.slice(0, 120),
          rememberDefaults: false,
          workspace: { mode: 'isolated', path: view.path },
          extensionIds: [],
        },
      );
    } catch (cause) {
      throw new ConflictSessionError(500, cause instanceof Error ? cause.message : 'Impossible de lancer la session');
    }
    worktrees.rememberResolver(copyId, session.id, context.mergeHead);
    return session;
  }

  /** The epic step the original conversation carried out, the most recently updated when it took several. */
  private latestTaskOf(projectId: string, sessionId: string): Task | undefined {
    return this.db
      .listTasks()
      .filter((task) => task.projectId === projectId && task.sessionId === sessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }
}
