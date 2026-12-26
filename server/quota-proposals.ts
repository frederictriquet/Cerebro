import type { QuotaCase, QuotaProposal } from '../shared/quota-proposals.ts';
import { claudeAccountName, pickClaudeAccount, runningClaudeSessions, type AccountLoad } from './claude-accounts.ts';
import type { CerebroDatabase } from './db.ts';
import type { QueueItem } from './scheduler.ts';
import { freshClaudeLoads } from './usage.ts';

const LOOK_INTERVAL_MS = 5_000;

export interface QuotaProposalsOptions {
  /** [SPEC-PL-5] The quota cap of the machine in percent, asked at each look. */
  quotaCapPercent: () => number;
  /** The queue of the scheduler, with what holds each sub-task (`Scheduler.plan`). */
  queue: () => Promise<readonly QueueItem[]>;
  /** The load of each Claude account. The figures of the gauges unless a test injects its own. */
  loads?: () => Promise<AccountLoad[]>;
  /** The proposals changed: the interface is told. */
  onChange?: (proposals: readonly QuotaProposal[]) => void;
  intervalMs?: number;
  log?: (cause: unknown, message: string) => void;
}

/** A session or a sub-task tied to an account, whatever the load of that account. */
interface Tied {
  about: QuotaCase;
  id: string;
  projectId: string;
  account: string | null;
}

const tied = (about: QuotaCase, projectId: string, account: string | null): Tied => ({
  about,
  id: [about.kind, about.kind === 'session' ? about.sessionId : about.subtaskId, account ?? ''].join(':'),
  projectId,
  account,
});

/**
 * [SPEC-PL-19] « Quota atteint : proposer une nouvelle session »: what the owner could move to another Claude account,
 * worked out again at each look. It starts nothing by itself.
 */
export class QuotaProposals {
  private readonly db: CerebroDatabase;
  private readonly options: QuotaProposalsOptions;
  private proposals: readonly QuotaProposal[] = [];
  /** The proposals already acted on, with their account: not made again until that account goes back under the cap. */
  private readonly settled = new Map<string, string | null>();
  private timer: NodeJS.Timeout | null = null;
  private looking: Promise<void> | null = null;
  private closed = false;

  constructor(db: CerebroDatabase, options: QuotaProposalsOptions) {
    this.db = db;
    this.options = options;
  }

  list(): readonly QuotaProposal[] {
    return this.proposals;
  }

  start(): void {
    if (this.timer !== null || this.closed) return;
    this.timer = setInterval(() => {
      this.look().catch((cause) =>
        this.options.log?.(cause, 'Propositions au plafond de quota : lecture interrompue.'),
      );
    }, this.options.intervalMs ?? LOOK_INTERVAL_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.closed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    // Its failure, if any, is logged by the timer that started it.
    await this.looking?.catch(() => {});
  }

  /** Works the proposals out again; a look already under way is shared. */
  look(): Promise<void> {
    this.looking ??= this.examine().finally(() => {
      this.looking = null;
    });
    return this.looking;
  }

  /** The owner acted on this proposal: it goes, until its account crosses the cap again. False when it is not there. */
  settle(id: string): boolean {
    const proposal = this.proposals.find((candidate) => candidate.id === id);
    if (proposal === undefined) return false;
    this.settled.set(id, proposal.from.id);
    this.publish(this.proposals);
    return true;
  }

  private async examine(): Promise<void> {
    const cases = await this.cases();
    if (cases.length === 0 && this.settled.size === 0) return this.publish([]);
    const cap = this.options.quotaCapPercent();
    const loads = await (this.options.loads ?? freshClaudeLoads)();
    const loadOf = (account: string | null): number => loads.find(({ id }) => id === account)?.load ?? 0;
    for (const [id, account] of this.settled) if (loadOf(account) < cap) this.settled.delete(id);

    const room = loads.filter(({ load }) => load !== null && load < cap);
    if (room.length === 0) return this.publish([]);
    // The order of the automatic choice, among the accounts under the cap of the machine: its own threshold is fixed.
    const target = pickClaudeAccount(room, runningClaudeSessions(this.db.listSessions()));
    const account = (id: string | null) => ({ id, name: claudeAccountName(id), percent: Math.round(loadOf(id)) });
    this.publish(
      cases
        .filter((candidate) => loadOf(candidate.account) >= cap)
        .map(({ about, id, projectId, account: from }) => ({
          ...about,
          id,
          projectId,
          cap,
          from: account(from),
          to: account(target),
        })),
    );
  }

  /** The open Claude sessions and the sub-tasks held by the quota of an imposed account, in the projects that ask. */
  private async cases(): Promise<Tied[]> {
    const projects = new Map(
      this.db
        .listProjects()
        .filter((project) => project.planningSettings.proposeSessionOnQuota)
        .map((project) => [project.id, project]),
    );
    if (projects.size === 0) return [];
    const sessions = this.db
      .listSessions()
      .filter((session) => session.agent === 'claude' && session.status !== 'exited' && projects.has(session.projectId))
      .map((session) => tied({ kind: 'session', sessionId: session.id }, session.projectId, session.claudeAccount));
    const tasks = (await this.options.queue()).flatMap((item) => {
      const project = projects.get(item.projectId);
      if (project === undefined || item.holdKind !== 'quota') return [];
      const settings = this.db.getTask(item.taskId)?.runSettings;
      const imposed = settings?.account;
      if (imposed === undefined || (settings?.agent ?? project.sessionDefaults.agent) !== 'claude') return [];
      return [tied({ kind: 'task', taskId: item.taskId, subtaskId: item.subtaskId }, item.projectId, imposed)];
    });
    // The sessions come in the order of their activity: a stable order keeps an unchanged list from being told again.
    return [...sessions, ...tasks].sort((a, b) => a.id.localeCompare(b.id));
  }

  private publish(proposals: readonly QuotaProposal[]): void {
    if (this.closed) return;
    const next = proposals.filter((proposal) => !this.settled.has(proposal.id));
    if (JSON.stringify(next) === JSON.stringify(this.proposals)) return;
    this.proposals = next;
    this.options.onChange?.(next);
  }
}
