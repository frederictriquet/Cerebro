import type { AgendaView } from '../../../shared/agenda.ts';
import { projectOfItem } from '../../../shared/scheduled.ts';
import { WAITING_RUN_STATUSES } from './grid-model.ts';

/** The local day that holds `at`, from its first millisecond to the first one of the next day (excluded). */
export function dayOf(at: number): { from: number; to: number } {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  const from = day.getTime();
  // Not `from + 24 h`: a day is 23 or 25 hours long when the clock changes.
  day.setDate(day.getDate() + 1);
  return { from, to: day.getTime() };
}

/** What the home reads: the local day of `at` and the next one. */
export function todayAndTomorrow(at: number): { from: number; to: number } {
  const today = dayOf(at);
  return { from: today.from, to: dayOf(today.to).to };
}

/**
 * [SPEC-AG-6] [SPEC-UI-1] « Planificateur : N exécutions restantes aujourd'hui »: the runs of the local day of `now` that
 * still have to start, those that wait for their time (or, when it is over, for the planner to launch them), for a
 * confirmation or for a free place. A run that started, ended, was skipped or was not launched is not left. On the home
 * of a project (`projectId` not null) only those of its items count, as for the other numbers of the strip; the status
 * bar counts them all.
 */
export function remainingToday(view: AgendaView, now: number, projectId: string | null = null): number {
  const { from, to } = dayOf(now);
  const owner = new Map(view.items.map((item) => [item.id, projectOfItem(item)]));
  return view.occurrences.filter(
    (run) =>
      run.dueAt >= from &&
      run.dueAt < to &&
      WAITING_RUN_STATUSES.includes(run.status) &&
      (projectId === null || owner.get(run.itemId) === projectId),
  ).length;
}
