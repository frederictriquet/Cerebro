import { useCallback, useEffect, useMemo, useState } from 'react';
import type { GlobalBacklog as GlobalBacklogData } from '../../../shared/backlog.ts';
import { getGlobalBacklog } from '../api.ts';
import { consumeFocus, usePendingFocus } from '../focus-request.ts';
import { errorMessage, plural } from '../format.ts';
import { projectPickerItems } from '../picker.ts';
import { PickerField } from '../PickerField.tsx';
import { usePolling } from '../polling.tsx';
import { readStored, writeStored } from '../storage.ts';
import { useStore } from '../store.tsx';
import { CarteBars } from './CarteBars.tsx';
import { CarteView } from './CarteView.tsx';
import { useCarteState } from './carte-state.ts';
import { GlobalBacklogContext, type GlobalScope } from './global-context.ts';
import { GlobalComposer } from './GlobalComposer.tsx';
import { GlobalEpicInspector, GlobalTaskInspector } from './GlobalInspectors.tsx';
import { GlobalEpicGroup, GlobalTaskLine } from './GlobalLines.tsx';
import { GraphFacts } from './GraphFacts.tsx';
import { shownPick, type MapPick } from './graph.ts';
import { useBacklogLaunch } from './launch.tsx';
import { ListFilters } from './ListFilters.tsx';
import {
  focusGlobalTask,
  globalBacklogList,
  OPEN_VIEW,
  pickSelection,
  type ListView,
  type Selection,
  type TaskStatus,
} from './list-model.ts';
import { ProjectInspector, ProjectSections, type ProjectPick } from './ProjectSections.tsx';
import { Pipeline } from '../pipeline/Pipeline.tsx';
import { TARGET_KEY } from './target-project.ts';
import { useTasksView } from './tasks-view.ts';
import { TasksViewToggle } from './TasksViewToggle.tsx';
import './backlog.css';

const REFRESH_MS = 15_000;

// [SPEC-UI-6] The Tâches space of the scope « Tous »: the global backlog, ideas without project, as a list, then the
// tasks of every project of the machine, a section each, with the one inspector of the line picked in either.
// « Dispatcher » moves an idea, or an epic with its tasks, into the backlog of the project chosen in « Projet cible »,
// where it becomes a task (or an epic and its tasks).
export function GlobalBacklog() {
  const { projects, tasks: machineTasks } = useStore();
  const [data, setData] = useState<GlobalBacklogData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storedTarget, setStoredTarget] = useState(() => readStored(TARGET_KEY) ?? '');
  const [picked, setPicked] = useState<Selection | null>(null);
  // The filters and the grouping of the sections of the projects, and the line picked in one of them. The line picked
  // in the global list and the one picked in a section are never both: one inspector.
  const [view, setView] = useState<ListView>(OPEN_VIEW);
  const [projectPick, setProjectPick] = useState<ProjectPick | null>(null);
  const [tasksView, setTasksView] = useTasksView();
  const carte = useCarteState(null, tasksView === 'map');
  const launch = useBacklogLaunch();

  const fetchBacklog = useCallback(() => getGlobalBacklog(), []);
  const reload = usePolling(fetchBacklog, REFRESH_MS, {
    onData: (value) => {
      setData(value);
      setError(null);
    },
    onError: (err) => setError(errorMessage(err, 'Chargement impossible')),
  });

  const act: GlobalScope['act'] = (fn, fallback) => {
    setError(null);
    void fn()
      .then(reload)
      .catch((err: unknown) => setError(errorMessage(err, fallback)));
  };

  const target = projects.some((p) => p.id === storedTarget) ? storedTarget : '';
  const activeProjects = projects.filter((project) => !project.paused);
  const pausedProjects = projects.filter((project) => project.paused);
  const epics = useMemo(() => data?.epics ?? [], [data]);
  const tasks = useMemo(() => data?.tasks ?? [], [data]);
  const list = useMemo(() => globalBacklogList(tasks, epics), [tasks, epics]);
  const selection = projectPick === null ? pickSelection(list, picked) : null;
  const selectedGroup = selection?.kind === 'epic' ? list.groups.find((g) => g.epic.id === selection.id) : undefined;
  const selectedTask = selection?.kind === 'task' ? tasks.find((t) => t.id === selection.id) : undefined;
  const scope: GlobalScope = { epics, target, act, reload, reportError: setError };
  const counts = useMemo(() => {
    const byStatus: Record<TaskStatus, number> = { todo: 0, started: 0, done: 0 };
    for (const task of machineTasks) byStatus[task.status] += 1;
    return byStatus;
  }, [machineTasks]);
  const pickGlobal = (next: Selection): void => {
    setProjectPick(null);
    setPicked(next);
  };
  // A line of a section of the list, or a card or a lane head of the map: both read the same pick, so that the two views
  // agree when the choice of view changes.
  const pickInProject = (pick: MapPick): void => {
    setPicked(null);
    setProjectPick(pick);
  };

  // [SPEC-UI-11] « Open » on a task of the global backlog in the palette: the list picks it once it has read the
  // backlog. A project task asked for while this space was still on screen is left for the project that holds it.
  const focus = usePendingFocus('tasks');
  useEffect(() => {
    const target = focus === null ? null : focusGlobalTask(tasks, focus.key);
    if (focus === null || target === null) return;
    consumeFocus(focus.seq);
    setPicked(target);
  }, [focus, tasks]);

  // What an inspector would show: a line or an epic of the global list, or a line or a card of a project. With none the
  // list or the map takes the whole width.
  const inspected = Boolean(selectedGroup || selectedTask || projectPick);
  // [SPEC-PL-10] The Pipeline fills the space: the global backlog, its composer and the head are in the list.
  if (tasksView === 'pipeline' && machineTasks.length > 0)
    return (
      <GlobalBacklogContext.Provider value={scope}>
        <section className="backlog-space pipeline-space" aria-label="Pipeline des projets">
          <Pipeline projectId={null} />
          {launch.dialogs}
        </section>
      </GlobalBacklogContext.Provider>
    );
  return (
    <GlobalBacklogContext.Provider value={scope}>
      <section className="backlog-space list-space" aria-label="Backlog global">
        {/* [SPEC-UI-6] The views and their tools are at the root of the space, above the panels, as in a project. */}
        {tasksView === 'map' && carte.graph !== null ? (
          <CarteBars
            graph={carte.graph}
            options={carte.options}
            onOptions={carte.setOptions}
            allProjects
            head={<TasksViewToggle view={tasksView} onChange={setTasksView} />}
          />
        ) : (
          <div className="tasks-bars">
            <div className="list-toolbar">
              <TasksViewToggle view={tasksView} onChange={setTasksView} />
              {tasksView === 'list' && machineTasks.length > 0 ? (
                <>
                  <span className="list-vsep" aria-hidden="true" />
                  <ListFilters view={view} counts={counts} epics={[]} onChange={setView} />
                </>
              ) : null}
            </div>
          </div>
        )}
        {error ? (
          <p className="form-error space-error" role="alert">
            {error}
          </p>
        ) : null}
        {launch.error ? (
          <p className="form-error space-error" role="alert">
            {launch.error}
          </p>
        ) : null}
        <div className={inspected ? 'list-split' : 'list-split no-inspector'}>
          <div className="all-lists">
            <section className="list-panel ideas-panel" aria-label="Idées en attente de dispatch">
              <header className="space-head">
                <h1>Tâches</h1>
                {data !== null ? (
                  <span className="space-count">
                    {plural(list.total, 'tâche en attente de dispatch', 'tâches en attente de dispatch')}
                  </span>
                ) : null}
                <PickerField
                  label="Projet cible"
                  value={projects.find((project) => project.id === target)?.name ?? 'Choisir un projet…'}
                  items={projectPickerItems([...activeProjects, ...pausedProjects])}
                  placeholder="Rechercher un projet…"
                  onPick={(item) => {
                    setStoredTarget(item.id);
                    writeStored(TARGET_KEY, item.id);
                  }}
                />
              </header>
              <GlobalComposer />
              {data !== null && list.groups.length === 0 && list.loose.length === 0 ? (
                <p className="empty-hint">
                  Aucune idée en attente. Notez-les ici, puis dispatchez-les dans le projet qui doit les traiter.
                </p>
              ) : (
                <ul className="backlog-list">
                  {list.groups.map((group) => (
                    <GlobalEpicGroup key={group.epic.id} group={group} selection={selection} onSelect={pickGlobal} />
                  ))}
                  {list.groups.length > 0 && list.loose.length > 0 ? (
                    <li className="backlog-loose-head">
                      <h2>Sans epic</h2>
                    </li>
                  ) : null}
                  {list.loose.length > 0 ? (
                    <li className="backlog-loose">
                      <ul className="task-lines">
                        {list.loose.map((task) => (
                          <GlobalTaskLine
                            key={task.id}
                            task={task}
                            selected={selection?.kind === 'task' && selection.id === task.id}
                            onSelect={() => pickGlobal({ kind: 'task', id: task.id })}
                          />
                        ))}
                      </ul>
                    </li>
                  ) : null}
                </ul>
              )}
            </section>
            {machineTasks.length > 0 ? (
              tasksView === 'list' ? (
                <ProjectSections
                  view={view}
                  scopeFor={launch.scopeFor}
                  picked={projectPick}
                  onPick={pickInProject}
                  onReset={() => setView(OPEN_VIEW)}
                />
              ) : carte.graph !== null && carte.layout !== null ? (
                <CarteView
                  graph={carte.graph}
                  layout={carte.layout}
                  options={carte.options}
                  pick={shownPick(carte.graph, projectPick)}
                  onPick={pickInProject}
                  allProjects
                />
              ) : null
            ) : null}
          </div>
          {inspected ? (
            <aside
              className="space-inspector"
              aria-label={(selectedGroup ?? projectPick?.selection.kind === 'epic') ? 'Epic' : 'Tâche'}
            >
              {selectedGroup ? (
                <GlobalEpicInspector
                  key={selectedGroup.epic.id}
                  epic={selectedGroup.epic}
                  taskCount={selectedGroup.shown.length}
                />
              ) : null}
              {selectedTask ? <GlobalTaskInspector key={selectedTask.id} task={selectedTask} /> : null}
              {projectPick ? (
                <ProjectInspector pick={projectPick} scopeFor={launch.scopeFor} onClose={() => setProjectPick(null)}>
                  {carte.graph !== null && projectPick.selection.kind === 'task' ? (
                    <GraphFacts graph={carte.graph} taskId={projectPick.selection.id} />
                  ) : null}
                </ProjectInspector>
              ) : null}
            </aside>
          ) : null}
        </div>
        {launch.dialogs}
      </section>
    </GlobalBacklogContext.Provider>
  );
}
