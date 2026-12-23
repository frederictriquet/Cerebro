import { useEffect, useMemo, useState } from 'react';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { useEpicRuns } from '../epic-runs.ts';
import { consumeFocus, usePendingFocus } from '../focus-request.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import { CarteBars } from './CarteBars.tsx';
import { CarteView } from './CarteView.tsx';
import { useCarteState } from './carte-state.ts';
import { BacklogContext } from './context.ts';
import { EpicInspector } from './EpicInspector.tsx';
import { GraphFacts } from './GraphFacts.tsx';
import { pickOnMap, type MapPick } from './graph.ts';
import { Pipeline } from '../pipeline/Pipeline.tsx';
import { useBacklogLaunch } from './launch.tsx';
import { ListBody } from './ListBody.tsx';
import { ListLegend } from './ListLegend.tsx';
import { ListToolbar } from './ListToolbar.tsx';
import {
  ALL_EPICS,
  backlogList,
  epicFilter,
  focusTask,
  listedEpicIds,
  OPEN_VIEW,
  pickSelection,
  revealTask,
  type ListView,
  type Selection,
} from './list-model.ts';
import { ProjectInspector } from './ProjectSections.tsx';
import { TaskComposer } from './TaskComposer.tsx';
import { TaskInspector } from './TaskInspector.tsx';
import { TaskTable } from './TaskTable.tsx';
import { useTasksView } from './tasks-view.ts';
import { TasksViewToggle } from './TasksViewToggle.tsx';
import './backlog.css';

const CLOSED = 'closed';

// [SPEC-UI-6] The Tâches space of a project: the epics and their tasks as a list, or the dependencies as a map
// ([SPEC-DP-4]), the inspector of the selected line or card at its right, and the one-line entry above the list.
export function Backlog({ projectId }: { projectId: string }) {
  const { tasks, epics, deleteCompletedBacklog } = useStore();
  const projectTasks = useMemo(() => tasks.filter((t) => t.projectId === projectId), [tasks, projectId]);
  const ownEpics = useMemo(() => epics.filter((e) => e.projectId === projectId), [epics, projectId]);
  const [view, setView] = useState<ListView>(OPEN_VIEW);
  // `CLOSED`: the inspector was closed with its ×; it opens again with the next line picked.
  const [picked, setPicked] = useState<Selection | typeof CLOSED | null>(null);
  const [tasksView, setTasksView] = useTasksView();
  const carte = useCarteState(projectId, tasksView === 'map');
  const launch = useBacklogLaunch();
  const list = useMemo(() => backlogList(projectTasks, ownEpics, view), [projectTasks, ownEpics, view]);
  // The last run of each epic the list shows, read once for the lines of every grouping.
  const { runs } = useEpicRuns(listedEpicIds(list, ownEpics));
  const selection = picked === CLOSED ? null : pickSelection(list, picked);
  const pickedLine = picked === CLOSED ? null : picked;
  const selectedEpic = selection?.kind === 'epic' ? ownEpics.find((e) => e.id === selection.id) : undefined;
  const selectedTask = selection?.kind === 'task' ? projectTasks.find((t) => t.id === selection.id) : undefined;
  // On the map the pick may be a card of another project, so it carries its project; until a card is picked there, what
  // the list had picked stays picked.
  // The × closed the inspector: the map no longer falls back on its default card (the first of the critical path) until
  // a card is picked on it or a line in the list.
  const mapPick: MapPick | null =
    carte.graph === null || (picked === CLOSED && carte.picked === null)
      ? null
      : pickOnMap(carte.graph, carte.picked ?? (pickedLine === null ? null : { projectId, selection: pickedLine }));

  // [SPEC-UI-11] « Open » on a task of the palette: the project that holds it picks it, and the filters that hid it let
  // go. A project that does not hold it leaves the request for the right one.
  const focus = usePendingFocus('tasks');
  useEffect(() => {
    const target = focus === null ? null : focusTask(projectTasks, focus.key);
    if (focus === null || target === null) return;
    consumeFocus(focus.seq);
    // The list is where the filters let go of a task: the map yields to it.
    setTasksView('list');
    setView(revealTask(view, target.task, ownEpics));
    setPicked(target.selection);
  }, [focus, projectTasks, ownEpics, view, setTasksView]);

  const deleteDone = (): void => {
    launch.setError(null);
    void deleteCompletedBacklog(projectId).catch((err: unknown) =>
      launch.setError(errorMessage(err, 'Suppression impossible')),
    );
  };

  const scope = launch.scopeFor(projectId, projectTasks, ownEpics);

  const empty = list.groups.length === 0 && list.loose.length === 0 && list.sections.length === 0;
  // What the button deletes is the finished tasks of the project: it shows when they are all in the list.
  const deletesWhatShows = view.statuses.has('done') && epicFilter(view, ownEpics) === ALL_EPICS && list.done > 0;
  const asList = tasksView === 'list';
  const asPipeline = tasksView === 'pipeline';
  const withInspector = selectedEpic !== undefined || selectedTask !== undefined;
  const loose = projectTasks.filter((t) => t.epicId === null || !ownEpics.some((e) => e.id === t.epicId)).length;
  // A pick on the map: the list keeps the pick of its own project, so that the two views agree when one comes back.
  const onMapPick = (pick: MapPick): void => {
    carte.setPicked(pick);
    if (pick.projectId === projectId) setPicked(pick.selection);
  };
  // [SPEC-PL-10] The Pipeline fills the space: no head, no composer above it (its strip holds the views and « Nouvelle tâche »).
  if (asPipeline)
    return (
      <BacklogContext.Provider value={scope}>
        <section className="backlog-space pipeline-space" aria-label="Tâches">
          <Pipeline projectId={projectId} />
          {launch.dialogs}
        </section>
      </BacklogContext.Provider>
    );
  // [SPEC-UI-6] The Liste is one panel as the mockup draws it: the bars, the entry of a task, the table and its legend,
  // with the inspector of the selected line in a panel at its right. Both fill the height and scroll by themselves.
  const error = launch.error ? (
    <p className="form-error space-error" role="alert">
      {launch.error}
    </p>
  ) : null;
  if (asList)
    return (
      <BacklogContext.Provider value={scope}>
        <section className="backlog-space list-space" aria-label="Tâches">
          <ListToolbar
            projectId={projectId}
            tasksView={tasksView}
            onTasksView={setTasksView}
            view={view}
            counts={list.byStatus}
            triageCounts={list.byTriage}
            epics={ownEpics}
            onChange={setView}
            withFilters={projectTasks.length > 0}
          >
            {deletesWhatShows ? (
              <DelayedActionButton onAction={deleteDone}>Supprimer toutes les terminées</DelayedActionButton>
            ) : null}
          </ListToolbar>
          {error}
          <div className={withInspector ? 'list-split' : 'list-split no-inspector'}>
            <section className="list-panel" aria-label="Liste des tâches">
              <TaskComposer key={projectId} />
              <div className="list-scroll">
                {empty && projectTasks.length === 0 ? (
                  <p className="empty-hint">
                    Aucune tâche. Sélectionnez du texte dans un terminal, ou demandez à l'agent de mettre ses findings
                    dans le backlog.
                  </p>
                ) : empty ? (
                  <p className="empty-hint">
                    Aucune tâche ne correspond à ces filtres.{' '}
                    <button type="button" className="btn" onClick={() => setView(OPEN_VIEW)}>
                      Remettre les filtres
                    </button>
                  </p>
                ) : (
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
                )}
              </div>
              {projectTasks.length > 0 ? (
                <ListLegend tasks={projectTasks.length} epics={ownEpics.length} loose={loose} />
              ) : null}
            </section>
            {withInspector ? (
              <aside className="space-inspector" aria-label={selectedEpic ? 'Epic' : 'Tâche'}>
                {selectedEpic ? <EpicInspector key={selectedEpic.id} epic={selectedEpic} /> : null}
                {selectedTask ? (
                  <TaskInspector key={selectedTask.id} task={selectedTask} onClose={() => setPicked(CLOSED)} />
                ) : null}
              </aside>
            ) : null}
          </div>
          {launch.dialogs}
        </section>
      </BacklogContext.Provider>
    );
  // The Carte is one panel like the Liste ([SPEC-DP-4]): its bars hold the views, and the inspector of the card picked is
  // a panel at its right, with « Dans le graphe » at the end of its body. A project without task keeps the head, the only
  // place that offers the other views then.
  const closeMapPick = (): void => {
    carte.setPicked(null);
    setPicked(CLOSED);
  };
  if (projectTasks.length > 0 && carte.graph !== null && carte.layout !== null)
    return (
      <BacklogContext.Provider value={scope}>
        <section className="backlog-space list-space" aria-label="Tâches">
          <CarteBars
            graph={carte.graph}
            options={carte.options}
            onOptions={carte.setOptions}
            allProjects={false}
            projectId={projectId}
            head={<TasksViewToggle view={tasksView} onChange={setTasksView} />}
          />
          {error}
          <div className={mapPick === null ? 'list-split no-inspector' : 'list-split'}>
            <CarteView
              graph={carte.graph}
              layout={carte.layout}
              options={carte.options}
              pick={mapPick}
              onPick={onMapPick}
              allProjects={false}
            />
            {mapPick ? (
              <aside className="space-inspector" aria-label={mapPick.selection.kind === 'epic' ? 'Epic' : 'Tâche'}>
                <ProjectInspector pick={mapPick} scopeFor={launch.scopeFor} onClose={closeMapPick}>
                  {carte.graph !== null && mapPick.selection.kind === 'task' ? (
                    <GraphFacts graph={carte.graph} taskId={mapPick.selection.id} />
                  ) : null}
                </ProjectInspector>
              </aside>
            ) : null}
          </div>
          {launch.dialogs}
        </section>
      </BacklogContext.Provider>
    );
  return (
    <BacklogContext.Provider value={scope}>
      <section className="backlog-space list-space" aria-label="Tâches">
        <div className="tasks-bars">
          <div className="list-toolbar">
            <TasksViewToggle view={tasksView} onChange={setTasksView} />
          </div>
        </div>
        {error}
        {projectTasks.length === 0 ? (
          <p className="empty-hint">
            Aucune tâche. Sélectionnez du texte dans un terminal, ou demandez à l'agent de mettre ses findings dans le
            backlog.
          </p>
        ) : null}
        {launch.dialogs}
      </section>
    </BacklogContext.Provider>
  );
}
