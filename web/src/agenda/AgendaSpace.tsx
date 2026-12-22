import { useEffect, useMemo, useRef, useState } from 'react';
import type { LabelledItem, ScheduledItemInput, ScheduledItemPatch } from '../../../shared/scheduled.ts';
import type { TodoItem } from '../../../shared/todos.ts';
import type { Epic, Project, Session, Task } from '../../../shared/types.ts';
import { projectThreshold } from '../backlog/triage-cell.ts';
import { ALERT_BEFORE_MS, clock } from '../calendar.ts';
import { consumeFocus, PLAN_RECURRING, planEpicId, planTaskId, usePendingFocus } from '../focus-request.ts';
import { errorMessage, plural } from '../format.ts';
import { startOfDay } from '../home/model.ts';
import { useMachineInfo } from '../MachineSwitcher.tsx';
import { useNow } from '../polling.tsx';
import { useMachine } from '../route.ts';
import { useStore } from '../store.tsx';
import { useTodos } from '../todos-state.tsx';
import { updateTodo } from '../todos.ts';
import '../frame/space.css';
import './agenda.css';
import { AgendaBar } from './AgendaBar.tsx';
import { AgendaEditor, type EditorActions } from './AgendaEditor.tsx';
import { AgendaGrid } from './AgendaGrid.tsx';
import { AgendaInspector, FoldedList, type InspectorActions } from './AgendaInspector.tsx';
import { AgendaList } from './AgendaList.tsx';
import { AgendaMonth } from './AgendaMonth.tsx';
import { AgendaSide } from './AgendaSide.tsx';
import {
  dropNotice,
  dropProblem,
  plannableRow,
  plannableTasks,
  type DragHandlers,
  type DragPayload,
  type DropReport,
} from './drop-model.ts';
import {
  ALL_FILTERS,
  filterCounts,
  filterItems,
  gridDays,
  listDays,
  meetingKeyOf,
  meetingStart,
  spanBars,
  viewItems,
  type AgendaFilter,
  type FoldedGroup,
} from './grid-model.ts';
import {
  draftOfItem,
  epicDraft,
  horizonPeriod,
  inputOf,
  newDraft,
  nextRuns,
  patchOf,
  planStart,
  recurringDraft,
  taskDraft,
  type EditorDraft,
} from './editor-model.ts';
import { periodOf, shiftAnchor, type AgendaMode, type Period } from './period.ts';
import { readingNotes } from './reading-notes.ts';
import { confirmRun, createItem, deleteItem, moveRun, runItemNow, skipRun, updateItem } from './schedule-api.ts';
import { contextPeriod, missedRows, templateRows, todoRows, upcomingRows } from './side-model.ts';
import { useAgendaReading, type AgendaReading } from './useAgendaReading.ts';
import { useReminders, type Reminders } from './use-reminders.ts';

/** The stored item with that id, from the readings that list the items; null for a new one or one that is gone. */
function storedItem(id: string | null, ...lists: (readonly LabelledItem[] | undefined)[]): LabelledItem | null {
  if (id === null) return null;
  for (const list of lists) {
    const found = list?.find((item) => item.id === id);
    if (found !== undefined) return found;
  }
  return null;
}

/** The editor that is open: the form to start from, and a key that tells one opening from another. */
export interface EditorState {
  key: string;
  draft: EditorDraft;
}

/** Everything the screen writes: the inspector's buttons and the editor's, each rejecting with the message to show. */
export type ScreenActions = InspectorActions & EditorActions;

/**
 * [SPEC-UI-7] [SPEC-AG-6] The Agenda screen of a period: the bar, what the reading says, the left column, the week, day,
 * month or list, and the inspector of what is picked (or the editor of an item). It draws what it is given:
 * `AgendaSpace` reads, writes and keeps the choices.
 */
export function AgendaScreen({
  period,
  now,
  reading,
  context,
  reminders,
  projects,
  sessions,
  epics,
  tasks,
  machineName,
  todos,
  todosFailure,
  filters,
  selected,
  editing,
  horizon,
  actions,
  drag,
  report,
  onSelect,
  onToday,
  onShift,
  onMode,
  onFilter,
  onAnchor,
  onOpenDay,
  onGoTo,
  onPlan,
  onEdit,
  onPlanTask,
  onDuplicate,
  onCloseEditor,
}: {
  period: Period;
  now: number;
  reading: AgendaReading;
  /** The reading of the days around today, for the left column: what comes next, what was missed, the models. */
  context: AgendaReading;
  reminders: Reminders;
  projects: readonly Project[];
  /** The sessions of the machine: those that no item started are « non planifiées ». */
  sessions: readonly Session[];
  epics: readonly Epic[];
  /** The tasks of the machine: those that an agent can run alone are « planifiables ». */
  tasks: readonly Task[];
  /** The machine the screen is on, named in the editor. */
  machineName: string;
  /** The to-do list of the machine; null before it is read. */
  todos: readonly TodoItem[] | null;
  todosFailure: string | null;
  filters: ReadonlySet<AgendaFilter>;
  selected: string | null;
  /** The editor, when it is open: it takes the place of the inspector. */
  editing: EditorState | null;
  /** The reading of the days to come, read while the editor is open: the runs of the item it changes. */
  horizon: AgendaReading;
  actions: ScreenActions;
  /** What a drag carries and where it ends: the grid and the left column draw and take it. */
  drag: DragHandlers;
  /** What the last drop did or why it was refused; null before any. */
  report: DropReport | null;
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
  /** « Planifier »: a new item in the editor. */
  onPlan: () => void;
  /** A model of the left column opens in the editor. */
  onEdit: (itemId: string) => void;
  /** A task of « Planifiables » opens in the editor: the way to pick its hour without a drag. */
  onPlanTask: (taskId: string) => void;
  /** « Dupliquer »: the copy of a model, as a new form. */
  onDuplicate: (draft: EditorDraft) => void;
  onCloseEditor: () => void;
}) {
  const { view } = reading;
  const nameOf = (id: string | null): string | null => projects.find((project) => project.id === id)?.name ?? null;
  const everything = useMemo(
    () => (view === null ? [] : viewItems(view, nameOf, now, sessions)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `nameOf` is made of `projects`.
    [view, projects, now, sessions],
  );
  const items = useMemo(() => filterItems(everything, filters), [everything, filters]);
  // What each filter would show, whatever is on: the chips of the bar say it.
  const counts = useMemo(() => (view === null ? null : filterCounts(everything)), [view, everything]);
  const columns = useMemo(() => gridDays(period, items, now), [period, items, now]);
  const spans = useMemo(() => spanBars(columns, view?.spans ?? []), [columns, view]);
  // The entries a « +N » of the grid folds, listed in the inspector until another entry is picked.
  const [folded, setFolded] = useState<FoldedGroup | null>(null);
  const select = (key: string | null): void => {
    setFolded(null);
    onSelect(key);
  };
  const days = useMemo(() => (period.mode === 'list' ? listDays(period, items, now) : []), [period, items, now]);
  const around = useMemo(
    () => (context.view === null ? [] : viewItems(context.view, nameOf, now)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `nameOf` is made of `projects`.
    [context.view, projects, now],
  );
  const plannable = useMemo(
    () =>
      plannableTasks(tasks, context.view?.items ?? []).map((task) =>
        plannableRow(task, nameOf(task.projectId), projectThreshold(projects, task.projectId)),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `nameOf` is made of `projects`.
    [tasks, context.view, projects],
  );
  const picked = items.find((item) => item.key === selected) ?? null;
  const notes = readingNotes(reading, period);
  const lead = reminders.view === null ? ALERT_BEFORE_MS : reminders.view.reminderMinutes * 60_000;

  return (
    <section className="agenda-space" aria-label="Agenda">
      <header className="space-head sr-only">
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
        onPlan={onPlan}
        reminders={reminders}
        counts={counts}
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
          plannable={plannable}
          todos={todos === null ? null : todoRows(todos, now)}
          todosFailure={todosFailure}
          drag={drag}
          onPickDay={onAnchor}
          onGoTo={onGoTo}
          onEdit={onEdit}
          onRunNow={actions.runNow}
          onPlanTask={onPlanTask}
        />
        <div className="agenda-main">
          {period.mode === 'month' ? (
            <AgendaMonth columns={columns} anchor={period.anchor} onPickDay={onOpenDay} />
          ) : period.mode === 'list' ? (
            <AgendaList days={days} selected={picked?.key ?? null} onSelect={select} />
          ) : (
            <AgendaGrid
              columns={columns}
              spans={spans}
              selected={picked?.key ?? null}
              now={now}
              drag={drag}
              onSelect={select}
              onMore={setFolded}
            />
          )}
          {report === null ? null : report.error ? (
            <p className="form-error agenda-report" role="alert">
              {report.text}
            </p>
          ) : (
            <p className="hint agenda-report" role="status">
              {report.text}
            </p>
          )}
        </div>
        {editing === null ? (
          folded === null ? (
            <AgendaInspector item={picked} now={now} leadMs={lead} actions={actions} />
          ) : (
            <FoldedList group={folded} onPick={select} />
          )
        ) : (
          <AgendaEditor
            key={editing.key}
            initial={editing.draft}
            item={storedItem(editing.draft.itemId, view?.items, context.view?.items)}
            now={now}
            machineName={machineName}
            projects={projects}
            sessions={sessions}
            epics={epics}
            next={editing.draft.itemId === null ? [] : nextRuns(horizon.view, editing.draft.itemId, now)}
            actions={actions}
            onClose={onCloseEditor}
            onDuplicate={onDuplicate}
          />
        )}
      </div>
    </section>
  );
}

export function AgendaSpace() {
  const now = useNow();
  const { projects, sessions, epics, tasks } = useStore();
  const todos = useTodos();
  const machine = useMachine();
  const machineInfo = useMachineInfo();
  const machineName =
    machine === null
      ? (machineInfo?.local.name ?? 'Cette machine')
      : (machineInfo?.remotes.find((remote) => remote.id === machine)?.name ?? machine);
  const [mode, setMode] = useState<AgendaMode>('week');
  const [anchor, setAnchor] = useState(() => startOfDay(Date.now()));
  const [selected, setSelected] = useState<string | null>(null);
  const [filters, setFilters] = useState<ReadonlySet<AgendaFilter>>(ALL_FILTERS);
  const [editing, setEditing] = useState<EditorState | null>(null);
  const [dragging, setDragging] = useState<DragPayload | null>(null);
  const [report, setReport] = useState<DropReport | null>(null);
  const openings = useRef(0);
  const open = (draft: EditorDraft): void => {
    openings.current += 1;
    setEditing({ key: `${draft.itemId ?? 'new'}#${openings.current}`, draft });
  };
  const period = useMemo(() => periodOf(mode, anchor), [mode, anchor]);
  const reading = useAgendaReading(period);
  // The left column reads its own days, so that « À venir » and « Non lancées » do not follow the period of the screen.
  const today = startOfDay(now);
  const around = useMemo(() => contextPeriod(today), [today]);
  const context = useAgendaReading(around);
  // The runs to come of the item that is changed: read while the editor holds a stored item, not otherwise.
  const horizonDays = useMemo(() => horizonPeriod(today), [today]);
  const horizon = useAgendaReading(horizonDays, editing !== null && editing.draft.itemId !== null);
  const reminders = useReminders();
  // [SPEC-UI-11] « Open » on a meeting of the palette: the screen goes to the day of the meeting and picks it. A meeting
  // belongs to no project, so this screen holds it whatever the scope; the grid shows it as soon as it is read.
  const focus = usePendingFocus('agenda');
  useEffect(() => {
    if (focus === null) return;
    const taskId = planTaskId(focus.key);
    const epicId = planEpicId(focus.key);
    // « Planifier… » of the inspector of a task, « À une heure… » of an epic: the editor opens on its item when it has
    // one, on a new item otherwise. Whether it has one is told by the reading of the items: the request waits for it
    // (it expires after 10 s).
    const planning = taskId !== null || epicId !== null;
    if (planning && context.view === null && context.failure === null) return;
    consumeFocus(focus.seq);
    if (planning) {
      const item = context.view?.items.find((candidate) =>
        taskId !== null ? candidate.taskId === taskId : candidate.epicId === epicId,
      );
      const start = planStart(anchor, now);
      const task = taskId === null ? undefined : tasks.find((candidate) => candidate.id === taskId);
      const epic = epicId === null ? undefined : epics.find((candidate) => candidate.id === epicId);
      const draft =
        item !== undefined
          ? draftOfItem(item)
          : task !== undefined
            ? taskDraft(task, start)
            : epic !== undefined
              ? epicDraft(epic, start)
              : null;
      if (draft !== null) open(draft);
      return;
    }
    if (focus.key === PLAN_RECURRING) {
      // « Planifier une tâche récurrente… »: a new model in the editor, from the text typed in the palette.
      open(recurringDraft(planStart(anchor, now), projects.length === 1 ? projects[0]!.id : null, focus.text));
      return;
    }
    const start = meetingStart(focus.key);
    if (start === null) return;
    setAnchor(startOfDay(start));
    setSelected(meetingKeyOf(focus.key));
    // The request is consumed on its first run: the next renders see none, whatever else changes.
  }, [focus, anchor, now, projects, tasks, epics, context]);

  // What the screen writes. The machine tells the readings that the agenda changed; a refusal rejects with its message,
  // which the button or the editor that asked shows beside itself.
  const actions: ScreenActions = {
    edit: (item) => {
      const draft = draftOfItem(item);
      if (draft !== null) open(draft);
    },
    runNow: async (itemId) => {
      await runItemNow(itemId);
    },
    skip: async (runId) => {
      await skipRun(runId);
    },
    confirm: async (runId) => {
      await confirmRun(runId);
    },
    unplace: async (todoId) => {
      await updateTodo(todoId, { plannedAt: null });
      await todos.refresh();
    },
    resize: async (todoId, minutes) => {
      await updateTodo(todoId, { plannedMinutes: minutes });
      await todos.refresh();
    },
    save: async (draft) => {
      if (draft.itemId === null) {
        const input: ScheduledItemInput | { error: string } = inputOf(draft);
        if ('error' in input) throw new Error(input.error);
        await createItem(input);
        return;
      }
      const patch: ScheduledItemPatch | { error: string } = patchOf(draft);
      if ('error' in patch) throw new Error(patch.error);
      await updateItem(draft.itemId, patch);
    },
    remove: async (itemId) => {
      await deleteItem(itemId);
    },
  };

  // [SPEC-AG-6] What a drop writes: a task of « Planifiables » becomes an item at that hour (the hour validates it), a
  // to-do item takes the hour, an occurrence moves to it and no other. A refusal is written above the grid.
  const place = async (payload: DragPayload, at: number): Promise<string> => {
    if (payload.kind === 'todo') {
      await updateTodo(payload.id, { plannedAt: at });
      await todos.refresh();
      return dropNotice(payload, at, Date.now(), false);
    }
    if (payload.kind === 'run') {
      await moveRun(payload.id, at);
      return dropNotice(payload, at, Date.now(), false);
    }
    const task = tasks.find((candidate) => candidate.id === payload.id);
    if (task === undefined) throw new Error('Cette tâche n’existe plus');
    const input: ScheduledItemInput | { error: string } = inputOf(taskDraft(task, at));
    if ('error' in input) throw new Error(input.error);
    await createItem(input);
    return dropNotice(payload, at, Date.now(), task.execution.type === 'llm');
  };
  const drag: DragHandlers = {
    active: dragging,
    start: (payload) => {
      setDragging(payload);
      setReport(null);
    },
    end: () => setDragging(null),
    drop: (payload, at) => {
      setDragging(null);
      const problem = dropProblem(payload, at, Date.now());
      if (problem !== null) {
        setReport({ error: true, text: problem });
        return;
      }
      void place(payload, at).then(
        (text) => setReport({ error: false, text }),
        (cause: unknown) => setReport({ error: true, text: errorMessage(cause) }),
      );
    },
    refuse: (message) => {
      setDragging(null);
      setReport({ error: true, text: message });
    },
  };

  return (
    <AgendaScreen
      period={period}
      now={now}
      reading={reading}
      context={context}
      reminders={reminders}
      projects={projects}
      sessions={sessions}
      epics={epics}
      tasks={tasks}
      machineName={machineName}
      todos={todos.items}
      todosFailure={todos.loadError}
      filters={filters}
      selected={selected}
      editing={editing}
      horizon={horizon}
      actions={actions}
      drag={drag}
      report={report}
      onSelect={(key) => {
        setSelected(key);
        // Another entry takes the inspector: what was written in the editor and not saved is dropped.
        setEditing(null);
      }}
      onPlan={() => open(newDraft(planStart(anchor, now), projects.length === 1 ? projects[0]!.id : null))}
      onEdit={(itemId) => {
        const item = storedItem(itemId, reading.view?.items, context.view?.items);
        const draft = item === null ? null : draftOfItem(item);
        if (draft !== null) open(draft);
      }}
      onPlanTask={(taskId) => {
        const task = tasks.find((candidate) => candidate.id === taskId);
        if (task !== undefined) open(taskDraft(task, planStart(anchor, now)));
      }}
      onDuplicate={open}
      onCloseEditor={() => setEditing(null)}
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
        setEditing(null);
        // The month shows counts only: a week shows the entry that was asked for.
        setMode((current) => (current === 'month' ? 'week' : current));
      }}
    />
  );
}
