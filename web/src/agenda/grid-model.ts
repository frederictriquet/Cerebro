import type { AgendaOccurrence, AgendaView } from '../../../shared/agenda.ts';
import { isSpan, type CalendarEvent, type CalendarStatus } from '../../../shared/machine.ts';
import {
  DEFAULT_MAX_MINUTES,
  RUN_STATUS_LABELS,
  projectOfItem,
  type LabelledItem,
  type ScheduledKind,
  type ScheduledRunStatus,
} from '../../../shared/scheduled.ts';
import { DEFAULT_PLANNED_MINUTES, type TodoItem } from '../../../shared/todos.ts';
import type { Session } from '../../../shared/types.ts';
import { alertKey, clock } from '../calendar.ts';
import { AGENT_LABEL, formatDuration, STATUS_LABEL } from '../format.ts';
import { dayName } from './model.ts';
import { addDays, weekdayShort, type Period } from './period.ts';

// [SPEC-AG-6] What the grid of the Agenda screen draws: the meetings, the runs of the scheduled items, the to-do items
// that were placed and the sessions that no item started, of a period, each day in a column of hours. The grid shows the
// hours of the day (9 h to 20 h); what falls before and after goes in the narrow bands of the night and of the evening,
// which list it in chips. What overlaps in time shares the column; the sessions keep a narrow strip of their own.

/** The grid shows these hours of each day; the rest of the day is in the bands. */
export const DAY_FROM_HOUR = 9;
export const DAY_TO_HOUR = 20;
/** The shortest an entry is drawn, and the length of a run that has none: one that was not launched, or is just starting. */
export const MIN_ENTRY_MS = 15 * 60_000;
/** A block shorter than this has room for its title only. */
export const COMPACT_BELOW_MS = 45 * 60_000;

export type GridTone =
  'meeting' | 'planned' | 'running' | 'validate' | 'done' | 'missed' | 'failed' | 'muted' | 'todo' | 'session';

export type GridSource =
  | { kind: 'meeting'; event: CalendarEvent }
  | { kind: 'run'; occurrence: AgendaOccurrence; item: LabelledItem | null; project: string | null }
  | { kind: 'todo'; todo: PlacedTodo }
  | { kind: 'session'; session: Session; project: string | null };

export interface GridItem {
  /** `meeting:<start>|<title>`, `run:<occurrence id>`, `todo:<id>` or `session:<id>`: stable across readings. */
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
  /** Over, for a meeting; settled, for a run; done or elapsed, for a to-do item; ended, for a session. */
  past: boolean;
  source: GridSource;
}

/** The key of a meeting from its `alertKey` (start and title): what the palette asks the screen to pick. */
export const meetingKeyOf = (alert: string): string => `meeting:${alert}`;
export const meetingKey = (event: CalendarEvent): string => meetingKeyOf(alertKey(event));
export const runKey = (occurrence: AgendaOccurrence): string => `run:${occurrence.id}`;
export const todoKey = (todo: Pick<TodoItem, 'id'>): string => `todo:${todo.id}`;
export const sessionKey = (session: Pick<Session, 'id'>): string => `session:${session.id}`;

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
export const WAITING_RUN_STATUSES: readonly ScheduledRunStatus[] = ['pending', 'waiting-confirm', 'waiting-place'];
/** A run that has started and is not over. */
export const OPEN_RUN_STATUSES: readonly ScheduledRunStatus[] = ['launching', 'running'];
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
    (OPEN_RUN_STATUSES.includes(occurrence.status)
      ? now
      : start + (WAITING_RUN_STATUSES.includes(occurrence.status) ? planned : MIN_ENTRY_MS));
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
    past: SETTLED.includes(occurrence.status) || (!OPEN_RUN_STATUSES.includes(occurrence.status) && end <= now),
    source: { kind: 'run', occurrence, item, project },
  };
}

/** A to-do item that has a place in the agenda: where it starts, and for how long. */
export type PlacedTodo = TodoItem & { plannedAt: number };

export const isPlaced = (todo: TodoItem): todo is PlacedTodo => typeof todo.plannedAt === 'number';

/** A to-do item in the grid lasts as long as it was given, or `DEFAULT_PLANNED_MINUTES`. */
export function todoItem(todo: PlacedTodo, now: number): GridItem {
  const start = todo.plannedAt;
  const end = start + (todo.plannedMinutes ?? DEFAULT_PLANNED_MINUTES) * 60_000;
  const hours = `${clock(start)}–${clock(end)}`;
  return {
    key: todoKey(todo),
    title: todo.text,
    label: `À faire ${hours} : ${todo.text}${todo.done ? ', fait' : ''}`,
    at: clock(start),
    start,
    end: Math.max(end, start + MIN_ENTRY_MS),
    tone: 'todo',
    meta: todo.done ? `${hours} ✓` : hours,
    past: todo.done || end <= now,
    source: { kind: 'todo', todo },
  };
}

/** A session that no scheduled item started: from its start to its last activity. */
export function sessionItem(session: Session, project: string | null): GridItem {
  const state = STATUS_LABEL[session.status].toLowerCase();
  const title = session.title.trim() === '' ? 'Session sans titre' : session.title;
  return {
    key: sessionKey(session),
    title,
    label: `Session ${clock(session.createdAt)}–${clock(session.updatedAt)} : ${title}, ${state}`,
    at: clock(session.createdAt),
    start: session.createdAt,
    end: Math.max(session.updatedAt, session.createdAt + MIN_ENTRY_MS),
    tone: 'session',
    meta: [project, AGENT_LABEL[session.agent], state].filter((part): part is string => part !== null).join(' · '),
    past: session.status === 'exited',
    source: { kind: 'session', session, project },
  };
}

/**
 * Every meeting, run, placed to-do item and session of the reading, by start. `projectName` says the name of a project,
 * or null for an unknown one. A session that a run started is the run; the others are « non planifiées », those that
 * overlap the period.
 */
export function viewItems(
  view: Pick<AgendaView, 'from' | 'to' | 'meetings' | 'items' | 'occurrences' | 'todos'>,
  projectName: (id: string | null) => string | null,
  now: number,
  sessions: readonly Session[] = [],
): GridItem[] {
  const items = new Map(view.items.map((item) => [item.id, item]));
  const started = new Set(view.occurrences.map((run) => run.sessionId));
  return [
    // [SPEC-AG-1] An event of 24 hours or more is a band above the grid, not a block of a column.
    ...view.meetings.filter((event) => !isSpan(event)).map((event) => meetingItem(event, now)),
    ...view.occurrences.map((run) => {
      const item = items.get(run.itemId) ?? null;
      return runItem(run, item, item === null ? null : projectName(projectOfItem(item)), now);
    }),
    ...view.todos.filter(isPlaced).map((todo) => todoItem(todo, now)),
    ...sessions
      .filter(
        (session) =>
          !started.has(session.id) &&
          session.createdAt < view.to &&
          Math.max(session.updatedAt, session.createdAt + MIN_ENTRY_MS) > view.from,
      )
      .map((session) => sessionItem(session, projectName(session.projectId))),
  ].sort((a, b) => a.start - b.start || a.end - b.end);
}

export type AgendaFilter = 'meetings' | 'recurring' | 'once' | 'unplanned' | 'past';

export const FILTER_OPTIONS: { value: AgendaFilter; label: string; title: string }[] = [
  { value: 'meetings', label: 'Réunions Outlook', title: 'Les réunions de l’agenda Outlook de la machine' },
  { value: 'recurring', label: 'Récurrentes', title: 'Les exécutions des modèles et des éléments qui se répètent' },
  {
    value: 'once',
    label: 'Ponctuelles',
    title: 'Les exécutions des éléments planifiés une fois et les éléments de la todo-list placés dans la grille',
  },
  {
    value: 'unplanned',
    label: 'Non planifiées',
    title: 'Les sessions lancées par la file, par un epic ou à la main, de leur démarrage à leur dernière activité',
  },
  { value: 'past', label: 'Passées', title: 'Ce qui est déjà terminé' },
];

/** What the screen shows when nothing was switched off. */
export const ALL_FILTERS: ReadonlySet<AgendaFilter> = new Set(FILTER_OPTIONS.map((option) => option.value));

/** The filter that shows or hides an entry, « Passées » apart (that one looks at the time, not at the kind). */
export function filterOf(item: GridItem): Exclude<AgendaFilter, 'past'> {
  switch (item.source.kind) {
    case 'meeting':
      return 'meetings';
    case 'session':
      return 'unplanned';
    case 'todo':
      return 'once';
    case 'run': {
      const recurrence = item.source.item?.recurrence ?? null;
      return recurrence !== null && recurrence.kind !== 'once' ? 'recurring' : 'once';
    }
  }
}

/** What stays when only the filters of `on` are on. */
export function filterItems(items: readonly GridItem[], on: ReadonlySet<AgendaFilter>): GridItem[] {
  return items.filter((item) => on.has(filterOf(item)) && (on.has('past') || !item.past));
}

/** How many entries of the period each filter but « Passées » would show, whatever is switched on. */
export function filterCounts(items: readonly GridItem[]): Record<Exclude<AgendaFilter, 'past'>, number> {
  const counts = { meetings: 0, recurring: 0, once: 0, unplanned: 0 };
  for (const item of items) counts[filterOf(item)] += 1;
  return counts;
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
    spans: status.enabled
      ? (status.spans ?? []).filter((event) => event.start < period.to && event.end > period.from)
      : [],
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
  /** A session: it has the narrow strip at the right of the column, the other blocks share the rest. */
  side: boolean;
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
  /** The executions of the day: the runs of the items and the sessions that no item started. */
  runs: number;
  /** The to-do items placed in the day. */
  todos: number;
  /** Over before the hours of the grid. */
  night: GridItem[];
  /** Begun after them. */
  evening: GridItem[];
  blocks: Block[];
  /** The column holds a session: its strip is drawn, and the other blocks give it room. */
  sided: boolean;
  /** Percent of the hours of the grid at which `now` falls, in the column of today; null elsewhere. */
  nowTop: number | null;
}

const two = (value: number): string => String(value).padStart(2, '0');
const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** « Lundi 21 décembre »: the day that opens at the local midnight `day`. */
export const dayTitle = (day: number): string =>
  capitalize(new Date(day).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }));

/** `2026-12-21`: the local day of `at`. */
function dayKey(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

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
      key: dayKey(day),
      weekday: weekdayShort(day),
      date: date.getDate(),
      today:
        date.getFullYear() === today.getFullYear() &&
        date.getMonth() === today.getMonth() &&
        date.getDate() === today.getDate(),
      weekend: date.getDay() === 0 || date.getDay() === 6,
      meetings: 0,
      runs: 0,
      todos: 0,
      night: [],
      evening: [],
      blocks: [],
      sided: false,
      nowTop: now >= from && now < to ? ((now - from) / (to - from)) * 100 : null,
    };
    const inGrid: { item: GridItem; start: number; end: number }[] = [];
    for (const item of items) {
      if (item.start >= end || item.end <= day) continue;
      if (item.source.kind === 'meeting') column.meetings += 1;
      else if (item.source.kind === 'todo') column.todos += 1;
      else column.runs += 1;
      const [start, finish] = [Math.max(item.start, day), Math.min(item.end, end)];
      if (finish <= from) column.night.push(item);
      else if (start >= to) column.evening.push(item);
      else inGrid.push({ item, start: Math.max(start, from), end: Math.min(finish, to) });
    }
    // The sessions are many and long: they keep a strip of their own, so that they do not squeeze the rest.
    for (const side of [false, true]) {
      const group = inGrid.filter(({ item }) => (item.source.kind === 'session') === side);
      const lanes = assignLanes(group);
      column.blocks.push(
        ...group.map(({ item, start, end: finish }, index) => ({
          item,
          top: ((start - from) / (to - from)) * 100,
          height: ((finish - start) / (to - from)) * 100,
          ...lanes[index]!,
          side,
          compact: finish - start < COMPACT_BELOW_MS,
        })),
      );
      if (side && group.length > 0) column.sided = true;
    }
    return column;
  });
}

/** One span (an event of 24 hours or more) drawn as a band above the grid, over the days it covers. */
export interface SpanBar {
  key: string;
  title: string;
  /** What a screen reader and the tooltip say: the title and the whole span. */
  label: string;
  /** The first and last column it covers, from 0. */
  first: number;
  last: number;
  /** The line of the band it is on: bands that cover a day in common are on different lines. */
  row: number;
  /** It started before the first day shown, or ends after the last: the band is open on that side. */
  before: boolean;
  after: boolean;
}

/** « lun. 21 déc., 06:30 ». */
const spanTime = (at: number): string =>
  `${new Date(at).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}, ${clock(at)}`;

/**
 * [SPEC-AG-1] [SPEC-AG-6] The bands of the spans above the columns: each over the days it covers, those that share a
 * day on separate lines. A span that covers none of the columns is left out.
 */
export function spanBars(columns: readonly Pick<DayColumn, 'day'>[], spans: readonly CalendarEvent[]): SpanBar[] {
  const lines: number[] = [];
  const bars: SpanBar[] = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const covered = columns
      .map((column, index) => ({ index, from: column.day, to: addDays(column.day, 1) }))
      .filter(({ from, to }) => span.start < to && span.end > from);
    if (covered.length === 0) continue;
    const first = covered[0]!;
    const last = covered[covered.length - 1]!;
    let row = lines.findIndex((end) => end < first.index);
    if (row === -1) row = lines.length;
    lines[row] = last.index;
    bars.push({
      key: `span:${alertKey(span)}`,
      title: span.title,
      label: `${span.title}, du ${spanTime(span.start)} au ${spanTime(span.end)}`,
      first: first.index,
      last: last.index,
      row,
      before: span.start < first.from,
      after: span.end > last.to,
    });
  }
  return bars;
}

/** The share of the width of a column that the strip of the sessions takes, in percent. */
export const SIDE_PERCENT = 20;

/**
 * [SPEC-AG-6] The narrowest an entry is drawn, in pixels: a block of the column, or a mark of the strip of the sessions
 * (which has no text). Past what the room holds, the entries that overlap fold into one « +N » that opens their list.
 */
export const MIN_ENTRY_PX = 60;
export const MIN_STRIP_ENTRY_PX = 14;

/** What a « +N » opens in the inspector: the entries it folds, and where they are. */
export interface FoldedGroup {
  title: string;
  items: GridItem[];
}

/** The « +N » of the entries that no longer fit side by side: they are listed in the inspector. */
export interface MoreBlock {
  key: string;
  /** Percent of the hours of the grid from their top: the time the folded entries span together. */
  top: number;
  height: number;
  lane: number;
  lanes: number;
  side: boolean;
  items: GridItem[];
}

/**
 * Folds the entries of a column that overlap more than its width holds. `columnPx` is the width of the column: its
 * entries keep `MIN_ENTRY_PX` each (`MIN_STRIP_ENTRY_PX` in the strip of the sessions). Where a group of entries that
 * overlap needs more lanes than that, the last lane that fits becomes a « +N » over the time the others span, and the
 * lanes after it are not drawn. The entries that are not folded keep their order and their place.
 */
export function foldBlocks(
  blocks: readonly Block[],
  sided: boolean,
  columnPx: number,
): { blocks: Block[]; more: MoreBlock[] } {
  const shown = new Set<Block>();
  const more: MoreBlock[] = [];
  const widened = new Map<Block, number>();
  for (const side of [false, true]) {
    const area = (columnPx * (side ? SIDE_PERCENT : sided ? 100 - SIDE_PERCENT : 100)) / 100;
    const slots = Math.max(1, Math.floor(area / (side ? MIN_STRIP_ENTRY_PX : MIN_ENTRY_PX)));
    const group = blocks.filter((block) => block.side === side);
    let cluster: Block[] = [];
    let clusterEnd = -Infinity;
    const close = (): void => {
      if (cluster.length === 0) return;
      const lanes = cluster[0]!.lanes;
      if (lanes <= slots) {
        for (const block of cluster) shown.add(block);
      } else {
        const kept = cluster.filter((block) => block.lane < slots - 1);
        const folded = cluster.filter((block) => block.lane >= slots - 1);
        for (const block of kept) {
          shown.add(block);
          widened.set(block, slots);
        }
        const top = Math.min(...folded.map((block) => block.top));
        more.push({
          key: `more:${side ? 'side' : 'main'}:${folded[0]!.item.key}`,
          top,
          height: Math.max(...folded.map((block) => block.top + block.height)) - top,
          lane: slots - 1,
          lanes: slots,
          side,
          items: folded.map((block) => block.item),
        });
      }
      cluster = [];
      clusterEnd = -Infinity;
    };
    for (const block of [...group].sort((a, b) => a.top - b.top)) {
      if (block.top >= clusterEnd) close();
      cluster.push(block);
      clusterEnd = Math.max(clusterEnd, block.top + block.height);
    }
    close();
  }
  return {
    blocks: blocks
      .filter((block) => shown.has(block))
      .map((block) => (widened.has(block) ? { ...block, lanes: widened.get(block)! } : block)),
    more,
  };
}

/** Where a block sits in its column, in percent of the width: its lane among those that share its area. */
export function blockBox(
  block: Pick<Block, 'lane' | 'lanes' | 'side'>,
  sided: boolean,
): { left: number; width: number } {
  const area = block.side ? SIDE_PERCENT : sided ? 100 - SIDE_PERCENT : 100;
  const origin = block.side ? 100 - SIDE_PERCENT : 0;
  return { left: origin + (block.lane / block.lanes) * area, width: area / block.lanes };
}

/** The width of each column a day: the week-end ones narrower. */
export function dayTracks(columns: readonly Pick<DayColumn, 'weekend'>[]): string {
  const narrow = columns.some((column) => !column.weekend);
  return columns.map((column) => (column.weekend && narrow ? 'minmax(0, 0.55fr)' : 'minmax(0, 1fr)')).join(' ');
}

/** `grid-template-columns` of the grid: the gutter of the hours, then a column a day, the week-end ones narrower. */
export function gridColumns(columns: readonly Pick<DayColumn, 'weekend'>[]): string {
  return `3.4rem ${dayTracks(columns)}`;
}

/** The counts under the name of a day, those that are not zero: « 2 réu. », « 7 exéc. », « 1 à faire ». */
export function dayCountParts(column: Pick<DayColumn, 'meetings' | 'runs' | 'todos'>): string[] {
  return [
    column.meetings === 0 ? null : `${column.meetings} réu.`,
    column.runs === 0 ? null : `${column.runs} exéc.`,
    column.todos === 0 ? null : `${column.todos} à faire`,
  ].filter((part): part is string => part !== null);
}

/** « 2 réu. · 7 exéc. · 1 à faire » under the name of the day; empty for a day that holds none of them. */
export function dayCounts(column: Pick<DayColumn, 'meetings' | 'runs' | 'todos'>): string {
  return dayCountParts(column).join(' · ');
}

export interface ListDay {
  /** `2026-12-21`. */
  key: string;
  /** The local midnight. */
  day: number;
  /** « Lundi 21 décembre ». */
  title: string;
  today: boolean;
  items: GridItem[];
}

/**
 * The entries of the period day by day for the list, in time order; a day with none is left out. An entry is under the
 * day it starts, or under the first day of the period when it started before it.
 */
export function listDays(period: Pick<Period, 'days' | 'from'>, items: readonly GridItem[], now: number): ListDay[] {
  const today = dayKey(now);
  const groups = period.days.map((day) => ({
    key: dayKey(day),
    day,
    title: dayTitle(day),
    today: dayKey(day) === today,
    items: [] as GridItem[],
  }));
  for (const item of items) {
    const at = Math.max(item.start, period.from);
    const group = groups.findLast((candidate) => candidate.day <= at);
    if (group !== undefined) group.items.push(item);
  }
  return groups.filter((group) => group.items.length > 0);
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

export interface TodoFacts {
  text: string;
  day: string;
  hours: string;
  duration: string;
  state: string;
}

/** What the inspector says of a placed to-do item: when it is, how long, and whether it is done. */
export function todoFacts(todo: PlacedTodo, now: number): TodoFacts {
  const minutes = todo.plannedMinutes ?? DEFAULT_PLANNED_MINUTES;
  return {
    text: todo.text,
    day: dayName(todo.plannedAt, now),
    hours: `${clock(todo.plannedAt)}–${clock(todo.plannedAt + minutes * 60_000)}`,
    duration: formatDuration(minutes * 60_000),
    state: todo.done ? 'Fait' : 'À faire',
  };
}

export interface SessionFacts {
  title: string;
  project: string | null;
  agent: string;
  /** The model that was asked for; null when the default one was used. */
  model: string | null;
  state: string;
  /** The epic whose tasks the session works on; null for a session of its own. */
  epic: string | null;
  started: string;
  lastActivity: string;
  duration: string;
  id: string;
}

/** What the inspector says of a session that no item started: who, how it stands, and from when to when. */
export function sessionFacts(session: Session, project: string | null, now: number): SessionFacts {
  return {
    title: session.title.trim() === '' ? 'Session sans titre' : session.title,
    project,
    agent: AGENT_LABEL[session.agent],
    model: session.model,
    state: STATUS_LABEL[session.status],
    epic: session.epic === null ? null : session.epic.title,
    started: when(session.createdAt, now),
    lastActivity: when(session.updatedAt, now),
    duration: formatDuration(session.updatedAt - session.createdAt),
    id: session.id,
  };
}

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
