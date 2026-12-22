import type { AgendaView } from '../../../shared/agenda.ts';
import { todayPlan, type TodayEntry } from '../home/today-model.ts';

// [SPEC-AG-6] [SPEC-UI-13] The « Aujourd'hui » section of the mobile home: the meetings and the runs of the day, then
// those of tomorrow, from the reading of the agenda that the desktop home makes (`useTodayAgenda`). It is the desktop
// panel's list without its project filter: the phone has no scope, so every run is listed and names its project.

export interface TodayLines {
  today: TodayEntry[];
  tomorrow: TodayEntry[];
  /** Why the agenda could not be read (the reading failed, or the machine could not read its calendar feed). */
  error: string | null;
  /** What the lines are, when an error leaves the last good reading on show. */
  note: string | null;
  /** What to say when nothing starts today; null when there is a line, or when only the error can be said. */
  empty: string | null;
}

/** The lines of the section, or null before the first reading (and its failure). */
export function todayLines(
  view: AgendaView | null,
  failure: string | null,
  planningUnavailable: boolean,
  now: number,
  nameOf: (projectId: string | null) => string | null,
): TodayLines | null {
  if (view === null && failure === null) return null;
  const plan = view === null ? { today: [], tomorrow: [] } : todayPlan(view, now, null, nameOf);
  const entries = [...plan.today, ...plan.tomorrow];
  const error = failure ?? view?.calendar.error ?? null;
  let note: string | null = null;
  if (error !== null) {
    if (failure !== null) note = entries.length > 0 ? 'Ce qui est affiché est la dernière lecture réussie.' : null;
    else if (entries.some((entry) => entry.kind === 'meeting'))
      note = 'Les rendez-vous affichés sont ceux de la dernière lecture réussie.';
  }
  let empty: string | null = null;
  if (view !== null && plan.today.length === 0) {
    empty =
      !view.calendar.enabled && entries.length === 0
        ? planningUnavailable
          ? 'Aucun agenda n’est configuré sur cette machine.'
          : 'Aucun agenda n’est configuré sur cette machine et aucune exécution n’est planifiée aujourd’hui ni demain.'
        : 'Rien de prévu aujourd’hui.';
  }
  return { today: plan.today, tomorrow: plan.tomorrow, error, note, empty };
}
