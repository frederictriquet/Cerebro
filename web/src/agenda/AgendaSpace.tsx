import { useEffect, useMemo, useState } from 'react';
import type { TodoItem } from '../../../shared/todos.ts';
import type { Project, Session } from '../../../shared/types.ts';
import { ALERT_BEFORE_MS, clock } from '../calendar.ts';
import { consumeFocus, usePendingFocus } from '../focus-request.ts';
import { plural } from '../format.ts';
import { startOfDay } from '../home/model.ts';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { useTodos } from '../todos-state.tsx';
import '../frame/space.css';
import './agenda.css';
import { AgendaBar } from './AgendaBar.tsx';
import { AgendaGrid } from './AgendaGrid.tsx';
import { AgendaInspector } from './AgendaInspector.tsx';
import { AgendaList } from './AgendaList.tsx';
import { AgendaMonth } from './AgendaMonth.tsx';
import { AgendaSide } from './AgendaSide.tsx';
import {
  ALL_FILTERS,
  filterItems,
  gridDays,
  listDays,
  meetingKeyOf,
  meetingStart,
  viewItems,
  type AgendaFilter,
} from './grid-model.ts';
import { periodOf, shiftAnchor, type AgendaMode, type Period } from './period.ts';
import { readingNotes } from './reading-notes.ts';
import { contextPeriod, missedRows, templateRows, todoRows, upcomingRows } from './side-model.ts';
import { useAgendaReading, type AgendaReading } from './useAgendaReading.ts';
import { useReminders, type Reminders } from './use-reminders.ts';

/**
 * [SPEC-UI-7] [SPEC-AG-6] The Agenda screen of a period: the bar, what the reading says, the left column, the week, day,
 * month or list, and the inspector of what is picked. It draws what it is given: `AgendaSpace` reads and keeps the choices.
 */
export function AgendaScreen({
  period,
  now,
  reading,
  context,
  reminders,
  projects,
  sessions,
  todos,
  todosFailure,
  filters,
  selected,
  onSelect,
  onToday,
  onShift,
  onMode,
  onFilter,
  onAnchor,
  onOpenDay,
  onGoTo,
}: {
  period: Period;
  now: number;
  reading: AgendaReading;
  /** The reading of the days around today, for the left column: what comes next, what was missed, the models. */
  context: AgendaReading;
  reminders: Reminders;
  projects: readonly Pick<Project, 'id' | 'name'>[];
  /** The sessions of the machine: those that no item started are « non planifiées ». */
  sessions: readonly Session[];
  /** The to-do list of the machine; null before it is read. */
  todos: readonly TodoItem[] | null;
  todosFailure: string | null;
  filters: ReadonlySet<AgendaFilter>;
  selected: string | null;
  onSelect: (key: string | null) => void;
  onToday: () => void;
  onShift: (direction: -1 | 1) => void;
  onMode: (mode: AgendaMode) => void;
  onFilter: (filter: AgendaFilter) => void;
  /** The mini-calendar picks a day: the screen goes there, in the same display. */
  onAnchor: (day: number) => void;
  /** A box of the month picks a day: the screen shows that day. */
  onOpenDay: (day: number) => void;
  /** A row of the left column picks an entry: the screen goes to its day and picks it. */
  onGoTo: (key: string, at: number) => void;
}) {
  const { view } = reading;
  const nameOf = (id: string | null): string | null => projects.find((project) => project.id === id)?.name ?? null;
  const items = useMemo(
    () => filterItems(view === null ? [] : viewItems(view, nameOf, now, sessions), filters),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `nameOf` is made of `projects`.
    [view, projects, now, sessions, filters],
  );
  const columns = useMemo(() => gridDays(period, items, now), [period, items, now]);
  const days = useMemo(() => (period.mode === 'list' ? listDays(period, items, now) : []), [period, items, now]);
  const around = useMemo(
    () => (context.view === null ? [] : viewItems(context.view, nameOf, now)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `nameOf` is made of `projects`.
    [context.view, projects, now],
  );
  const picked = items.find((item) => item.key === selected) ?? null;
  const notes = readingNotes(reading, period);
  const lead = reminders.view === null ? ALERT_BEFORE_MS : reminders.view.reminderMinutes * 60_000;

  return (
    <section className="agenda-space" aria-label="Agenda">
      <header className="space-head">
        <h1>Agenda</h1>
        {view === null ? null : (
          <>
            <span className="space-count">{plural(view.meetings.length, 'réunion')}</span>
            <span className="space-count">{plural(view.occurrences.length, 'exécution')}</span>
            {view.calendar.fetchedAt === null ? null : (
              <span className="space-count">calendrier lu à {clock(view.calendar.fetchedAt)}</span>
            )}
          </>
        )}
      </header>
      <AgendaBar
        period={period}
        filters={filters}
        onToday={onToday}
        onShift={onShift}
        onMode={onMode}
        onFilter={onFilter}
        reminders={reminders}
      />
      {notes.map((note) =>
        note.error ? (
          <p key={note.text} className="form-error space-error" role="alert">
            {note.text}
            {note.detail === undefined ? null : <span className="space-error-note">{note.detail}</span>}
          </p>
        ) : (
          <p key={note.text} className="hint agenda-hint">
            {note.text}
          </p>
        ),
      )}
      {view === null && reading.failure === null ? (
        <p className="empty-hint" role="status">
          Chargement…
        </p>
      ) : null}
      <div className="space-split">
        <AgendaSide
          period={period}
          now={now}
          calendar={view?.calendar ?? context.view?.calendar ?? null}
          ready={context.view !== null}
          failure={context.failure}
          templates={templateRows(context.view?.items ?? [])}
          upcoming={upcomingRows(around, now)}
          missed={missedRows(around, now)}
          todos={todos === null ? null : todoRows(todos, now)}
          todosFailure={todosFailure}
          onPickDay={onAnchor}
          onGoTo={onGoTo}
        />
        {period.mode === 'month' ? (
          <AgendaMonth columns={columns} anchor={period.anchor} onPickDay={onOpenDay} />
        ) : period.mode === 'list' ? (
          <AgendaList days={days} selected={picked?.key ?? null} onSelect={onSelect} />
        ) : (
          <AgendaGrid columns={columns} selected={picked?.key ?? null} onSelect={onSelect} />
        )}
        <AgendaInspector item={picked} now={now} leadMs={lead} />
      </div>
    </section>
  );
}

export function AgendaSpace() {
  const now = useNow();
  const { projects, sessions } = useStore();
  const todos = useTodos();
  const [mode, setMode] = useState<AgendaMode>('week');
  const [anchor, setAnchor] = useState(() => startOfDay(Date.now()));
  const [selected, setSelected] = useState<string | null>(null);
  const [filters, setFilters] = useState<ReadonlySet<AgendaFilter>>(ALL_FILTERS);
  const period = useMemo(() => periodOf(mode, anchor), [mode, anchor]);
  const reading = useAgendaReading(period);
  // The left column reads its own days, so that « À venir » and « Non lancées » do not follow the period of the screen.
  const today = startOfDay(now);
  const around = useMemo(() => contextPeriod(today), [today]);
  const context = useAgendaReading(around);
  const reminders = useReminders();
  // [SPEC-UI-11] « Open » on a meeting of the palette: the screen goes to the day of the meeting and picks it. A meeting
  // belongs to no project, so this screen holds it whatever the scope; the grid shows it as soon as it is read.
  const focus = usePendingFocus('agenda');
  useEffect(() => {
    if (focus === null) return;
    consumeFocus(focus.seq);
    const start = meetingStart(focus.key);
    if (start === null) return;
    setAnchor(startOfDay(start));
    setSelected(meetingKeyOf(focus.key));
  }, [focus]);

  return (
    <AgendaScreen
      period={period}
      now={now}
      reading={reading}
      context={context}
      reminders={reminders}
      projects={projects}
      sessions={sessions}
      todos={todos.items}
      todosFailure={todos.loadError}
      filters={filters}
      selected={selected}
      onSelect={setSelected}
      onToday={() => setAnchor(startOfDay(Date.now()))}
      onShift={(direction) => setAnchor((current) => shiftAnchor(mode, current, direction))}
      onMode={setMode}
      onFilter={(filter) =>
        setFilters((current) => {
          const next = new Set(current);
          if (!next.delete(filter)) next.add(filter);
          return next;
        })
      }
      onAnchor={(day) => setAnchor(startOfDay(day))}
      onOpenDay={(day) => {
        setAnchor(startOfDay(day));
        setMode('day');
      }}
      onGoTo={(key, at) => {
        setAnchor(startOfDay(at));
        setSelected(key);
        // The month shows counts only: a week shows the entry that was asked for.
        setMode((current) => (current === 'month' ? 'week' : current));
      }}
    />
  );
}
