import { plural } from '../format.ts';
import { usePipeline } from '../pipeline/usePipeline.ts';

// [SPEC-PL-10] [SPEC-UI-6] The state of the automatic launch at the right of the filters of the Liste, as the mockup
// has it: « Lancement automatique · 9 en file ». The queue is the one of the project; the tooltip gives the places.
export function LaunchPill({ projectId }: { projectId: string }) {
  const { view, error, missing } = usePipeline(projectId);
  if (missing) return null;
  if (view === null) {
    return error === null ? null : (
      <span className="pill status failed list-launch" title={error}>
        Lancement : lecture impossible
      </span>
    );
  }
  const queued = view.columns.queue.length;
  const places = `sessions ${view.places.machine.used}/${view.places.machine.max}, ouvertes à la main comprises`;
  const waiting = `${plural(queued, 'tâche en file', 'tâches en file')} dans ce projet`;
  if (view.launch.state === 'error')
    return (
      <span
        className="pill status failed list-launch"
        title={view.launch.error ?? 'Réglages du planificateur illisibles'}
      >
        Lancement arrêté : réglages illisibles
      </span>
    );
  const on = view.launch.state === 'on';
  return (
    <span className={`pill status ${on ? 'running' : 'waiting'} list-launch`} title={`${places} · ${waiting}`}>
      <span className={`list-launch-dot${on ? '' : ' off'}`} aria-hidden="true" />
      {on ? 'Lancement automatique' : 'Lancement suspendu'} · {queued} en file
    </span>
  );
}
