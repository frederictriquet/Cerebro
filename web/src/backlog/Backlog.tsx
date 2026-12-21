import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Epic, SessionDefaults, Task } from '../../../shared/types.ts';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { LaunchSessionDialog } from '../Dialog.tsx';
import { useEpicRuns } from '../epic-runs.ts';
import { consumeFocus, usePendingFocus } from '../focus-request.ts';
import { errorMessage, plural } from '../format.ts';
import { useStore } from '../store.tsx';
import { BacklogContext, type BacklogScope } from './context.ts';
import { EpicInspector } from './EpicInspector.tsx';
import { ListBody } from './ListBody.tsx';
import { ListFilters } from './ListFilters.tsx';
import {
  ALL_EPICS,
  backlogList,
  epicFilter,
  focusTask,
  OPEN_VIEW,
  pickSelection,
  revealTask,
  type ListView,
  type Selection,
} from './list-model.ts';
import { epicPrompt, taskLabel } from './tasks.ts';
import { TaskComposer } from './TaskComposer.tsx';
import { TaskInspector } from './TaskInspector.tsx';
import { TaskTable } from './TaskTable.tsx';
import './backlog.css';

// [SPEC-UI-6] The Tâches space of a project: the epics and their tasks as a list, the inspector of the selected
// line at its right, and the one-line entry above.
export function Backlog({ projectId }: { projectId: string }) {
  const { tasks, epics, startTask, startCommandTask, startEpic, deleteCompletedBacklog } = useStore();
  const projectTasks = useMemo(() => tasks.filter((t) => t.projectId === projectId), [tasks, projectId]);
  const ownEpics = useMemo(() => epics.filter((e) => e.projectId === projectId), [epics, projectId]);
  const [view, setView] = useState<ListView>(OPEN_VIEW);
  const [picked, setPicked] = useState<Selection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<Task | null>(null);
  const [startingEpic, setStartingEpic] = useState<{ epic: Epic; prompt: string } | null>(null);
  const [launching, setLaunching] = useState<Set<string>>(() => new Set());
  const [commandActive, setCommandActiveSet] = useState<ReadonlySet<string>>(() => new Set());
  const list = useMemo(() => backlogList(projectTasks, ownEpics, view), [projectTasks, ownEpics, view]);
  // The last run of each epic, read once for the lines of every grouping.
  const { runs } = useEpicRuns(useMemo(() => ownEpics.map((epic) => epic.id), [ownEpics]));
  const selection = pickSelection(list, picked);
  const selectedEpic = selection?.kind === 'epic' ? ownEpics.find((e) => e.id === selection.id) : undefined;
  const selectedTask = selection?.kind === 'task' ? projectTasks.find((t) => t.id === selection.id) : undefined;

  // [SPEC-UI-11] « Open » on a task of the palette: the project that holds it picks it, and the filters that hid it let
  // go. A project that does not hold it leaves the request for the right one.
  const focus = usePendingFocus('tasks');
  useEffect(() => {
    const target = focus === null ? null : focusTask(projectTasks, focus.key);
    if (focus === null || target === null) return;
    consumeFocus(focus.seq);
    setView(revealTask(view, target.task, ownEpics));
    setPicked(target.selection);
  }, [focus, projectTasks, ownEpics, view]);

  // The dialog closes on validation; the backlog keeps track of the launch.
  const launch = async (id: string, action: () => Promise<unknown>): Promise<void> => {
    setError(null);
    setLaunching((current) => new Set(current).add(id));
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err, 'Lancement impossible'));
      throw err;
    } finally {
      setLaunching((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  const deleteDone = (): void => {
    setError(null);
    void deleteCompletedBacklog(projectId).catch((err: unknown) =>
      setError(errorMessage(err, 'Suppression impossible')),
    );
  };

  const setCommandActive = useCallback((taskId: string, active: boolean): void => {
    setCommandActiveSet((current) => {
      if (current.has(taskId) === active) return current;
      const next = new Set(current);
      if (active) next.add(taskId);
      else next.delete(taskId);
      return next;
    });
  }, []);

  const scope: BacklogScope = {
    projectId,
    projectTasks,
    epics: ownEpics,
    launching,
    commandActive,
    setCommandActive,
    // A command runs without a session: nothing to set before launching it. Its start goes through launch(), which
    // shows « Lancement… » and ignores a second click until the first has finished.
    startTask: (task) => {
      if (task.execution?.type !== 'command') setStarting(task);
      else if (!launching.has(task.id)) void launch(task.id, () => startCommandTask(task.id)).catch(() => {});
    },
    // An epic made of commands only starts without session settings.
    startEpic: (epic, prompt) => {
      const members = projectTasks.filter((t) => t.epicId === epic.id && t.status !== 'done');
      if (!members.every((t) => t.execution?.type === 'command')) setStartingEpic({ epic, prompt });
      else if (!launching.has(epic.id)) void launch(epic.id, () => startEpic(epic.id)).catch(() => {});
    },
    reportError: setError,
  };

  const empty = list.groups.length === 0 && list.loose.length === 0 && list.sections.length === 0;
  // What the button deletes is the finished tasks of the project: it shows when they are all in the list.
  const deletesWhatShows = view.statuses.has('done') && epicFilter(view, ownEpics) === ALL_EPICS && list.done > 0;
  return (
    <BacklogContext.Provider value={scope}>
      <section className="backlog-space" aria-label="Tâches">
        <header className="space-head">
          <h1>Tâches</h1>
          <span className="space-count">{plural(list.open, 'tâche ouverte', 'tâches ouvertes')}</span>
          {deletesWhatShows ? (
            <DelayedActionButton onAction={deleteDone}>Supprimer toutes les terminées</DelayedActionButton>
          ) : null}
        </header>
        {projectTasks.length > 0 ? (
          <ListFilters view={view} counts={list.byStatus} epics={ownEpics} onChange={setView} />
        ) : null}
        <TaskComposer key={projectId} />
        {error ? (
          <p className="form-error space-error" role="alert">
            {error}
          </p>
        ) : null}
        {empty && projectTasks.length === 0 ? (
          <p className="empty-hint">
            Aucune tâche. Sélectionnez du texte dans un terminal, ou demandez à l'agent de mettre ses findings dans le
            backlog.
          </p>
        ) : empty ? (
          <p className="empty-hint">
            Aucune tâche ne correspond à ces filtres.{' '}
            <button type="button" className="btn" onClick={() => setView(OPEN_VIEW)}>
              Remettre les filtres
            </button>
          </p>
        ) : (
          <div className="space-split">
            <div className="task-table-wrap">
              <TaskTable>
                <ListBody
                  list={list}
                  grouping={view.grouping}
                  epics={ownEpics}
                  runs={runs}
                  selection={selection}
                  onSelect={setPicked}
                />
              </TaskTable>
            </div>
            {selectedEpic || selectedTask ? (
              <aside className="space-inspector" aria-label={selectedEpic ? 'Epic' : 'Tâche'}>
                {selectedEpic ? <EpicInspector key={selectedEpic.id} epic={selectedEpic} /> : null}
                {selectedTask ? <TaskInspector key={selectedTask.id} task={selectedTask} /> : null}
              </aside>
            ) : null}
          </div>
        )}
        {starting ? (
          <LaunchSessionDialog
            title={`Traiter : ${taskLabel(starting, 80)}`}
            projectId={projectId}
            epicId={starting.epicId}
            initialPrompt={starting.text}
            onClose={() => setStarting(null)}
            onLaunch={async (spec) => {
              setStarting(null);
              await launch(starting.id, () => startTask(starting.id, spec));
            }}
          />
        ) : null}
        {startingEpic ? (
          <StartEpicDialog
            projectId={projectId}
            epic={startingEpic.epic}
            initialPrompt={startingEpic.prompt}
            onClose={() => setStartingEpic(null)}
            onLaunch={async (spec) => {
              setStartingEpic(null);
              await launch(startingEpic.epic.id, () => startEpic(startingEpic.epic.id, spec));
            }}
          />
        ) : null}
      </section>
    </BacklogContext.Provider>
  );
}

function StartEpicDialog({
  projectId,
  epic,
  initialPrompt,
  onClose,
  onLaunch,
}: {
  projectId: string;
  epic: Epic;
  initialPrompt: string;
  onClose: () => void;
  onLaunch: (spec: SessionDefaults & { singleSession: boolean }) => Promise<void>;
}) {
  const [singleSession, setSingleSession] = useState(false);
  const promptFor = useCallback(() => epicPrompt(epic, singleSession), [epic, singleSession]);
  return (
    <LaunchSessionDialog
      title={`Traiter l'epic : ${epic.title.slice(0, 80)}`}
      projectId={projectId}
      epicId={epic.id}
      initialPrompt={initialPrompt}
      promptFor={promptFor}
      onClose={onClose}
      onLaunch={(spec) => onLaunch({ ...spec, singleSession })}
    >
      <label className="task-command-check">
        <input type="checkbox" checked={singleSession} onChange={(event) => setSingleSession(event.target.checked)} />
        <span>
          Même session LLM pour tout l’epic — conserve la même conversation d’une étape à l’autre (l’éventuelle étape de
          review reste dans une session dédiée).
        </span>
      </label>
    </LaunchSessionDialog>
  );
}
