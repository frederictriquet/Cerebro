import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useCalendarReading } from '../agenda/useCalendar.ts';
import { createGlobalTask } from '../api.ts';
import { useGlobalBacklogReading } from '../backlog/useGlobalBacklog.ts';
import { Modal } from '../Dialog.tsx';
import { requestFocus } from '../focus-request.ts';
import { errorMessage, truncate } from '../format.ts';
import { go } from '../route.ts';
import { useStore } from '../store.tsx';
import { useTopicList } from '../topics/useTopicList.ts';
import { paletteKey } from './palette-keys.ts';
import {
  actionEntries,
  flattenSections,
  nextFilter,
  paletteEntries,
  paletteSections,
  queryTokens,
  type PaletteEntry,
  type PaletteFilter,
} from './palette-model.ts';
import { PaletteView, type PaletteFeedback } from './PaletteView.tsx';
import { runEntry, type PaletteEnv } from './run-entry.ts';
import './palette.css';

/** What « Nouvelle session avec ce texte… » asks the frame for: the window, with the text in its field. */
export interface NewSessionRequest {
  projectId: string | null;
  prompt?: string;
}

/**
 * [SPEC-UI-11] The palette: ⌘K from any screen, a search over the sessions, tasks (those of the global backlog too),
 * topics and meetings of every project, and the actions that take the typed text. `scopeProjectId` is the scope of the top bar when it opens: it is where
 * « Ajouter au backlog » writes (the global backlog for « Tous ») and the project of the new session.
 */
export function Palette({
  scopeProjectId,
  onClose,
  onNewSession,
}: {
  scopeProjectId: string | null;
  onClose: () => void;
  onNewSession: (request: NewSessionRequest) => void;
}) {
  const { sessions, tasks, epics, projects, createTask } = useStore();
  const { status, failure } = useCalendarReading();
  const { backlog, failure: backlogFailure, refresh: refreshBacklog } = useGlobalBacklogReading();
  // [SPEC-TP-7] The topics, without the items « À classer »; a machine without topics answers none.
  const topicList = useTopicList(false);
  // The clock of the window is the one of its opening: the days and the statuses do not move under the cursor.
  const [now] = useState(() => Date.now());
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<PaletteFilter>('all');
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<PaletteFeedback | null>(null);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const events = useMemo(() => (status?.enabled ? status.events : []), [status]);
  const globalTasks = useMemo(() => backlog?.tasks ?? [], [backlog]);
  const globalEpics = useMemo(() => backlog?.epics ?? [], [backlog]);
  const topics = topicList.topics;
  const entries = useMemo(
    () => paletteEntries({ sessions, tasks, epics, projects, globalTasks, globalEpics, topics, events, now }),
    [sessions, tasks, epics, projects, globalTasks, globalEpics, topics, events, now],
  );
  const scopeProject = projects.find((project) => project.id === scopeProjectId);
  const actions = useMemo(
    () => actionEntries(query, { projectId: scopeProject?.id ?? null, projectName: scopeProject?.name ?? null }),
    [query, scopeProject],
  );
  const everything = useMemo(() => paletteSections(entries, actions, query, 'all'), [entries, actions, query]);
  const sections = useMemo(
    () => (filter === 'all' ? everything : paletteSections(entries, actions, query, filter)),
    [everything, entries, actions, query, filter],
  );
  const rows = useMemo(() => flattenSections(sections), [sections]);
  const activeIndex = Math.min(active, Math.max(0, rows.length - 1));
  const tokens = useMemo(() => queryTokens(query), [query]);

  useEffect(() => {
    document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [listId, activeIndex]);

  // A click outside the window during a write is refused, and the browser moves the focus to the window: the field takes
  // it back when the write ends.
  useEffect(() => {
    if (!busy) inputRef.current?.focus();
  }, [busy]);

  // A write in flight keeps the window: closing it would lose the error of a refused write.
  const close = (): void => {
    if (!busy) onClose();
  };

  const env: PaletteEnv = {
    scopeProjectId: scopeProject?.id ?? null,
    go,
    focus: requestFocus,
    openNewSession: onNewSession,
    close: onClose,
    addTask: async (projectId, text) => {
      if (projectId === null) {
        await createGlobalTask(text, null, null);
        // The new idea is searchable at once: the global backlog is not in the store, it is read.
        void refreshBacklog();
      } else await createTask(projectId, text);
    },
  };

  const pick = (entry: PaletteEntry): void => {
    if (busy) return;
    setFeedback(null);
    const writes = entry.target.kind === 'add-task';
    if (writes) setBusy(true);
    runEntry(entry, env).then(
      (outcome) => {
        if (outcome.kind !== 'added') return;
        const where =
          outcome.projectId === null
            ? 'au backlog global'
            : `au backlog de ${projects.find((project) => project.id === outcome.projectId)?.name ?? 'ce projet'}`;
        setQuery('');
        setActive(0);
        setFeedback({ tone: 'ok', text: `Tâche ajoutée ${where} : « ${truncate(outcome.text, 70)} ».` });
        setBusy(false);
      },
      (cause: unknown) => {
        setFeedback({ tone: 'error', text: errorMessage(cause, 'Ajout au backlog impossible') });
        setBusy(false);
      },
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const key = paletteKey(
      {
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        isComposing: event.nativeEvent.isComposing,
      },
      { active: activeIndex, count: rows.length },
    );
    if (key === null) return;
    event.preventDefault();
    if (key.kind === 'move') setActive(key.to);
    else if (key.kind === 'filter') {
      setFilter(nextFilter(filter, key.backwards));
      setActive(0);
    } else if (key.kind === 'close') close();
    else if (key.kind === 'new-session') {
      const [newSession] = actions;
      if (newSession !== undefined) pick(newSession);
    } else {
      const entry = rows[activeIndex];
      if (entry !== undefined) pick(entry);
    }
  };

  const agendaError = failure ?? (status?.enabled ? status.error : null) ?? null;
  // What keeps a group from showing is told under the results, for the filters that show that group.
  const notes: string[] = [];
  if (agendaError !== null && (filter === 'all' || filter === 'agenda'))
    notes.push(`Lecture de l’agenda impossible : ${agendaError}`);
  if (backlogFailure !== null && (filter === 'all' || filter === 'tasks'))
    notes.push(`Lecture du backlog global impossible : ${backlogFailure}`);
  if (topicList.error !== null && (filter === 'all' || filter === 'topics'))
    notes.push(`Lecture des topics impossible : ${topicList.error}`);

  return (
    <Modal title="Palette de commandes" className="palette" hideTitle onClose={close}>
      <PaletteView
        listId={listId}
        inputRef={inputRef}
        query={query}
        filter={filter}
        allTotal={everything.reduce((sum, section) => sum + section.total, 0)}
        sections={sections}
        tokens={tokens}
        active={activeIndex}
        busy={busy}
        feedback={feedback}
        notes={notes}
        onQuery={(value) => {
          setQuery(value);
          setActive(0);
          setFeedback(null);
        }}
        onKeyDown={onKeyDown}
        onFilter={(next) => {
          setFilter(next);
          setActive(0);
          inputRef.current?.focus();
        }}
        onHover={setActive}
        onPick={pick}
      />
    </Modal>
  );
}
