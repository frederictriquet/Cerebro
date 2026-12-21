import type { Epic, Task } from '../../../shared/types.ts';
import { delegateItem } from '../api.ts';
import { TASK_STATUS_LABEL } from '../format.ts';
import { projectPickerItems } from '../picker.ts';
import { PickAndConfirm } from '../PickerField.tsx';
import { href } from '../route.ts';
import { useStore } from '../store.tsx';

function ProjectLink({ projectId }: { projectId: string }) {
  const { projects } = useStore();
  const project = projects.find((p) => p.id === projectId);
  if (project === undefined) return null;
  return <a href={href(`#/p/${encodeURIComponent(project.id)}`)}>{project.name}</a>;
}

// Traitement dans un autre projet : « Traité dans X » sur la source, « Provenant du projet X » sur la copie.
export function TaskDelegation({ task }: { task: Task }) {
  const { projects, tasks } = useStore();
  const projectName = (id: string): string => projects.find((p) => p.id === id)?.name ?? '';
  const copy = tasks.find((t) => t.originTaskId === task.id);
  const source = task.originTaskId === null ? undefined : tasks.find((t) => t.id === task.originTaskId);
  if (copy === undefined && source === undefined) return null;
  // A line of the list cuts the pills to its width: the tooltip holds the whole text.
  return (
    <>
      {copy ? (
        <span
          className="pill task-status"
          title={`Traité dans ${projectName(copy.projectId)} · ${TASK_STATUS_LABEL[copy.status]}`}
        >
          <span>
            Traité dans <ProjectLink projectId={copy.projectId} /> · {TASK_STATUS_LABEL[copy.status]}
          </span>
        </span>
      ) : null}
      {source ? (
        <span className="pill task-status" title={`Provenant du projet ${projectName(source.projectId)}`}>
          <span>
            Provenant du projet <ProjectLink projectId={source.projectId} />
          </span>
        </span>
      ) : null}
    </>
  );
}

export function EpicDelegation({ epic }: { epic: Epic }) {
  const { projects, epics, tasks } = useStore();
  const projectName = (id: string): string => projects.find((p) => p.id === id)?.name ?? '';
  const copy = epics.find((e) => e.originEpicId === epic.id);
  const source = epic.originEpicId === null ? undefined : epics.find((e) => e.id === epic.originEpicId);
  if (copy === undefined && source === undefined) return null;
  const members = copy ? tasks.filter((t) => t.epicId === copy.id) : [];
  const done = members.filter((t) => t.status === 'done').length;
  return (
    <>
      {copy ? (
        <span
          className="pill task-status"
          title={`Traité dans ${projectName(copy.projectId)} · ${done}/${members.length} terminée(s)`}
        >
          <span>
            Traité dans <ProjectLink projectId={copy.projectId} /> · {done}/{members.length} terminée(s)
          </span>
        </span>
      ) : null}
      {source ? (
        <span className="pill task-status" title={`Provenant du projet ${projectName(source.projectId)}`}>
          <span>
            Provenant du projet <ProjectLink projectId={source.projectId} />
          </span>
        </span>
      ) : null}
    </>
  );
}

// Choix du projet qui traitera la tâche ou l'epic ; la copie arrive dans son backlog par le flux temps réel.
export function DelegateButton({
  kind,
  id,
  projectId,
  onError,
}: {
  kind: 'tasks' | 'epics';
  id: string;
  projectId: string;
  onError: (message: string | null) => void;
}) {
  const { projects } = useStore();
  const others = projects.filter((p) => p.id !== projectId);
  return (
    <PickAndConfirm
      opener="Traiter dans un autre projet…"
      label="Projet qui traitera"
      placeholder="Rechercher un projet…"
      items={projectPickerItems(others)}
      confirmLabel="Déléguer"
      failure="Délégation impossible"
      onError={onError}
      onConfirm={async (item) => {
        await delegateItem(kind, id, item.id);
      }}
    />
  );
}
