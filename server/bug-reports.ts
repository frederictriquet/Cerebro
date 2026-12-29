import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import {
  bugReportMessage,
  parseBugReport,
  type BugReport,
  type BugReportResult,
  type BugReportTarget,
} from '../shared/bug-report.ts';
import type { Project, Session } from '../shared/types.ts';
import type { Catalog } from './catalog.ts';
import { ATTACHMENTS_DIR, ROOT } from './config.ts';
import { attachedImage } from './council-runner.ts';
import type { CerebroDatabase } from './db.ts';
import { parseSessionDefaults } from './route-context.ts';
import { typeIntoSession } from './session-input.ts';
import type { SessionManager } from './sessions.ts';
import { errorMessage } from './util.ts';
import { canonicalWorktreePath } from './worktree-gate.ts';

/** Key of the `settings` table: the session the reports go to. */
const SESSION_SETTING = 'bug_report_session';
/** Key of the `settings` table: the reports not delivered yet, oldest first. */
const PENDING_SETTING = 'bug_report_pending';
const SESSION_TITLE = 'Signalements de bug';
// Below the limit of a command argument (128 KiB on Linux): the message is the prompt of a launch.
const MAX_MESSAGE_BYTES = 100 * 1024;
// An agent that refuses its command line (conversation not found, unknown option) stops within this time.
const LAUNCH_CHECK_MS = 3_000;
// Erasing a draft emits no event: the reports that wait are looked at again at this pace.
const RETRY_MS = 5_000;

export class BugReportError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface BugReportOptions {
  /** Folder of the running server; the tests give another one. */
  root?: string;
  launchCheckMs?: number;
  retryMs?: number;
}

interface PendingReport extends BugReport {
  id: string;
  createdAt: number;
}

/** What an attempt did. `reportId`: the report that left, null when the session cannot take one now. */
interface Attempt {
  reportId: string | null;
  sessionId: string;
  session: BugReportResult['session'];
  resumeError: string | null;
}

const messageOf = (report: PendingReport): string => bugReportMessage(report, new Date(report.createdAt));

/**
 * [SPEC-BR-6] [SPEC-BR-7] [SPEC-BR-8] Hands the reports to the one correction session of the Cerebro project, one per
 * turn. A report is stored before anything else and leaves the queue once the agent has it.
 */
export class BugReports {
  private readonly db: CerebroDatabase;
  private readonly sessions: SessionManager;
  private readonly catalog: Catalog;
  private readonly root: string;
  private readonly launchCheckMs: number;
  private readonly retryMs: number;
  private pending: PendingReport[];
  /** Why the oldest report could not be delivered, null while it only waits for its turn. */
  private failure: string | null = null;
  /** No session could be opened: not tried again before the next report, the next start, or a session that is back. */
  private openFailed = false;
  private last: Promise<unknown> = Promise.resolve();
  private poked = false;
  private timer: NodeJS.Timeout | null = null;
  private unsubscribe: () => void = () => {};
  private endChecks: () => void = () => {};
  private readonly stopping = new Promise<void>((resolve) => {
    this.endChecks = resolve;
  });
  private stopped = false;

  constructor(db: CerebroDatabase, sessions: SessionManager, catalog: Catalog, options: BugReportOptions = {}) {
    this.db = db;
    this.sessions = sessions;
    this.catalog = catalog;
    this.root = options.root ?? ROOT;
    this.launchCheckMs = options.launchCheckMs ?? LAUNCH_CHECK_MS;
    this.retryMs = options.retryMs ?? RETRY_MS;
    this.pending = db.getSetting<PendingReport[]>(PENDING_SETTING) ?? [];
  }

  /** [SPEC-BR-11] Delivers what waited when the server stopped, then follows the session. */
  start(): void {
    this.unsubscribe = this.sessions.onEvent((event) => {
      if (event.type !== 'session' && event.type !== 'session-deleted') return;
      const id = event.type === 'session' ? event.session.id : event.id;
      if (this.pending.length > 0 && id === this.db.getSetting<string>(SESSION_SETTING)) this.poke();
    });
    this.timer = setInterval(() => this.poke(), this.retryMs);
    this.timer.unref();
    this.poke();
  }

  /** Waits for the delivery in progress: its report must leave the queue, or the next start would send it again. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.unsubscribe();
    this.endChecks();
    await this.last;
  }

  target(): BugReportTarget {
    const project = this.project();
    const waiting = this.pending.length;
    const queue = { waiting, deliveryError: waiting === 0 ? null : this.failure };
    if (project === null) return { project: null, error: this.noProject(), sessionId: null, ...queue };
    return {
      project: { id: project.id, name: project.name },
      error: null,
      sessionId: this.knownSession(project)?.id ?? null,
      ...queue,
    };
  }

  /** One report at a time: two sent together do not open two sessions. */
  submit(body: unknown): Promise<BugReportResult> {
    const result = this.last.then(() => this.receive(body));
    // The failure goes to the caller through `result`; the next report only waits for the end of this one.
    this.last = result.catch(() => {});
    return result;
  }

  /** [SPEC-BR-6] The project whose folder is the one of the running server, an active one first. */
  private project(): Project | null {
    const root = canonicalWorktreePath(this.root);
    const matching = this.db.listProjects().filter((project) => canonicalWorktreePath(project.path) === root);
    return matching.find((project) => !project.paused) ?? matching[0] ?? null;
  }

  private noProject(): string {
    return `Aucun projet Cerebro sur cette machine : le dossier du serveur (${resolve(this.root)}) n’est le dossier d’aucun projet.`;
  }

  private knownSession(project: Project): Session | null {
    const id = this.db.getSetting<string>(SESSION_SETTING);
    const session = id === null ? null : this.db.getSession(id);
    return session?.projectId === project.id ? session : null;
  }

  private async receive(body: unknown): Promise<BugReportResult> {
    const project = this.project();
    if (project === null) throw new BugReportError(409, this.noProject());
    const report: PendingReport = { id: randomUUID(), createdAt: Date.now(), ...this.checked(project, body) };
    if (Buffer.byteLength(messageOf(report)) > MAX_MESSAGE_BYTES)
      throw new BugReportError(400, `Rapport trop long : ${MAX_MESSAGE_BYTES / 1024} Kio au plus, images comprises`);

    const pending = [...this.pending, report];
    this.db.putSetting(PENDING_SETTING, pending);
    this.pending = pending;
    try {
      const { reportId, ...result } = await this.attempt(project);
      return { ...result, delivered: reportId === report.id };
    } catch (cause) {
      // The panel kept the draft: a second sending must not deliver this report twice.
      this.remove(report.id);
      throw cause;
    }
  }

  /** Looks at the queue after what is in progress; several calls meanwhile count for one. */
  private poke(): void {
    if (this.poked || this.stopped || this.pending.length === 0) return;
    this.poked = true;
    this.last = this.last
      .then(() => {
        this.poked = false;
        return this.deliverWaiting();
      })
      .catch((cause: unknown) => {
        this.failure = errorMessage(cause);
        console.error('[signalements] livraison impossible :', this.failure);
      });
  }

  private async deliverWaiting(): Promise<void> {
    if (this.stopped || this.pending.length === 0) return;
    const project = this.project();
    if (project === null) {
      this.failure = this.noProject();
      return;
    }
    const known = this.knownSession(project);
    const ended = known === null || known.status === 'exited';
    if (this.openFailed && ended) return;
    // No request waits for this outcome: the ended session carries the alert, [SPEC-BR-8].
    const alert = (reason: string): void => {
      if (known !== null && ended) this.sessions.alertAttention(known.id, reason);
    };
    try {
      const { resumeError } = await this.attempt(project);
      if (resumeError !== null) alert(`Signalement confié à une nouvelle session, reprise impossible : ${resumeError}`);
    } catch (cause) {
      alert(`Signalement de bug non livré : ${errorMessage(cause)}`);
      throw cause;
    }
  }

  /** Delivers the oldest report if the session can take it. Throws only when no session could be opened. */
  private async attempt(project: Project): Promise<Attempt> {
    const report = this.pending[0];
    if (report === undefined) throw new Error('aucun rapport en attente');
    const session = this.knownSession(project);
    if (session !== null && (session.status !== 'exited' || this.sessions.isHeld(session.id))) {
      const typed = this.ready(session) && (await this.type(session, messageOf(report)));
      if (typed) this.remove(report.id);
      return { reportId: typed ? report.id : null, sessionId: session.id, session: 'existing', resumeError: null };
    }
    let launched: Omit<Attempt, 'reportId'>;
    try {
      launched = await this.launch(project, session, messageOf(report));
    } catch (cause) {
      this.openFailed = true;
      this.failure = errorMessage(cause);
      throw cause;
    }
    this.openFailed = false;
    this.failure = null;
    this.remove(report.id);
    return { reportId: report.id, ...launched };
  }

  /** Memory first: should the write fail, this process does not send the report again. */
  private remove(id: string): void {
    this.pending = this.pending.filter((report) => report.id !== id);
    this.db.putSetting(PENDING_SETTING, this.pending);
  }

  private checked(project: Project, body: unknown): BugReport {
    const parsed = parseBugReport(body);
    if (!parsed.ok) throw new BugReportError(400, parsed.message);
    const { report } = parsed;
    const folder = join(ATTACHMENTS_DIR, `project-${project.id}`);
    const check = (name: string, path: string): string => {
      const problem = attachedImage(path, folder);
      if (problem !== null) throw new BugReportError(400, `${name} : ${problem}`);
      return resolve(path);
    };
    return {
      ...report,
      screenshot: report.screenshot === null ? null : check('Capture d’écran', report.screenshot),
      images: report.images.map(({ n, path }) => ({ n, path: check(`[Image #${n}]`, path) })),
    };
  }

  /** [SPEC-BR-8] At the prompt of the agent: never over a turn, an open dialog or a draft. */
  private ready(session: Session): boolean {
    const ready =
      session.status === 'idle' &&
      this.sessions.pendingQuestions(session.id) === null &&
      !this.sessions.hasDraft(session.id) &&
      !this.sessions.isHeld(session.id);
    if (!ready) this.failure = null;
    return ready;
  }

  private async type(session: Session, message: string): Promise<boolean> {
    const typed = await typeIntoSession(this.sessions, session.id, message);
    this.failure = typed ? null : `Rapport non envoyé : ${this.sessions.inputRefusal(session.id)}.`;
    return typed;
  }

  /** [SPEC-BR-7] The ended session is resumed with the report; a new one replaces it when it cannot be. */
  private async launch(project: Project, ended: Session | null, message: string): Promise<Omit<Attempt, 'reportId'>> {
    if (ended === null) return this.open(project, message, null);
    try {
      await this.started(await this.sessions.resume(ended.id, message));
    } catch (cause) {
      return this.open(project, message, errorMessage(cause));
    }
    return { sessionId: ended.id, session: 'resumed', resumeError: null };
  }

  /** [SPEC-BR-7] A new session with the settings of the project, remembered once it is known to run. */
  private async open(
    project: Project,
    message: string,
    resumeError: string | null,
  ): Promise<Omit<Attempt, 'reportId'>> {
    try {
      await this.catalog.ready();
      const defaults = parseSessionDefaults(this.catalog, project.sessionDefaults, { prompt: message });
      if (defaults === null) throw new Error('les réglages de session du projet ne sont plus proposés par cet agent');
      const session = await this.sessions.create(project, defaults, { title: SESSION_TITLE, rememberDefaults: false });
      await this.started(session);
      this.db.putSetting(SESSION_SETTING, session.id);
      return { sessionId: session.id, session: 'created', resumeError };
    } catch (cause) {
      const failure = `Session de correction non ouverte : ${errorMessage(cause)}`;
      throw new BugReportError(
        500,
        resumeError === null ? failure : `${failure} (reprise impossible : ${resumeError})`,
      );
    }
  }

  /** Cut short when the server stops. */
  private async checkDelay(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const elapsed = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.launchCheckMs);
    });
    await Promise.race([elapsed, this.stopping]);
    clearTimeout(timer);
  }

  /** The report left with the command line of the agent: it is lost when the agent stops at once. */
  private async started(launched: Session): Promise<void> {
    if (launched.status !== 'exited') await this.checkDelay();
    const session = this.db.getSession(launched.id);
    if (session === null) throw new Error('la session a été supprimée pendant son lancement');
    if (session.status === 'exited')
      throw new Error(
        `l’agent s’est arrêté aussitôt (code ${session.exitCode ?? 'inconnu'}), voir le terminal de la session « ${session.title} »`,
      );
  }
}
