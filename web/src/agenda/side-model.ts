import type { AgendaCalendar } from '../../../shared/agenda.ts';
import type { LabelledItem } from '../../../shared/scheduled.ts';
import type { Recurrence } from '../../../shared/recurrence.ts';
import type { TodoItem } from '../../../shared/todos.ts';
import { clock } from '../calendar.ts';
import { formatDuration } from '../format.ts';
import { startOfDay } from '../home/model.ts';
import { isPlaced, type GridItem, type GridTone } from './grid-model.ts';
import { addDays, addMonths, monthTitle, sameMonth, startOfMonth, startOfWeek, weekdayShort } from './period.ts';

// [SPEC-AG-6] What the left column of the Agenda screen says: the mini-calendar, the recurring models, what comes next
// and what was not launched, and the to-do list. Plain functions of the readings: the components only draw them.

/** How far back « Non lancées » looks, and how far ahead « À venir » does, in days. */
export const MISSED_DAYS = 7;
export const UPCOMING_DAYS = 3;
/** « À venir » lists the next entries only. */
export const UPCOMING_LIMIT = 8;

/** The days the left column reads whatever the period of the screen: the last week and the next three days. */
export function contextPeriod(now: number): { from: number; to: number } {
  const today = startOfDay(now);
  return { from: addDays(today, -MISSED_DAYS), to: addDays(today, UPCOMING_DAYS) };
}

export interface MiniDay {
  /** The local midnight. */
  day: number;
  date: number;
  /** In the month that the mini-calendar shows: the days around it are dimmed. */
  inMonth: boolean;
  today: boolean;
  /** In the period of the screen: the days of the week or the day that it shows. */
  inPeriod: boolean;
}

export interface MiniMonth {
  /** « Décembre 2026 ». */
  title: string;
  /** « L », « M », … from Monday. */
  weekdays: string[];
  /** Whole weeks, from the Monday that opens the month: 35 or 42 days. */
  days: MiniDay[];
}

const INITIALS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

/** The month of `shown` in whole weeks, with today and the period of the screen marked. */
export function miniMonth(shown: number, period: { from: number; to: number }, now: number): MiniMonth {
  const first = startOfMonth(shown);
  const from = startOfWeek(first);
  const last = addDays(addMonths(first, 1), -1);
  const to = addDays(startOfWeek(last), 7);
  const today = startOfDay(now);
  const days: MiniDay[] = [];
  for (let day = from; day < to; day = addDays(day, 1)) {
    days.push({
      day,
      date: new Date(day).getDate(),
      inMonth: sameMonth(day, first),
      today: day === today,
      inPeriod: day >= period.from && day < period.to,
    });
  }
  return { title: monthTitle(first), weekdays: INITIALS, days };
}

export interface FeedState {
  /** « lu à 09:58 », « non configuré »: how the feed of the machine stands. */
  text: string;
  problem: boolean;
  title: string | null;
}

/** The state of the Outlook feed of the machine, from what the last reading said of it; null before the first. */
export function feedState(calendar: AgendaCalendar | null): FeedState {
  if (calendar === null) return { text: 'lecture…', problem: false, title: null };
  if (!calendar.enabled)
    return { text: 'non configuré', problem: false, title: 'Aucune adresse d’agenda publié sur cette machine' };
  if (calendar.error !== null) return { text: 'lecture impossible', problem: true, title: calendar.error };
  if (calendar.fetchedAt === null) return { text: 'pas encore lu', problem: false, title: null };
  return { text: `lu à ${clock(calendar.fetchedAt)}`, problem: false, title: null };
}

const WEEKDAYS = ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'];

/** « 2026-12-31 » as « 31/12/2026 ». */
const frenchDate = (day: string): string => day.split('-').reverse().join('/');

/** « Jours ouvrés à 11:30 », « Chaque lun., mer. à 14:00, jusqu’au 31/12/2026 »: when an item comes due. */
export function recurrenceLabel(recurrence: Recurrence | null): string {
  if (recurrence === null) return 'Illisible';
  const until = 'end' in recurrence && recurrence.end !== null ? `, jusqu’au ${frenchDate(recurrence.end)}` : '';
  switch (recurrence.kind) {
    case 'once':
      return `Une fois, le ${new Date(recurrence.at).toLocaleDateString('fr-FR')} à ${clock(recurrence.at)}`;
    case 'daily':
      return `Tous les jours à ${recurrence.time}${until}`;
    case 'weekdays':
      return `Jours ouvrés à ${recurrence.time}${until}`;
    case 'weekly':
      return `Chaque ${recurrence.days.map((day) => WEEKDAYS[day - 1]).join(', ')} à ${recurrence.time}${until}`;
    case 'cron':
      return `Cron ${recurrence.expression}${until}`;
  }
}

export interface TemplateRow {
  id: string;
  title: string;
  /** « Jours ouvrés à 11:30 ». */
  when: string;
  enabled: boolean;
  /** Why the item cannot be scheduled any more; null for a good one. */
  problem: string | null;
}

/** The recurring models of the machine, by title: the items that carry an instruction of their own. */
export function templateRows(items: readonly LabelledItem[]): TemplateRow[] {
  return items
    .filter((item) => item.kind === 'template')
    .map((item) => ({
      id: item.id,
      title: item.label,
      when: recurrenceLabel(item.recurrence),
      enabled: item.enabled,
      problem: item.problem,
    }))
    .sort((a, b) => a.title.localeCompare(b.title, 'fr'));
}

/** « 14:00 » today, « Dem. 09:00 » tomorrow, « Mer. 23 09:00 » later; « Hier 09:00 » and « Lun. 14 09:00 » before. */
export function shortWhen(at: number, now: number): string {
  // Rounded: a day is 23 or 25 hours long when the clock changes.
  const offset = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
  if (offset === 0) return clock(at);
  if (offset === 1) return `Dem. ${clock(at)}`;
  if (offset === -1) return `Hier ${clock(at)}`;
  return `${weekdayShort(at)} ${new Date(at).getDate()} ${clock(at)}`;
}

export interface EntryRow {
  /** The key of the grid entry that a click picks. */
  key: string;
  /** The start of the entry: the screen goes to its day. */
  at: number;
  when: string;
  title: string;
  /** What more it says: the project and state of a run, the reason of a run that was not launched. */
  meta: string;
  tone: GridTone;
  /** The item a run belongs to, for the actions of the row (« Lancer maintenant »); null for the other entries. */
  itemId: string | null;
}

const entryRow = (item: GridItem, now: number): EntryRow => ({
  key: item.key,
  at: item.start,
  when: shortWhen(item.start, now),
  title: item.title,
  meta: item.meta,
  tone: item.tone,
  itemId: item.source.kind === 'run' ? item.source.occurrence.itemId : null,
});

/** What comes next, all projects: the entries that have not started, the next ones first. Sessions are not scheduled. */
export function upcomingRows(items: readonly GridItem[], now: number): EntryRow[] {
  return items
    .filter((item) => item.source.kind !== 'session' && item.start >= now && !item.past)
    .slice(0, UPCOMING_LIMIT)
    .map((item) => entryRow(item, now));
}

/** The runs that did not launch in the last `MISSED_DAYS` days, the latest first. */
export function missedRows(items: readonly GridItem[], now: number): EntryRow[] {
  return items
    .filter(
      (item) =>
        item.source.kind === 'run' &&
        item.source.occurrence.status === 'missed' &&
        item.start >= addDays(now, -MISSED_DAYS) &&
        item.start <= now,
    )
    .reverse()
    .map((item) => entryRow(item, now));
}

export interface TodoRow {
  id: string;
  text: string;
  done: boolean;
  /** « Lun. 21 14:30 · 30 min » for an item that has a place in the grid; null otherwise. */
  placed: string | null;
  /** Where it starts, to go there. */
  at: number | null;
}

/** The to-do list of the machine, what is left to do first, then what is done. */
export function todoRows(todos: readonly TodoItem[], now: number): TodoRow[] {
  const rows = todos.map((todo) => ({
    id: todo.id,
    text: todo.text,
    done: todo.done,
    placed: isPlaced(todo)
      ? `${shortWhen(todo.plannedAt, now)}${
          typeof todo.plannedMinutes === 'number' ? ` · ${formatDuration(todo.plannedMinutes * 60_000)}` : ''
        }`
      : null,
    at: isPlaced(todo) ? todo.plannedAt : null,
  }));
  return [...rows.filter((row) => !row.done), ...rows.filter((row) => row.done)];
}
