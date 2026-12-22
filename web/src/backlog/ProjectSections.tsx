import { useMemo, type ReactNode } from 'react';
import type { Epic, Project, Task } from '../../../shared/types.ts';
import { useEpicRuns } from '../epic-runs.ts';
import { plural } from '../format.ts';
import { href, scopeHash } from '../route.ts';
import { useStoredFlag } from '../storage.ts';
import { useStore } from '../store.tsx';
import { BacklogContext, type BacklogScope } from './context.ts';
import { EpicInspector } from './EpicInspector.tsx';
import {
  backlogList,
  listedEpicIds,
  type BacklogList,
  type Grouping,
  type ListView,
  type Selection,
} from './list-model.ts';
import { ListBody } from './ListBody.tsx';
import { useSharedColumns } from './shared-columns.ts';
import { TaskInspector } from './TaskInspector.tsx';
import { TaskTable } from './TaskTable.tsx';
import './backlog.css';

/** The line or the header picked in the section of a project. */
export interface ProjectPick {
  projectId: string;
  selection: Selection;
}

type ScopeFor = (projectId: string, projectTasks: Task[], epics: Epic[]) => BacklogScope;

/** The tasks and the epics of one project of the machine. */
export function useProjectItems(projectId: string): { projectTasks: Task[]; ownEpics: Epic[] } {
  const { tasks, epics } = useStore();
  const projectTasks = useMemo(() => tasks.filter((task) => task.projectId === projectId), [tasks, projectId]);
  const ownEpics = useMemo(() => epics.filter((epic) => epic.projectId === projectId), [epics, projectId]);
  return { projectTasks, ownEpics };
}

// [SPEC-UI-6] [SPEC-DP-3] The tasks of every project of the machine in the scope « Tous »: a section per project that
// has something to list under the view, each folded or not as this browser left it. A project id belongs to one machine
// only, so the folded state it is kept under is the machine's. The tables of the sections share the width of their
// columns State, Due date and Execution, so that their headers line up.
export function ProjectSections({
  view,
  scopeFor,
  picked,
  onPick,
  onReset,
}: {
  view: ListView;
  scopeFor: ScopeFor;
  picked: ProjectPick | null;
  onPick: (pick: ProjectPick) => void;
  // Puts the filters back to what the screen opens on.
  onReset: () => void;
}) {
  const { projects, tasks, epics } = useStore();
  const root = useSharedColumns();
  const sections = useMemo(
    () =>
      projects
        .map((project) => {
          const projectTasks = tasks.filter((task) => task.projectId === project.id);
          const ownEpics = epics.filter((epic) => epic.projectId === project.id);
          return { project, projectTasks, ownEpics, list: backlogList(projectTasks, ownEpics, view) };
        })
        .filter(({ list }) => list.groups.length + list.loose.length + list.sections.length > 0),
    [projects, tasks, epics, view],
  );
  // The element is there whatever the sections are: the shared widths are measured under it from the first display.
  return (
    <div className="project-sections" ref={root}>
      {sections.length === 0 ? (
        <p className="empty-hint">
          Aucune tâche ne correspond à ces filtres.{' '}
          <button type="button" className="btn" onClick={onReset}>
            Remettre les filtres
          </button>
        </p>
      ) : (
        sections.map(({ project, projectTasks, ownEpics, list }) => (
          <ProjectSection
            key={project.id}
            project={project}
            list={list}
            grouping={view.grouping}
            epics={ownEpics}
            scope={scopeFor(project.id, projectTasks, ownEpics)}
            selection={picked?.projectId === project.id ? picked.selection : null}
            onSelect={(selection) => onPick({ projectId: project.id, selection })}
          />
        ))
      )}
    </div>
  );
}

function ProjectSection({
  project,
  list,
  grouping,
  epics,
  scope,
  selection,
  onSelect,
}: {
  project: Project;
  list: BacklogList;
  grouping: Grouping;
  epics: Epic[];
  scope: BacklogScope;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
}) {
  const [open, setOpen] = useStoredFlag(`cerebro.tasksSection.${project.id}`, true, ['open', 'closed']);
  // A folded section reads no run: its lines are not on screen.
  const { runs } = useEpicRuns(open ? listedEpicIds(list, epics) : []);
  return (
    <BacklogContext.Provider value={scope}>
      <section className="project-section" aria-label={project.name}>
        <h2 className="project-section-head">
          <button
            type="button"
            className="epic-line-caret"
            aria-expanded={open}
            aria-label={open ? `Replier le projet ${project.name}` : `Déplier le projet ${project.name}`}
            onClick={() => setOpen(!open)}
          >
            {open ? '▾' : '▸'}
          </button>
          <a href={href(scopeHash(project.id, 'tasks'))}>{project.name}</a>
          <span className="pill task-status">{plural(list.open, 'tâche ouverte', 'tâches ouvertes')}</span>
        </h2>
        {open ? (
          <div className="task-table-wrap">
            <TaskTable>
              <ListBody
                list={list}
                grouping={grouping}
                epics={epics}
                runs={runs}
                selection={selection}
                onSelect={onSelect}
              />
            </TaskTable>
          </div>
        ) : null}
      </section>
    </BacklogContext.Provider>
  );
}

// The inspector of the line picked in a section: the one of a project's own space, with that project's scope.
export function ProjectInspector({
  pick,
  scopeFor,
  onClose,
  children,
}: {
  pick: ProjectPick;
  scopeFor: ScopeFor;
  /** The × of the head: the inspector closes (the pick is the space's to forget). */
  onClose?: () => void;
  /** Sections the space adds to the inspector of a task (« Dans le graphe » on the Carte). */
  children?: ReactNode;
}) {
  const { projectTasks, ownEpics } = useProjectItems(pick.projectId);
  const { selection } = pick;
  const epic = selection.kind === 'epic' ? ownEpics.find((candidate) => candidate.id === selection.id) : undefined;
  const task = selection.kind === 'task' ? projectTasks.find((candidate) => candidate.id === selection.id) : undefined;
  return (
    <BacklogContext.Provider value={scopeFor(pick.projectId, projectTasks, ownEpics)}>
      {epic ? <EpicInspector key={epic.id} epic={epic} onClose={onClose} /> : null}
      {task ? (
        <TaskInspector key={task.id} task={task} onClose={onClose}>
          {children}
        </TaskInspector>
      ) : null}
    </BacklogContext.Provider>
  );
}
