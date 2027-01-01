import type { CommandRun, EpicRun } from '../shared/backlog.ts';
import { countOccurrences, nextOccurrence, previousOccurrence, type Recurrence } from '../shared/recurrence.ts';
import { DEFAULT_GUARDS, type ScheduledGuards, type ScheduledItem, type ScheduledRun } from '../shared/scheduled.ts';
import { isAtWork, type SchedulerSettings } from '../shared/scheduler.ts';
import { reportsEndOfTurn } from '../shared/sessions.ts';
import type { Agent, Project, Session, SessionDefaults, Task } from '../shared/types.ts';
import { itemLabel } from './agenda.ts';
import type { CerebroDatabase } from './db.ts';
import { ScheduledStore } from './scheduled-store.ts';
import type { SchedulerSettingsStore } from './scheduler-settings.ts';
import type { CreateSessionOptions } from './sessions.ts';
import type { TaskRunStore } from './task-runs.ts';
import { errorMessage } from './util.ts';

/** [SPEC-AG-5] An occurrence later than this is a catch-up: the machine was asleep or the server stopped. */
export const LATE_MS = 60_000;
/** [SPEC-AG-3] How long a run waits for the turn of a busy imposed session to end. */
export const BUSY_WAIT_MS = 30 * 60_000;
/** A long sleep leaves many occurrences: this many are written one by one, the others are counted in the oldest. */
export const MISSED_ROWS_MAX = 20;
const COUNT_CAP = 10_000;
const SUMMARY_MAX = 400;
/** The clocks of the runner and of what it started are the same clock; this absorbs the order of two reads. */
const MATCH_SLACK_MS = 1000;

export const SUSPENDED_REASON = 'Planificateur suspendu';
export const RESTART_REASON = 'Lancement interrompu par un redémarrage';
export const ABANDONED_REASON = 'Demande abandonnée : le serveur a redémarré';
export const CONFIRMED_REASON = 'Confirmée';

type ReadyItem = Extract<ScheduledItem, { problem: null }>;

/** What the runner reads of the runs it started, to tell how they ended. */
export type EpicRunInfo = Pick<EpicRun, 'startedAt' | 'status' | 'error'>;
export type CommandRunInfo = Pick<CommandRun, 'startedAt' | 'status' | 'exitCode' | 'error' | 'output'>;

export interface AgendaRunnerOptions {
  now: () => number;
  /** Opens a session: `SessionManager.create`. */
  createSession: (
    project: Project,
    overrides: Partial<SessionDefaults>,
    options: CreateSessionOptions,
  ) => Promise<Session>;
  /** Reopens a session that has exited: `SessionManager.resume`. */
  resume?: (sessionId: string) => Promise<unknown>;
  /** Types a line into a session (`typeIntoSession`). */
  type: (sessionId: string, text: string) => Promise<boolean>;
  /** Closes a session (`SessionManager.kill`). */
  kill: (sessionId: string) => boolean;
  /** The account a session of `agent` would run on and its load in percent; `wanted` undefined: the least loaded. */
  pickAccount: (agent: Agent, wanted: string | null | undefined) => Promise<{ account: string | null; load: number }>;
  /** Gives an epic to a session: `entrustEpic`. */
  entrust?: (epicId: string, sessionId: string) => Promise<unknown>;
  /** Starts the command of a command task: `CommandExecutor.start`. */
  startCommand?: (taskId: string) => Promise<unknown>;
  /** The runs of an epic and of a command task, newest or oldest first. */
  epicRuns?: (epicId: string) => EpicRunInfo[];
  commandRuns?: (taskId: string) => CommandRunInfo[];
  /** Tells the owner: a run that failed or did not start, or one that waits for a confirmation. */
  notify?: (text: string) => void;
  /** A run changed: the interface reads the agenda again. */
  onChange: () => void;
  log: (cause: unknown, message: string) => void;
}

/** What the queue says of a task the agenda planned: why it does not start, and whether it waits for a place. */
export type TaskStanding = { reason: string; place: boolean } | null;

/** [SPEC-PL-10] An epic given to a session, or a command task, that the agenda is about to start. */
export interface PlannedStart {
  itemId: string;
  kind: 'task' | 'epic';
  taskId: string | null;
  epicId: string | null;
  /** The hour it waits for. */
  at: number;
  /** Its run once the hour is reached and it still waits, with why; null before the hour. */
  waiting: { status: 'pending' | 'waiting-place'; reason: string | null } | null;
}

const NO_EARLIER = { times: [] as number[], more: 0, capped: false };

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

const guardOf = (item: ReadyItem, key: keyof ScheduledGuards): boolean => item.guards[key] ?? DEFAULT_GUARDS[key];

/** The last message of the turn that ended, when the agent gave one. */
const excerpt = (session: Session): string | null =>
  session.attentionDetail?.kind === 'turn' && session.attentionDetail.message !== ''
    ? clip(session.attentionDetail.message, SUMMARY_MAX)
    : null;

/** The last line of what a command wrote. */
function lastLine(output: string): string | null {
  const lines = output.split('\n').map((line) => line.trim());
  const found = lines.filter((line) => line !== '').at(-1);
  return found === undefined ? null : clip(found, SUMMARY_MAX);
}

/**
 * [SPEC-AG-2] [SPEC-AG-3] [SPEC-AG-5] [SPEC-AG-9] Runs the items of the agenda. Each pass of the scheduler looks at the
 * occurrences the recurrences gave since the last look, starts what is due (a template in a new or an imposed session,
 * an epic given to a session, a command), and follows what it started until it ends. Nothing it starts is held by the
 * caps once the owner asked for it with « Lancer maintenant » or a confirmation; everything else obeys the suspension
 * of the machine, which turns an occurrence that comes during it into « non lancée ». The tasks the agenda planned
 * start in the queue of the scheduler: their runs here only follow what the queue does.
 */
export class AgendaRunner {
  readonly store: ScheduledStore;
  private readonly db: CerebroDatabase;
  private readonly settings: SchedulerSettingsStore;
  private readonly taskRuns: TaskRunStore;
  private readonly options: AgendaRunnerOptions;

  constructor(
    db: CerebroDatabase,
    settings: SchedulerSettingsStore,
    taskRuns: TaskRunStore,
    options: AgendaRunnerOptions,
  ) {
    this.db = db;
    this.store = new ScheduledStore(db);
    this.settings = settings;
    this.taskRuns = taskRuns;
    this.options = options;
  }

  /**
   * Once at start-up: a launch that was under way when the server stopped failed, and is never started again. A
   * « Lancer maintenant » nobody had picked up is an old request: it starts nothing after a restart, whatever holds the
   * runs then (a gesture goes through a suspension, so nothing else would stop it).
   */
  recover(): void {
    let changed = false;
    for (const run of this.store.runsWithStatus('launching')) {
      const item = this.store.getItem(run.itemId);
      if (item !== null && item.problem === null) this.fail(run, item, RESTART_REASON);
      else this.store.updateRun(run.id, { status: 'failed', reason: RESTART_REASON, finishedAt: this.options.now() });
      changed = true;
    }
    for (const run of this.store.runsWithStatus('pending', 'waiting-place')) {
      if (run.originalDueAt !== null) continue;
      this.store.updateRun(run.id, { status: 'cancelled', reason: ABANDONED_REASON, finishedAt: this.options.now() });
      changed = true;
    }
    if (changed) this.options.onChange();
  }

  /** One pass: follows the runs that go, looks at what the recurrences gave, starts what is due. */
  async tick(): Promise<void> {
    const state = this.settings.read();
    const now = this.options.now();
    let changed = await this.follow(now);
    if (this.examine(now, state.settings)) changed = true;
    if (await this.start(now, state.settings)) changed = true;
    if (changed) this.options.onChange();
  }

  /** The owner confirmed a run that asked for it: it starts at the next pass. Null when it no longer waits. */
  confirm(runId: string): ScheduledRun | null {
    const run = this.store.getRun(runId);
    if (run === null || run.status !== 'waiting-confirm') return null;
    const confirmed = this.store.updateRun(run.id, { status: 'pending', reason: CONFIRMED_REASON });
    this.options.onChange();
    return confirmed;
  }

  // What the recurrences gave

  /**
   * [SPEC-AG-5] Writes a run for each item whose recurrence gave a time since the last one it looked at. Several times
   * of one item (the machine slept) make one run, the latest: the others are written « non lancée ».
   */
  private examine(now: number, settings: SchedulerSettings): boolean {
    let changed = false;
    for (const item of this.store.listItems()) {
      if (!item.enabled || item.problem !== null) continue;
      const floor = Math.max(item.updatedAt, this.store.lastOccurrence(item.id) ?? -Infinity);
      const first = nextOccurrence(item.recurrence, floor);
      if (first === null || first > now) continue;
      const latest = previousOccurrence(item.recurrence, now, floor) ?? first;
      const held = settings.suspended && !this.startsInTheQueue(item);
      const earlier = latest > first ? this.earlier(item.recurrence, floor, latest) : NO_EARLIER;
      earlier.times.forEach((time, index) => {
        const more =
          index === earlier.times.length - 1 && earlier.more > 0
            ? ` (${earlier.more}${earlier.capped ? ' ou plus' : ''} autres avant celle-ci)`
            : '';
        this.store.insertRun({
          itemId: item.id,
          dueAt: time,
          originalDueAt: time,
          status: 'missed',
          reason: `${held ? SUSPENDED_REASON : 'Machine en veille : seule la dernière occurrence est rattrapée'}${more}`,
          finishedAt: now,
        });
      });
      this.store.insertRun(
        held
          ? {
              itemId: item.id,
              dueAt: latest,
              originalDueAt: latest,
              status: 'missed',
              reason: SUSPENDED_REASON,
              finishedAt: now,
            }
          : { itemId: item.id, dueAt: latest, originalDueAt: latest, status: 'pending' },
      );
      changed = true;
    }
    return changed;
  }

  /** The occurrences before `latest` and after `floor`, newest first, up to `MISSED_ROWS_MAX`, and how many more there are. */
  private earlier(recurrence: Recurrence, floor: number, latest: number): typeof NO_EARLIER {
    const times: number[] = [];
    for (let before = latest; times.length < MISSED_ROWS_MAX;) {
      const previous = previousOccurrence(recurrence, before - 1, floor);
      if (previous === null) break;
      times.push(previous);
      before = previous;
    }
    if (times.length < MISSED_ROWS_MAX) return { times, more: 0, capped: false };
    const rest = countOccurrences(recurrence, floor, times[times.length - 1]! - 1, COUNT_CAP);
    return { times, more: rest.count, capped: rest.capped };
  }

  // Starting what is due

  private async start(now: number, settings: SchedulerSettings): Promise<boolean> {
    const due = this.store.dueRuns(now);
    if (due.length === 0) return false;
    let changed = false;
    const places = { atWork: this.db.listSessions().filter((session) => isAtWork(session.status)).length };
    for (const run of due) {
      const item = this.store.getItem(run.itemId);
      if (item === null || !item.enabled || item.problem !== null || this.startsInTheQueue(item)) continue;
      try {
        if (await this.startRun(run, item, now, settings, places)) changed = true;
      } catch (cause) {
        this.options.log(cause, 'Agenda : exécution interrompue.');
        this.fail(run, item, errorMessage(cause));
        changed = true;
      }
    }
    return changed;
  }

  private async startRun(
    run: ScheduledRun,
    item: ReadyItem,
    now: number,
    settings: SchedulerSettings,
    places: { atWork: number },
  ): Promise<boolean> {
    // « Lancer maintenant » is a gesture of the owner: no hour, no suspension, no cap, no quota.
    const manual = run.originalDueAt === null;
    // The first look at a run: one that waited for a place or a session was looked at already.
    const first = run.status === 'pending' && run.reason === null;
    if (!manual && settings.suspended) return first ? this.miss(run, item, SUSPENDED_REASON, true) : false;
    if (first && !manual) {
      const late = now - run.dueAt;
      if (late > LATE_MS) {
        if (!guardOf(item, 'catchUp')) return this.miss(run, item, 'Machine en veille : le rattrapage est décoché');
        if (late > settings.catchUpHours * 3_600_000)
          return this.miss(run, item, `Machine en veille depuis plus de ${settings.catchUpHours} h`);
      }
      if (guardOf(item, 'confirmBefore')) {
        this.store.updateRun(run.id, { status: 'waiting-confirm', reason: 'Attend une confirmation' });
        this.tell(item, 'attend une confirmation avant de se lancer');
        return true;
      }
    }
    if (item.kind === 'epic') return this.beginEpic(run, item, now, settings, places, manual);
    if (item.kind === 'task') return this.beginCommand(run, item);
    if (item.execution.type === 'new-session') return this.beginNew(run, item, settings, places, manual);
    return this.beginImposed(run, item, now, settings, places, manual);
  }

  /** A task the agenda planned starts in the queue of the scheduler, unless it is a command task. */
  private startsInTheQueue(item: ReadyItem): boolean {
    return item.kind === 'task' && !this.isCommandTask(item);
  }

  private isCommandTask(item: ReadyItem): boolean {
    if (item.kind !== 'task' || item.taskId === null) return false;
    return this.db.getTask(item.taskId)?.execution.type === 'command';
  }

  /** Why a run takes no place now: the caps of the machine and of the project, null when there is one. */
  private noPlace(project: Project | null, settings: SchedulerSettings, places: { atWork: number }): string | null {
    if (places.atWork >= settings.maxSessions)
      return `Plafond de sessions atteint (${places.atWork}/${settings.maxSessions})`;
    if (project === null) return null;
    const going = this.store.runsGoingInProject(project.id) + this.taskRunsGoing(project.id);
    return going >= project.planningSettings.parallel
      ? `Plafond du projet atteint (${going}/${project.planningSettings.parallel})`
      : null;
  }

  private taskRunsGoing(projectId: string): number {
    return this.taskRuns
      .listOpen()
      .filter(
        (run) =>
          (run.status === 'launching' || run.status === 'active') &&
          this.db.getTask(run.taskId)?.projectId === projectId,
      ).length;
  }

  /** [SPEC-AG-3] « Nouvelle session à chaque fois ». */
  private async beginNew(
    run: ScheduledRun,
    item: ReadyItem,
    settings: SchedulerSettings,
    places: { atWork: number },
    manual: boolean,
  ): Promise<boolean> {
    if (item.execution.type !== 'new-session') return false;
    const project = item.projectId === null ? null : this.db.getProject(item.projectId);
    if (project === null)
      return this.fail(
        run,
        item,
        item.projectId === null
          ? 'Ce modèle n’a pas de projet : une nouvelle session s’ouvre dans un projet'
          : 'Projet introuvable',
      );
    return this.open(run, item, project, item.execution, item.instructions, settings, places, manual);
  }

  /**
   * Opens the session of a run: a place first, then an account under the quota. `execution` carries what the template
   * asks for (agent, model, effort, account); the settings of the project fill the rest.
   */
  private async open(
    run: ScheduledRun,
    item: ReadyItem,
    project: Project,
    execution: { agent?: Agent; model?: string | null; effort?: SessionDefaults['effort']; account?: string | null },
    prompt: string,
    settings: SchedulerSettings,
    places: { atWork: number },
    manual: boolean,
  ): Promise<boolean> {
    if (!manual) {
      const hold = this.noPlace(project, settings, places);
      if (hold !== null) return this.waitForPlace(run, hold);
    }
    const agent = execution.agent ?? project.sessionDefaults.agent;
    const picked = await this.options.pickAccount(agent, execution.account);
    if (!manual && picked.load >= settings.quotaPercent)
      return this.miss(run, item, this.quotaReason(agent, picked, settings));
    const startedAt = this.options.now();
    this.store.updateRun(run.id, { status: 'launching', reason: null, startedAt });
    const overrides: Partial<SessionDefaults> = {
      prompt,
      agent,
      ...(execution.model === undefined ? {} : { model: execution.model }),
      ...(execution.effort === undefined ? {} : { effort: execution.effort }),
    };
    const options: CreateSessionOptions = {
      rememberDefaults: false,
      title: item.kind === 'template' ? item.title : itemLabel(this.db, item),
      ...(agent === 'claude' ? { claudeAccount: picked.account } : {}),
    };
    try {
      const session = await this.options.createSession(project, overrides, options);
      this.store.updateRun(run.id, { status: 'running', sessionId: session.id, reason: null });
      places.atWork++;
      return true;
    } catch (cause) {
      return this.fail(run, item, errorMessage(cause));
    }
  }

  private quotaReason(
    agent: Agent,
    picked: { account: string | null; load: number },
    settings: SchedulerSettings,
  ): string {
    const who = picked.account === null || agent !== 'claude' ? agent : `${agent} ${picked.account}`;
    return `Quota : ${who} à ${Math.round(picked.load)} %, plafond ${settings.quotaPercent} %`;
  }

  /** [SPEC-AG-3] « Session imposée » : the run is typed into the session, whatever state it is in. */
  private async beginImposed(
    run: ScheduledRun,
    item: ReadyItem,
    now: number,
    settings: SchedulerSettings,
    places: { atWork: number },
    manual: boolean,
  ): Promise<boolean> {
    if (item.execution.type !== 'imposed-session') return false;
    const project = item.projectId === null ? null : this.db.getProject(item.projectId);
    const session = this.db.getSession(item.execution.sessionId);
    if (session === null)
      return this.replace(run, item, project, 'la session imposée a été supprimée', settings, places, manual);
    const outcome = this.sessionBusy(run, item, session, now);
    if (outcome !== null) return outcome;
    if (!manual) {
      const picked = await this.options.pickAccount(
        session.agent,
        session.agent === 'claude' ? session.claudeAccount : undefined,
      );
      if (picked.load >= settings.quotaPercent) {
        const why = this.quotaReason(session.agent, picked, settings);
        return guardOf(item, 'newSessionOverQuota')
          ? this.replace(run, item, project, `la session imposée est au plafond (${why})`, settings, places, manual)
          : this.miss(run, item, why);
      }
    }
    if (session.status === 'exited') {
      if (this.options.resume === undefined)
        return this.replace(run, item, project, 'cette machine ne reprend pas les sessions', settings, places, manual);
      try {
        await this.options.resume(session.id);
      } catch (cause) {
        return this.replace(
          run,
          item,
          project,
          `la reprise de la session est impossible : ${errorMessage(cause)}`,
          settings,
          places,
          manual,
        );
      }
      // The reopened session is not at its prompt yet: the text is typed when its first turn is over.
      return this.hold(run, item, 'Session reprise : attend son invite', now);
    }
    const startedAt = this.options.now();
    this.store.updateRun(run.id, { status: 'launching', reason: null, startedAt });
    if (!(await this.options.type(session.id, item.instructions)))
      return this.fail(run, item, 'Le texte n’a pas pu être tapé dans la session');
    this.store.updateRun(run.id, { status: 'running', sessionId: session.id });
    places.atWork++;
    return true;
  }

  /**
   * [SPEC-AG-3] What the state of an imposed session says about a run: null when the text can be typed now, else the
   * outcome of the look (the run is held for the end of the turn, or not run).
   */
  private sessionBusy(run: ScheduledRun, item: ReadyItem, session: Session, now: number): boolean | null {
    if (session.status === 'waiting')
      return this.miss(run, item, 'Session imposée en attente d’une réponse : rien n’a été envoyé');
    if (isAtWork(session.status)) return this.hold(run, item, 'Attend la fin du tour de la session imposée', now);
    if (guardOf(item, 'oneAtATime') && this.store.sessionHasRun(session.id))
      return this.hold(run, item, 'Une exécution est déjà en cours dans cette session', now);
    return null;
  }

  /** A run that waits for a session to be free: for 30 minutes at most, then it is not run. */
  private hold(run: ScheduledRun, item: ReadyItem, reason: string, now: number): boolean {
    if (now - run.dueAt > BUSY_WAIT_MS) return this.miss(run, item, `${reason} depuis plus de 30 min`);
    if (run.status === 'pending' && run.reason === reason) return false;
    this.store.updateRun(run.id, { status: 'pending', reason });
    return true;
  }

  /** A session that is gone, or that cannot take the run: a new one opens with the settings of the project, and the owner is told. */
  private async replace(
    run: ScheduledRun,
    item: ReadyItem,
    project: Project | null,
    why: string,
    settings: SchedulerSettings,
    places: { atWork: number },
    manual: boolean,
  ): Promise<boolean> {
    if (project === null)
      return this.fail(
        run,
        item,
        `Aucune session ne peut recevoir l’exécution (${why}) et le modèle n’a pas de projet`,
      );
    this.tell(item, `s’exécute dans une nouvelle session : ${why}`);
    return this.open(run, item, project, {}, item.instructions, settings, places, manual);
  }

  /**
   * [SPEC-PL-8] An epic given to a session at an hour: it takes a place like any other run. The imposed session is
   * handled as for a template ([SPEC-AG-3]): an `exited` one is resumed, the epic being entrusted once it is back at
   * its prompt; one that is deleted, or cannot be resumed, is replaced by a new session with the settings of the project
   * (kept in `run.sessionId` until the epic is entrusted to it), and the owner is told ([SPEC-AG-11]).
   */
  private async beginEpic(
    run: ScheduledRun,
    item: ReadyItem,
    now: number,
    settings: SchedulerSettings,
    places: { atWork: number },
    manual: boolean,
  ): Promise<boolean> {
    if (item.execution.type !== 'imposed-session' || item.epicId === null) return false;
    // The session opened in place of the imposed one by an earlier pass, when there is one: it is not replaced again.
    const replacement = run.sessionId !== null;
    const session = this.db.getSession(replacement ? run.sessionId! : item.execution.sessionId);
    // A new session that is deleted in turn clears `run.sessionId` (ON DELETE SET NULL): another one opens.
    if (session === null)
      return this.replaceForEpic(run, item, 'la session imposée a été supprimée', now, settings, places, manual);
    const outcome = this.sessionBusy(run, item, session, now);
    if (outcome !== null) return outcome;
    if (!manual) {
      const hold = this.noPlace(null, settings, places);
      if (hold !== null) return this.waitForPlace(run, hold);
      const picked = await this.options.pickAccount(
        session.agent,
        session.agent === 'claude' ? session.claudeAccount : undefined,
      );
      if (picked.load >= settings.quotaPercent)
        return this.miss(run, item, this.quotaReason(session.agent, picked, settings));
    }
    if (session.status === 'exited') {
      const why =
        this.options.resume === undefined
          ? 'cette machine ne reprend pas les sessions'
          : await this.resumeFailure(session.id);
      if (why !== null)
        return replacement
          ? this.fail(run, item, `La nouvelle session de l’epic ne peut pas être reprise : ${why}`)
          : this.replaceForEpic(run, item, why, now, settings, places, manual);
      return this.hold(run, item, 'Session reprise : attend son invite', now);
    }
    if (this.options.entrust === undefined)
      return this.fail(run, item, 'Cette machine ne confie pas d’epic à une session');
    this.store.updateRun(run.id, { status: 'launching', reason: null, startedAt: this.options.now() });
    await this.options.entrust(item.epicId, session.id);
    this.store.updateRun(run.id, { status: 'running', sessionId: session.id });
    places.atWork++;
    return true;
  }

  /** Resumes `sessionId`: null when it is back, why not otherwise. */
  private async resumeFailure(sessionId: string): Promise<string | null> {
    try {
      await this.options.resume!(sessionId);
      return null;
    } catch (cause) {
      return `la reprise de la session est impossible : ${errorMessage(cause)}`;
    }
  }

  /**
   * A session for an epic whose imposed session is gone: a new one opens with the settings of the project of the epic,
   * on the account under the quota, and the epic is entrusted to it on a later pass, once it is at its prompt.
   */
  private async replaceForEpic(
    run: ScheduledRun,
    item: ReadyItem,
    why: string,
    now: number,
    settings: SchedulerSettings,
    places: { atWork: number },
    manual: boolean,
  ): Promise<boolean> {
    const epic = item.epicId === null ? null : this.db.getEpic(item.epicId);
    const project = epic === null ? null : this.db.getProject(epic.projectId);
    if (project === null)
      return this.fail(run, item, `Aucune session ne peut recevoir l’epic (${why}) et son projet est introuvable`);
    if (!manual) {
      const hold = this.noPlace(project, settings, places);
      if (hold !== null) return this.waitForPlace(run, hold);
    }
    const agent = project.sessionDefaults.agent;
    const picked = await this.options.pickAccount(agent, undefined);
    if (!manual && picked.load >= settings.quotaPercent)
      return this.miss(run, item, this.quotaReason(agent, picked, settings));
    let sessionId: string;
    try {
      const session = await this.options.createSession(
        project,
        { prompt: '', agent },
        {
          rememberDefaults: false,
          title: itemLabel(this.db, item),
          ...(agent === 'claude' ? { claudeAccount: picked.account } : {}),
        },
      );
      sessionId = session.id;
    } catch (cause) {
      return this.fail(run, item, errorMessage(cause));
    }
    places.atWork++;
    this.tell(item, `s’exécute dans une nouvelle session : ${why}`);
    // The epic goes to it once it is at its prompt: the run keeps the session and waits for it like a resumed one.
    this.store.updateRun(run.id, { status: 'pending', reason: 'Nouvelle session : attend son invite', sessionId });
    return true;
  }

  /** [SPEC-AG-2] A command task starts its command at the hour, with no session and no place. */
  private async beginCommand(run: ScheduledRun, item: ReadyItem): Promise<boolean> {
    if (item.taskId === null) return false;
    if (this.options.startCommand === undefined) return this.fail(run, item, 'Cette machine ne lance pas de commande');
    this.store.updateRun(run.id, { status: 'launching', reason: null, startedAt: this.options.now() });
    await this.options.startCommand(item.taskId);
    this.store.updateRun(run.id, { status: 'running' });
    return true;
  }

  private waitForPlace(run: ScheduledRun, reason: string): boolean {
    if (run.status === 'waiting-place' && run.reason === reason) return false;
    this.store.updateRun(run.id, { status: 'waiting-place', reason });
    return true;
  }

  // Following what started

  private async follow(now: number): Promise<boolean> {
    let changed = false;
    for (const run of this.store.runsWithStatus('running', 'waiting-confirm')) {
      const item = this.store.getItem(run.itemId);
      if (item === null || item.problem !== null) continue;
      try {
        if (run.status === 'waiting-confirm' ? this.expire(run, item, now) : this.followRun(run, item, now))
          changed = true;
      } catch (cause) {
        this.options.log(cause, 'Agenda : suivi d’une exécution interrompu.');
        this.fail(run, item, errorMessage(cause));
        changed = true;
      }
    }
    return changed;
  }

  /** [SPEC-AG-3] A confirmation is waited for until the next occurrence of the item, no longer. */
  private expire(run: ScheduledRun, item: ReadyItem, now: number): boolean {
    const next = nextOccurrence(item.recurrence, run.originalDueAt ?? run.dueAt);
    return next !== null && now >= next ? this.miss(run, item, 'Non confirmée avant l’occurrence suivante') : false;
  }

  private followRun(run: ScheduledRun, item: ReadyItem, now: number): boolean {
    if (item.kind === 'epic') return this.followEpic(run, item);
    if (item.kind === 'task') return this.isCommandTask(item) ? this.followCommand(run, item) : false;
    return this.followSession(run, item, now);
  }

  /** A run in a session ends with the turn it asked for, or with the session. */
  private followSession(run: ScheduledRun, item: ReadyItem, now: number): boolean {
    const session = run.sessionId === null ? null : this.db.getSession(run.sessionId);
    if (session === null) return this.fail(run, item, 'La session de l’exécution a disparu');
    const limit = item.maxMinutes;
    if (limit !== null && run.startedAt !== null && now - run.startedAt >= limit * 60_000) {
      // [SPEC-AG-2] The session a run opened is stopped; an imposed session belongs to the owner and is only noted.
      const own = item.execution.type !== 'imposed-session' || session.id !== item.execution.sessionId;
      if (own) this.options.kill(session.id);
      return this.fail(
        run,
        item,
        `Durée maximale dépassée (${limit} min)${own ? ' : session arrêtée' : ' : la session imposée n’est pas arrêtée'}`,
        excerpt(session),
      );
    }
    if (session.status === 'exited')
      return session.exitCode === 0
        ? this.succeed(run, excerpt(session))
        : this.fail(
            run,
            item,
            session.exitCode === null
              ? 'Session fermée avant la fin du tour'
              : `Session sortie avec le code ${session.exitCode}`,
            excerpt(session),
          );
    // The turn is over once its agent reported it, after what the session was sent: a quiet screen proves nothing.
    if (reportsEndOfTurn(session) && run.startedAt !== null && session.updatedAt > run.startedAt)
      return this.succeed(run, excerpt(session));
    return false;
  }

  /** An epic given to a session ends with the run of the epic that began with it. */
  private followEpic(run: ScheduledRun, item: ReadyItem): boolean {
    if (item.epicId === null || run.startedAt === null) return false;
    const mine = this.firstSince(this.options.epicRuns?.(item.epicId) ?? [], run.startedAt);
    if (mine === undefined) return this.fail(run, item, 'L’exécution de l’epic a disparu');
    if (mine.status === 'running' || mine.status === 'waiting-validation' || mine.status === 'blocked') return false;
    return mine.status === 'succeeded'
      ? this.succeed(run, null)
      : this.fail(run, item, mine.error ?? 'L’exécution de l’epic s’est arrêtée avant la fin');
  }

  private followCommand(run: ScheduledRun, item: ReadyItem): boolean {
    if (item.taskId === null || run.startedAt === null) return false;
    const mine = this.firstSince(this.options.commandRuns?.(item.taskId) ?? [], run.startedAt);
    if (mine === undefined) return this.fail(run, item, 'L’exécution de la commande a disparu');
    if (mine.status === 'running') return false;
    if (mine.status === 'succeeded') return this.succeed(run, lastLine(mine.output));
    const code = mine.exitCode === null ? '' : ` (code ${mine.exitCode})`;
    return this.fail(run, item, mine.error ?? `Commande ${mine.status}${code}`, lastLine(mine.output));
  }

  /** The earliest of `runs` that began at or after `since`: the one this run started. */
  private firstSince<T extends { startedAt: number }>(runs: T[], since: number): T | undefined {
    return runs
      .filter((candidate) => candidate.startedAt >= since - MATCH_SLACK_MS)
      .sort((a, b) => a.startedAt - b.startedAt)[0];
  }

  // The tasks the queue starts

  /**
   * [SPEC-PL-6] The hour posed on each task the queue starts: until it comes the task is held back, once it is reached
   * the task is validated and goes first. An hour counts while the item is on and its run has not started; a run
   * moved to another hour counts at its new one.
   */
  postedHours(): Map<string, number> {
    const hours = new Map<string, number>();
    const waiting = this.store.runsWithStatus('pending', 'waiting-place');
    for (const item of this.store.listItems()) {
      if (item.kind !== 'task' || !item.enabled || item.problem !== null || item.taskId === null) continue;
      if (item.recurrence.kind !== 'once') continue;
      const open = waiting.find((run) => run.itemId === item.id);
      if (open !== undefined) hours.set(item.taskId, open.dueAt);
      else if (item.recurrence.at > item.updatedAt && this.store.runOfOccurrence(item.id, item.recurrence.at) === null)
        hours.set(item.taskId, item.recurrence.at);
    }
    return hours;
  }

  /**
   * [SPEC-PL-10] What the agenda is about to start that the queue does not hold: the epics given to a session and the
   * command tasks, each with the hour it waits for (the one of its open run, else its next occurrence). An item whose
   * run has started is not listed: it is in progress.
   */
  plannedStarts(): PlannedStart[] {
    const starts: PlannedStart[] = [];
    const waiting = this.store.runsWithStatus('pending', 'waiting-place');
    const now = this.options.now();
    for (const item of this.store.listItems()) {
      if (!item.enabled || item.problem !== null) continue;
      const epic = item.kind === 'epic' && item.epicId !== null;
      const command = item.kind === 'task' && this.isCommandTask(item);
      if (!epic && !command) continue;
      const open = waiting.find((run) => run.itemId === item.id);
      const upcoming =
        open !== undefined
          ? open.dueAt
          : item.recurrence.kind === 'once' && this.store.runOfOccurrence(item.id, item.recurrence.at) !== null
            ? null
            : nextOccurrence(item.recurrence, item.recurrence.kind === 'once' ? item.updatedAt : now);
      if (upcoming === null) continue;
      starts.push({
        itemId: item.id,
        kind: epic ? 'epic' : 'task',
        taskId: item.taskId,
        epicId: item.epicId,
        at: upcoming,
        waiting:
          open === undefined
            ? null
            : { status: open.status === 'waiting-place' ? 'waiting-place' : 'pending', reason: open.reason },
      });
    }
    return starts.sort((a, b) => a.at - b.at);
  }

  /**
   * [SPEC-AG-2] The run of a planned task says where the task stands in the queue: waiting for a place or for what it
   * depends on, going, done, failed. `standing` is what the queue knows of the tasks it holds.
   */
  syncTasks(standing: (taskId: string) => TaskStanding): void {
    const now = this.options.now();
    let changed = false;
    for (const run of this.store.runsWithStatus('pending', 'waiting-place', 'running')) {
      const item = this.store.getItem(run.itemId);
      if (item === null || item.problem !== null || item.kind !== 'task' || item.taskId === null) continue;
      const task = this.db.getTask(item.taskId);
      if (task === null || task.execution.type === 'command') continue;
      if (run.status !== 'running' && run.dueAt > now) continue;
      if (this.syncTask(run, item, task, standing(task.id), now)) changed = true;
    }
    if (changed) this.options.onChange();
  }

  private syncTask(run: ScheduledRun, item: ReadyItem, task: Task, standing: TaskStanding, now: number): boolean {
    if (task.status === 'done') return this.succeed(run, null);
    const open = this.taskRuns.open(task.id);
    if (open?.status === 'failed') return this.fail(run, item, open.reason ?? 'L’exécution de la tâche a échoué');
    if (open !== null || task.sessionId !== null) {
      if (run.status === 'running' && run.taskRunId === (open?.id ?? null)) return false;
      this.store.updateRun(run.id, {
        status: 'running',
        reason: null,
        taskRunId: open?.id ?? null,
        sessionId: task.sessionId,
        startedAt: run.startedAt ?? now,
      });
      return true;
    }
    if (run.status === 'running') {
      // It went and nothing of it remains: the owner cancelled the run.
      const last = this.taskRuns.list(task.id)[0];
      return last?.status === 'done'
        ? this.succeed(run, null)
        : this.settle(run, 'cancelled', 'L’exécution de la tâche a été annulée', null);
    }
    if (standing === null) return false;
    const status = standing.place ? 'waiting-place' : 'pending';
    const reason = standing.place ? standing.reason : `En retard : ${standing.reason}`;
    if (run.status === status && run.reason === reason) return false;
    this.store.updateRun(run.id, { status, reason });
    return true;
  }

  // Ends

  private settle(
    run: ScheduledRun,
    status: 'succeeded' | 'failed' | 'missed' | 'cancelled',
    reason: string | null,
    summary: string | null,
  ): boolean {
    this.store.updateRun(run.id, {
      status,
      reason,
      finishedAt: this.options.now(),
      ...(summary === null ? {} : { summary: clip(summary, SUMMARY_MAX) }),
    });
    return true;
  }

  private succeed(run: ScheduledRun, summary: string | null): boolean {
    return this.settle(run, 'succeeded', null, summary);
  }

  private fail(run: ScheduledRun, item: ReadyItem, reason: string, summary: string | null = null): boolean {
    this.settle(run, 'failed', reason, summary);
    if (guardOf(item, 'notifyOnFailure')) this.tell(item, `a échoué : ${reason}`);
    return true;
  }

  /** « Non lancée ». `quiet`: nothing to tell, the owner asked for the suspension that caused it. */
  private miss(run: ScheduledRun, item: ReadyItem, reason: string, quiet = false): boolean {
    this.settle(run, 'missed', reason, null);
    if (!quiet && guardOf(item, 'notifyOnFailure')) this.tell(item, `n’a pas été lancée : ${reason}`);
    return true;
  }

  private tell(item: ReadyItem, text: string): void {
    this.options.notify?.(`« ${itemLabel(this.db, item)} » ${text}`);
  }
}
