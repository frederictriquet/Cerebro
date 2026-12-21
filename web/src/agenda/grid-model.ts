import type { AgendaOccurrence, AgendaView } from '../../../shared/agenda.ts';
import type { CalendarEvent, CalendarStatus } from '../../../shared/machine.ts';
import {
  DEFAULT_MAX_MINUTES,
  RUN_STATUS_LABELS,
  type LabelledItem,
  type ScheduledKind,
  type ScheduledRunStatus,
} from '../../../shared/scheduled.ts';
import { alertKey, clock } from '../calendar.ts';
import { formatDuration } from '../format.ts';
import { dayName } from './model.ts';
import { addDays, weekdayShort, type Period } from './period.ts';

// [SPEC-AG-6] What the grid of the Agenda screen draws: the meetings and the runs of the scheduled items of a period,
// each day in a column of hours. The grid shows the hours of the day (9 h to 20 h); what falls before and after goes in
// the narrow bands of the night and of the evening, which list it in chips. What overlaps in time shares the column.

/** The grid shows these hours of each day; the rest of the day is in the bands. */
export const DAY_FROM_HOUR = 9;
export const DAY_TO_HOUR = 20;
/** The shortest an entry is drawn, and the length of a run that has none: one that was not launched, or is just starting. */
export const MIN_ENTRY_MS = 15 * 60_000;
/** A block shorter than this has room for its title only. */
export const COMPACT_BELOW_MS = 45 * 60_000;

export type GridTone = 'meeting' | 'planned' | 'running' | 'validate' | 'done' | 'missed' | 'failed' | 'muted';

export type GridSource =
  | { kind: 'meeting'; event: CalendarEvent }
  | { kind: 'run'; occurrence: AgendaOccurrence; item: LabelledItem | null; project: string | null };

export interface GridItem {
  /** `meeting:<start>|<title>` or `run:<occurrence id>`: stable across readings. */
  key: string;
  title: string;
  /** The accessible name and the tooltip: what the block says, with its hours. */
  label: string;
  /** « 14:30 »: the hour of its start, the one a chip of a band starts with. */
  at: string;
  /** As drawn: a run that was started is where it ran, one that was not is where it is due. */
  start: number;
  end: number;
  tone: GridTone;
  /** The second line: the hours and the place of a meeting, the project and the state of a run. */
  meta: string;
  /** Over, for a meeting; settled, for a run. */
  past: boolean;
  source: GridSource;
}

/** The key of a meeting from its `alertKey` (start and title): what the palette asks the screen to pick. */
export const meetingKeyOf = (alert: string): string => `meeting:${alert}`;
export const meetingKey = (event: CalendarEvent): string => meetingKeyOf(alertKey(event));
export const runKey = (occurrence: AgendaOccurrence): string => `run:${occurrence.id}`;

/** The start of the meeting that a key of `alertKey` names (« open » on a meeting of the palette gives that key). */
export function meetingStart(key: string): number | null {
  const match = /^(\d{1,16})\|/.exec(key);
  const start = match === null ? 0 : Number(match[1]);
  return start > 0 ? start : null;
}

export function meetingItem(event: CalendarEvent, now: number): GridItem {
  const place = event.location === undefined || event.location === '' ? '' : ` · ${event.location}`;
  const hours = `${clock(event.start)}–${clock(event.end)}`;
  return {
    key: meetingKey(event),
    title: event.title,
    label: `Réunion ${hours} : ${event.title}${place}`,
    at: clock(event.start),
    start: event.start,
    end: Math.max(event.end, event.start + MIN_ENTRY_MS),
    tone: 'meeting',
    meta: `${hours}${place}`,
    past: event.end <= now,
    source: { kind: 'meeting', event },
  };
}

const TONES: Record<ScheduledRunStatus, GridTone> = {
  pending: 'planned',
  'waiting-confirm': 'validate',
  'waiting-place': 'planned',
  launching: 'running',
  running: 'running',
  succeeded: 'done',
  failed: 'failed',
  missed: 'missed',
  skipped: 'muted',
  cancelled: 'muted',
};

/** A run that has not started waits for its time: it is drawn as long as the item lets it run. */
const WAITING: readonly ScheduledRunStatus[] = ['pending', 'waiting-confirm', 'waiting-place'];
const OPEN: readonly ScheduledRunStatus[] = ['launching', 'running'];
const SETTLED: readonly ScheduledRunStatus[] = ['succeeded', 'failed', 'missed', 'skipped', 'cancelled'];

/** How a run is said on its second line: « 14 min ✓ », « à valider », « non lancée · machine en veille ». */
export function runState(run: AgendaOccurrence): string | null {
  const why = run.reason === null || run.reason === '' ? '' : ` · ${run.reason}`;
  switch (run.status) {
    case 'succeeded':
      return run.startedAt !== null && run.finishedAt !== null
        ? `${formatDuration(run.finishedAt - run.startedAt)} ✓`
        : '✓';
    case 'running':
      return 'en cours';
    case 'launching':
      return 'lancement';
    case 'waiting-confirm':
      return 'à valider';
    case 'waiting-place':
      return 'attend une place';
    case 'failed':
      return `échouée${why}`;
    case 'missed':
      return `non lancée${why}`;
    case 'skipped':
      return 'sautée';
    case 'cancelled':
      return 'annulée';
    case 'pending':
      return null;
  }
}

export function runItem(
  occurrence: AgendaOccurrence,
  item: LabelledItem | null,
  project: string | null,
  now: number,
): GridItem {
  const start = occurrence.startedAt ?? occurrence.dueAt;
  const planned = (item?.maxMinutes ?? DEFAULT_MAX_MINUTES) * 60_000;
  const end =
    occurrence.finishedAt ??
    (OPEN.includes(occurrence.status) ? now : start + (WAITING.includes(occurrence.status) ? planned : MIN_ENTRY_MS));
  const state = runState(occurrence);
  const title = item?.label ?? 'Élément planifié';
  return {
    key: runKey(occurrence),
    title,
    label: `Exécution ${clock(start)} : ${title}, ${RUN_STATUS_LABELS[occurrence.status]}`,
    at: clock(start),
    start,
    end: Math.max(end, start + MIN_ENTRY_MS),
    tone: TONES[occurrence.status],
    meta: [project, state].filter((part): part is string => part !== null && part !== '').join(' · '),
    // A run that is going on ends now, and is not over.
    past: SETTLED.includes(occurrence.status) || (!OPEN.includes(occurrence.status) && end <= now),
    source: { kind: 'run', occurrence, item, project },
  };
}

/** Every meeting and run of the reading, by start. `projectName` says the name of a project, or null for an unknown one. */
export function viewItems(
  view: Pick<AgendaView, 'meetings' | 'items' | 'occurrences'>,
  projectName: (id: string | null) => string | null,
  now: number,
): GridItem[] {
  const items = new Map(view.items.map((item) => [item.id, item]));
  return [
    ...view.meetings.map((event) => meetingItem(event, now)),
    ...view.occurrences.map((run) => {
      const item = items.get(run.itemId) ?? null;
      return runItem(run, item, item === null ? null : projectName(item.projectId), now);
    }),
  ].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The shape of a reading of `GET /api/calendar` as that of `GET /api/agenda`, for a machine that has no agenda route. */
export function calendarOnlyView(status: CalendarStatus, period: Pick<Period, 'from' | 'to'>): AgendaView {
  return {
    from: period.from,
    to: period.to,
    calendar: {
      enabled: status.enabled,
      error: status.error ?? null,
      fetchedAt: status.fetchedAt,
      windowFrom: null,
      windowTo: status.windowEnd ?? null,
    },
    meetings: status.enabled ? status.events.filter((event) => event.start < period.to && event.end > period.from) : [],
    items: [],
    occurrences: [],
    truncated: [],
    todos: [],
  };
}

export interface Block {
  item: GridItem;
  /** Percent of the hours of the grid from their top. */
  top: number;
  height: number;
  /** The column of the block among `lanes` that share the time. */
  lane: number;
  lanes: number;
  /** Too short for more than its title. */
  compact: boolean;
}

export interface DayColumn {
  /** The local midnight. */
  day: number;
  /** `2026-12-21`. */
  key: string;
  weekday: string;
  date: number;
  today: boolean;
  weekend: boolean;
  meetings: number;
  runs: number;
  /** Over before the hours of the grid. */
  night: GridItem[];
  /** Begun after them. */
  evening: GridItem[];
  blocks: Block[];
  /** Percent of the hours of the grid at which `now` falls, in the column of today; null elsewhere. */
  nowTop: number | null;
}

const two = (value: number): string => String(value).padStart(2, '0');

/** The local time `hour` o'clock of the day that opens at the local midnight `day`. */
function atHour(day: number, hour: number): number {
  const date = new Date(day);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour).getTime();
}

/** The lane of each entry when those that overlap in time share their column; entries are in start order. */
export function assignLanes(spans: readonly { start: number; end: number }[]): { lane: number; lanes: number }[] {
  const placed: { lane: number; lanes: number }[] = spans.map(() => ({ lane: 0, lanes: 1 }));
  let cluster: number[] = [];
  let clusterEnd = -Infinity;
  let laneEnds: number[] = [];
  const close = (): void => {
    for (const index of cluster) placed[index]!.lanes = laneEnds.length;
    cluster = [];
    laneEnds = [];
    clusterEnd = -Infinity;
  };
  spans.forEach((span, index) => {
    if (span.start >= clusterEnd) close();
    let lane = laneEnds.findIndex((end) => end <= span.start);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = span.end;
    placed[index]!.lane = lane;
    cluster.push(index);
    clusterEnd = Math.max(clusterEnd, span.end);
  });
  close();
  return placed;
}

/** The columns of the days of `period` with what each holds; `items` are in start order. */
export function gridDays(period: Pick<Period, 'days'>, items: readonly GridItem[], now: number): DayColumn[] {
  const today = new Date(now);
  return period.days.map((day) => {
    const date = new Date(day);
    const end = addDays(day, 1);
    const [from, to] = [atHour(day, DAY_FROM_HOUR), atHour(day, DAY_TO_HOUR)];
    const column: DayColumn = {
      day,
      key: `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`,
      weekday: weekdayShort(day),
      date: date.getDate(),
      today:
        date.getFullYear() === today.getFullYear() &&
        date.getMonth() === today.getMonth() &&
        date.getDate() === today.getDate(),
      weekend: date.getDay() === 0 || date.getDay() === 6,
      meetings: 0,
      runs: 0,
      night: [],
      evening: [],
      blocks: [],
      nowTop: now >= from && now < to ? ((now - from) / (to - from)) * 100 : null,
    };
    const inGrid: { item: GridItem; start: number; end: number }[] = [];
    for (const item of items) {
      if (item.start >= end || item.end <= day) continue;
      if (item.source.kind === 'meeting') column.meetings += 1;
      else column.runs += 1;
      const [start, finish] = [Math.max(item.start, day), Math.min(item.end, end)];
      if (finish <= from) column.night.push(item);
      else if (start >= to) column.evening.push(item);
      else inGrid.push({ item, start: Math.max(start, from), end: Math.min(finish, to) });
    }
    const lanes = assignLanes(inGrid);
    column.blocks = inGrid.map(({ item, start, end: finish }, index) => ({
      item,
      top: ((start - from) / (to - from)) * 100,
      height: ((finish - start) / (to - from)) * 100,
      ...lanes[index]!,
      compact: finish - start < COMPACT_BELOW_MS,
    }));
    return column;
  });
}

/** `grid-template-columns` of the grid: the gutter of the hours, then a column a day, the week-end ones narrower. */
export function gridColumns(columns: readonly Pick<DayColumn, 'weekend'>[]): string {
  const narrow = columns.some((column) => !column.weekend);
  const widths = columns.map((column) => (column.weekend && narrow ? 'minmax(0, 0.55fr)' : 'minmax(0, 1fr)'));
  return ['3.4rem', ...widths].join(' ');
}

/** « 2 réu. · 7 exéc. » under the name of the day; empty for a day that holds neither. */
export function dayCounts(column: Pick<DayColumn, 'meetings' | 'runs'>): string {
  return [column.meetings === 0 ? null : `${column.meetings} réu.`, column.runs === 0 ? null : `${column.runs} exéc.`]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** The hour lines of the grid, from its top: « 9 h » at 0 %. */
export function hourMarks(): { hour: number; top: number }[] {
  const hours = DAY_TO_HOUR - DAY_FROM_HOUR;
  return Array.from({ length: hours }, (_, index) => ({
    hour: DAY_FROM_HOUR + index,
    top: (index / hours) * 100,
  }));
}

const KIND_LABELS: Record<ScheduledKind, string> = {
  template: 'Modèle récurrent',
  task: 'Tâche planifiée',
  epic: 'Epic planifié',
};

export interface RunFacts {
  title: string;
  kind: string | null;
  project: string | null;
  status: string;
  /** « Aujourd’hui 14:00 »: when the run is due. */
  due: string;
  /** « Hier 09:00 »: when the recurrence gave it, for a run that was moved. */
  movedFrom: string | null;
  started: string | null;
  finished: string | null;
  duration: string | null;
  reason: string | null;
  summary: string | null;
  sessionId: string | null;
  /** Why the item cannot be scheduled any more (a row that no version reads). */
  problem: string | null;
}

const when = (at: number, now: number): string => `${dayName(at, now)} ${clock(at)}`;

/** What the inspector says of a run: what it is, when it is due, how it went. */
export function runFacts(
  occurrence: AgendaOccurrence,
  item: LabelledItem | null,
  project: string | null,
  now: number,
): RunFacts {
  const { startedAt, finishedAt, originalDueAt } = occurrence;
  return {
    title: item?.label ?? 'Élément planifié',
    kind: item === null ? null : KIND_LABELS[item.kind],
    project,
    status: RUN_STATUS_LABELS[occurrence.status],
    due: when(occurrence.dueAt, now),
    movedFrom: originalDueAt === null || originalDueAt === occurrence.dueAt ? null : when(originalDueAt, now),
    started: startedAt === null ? null : when(startedAt, now),
    finished: finishedAt === null ? null : when(finishedAt, now),
    duration: startedAt === null || finishedAt === null ? null : formatDuration(finishedAt - startedAt),
    reason: occurrence.reason === null || occurrence.reason === '' ? null : occurrence.reason,
    summary: occurrence.summary === null || occurrence.summary === '' ? null : occurrence.summary,
    sessionId: occurrence.sessionId,
    problem: item?.problem ?? null,
  };
}
