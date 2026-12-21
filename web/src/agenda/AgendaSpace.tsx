import { useEffect, useMemo, useState } from 'react';
import type { Project } from '../../../shared/types.ts';
import { ALERT_BEFORE_MS, clock } from '../calendar.ts';
import { consumeFocus, usePendingFocus } from '../focus-request.ts';
import { plural } from '../format.ts';
import { startOfDay } from '../home/model.ts';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import '../frame/space.css';
import './agenda.css';
import { AgendaBar } from './AgendaBar.tsx';
import { AgendaGrid } from './AgendaGrid.tsx';
import { AgendaInspector } from './AgendaInspector.tsx';
import { gridDays, meetingKeyOf, meetingStart, viewItems } from './grid-model.ts';
import { periodOf, shiftAnchor, type AgendaMode, type Period } from './period.ts';
import { readingNotes } from './reading-notes.ts';
import { useAgendaReading, type AgendaReading } from './useAgendaReading.ts';
import { useReminders, type Reminders } from './use-reminders.ts';

/**
 * [SPEC-UI-7] [SPEC-AG-6] The Agenda screen of a period: the bar, what the reading says, the grid of the days and the
 * inspector of what is picked. It draws what it is given: `AgendaSpace` reads and keeps the choices.
 */
export function AgendaScreen({
  period,
  now,
  reading,
  reminders,
  projects,
  selected,
  onSelect,
  onToday,
  onShift,
  onMode,
}: {
  period: Period;
  now: number;
  reading: AgendaReading;
  reminders: Reminders;
  projects: readonly Pick<Project, 'id' | 'name'>[];
  selected: string | null;
  onSelect: (key: string | null) => void;
  onToday: () => void;
  onShift: (direction: -1 | 1) => void;
  onMode: (mode: AgendaMode) => void;
}) {
  const { view } = reading;
  const items = useMemo(
    () =>
      view === null ? [] : viewItems(view, (id) => projects.find((project) => project.id === id)?.name ?? null, now),
    [view, projects, now],
  );
  const columns = useMemo(() => gridDays(period, items, now), [period, items, now]);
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
      <AgendaBar period={period} onToday={onToday} onShift={onShift} onMode={onMode} reminders={reminders} />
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
        <AgendaGrid columns={columns} selected={picked?.key ?? null} onSelect={onSelect} />
        <AgendaInspector item={picked} now={now} leadMs={lead} />
      </div>
    </section>
  );
}

export function AgendaSpace() {
  const now = useNow();
  const { projects } = useStore();
  const [mode, setMode] = useState<AgendaMode>('week');
  const [anchor, setAnchor] = useState(() => startOfDay(Date.now()));
  const [selected, setSelected] = useState<string | null>(null);
  const period = useMemo(() => periodOf(mode, anchor), [mode, anchor]);
  const reading = useAgendaReading(period);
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
      reminders={reminders}
      projects={projects}
      selected={selected}
      onSelect={setSelected}
      onToday={() => setAnchor(startOfDay(Date.now()))}
      onShift={(direction) => setAnchor((current) => shiftAnchor(mode, current, direction))}
      onMode={setMode}
    />
  );
}
