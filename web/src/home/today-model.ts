import type { AgendaOccurrence, AgendaView } from '../../../shared/agenda.ts';
import { projectOfItem } from '../../../shared/scheduled.ts';
import { OPEN_RUN_STATUSES, WAITING_RUN_STATUSES } from '../agenda/grid-model.ts';
import { dayOf } from '../agenda/runs-today.ts';
import { clock } from '../calendar.ts';
import { formatDuration } from '../format.ts';
import { eventPhase, startPhase, type Phase } from './model.ts';

// [SPEC-UI-4] [SPEC-AG-6] The lines of the home panel « Aujourd'hui »: the meetings and the runs of the day, then those of
// tomorrow, from one reading of the agenda (`GET /api/agenda`). The desktop panel lists the whole day, what is over with
// its result first; the phone lists what is not over (`withPast` false).

export interface TodayEntry {
  /** Stable across readings. */
  key: string;
  kind: 'meeting' | 'run';
  start: number;
  end: number;
  /** « 09:30–10:30 » for a meeting, « 14:00 » for a run. */
  hours: string;
  title: string;
  /** The project of a run, on the home of « Tous »; null for a meeting and on the home of a project. */
  project: string | null;
  phase: Phase | null;
  /** The meeting has ended, or the run is over: the line is dimmed and a run says how it ended. */
  past: boolean;
  result: RunResult | null;
}

/** How a run that is over ended, in a few words: « ✓ 3 min », « ✓ fait », « non lancée : quota ». */
export interface RunResult {
  label: string;
  tone: 'ok' | 'bad' | 'muted';
}

export interface TodayPlan {
  today: TodayEntry[];
  tomorrow: TodayEntry[];
}

/** Which kinds of line the legend of the panel lets through. */
export type TodayKinds = Record<TodayEntry['kind'], boolean>;

/** The plan without the kinds the owner hid with the legend; the order and the two days are kept. */
export function visibleEntries(plan: TodayPlan, shown: TodayKinds): TodayPlan {
  return {
    today: plan.today.filter((entry) => shown[entry.kind]),
    tomorrow: plan.tomorrow.filter((entry) => shown[entry.kind]),
  };
}

/** What a run says on its right: going on, waiting for a person or for a place, late, or due within the hour. */
export function runPhase(run: Pick<AgendaOccurrence, 'status' | 'dueAt'>, now: number): Phase | null {
  switch (run.status) {
    case 'running':
      return { label: 'en cours', tone: 'current' };
    case 'launching':
      return { label: 'lancement', tone: 'current' };
    case 'waiting-confirm':
      return { label: 'à valider', tone: 'soon' };
    case 'waiting-place':
      return { label: 'attend une place', tone: 'soon' };
    case 'pending':
      return run.dueAt <= now ? { label: 'en retard', tone: 'soon' } : startPhase(run.dueAt, now);
    default:
      return null;
  }
}

const listed = (run: AgendaOccurrence): boolean =>
  WAITING_RUN_STATUSES.includes(run.status) || OPEN_RUN_STATUSES.includes(run.status);

/** The line the desktop panel opens on: the first that is not over, else the last of the day; null for an empty day. */
export function openingEntry(today: readonly TodayEntry[]): TodayEntry | null {
  return today.find((entry) => !entry.past) ?? today.at(-1) ?? null;
}

/** What a run that is over says: the time it took, why it did not start, or that it was left aside. */
export function runResult(
  run: Pick<AgendaOccurrence, 'status' | 'startedAt' | 'finishedAt' | 'reason'>,
): RunResult | null {
  const why = run.reason === null || run.reason === '' ? '' : ` : ${run.reason}`;
  switch (run.status) {
    case 'succeeded':
      return {
        label:
          run.startedAt !== null && run.finishedAt !== null
            ? `✓ ${formatDuration(run.finishedAt - run.startedAt)}`
            : '✓ fait',
        tone: 'ok',
      };
    case 'failed':
      return { label: `échouée${why}`, tone: 'bad' };
    case 'missed':
      return { label: `non lancée${why}`, tone: 'bad' };
    case 'skipped':
      return { label: 'sautée', tone: 'muted' };
    case 'cancelled':
      return { label: 'annulée', tone: 'muted' };
    default:
      return null;
  }
}

/**
 * The meetings that are not over and the runs that have not ended (waiting for their time, a confirmation or a place,
 * starting, going on), by hour: those that start today, a meeting or a run that is going on included even when it started
 * before, then those of tomorrow. With `withPast`, the meetings that ended today and the runs that ended today are listed
 * too, in their place by hour. On the home of a project (`projectId` not null) only the runs of its items are listed.
 */
export function todayPlan(
  view: Pick<AgendaView, 'meetings' | 'items' | 'occurrences'>,
  now: number,
  projectId: string | null,
  nameOf: (projectId: string | null) => string | null,
  withPast = false,
): TodayPlan {
  // `nameOf(null)` is null: an item of no project, or one that is not in the view, names none.
  const today = dayOf(now);
  const tomorrow = dayOf(today.to);
  const items = new Map(view.items.map((item) => [item.id, item]));
  const entries: TodayEntry[] = [];
  for (const event of view.meetings) {
    const past = event.end <= now;
    if (past && (!withPast || event.end <= today.from)) continue;
    entries.push({
      key: `meeting|${event.start}|${event.title}`,
      kind: 'meeting',
      start: event.start,
      end: event.end,
      hours: `${clock(event.start)}–${clock(event.end)}`,
      title: event.title,
      project: null,
      phase: past ? null : eventPhase(event, now),
      past,
      result: null,
    });
  }
  for (const run of view.occurrences) {
    const result = withPast ? runResult(run) : null;
    if (!listed(run) && result === null) continue;
    const item = items.get(run.itemId);
    const owner = item === undefined ? null : projectOfItem(item);
    if (projectId !== null && owner !== projectId) continue;
    const start = OPEN_RUN_STATUSES.includes(run.status) || result !== null ? (run.startedAt ?? run.dueAt) : run.dueAt;
    if (result !== null && start < today.from) continue;
    entries.push({
      key: `run|${run.id}`,
      kind: 'run',
      start,
      end: start,
      hours: clock(start),
      title: item?.label ?? 'Élément planifié',
      project: projectId === null ? nameOf(owner) : null,
      phase: runPhase(run, now),
      past: result !== null,
      result,
    });
  }
  const order = { meeting: 0, run: 1 };
  entries.sort(
    (a, b) => a.start - b.start || order[a.kind] - order[b.kind] || a.end - b.end || (a.key < b.key ? -1 : 1),
  );
  return {
    today: entries.filter((entry) => entry.start < today.to),
    tomorrow: entries.filter((entry) => entry.start >= today.to && entry.start < tomorrow.to),
  };
}
