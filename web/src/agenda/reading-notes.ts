import type { AgendaCalendar } from '../../../shared/agenda.ts';
import { clock } from '../calendar.ts';
import { plural } from '../format.ts';
import type { Period } from './period.ts';
import type { AgendaReading } from './useAgendaReading.ts';

// [SPEC-AG-6] [SPEC-AG-9] What the Agenda screen says about its reading, above the grid: why it cannot be trusted
// (an error, with what is still shown) or what it does not cover (no calendar, a period beyond the window of the read,
// a machine without planner). An error is never left to the console.

export interface ReadingNote {
  /** An error is announced; a hint only informs. */
  error: boolean;
  text: string;
  /** What the screen still shows in spite of the error. */
  detail?: string;
}

const dayOf = (at: number): string =>
  new Date(at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

/** The meetings are known over a window: a period that leaves it shows no meeting where there may be some. */
export function windowNote(calendar: AgendaCalendar, period: Pick<Period, 'from' | 'to'>): string | null {
  const { windowFrom, windowTo } = calendar;
  const before = windowFrom !== null && period.from < windowFrom;
  const after = windowTo !== null && period.to > windowTo;
  if (!before && !after) return null;
  const known =
    windowFrom !== null && windowTo !== null
      ? `du ${dayOf(windowFrom)} au ${dayOf(windowTo - 1)}`
      : windowTo !== null
        ? `jusqu’au ${dayOf(windowTo - 1)}`
        : `depuis le ${dayOf(windowFrom!)}`;
  return `Les réunions ne sont lues que ${known} : hors de cette plage, la grille n’en montre aucune.`;
}

export function readingNotes(reading: AgendaReading, period: Pick<Period, 'from' | 'to'>): ReadingNote[] {
  const { view, failure, planningUnavailable } = reading;
  const notes: ReadingNote[] = [];
  const shown = view === null ? 0 : view.meetings.length + view.occurrences.length;
  if (failure !== null) {
    notes.push({
      error: true,
      text: `Lecture de l’agenda impossible : ${failure}`,
      ...(shown === 0 ? {} : { detail: 'Ce que la grille montre est la dernière lecture réussie.' }),
    });
  }
  if (view === null) return notes;
  const { calendar } = view;
  // The error of the machine belongs to a reading older than the one that failed: that one is the news.
  if (calendar.error !== null && failure === null) {
    notes.push({
      error: true,
      text: `Lecture du calendrier Outlook impossible : ${calendar.error}`,
      ...(calendar.fetchedAt === null || view.meetings.length === 0
        ? {}
        : {
            detail: `Les réunions affichées sont celles de la dernière lecture réussie, à ${clock(calendar.fetchedAt)}.`,
          }),
    });
  }
  if (planningUnavailable)
    notes.push({
      error: false,
      text: 'Planification indisponible sur cette machine : seules les réunions s’affichent.',
    });
  if (!calendar.enabled) {
    notes.push({
      error: false,
      text: 'Aucun agenda Outlook n’est configuré sur cette machine (CEREBRO_CALENDAR_ICS_URL).',
    });
  } else if (calendar.fetchedAt === null && calendar.error === null) {
    notes.push({ error: false, text: 'L’agenda Outlook de la machine n’a pas encore été lu.' });
  } else {
    const window = windowNote(calendar, period);
    if (window !== null) notes.push({ error: false, text: window });
  }
  if (view.truncated.length > 0) {
    notes.push({
      error: false,
      text: `${plural(view.truncated.length, 'élément a', 'éléments ont')} plus de 500 exécutions sur la période : les suivantes ne s’affichent pas.`,
    });
  }
  return notes;
}
