import type { OwnerCall } from '../shared/owner-calls.ts';
import { ownerAnswers, type PipelineView } from '../shared/pipeline.ts';
import type { CerebroDatabase } from './db.ts';

const SETTLE_MS = 200;
const TEXT_MAX = 200;

/** The question alone: its context stays on the screen where it is answered. */
const firstLine = (text: string): string => (text.trim().split('\n', 1)[0] ?? '').trim().slice(0, TEXT_MAX);

export interface OwnerCallsOptions {
  /** What the Pipeline of the machine shows (`buildPipeline`, every project). */
  view: () => Promise<Pick<PipelineView, 'columns' | 'decisions'>>;
  /** A task began to wait for its owner. */
  onCall: (call: OwnerCall) => void;
  log?: (cause: unknown, message: string) => void;
  settleMs?: number;
}

type Wait = Pick<OwnerCall, 'taskId' | 'projectId' | 'title' | 'kind' | 'text'>;

/**
 * [SPEC-PL-3] Tells when a task begins to wait for its owner, by comparing what « Attend ta réponse » holds after each
 * change with what it held before: a question, an action whose turn has come, a confirmation, work that stopped. What a
 * session asks or stops on is left out, the alert of the session tells it. What already waited when the server starts
 * is not told again.
 */
export class OwnerCalls {
  private readonly db: CerebroDatabase;
  private readonly options: OwnerCallsOptions;
  /** Null until the first look, which tells nothing. */
  private known: ReadonlySet<string> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private looking: Promise<void> = Promise.resolve();
  private started = false;

  constructor(db: CerebroDatabase, options: OwnerCallsOptions) {
    this.db = db;
    this.options = options;
  }

  start(): void {
    this.started = true;
    void this.look();
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    await this.looking;
  }

  /** Something changed: looks once the changes that come together are in. */
  changed(): void {
    if (!this.started || this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.look();
    }, this.options.settleMs ?? SETTLE_MS);
    this.timer.unref();
  }

  /** One look at a time, in order. */
  look(): Promise<void> {
    this.looking = this.looking.then(async () => {
      try {
        await this.compare();
      } catch (cause) {
        this.options.log?.(cause, 'Lecture de ce qui attend une réponse impossible : aucun avertissement envoyé');
      }
    });
    return this.looking;
  }

  private async compare(): Promise<void> {
    const waits = this.waits(await this.options.view());
    const known = this.known;
    this.known = new Set(waits.keys());
    if (known === null) return;
    const begun = new Map<string, Wait[]>();
    for (const [key, wait] of waits)
      if (!known.has(key)) begun.set(wait.taskId, [...(begun.get(wait.taskId) ?? []), wait]);
    for (const [taskId, asked] of begun) {
      const project = this.db.getProject(asked[0]!.projectId);
      // Planification › Échec decides for what stopped, as for the failure of a session ([SPEC-PL-7]).
      const told = asked.filter(
        (wait) => wait.kind !== 'stopped' || project?.planningSettings.notifyOnFailure !== false,
      );
      const [first] = told;
      if (first === undefined) continue;
      this.options.onCall({ ...first, taskId, projectName: project?.name ?? '', count: told.length });
    }
  }

  private waits(view: Pick<PipelineView, 'columns' | 'decisions'>): Map<string, Wait> {
    const { now, stopped } = ownerAnswers(view.columns.answer, view.decisions);
    const waits = new Map<string, Wait>();
    for (const { question, projectId, taskTitle } of now) {
      const { id, taskId, kind, text } = question;
      if (kind === 'session') continue;
      // An analysis under way writes the confirmation again or drops it: it is asked once the analysis has ended.
      if (kind === 'confirm' && this.analysed(taskId)) continue;
      waits.set(`question:${id}:${text}`, { taskId, projectId, title: taskTitle, kind, text: firstLine(text) });
    }
    for (const { key, runId, taskId, projectId, sessionId, title, detail } of stopped)
      if (taskId !== null && sessionId === null)
        waits.set(`card:${key}:${runId ?? ''}`, { taskId, projectId, title, kind: 'stopped', text: firstLine(detail) });
    return waits;
  }

  private analysed(taskId: string): boolean {
    const task = this.db.getTask(taskId);
    const status = task === null ? undefined : this.db.withTriage([task])[0]?.triage?.analysis?.status;
    return status === 'queued' || status === 'running';
  }
}
