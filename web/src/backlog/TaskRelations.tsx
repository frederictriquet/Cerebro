import { Fragment, useMemo } from 'react';
import type { Task } from '../../../shared/types.ts';
import { requestFocus } from '../focus-request.ts';
import { plural, TASK_STATUS_LABEL } from '../format.ts';
import { PickerField } from '../PickerField.tsx';
import { go, scopeHash } from '../route.ts';
import { useStore } from '../store.tsx';
import { taskPickerItems } from './pickers.ts';
import { dependencyCandidates, downstream, taskCode, taskLabel, taskTitle, upstream, type TaskLink } from './tasks.ts';
import './backlog.css';

// [SPEC-DP-2] [SPEC-DP-3] What a task waits for and what waits for it, in the inspector, whatever the project of the
// other task: « ↗ projet » follows the title of a task that is not of the project of the one shown.

/** What follows the title of a task of another project of the machine. */
export function ProjectMark({ name }: { name: string }) {
  return (
    <span className="project-mark" title={`Tâche du projet ${name}`}>
      ↗ {name}
    </span>
  );
}

/** Name of a project of the store: its identifier while the store does not hold it. */
function useProjectName(): (projectId: string) => string {
  const { projects } = useStore();
  return (projectId) => projects.find((project) => project.id === projectId)?.name ?? projectId;
}

/**
 * « Attend : a · b ↗ Cadran »: the open dependencies of a task of `projectId`, each with its project when it differs.
 * `titled`: on a line of the Liste, where the text is cut to the width the line leaves it; the whole of it is then in the
 * tooltip of the wrapper.
 */
export function Blockers({
  blockers,
  projectId,
  titled = false,
}: {
  blockers: readonly Task[];
  projectId: string;
  titled?: boolean;
}) {
  const projectName = useProjectName();
  const text = (
    <>
      Attend :{' '}
      {blockers.map((blocker, index) => (
        <Fragment key={blocker.id}>
          {index > 0 ? ' · ' : null}
          {taskLabel(blocker, 60)}
          {blocker.projectId === projectId ? null : (
            <>
              {' '}
              <ProjectMark name={projectName(blocker.projectId)} />
            </>
          )}
        </Fragment>
      ))}
    </>
  );
  if (!titled) return text;
  const whole = blockers
    .map(
      (blocker) =>
        taskTitle(blocker.text) + (blocker.projectId === projectId ? '' : ` ↗ ${projectName(blocker.projectId)}`),
    )
    .join(' · ');
  return (
    <span className="task-blockers" title={`Attend : ${whole}`}>
      {text}
    </span>
  );
}

/** Opens a task in the list of its project, which picks it (the request is taken by the Tâches space that holds it). */
export function openTask(task: Task): void {
  requestFocus('tasks', task.id);
  go(scopeHash(task.projectId, 'tasks'));
}

function LinkRow({ link, home, onRemove }: { link: TaskLink; home: string; onRemove?: () => void }) {
  const projectName = useProjectName();
  const { task, indirect } = link;
  return (
    <li className={`task-link ${task.status}`}>
      <button
        type="button"
        className="task-link-open"
        title={`Ouvrir « ${taskTitle(task.text)} » dans la liste de son projet`}
        onClick={() => openTask(task)}
      >
        <span className="task-link-code">{taskCode(task)}</span>
        <span className="task-link-title">{taskLabel(task, 80)}</span>
      </button>
      {task.projectId === home ? null : <ProjectMark name={projectName(task.projectId)} />}
      {indirect ? <span className="meta">indirecte</span> : null}
      <span className={`pill task-status ${task.status}`}>{TASK_STATUS_LABEL[task.status]}</span>
      {onRemove === undefined ? (
        <span className="task-link-slot" aria-hidden="true" />
      ) : (
        <button
          type="button"
          className="task-dep-remove"
          aria-label={`Retirer la dépendance ${taskCode(task)}`}
          onClick={onRemove}
        >
          ×
        </button>
      )}
    </li>
  );
}

/**
 * « Amont » (the tasks `task` waits for, the ones it names with a button to remove each, then the ones they wait
 * for) with the search that adds one, and « Aval » (the tasks that wait for it). `onChange` saves the new list of
 * the tasks `task` names.
 */
export function TaskRelations({ task, onChange }: { task: Task; onChange: (dependsOn: string[]) => void }) {
  const { tasks } = useStore();
  const projectName = useProjectName();
  const amont = useMemo(() => upstream(task, tasks), [task, tasks]);
  const aval = useMemo(() => downstream(task, tasks), [task, tasks]);
  const candidates = useMemo(() => dependencyCandidates(task, tasks), [task, tasks]);
  const blocking = amont.filter((link) => link.task.status !== 'done').length;
  return (
    <section className="task-relations" aria-label="Amont et aval">
      <h3 className="task-relations-head">
        Amont
        {amont.length === 0 ? null : (
          <span className="task-relations-note">
            {blocking === 0 ? 'aucune bloquante' : plural(blocking, 'bloquante')}
          </span>
        )}
      </h3>
      {amont.length === 0 ? (
        <p className="meta task-relations-empty">Ne dépend d'aucune tâche.</p>
      ) : (
        <ul className="task-link-list">
          {amont.map((link) => (
            <LinkRow
              key={link.task.id}
              link={link}
              home={task.projectId}
              onRemove={link.indirect ? undefined : () => onChange(task.dependsOn.filter((id) => id !== link.task.id))}
            />
          ))}
        </ul>
      )}
      {candidates.length > 0 ? (
        <PickerField
          label="Ajouter une dépendance…"
          items={taskPickerItems(candidates, 80, { projectId: task.projectId, projectName })}
          placeholder="Rechercher une tâche, un code ou un projet…"
          onPick={(item) => onChange([...task.dependsOn, item.id])}
        />
      ) : null}
      <h3 className="task-relations-head">
        Aval
        {aval.length === 0 ? null : (
          <span className="task-relations-note">
            {task.status === 'done' ? 'a débloqué' : 'débloquera'} {plural(aval.length, 'tâche')}
          </span>
        )}
      </h3>
      {aval.length === 0 ? (
        <p className="meta task-relations-empty">Aucune tâche n'attend celle-ci.</p>
      ) : (
        <ul className="task-link-list">
          {aval.map((link) => (
            <LinkRow key={link.task.id} link={link} home={task.projectId} />
          ))}
        </ul>
      )}
    </section>
  );
}
